# H98 — Resultados SOLUSDT | Regime Table Builder

**Fecha:** 2026-06-30
**Símbolo:** SOLUSDT | IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30
**Gates:** c0Ok + fgOk (sin Lupa score, sin h3Ok, sin IC_TABLES)
**Simulación:** 1m real (sin bias 15m) | ATR_MULT=0.05 | RR=1.2 | MAX=24h
**Señales:** 6.966 detectadas → 2.918 con c0Ok+fgOk → 2.910 resueltas

**CSV:** `.cache/h98-solusdt-trades.csv` (2.910 filas, todas las variables S1/S2/S3)

---

## Baseline OOS

| Período | N | WR |
|---|---|---|
| IS | 1.860 | 40.9% |
| OOS | 1.050 | 43.6% |

---

## Análisis marginal — variables individuales (OOS)

Variables ordenadas por Δ WR respecto al baseline 43.6%:

### Mejores variables individuales

| Variable | WR OOS | N | Δ |
|---|---|---|---|
| `rsi1h ≥ 70` | 55.6% | 18 | +11.9pp |
| `barsInS1 ≥ 10` | 53.3% | 15 | +9.7pp |
| `score = 5` | 52.9% | 17 | +9.3pp |
| `ema4hDistPct > 5%` | 52.8% | 53 | +9.2pp |
| `ciRegime = GRIS_CLEAN` | 51.9% | 181 | +8.3pp |
| `peakCount ≥ 3` | 50.3% | 185 | +6.7pp |
| `m1Rsi 70-74` | 50.0% | 18 | +6.4pp |
| `ema4hDistPct 0.5-1%` | 49.7% | 161 | +6.1pp |
| `rsi4h ≥ 70` | 49.1% | 53 | +5.4pp |
| `score ≥ 4` | 49.0% | 51 | +5.4pp |
| `rsiZone = OB_APPROACH` | 49.0% | 49 | +5.4pp |
| `ema4hDistPct ≤ 0.5%` | 48.8% | 207 | +5.2pp |

### Peores variables individuales (evitar)

| Variable | WR OOS | N | Δ |
|---|---|---|---|
| `ciRegime = null` | 30.9% | 55 | -12.7pp |
| `ciRegime = LATERAL` | 31.4% | 51 | -12.2pp |
| `rsi4h < 40` | 37.6% | 210 | -6.0pp |
| `ema4hDistPct 2-5%` | 38.0% | 368 | -5.6pp |
| `peakCount = 1` | 38.6% | 251 | -5.0pp |

**Hallazgo contra-intuitivo:** `ciRegime = LATERAL` es el **peor** régimen (-12.2pp), contradice la literatura que dice "mean-reversion funciona mejor en lateralización". En nuestros datos SOL, LATERAL con CI>62 es una trampa. GRIS_CLEAN (zona ambigua tranquila) es el mejor.

**PLATEAU_OB falla:** `rsiZone = PLATEAU_OB` → 41.3% (-2.4pp). El acercamiento a sobrecompra (OB_APPROACH +5.4pp) funciona, pero quedarse pegado en plateau el edge se pierde.

---

## Combinaciones de 2 variables (OOS, N≥15)

### Top combinaciones

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| GRIS_CLEAN + peakCount≥3 | **66.7%** | 42 | +23.1pp |
| rsi1h≥60 + peakCount≥3 | **66.7%** | 15 | +23.1pp |
| GRIS_CLEAN + rsi4hDelta<-5 | **62.5%** | 16 | +18.9pp |
| score≥4 + peakCount≥3 | **62.5%** | 32 | +18.9pp |
| s1=BULL + macdHist4h<0 | **61.2%** | 67 | +17.6pp |
| TRENDING + score≥4 | **60.0%** | 25 | +16.4pp |
| peakCount≥3 + adx1h<20 | **60.0%** | 55 | +16.4pp |
| peakCount≥3 + CIMA | **58.5%** | 53 | +14.9pp |
| peakCount≥3 + SHORT | **58.1%** | 86 | +14.5pp |

### Peores combinaciones (bloquear)

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| rsi4h<40 + ci1h>62 | **13.3%** | 15 | -30.3pp |
| LATERAL + score<3 | **18.8%** | 32 | -24.8pp |
| LATERAL + SHORT | **20.8%** | 24 | -22.8pp |
| score<3 + ci1h>62 | **24.6%** | 65 | -19.0pp |
| LATERAL + ema4h≤0.5% | **25.0%** | 16 | -18.6pp |

---

## Combinaciones de 3 variables (OOS, N≥12)

### Top combinaciones — las más importantes

| Combinación | WR OOS | N | Δ | Lectura |
|---|---|---|---|---|
| ema4h≤1% + peakCount≥3 + score≥4 | **69.2%** | 13 | +25.6pp | Elder S2 + agotamiento RSI + calidad señal |
| GRIS_CLEAN + peakCount≥3 + SHORT | **68.4%** | 19 | +24.8pp | Régimen + agotamiento + dirección |
| s1=BULL + macdHist4h<0 + GRIS_CLEAN | **68.4%** | 19 | +24.8pp | Divergencia MACD 4h en régimen tranquilo |
| GRIS_CLEAN + peakCount≥3 + s1=NEUTRAL | **67.9%** | 28 | +24.2pp | N más alto del top |
| peakCount≥3 + adx1h<20 + GRIS_CLEAN | **66.7%** | 42 | +23.0pp | **Más robusto: N=42 con +23pp** |
| GRIS_CLEAN + peakCount≥3 + M1A | **65.4%** | 26 | +21.8pp | M1A supera CIMA en este contexto |
| GRIS_CLEAN + peakCount≥3 + ema4h≤1% | **64.9%** | 37 | +21.2pp | |
| peakCount≥3 + adx1h<20 + SHORT | **62.5%** | 24 | +18.9pp | |
| ema4h≤0.5% + rsi4hDelta<-5 + SHORT | **62.5%** | 24 | +18.9pp | Elder puro: precio en EMA + RSI macro cayendo |
| ema4hSlope_up + macdHist4h<0 + GRIS_CLEAN | **62.1%** | 29 | +18.4pp | EMA subiendo pero MACD diverge |
| s1=BULL + macdHist4h<0 + LONG | **60.6%** | 66 | +17.0pp | **N=66 — el más estadístico del top** |

### Peores combinaciones

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| LATERAL + ci1h>62 + SHORT | **20.8%** | 24 | -22.8pp |
| GRIS_NOISY + rsi4hDelta>5 | **28.9%** | 38 | -14.7pp |

---

## Patrón emergente — "la fórmula"

Las combinaciones ganadoras siempre tienen esta estructura:

```
Régimen tranquilo sin fuerza direccional
  (GRIS_CLEAN o adx<20 — mercado en pausa)
+
Agotamiento acumulado del movimiento previo
  (peakCount≥3: múltiples intentos RSI fallidos)
  (macdHist4h<0 con s1=BULL: impulso 4h perdiendo fuerza)
+
Precio en zona de nivel estructural
  (ema4hDistPct ≤ 1%: precio cerca del EMA 4h — Elder S2)
  (rsi4hDelta<-5: RSI macro acelerando en dirección del trade)
```

Esto es Elder Triple Screen funcionando: marea (S1/MACD), ola agotándose (S2/régimen), trigger preciso (S3/Failure Swing).

---

## Limitación crítica — pendiente validar

**Todo esto está calculado con SL/TP micro (0.3-0.5% SL, RR=1.2).**
No sabemos si estos mismos filtros de régimen mantienen o mejoran el WR con SL/TP estructural (1.5-3%).
→ H99 hará este sweep: mismo régimen, múltiples parámetros SL/TP, MAX=72h.

**Solo SOLUSDT.** Con 49 símbolos el N se multiplica pero la validación cross-símbolo es necesaria.

---

## Próximos pasos

1. **H99** — sweep SL/TP (atrMult × rrRatio) sobre las mejores celdas de régimen
2. **H100** — multi-símbolo: replicar h98 en 5-10 símbolos adicionales para validar
3. **Nueva IC_TABLE** — construir la tabla de producción desde estos resultados validados

→ Ver [variables-por-capa.md](../arquitectura/ic-matrix/teoria/variables-por-capa.md)
→ Ver [MESA-DE-TRABAJO-2026-06-30.md](MESA-DE-TRABAJO-2026-06-30.md)
