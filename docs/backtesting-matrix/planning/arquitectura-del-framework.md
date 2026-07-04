# Arquitectura del Framework de Backtesting

> **Regla:** actualizar este archivo cada vez que se toca código del framework.
> Es la fuente de verdad sobre qué existe, qué hace y qué estado tiene.
>
> Última revisión: 2026-07-02

---

## Estructura de carpetas

```
scripts/backtesting-matrix/
├── framework/                   ← BASE SÓLIDA — nunca modificar en un experimento
│   ├── data/                    ← Fetching y construcción de contexto
│   ├── engine/                  ← Motores de señal, simulación y features
│   ├── indicators/              ← Indicadores técnicos puros
│   │   └── rsi-shape/           ← Sistema de reconocimiento de forma RSI
│   ├── model/                   ← Detectores y modelos de decisión
│   └── template/                ← Plantilla base para tests
│
├── tests/                       ← Un archivo por experimento (h001..hNNN)
│   └── export-for-ui-backtest.ts ← Test maestro con integración de UI
│
└── data/
    └── cache/
        ├── 1m/                  ← Velas 1m cacheadas por símbolo+mes
        └── (15m y 1h se cargan desde el motor via fetcher)
```

---

## Estado de cada módulo

Leyenda:
- `ACTIVO` — usado en tests vigentes o en el test maestro
- `PENDIENTE` — diseñado, implementado, no integrado aún en ningún test
- `LEGACY` — reemplazado por versión más nueva, tests viejos aún lo usan
- `FALTANTE` — descrito en documentación pero no existe aún

---

## data/

### `fetcher.ts`
**Rol:** Descarga y cachea velas desde Binance (15m, 1h, 4h) en `data/cache/`.
**Estado:** ACTIVO
**Exports:** `fetchBars(symbol, interval, months)` → `Candle[]`
**Usado por:** todos los tests que necesitan datos históricos
**Nota:** la cache 1m vive en `data/cache/1m/` con archivos por símbolo+mes

### `fetcher-1m.ts`
**Rol:** Descarga y cachea velas 1m específicamente.
**Estado:** ACTIVO
**Exports:** `fetchBars1m(symbol, months)` → `Candle[]`
**Usado por:** `export-for-ui-backtest.ts` y tests que simulan el trigger 1m

### `context-builder.ts`
**Rol:** Construye Maps de contexto rico para cada barra 4h y 1h.
El scanner consume estos Maps para lookup O(1) en el loop de señales.
**Estado:** ACTIVO
**Exports:**
```typescript
BarContext4h  // RSI, S1, ATR, EMA13/26, EMA slope, MACD line/signal/hist/slope, hInWindow
BarContext1h  // RSI, S1, EMA13/26, MACD, CI, ADX, rsi1hSlope4h, EMA dist/slope,
              // ciRegime, rsiZone, TSA, tsiBlau (tsi/tsiSignal/tsiAboveSignal/tsiSlope)
build4hContext(bars4h)  → Map<ts, BarContext4h>
build1hContext(bars1h)  → Map<ts, BarContext1h>
lookup4h(map, ts)       → BarContext4h
lookup1h(map, ts)       → BarContext1h
```
**Indicadores calculados en 1h:**
- RSI Wilder 14 — `rsi`
- MACD (EMA13, EMA26, line, signal, hist, histSlope) — `macdLine`, `macdHist`, etc.
- Choppiness Index 14 — `ci`
- ADX Wilder 14 — `adx`
- TSA (Pearson correlation 14) — `tsa`, `tsaSlope`
- TSI Blau (13/7/7 para 1h) — `tsi`, `tsiSignal`, `tsiAboveSignal`, `tsiSlope`
- EMA13 slope y distancia % al precio — `ema1hSlope`, `ema1hDistPct`
- ciRegime (clasificación productiva) — `ciRegime`
- rsiZone (clasificación productiva) — `rsiZone`

**Nota crítica:** `shape1h` NO está en BarContext1h intencionalmente — requiere
serie histórica completa (60+ barras). Debe computarse externamente con
`buildShapeIndex()` de `indicators/rsi-shape/precompute.ts`.

---

## engine/

### `signal-scanner.ts`
**Rol:** Scanner unificado M1A + CIMA — replica el `checkSwing()` de producción al 100%.
**Estado:** ACTIVO
**Exports:**
```typescript
RawSignal     // datos de una señal detectada (ts, dir, m1Idx, entryIdx, m1Bar, ...)
scanSignals(bars15m, bars4h, bars1h, icTable, options) → RawSignal[]
scanCimaSignalsProd()  // legacy, para tests que lo usaban directamente
```
**4 rutas de detección:** M1A VAV / CIMA VAV / M1A Anchor / CIMA Anchor
**Usado por:** todos los tests que corren señales

### `sim-1m.ts`
**Rol:** Réplica fiel del loop `tick()` del trigger de producción, usando velas 1m cacheadas.
**Estado:** ACTIVO (nuevo, reemplaza trigger-sim para tests actuales)
**Exports:**
```typescript
SimParams         // configuración completa (ATR mult, RR, lock, cap, etc.)
DEFAULT_SIM_PARAMS  // ATR=0.05, RR=1.2, lockTriggerFrac=0.70, lockFloor=0.60, cap=4h
buildSim1m(signal, bars15m, bars1m, rsi1mByTs, params) → Sim1mResult
Sim1mResult       // outcome: TP/SL/LOCK/TIMEOUT + timestamps + precios + RSI
```
**Parámetros validados en producción (h70 OOS):**
- `atrMult=0.05`, `rrRatio=1.2`, `lockTriggerFrac=0.70` — NO cambiar sin test
**Nota:** `decoupleTp` (TP sobre distancia base, no sobre SL ensanchado) — experimental

### `trigger-sim.ts`
**Rol:** Simulador de trigger simplificado (ventana única de tiempo, sin loop 1m completo).
**Estado:** LEGACY — reemplazado por `sim-1m.ts` para los tests nuevos
**Usado por:** tests anteriores a h70 (archivados). Mantener para no romper imports.

### `trade-simulator.ts`
**Rol:** Simula outcome de un trade (TP/SL hit) dado entrada, precios 1m, y parámetros SL/TP.
**Estado:** ACTIVO (usado por trigger-sim.ts y directamente en tests)
**Exports:** `simulateTrade(entry, sl, tp, bars1m) → TradeResult`

### `m1m2-simulator.ts`
**Rol:** Simula las fases M1 y M2 del Failure Swing (detección de Peak1 → Trough → Peak2).
**Estado:** ACTIVO
**Exports:** tipos y funciones para tracking del estado M1/M2

### `partial-exit-simulator.ts`
**Rol:** Simula salidas parciales (e.g. sacar el 50% en TP1, dejar el resto correr a TP2).
**Estado:** PENDIENTE — implementado pero no integrado en el test maestro actual
**Pendiente:** integrar cuando se quiera testear estrategias de salida parcial

### `feature-extractor.ts`
**Rol:** Extrae features LEADING del pico M1 — todo medible en o antes de la vela M1.
**Estado:** ACTIVO
**Exports:**
```typescript
SignalFeatures   // 20+ features: rsiPeak, failureSwingPhase, bearishDivergence,
                 // distanceToBBPct, rsi4h, macdHistSlope4h/1h, wickRatio, volRatio,
                 // sessionUTC, peakCount, macd combos, rsi4hDirectional, etc.
extractFeatures(signal, bars15m, ctx4h, ctx1h) → SignalFeatures
```
**Nota:** features CONCURRENTES ya removidas (pullbackRsiDepth, pullbackPricePct)
para evitar spurious correlation

### `smc-engine.ts`
**Rol:** Detecta estructuras SMC (Smart Money Concepts) — CHoCH, BOS, OB, FVG.
**Estado:** ACTIVO
**Exports:** `calcSmc(bars15m) → SmcContext`
**Usado por:** signal-scanner para determinar alineación SMC de la señal

### `drop-anchor.ts`
**Rol:** Evalúa el drop acumulado sobre 2 velas (mecanismo Anchor de IC Matrix).
**Estado:** ACTIVO
**Exports:**
```typescript
DropAnchorState
evalDropAnchor(state, currentBar, rsi, ...) → 'IDLE' | 'WATCHING' | 'FIRED'
```

### `gates.ts`
**Rol:** Gates reutilizables para filtrar señales (Fresh Gate, H3 veto, etc.).
**Estado:** ACTIVO
**Exports:** `freshGateOk(bars15m, signalTs)` y otros gates
**Nota:** `freshGateOk` re-exportado también desde `indicators/index.ts`

### `cima-lupa.ts`
**Rol:** Cálculo de Lupa score para señales CIMA.
**Estado:** ACTIVO
**Exports:** `calcCimaLupa(signal, ctx) → CimaLupaResult`

### `stats.ts` (engine)
**Rol:** Cálculo de estadísticas de un run de backtesting (WR, EV, Lupa breakdown).
**Estado:** ACTIVO
**Exports:** `calcStats(trades) → BacktestStats`

---

## model/

### `detector.ts`
**Rol:** Re-exporta detectM1A y detectCima para backward-compatibility.
**Estado:** ACTIVO (wrapper)
**Exports:** `detectM1A`, `detectCimaProd`, `detectCima` (legacy), stubs MecC/M1B (h33)

### `detector-m1a.ts`
**Rol:** Detector M1A — evalúa si una señal cumple los criterios de M1A con Lupa score.
**Estado:** ACTIVO
**Exports:** `detectM1A(signal, ctx4h, ctx1h, peaks1h, ...) → DetectResult`

### `detector-cima.ts`
**Rol:** Detector CIMA — evalúa si una señal cumple CIMA con effectiveDrop y Lupa score.
**Estado:** ACTIVO
**Exports:** `detectCimaProd(signal, prev1h, effectiveDrop, ...) → DetectResult`

### `lupa-m1a.ts`
**Rol:** Scoring Lupa para M1A (0-8 pts: RSI height, peakCount, timing).
**Estado:** ACTIVO
**Exports:** `calcLupaM1A(rsiPeak, peakCount, timingMs) → LupaM1AResult`

### `lupa-cima.ts`
**Rol:** Scoring Lupa para CIMA (basado en effectiveDrop y contexto).
**Estado:** ACTIVO
**Exports:** `calcLupaCima(effectiveDrop, ...) → LupaCimaResult`

### `lupa-m1b.ts`
**Rol:** Scoring Lupa para M1B (mecanismo eliminado en h35).
**Estado:** LEGACY — M1B fue deprecado. Mantener para que h33 siga compilando.
**Acción futura:** borrar cuando los tests h33 se archiven definitivamente.

### `rsi-memory-1h.ts`
**Rol:** Detección y lookup de extremos locales RSI 1h (picos y troughs).
**Estado:** ACTIVO
**Exports:**
```typescript
Rsi1hExtreme                          // { ts, rsi }
build1hRsiPeaks(bars1h, rsi1h)        // detecta picos locales RSI ≥48
build1hRsiTroughs(bars1h, rsi1h)      // detecta troughs locales RSI ≤52
findMostRecentPeak1h(peaks, signalTs)  // lookup: pico más reciente previo a la señal
findMostRecentTrough1h(...)            // lookup: trough más reciente
LOOKBACK_1H_MS = 16h                   // ventana de búsqueda
```
**Usado por:** CIMA detector (pico 1h para effectiveDrop), M1A (lower high context)
**Reutilización para S2:** estos builders son la BASE de `buildS2Windows()` en s2-fs-1h.ts

### `market-mood.ts`
**Rol:** Contexto de "mood" del mercado (tendencia, funding, sesión).
**Estado:** PENDIENTE — implementado pero uso en tests no verificado
**Acción:** verificar si algún test activo lo importa

### `symbols.ts`
**Rol:** Lista de símbolos válidos del universo IC Matrix (los 49 validados).
**Estado:** ACTIVO
**Exports:** `VALID_SYMBOLS: string[]`

### `stats.ts` (model)
**Rol:** Tipos y helpers estadísticos (diferente de engine/stats.ts).
**Estado:** ACTIVO

---

## indicators/

### `index.ts`
**Rol:** Fuente única de verdad para todos los indicadores. Re-exports del motor productivo.
**Estado:** ACTIVO
**Exports más importantes:**
```typescript
// Del motor productivo (sin duplicar):
calcWilderRsi(closes, period)       → number[]
detectFailureSwing(bars, config)    → FailureSwingResult

// Propios del framework:
ema(values, period)                 → number[]
calcImpulseArray(closes)            → ImpulseState[]  // S1: BULL/BEAR/NEUTRAL
calcMacd(closes)                    → MacdData
calcAtr(candles, period)            → number[]
calcBB(closes, period, mult)        → BBValues
calcChoppiness(candles, period)     → number[]  // CI
calcAdx(candles, period)            → number[]  // ADX
calcTsa(closes, period)             → number[]  // Trend Strength Analysis
calcTsiBlau(closes, fast, slow, sig)→ TsiBlauData  // TSI: { tsi, signal }
freshGateOk(bars15m, signalTs)      → boolean
hourIn4hWindow(ts)                  → 0|1|2|3
```

---

## indicators/rsi-shape/

**Descripción general:** Sistema completo de reconocimiento de forma RSI.
Diseñado para 15m, con parámetros ya anotados para 1h.
Fue testeado en 15m sin resultados contundentes. **Pendiente de probar en 1h como S2.**

### `precompute.ts`
**Rol:** Precomputación eficiente — construye el ZigZag UNA SOLA VEZ y hace lookup O(k) por barra.
**Estado:** PENDIENTE (implementado, no integrado en test maestro aún)
**Exports:**
```typescript
ShapeIndexOptions  // con defaults 15m Y valores sugeridos para 1h:
                   //   zigzagMinReversal: 4.0 (15m) / 5.0 (1h)
                   //   overboughtThresh:  65  (15m) / 60  (1h)
                   //   oversoldThresh:    35  (15m) / 40  (1h)
                   //   trajectoryLookback: 25 (15m) / 20  (1h)
ShapeAtBar         // { shape, trajectory, pivotCount }
buildShapeIndex(rsiSeries, options) → (barIdx: number) => ShapeAtBar
```
**Clave para h112:** llamar con `rsi1hArr` y params 1h para enriquecer ventanas S2.

### `context.ts`
**Rol:** Función principal que ensambla todos los sub-módulos. Uso directo en señales individuales.
**Estado:** PENDIENTE en tests (ACTIVO en motor productivo — importado desde ic-matrix.service.ts)
**Exports:**
```typescript
RsiShapeContext    // objeto completo: trajectory, shape, approachVelocity,
                   // dropVelocity, neckline, recentTokens, patternMatch, etc.
computeRsiShapeContext(rsiSeries, peakBar, options) → RsiShapeContext
```
**Nota:** para backtesting masivo usar `buildShapeIndex()` (precompute.ts) — es 100x más rápido.

### `shape-classifier.ts`
**Rol:** Clasifica la forma global del RSI a partir de pivotes ZigZag.
**Estado:** ACTIVO (usado por precompute.ts y context.ts)
**Formas detectadas:**
```
M_TOP            → doble pico (distribución) — SHORT
V_BOTTOM         → rebote en V desde oversold — trampa SHORT, LONG context
W_BOTTOM         → doble mínimo (acumulación) — LONG
DESCENDING_PEAKS → picos decrecientes (momentum bajista) — SHORT
ASCENDING_VALLEYS → valles crecientes (momentum alcista) — LONG
FAILURE_SWING    → peak → valley → lower peak (el FS de Wilder)
UNDEFINED        → sin patrón claro
```
**Aplicación en 1h (h112):** estos 7 tipos caracterizan la ventana S2 al momento del breach.
Mapa a calidad de ventana: M_TOP+W_BOTTOM+DESC_PEAKS+ASC_VALLEYS → HIGH. FS puro → MEDIUM.

### `zigzag.ts`
**Rol:** Detección de pivotes ZigZag sobre la serie RSI.
**Estado:** ACTIVO (base de shape-classifier y precompute)
**Exports:** `computeZigZagRsi(rsiSeries, minReversal, minBars)`, `Pivot`, tipos

### `trajectory.ts`
**Rol:** State machine de trayectoria RSI (FROM_ABOVE / FROM_BELOW / NEUTRAL, etc.).
**Estado:** ACTIVO
**Exports:** `buildTrajectoryTimeline()`, `Trajectory`, `TrajectoryConfidence`

### `velocity.ts`
**Rol:** Velocidad de acercamiento y caída en el pico RSI (pts/vela).
**Estado:** ACTIVO
**Exports:** `peakVelocityContext()`, `rsiSlope()`, `rsiMovementProfile()`

### `sequence.ts`
**Rol:** Tokenización de pivotes (HP/LP/HV/LV) y matching de secuencias.
**Estado:** ACTIVO
**Exports:** `tokenizePivots()`, `matchSequencePattern()`, `recentTokens()`

### `index.ts`
**Rol:** Re-exports del módulo para uso externo.
**Estado:** ACTIVO

---

## template/

### `backtest-runner.ts`
**Rol:** Plantilla base para tests. Define la estructura mínima de un experimento.
**Estado:** ACTIVO (referencia — los tests la adaptan)

---

## Módulos FALTANTES (planificados, no creados aún)

### `framework/engine/s2-fs-1h.ts` ← IMPLEMENTADO (h111)
**Rol previsto:** Detecta ventanas S2 (Failure Swing en 1h) y las enriquece con contexto.
**Diseño:** `docs/backtesting-matrix/MESA-S2-FS1H.md`, secciones 41-42
**Inputs:** `bars1h`, `rsi1hArr`, `ctx1hMap`, `bars15m` (para fresh RSI 1h)
**Outputs:**
```typescript
interface S2Window {
  breachTs:    number;     // timestamp del breach
  invalidTs:   number;     // timestamp de invalidación
  dir:         'SHORT' | 'LONG';
  m1Rsi1h:     number;     // RSI del pico 1h
  dropPp:      number;     // drop pico→trough (profundidad)
  // Contexto al momento del breach (de ctx1hMap):
  ciRegime1h?: string;
  tsiState?:   string;     // tsiAboveSignal + tsiSlope
  ciDelta?:    number;     // CI actual - CI hace 3 barras (trayectoria)
  ciDirection?: string;    // 'GAINING_TREND' | 'LOSING_TREND' | 'STABLE'
}
buildS2Windows(bars1h, rsi1hArr, ctx1hMap): S2Window[]
findActiveS2Window(windows, signalTs, dir): S2Window | null
```
**Reutiliza:** `build1hRsiPeaks()` / `build1hRsiTroughs()` de `rsi-memory-1h.ts`
**Integración:** `export-for-ui-backtest.ts` — columnas `fs1h*` en CSV

---

## Flujo de datos end-to-end

```
fetcher.ts + fetcher-1m.ts
  ↓ bars15m, bars1h, bars4h, bars1m

context-builder.ts
  ↓ ctx4hMap: Map<ts, BarContext4h>  — RSI/S1/ATR/EMA/MACD por barra 4h
  ↓ ctx1hMap: Map<ts, BarContext1h>  — RSI/S1/CI/ADX/TSI/EMA por barra 1h

rsi-memory-1h.ts
  ↓ peaks1h[], troughs1h[]  — extremos locales RSI 1h

[s2-fs-1h.ts — ACTIVO]
  ↓ s2Windows[]  — ventanas S2 con calidad medida

signal-scanner.ts
  ↓ RawSignal[]  — señales M1A + CIMA detectadas (con S1, gates aplicados)

detector-m1a.ts + detector-cima.ts
  ↓ DetectResult  — ¿fires? + score + lupaM1A/lupaCima

sim-1m.ts
  ↓ Sim1mResult  — outcome: TP/SL/LOCK/TIMEOUT + timestamps

export-for-ui-backtest.ts
  → CSV + UI JSON  — resultado completo con todas las columnas
```

---

## Integración test maestro (`export-for-ui-backtest.ts`)

El test maestro integra TODO y produce:
1. `output/results.csv` — una fila por trade con todas las features
2. `output/ui-data.json` — datos para la UI de backtesting visual

**Columnas actuales del CSV (h110 baseline):**
`ts, dir, mechanism, score, capitalRatio, s1_1h, rsi1h, rsi1hSlope, tsiAboveSignal,
tsiSlope, ema1hSlope, ema4hSlope, anchorFired, c0Ok, fgOk, effectiveDrop,
outcome, pnl, horasClosed, ...`

**Columnas h111 (a agregar):**
`fs1hActive, fs1hDropPp, fs1hM1Rsi, fs1hHorasActiva, fs1hCiRegime, fs1hTsiState,
fs1hCiDelta, fs1hCiDirection`

**Columnas h112 (futuras — RSI Shape 1h):**
`fs1hRsiShape, fs1hRsiShapeQuality` — usando `buildShapeIndex(rsi1hArr, {1h params})`

---

## Parámetros de producción validados

```typescript
DEFAULT_SIM_PARAMS = {
  atrMult:         0.05,    // ← CRÍTICO: no subir sin test (h106-h110 con 0.20-0.30 = WR 30%)
  rrRatio:         1.2,     // validado h70 OOS 74.0%
  lockTriggerFrac: 0.70,
  lockFloorFrac:   0.60,
  cancelTolerance: 2.5,
  entryBuffer:     0.5,
  capMs:           14_400_000,  // 4h
}
```

Gate única activa en el loop principal:
```typescript
if (sig.mechanism === 'CIMA' && sig.effectiveDrop < 5) continue;  // único gate activo
// M1A: sin gate adicional
```

*Actualizado: 2026-07-02*
