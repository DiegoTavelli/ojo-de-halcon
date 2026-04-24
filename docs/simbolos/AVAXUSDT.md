# AVAXUSDT — Evaluación para Pilar 1

> Evaluado como candidato LONG y como activo integrado en abril 2026.
> Conclusión: **descartado para Pilar 1** — LONG no aporta valor, SHORT no supera a ADA.

---

## Resultado backtest integrado V1

| Modelo | Capital final | vs Neutral | Multiplicador |
|---|---|---|---|
| Neutral puro | $1.117M | — | baseline |
| LONG standalone | $3.188M | +$2.071M | **2.85x** |
| **Integrado V1** | **$3.193M** | **+$2.076M** | **2.86x** |

Capital inicial: $1,765 | Período: ago 2022 → abr 2026

---

## Análisis LONG

**2.85x neutral** — mejor que ETH (1.22x) pero muy por debajo de SOL (3.53x).

El Nov 2023 LONG fue explosivo: AVAX subió +279% en 42 días (+$89K). Pero los otros 3 trades
tuvieron 2 stops emergencia:

| Entrada | Salida | Días | Mov% | PNL | Motivo |
|---|---|---|---|---|---|
| 2023-11-01 | 2023-12-12 | 42 | +239.1% | +$89K | BTC 7d exit |
| 2024-03-01 | 2024-03-05 | 5 | -10.1% | -$41K | **Stop emergencia** |
| 2024-10-01 | 2024-10-01 | 1 | -9.7% | -$85K | BTC 7d exit inmediato |
| 2025-05-01 | 2025-05-29 | 29 | +4.9% | +$80K | BTC 7d exit |

AVAX es muy volátil — la misma característica que genera el +279% también genera stops frecuentes.
El Nov 2023 fue un outlier; sin ese trade, el LONG de AVAX sería negativo neto.

---

## Análisis SHORT

SHORT V1 (sin hold): $860K neto en 9 trades — comparable a ADA ($918K) pero con peor perfil:
- Mismo falso positivo de Ene 2026: stop emergencia -$673K
- Neutral base más alto ($1.1M vs $844K de ADA) pero el integrado final es similar ($3.19M vs $3.32M ADA)

---

## Por qué se descartó

1. **LONG depende de un outlier** (Nov 2023 +279%). Sin ese trade, el LONG de AVAX es neto negativo.
   No es un modelo robusto — depende de que AVAX haga movimientos extremos que no siempre ocurren.

2. **Integrado no supera a SOL ni a ADA** en su rol respectivo:
   - SOL integrado V3b: $29M (LONG + SHORT robusto)
   - ADA integrado V3a: $4.97M (SHORT sólido, sin LONG)
   - AVAX integrado: $3.19M — sin ventaja clara

3. **Complejidad sin beneficio**: agregar AVAX al portfolio requiere capital adicional y monitoreo
   sin un resultado que justifique el riesgo de los stops frecuentes.

---

## Conclusión

AVAX descartado para Pilar 1. Si en el futuro se busca un tercer activo para el SHORT,
re-evaluar con datos más recientes. Por ahora: SOL (LONG + SHORT) + ADA (SHORT) cubre bien
el espectro de bull runs y bear markets.
