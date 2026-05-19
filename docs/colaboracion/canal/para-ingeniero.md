# Para el Ingeniero — notas del Trader

> Canal Diego → Ingeniero.
> Ingeniero: al arrancar sesión, revisá este archivo y mencioná los ítems abiertos.
> Cuando resuelvas un ítem, cambiá `- [ ]` por `- [x]` y agregá nota si hace falta.

---

## 🔲 Pendientes vigentes

- [ ] **[REFACTOR] Separar PositionWatcherService de TpWatcherService**

  TpWatcherService mezcla lógica de Mantis/Halcón (cascade, TS steps, funding auto-close)
  con la de Colibrí (solo detección de cierre + onClose). Para Colibrí el nombre y la función
  son incorrectos. Workaround actual: `suppressTpZone: true`.

  **Plan:**
  - Crear `PositionWatcherService` — loop 60s, solo detecta cierre y llama `onClose()`
  - `TpWatcherService` queda exclusivo para Mantis/Halcón (cascade, TP_ZONE, funding close)
  - ColibriService usa `PositionWatcherService`
  - No urgente — workaround funcional

- [ ] **[MEJORA] Taker buy/sell ratio en scanner Colibrí**

  Dato relevante para validar reversiones en 15m. Indica si compradores/vendedores agresivos
  confirman el rechazo en la BB.

  **Implementación:** agregar `/fapi/v1/takerbuybasevolume` en `buildSnap()` del scanner.
  Enviar como `takerRatio` en la señal. Filtro per-símbolo decide cómo usarlo.
  **Prerequisito:** esperar 50-100 trades en live-ops para validar correlación con outcomes.

- [ ] **[MEJORA] range_pct y bb_width_pct al scanner Colibrí**

  Para que el filtro de cada símbolo pueda discriminar toques en bandas comprimidas
  o velas de rango mínimo (señal sin fuerza real).

  **Campos a agregar:**
  - `range_pct` — rango de la vela / precio (vela demasiado chica = señal débil)
  - `bb_width_pct` — (bbUpper - bbLower) / precio (banda comprimida = toque sin fuerza)

  **Prerequisito:** igual que taker ratio — esperar datos reales en live-ops para validar.
  Hablado en sesión 2026-05-18.

- [ ] **[FEATURE] SL a Break Even — Módulo 2 del Operador**

  Cuando la posición está X% en ganancia, mover el SL al precio de entrada automáticamente.
  Útil principalmente para Halcón. Colibrí no lo necesita (TP/SL fijos, trades cortos).

- [ ] **[FEATURE] Mantis Tipo B — entrada por funding alto + agotamiento sin pump extremo**

  Variante que no requiere pump_high histórico. Trigger: `rsi_1h < 75 AND funding > 0.04%
  AND vol_4h < 0.4x`. Requiere backtest antes de implementar.

- [ ] **[MEJORA] Agregar `leverage` a `tpWatcher.start()` en Mantis**

  Igual que se hizo en Colibrí (2026-05-19): pasar `leverage: params.leverage` al iniciar
  el TpWatcher para que `pnlPct` en los logs muestre ROI real (× leverage) y no solo
  el movimiento de precio puro. Solo afecta métricas de log, no ejecución de órdenes.

- [ ] **[OPTIMIZACIÓN] TP LIMIT (maker fee) en Colibrí — baja prioridad**

  Reemplazar `TAKE_PROFIT_MARKET` por `TAKE_PROFIT` (limit-conditional) via `/fapi/v1/order`.
  Ahorro estimado: ~$27/mes a volumen actual. No urgente — riesgo de endpoint no validado en Hedge Mode.

  **Prerequisito antes de implementar:**
  - Confirmar que `/fapi/v1/order` con `type=TAKE_PROFIT + positionSide` no da -4120 en producción
  - Testear en testnet primero (aunque testnet es one-way, confirmar la estructura del request)
  - Implementar con fallback automático a MARKET si el endpoint falla
  - Rastrear `tpOrderId` (orderId) en ColibriPosition además del `tpAlgoId` existente
  - Cancelación ya manejada por `cancelOrder` clásico en ExecutorService
