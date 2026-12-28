# IC Matrix — Pendientes de Desarrollo

> Motor en producción. Solo entra aquí lo que tiene backtest que lo valida.
> Para ideas sin backtest → ver investigacion.md

---

## P1 — Alta prioridad

### BtcContextService — sizing amplificador
**Estado:** arquitectura validada en backtest, no implementada en producción.
**Backtest:** estrategia B/C: +$283 vs baseline ($6,875→$7,158), MaxDD idéntico.
**Plan:**
1. Crear `scripts/motor/src/ic-matrix/btc-context/btc-context.service.ts`
2. Agregar `BtcFsContext` type a `ic-matrix.types.ts` + campo `btcFs` en `IcContext`
3. Inyectar en `IcMatrixService.runScan()` — un fetch BTC 1h por ciclo
4. En `IcMatrixExecutorService.execute()`: override `capitalRatio = 1.0` cuando dirección BTC RSI alinea con el trade

**Archivos a tocar:**
- `scripts/motor/src/ic-matrix/ic-matrix.types.ts`
- `scripts/motor/src/ic-matrix/ic-matrix.service.ts`
- `scripts/motor/src/ic-matrix/entry-executor/entry-executor.service.ts`

---

## P2 — Media prioridad

### Tests unitarios / integración del motor
Ver [testing.md](testing.md) para el plan completo.
**Resumen:** flujos completos con candles sintéticas, sin llamadas a Binance.
Casos prioritarios: máquina de estados FailureSwingEntry, Lupa score en bordes, capital reconciler bajo estrés.

---

## P3 — Post 30 trades reales

### Actualizar docs/backtesting-matrix/README.md
Agregar los tests nuevos a la tabla de estado:
- `ic-matrix-btc-sizing.ts` — B/C +$283, DD igual
- `ic-matrix-btc-rsi-landscape.ts` — SHORT+BAJANDO=77.3%, LONG+SUBIENDO=81.2%
- `ic-matrix-btc-loss-filter.ts` — no hay gate con edge (ratio <1.0)
- `ic-matrix-btc-gates.ts` — ninguna combinación nivel×dirección supera ratio 1.5
- `ic-matrix-peakcount-wr.ts` — lookback=20 correcto, peakCount=2 best bucket (77.3%)
- `ic-matrix-wick-ratio-wr.ts` — scoring wick actual CORRECTO, SHORT wick chico=74.5% vs grande=63.3%

---

## Completado ✅

- IC Matrix en producción: 26 símbolos, Lupa v3, Fresh Gate, score≥7, Trigger 1m
- Capital Reconciler integrado con token bucket Binance
- Wick ratio validado: scoring actual correcto, no invertido (2026-06-07)
- peakCount lookback=20 validado: no reducir (2026-06-07)
- Blanket BTC gates descartados: ratio <1.0, no tienen edge (2026-06-07)
