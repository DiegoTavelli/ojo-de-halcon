# Matriz de Confluencia — Análisis de Correlaciones v1
*Generado: 2026-06-02*
*Modelo: BB+KC(TTM)+CI+EMA20/50+MACD1h | TP1%/SL1% | Cooldown 3v*
*Scripts: `ema-bb-matrix-v1-2026-06.cjs` + `matrix-correlations-avax/sol.cjs`*
*Dataset: `matrix-signals-v1-2026-06.json` — 27 variables por señal*

---

## Resumen ejecutivo

| Símbolo | Período | Señales | WR base | WR con MACD1h✅ | WR MACD1h✅+score≥3 |
|---|---|---|---|---|---|
| AVAX | 13 meses | 74 | 57.5% | 67.3% | **74.2%** |
| SOL | 13 meses | 71 | 48.5% | 51.0% | 50.0% |
| DOT | 62 días | 7 | — | — | insuficiente |

**AVAX tiene edge real y medible. SOL es estructuralmente más difícil — el modelo funciona pero el edge es menor.**
DOT con 62 días no tiene muestra estadística — se necesitan al menos 6 meses de datos.

---

## AVAXUSDT — análisis completo (74 señales, 13 meses)

### Pearson: ranking de poder predictivo

| Rank | Variable | r | Interpretación |
|---|---|---|---|
| 1 | `macd1h_aligned` | +0.344 | ████████ La más poderosa |
| 2 | `t1_score` | +0.280 | ██████ Segunda |
| 3 | `sqz_dur` | +0.160 | ███ Duración squeeze ayuda |
| 4 | `vol_ratio_exp` | +0.153 | ███ Vol expansión |
| 5 | `bb_width_pct` | +0.112 | ██ Ancho BB |
| 6 | `slope20_pct` | +0.102 | ██ Fuerza slope |
| 7+ | resto | <0.10 | Marginal |

### MACD 1h — el discriminador más potente

| Condición | N | WR | Δ vs base |
|---|---|---|---|
| MACD1h alineado (growing+dir) | 55 | **67.3%** | +9.8% |
| MACD1h no alineado | 18 | 27.8% | **-29.7%** |
| MACD1h < 0 + LONG (contra) | 6 | 16.7% | **-40.8%** |
| MACD1h > 0 + LONG | 31 | 67.7% | +10.2% |
| MACD1h < 0 + SHORT | 27 | 59.3% | +1.8% |

**Regla dura:** MACD1h < 0 + LONG en AVAX → 16.7% WR. **Nunca entrar LONG contra el MACD 1h.**

### Score T1 — el salto cuántico está en el 3

| Score | N | WR | PnL | Δ |
|---|---|---|---|---|
| 0 | 3 | 0.0% | -3% | -57.5% |
| 1 | 11 | 45.5% | -1% | -12.0% |
| 2 | 27 | 51.9% | +1% | -5.6% |
| **3** | **27** | **74.1%** | **+13%** | **+16.6%** |
| 4 | 5 | 60.0% | +1% | +2.5% |

Score 3 → score 4 no mejora, incluso baja. El cuarto factor promedia hacia abajo.
**Threshold operativo: score ≥ 3.**

### CI — zona muerta identificada entre 35-38

| Rango CI | N | WR | Δ |
|---|---|---|---|
| CI < 30 | 6 | 66.7% | +9.2% |
| CI 30-35 | 10 | **70.0%** | +12.5% |
| CI 35-38 | 10 | **40.0%** | **-17.5%** |
| CI 38-42 | 47 | 57.4% | -0.1% |

El rango CI 35-38 es una trampa: peor que el base. Señal en este rango → calidad baja.
**El rango de oro de CI es 30-35.**

### Vol en expansión — no es lineal

| Vol ratio | N | WR | Δ |
|---|---|---|---|
| < 0.8x (muy bajo) | 3 | 33.3% | -24.2% |
| 0.8-1.0x | 6 | 50.0% | -7.5% |
| 1.0-1.2x | 3 | 66.7% | +9.2% |
| 1.5-2.0x | 9 | 33.3% | **-24.2%** |
| ≥ 2.0x (spike) | 52 | **63.5%** | +6.0% |

Los spikes de vol 1.5-2.0x son peores que el baseline. Vol muy bajo (<0.8x) también es malo.
**Vol ≥ 2.0x (spike real de breakout) o vol en rango 1.0-1.2x son los mejores.**

### Slope EMA20 — el débil es perdedor

| Slope | N | WR | Δ |
|---|---|---|---|
| débil (Q1, <0.14%) | 19 | 36.8% | **-20.7%** |
| medio (Q2-Q3) | 36 | 66.7% | +9.2% |
| fuerte (Q4, >0.26%) | 18 | 61.1% | +3.6% |

Slope débil = señal sin convicción. El rango medio es paradójicamente el mejor.

### Combinaciones ganadoras para AVAX

| Combinación | N | WR | PnL | Δ |
|---|---|---|---|---|
| CI<35 + MACD1h✅ | 14 | **78.6%** | +8% | +21.1% |
| MACD1h✅ + score≥3 | 31 | **74.2%** | +15% | +16.7% |
| MACD1h✅ + score≥3 + E50✅ | 22 | 72.7% | +10% | +15.2% |
| MACD1h✅ + E50✅ | 33 | 69.7% | +13% | +12.2% |
| MACD1h✅ + sqz≥5v | 26 | 69.2% | +10% | +11.7% |

---

## SOLUSDT — análisis completo (71 señales, 13 meses)

### Pearson: ranking de poder predictivo

| Rank | Variable | r | Interpretación |
|---|---|---|---|
| 1 | `kc_width_pct` | +0.159 | ███ KC width ayuda más que MACD |
| 2 | `bb_width_pct` | +0.148 | ███ Ancho BB |
| 3 | `macd1h_aligned` | +0.085 | ██ MACD1h — mucho menor que AVAX |
| 4 | `vol_ratio_exp` | -0.078 | ██ Vol: relación **inversa** en SOL |
| 5-12 | resto | <0.06 | Marginal o ruido |

**Diagnóstico estructural de SOL:** el MACD1h tiene r=+0.085 vs r=+0.344 en AVAX.
En SOL el MACD 1h aporta mucho menos. El modelo de AVAX no es transferible directamente a SOL.

### MACD 1h en SOL — efecto menor pero dirección veto sigue válida

| Condición | N | WR | Δ |
|---|---|---|---|
| MACD1h alineado | 51 | 51.0% | +2.5% |
| MACD1h no alineado | 17 | 41.2% | -7.3% |
| MACD1h < 0 + LONG (contra) | 9 | 33.3% | **-15.2%** |
| MACD1h > 0 + LONG | 27 | 55.6% | +7.1% |

El veto de MACD1h contra sigue válido (-15.2%), pero el boost positivo es menor (+2.5% vs +9.8% en AVAX).

### Score T1 en SOL — prácticamente plano

| Score | N | WR | Δ |
|---|---|---|---|
| 1 | 6 | 33.3% | -15.2% |
| 2 | 24 | 45.8% | -2.7% |
| **3** | **31** | **51.6%** | +3.1% |
| 4 | 6 | 50.0% | +1.5% |

El score 3 sigue siendo el mejor pero el salto es +3.1% vs +16.6% en AVAX. Mucho menor.

### Hallazgo clave SOL: Slope fuerte es el mejor predictor

| Slope | N | WR | Δ |
|---|---|---|---|
| débil (Q1) | 17 | 41.2% | **-7.3%** |
| medio (Q2-Q3) | 34 | 44.1% | -4.4% |
| **fuerte (Q4, >0.32%)** | **17** | **64.7%** | **+16.2%** |

En SOL, la variable más poderosa es el slope fuerte — no el MACD 1h.
Esto sugiere que SOL responde a momentum local más que a bias macro.

### CI en SOL — el rango 30-35 **no** es el mejor

| Rango CI | N | WR | Δ |
|---|---|---|---|
| CI < 30 | 8 | **62.5%** | +14.0% |
| CI 30-35 | 9 | 44.4% | -4.1% |
| CI 35-38 | 9 | 55.6% | +7.1% |
| CI 38-42 | 41 | 43.9% | -4.6% |

En SOL, solo CI < 30 tiene edge positivo. El rango 30-35 que era oro en AVAX, en SOL es negativo.

### Combinaciones en SOL

| Combinación | N | WR | Δ |
|---|---|---|---|
| MACD1h✅ + sqz≥5v | 30 | **56.7%** | +8.2% |
| CI<35 + MACD1h✅ + sqz≥5v | 7 | 57.1% | +8.6% |
| MACD1h✅ + score≥3 + E50✅ | 28 | 42.9% | **-5.6%** |

Las combinaciones de AVAX no funcionan en SOL. E50 alineado + MACD1h en SOL = peor que base.

---

## DOTUSDT — datos insuficientes (7 señales, 62 días)

Solo 7 señales en 62 días — sin estadística válida. Conclusiones no confiables.
Se necesitan al menos 6 meses de datos (descargar 1 año de 15m DOTUSDT) para análisis serio.
**Estado: pendiente de datos.**

---

## Comparativa de variables por símbolo

| Variable | AVAX r | SOL r | Conclusión |
|---|---|---|---|
| macd1h_aligned | **+0.344** | +0.085 | Crítica en AVAX, moderada en SOL |
| t1_score | **+0.280** | +0.036 | Crítica en AVAX, marginal en SOL |
| sqz_dur | +0.160 | +0.038 | Útil en AVAX, marginal en SOL |
| vol_ratio_exp | +0.153 | -0.078 | Útil en AVAX, **inversa** en SOL |
| bb_width_pct | +0.112 | +0.148 | Parecida en ambos |
| slope20_pct | +0.102 | -0.004 | Útil en AVAX, sin efecto en SOL |
| kc_width_pct | +0.064 | **+0.159** | Más útil en SOL que AVAX |

**La lectura más importante:** no hay un modelo universal. Las variables que predicen outcomes en AVAX no son las mismas que en SOL. Esto confirma que el motor necesita calibración por símbolo.

---

## Modelo de score ponderado — propuesta v1

En lugar del score uniforme 0-4 actual, los datos sugieren pesos distintos:

### Para AVAX:
```
score_avax = (macd1h_aligned × 3.4)
           + (t1_score_base  × 2.8)  ← CI<35, sqz≥5v, vol_exp
           + (slope_medio    × 1.0)
Threshold: score_avax > 7 → señal válida
```

### Para SOL:
```
score_sol  = (slope_fuerte   × 3.0)  ← Q4 de slope
           + (macd1h_aligned × 1.0)
           + (sqz_dur≥5v     × 1.0)
           + (ci < 30        × 2.0)  ← solo CI muy bajo
Threshold: score_sol > 4 → señal válida
```

Estos pesos son propuestas a validar en un segundo backtest con el score ponderado.

---

## Reglas duras identificadas (no violar)

| Regla | Símbolo | Dato |
|---|---|---|
| NUNCA LONG cuando MACD1h < 0 | AVAX | 16.7% WR, -40.8% Δ |
| NUNCA LONG cuando MACD1h < 0 | SOL | 33.3% WR, -15.2% Δ |
| No operar con score ≤ 1 | AVAX | score=1: 45.5% WR |
| No operar con slope débil (Q1) | AVAX | 36.8% WR, -20.7% Δ |
| CI zona 35-38 → calidad baja | AVAX | 40.0% WR, -17.5% Δ |
| Vol 1.5-2.0x en AVAX → evitar | AVAX | 33.3% WR — peor que spike |

---

## Próximos pasos

1. **Descargar 1 año de DOTUSDT 15m** y reanalizar
2. **Backtest con score ponderado** — implementar los pesos por símbolo y comparar WR
3. **Separar SHORT vs LONG** por símbolo — NEAR SHORT tiene problema estructural identificado
4. **Ampliar a LINK y LINK** — ya en lista de candidatos Colibrí
5. **Validar visualmente** que score≥3 en AVAX coincide con los triángulos grandes en v5

---

*Creado: 2026-06-02 | Análisis de 188 señales × 27 variables*
*Dataset: `scripts/backtesting/pilar2-direccional/ema-bb-compare/matrix-signals-v1-2026-06.json`*
