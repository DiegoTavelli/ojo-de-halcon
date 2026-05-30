# Metodología de calibración de filtros por símbolo

## Flujo completo para agregar un símbolo nuevo

```
1. Backtest mecánico 365d
   node colibri-smcbb-backtest.cjs --symbol=XXXUSDT --days=365 --direction=BOTH --export

2. Análisis de segmentación (sui-filter-matrix.cjs como plantilla)
   Ejes: hora UTC, mes, SMC 4h, vol ratio, mecha%, RSI 15m, BTC bias

3. Matriz de configs (16 combinaciones de filtros)
   Aplicar post-hoc sobre los trades exportados → comparar N/mes, WR, PnL, wrS, wrL

4. Seleccionar config → crear filters/xxx.filter.ts

5. Agregar a colibri.config.ts y colibri-params.json

6. Build + restart motor + agregar símbolo a ecosystem.config.cjs → reload scanner
```

---

## La matriz de filtros

`scripts/backtesting/pilar2-direccional/colibri/sui-filter-matrix.cjs` — plantilla reutilizable.

**Cómo funciona:** el backtest genera N trades con todos los datos (score, hora, mes, mecha, SMC, RSI, vol). La matriz aplica reglas de scoring/veto post-hoc sobre esos trades y simula diferentes thresholds. No re-descarga velas — re-evalúa qué trades habría incluido cada config. Rápido y reproducible.

### Dimensiones evaluadas en la matriz

| Dimensión | Tipo de filtro | Efecto |
|---|---|---|
| SMC 4h standard | score ±1 | SHORT: BEARISH+1/BULLISH-1 (lógica estándar) |
| SMC 4h inverted | score ±1 | SHORT: BULLISH+1/BEARISH-1 (lógica NEAR) |
| Hora veto SHORT | binario | Excluye horas con WR < 40% |
| Hora veto LONG | binario | Excluye horas con WR < 40% |
| Mes veto | binario | Excluye meses destructivos |
| Mecha gate | veto | mecha ≥ 50% → excluir |
| Mecha score | score ±2 | <20% +2, <30% +1, ≥50% -2 |
| RSI 15m zone | score ±1/2 | Zona óptima por dirección |
| Vol score | score ±1 | Bucket óptimo por dirección |

### Regla de validez — N mínimo por segmento

**N < 20 trades → no aplicar regla.** Muestras pequeñas son ruido. Los vetos/bonuses deben basarse en segmentos con suficiente historia estadística.

Excepción: N=10-19 aceptable si la señal es muy limpia (WR < 35% o > 80%) Y se puede comparar contra un patrón conocido de otro símbolo.

---

## Lógica SMC por símbolo — tabla de referencia

| Símbolo | SMC 4h SHORT | SMC 4h LONG | N (SHORT/LONG) | Lógica |
|---|---|---|---|---|
| SOLUSDT | BEARISH+1 | BULLISH+1 | calibrado | estándar |
| LINKUSDT | BEARISH+1 (WR 61.9%) | BULLISH+1 | N=109/160 | estándar |
| NEARUSDT | BULLISH+1 (WR 83.3%) | BEARISH+1 | N=48/76 | **invertida** — mean-reversion fuerte |
| AVAXUSDT | BEARISH penaliza | BULLISH+1 | calibrado | estándar |
| DOTUSDT | calibrado | calibrado | calibrado | estándar |
| SUIUSDT | BEARISH+1 (WR 65.7%) | BULLISH+1 (WR 59.6%) | N=178/104 | estándar, smc4h BEARISH veta LONG |

**Por qué NEAR es invertido:** NEAR tiene dinámicas de mean-reversion fuertes. Cuando dispara SHORT con 4h BULLISH, el precio está sobreextendido arriba en un contexto alcista — agotamiento genuino. Es el símbolo que más difiere del comportamiento estándar.

---

## Thresholds de producción por símbolo

El threshold de cada filtro es el punto donde el PnL combinado (N × expectancy) es máximo — no el WR más alto. Un WR muy alto con pocos trades puede perder vs un WR moderado con el doble de frecuencia.

| Símbolo | Threshold | Trades/mes (proyección) | WR backtested |
|---|---|---|---|
| SOLUSDT | 4 | ~20 | ~70% |
| NEARUSDT | 3 | ~16 | 71.4% |
| AVAXUSDT | 4 | ~18 | ~68% |
| DOTUSDT | 4 | ~16 | ~67% |
| LINKUSDT | 4 | ~18 | ~69% |
| SUIUSDT | 4 | ~20 | 73.3% (config 11) |

**Regla de ajuste en producción:** si WR cae sostenidamente por debajo de 65% en 30+ trades → subir threshold en 1 punto y re-evaluar.

---

## Ejemplo de análisis completo — SUIUSDT (2026-05-29)

### Backtest raw
- 436 trades / 365d (35.8/mes)
- WR 59.4% (SHORT 62.5%, LONG 54.5%)
- PnL $2,460

### Hallazgos de segmentación

**Horas destructivas SHORT:** h04 (WR 25%), h17 (33%), h19 (38%), h22 (27%)
**Horas destructivas LONG:** h00 (40%), h01 (40%), h04 (33%), h17 (33%), h19 (25%), h22 (25%)

**Mes destructivo:** Jul SHORT (WR 35.3%, N=17, PnL=-$150), May LONG (WR 36.4%, N=11, PnL=-$90)

**SMC 4h SHORT:** BEARISH WR=65.7% (N=178) vs BULLISH WR=55.1% (N=89) → standard, Δ10.6pp
**SMC 4h LONG:** BULLISH WR=59.6% (N=104) vs BEARISH WR=46.4% (N=56) → veto BEARISH

**Mecha SHORT:** <10% WR=82.1%, 10-20% WR=74.1%, ≥50% WR=51.6%
**RSI 15m SHORT:** 50-60 WR=69.7% (bucket principal, N=142)

### Config 11 seleccionada
```
smc=standard, mechaScore, rsiZone, hourVeto, monthVeto, volScore | threshold=8
→ 240 trades/365d (20/mes) | WR 73.3% | PnL $3,360 | SHORT 78.8% | LONG 66.0%
```

### Comparativa de configs relevantes

| Config | N/mes | WR | PnL/año | wrS | wrL |
|---|---|---|---|---|---|
| 00 baseline raw | 36.3 | 59.4% | $2,461 | 62.5% | 54.5% |
| 09 smc+mecha+hour | 18.3 | 70.9% | $2,760 | 73.2% | 67.1% |
| **11 full combo thr8** | **20.0** | **73.3%** | **$3,360** | **78.8%** | **66.0%** |
| 14 quality gate thr8 | 16.6 | 74.9% | $2,970 | 81.7% | 67.4% |
| 15 full combo thr9 | 15.6 | 77.0% | $3,030 | 85.6% | 67.8% |

Config 11 elegida: mejor PnL absoluto, frecuencia razonable, WR sólido. Config 14 tiene más WR pero menos PnL por menor frecuencia.
