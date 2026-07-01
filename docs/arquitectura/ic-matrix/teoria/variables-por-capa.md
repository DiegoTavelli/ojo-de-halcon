# Variables por Capa — IC Matrix Backtesting

Registro completo de variables disponibles en cada capa S1/S2/S3 para el framework
de backtesting. Esta es la fuente de verdad para diseñar tests y construir la matriz de régimen.

**Última actualización:** 2026-06-30 (incorpora investigación Elder + Cardwell + Force Index)

---

## S1 — Macro Tide (4h)

Variables del contexto 4h, disponibles en `BarContext4h`:

| Variable | Tipo | Descripción | Implementada | Archivo |
|---|---|---|---|---|
| `s1` | BULL/BEAR/NEUTRAL | MACD impulso: EMA13 subiendo + histograma subiendo | ✅ | context-builder.ts |
| `s1_prev` | BULL/BEAR/NEUTRAL | S1 de la vela 4h anterior — detecta flip reciente | ⬜ h98 | context-builder.ts |
| `barsInS1` | number | Velas 4h consecutivas en el régimen S1 actual | ⬜ h98 | h98 inline |
| `rsi4h` | number | RSI Wilder 14 en 4h — posición dentro del ciclo macro | ✅ | context-builder.ts |
| `rsi4hDelta` | number | rsi4h[i] - rsi4h[i-3] — momentum RSI macro (3 barras = 12h) | ⬜ h98 | h98 inline |
| `ema13` (4h) | number | EMA13 en 4h — nivel de referencia Elder | ✅ | context-builder.ts |
| `ema26` (4h) | number | EMA26 en 4h — nivel macro lento | ✅ | context-builder.ts |
| `ema4hDistPct` | number | (precio - EMA13) / EMA13 × 100 — distancia al EMA Elder | ✅ | context-builder.ts |
| `ema4hSlope` | number | EMA13[i] - EMA13[i-1] — dirección del EMA | ✅ | context-builder.ts |
| `macdLine` (4h) | number | EMA12 - EMA26 | ✅ | context-builder.ts |
| `macdSignal` (4h) | number | EMA9 de macdLine | ✅ | context-builder.ts |
| `macdHist` (4h) | number | macdLine - signal | ✅ | context-builder.ts |
| `macdHistSlope` (4h) | number | hist[i] - hist[i-1] — aceleración del impulso | ✅ | context-builder.ts |
| `atr` (4h) | number | ATR Wilder 14 — volatilidad para SL/TP | ✅ | context-builder.ts |

**Variables de contexto temporal (investigación original):**
- `s1_prev` + `barsInS1`: capturan "¿flipeó reciente vs régimen establecido?"
- `rsi4hDelta`: captura "¿venía de nivel alto (agotamiento) o bajo?"
- Escenario de alta calidad: s1_prev=BULL + barsInS1≥8 + rsi4hDelta<-5 + s1=BEAR (reversión documentada por literatura de divergencia RSI)

---

## S2 — Intermediate Wave (1h)

Variables del contexto 1h, disponibles en `BarContext1h`:

| Variable | Tipo | Descripción | Implementada | Archivo |
|---|---|---|---|---|
| `ciRegime` | string/null | LATERAL/GRIS_CLEAN/GRIS_NOISY/TRENDING — CI+ADX 14 | ✅ | context-builder.ts |
| `ci1h` | number | Choppiness Index raw (14 períodos) — antes de clasificar | ✅ | context-builder.ts |
| `adx1h` | number | ADX Wilder raw — fuerza de tendencia 1h | ✅ | context-builder.ts |
| `rsiZone` | string | Zona RSI clasificada: PLATEAU_OB/OS, EXTREME, OB/OS_APPROACH, NEUTRAL | ✅ | context-builder.ts |
| `rsi1h` | number | RSI Wilder 14 en 1h — posición en ciclo intermedio | ✅ | context-builder.ts |
| `rsi1hSlope4h` | number | rsi1h[i] - rsi1h[i-4] — slope 4 barras (gate CIMA) | ✅ | context-builder.ts |
| `s1_1h` | BULL/BEAR/NEUTRAL | MACD impulso en 1h — alineación o divergencia con S1 4h | ✅ | context-builder.ts |
| `ema13` (1h) | number | EMA13 1h | ✅ | context-builder.ts |
| `ema26` (1h) | number | EMA26 1h | ✅ | context-builder.ts |
| `ema1hDistPct` | number | (precio - EMA13_1h) / EMA13_1h × 100 | ✅ | context-builder.ts |
| `ema1hSlope` | number | EMA13_1h[i] - EMA13_1h[i-1] | ✅ | context-builder.ts |
| `macdHist` (1h) | number | Histograma MACD 1h | ✅ | context-builder.ts |
| `macdHistSlope` (1h) | number | hist[i] - hist[i-1] 1h | ✅ | context-builder.ts |
| `forceIndex2_1h` | number | Force Index 2-período — S2 Elder real (precio × volumen) | ⬜ futuro | pendiente |
| `stoch_k_1h` | number | Stochastic %K 14 en 1h — alternativa oscilador S2 | ⬜ futuro | pendiente |
| `stoch_d_1h` | number | Stochastic %D (EMA3 de %K) | ⬜ futuro | pendiente |

**GAP crítico identificado (2026-06-30):**
Force Index es el S2 que Elder diseñó realmente. Nuestro CI+ADX clasifica el régimen
pero no detecta el momento exacto del retroceso (ola). Requiere datos de volumen 1h.
→ Ver [force-index.md](indicadores/force-index.md)

---

## S3 — Trigger Ripple (15m)

Variables del Failure Swing RSI, disponibles en `RawSignal`:

| Variable | Tipo | Descripción | Implementada | Archivo |
|---|---|---|---|---|
| `mechanism` | M1A/CIMA | Tipo de Failure Swing detectado | ✅ | signal-scanner.ts |
| `dir` | SHORT/LONG | Dirección de la señal | ✅ | signal-scanner.ts |
| `m1Rsi` | number | RSI en el pico estructural M1 | ✅ | signal-scanner.ts |
| `score` | 0-8 | Lupa score (rsiHeight + peakCount + timing) | ✅ | signal-scanner.ts |
| `peakCount` | number | Picos RSI ≥55 en las últimas 20 velas | ✅ | signal-scanner.ts |
| `anchorFired` | boolean | true = drop acumulado (≤2 velas), false = VAV (1 vela directa) | ✅ | signal-scanner.ts |
| `obDistPct` | number/undef | Distancia % al Order Block SMC más cercano (solo M1A) | ✅ | signal-scanner.ts |
| `effectiveDrop` | number/undef | Drop total en pp desde pico hasta confirmación (solo CIMA) | ✅ | signal-scanner.ts |
| `fgOk` | boolean | FreshGate: 2 barras 1h opuestas consecutivas bloquean | ✅ | signal-scanner.ts |
| `c0Ok` | boolean | S1 4h alineado con dirección de señal | ✅ | signal-scanner.ts |
| `rsiStrong` | boolean | RSI M1 ≥65 (SHORT) o ≤35 (LONG) | ✅ | signal-scanner.ts |
| `hInWindow` | 0-3 | Posición hora en ventana 4h | ✅ | signal-scanner.ts |
| `rsiShape` | object | Trayectoria y forma del RSI en las 60 velas previas | ✅ | signal-scanner.ts |
| `icTableGateOk` | boolean/undef | Match en IC_TABLES (s1+ciRegime+rsiZone) — producción | ✅ | signal-scanner.ts |

---

## Outcome — resultado del trade

Capturado en simulación:

| Variable | Tipo | Descripción |
|---|---|---|
| `outcome` | TP/SL/LOCK/OPEN | Resultado final del trade |
| `barsToExit` | number | Barras 1m hasta resolución |
| `entryPrice` | number | Precio de entrada real |
| `slPrice` | number | Nivel SL colocado |
| `tpPrice` | number | Nivel TP objetivo |
| `slDistPct` | number | Distancia % del SL al entry |
| `period` | IS/OOS | En qué período cayó la señal |

---

## Guía de uso — cómo agregar variables nuevas

1. **Si es del contexto 4h o 1h:** agregar al interface en `BarContext4h` / `BarContext1h`
   en `framework/data/context-builder.ts` y calcular en `build4hContextMap` / `build1hContextMap`

2. **Si es del contexto 15m (señal):** agregar a `RawSignal` en
   `framework/engine/signal-scanner.ts` y calcular en `scanSignals()`

3. **Si es temporal (historia de barras):** calcular en el test directamente accediendo
   al `map4h` o `map1h` con timestamps anteriores — no contamina el framework base

4. **Si requiere nuevo indicador:** agregar a `framework/indicators/index.ts`
   y documentar en esta carpeta `teoria/indicadores/`
