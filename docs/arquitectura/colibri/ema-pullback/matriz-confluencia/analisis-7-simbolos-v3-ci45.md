# Matriz de Confluencia — 7 Símbolos v3 (CI≤45)
*Generado: 2026-06-02 | CI threshold subido de 42 → 45 | 827 señales × 25 variables*
*Dataset: `matrix-signals-v3-7sym-2026-06.json`*

---

## Tabla maestra

| Símbolo | Señales | /mes | WR base | WR s≥2 | WR s≥3 | WR MACD1h✅ | Mejor combo |
|---|---|---|---|---|---|---|---|
| AVAX | 126 | 9.7 | 53.7% | 54.8% | **60.0%** | 59.1% | CI<35+MACD1h = **78.6%** |
| APT | 118 | 9.1 | 52.5% | 54.9% | **59.1%** | 55.9% | CI<35+MACD1h = **69.2%** |
| SOL | 138 | 10.6 | 52.2% | 51.9% | 54.0% | 56.5% | MACD1h+sqz≥5v = **58%** |
| SUI | 126 | 9.7 | 52.5% | 53.7% | 53.3% | 55.7% | MACD1h+score≥2 = **56.1%** |
| DOT | 111 | 8.5 | 50.9% | 51.7% | 52.8% | 53.5% | CI<35+MACD1h = **62.5%** |
| LINK | 118 | 9.1 | 48.7% | 51.2% | 51.5% | 56.6% | LONG+MACD1h>0 = **69.2%** |
| NEAR | 90 | 6.9 | 50.0% | 51.3% | 53.8% | 51.4% | LONG+MACD1h>0 = **55.3%** |
| **TOTAL** | **827** | **64** | **51.6%** | **52.8%** | **55.1%** | **55.6%** | **MACD1h✅+score≥2 = 55.1%** |

---

## Impacto de subir CI de 42 → 45

| Métrica | CI≤42 (v1) | CI≤45 (v3) | Cambio |
|---|---|---|---|
| Señales totales (4 símbols) | 271 | ~481* | +77% |
| Señales/mes totales | ~21 | **64** (7 símbols) | +3x |
| WR base agregada | ~53% | 51.6% | -1.4% |
| WR MACD1h alineado | 58.9% | 55.6% | -3.3% |
| WR MACD1h no alineado | 30.9% | 40.0% | +9.1% |

*Comparación ajustada — CI≤45 genera más señales pero de menor calidad marginal.
La WR baja levemente pero la frecuencia es 3x mayor. PnL total acumulado sube mucho.

---

## Score T1 agregado — los 7 símbolos

| Score | N | WR | PnL | Δ vs base |
|---|---|---|---|---|
| 0 | 34 | 44.1% | -4% | -7.5% |
| 1 | 144 | 47.9% | -6% | -3.7% |
| **2** | **329** | **50.6%** | **+4%** | -1.0% |
| **3** | **283** | **54.0%** | **+22%** | +2.4% |
| **4** | **37** | **63.9%** | **+10%** | +12.3% |
| ≥2 | 649 | 52.8% | +36% | +1.2% |
| ≥3 | 320 | 55.1% | +32% | +3.5% |

**Score 4 es el outlier positivo:** 63.9% WR con 37 trades. N todavía chico pero consistente.
**Score 2 por sí solo no tiene edge real** (-1% PnL) — pero en combinación con MACD1h sí.

---

## MACD 1h — la regla más universal de los 7 símbolos

| Condición | N | WR | PnL | Δ |
|---|---|---|---|---|
| MACD1h alineado | 612 | **55.6%** | **+68%** | +4.0% |
| MACD1h no alineado | 215 | 40.0% | **-42%** | -11.6% |
| LONG + MACD1h>0 | 295 | **57.2%** | **+42%** | +5.6% |
| SHORT + MACD1h<0 | 366 | 51.0% | +7% | -0.6% |

**El MACD1h no alineado destruye PnL:** -42% acumulado en 13 meses. Es la regla de veto más clara.
**LONG + MACD1h>0 es el setup más limpio:** 57.2% WR, +42% PnL, 295 trades.

---

## Clasificación por símbolo con CI≤45

### TIER 1 — Edge claro

**AVAX** — El más predecible
- CI<35 + MACD1h✅: **78.6% WR** (N=14) — no cambia con CI=45
- MACD1h✅ + score≥3: **61.2% WR** (N=49)
- 9.7 señales/mes, equilibrado SHORT/LONG

**APT** — Sorpresa del batch
- CI<35 + MACD1h✅: **69.2% WR** (N=13)
- score=4: **85.7% WR** (N=7) — muestra chica pero llamativa
- MACD1h✅ + score≥3: **60.5% WR** (N=43) — muestra sólida
- SHORT sesgado (74 vs 44 LONG) — APT tiende a caer más que subir en el período

### TIER 2 — Edge moderado, requiere filtros

**SOL**
- Mejor combo: MACD1h✅ + sqz≥5v → **58% WR** (N=52)
- Score 3 solo da +2.3% Δ — el score no discrimina bien en SOL
- SHORT + MACD1h>0 da 60% WR (contra) — anomalía a investigar

**SUI**
- LONG + MACD1h>0: **59.5% WR** (N=39) — solo LONG funciona bien
- Score no discrimina: score 3 y 4 similares a base
- Patrón similar a LINK: funciona mejor en una dirección

**LINK**
- LONG + MACD1h>0: **69.2% WR** (N=40) — el mayor WR de la tabla
- SHORT + MACD1h<0: **41.7% WR** — perdedor. No operar SHORT en LINK con T1.
- LONG + MACD1h<0 (contra): **20% WR** — regla dura, nunca

### TIER 3 — Edge marginal

**DOT**
- Con CI=45 el DOT pierde el edge que tenía con CI=42 (69% → 52.8%)
- El CI entre 42-45 genera ruido en DOT — DOT funciona mejor con CI estricto
- CI<35 + MACD1h✅: 62.5% WR (N=8) — con CI muy bajo sigue funcionando

**NEAR**
- LONG + MACD1h>0: 55.3% WR — ok pero no sobresaliente
- SHORT estructura problemática: SHORT + MACD1h<0 solo 45.9%
- 6.9 señales/mes — el menos frecuente

---

## Hallazgos nuevos con 7 símbolos

### 1. Score 4 es el más discriminante de todos
Con CI=45 y 7 símbolos, score=4 tiene **63.9% WR en 37 trades**. Es la primera vez que el
score máximo supera al score 3 de forma consistente. La muestra sigue siendo chica pero
el patrón aparece en múltiples símbolos (APT: 85.7%, LINK: 75%, AVAX: 60%).

### 2. LONG es universalmente mejor que SHORT con el modelo T1
| Dirección | N | WR | PnL |
|---|---|---|---|
| LONG + MACD1h>0 | 295 | **57.2%** | +42% |
| SHORT + MACD1h<0 | 366 | 51.0% | +7% |

Los LONG con MACD1h positivo tienen +6.2% WR y 6x más PnL que los SHORT.
Los SHORT son marginales — el modelo T1 captura mejor el momentum alcista.

### 3. Símbolos LONG-only con T1: LINK y SUI
LINK: LONG 69.2% WR / SHORT 41.7%
SUI: LONG 59.5% WR / SHORT 50%
→ En estos dos símbolos, solo operar LONG con el modelo T1.

### 4. APT SHORT es fuerte — el único SHORT sólido
APT SHORT + MACD1h<0: **56.5% WR** (N=62), +8% PnL.
APT tiene sesgo SHORT en el período (74 SHORT vs 44 LONG) y el modelo lo captura.

---

## Frecuencia — el problema resuelto

Con CI=45 y 7 símbolos: **64 señales/mes totales**.
Con filtro MACD1h alineado: **~47 señales/mes** (74% del total).
Con MACD1h✅ + score≥2: **~43 señales/mes** a 55.1% WR.

Comparado con el Colibrí BB actual (~16/mes en SOL solo):
**El nuevo modelo con 7 símbolos genera 3x más señales** con WR comparable.

---

## Reglas duras universales (los 7 símbolos)

| Regla | Evidencia |
|---|---|
| NUNCA LONG cuando MACD1h<0 | LONG+MACD1h<0: 20-43% WR en todos los símbolos |
| NO operar SHORT en LINK con T1 | SHORT LINK: 41.7% WR, -8% PnL |
| Score ≤ 1 → no operar | 47.9% WR, -6% PnL acumulado |
| DOT requiere CI estricto (<42) | Con CI=45 cae de 69% → 52.8% |
| APT SHORT funciona, APT LONG menos | SHORT APT: 56.5% vs LONG APT: 53.8% |

---

## Diseño de scoring por símbolo — propuesta

Basado en los datos, el score ponderado por símbolo sería:

```
AVAX / APT:  MACD1h_aligned × 2 + score_t1 × 1.5 → threshold ≥ 5
LINK / SUI:  solo LONG | MACD1h>0 como gate duro | score_t1 ≥ 2
SOL:         MACD1h_aligned × 1 + sqz_dur≥5 × 2 + slope_fuerte × 2 → threshold ≥ 3
DOT:         CI<42 estricto + MACD1h_aligned × 2 → no relajar CI para DOT
NEAR:        LONG only con MACD1h>0, SHORT solo si score≥3
```

---

*Creado: 2026-06-02 | 827 señales | 7 símbolos | CI≤45 | ~13 meses*
*Próximo paso: populate con hora/día/mes sobre este dataset para filtros adicionales*
