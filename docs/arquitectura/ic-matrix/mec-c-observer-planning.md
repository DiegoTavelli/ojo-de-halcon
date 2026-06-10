# Mec C Observer — Planificación y Estado del Arte
## Creado: 2026-06-10 | Estado: diseño pre-implementación

---

## El problema que estamos resolviendo

El IC Matrix detecta correctamente momentos de agotamiento RSI (M1-A/B).
Cuando entra una operación, el motor se apaga en ese símbolo por 4 horas (cooldown).

El mercado no se apaga. En el 47% de los casos (H18), en las siguientes 8h
aparece un segundo pico más bajo (Mec C — Cardwell Negative Reversal) que
es una entrada válida e independiente. El sistema no la ve porque ya cerró la ventana.

**Lo que perdemos:** una segunda ola bajista con WR 68.7% y EV positivo,
que aparece en casi 1 de cada 2 movimientos que ya detectamos correctamente.

---

## Lo que ya existe y funciona (no tocar)

```
IcSignal (scanner IC Matrix)
  → EntryExecutorService abre ventana 12h
  → FailureSwingEntryService: loop 15m
      WAITING_M1: busca pico RSI ≥60 (Mec A) o [55,60) con gates (Mec B)
        → Lupa evalúa score (0-14)
        → si score ≥7: WAITING_M1_CONFIRMATION → Trigger 1m → ENTRADA
        → si score <7: reset WAITING_M1 (lastEvaluatedPeakRsi guard)
      WAITING_M1: también escucha Mec C via PeakMemory
        → Peak1 ≥60 ya registrado en PeakMemory.recordPeak()
        → Peak2 en [52,60) más bajo que Peak1 → Trigger 1m → ENTRADA
  → onEntryFound() → ventana cerrada → cooldown 4h  ← PROBLEMA
```

**Infraestructura que ya resuelve el problema si la dejamos correr:**
- `PeakMemory`: ya guarda Peak1 con RSI, timestamp, drop validado
- Mec C detection: ya existe en el handler WAITING_M1 de FailureSwing
- `lastEvaluatedPeakRsi`: ya previene re-evaluar el mismo pico (no re-entra en el RSI anterior)
- S1 + rsi1h gates: ya en el código, previenen entradas cuando el contexto giró

---

## El insight que llegamos tarde (Einstein)

Estábamos pensando en entradas individuales cuando el mercado opera en **campañas de distribución**.

Wyckoff lo dice explícitamente: una distribución tiene múltiples oleadas de oferta.
- Peak1 (Mec A/B) = Buying Climax o primer Upthrust — la oferta entra fuerte
- Drop ≤48 = absorption — los compradores se quedan con el papel
- Peak2 (Mec C) = Last Point of Supply (LPSY) — intento de recuperación fallido

Estas NO son dos señales separadas. Son fases del mismo movimiento de distribución.
El cooldown de 4h fue diseñado pensando en "señales independientes". Pero Mec C
es contextualmente dependiente de Peak1 — es la confirmación de la distribución.

**Conclusión del reencuadre:** el gate temporal (4h cooldown) no modela el mercado.
Modela nuestra incomodidad con re-entrar rápido. Lo que realmente debería vetar
una segunda entrada son condiciones de mercado, no tiempo arbitrario.

---

## Datos de backtesting que tenemos

| Test | Pregunta | Resultado clave |
|---|---|---|
| H10 | ¿CLV correlaciona con calidad post-pico? | Sí, negativo = más bajista |
| H10b | Umbrales PPCO | rsiDrop>3 + avgClv<-0.2 |
| H11 | WR PPCO desde M1 | 83.2% (optimista) |
| H13 | WR PPCO real (M1+2) | 47.9% EV negativo |
| H17 | Score × timing × slip | M1c: 73-76% WR. Delay = -20-29pp |
| H18 | Mec C post-M1 score≥7 | **47% frecuencia, 68.7% WR, IS-OOS ✓** |

### H18 — Detalle timing Mec C post-M1

```
0-2h:   566 casos (10.2%)  WR 71.4%  EV +0.37%
2-4h:  1596 casos (28.9%)  WR 66.2%  EV +0.27%
4-6h:  1779 casos (32.2%)  WR 70.2%  EV +0.34%
6-8h:  1584 casos (28.7%)  WR 68.6%  EV +0.31%
```

**WR por rsi1h en Peak2:**
```
rsi1h <45:    354 casos   WR 86.2%  ← zona de alta convicción
rsi1h 45-55: 3402 casos   WR 70.8%  ← zona principal
rsi1h 55-60: 1180 casos   WR 60.5%  ← zona marginal
rsi1h ≥60:    589 casos   WR 62.0%  ← contexto girado, evitar
```

**WR por RSI del Peak2:**
```
52-54: WR 69.0%
54-56: WR 67.6%
56-58: WR 69.0%
58-60: WR 69.3%
```
→ El RSI del Peak2 en sí mismo no discrimina demasiado. El gate que importa es rsi1h.

---

## Por qué el cooldown de 4h es excesivo

Las operaciones M1 A/B tienen SL basado en ATR(4h) × 0.20 → muy acotado.
En contexto de mercado activo, estas posiciones resuelven en 15-60 minutos.

**El problema real del cooldown no es el tiempo — es la colisión.**
Lo que el cooldown previene:
1. Dos órdenes en el mismo símbolo al mismo tiempo (error de Binance)
2. Re-entrar en el mismo pico RSI (ya cubierto por `lastEvaluatedPeakRsi`)
3. Entrar cuando el contexto 4h/1h giró (ya cubierto por S1 + rsi1h gates)

El tiempo arbitrario de 4h no cubre ninguno de estos casos mejor que los gates que ya existen.

**El usuario (Diego) lo sintetizó correctamente:**
"con media hora de veto para evitar problemas de colisiones y demás estaríamos bien
porque en este caso nos defendería en realidad decir el motor está entrando fuera de ritmo
por ejemplo la capa de 4 horas sigue en bear pero en una hora ya giró —
para eso tenemos mecanismos para defendernos más la calidad de lupa"

---

## Opciones de solución (a backtestar)

### Opción 1 — Cooldown corto (30min) + re-arme natural

**Cambio:** `ENTRY_COOLDOWN_MS` de 4h → 30min.
Después de una entrada, el sistema puede recibir una nueva IcSignal en 30 minutos.
Si Peak2 formó mientras estábamos en cooldown y llega nueva señal del scanner → ventana abre → Mec C se detecta naturalmente.

**Riesgo principal:** si el scanner IC Matrix no emite nueva señal dentro de esas horas
(porque la señal del scanner dura una ventana 4h), la ventana no se abre y Peak2 no se ve.

**Validación necesaria:** ¿Con qué frecuencia el scanner emite segunda señal en el mismo
símbolo dentro de las 8h post-entrada?

---

### Opción 2 — Ventana no cierra tras entrada, re-arme inmediato

**Cambio:** `onEntryFound()` en vez de `activeWindows.delete(symbol)` y cooldown,
re-arma FailureSwing a WAITING_M1 con:
- `lastEvaluatedPeakRsi` = RSI del Peak1 que ya entró (previene re-entrar el mismo peak)
- Gate adicional: antes de disparar Trigger, verificar no hay posición abierta

**Cooldown mínimo** (15-30min) solo para prevenir colisión de órdenes simultáneas.

**La diferencia con Opción 1:** la ventana ya está viva. No depende de que el scanner
emita nueva señal. La detección de Mec C es el FailureSwing que ya existe.

**Riesgo principal:** si el SL se golpea y el precio rebota al mismo nivel,
¿puede Mec A re-disparar? Mitigado por `lastEvaluatedPeakRsi` que está seteado.

**Validación necesaria:** ¿Cuántas entradas "falsas" genera un re-arme inmediato
vs la Opción 1? H19 mediría esto.

---

### Opción 3 — Cooldown = duración estimada de la posición

**Cambio:** cooldown dinámico basado en ATR.
`cooldown = max(30min, tiempo_estimado_hasta_sl_o_tp)`
Cuando ATR es bajo (posiciones resuelven rápido) → cooldown corto.
Cuando ATR es alto → cooldown un poco más largo.

**Más sofisticado pero más correcto** — modela el mercado en vez de usar tiempo fijo.

---

## Lo que falta backtestar (H19)

**Pregunta de H19:** Con re-arme inmediato (Opción 2), ¿cuántas entradas "duplicadas"
(mismo RSI area, mismo símbolo, <2h) genera el sistema, y cuál es su WR?

Esta es la única duda real: si quitamos el cooldown de 4h y dejamos correr el sistema,
¿entra de manera inteligente o re-entra compulsivamente en el mismo setup que acabó en SL?

**Hipótesis:** `lastEvaluatedPeakRsi` ya maneja esto. El sistema no debería re-entrar
en el mismo pico. Solo entraría si el RSI forma un Peak2 genuinamente diferente.

Si H19 confirma la hipótesis → implementar Opción 2.
Si H19 muestra re-entradas compulsivas → implementar Opción 1 con cooldown 30-60min.

---

## Arquitectura mínima viable

```
onEntryFound(entry):
  1. Ejecutar orden Binance (igual que hoy)
  2. Guardar trade en history (igual que hoy)
  3. En vez de: activeWindows.delete() + cooldown 4h
     Hacer:     mini-cooldown 30min + FailureSwing.resumeFrom(WAITING_M1)
                con lastEvaluatedPeakRsi = peak1Rsi ya marcado

checkSwing (WAITING_M1) — gate adicional antes de activar Trigger:
  → "¿hay posición SHORT abierta en Binance para este símbolo?"
  → Si sí: log "posición activa, esperando cierre" y skip
  → Si no: proceder normal
```

**Una sola llamada a BinanceCustomFuturesAccount antes de cada entrada.**
El costo es una API call por trigger event — completamente aceptable.

---

## Principios que guían el diseño final

- **Feynman:** los gates existentes (S1, rsi1h, lastEvaluatedPeakRsi) son los experimentos reales. El cooldown de 4h es una suposición. Medirla.
- **Wilder:** Mec C es el Failure Swing del Failure Swing. El RSI ya lo describió en 1978.
- **Wyckoff:** la distribución tiene múltiples oleadas. El sistema debe modelar la campaña, no la vela.
- **Taleb:** el gate más robusto es el que modela el riesgo real (colisión de órdenes, contexto girado), no el tiempo arbitrario.
- **Seykota:** las reglas deben ser seguibles. Una regla de "30 min cooldown + check posición" es más clara y más correcta que "4h y rezar".

---

*Próximo paso: H19 — validar comportamiento con cooldown corto.*
*Autor: Diego Tavelli + Claude | 2026-06-10*
