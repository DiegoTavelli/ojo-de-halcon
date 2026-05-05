# Watchlist Pilar 1 — Diego

> Bots activos y en radar. Snapshot — refrescar con API antes de tomar decisiones.
> Última actualización: 2026-04-26
> Ver historial completo en `docs/equipo/traders/diego/watchlist.md`

---

## Bots activos (Pilar 1)

### SOLUSDT — Neutral 3x
| Parámetro | Valor |
|---|---|
| Margen | **1,500.00 USDT** — Aislado |
| Rango | $68.00 – $110.00 (~61%) |
| Stop loss | $65.00 |
| Grids | 60 geométrico |
| Estrategia # | 411529702 |

**PnL pendiente reinvertir:** ~$0 (bot recién reabierto a 2026-04-22)

---

### ADAUSDT — Neutral 3x
| Parámetro | Valor |
|---|---|
| Margen | **1,763.70 USDT** — Aislado |
| Rango | $0.2030 – $0.3250 (~60%) |
| Stop loss | $0.1940 |
| Grids | 60 geométrico |
| Estrategia # | 411524381 |

**PnL pendiente reinvertir:** ~$0 (bot recién reabierto a 2026-04-22)
⚠️ Protocol 11 hard fork confirmado para junio 2026 — revisar en mayo.

---

## Candidatos para 3er bot (en evaluación)

| Par | Score | Problema actual | Cuándo revisar |
|---|---|---|---|
| **TONUSDT** | 62 | En tendencia ahora | Cuando lateralice — más descorrelado de BTC |
| **DOTUSDT** | 68 | Volumen muy bajo ($5.8M/día) | Si volumen sube a >$15M sostenido |
| **AVAXUSDT** | 61 | Solo 5 meses historial lateral | Revisar en 6 meses |

**Descartados:**
- ETHUSDT — correlación BTC 0.951
- XRPUSDT — en tendencia, ETF hace grid subóptimo
- TRXUSDT — tendencia pura
- BNBUSDT — se mueve muy poco

---

## Reglas de compounding (OBLIGATORIO)

Cuando un bot acumule $50+ de PnL realizado:
→ Cerrar bot → reabrir mismo bot con capital original + ganancia
→ No esperar momento "frío" — hacerlo apenas se llega a $50
→ Es el motor principal del resultado (proyección: $3,000 → $1.8M en 44 meses)
