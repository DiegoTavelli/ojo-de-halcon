# Portfolio Tier 1 — Guía de referencia
*Actualizado: 2026-06-02 | Base: 16 símbolos testeados, ~13 meses 15m, CI≤45*

---

## Portfolio activo Tier 1

| Símbolo | Tipo | /mes | WR base | WR s≥3 | WR M1h✅ | Dirección | Mejor combo |
|---|---|---|---|---|---|---|---|
| **AVAX** | L1 | 9.7 | 53.7% | 60.0% | 59.1% | Ambas | CI<35+M1h = **78.6%** |
| **APT** | L1 nuevo | 9.1 | 52.5% | 59.1% | 55.9% | SHORT bias | CI<35+M1h = **69.2%** |
| **INJ** | DeFi L1 | 7.3 | 52.1% | 62.5% | 58.5% | SHORT bias | CI<35+M1h = **71.4%** |
| **OP** | L2 ETH | 7.8 | 62.4% | 65.9% | 61.4% | Ambas⚠️ | score≥3+sqz = **66.7%** |
| **PENDLE** | DeFi | 7.3 | 51.6% | 66.7% | 62.5% | LONG bias | M1h✅+score≥3 |
| **ATOM** | L1 Cosmos | 7.6 | 49.0% | 58.5% | 52.8% | Ambas | score≥3 = **58.5%** |

**Total señales/mes Tier 1:** ~49  
**WR operativo estimado** (MACD1h✅ + score≥3): ~62-65%

### Notas por símbolo

**AVAX** — el más predecible. Modelo T1 funciona limpio en ambas direcciones. CI<35 + MACD1h es la combinación más fuerte de todos los 16 símbolos (78.6% WR).

**APT** — sesgado SHORT (74 SHORT vs 44 LONG en el período). Score 4 dio 85.7% WR (N=7, muestra chica). Los SHORTs funcionan mejor que los LONGs.

**INJ** — similar a APT pero DeFi. Sesgado SHORT (62 vs 33). MACD1h discrimina fuertemente: +6.4% con alineado vs -14.2% sin él. CI<35 + MACD1h = 71.4%.

**OP** — anomalía positiva: WR base más alta de todos (62.4%) sin ningún filtro. El MACD1h no discrimina igual que en los otros (posiblemente por su correlación con ETH). Score≥3 + sqz≥5v = 66.7%.

**PENDLE** — sorpresa del batch. DeFi muy volátil. score≥3 = 66.7%, MACD1h✅ = 62.5%. LONG bias (58 LONG vs 37 SHORT).

**ATOM** — más establecido que los otros Tier 1 pero sólido. score≥3 = 58.5%. Bidireccional.

---

## Símbolos descartados y razón

| Símbolo | WR base | Razón |
|---|---|---|
| ENA | 44.1% | WR por debajo de breakeven, todos los filtros empeoran |
| FTM | — | Sin señales — posiblemente renombrado a Sonic (S) |
| ARB | 51.6% | WR s≥3 = 52%, MACD1h = 50% — sin edge real. Tier 3. |
| DOT | 50.9% | Edge sólo con CI≤42 estricto, con CI=45 pierde |
| NEAR | 50.0% | El más débil, 6.9/mes |

---

## Tier 2 — en observación

| Símbolo | /mes | Mejor setup | Nota |
|---|---|---|---|
| SOL | 10.6 | LONG+M1h>0, sqz≥5v | Alta frecuencia, edge moderado |
| SUI | 9.7 | LONG+M1h>0 = 59.5% | LONG-preferente |
| LINK | 9.1 | LONG+M1h>0 = 69.2% | LONG-only, SHORTs pierden |
| TIA | 8.6 | SHORT+M1h<0 = 63% | Proyecto joven, SHORT-preferente |
| SEI | 7.5 | score≥3 = 56.3% | Borderline, puede subir con más datos |

---

## Reglas universales (los 16 símbolos)

| Regla | Dato |
|---|---|
| NUNCA LONG cuando MACD1h<0 | 20-43% WR en todos los símbolos |
| MACD1h no alineado = pérdida activa | -38% PnL acumulado en 312 trades (10 símbols) |
| Score ≤ 1 → no operar | 51.3% WR, -5% PnL |
| Score 0 → desastre | 39.6% WR agregado |
| ENA → no operar | 44.1% WR base, ningún filtro ayuda |

---

## Proceso de clasificación

Para agregar un nuevo símbolo al portfolio:
1. Descargar 13 meses de 15m via `fetch-history-15m.cjs`
2. Correr `ema-bb-matrix-v5-16sym-2026-06.cjs` (agregar símbolo a la lista)
3. Criterios Tier 1: WR s≥3 ≥ 57% **Y** WR M1h✅ ≥ 55% **Y** N señales ≥ 80 en 13 meses
4. Si cumple → agregar a portfolio, documentar dirección bias, mejor combo
5. Si no → Tier 2/3/descartado

---

## Historial de búsqueda

| Batch | Símbolos | Tier 1 encontrados |
|---|---|---|
| Batch 1 (originales) | SOL, AVAX, NEAR | AVAX |
| Batch 2 | + DOT, LINK, APT, SUI | APT |
| Batch 3 | + INJ, TIA, OP | INJ, OP |
| Batch 4 | + ARB, FTM, ENA, SEI, ATOM, PENDLE | PENDLE, ATOM |

*Total testeados: 16 | Tier 1 confirmados: 6 | Tasa de éxito: 37.5%*

---

*Dataset completo: `matrix-signals-v5-16sym-2026-06.json` — 1661 señales × 25 variables*
