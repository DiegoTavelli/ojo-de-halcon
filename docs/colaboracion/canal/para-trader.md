# Para el Trader — notas del Ingeniero

> Canal Ingeniero → Diego.
> Al abrir sesión, revisá este archivo para ver qué dejó el Ingeniero.

---

## 2026-05-19 — Sesión Halcón + fixes reconciler + calibración NEAR

### Cambios aplicados en producción hoy

**Halcón:**
- `tpWatcher.start()` ahora se activa automáticamente al abrir posición en `execute()` — antes solo existía en el path de orphan recovery
- `CallbackStrategyService` nuevo — callbacks proporcionales a distPct (entry→tp), reemplaza 6% hardcodeado de Mantis
- `leverage` pasado al TpWatcher para que `pnlPct` en logs muestre ROI real (×leverage)
- Factor ts1: 0.35 → 0.45 (da más espacio al primer paso del cascade)

**Executor:**
- `placeAlgoTS()` migrado de endpoint incorrecto `/fapi/v1/algo/futures/newOrderTrailingStop` (devolvía HTML WAF) a `/fapi/v1/algoOrder` con `algoType: CONDITIONAL` — mismo endpoint que SL/TP
- Flags `tpZoneAlertSent`, `step2Sent`, `step3Sent` movidos a DESPUÉS del `await` — antes se marcaban antes y ante error WAF el watcher nunca reintentaba

**Reconciler (bug fix crítico):**
- `capital-reconciler.service.ts` llamaba `onClose(pnl=0)` hardcodeado → DOT manual close perdió $5.62 de PnL
- Fix: intenta `getRealizedPnl` antes de registrar cierre. El alert ahora incluye PnL real: `ALERT:CAPITAL_SYNC pnl=+X.XX`
- `getRealizedPnl` también corregido para descontar fees (`commission`) del PnL bruto
- Capital state corregido manualmente: available $487.09 → $492.71, pnl_today -$12.91 → -$7.29

**Colibrí — filtro NEAR:**
- Veto duro `vol < 0.2x` agregado → "señal fantasma sin participación real"
- Backtest 365d: cero trades bloqueados históricamente (el 0.18x de hoy era outlier raro) → costo $0, protección gratuita
- La entrada NEAR de hoy (vol=0.18, score=3 mínimo) era borde del sistema, no un bug del filtro

### PnL del día Colibrí (2026-05-19)

```
LINK   SHORT  SL hit    -$5.97
AVAX   SHORT  TP hit    +$1.42  (fees $0.12)
AVAX   SHORT  TP~SL     +$5.34  (fees $0.29) ← precio cerró cerca del TP pero detectado como SL
SOL    SHORT  TP~SL     +$5.61  (fees $0.30) ← ídem
NEAR   SHORT  SL hit   -$12.30  (fees $0.61)
DOT    LONG   manual    +$5.62  (fees ~$1.24) ← cerrado por vos, corregido en capital

Neto: -$7.29  |  Capital disponible: $492.71
```

**Nota sobre outcome labels incorrectos:** AVAX y SOL muestran "SL_HIT" pero ganaron PnL porque el precio cerró cerca del TP. Es un bug cosmético del TpWatcher (usa precio de mercado al detectar cierre, no el fill real). Capital correcto — pendiente fix.

### Estado al cierre

```
Motor:           online
Colibrí-scanner: online
Halcón:          SOLUSDC SHORT entry=85.19 abierta (TpWatcher activo)
PnL día Colibrí: -$7.29
```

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
