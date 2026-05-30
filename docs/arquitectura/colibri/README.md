# Arquitectura Colibrí — Índice completo

Sistema de scalping automatizado en Binance Futures. Pilar 2 del sistema de trading.

**Proceso PM2:** `colibri-scanner` (scanner) + `motor` (NestJS con guard)
**Símbolos activos:** SOLUSDT, NEARUSDT, AVAXUSDT, DOTUSDT, LINKUSDT, SUIUSDT, APTUSDT

---

## Documentos en esta carpeta

| Archivo | Qué documenta |
|---|---|
| [signal-flow.md](signal-flow.md) | **Flujo completo** de señal a trade — diagrama de secuencia, timing, paths de rechazo |
| [scanner.md](scanner.md) | Scanner BB: Double BB detection, datos calculados, formato de señal, logs |
| [entry-filters.md](entry-filters.md) | Pipeline de filtros pre-entrada: RsiPatternFilter, stale check, failure swing, RSI 1h gate |
| [pending-queue.md](pending-queue.md) | Cola pending: direction flip, timeouts contextuales, requirePeak2 |
| [guard.md](guard.md) | Guard post-entrada: BE lock, danger check, pressure-1m, persistencia de estado |
| [pressure-1m.md](pressure-1m.md) | Mecanismo de salida algorítmico: CVD, CLV, 4 condiciones A/B/C/D |
| [filter-calibration.md](filter-calibration.md) | Metodología: backtest → segmentación → matriz → filter.ts. Tabla SMC por símbolo |
| [live-data.md](live-data.md) | Estructura de datos en producción: trade log, pressure snapshots, análisis |
| [entry-confirmation-engine.md](entry-confirmation-engine.md) | **DISEÑO** — Calidad del momento de ejecución: candle 15m confirmador + alineación 5m (CVD, RSI, CLV) |

---

## Flujo en una línea

```
Scanner (1m) → BB touch → POST motor → filtro per-símbolo → RSI pattern 15m
→ RSI 1h gate → ejecutar MARKET + SL/TP → Guard + Pressure-1m → trade log
```

---

## Documentos relacionados en otras carpetas

| Carpeta | Contenido relevante |
|---|---|
| `../rsi/rsi-1h-gate.md` | Gate RSI 1h: fundamento, threshold dinámico SHORT/LONG, métricas |
| `../rsi/rsi-failure-swing.md` | Algoritmo de failure swing Wilder: fases, extremum, confirmation gap |
| `../rsi/rsi-context-engine.md` | SignalContext: oversoldPlateau, chochRecent1h, ob distance |
| `../smc/README.md` | Smart Money Concepts: swing bias, CHoCH, Order Blocks, glosario |
| `../../simbolos/` | Perfil por símbolo: parámetros, backtest, scoring calibrado |
| `../../equipo/agentes/colibri.md` | Descripción operativa del agente |

---

## Componentes NestJS — mapa de servicios

```
ColibriModule
  ├─ ColibriController        → HTTP endpoints (/colibri/signal, /state, /close/:symbol)
  ├─ ColibriService           → state machine principal, evalPending, executeEntry
  ├─ ColibriAnalyticsService  → escritura a live-operations/colibri/trades/
  ├─ EntryFilterService       → pipeline de filtros (RsiPatternFilter)
  │   └─ RsiPatternFilter     → failure swing 15m + RSI 1h gate
  ├─ ColibriGuardService      → post-entrada: be-entry, danger-check, pressure-1m
  │   ├─ BeEntryMechanism     → breakeven lock (desactivado con 999)
  │   ├─ DangerCheckMechanism → danger check (desactivado con 999)
  │   └─ Pressure1mService    → loop 1m: condiciones A/B/C/D
  ├─ RsiService               → fetch + cálculo RSI multi-TF (cache TTL 10min)
  ├─ SmcService               → swing bias 4h/1h, CHoCH, Order Blocks
  └─ SignalContextService     → fusión RSI context + SMC context (cache 45s)
```

---

## Parámetros en producción

Fuente de verdad: `scripts/motor/data/colibri-params.json`
El motor los lee en caliente — no requiere restart para cambiar TP, SL, capital, leverage o umbrales de mecanismos.

```json
{
  "global": { "enabled": true, "long_enabled": true },
  "symbols": {
    "SUIUSDT": {
      "enabled": true, "capital": 300, "leverage": 10,
      "tp_pct": 1.0, "sl_pct": 1.0,
      "break_even_lock":  { "trigger_pct": 999, "floor_pct": 999 },
      "profit_lock":      { "trigger_pct": 999, "floor_pct": 999 },
      "danger_check":     { "trigger_pct": 999, "pressure_failsafe_pct": 999 },
      "pressure_1m":      { "exit_score_threshold": 5, ... }
    }
  }
}
```
