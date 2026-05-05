# Ojo de Halcón — Estrategia de Ejecución Autónoma

> **También conocida como:** auto trade, AutoSniper
>
> ⚠️ **ADVERTENCIA CRÍTICA:**
> Esta estrategia ejecuta órdenes en **PRODUCCIÓN con dinero real** sin intervención humana.
> Una vez activada, Claude monitorea, decide y ejecuta de forma autónoma.
> Solo activar si se entiende y acepta este comportamiento.

---

## Concepto

Agente autónomo de vigilancia, ejecución y seguimiento post-entrada. Cubre el ciclo completo de una operación Pilar 2 direccional sin intervención del usuario:

1. **Pre-entrada:** monitorea condiciones hasta detectar el setup
2. **Entrada:** ejecuta órdenes + protecciones automáticas
3. **Post-entrada:** vigila la posición activa, detecta salidas anticipadas, deja correr TP/TS nativos si todo va bien

**Principio de eficiencia:** Claude solo consume tokens cuando hay algo que decidir. El 95% del tiempo es un script Node.js mirando números — sin costo, sin límite de contexto.

---

## Arquitectura del ciclo completo

```
[PASO 0 — PRE-ACTIVACIÓN OBLIGATORIA]
  Usuario ejecuta /compact en Claude Code ANTES de confirmar la activación.
  → Libera contexto para que Ojo de Halcón opere sin riesgo de compactación
     automática en medio de la ejecución.
  → Claude no procede con la activación hasta que el usuario confirme que hizo /compact.

[PASO 1 — ACTIVACIÓN]
  Claude edita .claude/settings.jsonc
  → Agrega al allow: BinanceCustomFuturesNewOrder,
                     BinanceCustomFuturesAlgoOrder,
                     BinanceCustomFuturesCancelAlgoOrder
  Usuario recarga Claude Code (Ctrl+Shift+P → Reload Window)
  → A partir de ahí las órdenes se ejecutan sin popup

[FASE 1 — VIGILANCIA PRE-ENTRADA] — cron 5min, ~0 tokens por ciclo
  Cron cada 5 min — durable: true (sobrevive reinicios de Claude Code)
  → Analiza símbolo con BinanceCustomFuturesAnalyze
  → Evalúa condiciones de setup
  → Si NO se cumplen: reporta 1 línea y espera
  → Si SE CUMPLEN: pasa a Fase 2

  ⚠️ El prompt del cron debe ser 100% autocontenido:
     incluir símbolo, condiciones, capital y acciones a tomar.
     No puede asumir contexto previo — en sesiones largas el historial se comprime.

[FASE 2 — EJECUCIÓN] — cron 30s, Claude activo ~500 tokens
  Elimina cron de 5 min
  Crea cron de 30 seg
  → En el primer disparo: ejecuta entrada MARKET (o LIMIT si el setup lo permite)
  → Coloca SL + TP/TS automáticamente via AlgoOrder API
  → Elimina cron de 30 seg
  → Lanza script monitor.cjs con parámetros de la operación
  → Activa Monitor tool escuchando stdout del script
  → Reporta resultado de entrada al usuario

[FASE 3 — MONITOR POST-ENTRADA] — script Node.js, 0 tokens entre alertas
  Script externo monitor.cjs corre de forma autónoma.
  No depende del contexto de Claude — consulta Binance directamente.

  Cada intervalo (default 5min):
  → Obtiene precio actual + RSI 15m (2 llamados API, sin Claude)
  → Evalúa condiciones de salida anticipada contra parámetros de la operación:

    SALIDA ANTICIPADA POR PÉRDIDA (setup falló):
    ✗ Precio adverso X% + RSI estructuralmente en contra
    → Script imprime ALERT:LOSS_EXIT → Claude evalúa (~300 tokens) → cierra si confirma

    SALIDA ANTICIPADA POR GANANCIA (mercado revirtiendo antes del TP/TS):
    ✓ En profit Y% + volumen cayendo + RSI con divergencia
    → Script imprime ALERT:PROFIT_EXIT → Claude evalúa (~300 tokens) → cierra si confirma

    SIN CONDICIÓN: silencio total (0 tokens)
    → TP/TS nativos de Binance manejan la salida → cuando posición cierra, script termina

  Claude responde a cada alerta con contexto fresco:
  → Si es falsa alarma: lo indica, script sigue corriendo
  → Si confirma salida: ejecuta cierre via MCP → script termina

[PASO FINAL — DESACTIVACIÓN]
  (Automático al cerrar posición o manual si el usuario interrumpe)
  Claude edita .claude/settings.jsonc
  → Remueve los 3 permisos de ejecución del allow
  → Permisos vuelven al estado normal (solo lectura)
  → Reporta resultado final de la operación
```

---

## Estructura de scripts

```
scripts/monitor/
├── monitor.cjs              ← modelo genérico base (este archivo)
└── runs/                    ← instancias específicas por operación
    └── YYYY-MM-DD-SYMBOL-DIRECTION/
        └── monitor.cjs      ← copia del genérico con parámetros hardcodeados
                                para esa operación específica
```

**Flujo de trabajo:**
1. Al activar Ojo de Halcón, Claude genera una copia del genérico en `runs/YYYY-MM-DD-SYMBOL-DIRECTION/`
2. La copia tiene los parámetros exactos de esa operación (entry, sl, tp, direction, capital)
3. El genérico en raíz nunca se modifica — es la plantilla base
4. Las instancias en `runs/` quedan como historial de operaciones pasadas

---

## Parámetros del setup SHORT (estrategia A — pumps)

| Señal        | Condición de entrada | Por qué                                            |
| ------------- | --------------------- | --------------------------------------------------- |
| RSI 1h        | < 85                  | RSI extremo = sobreextensión, empieza a normalizar |
| Funding rate  | > 0% (positivo)       | Longs pagando = presión vendedora estructural      |
| Vela 15m roja | Volumen > 5M coins    | Confirmación de momentum bajista con liquidez real |

**Las tres condiciones deben cumplirse simultáneamente.** Una sola no alcanza.

---

## Ejecución de órdenes

```
① SELL MARKET — entrada completa de una vez
② STOP_MARKET (SL)        — 8% por encima del entry, closePosition: true
③ TAKE_PROFIT_MARKET (TP1) — -15% del entry, 50% de la posición (quantity)
④ TAKE_PROFIT_MARKET (TP2) — -25% del entry, closePosition: true
```

- Leverage: **3x**
- Margen: **ISOLATED**
- Capital por operación: definido al activar (típico $100–$150)
- positionSide: **SHORT** (cuenta en Hedge Mode)

---

## Aprendizajes del test (2026-04-17)

- `closePosition: true` en AlgoOrder se auto-cancela cuando se cierra la posición — no necesita cancelación manual
- `closePosition: false` con `quantity` fija sí requiere cancelación manual si se cierra la posición por otra vía
- `BinanceCustomFuturesCancelAlgoOrder` requiere `symbol` además del `algoId` — pasar siempre ambos
- El ciclo completo cron 1min → 30s → MARKET → AlgoOrders funciona end-to-end en producción

---

## Parámetros CLI del script monitor.cjs

```bash
node monitor.cjs \
  --symbol=SOLUSDT \
  --direction=SHORT \
  --entry=90.50 \
  --sl=94.20 \
  --tp1=82.00 \
  --tp2=76.00 \
  --ts-activation=85.00 \
  --ts-callback=6 \
  --capital=100 \
  --leverage=3 \
  --interval=5
```

| Parámetro | Descripción |
|---|---|
| `--symbol` | Par a monitorear |
| `--direction` | `LONG` o `SHORT` |
| `--entry` | Precio de entrada ejecutado |
| `--sl` | Precio del Stop Loss activo |
| `--tp1` / `--tp2` | Targets de Take Profit (si aplica) |
| `--ts-activation` | Precio donde se activa el Trailing Stop |
| `--ts-callback` | Callback % del Trailing Stop |
| `--capital` | Capital invertido en USD |
| `--leverage` | Apalancamiento aplicado |
| `--interval` | Minutos entre chequeos (default 5) |

---

## Salidas por stdout (Monitor tool las intercepta)

```
[TICK] 2026-04-27T10:15:00 | precio=88.50 | rsi15m=52.3 | pnl=+2.2% | estado=watching
[ALERT:LOSS_EXIT] precio=93.10 rsi15m=68.4 — adverso +2.9% + RSI confirma SHORT fallido
[ALERT:PROFIT_EXIT] precio=83.20 rsi15m=38.1 — profit +8% + RSI divergencia alcista
[INFO:POSITION_CLOSED] TP/TS disparado por Binance — posición cerrada. Terminando script.
```

- `TICK`: log normal, Claude no actúa
- `ALERT:*`: Claude Code Monitor lo captura → Claude evalúa con contexto fresco
- `INFO:POSITION_CLOSED`: script detecta que no hay posición abierta → termina limpio

---

## Aprendizajes del test (2026-04-17)

- `closePosition: true` en AlgoOrder se auto-cancela cuando se cierra la posición — no necesita cancelación manual
- `closePosition: false` con `quantity` fija sí requiere cancelación manual si se cierra la posición por otra vía
- `BinanceCustomFuturesCancelAlgoOrder` requiere `symbol` además del `algoId` — pasar siempre ambos
- El ciclo completo cron 1min → 30s → MARKET → AlgoOrders funciona end-to-end en producción

---

## Mejoras futuras (pendientes)

- Entrada escalonada (2-3 LIMIT en cascada) en lugar de MARKET puro — mejor precio promedio
- Tamaño dinámico según ATR o volatilidad del símbolo
- Integración con Lambda de Manuel para correr monitor.cjs overnight sin VS Code abierto

---

## Ojo de Halcón V2 — Arquitectura Híbrida Detector + Claude

> Versión mejorada que separa el trabajo mecánico del juicio de momentum.
> Scripts: `scripts/monitor/detector-v2.cjs` + `scripts/monitor/monitor-v2.cjs`
> No reemplaza V1 — es un modo alternativo para Pilar 2 con análisis de Claude en el loop.

### Problema que resuelve

V1 confía 100% en reglas mecánicas para decidir la entrada. El juicio de Claude sobre
momentum real (estructura BTC, funding, noticias, contexto de ciclo) no participa.
V2 usa el detector mecánico para filtrar el ruido y llama a Claude solo cuando hay algo real.

### Flujo completo

```
FASE 0 — Detector continuo (detector-v2.cjs, cron 5min)
  ↓  BB(4,4) + BB(20,2) toca banda + vela de señal
  ↓  ALERT:SHORT:BB_SIGNAL o ALERT:LONG:BB_SIGNAL

FASE 1 — Claude analiza (activación 1, plena capacidad)
  Recibe snapshot compacto: precio, RSI, pump24h, vol, funding,
  BTC bias 1h, SMC bias del símbolo, OB activo, CHoCH reciente.
  Claude evalúa el momentum real y decide:
    A) "Entrada ahora" → coloca órdenes → FASE 3
    B) "Esperar condición X" → escribe regla en detector-v2-state.json → FASE 2
    C) "Sin setup" → vuelve a FASE 0 (detector sigue corriendo)

  Formato de estado condicional que Claude escribe:
  {
    "mode": "conditional",
    "symbol": "SOLUSDT",
    "condition": "RSI_CROSS_ABOVE:72",   ← o PRICE_ABOVE:X, PRICE_BELOW:X, BB_SHORT, etc.
    "expires_ts": [ts + 4 horas],
    "context": "Espero RSI confirme rechazo antes de entrar SHORT"
  }

FASE 2 — Detector en modo condicional (cron 1min)
  Evalúa la regla que dejó Claude.
  Cuando se cumple → ALERT:CONDITIONAL_MET + context
  Claude se reactiva, re-valida en fresco, decide entrada o descarta.

FASE 3 — Órdenes ejecutadas
  Claude coloca: LIMIT/MARKET + SL + TP via AlgoOrder (sin trailing stop — V4 finding)
  Claude pasa al monitor los parámetros de estructura:

  node monitor-v2.cjs \
    --symbol=SOLUSDT --side=SHORT \
    --entry=152.30 --sl=155.37 --tp=145.41 \
    --capital=200 --leverage=7 \
    --ob-high=151.20 --ob-low=150.10 \   ← zona OB de la entrada (si aplica)
    --choch=153.50 \                     ← nivel CHoCH de referencia (si aplica)
    --rsi-entry=74.2                     ← RSI al momento de entrada

FASE 4 — Monitor post-entrada (monitor-v2.cjs, 0 tokens entre ticks)
  Cada 5min evalúa 3 tipos de invalidación de estructura:

  [A] OB consumido: precio cierra MÁS ALLÁ del OB → tesis rota
      SHORT: close > ob_high → ALERT:STRUCTURE:OB_BROKEN
      LONG:  close < ob_low  → ALERT:STRUCTURE:OB_BROKEN

  [B] RSI bounce: RSI vuelve > RSI_entrada + delta, precio en pérdida
      Confirma que el comprador/vendedor es real → ALERT:STRUCTURE:RSI_BOUNCE

  [C] CHoCH flip: nuevo HH post-entrada (SHORT) o LL post-entrada (LONG)
      Bias estructural cambió → ALERT:STRUCTURE:CHOCH_FLIP

  + Alertas estándar: ALERT:LOSS_EXIT, ALERT:PROFIT_EXIT, INFO:POSITION_CLOSED
```

### Por qué sin Trailing Stop (hallazgo backtest V4)

El TS corta profits antes de que alcancen el TP, mientras el SL siempre se ejecuta completo.
Resultado: R:R real degrada de 2:1 teórico a 0.7-0.9x en práctica → modelo pierde.
Sin TS, con TP/SL puros: R:R 1.65x real en períodos bajistas (+38% en may-jul 2022).
La salida anticipada por invalidación de estructura reemplaza al TS con mejor información.

### Activación V2

```
"Activá Ojo de Halcón V2 en [SÍMBOLO] — estrategia [SHORT/LONG/ambas] — capital $[X]"
```

Claude lanza `detector-v2.cjs --symbol=SÍMBOLO` como cron, y queda en modo Monitor
escuchando los ALERT:* que el detector emite. El flujo desde ahí es el descrito arriba.

### Diferencias clave V1 vs V2

| | V1 | V2 |
|---|---|---|
| Detección | Claude via cron TWAP | detector-v2.cjs |
| Filtros entrada | Solo mecánicos | Claude evalúa momentum real |
| Reglas condicionales | No | Sí (state file) |
| Monitor | monitor.cjs | monitor-v2.cjs |
| Invalidación estructura | No | Sí (OB/RSI/CHoCH) |
| Trailing stop | Sí | No (salida por estructura) |
| Sides | SHORT o LONG (separado) | LONG y SHORT en mismo detector |

---

## Monitor de errores críticos del Motor

El motor NestJS (`scripts/motor/`) corre 24/7 via PM2 (nombre: `motor`).
Desde **mayo 2026** tiene integrado un sistema de alerta ante fallos críticos de ejecución.

### Qué cubre

Cuando falla cualquiera de estos puntos, el motor escribe en `scripts/motor/data/trade-error.log` **y** emite por stdout la línea `ALERT:TRADE_ERROR: ...`:

| Contexto | Cuándo se dispara |
|---|---|
| `MARKET_ENTRY` | Fallo al colocar la orden de entrada |
| `SL_ALGO` | Fallo al colocar el Stop Loss via AlgoOrder |
| `TP_ALGO` | Fallo al colocar el Take Profit via AlgoOrder |
| `CLOSE_MARKET` | Fallo al cerrar posición por MAX_TIME |
| `CANCEL_ALGO` | Fallo al cancelar una orden algo |
| `MAX_TIME_CLOSE` | Excepción en el cierre automático por tiempo |

### Formato del log

```
[2026-05-01T03:12:44.521Z] [MARKET_ENTRY ADAUSDT SHORT] ERROR: Binance error -1001: ...
[2026-05-01T03:13:02.100Z] [SL_ALGO ADAUSDT SHORT] ERROR: Binance error -2019: ...
```

### Cómo funciona (sin scripts extra)

El motor tiene un `fs.watch` nativo sobre `trade-error.log` — usa eventos del OS, 0% CPU cuando no hay errores. Cuando detecta un cambio en el archivo, lee la última línea y la emite por stdout:

```
ALERT:TRADE_ERROR: [2026-05-01T03:12:44Z] [MARKET_ENTRY ADAUSDT SHORT] ERROR: Binance error -1001: ...
```

**No hay ningún proceso extra.** El watcher vive dentro del motor.

### Cómo activar el Monitor de Claude Code sobre errores

En la sesión donde se active Ojo de Halcón V2 para operar overnight, configurar un segundo Claude Code Monitor apuntando al stdout del proceso `motor` de PM2, con patrón `ALERT:TRADE_ERROR`.

**Pasos exactos:**

1. Confirmar que el motor está online: `pm2 status` → `motor` debe estar `online`
2. En Claude Code: crear Monitor sobre el proceso `motor` con patrón `ALERT:TRADE_ERROR`
   - El stdout del motor en PM2 está en el log: `pm2 logs motor --raw`
   - El Monitor Tool de Claude Code escucha ese stdout directamente
3. Si llega `ALERT:TRADE_ERROR` → Claude se despierta con el contexto del error, evalúa si requiere intervención manual y notifica

**Lo que Claude hace al despertar:**
- Lee el mensaje de error completo
- Evalúa si la posición quedó sin SL/TP (riesgo real) o si fue un error transitorio
- Reporta qué pasó y qué acción tomar (intervención manual / recolocar orden / cerrar posición)
- El usuario recibe el reporte cuando retome la sesión

### Verificar que el watcher arrancó

Al hacer `pm2 logs motor --lines 20` después de un restart, debe aparecer:
```
[ExecutorService] Watcher trade-error.log activo
```

---

## Activación

Para activar Ojo de Halcón en una sesión:

```
"Activá Ojo de Halcón en [SÍMBOLO] — estrategia [A/LONG] — capital $[X]"
```

Claude crea el cron, define las condiciones, ejecuta autónomamente y lanza el monitor post-entrada.
No se necesita ninguna confirmación adicional hasta que Claude reporte el resultado o llegue una alerta de salida.

> **Nota operativa:** Cuando Ojo de Halcón está activo, el usuario NO está disponible.
> Claude reporta cada paso aquí mismo (en el chat) pero NO hace preguntas ni espera respuesta.
> Cualquier consulta bloquearía la estrategia por completo — está prohibido preguntar durante la ejecución.
