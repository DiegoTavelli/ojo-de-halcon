# SUIUSDT — Perfil Colibrí

## Estado: ACTIVO en producción desde 2026-05-29

**Activado:** reemplaza XRPUSDT (desactivado por bajo win rate esperado en el sistema).

---

## Por qué SUI

Criterios que lo hacen compatible con Colibrí:
- **ATR diario:** comparable o mayor a NEAR (~4-5% daily) → room para TP/SL de 1%
- **Market cap:** top 10-15 (Layer 1 Sui Network) — liquidez sólida
- **Volumen Binance Futures:** >$200M/día — suficiente para fills limpios
- **Comportamiento:** movimientos bruscos con reversiones limpias en 15m (mean-reversion favorable)
- **CME futures lanzados:** 27 mayo 2026 → reconocimiento institucional

**Precio actual (~2026-05):** $3-5. Rango similar a NEAR → tp_pct 1.0% razonable.

---

## Parámetros de producción

```json
{
  "enabled": true,
  "capital": 300,
  "leverage": 10,
  "tp_pct": 1.0,
  "sl_pct": 1.0
}
```

**tp_pct en 1.0 (no 1.3 como NEAR):** se mantendrá en 1.0 hasta que haya evidencia de que el TP "corta" el movimiento. Señal para subir: ver en producción que los trades cierran TP y el precio continúa otro 0.5-1% en la misma dirección los 10-15 minutos siguientes. Revisar después de 30 trades.

---

## Backtest — resultados raw (365d)

Fecha: 2026-05-29 | Script: `colibri-smcbb-backtest.cjs --symbol=SUIUSDT --days=365 --direction=BOTH`

| Métrica | Valor |
|---|---|
| Trades / año | 436 |
| Trades / mes | 35.8 |
| WR combinado | 59.4% |
| WR SHORT | 62.5% (N=269) |
| WR LONG | 54.5% (N=167) |
| PnL 365d | +$2,460 |
| PnL/trade | +$5.64 |
| Capital | $300 × 10x |

100% TP o SL — sin trailing stop ni max-time salidas.

---

## Hallazgos de segmentación

### SMC 4h — lógica ESTÁNDAR (diferente a NEAR)

| Contexto | WR | N | Acción |
|---|---|---|---|
| SHORT + BEARISH | **65.7%** | 178 | +1 score |
| SHORT + BULLISH | 55.1% | 89 | -1 score |
| LONG + BULLISH | **59.6%** | 104 | +1 score |
| LONG + BEARISH | 46.4% | 56 | **veto duro** |

**Por qué SUI es estándar y no invertido como NEAR:** NEAR tiene mean-reversion especialmente fuerte donde el 4h BULLISH = señal de agotamiento genuina. SUI tiene el patrón habitual: estructura alineada con la dirección favorece la entrada.

**Veto BEARISH para LONG** implementado (WR 46.4% < 50% con N=56 sólido).

### Mecha — señal más fuerte en SHORT

| Rango | WR SHORT | N |
|---|---|---|
| <10% | **82.1%** | 39 |
| 10-20% | **74.1%** | 27 |
| 20-30% | **69.0%** | 42 |
| 30-50% | 57.1% | 70 |
| ≥50% | 51.6% | 91 → **veto** |

### RSI 15m — SHORT optimal zone 50-60

| Rango | WR | N |
|---|---|---|
| 50-62 | **69.7%** | 142 — bucket principal |
| 40-50 | 65.0% | 20 |
| 65-70 | 52.4% | — penalizar |
| ≥70 | 50.0% | — penalizar |

### Horas destructivas (veto duro)

**SHORT:** h04 (25%), h17 (33%), h19 (38%), h22 (27%)
**LONG:** h00 (40%), h01 (40%), h04 (33%), h17 (33%), h19 (25%), h22 (25%)

### Meses destructivos (veto duro)

**SHORT:** Julio — WR 35.3%, N=17, PnL=-$150
**LONG:** Mayo — WR 36.4%, N=11, PnL=-$90
**SHORT:** Octubre — WR 45.5%, N=22 → -1 score (no veto completo)

---

## Config seleccionada — Matriz config 11

`scripts/backtesting/pilar2-direccional/colibri/sui-filter-matrix.cjs`

**Config 11 (full combo threshold=8):**
- `smc=standard, mechaScore, rsiZone, hourVeto, monthVeto, volScore`
- **N=240/año (20/mes) | WR 73.3% | PnL $3,360 | SHORT 78.8% | LONG 66.0%**

Threshold 8 en el scoring post-hoc equivale al threshold 4 del filtro productivo (donde el scoring parte de 0).

---

## Filtro productivo — `sui.filter.ts`

### SHORT — scoring

| Condición | Score | N base | WR |
|---|---|---|---|
| Mecha < 10% | +3 | 39 | 82.1% |
| Mecha 10-20% | +2 | 27 | 74.1% |
| Mecha 20-30% | +1 | 42 | 69.0% |
| RSI 15m 50-62 | +2 | 142 | 69.7% |
| RSI 15m 40-50 | +1 | 20 | 65.0% |
| RSI 15m 65-70 | -1 | — | 52.4% |
| RSI 15m ≥70 | -2 | — | 50.0% |
| Vol 1.5-3x | +2 | 59+45 | 69-71% |
| Vol ≥3x | +1 | 23 | 60.9% |
| Vol 1-1.5x | -1 | 81 | 54.3% |
| Vol <1x | -1 | 57 | 59.6% |
| SMC 4h BEARISH | +1 | 178 | 65.7% |
| SMC 4h BULLISH | -1 | 89 | 55.1% |
| Oct (mes 10) | -1 | 22 | 45.5% |
| h14/h16 UTC | +2 bonus | 26/13 | 88%/100% |
| h02/h11/h21 UTC | +1 bonus | 13/9/10 | 77-80% |
| **VETO** mecha ≥50% | — | 91 | 51.6% |
| **VETO** h04/17/19/22 | — | 6-13 | 25-38% |
| **VETO** Julio | — | 17 | 35.3% |

**Threshold SHORT: 4** (con funding +1 en producción → efectivo ~3-4)

### LONG — scoring

| Condición | Score | N base | WR |
|---|---|---|---|
| RSI 15m <30 | +3 | 14 | 71.4% |
| RSI 15m 30-38 | +1 | — | 54.7% |
| RSI 15m ≥50 | -2 | — | neutral/malo |
| Mecha <10% | +2 | 12 | 66.7% |
| Mecha 10-30% | +1 | 45 | 63-65% |
| Vol 0.5-1.2x | +2 | 47 | 61.7% |
| Vol ≥3x | -2 | 19 | 42.1% |
| SMC 4h BULLISH | +1 | 104 | 59.6% |
| h10/h15 UTC | +2 bonus | 8/11 | 81-87% |
| h05/h08/h13/h14/h18/h23 | +1 bonus | — | 63-80% |
| **VETO** mecha ≥50% | — | 59 | 44.1% |
| **VETO** h00/01/04/17/19/22 | — | 5-15 | 25-40% |
| **VETO** Mayo | — | 11 | 36.4% |
| **VETO** SMC 4h BEARISH | — | 56 | 46.4% |

**Threshold LONG: 4**

---

## Monitoreo en producción

**Señales de ajuste:**
- WR sostenido < 65% en 20+ trades → subir threshold a 5
- WR SHORT h16 UTC (actualmente 100%, N=13 pequeño) → validar con N real
- tp_pct: si trades cierran TP y precio continúa >0.5% en 15 min → subir a 1.1%

**Comparativa con NEAR:** NEAR tiene 16/mes con WR 71.4%. SUI proyecta 20/mes con WR 73.3%. Si se confirma en producción, SUI sería el símbolo de mayor PnL absoluto del sistema.
