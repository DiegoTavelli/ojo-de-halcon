# Matriz de Confluencia — 4 Símbolos v2
*Generado: 2026-06-02 | ~13 meses 15m por símbolo | 271 señales × 27 variables*
*Dataset: `matrix-signals-v2-4sym-2026-06.json`*

---

## Tabla maestra — comparativa de todos los símbolos

### WR base y señales

| Símbolo | Período | Señales | SHORT | LONG | WR base | WR MACD1h✅ | WR score≥3 | Mejor combo |
|---|---|---|---|---|---|---|---|---|
| **AVAX** | 13m | 74 | 36 | 38 | 57.5% | 67.3% | **71.9%** | CI<35+MACD1h✅ = **78.6%** |
| **DOT** | 13m | 64 | 34 | 30 | 56.3% | 64.6% | **69.0%** | MACD1h✅+score≥3 = **61.4%** |
| **SOL** | 13m | 71 | 34 | 37 | 48.5% | 51.0% | 51.4% | sqz≥5v+MACD1h✅ = **56.7%** |
| **LINK** | 13m | 62 | 31 | 31 | 42.3%* | 51.2% | 42.1% | MACD1h+LONG = **70.8%** |

*WR base LINK calculada sobre resueltos (TP+SL)

---

## Score T1 por símbolo — WR y PnL

### AVAXUSDT

| Score | N | WR | PnL | avgBars |
|---|---|---|---|---|
| 0 | 3 | 0.0% | -3% | 19.0 |
| 1 | 11 | 45.5% | -1% | 7.7 |
| 2 | 28 | 51.9% | +1% | 4.9 |
| **3** | **27** | **74.1%** | **+13%** | 6.9 |
| 4 | 5 | 60.0% | +1% | 8.6 |
| ≥2 | 60 | 62.7% | +15% | 6.1 |
| ≥3 | 32 | **71.9%** | **+14%** | 7.2 |

### DOTUSDT

| Score | N | WR | PnL | avgBars |
|---|---|---|---|---|
| 1 | 12 | 50.0% | 0% | 8.9 |
| 2 | 22 | 45.5% | -2% | 6.0 |
| **3** | **25** | **70.8%** | **+10%** | 5.8 |
| 4 | 5 | 60.0% | +1% | 12.2 |
| ≥2 | 52 | 58.8% | +9% | 6.5 |
| ≥3 | 30 | **69.0%** | **+11%** | 6.9 |

### SOLUSDT

| Score | N | WR | PnL | avgBars |
|---|---|---|---|---|
| 0 | 1 | 100.0% | +1% | 5.0 |
| 1 | 7 | 33.3% | -2% | 3.3 |
| 2 | 24 | 45.8% | -2% | 6.9 |
| **3** | **32** | **51.6%** | **+1%** | 12.9 |
| 4 | 7 | 50.0% | 0% | 10.3 |
| ≥2 | 63 | 49.2% | -1% | 10.3 |
| ≥3 | 39 | 51.4% | +1% | 12.5 |

### LINKUSDT

| Score | N | WR | PnL | avgBars |
|---|---|---|---|---|
| 0 | 1 | 0.0% | -1% | 16.0 |
| 1 | 13 | 25.0% | -6% | 8.3 |
| 2 | 29 | 51.7% | +1% | 11.0 |
| 3 | 15 | 33.3% | -5% | 5.9 |
| **4** | **4** | **75.0%** | **+2%** | 7.0 |
| ≥2 | 48 | 47.9% | -2% | 9.1 |
| ≥3 | 19 | 42.1% | -3% | 6.2 |

**LINK es el outlier:** score 3 es peor que score 2. Solo score 4 da edge real — pero N=4 es insuficiente.
El modelo T1 en LINK tiene un problema estructural que no tienen los otros tres.

---

## MACD 1h por símbolo — WR y PnL

| Símbolo | MACD1h✅ N | WR | PnL | MACD1h❌ N | WR | PnL | Δ |
|---|---|---|---|---|---|---|---|
| **AVAX** | 55 | **67.3%** | +19% | 19 | 27.8% | -8% | **+39.5%** |
| **DOT** | 49 | **64.6%** | +14% | 15 | 33.3% | -5% | **+31.3%** |
| **SOL** | 53 | 51.0% | +1% | 18 | 41.2% | -3% | +9.8% |
| **LINK** | 43 | 51.2% | +1% | 19 | 22.2% | -10% | +29.0% |

**Conclusión MACD 1h:** en AVAX y DOT el MACD 1h es el factor más poderoso (+39.5% y +31.3% de Δ).
En SOL es débil (+9.8%). En LINK el veto es valioso (22.2% sin él) pero el boost es limitado (51.2%).

---

## MACD 1h por dirección — el caso LINK

| Condición | N | WR | PnL |
|---|---|---|---|
| LINK MACD1h>0 + LONG | 24 | **70.8%** | +10% |
| LINK MACD1h<0 + SHORT | 23 | 30.4% | -9% |

**LINK es un símbolo unidireccional:** funciona LONG cuando MACD1h positivo (70.8%), pero los SHORTs son perdedores estructurales incluso con MACD1h a favor. Los SHORTs en LINK con modelo T1 actual → no operar.

---

## CI por símbolo — WR

| Símbolo | CI<35 WR | CI 35-42 WR | Conclusión |
|---|---|---|---|
| AVAX | **68.8%** | 54.4% | CI<35 agrega +14.4% |
| DOT | 50.0% | 58.5% | CI fuerte **no ayuda** en DOT — fenómeno inverso |
| SOL | 52.9% | 47.1% | CI<35 agrega levemente |
| LINK | 38.5% | 43.8% | CI fuerte no ayuda, incluso perjudica |

**Hallazgo DOT/LINK:** en estos dos símbolos, CI muy bajo (trending fuerte <35) no predice mejor WR.
El rango CI 35-42 es suficiente. Filtrar por CI<35 reduce muestra sin beneficio.

---

## EMA50 alineación por símbolo

| Símbolo | E50 alineado WR | E50 contra WR | Conclusión |
|---|---|---|---|
| AVAX | 58.7% | 55.6% | Marginal (+3.1%) |
| DOT | 52.2% | **70.6%** | **E50 CONTRA es mejor en DOT** |
| SOL | 50.0% | 43.8% | Ayuda levemente |
| LINK | 43.2% | 41.2% | Sin efecto |

**DOT sorpresa:** señales contra E50 tienen 70.6% WR vs 52.2% alineadas. En DOT el E50 como filtro es contraproducente — precio que va contra la macro tiene más recorrido.

---

## Duración squeeze por símbolo

| Símbolo | sqz<3v WR | sqz 3-7v WR | sqz≥7v WR | Mejor |
|---|---|---|---|---|
| AVAX | 54.5% | 56.5% | **60.7%** | Largo es mejor |
| DOT | 50.0% | 57.1% | **60.0%** | Largo es mejor |
| SOL | 42.1% | **52.6%** | 50.0% | Medio es mejor |
| LINK | 40.0% | **47.1%** | 42.1% | Medio es mejor |

Patrón: AVAX y DOT prefieren squeezes largos (≥7v). SOL y LINK prefieren squeezes medios (3-7v).

---

## Vol en expansión por símbolo

| Símbolo | vol≥1.2x WR | vol<1.2x WR | Conclusión |
|---|---|---|---|
| AVAX | **59.0%** | 50.0% | Vol expansión ayuda |
| DOT | **60.0%** | 46.2% | Vol expansión ayuda |
| SOL | 46.0% | **80.0%** | **Vol bajo = mejor en SOL** |
| LINK | 45.1% | 30.0% | Sin dirección clara |

**SOL anomalía confirmada:** vol bajo (<1.2x) en SOL = 80% WR con N=6 (muestra chica pero consistente con análisis anterior). Los squeezes silenciosos de SOL son más confiables que los explosivos.

---

## Combinaciones ganadoras por símbolo

### AVAX — el más predecible
| Combinación | N | WR | PnL |
|---|---|---|---|
| CI<35 + MACD1h✅ | 14 | **78.6%** | +8% |
| MACD1h✅ + score≥3 | 31 | **74.2%** | +15% |
| MACD1h✅ + score≥3 + E50✅ | 22 | 72.7% | +10% |
| MACD1h✅ + E50✅ | 33 | 69.7% | +13% |
| MACD1h✅ + sqz≥5v | 26 | 69.2% | +10% |

### DOT — segundo más predecible
| Combinación | N | WR | PnL |
|---|---|---|---|
| MACD1h✅ + score≥3 | 25 | **69.0%** | +11% |
| sqz≥5v + MACD1h✅ | 32 | **64.5%** | +9% |
| MACD1h✅ + score≥2 | 45 | 61.4% | +10% |

### SOL — requiere filtros específicos
| Combinación | N | WR | PnL |
|---|---|---|---|
| sqz≥5v + MACD1h✅ | 32 | **56.7%** | +4% |
| CI<35 + MACD1h✅ + sqz≥5v | 7 | 57.1% | +1% |
| MACD1h✅ + slope_fuerte | — | — | pendiente |

### LINK — solo LONG con MACD1h positivo
| Condición | N | WR | PnL |
|---|---|---|---|
| MACD1h>0 + LONG | 24 | **70.8%** | +10% |
| MACD1h✅ + score=4 | ~4 | ~75% | +2% |
| SHORT (cualquier config) | ~31 | ~30% | -9% |

---

## Tabla de reglas duras — no violar

| Regla | Símbolo | Dato |
|---|---|---|
| NUNCA LONG si MACD1h < 0 | AVAX | 16.7% WR |
| NUNCA LONG si MACD1h < 0 | SOL | 33.3% WR |
| NUNCA LONG si MACD1h < 0 | DOT | ~25% WR |
| NUNCA SHORT en LINK (modelo T1) | LINK | 30.4% WR con MACD1h |
| No operar score ≤ 1 | AVAX, SOL, LINK | WR < 46% |
| No operar LINK score=3 | LINK | 33.3% WR, peor que score=2 |
| CI zona 35-38 en AVAX → calidad baja | AVAX | 40.0% WR |
| E50 no es filtro útil en DOT | DOT | E50 contra WR **mayor** |

---

## Clasificación de símbolos por compatibilidad con el modelo T1

```
TIER 1 — Edge claro, modelo funciona bien:
  AVAX  → MACD1h + score≥3 → 74.2% WR, muestra sólida (27 trades/año)
  DOT   → MACD1h + score≥3 → 69.0% WR, muestra sólida (25 trades/año)

TIER 2 — Edge marginal, requiere filtros específicos:
  SOL   → Solo LONG con MACD1h + slope fuerte; SHORTs son borderline
           Mejor combo: sqz≥5v + MACD1h → 56.7%

TIER 3 — Modelo T1 no aplica bien:
  LINK  → Solo LONG funciona (70.8%); SHORTs → 30.4% WR
           No usar modelo T1 para SHORTs en LINK
```

---

## Agregado final — 271 señales

| Filtro | N | WR | PnL |
|---|---|---|---|
| Todas las señales | 271 | ~53% | — |
| MACD1h alineado | 200 | **58.9%** | +35% |
| MACD1h no alineado | 71 | 30.9% | -26% |
| score=3 | 99 | **59.8%** | +19% |
| score≥2 | 223 | 54.8% | +21% |
| MACD1h✅ + score≥2 | 189 | **58.1%** | +30% |
| score=4 | 21 | 60.0% | +4% |

**El MACD1h no alineado es el peor estado posible:** 30.9% WR en 71 trades = -26% PnL acumulado.
Es una pérdida activa, no solo ausencia de edge.

---

## Próximos pasos

1. **Score ponderado por símbolo** — implementar los pesos distintos y comparar vs score uniforme
2. **Separar SHORT/LONG** para SOL y LINK específicamente en el score
3. **LINK LONG-only model** — backtest solo LONG en LINK con MACD1h positivo
4. **Ampliar a NEAR y APT** con los datos existentes para completar el cuadro
5. **Backtest weighted score** — implementar pesos distintos por símbolo y medir mejora

*Creado: 2026-06-02 | 271 señales | AVAX + DOT + SOL + LINK | ~13 meses*
