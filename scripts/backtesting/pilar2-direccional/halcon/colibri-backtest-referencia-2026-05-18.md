# Backtest de referencia — Colibrí SMC+BB
Fecha: 2026-05-18 | Config productiva activa desde esta sesión
Período: 365 días | $20 × 10x | TP=1% SL=1%
Filtros activos: RSI direction score lb=2h ±2pts | MicroMomentum 1m | Pending queue 5min

---

## SOLUSDT — threshold=6 (ganador)

| Métrica | Valor |
|---|---|
| Trades/año | 256 (~21/mes) |
| Win rate | 61.7% |
| PnL total | +$101.82 |
| PnL/trade | +$0.40 |
| Avg win | $2.02 |
| Avg loss | $2.22 |
| R:R | 0.91x |
| Expectancy | +$0.398/trade |
| Salidas | 155 TP / 93 SL / 8 MAX_TIME |

**Shorts (106):** WR 65.1% | PnL +$70.99
**Longs (150):** WR 59.3% | PnL +$30.84

Señales rechazadas: sin BB 31052 | SMC veto 649 | score parcial 2 | ER+zona 200

Vela virtual 1m: entrada promedio min 4.8/14 | mejora SHORT 0.17% | LONG 0.14%

---

## AVAXUSDT — threshold=6 (ganador)

| Métrica | Valor |
|---|---|
| Trades/año | 257 (~21/mes) |
| Win rate | 59.9% |
| PnL total | +$85.08 |
| PnL/trade | +$0.33 |
| Avg win | $2.18 |
| Avg loss | $2.44 |
| R:R | 0.90x |
| Expectancy | +$0.331/trade |
| Salidas | 153 TP / 99 SL / 5 MAX_TIME |

**Shorts (115):** WR 67.8% | PnL +$112.07
**Longs (142):** WR 53.5% | PnL -$26.99

Señales rechazadas: sin BB 31801 | SMC veto 580 | score parcial 0 | ER+zona 186

Vela virtual 1m: entrada promedio min 4.1/14 | mejora SHORT 0.21% | LONG 0.20%

---

## UI anterior (modelo Claude filter — threshold=4, pre RSI direction)
Estos eran los números visibles en la UI antes de esta sesión.
Modelo: Claude scoring manual (populate-claude-responses.cjs), NO el RSI direction automático.

| | SOL | AVAX |
|---|---|---|
| **Mecánico trades** | 427 · WR 58.1% · PnL +$128.41 | 411 · WR 57.7% · PnL +$128.89 |
| **Mecánico salidas** | TP 242 / SL 177 / MAX 8 | TP 236 / SL 170 / MAX 5 |
| **Claude aprobados** | 195 · WR 68.7% · PnL +$144.63 | 191 · WR 65.4% · PnL +$163.76 |
| **Claude detalle** | 134W/61L · TP 133/SL 61/MAX 1 | 125W/66L · TP 124/SL 66/MAX 1 |
| **Claude skip** | 232 | 220 |

**Diferencia vs nuevo sistema RSI direction:**
- SOL Claude UI: 195 trades 68.7% WR +$144.63 → nuevo: 256 trades 61.7% +$101.82 (más volumen, WR baja, PnL similar)
- AVAX Claude UI: 191 trades 65.4% WR +$163.76 → nuevo: 257 trades 59.9% +$85.08 (más volumen, WR baja, PnL baja)
- El modelo Claude manual era más selectivo (skip más agresivo), el RSI direction es más permisivo pero automático.

---

## Referencia AVAX sin filtro RSI (baseline)

| Trades | WR | PnL | Shorts WR | Longs WR |
|---|---|---|---|---|
| 412 (~34/mes) | 57.8% | +$97.28 | 60.5% | 53.0% |

El filtro RSI direction recorta 38% de trades pero sube SHORTS de 60.5% → 67.8% WR (+7.3pp).

---

## Notas de producción
- Capital real: $50 margen × 12x (backtest usa $20 × 10x — escalar resultados ×3.5 aprox)
- Pending queue: si MicroMomentum ABORT, espera hasta 5min con drift check 0.4%
- RSI direction: usa buffer 1h, lb=2h, efectivo=score±2 vs threshold
- Los longs de AVAX son estructuralmente débiles — considerar deshabilitar LONG en AVAX a futuro
