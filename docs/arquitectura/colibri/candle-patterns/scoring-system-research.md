# Score System — Investigación y Aplicación al Sistema Actual

**Estado**: Post-investigación. Síntesis de literatura + comparativa con nuestro scoring actual.
**Fecha**: 2026-05-30

---

## Lo que encontró la literatura

### 1. PyQuantLab — el sistema más concreto encontrado (VSA)

La única implementación algorítmica de VSA con scores publicados es PyQuantLab.
Su sistema de scoring por patrón:

| Patrón | Score | Equivalente nuestro |
|---|---|---|
| Stopping Volume / Climax | 4 | vol-ob-aggressive Climax (+3) |
| No Supply / No Demand | 3 | no-demand.condition (+2) |
| Effort to Move Up/Down | 3 | rsi-divergence-depth (+2) |
| Weakness / Strength | 2 | distribution-confirm (+1/+2) |
| Effort Up/Down (contextual) | 1 | — no implementado |

**Threshold de entrada:**
- ≥ 4: entrada de alta confianza (o patrón específico stopping_volume/no_supply)
- ≥ 3: entrada mínima aceptable
- < 3: no entrar

**Diferencia clave con el nuestro:** PyQuantLab agrega un "context score" de las últimas 5 velas
(si venían subiendo, el Climax tiene más contexto). Nosotros no tenemos eso.

---

### 2. Win rates documentados — confirmación por capas

El hallazgo más consistente en toda la literatura:

```
1 indicador solo:        ~40-55% WR
2 confirmaciones:        ~60-70% WR
3+ confirmaciones:       ~70-77% WR
```

Caso más concreto encontrado (TradesViz / ES futures):
- Three White Soldiers solo: ~55-60%
- Three White Soldiers + RSI < 35 filter: **83.33% WR**
- Diferencia: +23-28pp solo por agregar RSI como filtro

Nison (referencia indirecta, citada pero no podemos confirmar):
- Candlesticks solos: 52%
- Candlesticks + soporte/resistencia: 67%
- Diferencia: +15pp

**Patrón consistente:** cada capa de confirmación agrega aproximadamente +10-15pp al WR.

---

### 3. Métodos de combinación — cuál usar

La literatura analizó 3 métodos:

| Método | Descripción | Usado en |
|---|---|---|
| **Additive sum** | Suma simple de scores individuales | PyQuantLab, mayoría de sistemas |
| **Majority vote** | "3 de 5 confirman → entrar" | FMZQuant, sistemas simples |
| **Weighted sum** | Cada indicador tiene peso fijo | Sistemas más complejos |
| **Multiplicative** | Producto de scores | Ningún sistema relevante — inestable |

**Consenso:** additive sum es la más robusta y la que se usa en sistemas serios.
El weighted sum agrega complejidad sin beneficio demostrado (los pesos son arbitrarios
y requieren backtest extenso para calibrar).

**Nuestro sistema usa additive sum** ✅ — alineado con la práctica.

---

### 4. El tradeoff Precisión vs Recall

La investigación de calidad de señal (Macrosynergy, Quant Signals) confirmó:

```
Threshold más alto → más WR por trade → menos trades totales
Threshold más bajo → más trades → menor WR por trade
```

Esto es exactamente lo que hacen nuestros flags `requirePeak2` y `requireConfirmed`:
aumentan el threshold cuando la calidad de la señal es incierta.

El sistema de grados (encontrado en un signal provider):
- **A+**: score ≥ 8.0 → alta precisión, pocos trades, mejor WR
- **A**: score ≥ 6.5 → balance
- **B**: score ≥ 5.0 → más trades, WR moderado

---

### 5. Hallazgos sobre volumen vs precio como señal

Un hallazgo consistente en VSA + ML research:

> "Volume signals should get more weight than pure price/CLV patterns
> because volume is harder to fake and represents real capital commitment."

En nuestro sistema esto ya se refleja implícitamente:
- Señales de vol pueden contribuir hasta +3 (vol-ob-aggressive Climax)
- Señales de CLV/patrón contribuyen hasta +2-3 (Upthrust fuerte)
- No hay sobrepeso artificial a vol — es el score natural del mecanismo

**Conclusión:** nuestra distribución de scores está bien alineada.

---

### 6. Context scoring — lo que NO tenemos (PyQuantLab's key insight)

PyQuantLab agrega al score base de cada patrón un "background context score"
basado en las últimas 5 velas:

```python
# PyQuantLab context logic
for i in range(1, 6):
    if volume[i] > avg_vol and close[i] > open[i]:
        bullish_context += 1
    elif volume[i] < avg_vol and close[i] < open[i]:
        bearish_context += 1

context_score = bullish_context - bearish_context
total_score = base_pattern_score + context_score
```

**Equivalente en nuestro sistema:** podríamos agregar un "momentum context" en el
peak1 evaluator: si las últimas 3-5 velas antes del peak1 eran verdes con vol creciente,
el Buying Climax tiene más contexto estructural → +1.

Esto captura exactamente el **Patrón F** de nuestro análisis visual:
spike después de 4-5 velas verdes consecutivas = BC con contexto fuerte.

---

### 7. Wyckoff UTAD — win rates reales

Estadísticas más concretas encontradas:

```
Distribución Wyckoff resuelve a la baja:  65-70% (cuando se identifica correctamente)
UTAD ocurre en Wyckoff Distribution:      ~60% de los casos
Tasa de fallo del esquema:                ~15% (cuando UTAD está ausente + mercado fuerte)
```

El UTAD de BTC en $71,680 (2024) es un caso documentado de libro donde el patrón
funcionó exactamente como previsto.

**Win rate del UTAD aislado en 15m no está documentado en literatura** —
solo para daily/weekly. En 15m se comprime y el ruido aumenta.

---

## Comparativa: Nuestro sistema vs Literatura

### Peak1 Quality — comparativa de scores

| Condición | Nuestro max | PyQuantLab equiv | ¿Alineado? |
|---|---|---|---|
| vol-ob-aggressive Climax (≥2x) | +3 | Climax = 4 | ✅ Similar |
| vol-ob-aggressive High (1.5x) | +2 | Weakness = 2 | ✅ Similar |
| clv-peak-confirm Fuerte (CLV+spread) | +3 | Upthrust ≈ 3-4 | ✅ Similar |
| clv-peak-confirm Débil (CLV solo) | +1 | Test = 2 | ⚠️ Ligeramente bajo |
| bid-withdrawal confirmado | +1 | Contextual | ✅ Razonable |

**Análisis:** nuestro max score de peak1 ≈ 7 (Climax + Upthrust fuerte + bid).
El threshold para peak1 "válido" es score ≥ 2. Razonable.

### Peak2 Quality — comparativa de scores

| Condición | Nuestro max | PyQuantLab equiv | ¿Alineado? |
|---|---|---|---|
| no-demand vol<1x | +2 | No Demand = 3 | ⚠️ Ligeramente bajo |
| distribution-confirm Climax | +3 | Climax = 4 | ✅ Similar |
| distribution-confirm High+spread | +2 | Weakness = 2 | ✅ Correcto |
| rsi-divergence-depth >12pts | +2 | — (sin equiv.) | ✅ Nuestro diferenciador |
| utad confirmado Climax | +3 | — (sin equiv.) | ✅ Nuestro diferenciador |

**Peak2 max score: ~10** (No Demand + Climax dist + RSI gap 12+ + UTAD climax).
Threshold para "entrada fuerte": score ≥ 4.

### Fresh Candle — comparativa de scores

| Condición | Nuestro max | Literatura |
|---|---|---|
| pullback-magnitude ≥15pts | +1 | Sin equiv. exacto |
| trigger-vol ≥1.5x | +1 | Vol confirmación |
| trigger-clv+spread wide | +2 | Upthrust confirmación |
| candle-pattern Spike/Engulfing | +2 | 65-75% WR separado |

**Fresh candle max score: +6**.
Actualmente informacional (requirePeak2Override = false).

---

## Recomendaciones para el score system

### Recomendación 1: Mantener additive sum ✅

La literatura no muestra beneficio de weighted sum sin calibración extensiva.
Nuestro additive sum es robusto y explicable.

### Recomendación 2: Grade system en lugar de threshold único

En lugar de un solo threshold, el score debería producir un "grado":

```typescript
// Peak2 quality grade (propuesta)
score ≥ 5  → Grade A+ → entrada inmediata en PEAK2_FOUND (alta precisión)
score 3-4  → Grade A  → entrada en PEAK2_FOUND (normal)
score 1-2  → Grade B  → entrada en PEAK2_FOUND + worker más exigente
score ≤ 0  → Grade C  → requireConfirmed = true
score ≤ -2 → Grade D  → ABORT (absorción activa)
```

Esto lo tenemos parcialmente: `requireConfirmed` cuando score < 0. Podría
exponerse el "grade" en el meta del trade para análisis post-hoc.

### Recomendación 3: Context scoring de prior bars (PyQuantLab)

Agregar un "momentum_context" como condición opcional en peak1:

```typescript
// Nueva condición: evalMomentumContext(input)
// Si las últimas 3-5 velas antes del peak1 tenían vol > avg y CLV > 0
// → contexto alcista previo confirma que el peak1 es real distribución
// → score +1 (bonus contextual)
```

Esto implementa el Patrón F de nuestro análisis visual y la hipótesis 2
(BC siempre precede al peak1 del failure swing).

**Prioridad: Media** — agregar cuando tengamos 30+ trades para validar impacto.

### Recomendación 4: Exponer grade en trade log

Agregar al meta de salida de rsi-pattern.filter:

```typescript
peak2Grade: 'A+' | 'A' | 'B' | 'C' | 'D' | null
peak2Score: number
```

Para poder correlacionar WR real con grade en producción.
**Esto permite calibrar thresholds con datos reales** — el objetivo
que la literatura identifica como crítico.

### Recomendación 5: No implementar weighing por ahora

La literatura muestra que sin suficientes trades (>200) para calibrar pesos,
el weighted sum añade ruido. Con ~30 trades actuales:
- Mantener additive sum
- Registrar scores detallados
- Calibrar pesos cuando tengamos datos reales

---

## Score máximo teórico del sistema completo

```
Peak1 Quality (input de contexto):
  vol-ob-aggressive Climax: +3
  bid-withdrawal:           +1
  clv Upthrust fuerte:      +3
  ─────────────────────────────
  Peak1 max:                +7

Peak2 Quality (señal principal):
  no-demand:                +2
  distribution-confirm Climax: +3
  rsi-divergence-depth:     +2
  utad Climax:              +3
  ─────────────────────────────
  Peak2 max:                +10

Fresh Candle (confirmación entrada):
  pullback:                 +1
  trigger-vol:              +1
  trigger-clv+spread:       +2
  candle-pattern:           +2
  ─────────────────────────────
  FreshCandle max:          +6
```

**El score del sistema no se suma entre capas** — cada layer tiene su threshold
independiente. La calidad total emerge de la combinación de grades:

```
Trade ideal: Peak1 ≥ 3 + Peak2 ≥ 5 + FreshCandle ≥ 3
```

Esto sería equivalente a ~3 confirmaciones simultáneas → literatura predice 70-77% WR.

---

## Gap crítico: no tenemos datos propios

La conclusión más importante de la investigación:

**La literatura NO tiene datos de RSI failure swing + VSA + candlestick en 15m crypto.**
Existe investigación de cada componente por separado, pero ningún estudio del
sistema combinado específico que tenemos.

Esto es tanto una limitación como una oportunidad:
- No podemos validar externamente nuestros scores
- Necesitamos producir nuestros propios datos (30+ trades → 100+ para significancia estadística)
- El grade system + logging detallado es clave para esto

**Siguiente paso crítico**: activar logging de peak2Grade en producción
y correlacionar con WR real después de 30-50 trades.

---

## Preguntas abiertas que la literatura no responde

1. ¿El UTAD en 15m tiene win rate similar al de daily (65-70%) o es inferior por ruido?
2. ¿El context score de 5 prior bars mejora o sobre-optimiza en crypto 15m?
3. ¿El grade A+ (score ≥5 en peak2) produce WR significativamente mayor que grade A (3-4)?
4. ¿La combinación UTAD + No Demand es redundante o aditiva en señal?

Estas preguntas solo se responden con datos propios.

---

## Fuentes

- [PyQuantLab — VSA Strategy Rolling Backtest](https://pyquantlab.com/article.php?file=Volume+Spread+Analysis+(VSA)+Strategy+Quantifying+Market+Action+for+Trading+Signals+with+Rolling+Backtesting.html)
- [PyQuantLab — Algorithmic Exploration of VSA](https://pyquantlab.medium.com/an-algorithmic-exploration-of-volume-spread-analysis-vsa-2c92a8ae7d3c)
- [TradesViz — Candlestick Pattern Backtesting (Three White Soldiers 83.33%)](https://www.tradesviz.com/blog/candlestick-pattern-effectiveness-backtesting/)
- [Multi-Indicator Weighted Smart Trading Strategy](https://medium.com/@redsword_23261/multi-indicator-weighted-smart-trading-strategy-dd1354d346a2)
- [FMZQuant — Multi-Indicator Confluence Trading System](https://medium.com/@FMZQuant/multi-indicator-confluence-trading-system-886f15b18ae5)
- [TrendSpider — Wyckoff Distribution](https://trendspider.com/learning-center/chart-patterns-wyckoff-distribution/)
- [MDPI — Candlestick Pattern Recognition in Crypto (Rule-Based, 2024)](https://www.mdpi.com/2079-3197/12/7/132)
- [Quant Signals — 64 Backtests Win Rate Comparison](https://quant-signals.com/best-trading-strategy-win-rate/)
- [InsiderFinance — 4-Point Confirmation System](https://www.insiderfinance.io/resources/how-to-trade-in-confluence-with-technical-analysis-and-increase-your-win-rate)
