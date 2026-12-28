# Variables por Capa — IC Matrix Backtesting

Registro completo de variables disponibles en cada capa S1/S2/S3 para el framework
de backtesting. Esta es la fuente de verdad para diseñar tests y construir la matriz de régimen.

**Última actualización:** 2026-07-04 (incorpora S1 scoring h119/h122, señales S2 h137/h138)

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

### S1 Scoring — capa de scoring sobre el contexto 4h (validado h117–h122, jul-2026)

Esta capa convierte las variables S1 en un score aditivo que cuantifica la calidad del contexto macro. Rango: −4 a +4. **Gate de entrada: score ≥ 2.**

#### macdVote — voto MACD 4h (−2 a +2)

| Condición SHORT | Voto | Condición LONG | Voto |
|---|---|---|---|
| hist bajando + EMA bajando | +2 | hist subiendo + EMA subiendo | +2 |
| hist bajando solo | +1 | hist subiendo solo | +1 |
| hist subiendo + EMA subiendo | −2 | hist bajando + EMA bajando | −2 |
| hist subiendo solo | −1 | hist bajando solo | −1 |

*Voto +2: ambas señales MACD confirman — impulso macro alineado con dirección buscada.*
*Derivado en h117 desde h116 (régimen × dirección × mecanismo).*

#### emaVote — voto EMA 4h (−2 a +2)

| Condición SHORT | Voto | Condición LONG | Voto |
|---|---|---|---|
| precio < EMA13 (ema4hDistPct < 0) | +1 | precio > EMA13 (ema4hDistPct > 0) | +1 |
| EMA slope bajando (ema4hSlope < 0) | +1 | EMA slope subiendo (ema4hSlope > 0) | +1 |
| precio > EMA13 | −1 | precio < EMA13 | −1 |
| EMA slope subiendo | −1 | EMA slope bajando | −1 |

*Precio bajo el EMA + EMA cayendo = extensión confirmada = contexto SHORT de calidad.*
*Derivado en h118a. El slope del EMA aporta ~6–11pp adicionales sobre precio solo.*

#### Resultados validados (h119, 3 símbolos IS/OOS)

| Umbral | N SHORT | WR SHORT | WR OOS | N LONG | WR LONG | WR OOS | ΔWR vs baseline |
|---|---|---|---|---|---|---|---|
| score ≥4 | 60 (5%) | 73.3% | 70.8% | 47 (4%) | 78.7% | 80.6% | +19–27pp |
| **score ≥2** | **293 (22%)** | **67.6%** | **67.4%** | **340 (26%)** | **67.9%** | **69.5%** | **+14pp** |
| score ≥1 | 388 (30%) | 65.7% | 66.2% | 422 (32%) | 66.1% | 67.7% | +12pp |
| baseline | 1306 | 53.9% | 54.5% | 1300 | 51.8% | 52.7% | — |

**Gate operativo: score ≥ 2** — retiene 22–26% del universo con +14pp sobre baseline IS/OOS.
RSI 4h fue testeado como tercer indicador (h122); no agrega poder discriminante sobre MACD+EMA.

#### Nota sobre cadencia

El score S1 se recalcula en cada scan horario (HH:00:30) sobre la última vela 4h cerrada.
El S1 4h cambia como máximo cada 4 horas — entre cierres de vela 4h el score es estable.
No requiere cambio de arquitectura respecto al scanner actual.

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

**GAP crítico identificado (2026-06-30, vigente):**
Force Index es el S2 que Elder diseñó realmente. Nuestro CI+ADX clasifica el régimen
pero no detecta el momento exacto del retroceso (ola). Requiere datos de volumen 1h.
→ Ver [force-index.md](indicadores/force-index.md)

---

### S2 Scoring — señales RSI 1h validadas (h137/h138, jul-2026)

Capa de scoring adicional sobre el RSI 1h que cuantifica la posición del precio
dentro del ciclo intermedio. Las señales son **aditivas e independientes** entre sí
(pendiente h139: validación de ortogonalidad). Todas se calculan sobre el array RSI 1h
de velas cerradas y se recalculan en cada scan horario (HH:00:30) — misma cadencia
que `ciRegime`. No requieren cambio de arquitectura.

**Contexto de validación:** 49 símbolos universo IC Matrix, OOS desde 2024-12-01.
Baseline global: SHORT=68.1% (N=10.995) | LONG=65.3% (N=12.469).

#### Señales SHORT validadas

| Señal | Definición | Umbral | Syms+5pp | WR | Δ | EV (RR=1.2) | Test |
|---|---|---|---|---|---|---|---|
| **RPR(1w)** | `rpr(rsi1h, 120 barras)` — percentil del RSI respecto a su rango semanal | ≥ 60 (p60–70) | 33/44 | 78.9% | **+10.8pp** | **+0.238** | h137 |
| **AvgRSI(20h)** | `mean(rsi1h[i-19..i])` — promedio últimas 20 velas 1h | [50, 60] | 29/49 | 74.8% | +6.7pp | +0.178 | h138 |
| **PeakDist(12h)** | `max(rsi1h[i-12..i]) - rsi1h[i]` — caída desde máximo 12h | [25, 30] pp | 25/37 | 75.1% | +7.0pp | +0.182 | h138 |

*Interpretación asimetría SHORT:* el techo se construye lentamente (días). RPR semanal
captura que el RSI está en zona alta respecto al contexto de la semana — señal de
agotamiento de mediano plazo. AvgRSI mide que el promedio horario se sostiene elevado
(momentum lateral comprador que aún no capituló). PeakDist mide la distancia desde el
pico reciente — RSI que cayó exactamente 25-30pp desde su máximo de 12h tiene un pull
estructural sin ser capitulación total.

#### Señales LONG validadas

| Señal | Definición | Umbral | Syms+5pp | WR | Δ | EV (RR=1.2) | Test |
|---|---|---|---|---|---|---|---|
| **RPR(1d)** | `rpr(rsi1h, 24 barras)` — percentil del RSI respecto a su rango diario | ≤ 10 (p0–10) | 40/49 | 78.9% | **+13.6pp** | **+0.299** | h137 |
| **PeakDist(12h)** | `max(rsi1h[i-12..i]) - rsi1h[i]` — caída desde máximo 12h | [20, 25] pp | 33/45 | 76.3% | +11.0pp | +0.216 | h138 |
| **Slope(5h)** | `rsi1h[i] - rsi1h[i-5]` — variación del RSI en 5 velas 1h | [−20, −15] pp | 23/40 | 75.8% | +10.8pp | +0.210 | h138 |

*Interpretación asimetría LONG:* el suelo llega rápido (horas). RPR diario en p0-10
captura que el RSI está en el percentil más bajo del día — suelo diario comprimido.
Slope(5h) mide caída rápida en 5 horas (caída brusca = sobreventa de corto plazo).
PeakDist LONG usa un umbral menor que SHORT porque los suelos son más afilados que los techos.

#### Cadencia y arquitectura de implementación

```
Cada HH:00:30 (scan horario), sobre rsi1h ya calculado:

  rprWeekly  = calcRsiPercentileRank(rsi1hArr, 120)   // 5 días ≈ semana trading
  rprDaily   = calcRsiPercentileRank(rsi1hArr, 24)    // 24 horas
  avgRsi20h  = mean(rsi1hArr.slice(-20))
  peakDist12 = max(rsi1hArr.slice(-12)) - rsi1hArr.at(-1)
  slope5h    = rsi1hArr.at(-1) - rsi1hArr.at(-6)

  s2ScoreShort = (rprWeekly ≥ 60 ? 1 : 0)
               + (avgRsi20h ∈ [50,60] ? 1 : 0)
               + (peakDist12 ∈ [25,30] ? 1 : 0)

  s2ScoreLong  = (rprDaily ≤ 10 ? 1 : 0)
               + (peakDist12 ∈ [20,25] ? 1 : 0)
               + (slope5h ∈ [-20,-15] ? 1 : 0)
```

`calcRsiPercentileRank` implementado en `framework/indicators/index.ts`.
Gate propuesto: s2Score ≥ 1 (relajado, aditivo a S1). Umbral exacto pendiente de h139.

#### Pendiente — h139: validación de ortogonalidad

Correr las 3 señales SHORT y 3 LONG en combinación sobre 49 símbolos.
Mostrar WR + EV por nivel de score (0, 1, 2, 3) para confirmar monotonicidad.
Si score=3 muestra salto adicional sobre score=2 → las señales no son redundantes.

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
