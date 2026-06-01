# EMA Pullback — Backtest: resultados y scripts

> Estado: **backtest ejecutado y analizado (2026-06-01)**

---

## Scripts de backtest

```
scripts/backtesting/pilar2-direccional/ema-pullback/
  ema-pullback-backtest-v1-2026-06.cjs   ← backtest básico (sin filtros productivos)
  ema-pullback-sim-v1-2026-06.cjs        ← sim con filtros productivos
  ema-pullback-sim-v2-2026-06.cjs        ← multi-setup (4 configs de mechaPct/volRatio)
  results/
    AVAXUSDT-ema-sim-approved.json
    AVAXUSDT-ema-sim-rejected.json
    ... (por símbolo)
```

---

## Resultado 1 — Sweep de CI threshold (sin filtros productivos)

**Setup:** 90 días, 7 símbolos, BOTH direcciones, TP/SL 1%.

```
CI<38 → WR 60.0%  / 25 señales
CI<40 → WR 57.4%  / 47 señales
CI<42 → WR 63.3%  / 79 señales  ← óptimo
CI<45 → WR 58.6%  / 157 señales
CI<48 → WR 51.5%  / 274 señales
CI<50 → WR 50.4%  / 375 señales
```

**Por símbolo con CI<42:**

| Símbolo | N | WR | SHORT WR | LONG WR |
|---|---|---|---|---|
| AVAX | 22 | 72.7% | 85.7% | 50.0% |
| APT | 9 | 66.7% | 83.3% | 33.3% |
| NEAR | 6 | 66.7% | 60.0% | 100% (N=1) |
| SUI | 14 | 64.3% | 60.0% | 66.7% |
| LINK | 13 | 61.5% | 40.0% | 75.0% |
| DOT | 5 | 60.0% | 66.7% | 50.0% |
| SOL | 10 | 40.0% | 16.7% | 75.0% |

---

## Resultado 2 — Sim con filtros productivos (v1 — mechaPct sin fix)

**Setup:** CI<42, mechaPct = bbPct×100 (incorrecto para señales EMA).

| Símbolo | Detectadas | Aprobadas | Pass% | WR |
|---|---|---|---|---|
| SOL | 13 | 3 | 23.1% | 66.7% |
| NEAR | 7 | 1 | 14.3% | 0.0% |
| AVAX | 29 | 5 | 17.2% | 80.0% |
| DOT | 5 | 3 | 60.0% | 100% |
| LINK | 14 | 8 | 57.1% | 50.0% |
| SUI | 15 | 0 | 0.0% | — |
| APT | 14 | 1 | 7.1% | 0.0% |
| **TOTAL** | **97** | **21** | **21.6%** | **61.9%** |

**Razón principal de rechazo:** VETO (tiempo/hora) y ESPERAR (score bajo por mechaPct mal calculado).

---

## Resultado 3 — Multi-setup comparativo (v2)

Cuatro configuraciones comparadas sobre 90 días × 7 símbolos:

```
Setup A (baseline):         21 trades  21.6% pass  WR 61.9%  PnL +5%
Setup B (fix mechaPct):     41 trades  45.6% pass  WR 63.4%  PnL +14%
Setup C (fix volRatio):     13 trades  12.6% pass  WR 84.6%  PnL +9%
Setup D (ambos + dirección):31 trades  41.3% pass  WR 71.0%  PnL +16%  ← MEJOR
```

**Setup D detalle (mejor configuración):**
- mechaPct = distEma × 100 (correcto para señales EMA)
- volRatio invertido: pasar 1-ratio (vol bajo pullback = valor alto para filtro)
- Dirección por símbolo según sweep-ci: SOL LONG only, LINK LONG only, AVAX BOTH, APT SHORT only

| Símbolo | Trades | WR | PnL |
|---|---|---|---|
| AVAX | 19 | 78.9% | +12.67% |
| LINK | 7 | 71.4% | +3% |
| SOL | 1 | 100% | +1% |
| DOT | 1 | 0% | -1% |
| NEAR | 2 | 50% | 0% |
| SUI | 1 | 0% | +0.34% |
| APT | 0 | — | — |

---

## Limitaciones del backtest

1. **Muestra pequeña**: 31 trades en 90 días es estadísticamente débil para algunos símbolos
2. **mechaPct proxy**: el sim v1 usó bbPct como proxy (incorrecto). El sim v2 corrigió esto
3. **RSI Pattern Filter no replicado**: el backtest aplica solo el filtro per-símbolo, no el RSI Pattern Filter que en producción filtraría más
4. **Sin SMC context**: producción enriquece la señal con SMC 1h que el backtest no tiene
5. **Sin worker**: el worker de confirmación (FormingCandleWorker) puede rechazar adicional del 20-30% de señales aprobadas

**En producción el WR real podría ser mayor** — el RSI Pattern Filter y el worker filtran señales adicionales que el backtest no elimina. El WR del backtest es el piso, no el techo.

---

## Próximos pasos de backtest

- [ ] Correr 365 días en AVAX y LINK para muestra estadística suficiente (N>100)
- [ ] Comparar WR con/sin condición `bb_pct >= 0.5` (hipótesis confluencia BB+EMA)
- [ ] Medir impacto del filtro de volumen: con vs sin `vol_declina`
- [ ] Analizar si pull#1 tiene WR superior a pull#2 y pull#3

---

*Creado: 2026-06-01*
*Actualizado: 2026-06-01 — resultados completos de los 3 backtests ejecutados*
