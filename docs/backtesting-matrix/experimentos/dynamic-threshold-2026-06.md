# Experimento: Umbral M1 Dinámico
**Fecha:** 2026-06-08  
**Autor:** Diego + Claude  
**Tests:** `ic-matrix-dynamic-threshold.ts` + `ic-matrix-dynamic-threshold-v2.ts`  
**OOS:** 2024-06-01 → 2026-06-08

---

## Hipótesis

En tendencias 4h establecidas (barsSinceFlip4h ≥ 4/6), el RSI 15m puede no llegar al umbral 60/40 antes de que el movimiento ocurra — "abrazo del RSI" (Cardwell range shift). Bajar el umbral de detección de M1 en ese contexto podría capturar señales válidas más temprano.

## Metodología

- `scanSignals()` directo con thresholdShort=52 / thresholdLong=48
- Mismos filtros base: c0=true, h3Veto=true, freshGate=true
- Post-filtro por `rsiPeak` + `barsSinceFlip4h` + `rsi4h` para segmentar
- Simulación con ATR 4h × 0.20 SL, TP simétrico 1:1, maxBars=192

## Resultados

### v1 — 15 símbolos

| Variante | Dir | N | WR% | PnL@5x |
|---|---|---|---|---|
| Baseline ≥60/≤40 (score≥4) | SHORT | 3661 | 70.7% | +14045 |
| Baseline ≥60/≤40 (score≥4) | LONG | 3784 | 71.4% | +14855 |
| Nueva A 54-59, barsSince≥4 | SHORT | 897 | 71.6% | +3540 |
| Nueva A 54-59, barsSince≥4 | LONG | 995 | 70.9% | +3838 |
| Nueva B 52-53, barsSince≥6 | SHORT | 76 | 68.4% | +270 |
| Nueva B 52-53, barsSince≥6 | LONG | 72 | 86.1% | +415 |
| Control 54-59, barsSince<4 | SHORT | 4024 | 68.3% | +14255 |

### v2 — 25 símbolos, co-condición rsi4h

| Variante | Dir | N | WR ±CI95 | PnL@5x |
|---|---|---|---|---|
| Baseline ≥60 | SHORT | 5912 | 71.5% ±1.2% | +23290 |
| Baseline ≥60 | LONG | 5990 | 71.9% ±1.1% | +23888 |
| Nueva A solo (barsSince≥4) | SHORT | 1525 | 69.6% ±2.3% | +5638 |
| Nueva A combo (+rsi4h<55) | SHORT | 883 | 68.1% ±3.1% | +3098 |
| Nueva A combo (+rsi4h<55) | LONG | 679 | 72.2% ±3.4% | +2730 |
| Ruido A (barsSince≥4, rsi4h≥55) | SHORT | 642 | **71.7% ±3.5%** | +2540 |
| Nueva B abrazo (+rsi4h<55) | SHORT | 62 | 51.6% ±12.4% | +90 |
| Nueva B abrazo (+rsi4h<55) | LONG | 35 | 77.1% ±13.9% | +163 |

## Conclusiones

1. **El umbral 60/40 actual está validado.** Bajarlo a 54-59 reduce WR de 71.5% a 68-69% en SHORT. No hay mejora estadística.

2. **El "abrazo del RSI" (52-53) no tiene suficiente N** para decidir. Con N=62-97, CI95 es ±12% — inconcluso. El patrón teórico de Cardwell existe pero en cripto OOS no emerge con claridad.

3. **Hallazgo contraintuitivo — Ruido A SHORT = 71.7%.** Las señales en RSI 54-59 con rsi4h≥55 tienen el mismo WR que el baseline. La co-condición Cardwell (rsi4h<55) no mejora — el range shift 4h no discrimina en este universo.

4. **Simetría SHORT/LONG.** Nueva A es simétrico (±1-2%). Nueva B muestra asimetría marcada (SHORT 51.6% vs LONG 77.1%) pero con N insuficiente para concluir.

5. **La nota WAITING_M1_CONFIRMATION no está simulada.** Algunos trades de Nueva A en producción se cancelarían si RSI superara el pico 15m candidato. El WR reportado puede ser ligeramente optimista.

## Decisión

**No implementar umbral dinámico.** El sistema actual con umbral fijo 60/40 es superior o equivalente en todos los escenarios con N estadístico suficiente.

## Próximos pasos identificados (ver discusión)

- Investigar "live 1h RSI" desde velas 15m — señalización cada 15m en lugar de esperar cierre 1h
- Optimizar TP: el sistema entra en picos reales que caen 3%+, probar TP 2-3% vs actual 1%
- H1 Alignment Gate: filtro automático que suprime shorts cuando RSI 1h está subiendo
