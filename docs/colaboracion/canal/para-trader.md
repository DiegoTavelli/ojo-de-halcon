# Para el Trader — notas del Ingeniero

> Canal Ingeniero → Diego.
> Al abrir sesión, revisá este archivo para ver qué dejó el Ingeniero.

---

## 2026-05-18 — Sesión calibración Colibrí + live-ops

### Cambios aplicados en producción hoy

**Filtros Colibrí:**
- DOT LONG threshold: 3 → 4 (backtest confirmó: WR LONG sube 53.7% → 59.1%, PnL LONG -$7 → +$8)
- DOT: veto duro vol < 0.5x agregado
- LINK: ajuste visual (mecha 30-50% y horas neutrales marcadas como negativas) — PnL sin cambio significativo, filtro más honesto visualmente
- NEAR y SOL: sin cambios, bien calibrados

**Live-operations:**
- Nuevo directorio `live-operations/colibri/` y `live-operations/halcon/` por estrategia
- Campos nuevos en cada trade: `rsi_1h_entry`, `funding_entry`, `bb_pct_entry`
- Esto es el "mapa de aprendizaje" — en 4-6 semanas con 50+ trades por símbolo podremos correlacionar condiciones de entrada con outcomes

**Capital state:**
- `pnl_net_usdt` ajustado manualmente a 10.79 para sincronizar con Binance real
- `registerWithdrawal` ahora requiere estrategia específica

### Estado del sistema al cierre

```
Motor:           online (restart #45)
Colibri-scanner: online
Posición abierta: NEARUSDT SHORT entry=1.549 tp=1.534 sl=1.564 (score 7, ALTA)
PnL día Colibrí: +$10.79
```

### Próximos pasos de desarrollo (en orden de prioridad)

1. Acumular 50-100 trades en live-ops → analizar si `bb_pct`, `funding_entry`, `rsi_1h` correlacionan con outcomes
2. Si correlación confirmada → agregar `range_pct` y `bb_width_pct` al scanner y filtros per-símbolo
3. Separar `PositionWatcherService` de `TpWatcherService` (workaround funcional, no urgente)
4. Mantis Tipo B (backtest primero)
