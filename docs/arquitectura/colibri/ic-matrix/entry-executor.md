# Entry Executor — Arquitectura

**Fecha:** 2026-06-03  
**Estado:** Diseño pendiente de implementación  
**Depende de:** IC Matrix Scanner (señal validada)

---

## ¿Qué problema resuelve?

El IC Matrix valida que hay un contexto con edge estadístico.  
Pero la señal ocurre en el cierre de una vela 1h — ese es el precio de referencia, no necesariamente el mejor precio de entrada.

El Entry Executor tiene un único trabajo:
> **Encontrar el mejor precio de entrada dentro de la ventana válida que abrió la matriz.**

No valida la señal. No calcula SL/TP. Solo encuentra el precio de entrada.

---

## Diseño general

```
IC Matrix Scanner
  → emite: { symbol, direction, sl_pct, tp_pct, capital, ic, icir, signal_type }
  → precio_referencia = cierre de la vela 1h que generó la señal

Entry Executor recibe la señal y:
  1. Determina el mecanismo de entrada según signal_type
  2. Activa tracking en 15m
  3. Busca el precio de entrada óptimo
  4. Tiene un timeout (2h) — si no entró, cancela
  5. Monitorea condiciones de invalidación cada cierre 1h
```

---

## Mecanismos de entrada

### Mecanismo A — BB Dual 15m

**Cuándo se activa:** Señales Tipo A (alta frecuencia, IC continuo)  
Ejemplos: `BEAR+NEUTRAL`, `BEAR+GRIS_CLEAN+NEUTRAL`

```
Lógica:
  1. Precio toca banda exterior BB (upper para SHORT, lower para LONG)
  2. Banda interior (BB más angosta/sensible) confirma la misma dirección
  3. Entrada en el siguiente cierre 15m

Para SHORT:
  → precio >= BB upper 15m + banda interna confirma → SELL LIMIT en precio actual
  → Si precio sigue subiendo sin tocar BB → seguir esperando dentro de la ventana

Para LONG:
  → precio <= BB lower 15m + banda interna confirma → BUY LIMIT en precio actual

Ventaja: entrada cerca del extremo real del movimiento
Limitación: si el precio no llega a la banda, no entra (correcto — no forzar)
```

---

### Mecanismo B — RSI Failure Swing 15m (T1ET)

**Cuándo se activa:** Señales Tipo B (baja frecuencia, IC extremo)  
Ejemplos: `BEAR+PLATEAU_OB`, `BULL+PLATEAU_OS`

```
Lógica para SHORT (Failure Swing bajista):
  1. RSI 1h en PLATEAU_OB detectado → activar tracking 15m
  2. RSI 15m sube y forma pico M1 (primer máximo local)
  3. RSI 15m retrocede
  4. RSI 15m sube de nuevo formando M2
     → Si M2 > M1: precio sigue subiendo → actualizar M1=M2, seguir esperando
     → Si M2 < M1: FAILURE SWING confirmado
  5. Precio rompe por debajo del mínimo del pullback entre M1 y M2 → ENTRADA SHORT

Lógica para LONG (Failure Swing alcista):
  1. RSI 1h en PLATEAU_OS detectado → activar tracking 15m
  2. RSI 15m baja y forma piso M1 (primer mínimo local)
  3. RSI 15m sube levemente
  4. RSI 15m baja formando M2
     → Si M2 < M1: precio sigue bajando → actualizar M1=M2, seguir esperando
     → Si M2 > M1: FAILURE SWING alcista confirmado
  5. Precio rompe por encima del máximo del pullback → ENTRADA LONG

Ventaja: captura exactamente el punto de agotamiento
Ventaja clave: si el precio sigue haciendo picos más altos (M2>M1, M3>M2...),
  seguimos tracking sin abandonar. La señal macro sigue activa.
  Solo entramos cuando el failure swing se confirma.
```

---

## Condiciones de invalidación de la ventana

La ventana se cancela (sin entrada) si:

```
1. S1 FLIP — el más crítico
   Condición: MACD 4h cambia de estado (BEAR→NEUTRAL o BEAR→BULL)
   Cuándo chequear: cada cierre de vela 4h
   Acción: cancelar señal inmediatamente, no entrar

2. RSI ZONE EXIT
   Condición: RSI 1h sale de la zona que activó la señal
     → PLATEAU_OB: RSI cae por debajo de 58
     → PLATEAU_OS: RSI sube por encima de 42
   Cuándo chequear: cada cierre vela 1h
   Acción: degradar a señal de menor IC o cancelar según tabla

3. TIMEOUT
   Condición: pasaron 3h desde la señal sin encontrar entrada
   Razón: el IC se midió en T+4h. Si pasaron 3h, el edge original se consumió.
   Acción: cancelar sin entrar

4. SEÑAL CONTRARIA
   Condición: llega nueva señal de dirección opuesta en el mismo símbolo
   Acción: cancelar la señal activa, evaluar la nueva
```

**Lo que NO invalida la señal:**
- Que el precio suba temporalmente (para SHORT) — es el movimiento esperado mientras busca el pico
- Que pasen 1-2 velas 15m sin entry — dentro del timeout, seguir esperando
- Volatilidad alta — el SL de la matriz ya incluye el margen para esto

---

## Arquitectura de servicios — diseño limpio

Cada servicio tiene una única responsabilidad. Comunicación via eventos internos.

```
┌─────────────────────────────────────────────────────────────────┐
│  IcMatrixScannerService                                         │
│  Cron: cada cierre 1h ('0 * * * *')                            │
│  Por símbolo activo:                                            │
│    1. Calcula S1 (MACD 4h) + S2 (CI+ADX) + RSI zone           │
│    2. Lookup en tabla IC embebida                               │
│    3. Si IC > 0.30 y ICIR > 0.5 → emite evento SIGNAL          │
└───────────────────────────┬─────────────────────────────────────┘
                            │ evento: IcSignalEvent
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│  EntryExecutorService (director)                                │
│  Recibe IcSignalEvent                                           │
│  Determina mecanismo:                                           │
│    signal_type A → activa BbDualEntryService                   │
│    signal_type B → activa FailureSwingEntryService             │
│  Monitorea invalidaciones (S1 flip, RSI exit, timeout)         │
│  Cuando entry encontrado → emite EntryReadyEvent               │
└─────┬──────────────────────────┬────────────────────────────────┘
      │                          │
      ▼                          ▼
┌──────────────┐     ┌─────────────────────────────────────────┐
│ BbDualEntry  │     │ FailureSwingEntry                       │
│ Service      │     │ Service                                  │
│              │     │                                          │
│ Tracking BB  │     │ Tracking RSI 15m M1/M2                  │
│ 15m touches  │     │ Sigue picos hasta failure swing         │
│ Tipo A       │     │ Tipo B                                   │
└──────┬───────┘     └────────────────────┬───────────────────-┘
       └──────────────────┬───────────────┘
                          │ EntryReadyEvent { price, sl, tp, capital }
                          ▼
┌─────────────────────────────────────────────────────────────────┐
│  OrderExecutorService                                           │
│  Recibe EntryReadyEvent                                         │
│  Coloca orden LIMIT (o MARKET si precio pasó el entry)         │
│  Registra SL y TP via AlgoOrder API                            │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│  ColibriService (post-entrada, sin cambios)                     │
│  TP Guard, Trailing Stop, cierre por tiempo                     │
└─────────────────────────────────────────────────────────────────┘
```

---

## Sobre los workers y el mecanismo de 1 minuto

**Workers de vela fresca 15m:** Ya no son necesarios como activadores de señal.  
El IC Matrix Scanner corre en 1h, no en 15m. Los servicios de entrada (BbDual, FailureSwing) corren internamente con polling cada 1m sobre el precio — no necesitan un worker externo.  
→ Mantener el código, no activar en producción para este flujo.

**Mecanismo de presión 1 minuto:** Mantener y usar solo post-entrada, no pre-entrada.  
Su rol: detectar si la posición está ejerciendo presión adversa extrema en los primeros minutos.  
NO usarlo para cortar antes del SL de la matriz — ese SL viene de datos reales.  
Usarlo para: si en los primeros 15 minutos el precio se mueve >50% del SL contra la posición, evaluar si el contexto macro cambió súbitamente (S1 flip intracandle).

---

## Lo que se descontinúa como señal primaria

| Componente | Estado | Razón |
|---|---|---|
| BB Dual como señal con score | Descontinuado | IC Matrix reemplaza el scoring |
| Vetos por BTC (score negativo) | Descontinuado | S1 propio del símbolo captura la macro |
| RSI Pattern como señal primaria | Descontinuado | Ahora es Entry Executor B |
| ColibriBbDualWorker (activador) | Mantener, no activar | Por las dudas, no borrar |

| Componente | Estado | Razón |
|---|---|---|
| BB Dual (detección de touches) | Activo como Entry Executor A | Reutilizar lógica existente |
| RSI Failure Swing (M1/M2) | Activo como Entry Executor B | Reutilizar lógica existente |
| ColibriService post-entrada | Sin cambios | TP Guard, TS, cierre |
| Mecanismo presión 1m | Mantener | Post-entrada, no pre |

---

## Próximo paso de implementación

El primer servicio a construir es `IcMatrixScannerService`:
- Tabla IC embebida en JSON por símbolo (SOL y NEAR validados)
- Cron 1h que calcula S1+S2+RSI y hace lookup
- Emite evento cuando IC > umbral con parámetros derivados de los datos

Una vez que ese servicio emite señales en producción, conectar los Entry Executors existentes como consumidores del evento.

---

*Referencia: `ic-matrix/README.md` | Scripts: `ic-matrix-sol-lifetime.cjs`, `ic-matrix-near-lifetime.cjs`*
