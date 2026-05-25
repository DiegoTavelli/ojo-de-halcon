# Arquitectura de Capital y Estado — Pilar 2

> Documento de referencia para entender el flujo completo del capital, cómo interactúa
> con cada estrategia, y qué mecanismos cubren cada tipo de error.
> **Actualizar este archivo cada vez que se modifique la arquitectura de estado.**

---

## 1. Archivos de estado (fuente de verdad)

```
scripts/motor/data/
├── capital-state.json      ← capital, PnL, operaciones activas por estrategia
├── colibri-state.json      ← lock por símbolo (open: true/false) de Colibrí
└── colibri-guard-state.json   ← watchers activos de ColibriGuard (persiste entre reinicios)
```

Ningún estado vive en memoria sin respaldo en disco. Si el motor se reinicia, todo
se recupera desde estos archivos.

---

## 2. capital-state.json — estructura

```
{
  wallet_balance_usdt: number        ← balance real de Binance (reconciler lo actualiza c/2min)
  withdrawn_usdt: number             ← retiros manuales acumulados (auto-detectados o vía POST /capital/withdraw)
  strategies: {
    colibri: { StrategyState }
    halcon:  { StrategyState }
    mantis:  { StrategyState }
  }
  orphaned_operations: []            ← posiciones en Binance sin estrategia que las reclame
}

StrategyState {
  capital_usdt          ← asignado manualmente, no cambia automáticamente
  op_size_usdt          ← tamaño por operación configurado
  min_available_usdt    ← piso: no entrar si available cae por debajo
  available_usdt        ← capital_usdt + pnl_net_usdt - margin_in_use_usdt  (recalculado en cada evento)
  margin_in_use_usdt    ← suma de margin de operaciones activas
  pnl_net_usdt          ← PnL neto acumulado desde el último reset manual
  pnl_today_usdt        ← PnL del día (reset automático al cambiar de fecha)
  operations: []        ← operaciones abiertas con todos sus campos
}
```

---

## 3. Flujo de capital por operación

### 3a. Colibrí — LIMIT entry (activo desde 2026-05-17)

```
                        APERTURA
                            │
          ┌─────────────────▼─────────────────┐
          │  preTradeCheck()                  │
          │  · available >= margin            │
          │  · available >= min_available     │
          │  · sin posición duplicada         │
          └─────────────────┬─────────────────┘
                            │ ok
          ┌─────────────────▼─────────────────┐
          │  state[symbol] = { open: true }   │ ← lock preventivo ANTES de enviar
          │  persiste colibri-state.json      │
          └─────────────────┬─────────────────┘
                            │
          ┌─────────────────▼─────────────────┐
          │  POST /fapi/v1/order              │
          │  type: LIMIT, GTC                 │
          │  precio: mercado ± 3 ticks        │ ← SHORT: +3t (encima del ask)
          └─────────────────┬─────────────────┘   LONG: -3t (debajo del bid)
                            │
          response.status === "FILLED"? ──────────────────────────┐
                            │ no                                   │ sí
                            ▼                                      │
          esperar 15s (polling cada 3s)                           │
                            │                                      │
          ¿se llenó?        │                                      │
          ├─ sí ────────────┘                                      │
          └─ no → DELETE order (cancelar LIMIT)                    │
                  state[symbol] = { open: false }                  │
                  persiste; retorna (señal ya pasó) ← FIN          │
                                                                   │
                            ┌──────────────────────────────────────┘
                            ▼
          ┌─────────────────────────────────────┐
          │  POST /fapi/v1/algoOrder (SL)       │
          │  POST /fapi/v1/algoOrder (TP)       │
          │  algoType: CONDITIONAL              │
          │  triggerPrice (no stopPrice)        │
          └─────────────────┬───────────────────┘
                            │
          ┌─────────────────▼─────────────────┐
          │  onOpen(strategy, params)         │
          │  · push a operations[]            │
          │  · recalcStrategy()               │
          │    available = capital + pnl_net  │
          │              - margin_in_use      │
          │  · persiste JSON                  │
          └─────────────────┬─────────────────┘
                            │
          state[symbol] = { open: true, ...posición completa }
                            │
              [posición abierta en Binance con SL+TP]
                            │
                        CIERRE
                            │
          ┌─────────────────▼─────────────────┐
          │  onClose(strategy, symbol, pnl)   │
          │  · filtra symbol de operations[]  │
          │  · pnl_net += pnl                 │
          │  · pnl_today += pnl               │
          │  · recalcStrategy()               │
          │  · persiste JSON                  │
          └───────────────────────────────────┘
```

**Notas del flujo LIMIT:**
- Tick size SOLUSDT = $0.01, AVAXUSDT = $0.01, NEARUSDT = $0.001, DOTUSDT = $0.001, LINKUSDT = $0.01
- 3 ticks en SHORT = precio ask + 3×tick → si el mercado sube, se llena sin extra slippage
- 3 ticks en LONG = precio bid - 3×tick → si el mercado baja, se llena como maker
- Si el LIMIT no llena en 15s → cancelar y soltar lock → sin SL/TP (no hay posición)
- Si LIMIT llena pero SL/TP fallan → path de orphan recovery (igual que antes)
- Fee maker (0.02%) vs taker (0.04%) = ahorro $0.12 por trade en $600 notional

### 3b. Halcón — MARKET entry

```
                        APERTURA
                            │
          ┌─────────────────▼─────────────────┐
          │  preTradeCheck()                  │
          └─────────────────┬─────────────────┘
                            │ ok
          ┌─────────────────▼─────────────────┐
          │  POST /fapi/v1/order (MARKET)     │
          │  POST /fapi/v1/algoOrder (SL)     │
          │  POST /fapi/v1/algoOrder (TP)     │
          └─────────────────┬─────────────────┘
                            │
          ┌─────────────────▼─────────────────┐
          │  onOpen(strategy, params)         │
          │  · persiste JSON                  │
          └─────────────────┬─────────────────┘
                            │
              [posición abierta en Binance]
                            │
                        CIERRE
                            │
          ┌─────────────────▼─────────────────┐
          │  onClose(strategy, symbol, pnl)   │
          └───────────────────────────────────┘
```

---

## 4. Quién llama a onOpen / onClose por estrategia

| Estrategia | onOpen llamado por | onClose llamado por |
|---|---|---|
| **Colibrí** | `ColibriService.executeEntry()` tras confirmar LIMIT fill + SL + TP | `ColibriService` en exit handler (TP/SL/MAX_TIME) + Reconciler si detecta cierre |
| **Halcón** | `HalconService.executeEntry()` | `HalconService.monitorPosition()` en paths BINANCE_CLOSE / MAX_TIME / forced |
| **Mantis** | Manual / futuro | Manual / futuro |

---

## 5. Reconciler — ciclo cada 2 minutos

```
CapitalReconcilerService (cada 120s)
        │
        ├─ BinanceCustomFuturesAccount()
        │       │
        │       ├─ updateWalletBalance(balance)
        │       │       │
        │       │       ├─ Calcula: expected = Σ(capital + pnl_net) - withdrawn
        │       │       ├─ diff = balance - expected
        │       │       │
        │       │       ├─ diff < -$5 Y pnl_net no cambió desde ciclo anterior
        │       │       │   → AUTO-REGISTRA retiro (withdrawn_usdt += |diff|)
        │       │       │
        │       │       ├─ diff < -$5 Y pnl_net SÍ cambió
        │       │       │   → ALERT:CAPITAL:DISCREPANCY (throttle 6h)
        │       │       │     "pérdida registrada no explica gap completo"
        │       │       │
        │       │       └─ diff > +$5
        │       │           → ALERT:CAPITAL:DISCREPANCY (throttle 6h)
        │       │             "surplus inesperado — ¿depósito no registrado?"
        │       │
        │       └─ Por cada posición abierta en Binance:
        │               ├─ ¿Está en operations[] de alguna estrategia?  → ok
        │               ├─ No está → registerOrphaned() → ALERT:CAPITAL:ORPHAN
        │               └─ Está en operations[] pero cerrada en Binance → onClose(pnl=0)
        │
        └─ Reconciler actualiza last_sync en capital-state.json
```

---

## 6. colibri-state.json — lock por símbolo

```json
{
  "SOLUSDT":  { "open": false },
  "NEARUSDT": { "open": false },
  "AVAXUSDT": { "open": false },
  "DOTUSDT":  { "open": false },
  "LINKUSDT": { "open": false }
}
```

**Propósito:** impide entrar dos veces en el mismo símbolo.

```
ColibriService.onModuleInit()
    │
    ├─ recoverActiveColibriGuards()       ← restaura ColibriGuards desde colibri-guard-state.json
    ├─ validateStateVsBinance()        ← sincronización inicial (ver sección 7)
    └─ setInterval(validateStateVsBinance, 2min)   ← validación periódica
```

**Flujo del lock:**

```
señal BB+SMC detectada
        │
        ▼
¿state[symbol].open === true?
        │ sí → SKIP (ya hay posición)
        │ no
        ▼
executeEntry() → onOpen() → state[symbol] = { open: true } → persiste
        │
   [posición viva]
        │
exit handler (TP/SL/MAX/forced)
        │
onClose() → state[symbol] = { open: false } → persiste
```

---

## 7. Mecanismo anti-stale: validateStateVsBinance

Protege contra el caso donde `open: true` queda en el JSON pero la posición
ya no existe en Binance (cierre manual, WAF incident, motor caído durante cierre).

```
validateStateVsBinance() — corre al inicio Y cada 2 minutos
        │
        ├─ getOpenPositions() de Binance
        │       → Set de símbolos con positionAmt > 0
        │
        └─ Por cada symbol en colibri-state:
                ├─ open: true Y symbol EN Binance  → ok, no tocar
                ├─ open: true Y symbol NO en Binance
                │       → WARN + state[symbol] = { open: false } + persist
                └─ open: false → ignorar
```

**Tiempo máximo de stale state:** 2 minutos (hasta el próximo ciclo).

---

## 8. Halcón — gestión de estado

Halcón no usa `colibri-state.json`. Su estado vive en memoria dentro de `HalconService`
y se sincroniza con Binance directamente cada 5 minutos via `monitorPosition()`.

```
HalconService — por símbolo (e.g. SOLUSDT)
        │
        ├─ symState[symbol].mode = 'detecting' | 'in_position'
        │
        └─ monitorPosition() cada 5min
                │
                ├─ getOpenPositions()
                │       → busca por symbol Y positionSide (evita confusión LONG/SHORT en Hedge Mode)
                │
                ├─ qty > 0.001 → posición viva, calcular PnL teórico
                │
                └─ qty < 0.001 → posición cerrada
                        ├─ capitalState.onClose('halcon', symbol, pnl, 'BINANCE_CLOSE')
                        ├─ appendLiveOp() → log histórico
                        └─ setSymState(symbol, { mode: 'detecting', position: null })
```

---

## 9. ColibriGuard — estado persistido

```
colibri-guard-state.json  ←  persiste entre reinicios del motor

ColibriGuardService.onModuleInit()
    └─ restaura watchers activos desde el JSON
           → evita quedar con posición abierta sin TP guard después de reinicio
```

**Integración con Colibrí:**
- Colibrí activa ColibriGuard con `suppressTpZone: true`
- Con este flag: el watcher monitorea pero **NO convierte el TP fijo a trailing stop**
- Solo registra el evento para logging; la salida real la gestiona el TP fijo clásico

---

## 10. Mapa completo de errores y cobertura

| Escenario de error | Cómo se detecta | Cómo se resuelve | Tiempo máx |
|---|---|---|---|
| `open: true` stale (posición cerrada manualmente) | `validateStateVsBinance()` | Reset automático a `open: false` | 2 min |
| onClose no llamado (motor caído durante cierre) | Reconciler detecta posición ausente en Binance con op en JSON | `onClose(pnl=0)` automático | 2 min |
| Retiro manual de ganancias a spot | Reconciler detecta diff negativo + pnl_net sin cambio | Auto-registra en `withdrawn_usdt` | 2 min |
| Pérdida no registrada en JSON | Reconciler detecta diff + pnl_net cambió pero gap persiste | `ALERT:CAPITAL:DISCREPANCY` | Inmediato (throttle 6h) |
| Posición en Binance sin estrategia que la reclame | Reconciler cruza posiciones vs operations[] | `ALERT:CAPITAL:ORPHAN` + registro en `orphaned_operations` | 2 min |
| Halcón detecta posición del lado equivocado (Hedge Mode) | `monitorPosition()` filtra por `positionSide === pos.side` | N/A — filtro correcto | Inmediato |
| Motor reiniciado con ColibriGuard activo | `onModuleInit` restaura desde `colibri-guard-state.json` | Restauración automática | Al inicio |
| Motor reiniciado con Colibrí `open: true` legítimo | `recoverActiveColibriGuards()` + `validateStateVsBinance()` | Si hay posición en Binance: mantiene lock. Si no: resetea | Al inicio |

---

## 11. Casos que aún requieren acción manual

| Caso | Por qué es manual | Acción |
|---|---|---|
| Depósito nuevo de capital a futuras | `capital_usdt` es una decisión consciente de asignación | Editar `capital-state.json` → campo `capital_usdt` de la estrategia |
| Surplus inesperado (balance > expected) | Puede ser depósito o error de cálculo — requiere revisión | Verificar origen + ajustar `capital_usdt` o `withdrawn_usdt` |
| Reset de `pnl_net_usdt` | Decisión de contabilidad (ej: cerrar período) | Editar JSON manualmente |
| Agregar nueva estrategia | Requiere código + registro en `capital-state.json` | Desarrollo + edición manual del JSON |

---

## 12. Invariantes que deben mantenerse siempre

```
available_usdt  =  capital_usdt + pnl_net_usdt - margin_in_use_usdt
margin_in_use   =  Σ(op.margin_usdt) para todas las operaciones en operations[]
wallet_balance  ≈  Σ(capital_usdt + pnl_net_usdt) - withdrawn_usdt   (tolerancia $5)
```

Si alguna de estas fórmulas no se cumple → hay un bug o un evento no registrado.

---

## 13. Endpoints HTTP disponibles

```
GET  /capital/state           → estado completo del capital (todas las estrategias)
POST /capital/withdraw        → registrar retiro manual si auto-detección falla
     body: { amount: number, note?: string }

GET  /colibri/state           → estado del lock por símbolo de Colibrí
POST /colibri/signal          → inyectar señal manualmente (debugging)
POST /colibri/close/:symbol   → forzar cierre de posición

GET  /halcon/status           → estado de Halcón por símbolo
POST /halcon/enable/:symbol   → activar símbolo
POST /halcon/disable/:symbol  → desactivar símbolo
POST /halcon/close/:symbol    → forzar cierre
```

---

## 14. Historial de cambios arquitecturales

| Fecha | Cambio |
|---|---|
| 2026-05-17 | `validateStateVsBinance()` — anti-stale en Colibrí (inicio + cada 2min) |
| 2026-05-17 | `capitalState.onClose()` en path BINANCE_CLOSE de Halcón (faltaba) |
| 2026-05-17 | Filtro `positionSide` en `monitorPosition()` de Halcón (Hedge Mode fix) |
| 2026-05-17 | `withdrawn_usdt` en capital-state + auto-detección de retiros en reconciler |
| 2026-05-17 | Throttle 6h en ALERT:CAPITAL:DISCREPANCY |
| 2026-05-17 | `POST /capital/withdraw` endpoint + `CapitalStateController` |
| 2026-05-17 | LINKUSDT agregado a Colibrí (backtest 365d, filtro calibrado v1) |
| 2026-05-17 | Reconciler usa clave compuesta `symbol:positionSide` (fix Hedge Mode — Gap 2) |
| 2026-05-17 | `hadReconcilerClose` flag — evita confundir PnL real con retiro (fix Gap 1) |
| 2026-05-17 | Reconciler reordenado: primero reconcilia posiciones, luego llama `updateWalletBalance` |
| 2026-05-17 | `preTradeCheck` chequeo cross-estrategia por `symbol:direction` — bloquea fusión de posiciones en Hedge Mode |
| 2026-05-17 | `executor.service.ts` — SL/TP migrados a `/fapi/v1/algoOrder` (algoType: CONDITIONAL, triggerPrice). El endpoint clásico devuelve -4120 en Hedge Mode producción. Afectaba a `execute()`, `placeAlgoSL()` y `placeAlgoTP()`. |
| 2026-05-17 | Colibrí migra de MARKET a LIMIT entry: GTC 3 ticks mejor precio, espera máx 15s, cancela si no llena. Fee maker 0.02% vs taker 0.04%. Lock preventivo antes de enviar orden. |
