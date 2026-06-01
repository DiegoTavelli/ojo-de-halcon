# EMA Pullback — Plan de Backtesting

> Estado: pendiente de implementación
> Principio: cambiar solo el detector de señal, reusar todo lo demás

---

## ⚠️ Expectativa correcta del backtest sin CI

La investigación mostró que sin filtro de régimen, el WR base es ~48%.
**El backtest "a ciegas" (sin CI) probablemente dará números cercanos a 50%.**

Esto NO invalida la estrategia. Lo que buscamos en Fase 1:
1. Confirmar que el número es realmente ~48-52% (validación del modelo)
2. Identificar en qué contextos sube (días trending, pares específicos)
3. Tener datos empíricos propios antes de añadir el CI

Si el backtest sin CI da 60%+, hay algo que está filtrando implícitamente
(períodos trending del año, pares con tendencias fuertes) — hay que entenderlo.

---

## Filosofía — igual que la primera estrategia

El primer backtest de Colibrí corrió ciego: señales BB → RSI filter → TP/SL, sin CI,
sin modo switch. Primero se validan los números de las señales puras, después se afina.

El EMA pullback backtest sigue el mismo principio:
- Sin CI (no hay modo switch en la primera fase)
- Sin ajuste por régimen de mercado
- Solo: ¿estas señales EMA tienen edge positivo?

Si el backtest a ciegas muestra WR > 55% y PnL positivo → vale la pena construir
el scanner de producción. Si no → revisar las condiciones antes de invertir en código.

---

## Estructura de archivos

```
scripts/backtesting/pilar2-direccional/ema-pullback/
  ├── sim/
  │   ├── backtest-runner.ts        ← COPIA del colibri, cambia solo el detector
  │   ├── ema-signal.sim.ts         ← NUEVO — detecta EMA pullback en historico
  │   ├── rsi-pattern.sim.ts        ← MISMO (copiar de colibri/sim/)
  │   ├── klines-cache.ts           ← MISMO (copiar de colibri/sim/)
  │   └── rsi-wilder.ts             ← MISMO (copiar de colibri/sim/)
  └── results/
      ├── SOLUSDT-ema-pullback.json
      ├── NEARUSDT-ema-pullback.json
      └── ...
```

---

## `ema-signal.sim.ts` — la única función nueva

Reemplaza la detección de BB touch. Recibe el buffer de klines y el índice actual,
devuelve `{ signal: true/false, direction, score, ema20, rsi15m }`.

```typescript
// ACTUAL (BB):
function detectSignal(klines, i) {
  const bb = calcBB(klines, i, 20, 2);
  if (klines[i].close <= bb.lower) return { signal: true, direction: 'LONG', ... }
  if (klines[i].close >= bb.upper) return { signal: true, direction: 'SHORT', ... }
  return { signal: false }
}

// NUEVO (EMA pullback):
function detectEmaPullbackSignal(klines, i) {
  const ema20 = calcEMA(klines, i, 20);
  const rsi   = calcRSI(klines, i, 14);

  // Condición 1: tendencia bajante confirmada
  const candlesBelow = countCandlesBelow(klines, i, ema20, 5);
  const slopeBearish = (ema20 - calcEMA(klines, i-3, 20)) / ema20 < 0;
  if (!candlesBelow || !slopeBearish) return { signal: false };

  // Condición 2: pullback activo
  const distPct = Math.abs(klines[i].close - ema20) / ema20 * 100;
  const notCrossed = klines[i-1].close < ema20 && klines[i-2].close < ema20;
  if (distPct > 0.3 || !notCrossed) return { signal: false };

  // Condición 3: RSI en zona de pullback
  if (rsi < 50 || rsi > 60) return { signal: false };

  // Condición 4: volumen declinante
  const volPullback = avgVol(klines, i, 3);
  const volBaseline = avgVol(klines, i-3, 10);
  if (volPullback >= volBaseline * 0.80) return { signal: false };

  // Score: base 3 + bonus si hay vela de rechazo
  const rejectionCandle = detectRejection(klines[i], ema20);
  const score = rejectionCandle ? 4 : 3;

  return { signal: true, direction: 'SHORT', score, ema20, rsi15m: rsi }
}
```

El `backtest-runner.ts` llama a `detectEmaPullbackSignal()` en cada iteración en lugar
de la detección BB. Nada más cambia.

---

## Parámetros a testear (variables del experimento)

### Fase 1 — Validación básica (¿tiene edge?)
Correr con parámetros fijos en todos los símbolos:
- Velas mínimas en tendencia: **5**
- Tolerancia al EMA: **0.3%**
- RSI ventana SHORT: **[50, 60]**
- Volumen declinante: **< 80% del baseline**
- TP/SL: **1% / 1%** (igual que Colibrí actual)

### Fase 2 — Calibración (si Fase 1 es positiva)
Variar un parámetro a la vez:
- Velas mínimas: 3 / 5 / 7 / 10
- Tolerancia EMA: 0.2% / 0.3% / 0.5%
- RSI ventana: [48,58] / [50,60] / [45,62]
- Con/sin condición 5 (vela de rechazo obligatoria)

---

## Métricas de output — mismas que backtest BB

El JSON de output tiene los mismos campos que el backtest actual:
```json
{
  "symbol": "SOLUSDT",
  "direction": "SHORT",
  "entry_trigger": "EMA_PULLBACK",
  "entry_price": 81.42,
  "exit_price": 80.60,
  "result": "TP_HIT",
  "pnl_pct": 1.0,
  "ema20_at_signal": 81.89,
  "rsi_at_signal": 54.3,
  "vol_ratio": 0.71,
  "had_rejection_candle": true,
  "score": 4
}
```

Campos adicionales específicos de EMA:
- `ema20_at_signal`: valor del EMA 20 cuando generó la señal
- `ema_dist_pct`: distancia % al EMA
- `candles_below_ema`: cuántas velas llevaba bajo el EMA
- `had_rejection_candle`: si hubo vela de rechazo (condición 5)

---

## Comparación con backtest BB

Una vez tenemos los resultados EMA, comparar contra el backtest BB existente:

| Métrica | BB backtest | EMA backtest |
|---|---|---|
| Win rate global | X% | ? |
| PnL neto | $X | ? |
| Señales por mes | X | ? |
| Avg duración trade | X min | ? |
| SL rate en trending (CI<40) | X% | ? |

La comparación más importante: **¿cuál tiene mejor WR en contexto CI < 40 (trending)?**
Si el EMA supera al BB en esa condición → el switch de régimen está justificado.

---

## Símbolos para el backtest inicial

Mismos que el backtest BB actual:
- **SOLUSDT** — alta liquidez, tendencias claras
- **NEARUSDT** — volatilidad media, good signals
- **AVAXUSDT** — tendencias pronunciadas
- **LINKUSDT** — movimientos de mid-cap

Período: **último año disponible** (mismo que el backtest BB existente para comparar).

---

## Criterio de éxito (Fase 1)

El backtest a ciegas valida la estrategia si:
```
WR ≥ 55%   (margen sobre 50/50 que justifica el spread + fees)
PnL neto > 0  (después de TP 1% y SL 1%)
N señales ≥ 50 por símbolo  (muestra estadísticamente relevante)
```

Si estos 3 criterios se cumplen → construir el scanner de producción.
Si no se cumplen → revisar condiciones de señal antes de invertir en código.

---

## Integración con la UI (futura)

El usuario mencionó el botón "sim" existente en la interfaz de Colibrí.
En el futuro: agregar un selector de estrategia en el sim:
- `BB (actual)` — señales del scanner BB
- `EMA Pullback (nuevo)` — señales del scanner EMA

Por ahora: solo CLI con `npx tsx backtest-runner.ts --symbol=SOLUSDT`.

---

*Creado: 2026-06-01*
