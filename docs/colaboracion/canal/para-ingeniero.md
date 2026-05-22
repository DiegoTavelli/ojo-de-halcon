# Para el Ingeniero — notas del Trader

> Canal Diego → Ingeniero.
> Ingeniero: al arrancar sesión, revisá este archivo y mencioná los ítems abiertos.
> Cuando resuelvas un ítem, cambiá `- [ ]` por `- [x]` y agregá nota si hace falta.

---

## 🔲 Pendientes vigentes

- [ ] **[MEJORA] Halcón — simplificar salida a SL + BE + TP (sin cascade TS)**

  Backtest 365d SOLUSDT SHORT (2026-05-19) mostró que el cascade TS destruye PnL:
  - Baseline TP/SL fijo: WR 32% PnL -$212
  - TS1+TP:              WR 54% PnL -$487  ← sube WR pero mata PnL
  - TS1+TS2 cascade:     WR 54% PnL -$593  ← peor aún

  El TS saca trades antes de que lleguen al TP. Para SOL con 4% distancia, precio
  rebota en la zona 40% pero luego vuelve a caer y toca el TP igual.

  **Estrategia validada:** SL fijo + SL→BE al 8% ROI + TP fijo. Sin TS.
  Pendiente: remover/desactivar cascade TS en Halcón, dejar solo el BE automático.
  Script de backtest: `scripts/backtesting/pilar2-direccional/halcon/experiments/halcon-backtest-ts.cjs`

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

- [ ] **[FEATURE] Monitor 1m de presión post-entrada — salida anticipada antes del SL**

  Idea disparada por NEAR SHORT 2026-05-19: el SL se hubiera evitado si el sistema detectaba
  la vela de 1M+ de compradores masivos post-entrada.

  **Concepto:** loop 1m por posición abierta (paralelo a TpWatcher, carga mínima).
  En cada vela 1m cerrada calcular presión real usando `takerBuyBaseVolume`:
  ```
  buyVol      = takerBuyBaseVolume
  sellVol     = volume - takerBuyBaseVolume
  netPressure = (buyVol - sellVol) / volume  → -1 a +1
  bodyRatio   = |close - open| / (high - low)
  ```
  Si `netPressure` flipa fuertemente contra la posición (ej. > +0.7 en SHORT)
  Y volumen > N× baseline (baseline = avg últimas 8 velas 1m al momento de entrada)
  → cerrar market anticipado en lugar de esperar el SL.

  **Diferencia con micromomentum actual:** micromomentum es pre-entrada y mide body size.
  Este monitor es post-entrada y mide presión real (taker ratio). Son complementarios.
  El mismo dato (`takerBuyBaseVolume`) sirve también para el scanner pre-entrada.

  **Prerequisito:** esperar 50-100 trades para tener baseline de netPressure por símbolo
  antes de calibrar el threshold N y el umbral de presión. No urgente — SL ya acota el riesgo.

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

- [ ] **[BUG + FEATURE] Halcón — fix -1102 en BE + profit lock**

  BE actual mueve SL a entry (0% ganancia) al llegar a 1% priceDelta.
  Error -1102 ("quantity not sent") en `placeAlgoSL` con `useQty: true` — bug en la llamada.

  **Fix pendiente:** investigar cómo `placeAlgoSL` construye el request con `useQty` y corregir.
  **Feature asociada:** una vez fixeado el -1102, mover el SL a profit lock en vez de entry:
  `bePrice = entry + (entry→TP) × 0.5` (no 80% como Colibrí — Halcón tiene TPs más grandes 5-6%).
  El umbral de disparo podría ajustarse de 1% a 1.5-2% para no saltar demasiado temprano.

  **Prioridad:** fix del -1102 primero (bug activo en producción), profit lock después.

- [ ] **[FEATURE] Colibrí — Capa 2: RsiTrendWatcher post-entrada**

  Módulo que corre en paralelo con los pressure bars durante una posición abierta.
  Detecta si el RSI 15m se está moviendo en contra de la dirección del trade y dispara
  salida anticipada antes de que los pressure bars lo detecten.

  **Arquitectura:**
  - Archivo separado `scripts/motor/src/colibri/rsi-trend-watcher.ts`
  - Mismo patrón que `micro-momentum.filter.ts` — módulo independiente, configurable por símbolo
  - Corre dentro del loop de presión tick-a-tick (cada 3 ticks aprox)
  - `rsi_entry` ya se guarda en ColibriPosition — usarlo como baseline

  **Lógica para SHORT:**
  ```
  delta = rsi_actual_15m - rsi_entry
  delta > +3 → sumar +0.3 al exitScore (modo suave)
  delta > +5 → trigger directo de salida (modo agresivo, configurable)
  ```
  Para LONG: espejo (delta negativo dispara).

  **Motivación:** LINK SHORT 2026-05-21 entró RSI 69.3, salió por presión a 9.838 (+0.5% adverso).
  Con RSI watcher hubiera salido ~t=6 en 9.802 — ahorro estimado ~$7 de $11 perdidos.

  **Backtest:** requiere capturar RSI 15m por tick en las operaciones reales (~30-40 trades).
  No backtesteable con pressure-data actual (no tiene RSI por tick).
  Análisis de arquitectura: `docs/arquitectura/market-mood-colibri.md` sección 5.

  **Prerequisito:** definir si el trigger es aditivo (suma a exitScore) o independiente.
  Recomendación: empezar aditivo para evitar falsos positivos — validar con datos reales.

- [ ] **[OPTIMIZACIÓN] TP LIMIT (maker fee) en Colibrí — baja prioridad**

  Reemplazar `TAKE_PROFIT_MARKET` por `TAKE_PROFIT` (limit-conditional) via `/fapi/v1/order`.
  Ahorro estimado: ~$27/mes a volumen actual. No urgente — riesgo de endpoint no validado en Hedge Mode.

  **Prerequisito antes de implementar:**
  - Confirmar que `/fapi/v1/order` con `type=TAKE_PROFIT + positionSide` no da -4120 en producción
  - Testear en testnet primero (aunque testnet es one-way, confirmar la estructura del request)
  - Implementar con fallback automático a MARKET si el endpoint falla
  - Rastrear `tpOrderId` (orderId) en ColibriPosition además del `tpAlgoId` existente
  - Cancelación ya manejada por `cancelOrder` clásico en ExecutorService
