# Signal Flow — Flujo completo de señal a trade

## Diagrama de secuencia

```
colibri-scanner (PM2, cada 1min)
  │
  │  detecta BB touch 15m en SUIUSDT SHORT
  │
  ▼
POST /colibri/signal { symbol, direction, entry, rsi15m, volRatio, ... }
  │
  ▼
ColibriController.receiveSignal()
  │
  ├─ ¿hay posición abierta en SUIUSDT? → REJECT (no abrir segunda posición en mismo par)
  ├─ ¿global.enabled = false? → REJECT
  ├─ ¿symbol.enabled = false? → REJECT
  │
  ▼
ColibriService.processSignal()
  │
  ├─ Enriquecer señal con SmcContext (smc4h + smc1h bias via SmcService)
  │
  ├─ Aplicar filtro per-símbolo: filterSUI(signal) → FilterResult
  │     score, conviction, decision: ENTRAR/ESPERAR/SKIP
  │
  ├─ SKIP/VETO → log + fin
  ├─ ESPERAR → evalPending() en 60s (señal en cola)
  │
  ▼  ENTRAR
EntryFilterService.evaluate()  ← pipeline de filtros de calidad
  │
  └─ RsiPatternFilter.evaluate()
       ├─ Stale check (precio movido desde señal)
       ├─ Peak1 extremum gate (RSI trough1/peak1)
       ├─ CLV detection → requirePeak2?
       ├─ Failure swing RSI 15m (PEAK1/PULLBACK/PEAK2/CONFIRMED)
       ├─ RSI 1h gate (threshold dinámico 40/60 base)
       │
       ├─ PENDING → cola pending (re-evalúa cada 60s con SignalContextService)
       └─ PASS → meta con swing data
  │
  ▼  PASS
ColibriService.executeEntry()
  │
  ├─ BinanceCustomFuturesNewOrder (MARKET SHORT/LONG)
  │     leverage, marginType: ISOLATED, positionSide
  │
  ├─ BinanceCustomFuturesAlgoOrder (STOP_MARKET — SL)
  │     triggerPrice = sl, closePosition: true
  │
  ├─ BinanceCustomFuturesAlgoOrder (TAKE_PROFIT_MARKET — TP)
  │     triggerPrice = tp, closePosition: true
  │
  ├─ ColibriAnalyticsService.recordOpen()
  │     → escribe trade_id en trades/YYYY-MM-DD.json
  │
  ├─ ColibriGuard.start(config)
  │     → inicia pressure-1m
  │     → persiste estado a disk
  │
  └─ emite ALERT:COLIBRI:ENTRY a stdout
  │
  ▼  (posición abierta)
ColibriGuard loop — cada 60s
  │
  ├─ Pressure1mService evalúa velas 1m
  │     condiciones A/B/C/D → si score ≥ 5 → executeClose()
  │
  └─ ¿Binance cerró por TP/SL?
       → ColibriAnalyticsService.recordClose()
       → trades/YYYY-MM-DD.json actualizado con resultado
       → pressure-1m JSONL archivado
```

---

## Timing detallado

| Evento | Latencia típica |
|---|---|
| Scanner detecta BB → POST | < 1s |
| Motor procesa señal + filtro per-símbolo | < 200ms |
| EntryFilterService (fetch RSI 1h + pattern) | 1-3s |
| executeEntry (3 órdenes Binance) | 2-5s |
| Total señal → posición abierta | 5-10s |

El punto de entrada virtual (detección 1m) mejora el precio promedio 0.20-0.23% vs esperar el cierre de vela 15m.

---

## Paths de rechazo — qué pasa en cada caso

| Condición | Acción | Log |
|---|---|---|
| Posición abierta en ese símbolo | Reject inmediato | `motor:rejected` en scanner |
| Filtro per-símbolo SKIP/VETO | Stop, no encola | `ALERT:COLIBRI:SIGNAL filter=SKIP` |
| Filtro per-símbolo ESPERAR | Encola pending | va a evalPending() |
| Stale adverso (precio movido) | ABORT, no ejecuta | `ALERT:COLIBRI:ENTRY_FILTER_ABORT` |
| RSI 1h gate | ABORT | `ALERT:COLIBRI:RSI1H_GATE` |
| Vol gate (peak2 sin volumen) | PENDING/ABORT | log en box RSI PATTERN |
| Pattern PENDING | Re-evalúa en 60s | `⏱ RSI PATTERN PENDING` |
| Timeout pending | Expire + log | `[pending expired]` |

---

## Señales ALERT en stdout (monitoreables con PM2 Monitor)

```
ALERT:COLIBRI:SIGNAL       sym=X dir=Y bbScore=N filterScore=M filter=ENTRAR conviction=ALTA
ALERT:COLIBRI:SIGNAL       sym=X dir=Y filter=SKIP conviction=VETO
ALERT:COLIBRI:ENTRY        sym=X dir=Y entry=P tp=P sl=P tradeId=COL-...
ALERT:COLIBRI:RSI1H_GATE   sym=X dir=Y rsi1h=N sma4h=N thr=N reason=uptrend
ALERT:COLIBRI:ENTRY_FILTER_ABORT sym=X dir=Y filter=RsiPattern15m reason=...
ALERT:COLIBRI:PRESSURE_EXIT sym=X reason=condA-reversal ...
```

---

## Estado de la cola pending — inspección

```
GET /colibri/state
→ JSON con estado actual de todos los symbols:
  { pendingSignals: [...], openPositions: [...], guardActive: [...] }
```
