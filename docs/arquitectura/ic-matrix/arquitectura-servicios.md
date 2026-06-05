# IC Matrix — Arquitectura de Servicios

> Documento de referencia. Mesa de trabajo 2026-06-05.
> Base para implementación. Todo cambio en producción requiere actualizar este archivo.

---

## Estado de situación

El motor tiene infraestructura sólida pero con brechas críticas:

**Bug P0 — `checkEntry()` nunca se llama**
`IcMatrixService.scanSymbol()` emite señales pero nunca llama a `checkEntry()`.
El método `S1_FLIP → invalidate()` existe en `EntryExecutorService` pero nadie lo invoca.
Causa directa del incidente 04/06: S1 flipped a BULL pero ventana SHORT siguió activa.

**Mecanismo de entrada desactualizado**
`FailureSwingEntryService` espera M2 completo (WAITING_BREAK). Backtest valida M1
(RSI≥60 declining) con WR=89.4%. Sin La Lupa, sin ATR SL/TP.

**Activación de mecanismos legacy**
`ColibriService.onModuleInit()` llama `recoverActiveColibriGuards()` que lee
`colibri-state.json` y activa Pressure 1m, BE-lock y ColibriGuard en todo lo que
encuentra `open: true`. Si el executor de matrix escribe en ese JSON, guard se activa.
**Solución:** el nuevo executor escribe en `ic-matrix-state.json` solamente.
`colibri-state.json` queda exclusivo del flujo legacy T1ET/BB_DUAL.

---

## Lo que aprendimos de `receiveIcEntry()` — checklist a replicar

`receiveIcEntry()` en colibri.service.ts hace 8 cosas. Las replicamos en `IcMatrixExecutorService`:

| # | Qué hace colibri | Qué hace el nuevo executor |
|---|---|---|
| 1 | Lock de concurrencia (`icEntryLock` Set) | Igual — `entryLock: Set<string>` |
| 2 | Check `colibri-params.json` global.enabled | **No** — matriz tiene su propio gate por capas |
| 3 | Check max_concurrent_ic_positions | Igual — lee de `colibri-params.json` |
| 4 | Check presupuesto diario via `capitalState.preTradeCheck('ic_matrix', ...)` | **Igual** — mismo servicio, mismo strategy key |
| 5 | `executor.executeLimitEntry()` — orden + SL algo + TP algo | Igual — mismo `ExecutorService` |
| 6 | Escribe `colibri-state.json` | **Nuevo archivo:** `ic-matrix-state.json` |
| 7 | Activa `ColibriGuard` | **No activar** — SL+TP de Binance es suficiente ahora |
| 8 | `onClose` → `capitalState.onClose('ic_matrix', ...)` + append live-op | Igual — mismo callback |

---

## Diagrama de flujo completo

```
══════════════════════════════════════════════════════════════════════
 CAPA 0 — Régimen 4h (IcMatrixService)
══════════════════════════════════════════════════════════════════════

IcMatrixService  (EXISTS — corre al cierre exacto de cada 1h)
  Fetcha: candles1h[60] + candles4h[40] + candlesBtc4h[40]
  Calcula: s1_4h (calcImpulse 4h), s1Btc (calculado, pendiente gate)

  [ADD P0] await entryExecutor.checkEntry(symbol, s1, rsi1h, price)
           ↓ si S1 flipped → EntryExecutorService.invalidate(S1_FLIP)
           ↓   → stopTracking en FailureSwingEntryService
           ↓   → borra de matrix-pending.json

  [ADD P1] H3 veto — 3 líneas, usa ts de la vela Binance (sincronía exacta)
           const floor4h = Math.floor(ts / 14_400_000) * 14_400_000;
           const hInWindow = Math.floor((ts - floor4h) / 3_600_000);
           if (hInWindow === 3) return; // H3 — WR -6.8pp SHORT

  [ADD P2] Fresh Gate — inline, datos ya en memoria
           s1_1h_last = calcImpulse(candles1h.slice(0, -1))
           s1_1h_prev = calcImpulse(candles1h.slice(0, -2))
           if (s1_1h_last === flipTarget && s1_1h_prev === flipTarget) return;

  → entryExecutor.onIcSignal(signal)

══════════════════════════════════════════════════════════════════════
 ORQUESTADOR — Ventanas y persistencia (EntryExecutorService)
══════════════════════════════════════════════════════════════════════

EntryExecutorService  (EXISTS — mantener, modificación mínima)
  Persiste: matrix-pending.json + matrix-cooldowns.json
  Cooldown: 4h por símbolo post-entrada (protección ante duplicados)

  onIcSignal(signal):
    Si cooldown activo → ignorar
    Si ventana existente + dirección contraria → invalidate(OPPOSITE_SIGNAL)
    → failureSwing.startTracking(signal)
    (LPSY removido — no hay más entryMechanism: 'LPSY' en producción)

  checkEntry(symbol, s1, rsi1h, price):   ← [ADD P0] llamado desde IcMatrixService
    Si S1 flipped → invalidate(S1_FLIP)

  onEntryFound(entry):
    Double check cooldown
    [MODIFICAR] Routing:
      entry.mechanism === 'FAILURE_SWING'
        → icMatrixExecutor.execute(entry)    ← siempre (no hay más legacy activo)

  matrix-pending.json — schema extendido:
  {
    "SOLUSDT": {
      "signal": { ... },
      "startedAt": 1748000000000,
      "s1AtSignal": "BEAR",
      "swingState": {
        "phase": "WAITING_PULLBACK",
        "m1Rsi": 63.4,
        "m1Price": 178.50,
        "pullbackRsi": 0,
        "pullbackPrice": 0
      },
      "lupaScore": 3,          // [ADD] score La Lupa
      "lupaMargin": 25,        // [ADD] margen decidido
      "peakHistory": [         // [ADD] para peakCount
        { "ts": 1748001000000, "rsiPeak": 63.4, "phase": "PEAK1_FOUND" }
      ]
    }
  }

══════════════════════════════════════════════════════════════════════
 CAPA 2 — Detector 15m (FailureSwingEntryService)
══════════════════════════════════════════════════════════════════════

FailureSwingEntryService  (EXISTS — upgrades necesarios)
  Poll cada 60s: fetcha 35 velas 15m
  Estado por símbolo en memoria + matrix-pending.json (restart-safe)

  WAITING_M1:
    [UPGRADE] Threshold: 65 → 60  (alinear con backtest)
    Cuando RSI ≥ 60 → pasar a WAITING_PULLBACK, guardar m1Rsi, m1Price

  WAITING_PULLBACK (M1 detectado):
    [ADD] Llamar IcMatrixLupaService.score(symbol, m1Rsi, 'PEAK1_FOUND', hInWindow)
          → { score, margin }
    [ADD] Score-gate:
          score ≥ 4 → ENTRAR EN M1 (agresivo, backtest-validated WR=89%)
          score < 4 → seguir esperando M2 (conservador)
    Si entra en M1: → entryExecutor.onEntryFound(entry con M1 data)
    Si espera M2: → continúa en el flujo existente

  WAITING_M2 → WAITING_BREAK (M2 completo = CONFIRMED):
    [ADD] Antes de entrar: llamar IcMatrixLupaService.score con bonus phase
    Lupa suma +2 pts por CONFIRMED → score automáticamente más alto

  [UPGRADE] SL/TP dinámico para M1/M2:
    SL_SHORT = high_vela_M1 + ATR_4h × 0.20
    TP       = entryPrice - (SL - entryPrice)   ← R:R 1:1 simétrico
    ATR_4h: disponible en signal.context (ya se fetcha en IcMatrixService)

  [ADD] Invalidación por Fresh Gate durante tracking activo:
    Cuando EntryExecutorService.checkEntry() detecta S1_FLIP → llama stopTracking()
    El propio stopTracking() ya limpia estado en memoria + matrix-pending.json

══════════════════════════════════════════════════════════════════════
 CAPA 3 — Calidad del pico (IcMatrixLupaService)
══════════════════════════════════════════════════════════════════════

IcMatrixLupaService  (NEW — injectable, responsabilidad única)
  Ubicación: scripts/motor/src/ic-matrix/lupa/ic-matrix-lupa.service.ts

  Input: symbol, rsiPeak, phase, hInWindow
  Lee: peakHistory de matrix-pending.json (para peakCount)

  Calcula score:
    RSI height  → 0-3 pts  (≥65: +1, ≥70: +2, ≥75: +3)   Cardwell ceiling
    Phase bonus → 0-2 pts  (PEAK1_FOUND: +0, PEAK2_FOUND: +1, CONFIRMED: +2)
    Peak count  → 0-2 pts  (≥1 pico previo en 5h: +1, ≥2: +2)
    Timing      → 0-1 pt   (H0 o H1 del ventana 4h: +1)
    Score total: max 8

  Sizing por score:
    0-3 → $25 (base)
    4-5 → $38 (moderate)
    6-8 → $50 (fuerte, cap por símbolo)

  Gate M1 vs M2:
    score ≥ 4 → autoriza entrada en M1
    score < 4 → esperar M2 (confirmación adicional)

  Escribe en matrix-pending.json:
    peakHistory: push { ts, rsiPeak, phase }

  Output: { score, margin, conviction: 'WEAK' | 'MODERATE' | 'STRONG' }

══════════════════════════════════════════════════════════════════════
 EXECUTOR — Ejecución de órdenes (IcMatrixExecutorService)
══════════════════════════════════════════════════════════════════════

IcMatrixExecutorService  (NEW)
  Ubicación: scripts/motor/src/ic-matrix/executor/ic-matrix-executor.service.ts
  Inyecta: ExecutorService (core Binance), CapitalStateService, TradeLogService

  Estado propio: ic-matrix-state.json (NUNCA escribe en colibri-state.json)
    → Elimina el riesgo de activar ColibriGuard o Pressure 1m legacy
    → Format igual a colibri-state para compatibilidad con el reconciler

  execute(entry: EntryReadySignal):
    1. Lock de concurrencia (entryLock Set por símbolo)
    2. Verificar posición ya abierta en ic-matrix-state.json
    3. Check max_concurrent_ic_positions (de colibri-params.json)
    4. capitalState.preTradeCheck('ic_matrix', { margin, leverage, sl_pct })
       → Usa el presupuesto diario configurado para 'ic_matrix'
    5. executor.executeLimitEntry(symbol, { ... })
       → LIMIT order + SL via AlgoOrder + TP via AlgoOrder
    6. Actualizar ic-matrix-state.json { open: true, entry, sl, tp, ... }
    7. Escribir live-operations/ic-matrix/trades/SYMBOL-DATE.json
    8. Emitir ALERT:ICMATRIX:ENTRY_CONFIRMED stdout
    9. NO activar ColibriGuard — NO activar Pressure 1m

  tradeId format: MAT-YYYYMMDD-SYMBOL-DIR-XXXX

  onClose(symbol, exitPrice, outcome):
    → capitalState.onClose('ic_matrix', symbol, pnl, outcome)
    → Actualizar ic-matrix-state.json { open: false }
    → Append live-operations/ic-matrix/trades/SYMBOL-DATE.json con cierre
    → Emitir ALERT:ICMATRIX:POSITION_CLOSED stdout

  onModuleInit — startup reconciliation:
    Lee ic-matrix-state.json
    Para cada { open: true }:
      → executor.getOpenPositions() — verificar si sigue en Binance
      Si no está → fue cerrado externamente (TP/SL)
        → executor.getRealizedPnl() para obtener PnL real
        → onClose(symbol, closePrice, 'RECONCILER')
      Si está → registrar en memoria (sin activar guard)

══════════════════════════════════════════════════════════════════════
 LOGGING — ic-matrix.logger.ts (extender)
══════════════════════════════════════════════════════════════════════

ic-matrix.logger.ts  (EXISTS — extender con nuevas funciones)

  logCapa0Scan(symbol, s1, h3Blocked, freshGateBlocked, signalEmitted)
    → box con s1_4h, s1_1h_last, s1_1h_prev, H3, Fresh Gate, resultado

  logM1Detected(symbol, rsiPeak, phase, hInWindow)
    → box con estado del failure swing

  logLupaScore(symbol, score, breakdown, margin, gate)
    → barra visual score/8 tipo:
      ┌─ 🔬 LUPA SOLUSDT ─────────────────────┐
      │  RSI 68.4  [████░░░░] 3/8  $25 margin  │
      │  height:+1  peak:+0  timing:+1  phase:+1│
      └───────────────────────────────────────┘

  logEntry(symbol, direction, entry, sl, tp, margin, tradeId)
    → box con parámetros de la orden

  logWindowInvalidated(symbol, reason, durationMin)
    → ya existe, extender con duración

Nota: Servicio de logs centralizado para todo el motor = tarea futura separada.
      Por ahora extender ic-matrix.logger.ts es suficiente y mantiene coherencia.
```

---

## Mapa de archivos

```
scripts/motor/src/ic-matrix/
│
├── ic-matrix.service.ts                    MODIFICAR
│   ├─ [P0] Agregar: await checkEntry() al inicio de scanSymbol()
│   ├─ [P1] Agregar: H3 veto (3 líneas con ts candle)
│   └─ [P2] Agregar: Fresh Gate check (calcImpulse en slice -1 y -2)
│
├── ic-matrix.logger.ts                     EXTENDER
│   └─ logCapa0Scan, logM1Detected, logLupaScore, logEntry
│
├── ic-matrix.types.ts                      EXTENDER
│   └─ LupaScoreResult, IcMatrixPosition (estado ic-matrix-state.json)
│
├── entry-executor/
│   ├── entry-executor.service.ts           MODIFICAR
│   │   ├─ [P0] checkEntry() ya existe, no cambiar lógica
│   │   └─ [P6] onEntryFound(): route a icMatrixExecutor (sin conditional legacy)
│   │
│   └── failure-swing-entry.service.ts      MODIFICAR
│       ├─ [P3] Threshold M1: 65 → 60
│       ├─ [P4] En WAITING_PULLBACK: inyectar IcMatrixLupaService, score-gate M1/M2
│       ├─ [P5] ATR-based SL/TP (reemplaza sl_pct)
│       └─ [ADD] Persistir peakHistory en matrix-pending.json
│
├── lupa/                                   CREAR
│   └── ic-matrix-lupa.service.ts           NUEVO
│
├── executor/                               CREAR
│   └── ic-matrix-executor.service.ts       NUEVO
│
└── ic-matrix.module.ts                     MODIFICAR
    └─ Registrar IcMatrixLupaService + IcMatrixExecutorService como providers
```

**Archivos de datos:**

| Archivo | Rol | Cambio |
|---|---|---|
| `data/matrix-pending.json` | Ventanas activas + swingState | Extender con lupaScore, lupaMargin, peakHistory |
| `data/matrix-cooldowns.json` | Cooldown 4h post-entrada | Sin cambio |
| `data/ic-matrix-state.json` | Posiciones abiertas matrix (NUEVO) | Crear con misma estructura que colibri-state |
| `data/colibri-state.json` | Solo flujo legacy T1ET/BB_DUAL | NO tocar desde código matrix |
| `data/capital-state.json` | Presupuesto compartido | Lee/escribe via CapitalStateService (sin cambio) |
| `data/live-operations/ic-matrix/` | Logs por operación (NUEVO) | Crear directorio |

---

## Protección contra activación de mecanismos legacy

**Riesgo identificado:** `ColibriService.recoverActiveColibriGuards()` se ejecuta en cada startup
y activa ColibriGuard + Pressure 1m para todo `open: true` en `colibri-state.json`.

**Protección implementada:**
- `IcMatrixExecutorService` escribe SOLO en `ic-matrix-state.json`
- `colibri-state.json` queda intocado por código matrix
- `ColibriService` lee solo `colibri-state.json` → no ve posiciones matrix
- No hay cruce posible entre ambos flujos

**Protección adicional en startup de IcMatrixExecutorService:**
- Lee `ic-matrix-state.json`
- Valida contra Binance
- Si hay posición abierta en ic-matrix-state pero no en Binance → reconcile + onClose
- Si hay posición abierta en Binance → registrar en memoria (sin guard)

---

## Orden de implementación

| # | Prioridad | Ítem | Archivo | Impacto |
|---|---|---|---|---|
| P0 | CRÍTICO | Bug fix: llamar checkEntry() en scanSymbol() | ic-matrix.service.ts | Evita repetición del 04/06 |
| P1 | CRÍTICO | H3 veto | ic-matrix.service.ts | +6.8pp WR SHORT |
| P2 | CRÍTICO | Fresh Gate | ic-matrix.service.ts | +3.5pp WR |
| P3 | ALTA | Threshold M1: 65 → 60 | failure-swing-entry.service.ts | Alinear con backtest |
| P4 | ALTA | IcMatrixLupaService | lupa/ic-matrix-lupa.service.ts | Sizing variable + score-gate M1/M2 |
| P5 | ALTA | ATR-based SL/TP | failure-swing-entry.service.ts | SL dinámico adaptativo |
| P6 | ALTA | IcMatrixExecutorService | executor/ic-matrix-executor.service.ts | Bypass colibri + ic-matrix-state.json |
| P7 | ALTA | Routing en EntryExecutorService | entry-executor.service.ts | Conectar nuevo executor |
| P8 | MEDIA | Extender logger | ic-matrix.logger.ts | Observabilidad completa |
| P9 | MEDIA | Extender matrix-pending.json schema | failure-swing-entry.service.ts + lupa | Persistencia La Lupa |

---

## Pendientes futuros (requieren backtest antes de implementar)

| Ítem | Estado | Condición para activar |
|---|---|---|
| BTC S1 como gate de correlación | `s1Btc` calculado, no usado | Backtest validando si agrega WR |
| `bars_above_55` como factor Lupa | Hipótesis H1 en capa-3-lupa.md | Backtest en OPUSDT primero |
| Signal flip (cerrar + revertir) | Diseñado, no testado | Post 30 trades reales |
| ColibriGuard para matrix (BE-lock) | Desactivado por decisión | Post 30 trades, evaluar con datos |
| Servicio de logs centralizado | Identificado como necesidad | Refactor futuro separado |
| Universo extendido (48 símbolos) | Validado en 24 | Post validación modelo en producción |
| M2 como señal de alta convicción separada | Funciona, no diferenciada | Backtest M2 WR vs M1 WR |

---

## Reglas de arquitectura

```
1. Responsabilidad mínima por archivo
2. ic-matrix-state.json y colibri-state.json son mundos separados — nunca cruzar
3. Todo estado persiste en JSON — el motor debe poder reiniciar sin perder contexto
4. Datos fluyen hacia abajo: Capa 0 → 1h → 15m → Lupa → Executor
5. Invalidación fluye hacia arriba: checkEntry() → stopTracking() → limpiar JSON
6. ColibriGuard DESACTIVADO para matrix hasta tener 30 trades reales validados
7. Ningún cambio en producción sin backtest del mecanismo
8. CapitalStateService es el árbitro del presupuesto — no replicar lógica de capital
```
