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

- [ ] **[REFACTOR] Separar PositionWatcherService de ColibriGuardService**

  ColibriGuardService mezcla lógica de Mantis/Halcón (cascade, TS steps, funding auto-close)
  con la de Colibrí (solo detección de cierre + onClose). Para Colibrí el nombre y la función
  son incorrectos. Workaround actual: `suppressTpZone: true`.

  **Plan:**
  - Crear `PositionWatcherService` — loop 60s, solo detecta cierre y llama `onClose()`
  - `ColibriGuardService` queda exclusivo para Mantis/Halcón (cascade, TP_ZONE, funding close)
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

  **Concepto:** loop 1m por posición abierta (paralelo a ColibriGuard, carga mínima).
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

- [ ] **[MEJORA] Agregar `leverage` a `ColibriGuard.start()` en Mantis**

  Igual que se hizo en Colibrí (2026-05-19): pasar `leverage: params.leverage` al iniciar
  el ColibriGuard para que `pnlPct` en los logs muestre ROI real (× leverage) y no solo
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

- [ ] **[ESTRATEGIA NUEVA] 🦢 Garza — LONG lento en agotamiento de caída con divergencia alcista**

  ### Origen y nombre

  Nombre: **Garza** — ave que espera inmóvil horas y golpea exacto cuando el pez está en posición.
  Captura la esencia: paciencia, vigilancia, entrada solo cuando el momentum confirma.
  Contraste directo con Colibrí (entra y sale rápido). Garza espera 2-4 horas antes de entrar.

  Surgida de análisis de 3 casos históricos en AVAX 15m (sesión 2026-05-23).
  El sistema actual detecta la señal BB pero descarta el trade (BTC bearish, score bajo, correcto).
  El gap: después del rechazo el sistema **se olvida**. No hay mecanismo de seguimiento post-señal.

  ---

  ### Los 3 casos documentados

  **Caso 1 — AVAX 15m, 2026-05-21:**
  - 07:15 ART → BB touch inferior, RSI piso 31.56. No entra (correcto — precio sigue bajando).
  - 10:30 → TRAMPA: RSI recuperó parcialmente (~42), precio hizo nuevo mínimo → RSI vuelve a bajar.
  - 12:00 → RSI base 47, segundo piso más alto que el primero (divergencia).
  - 13:45 → RSI subiendo con fuerza + volumen verde grande. Entrada válida. Precio subió ~3%.

  **Caso 2 — AVAX 15m, 2026-05-19:**
  - 08:30 ART → señal BB con volumen. Precio sigue cayendo.
  - 11:45 → segunda señal BB (precio más bajo). RSI llegó a piso ~28.
  - 12:00 aprox → piso RSI subiendo, precio no hace nuevo mínimo.
  - 13:15 → RSI lineal en ~47 subiendo. Precio consolidando. Entrada válida.

  **Caso 3 — AVAX 15m, 2026-05-17 al 18:**
  - 17/05 20:30 → señal BB, vela roja con volumen enorme. Precio sigue cayendo.
  - 18/05 03:15 → RSI piso, sube pero precio cae de nuevo → TRAMPA clásica.
  - 18/05 07:30 → RSI segundo piso (más alto que el de 03:15). Precio no perfora mínimo anterior.
  - 18/05 08:30 → RSI subiendo + posible entrada confirmada en velas 5m.

  **Patrón común a los 3 casos:**
  ```
  BB touch → precio sigue cayendo → RSI piso P1 (28-35)
  → Primera recuperación RSI → precio hace nuevo mínimo → trampa (RSI vuelve a bajar)
  → RSI piso P2 (P2 > P1, zona 35-42) + precio NO hace nuevo mínimo → divergencia alcista
  → RSI sube desde P2 cruzando 50 con momentum + volumen en alza → ENTRADA
  ```

  ---

  ### Flujo de 4 fases (lógica de la estrategia)

  ```
  FASE 1 — Alerta temprana (trigger: BB touch inferior 15m)
    BB touch inferior detectado por scanner existente
    RSI cae a zona <35 (piso P1)
    → NO entrar. Registrar evento. Abrir "watching mode" para ese símbolo.
    → Duración máxima del watching: 90-120 min (si no resuelve, expirar y olvidar)

  FASE 2 — Primera recuperación (detección de trampa)
    RSI sube desde P1
    Si precio hace nuevo mínimo mientras RSI sube → ES TRAMPA
      → Registrar nuevo piso de precio. RSI volverá a caer.
      → Continuar watching (el P2 de RSI que venga debería ser > P1 → divergencia)
    Si precio NO hace nuevo mínimo → saltar a FASE 3 directamente

  FASE 3 — Confirmación de divergencia alcista
    RSI forma P2 > P1 (piso secundario más alto, zona 35-42)
    Precio no perforó el mínimo de P1 → divergencia alcista confirmada
    RSI empieza a subir desde P2 con 2+ velas consecutivas al alza
    → Candidato a entrada

  FASE 4 — Entrada
    Trigger: RSI cruza 50 subiendo + precio lateral o subiendo + volumen ≥ 1.5× promedio últimas 5 velas
    Entrada: LONG LIMIT -0.1% del precio actual
    SL: mínimo del P2 de precio (el segundo piso que formó)
    TP: banda media BB (SMA20) o +1.5% desde entrada
    → NO esperar RSI 70 para entrar — ahí el recorrido ya se capturó en gran parte
  ```

  ---

  ### Integración con Colibrí (diseño propuesto)

  **Capital:** mismo pool de Colibrí (available_usd compartido). No capital separado.
  El watching mode NO compromete capital — solo la entrada real lo hace.

  **Convivencia SHORT/LONG:**
  Mientras un símbolo tiene watching mode de Garza activo → Colibrí clásico lo **omite** para ese par.
  Razón: entrar SHORT en el mismo par mientras Garza espera un LONG es contradictorio.
  Si el watching expira sin entrada → símbolo vuelve a estar disponible para Colibrí.

  **Cuántos símbolos simultáneos:** ilimitado en watching (sin capital comprometido).
  Capital comprometido: igual que Colibrí — op_size_usd por entrada activa.

  **Módulos reutilizables de Colibrí:**
  - Scanner BB existente → ya detecta BB touch inferior (trigger de FASE 1)
  - CapitalService → sin cambios
  - ExecutorService → sin cambios
  - PositionWatcher → sin cambios
  - RSI pattern → reemplazado por lógica de 4 fases (módulo nuevo)

  **Módulos nuevos requeridos:**
  - `GarzaWatcherService` — estado de watching por símbolo (FASE 1-3)
  - `GarzaEntryFilter` — implementa IEntryFilter con lógica de divergencia alcista
  - Endpoint HTTP: `POST /garza/activate` (análogo a `/mantis/activate`)

  ---

  ### Diferencia estructural clave vs Colibrí SHORT

  | | Colibrí SHORT | Garza LONG |
  |---|---|---|
  | Tiempo señal → entrada | 1-5 min | 60-180 min |
  | RSI en entrada | >65-70 (sobrecomprado) | ~50-55 (subiendo desde piso) |
  | Tipo de confirmación | Rechazo inmediato en BB | Divergencia alcista + volumen |
  | SL | % desde entrada | Mínimo del piso P2 (estructural) |
  | BTC bias | Penaliza fuerte si bullish | A revisar — BTC bajista es el contexto normal |

  ---

  ### Pregunta abierta: BTC bias

  El scorer actual penaliza fuerte cuando BTC está bajista. Pero en el setup de Garza,
  cuando AVAX cae fuerte, BTC suele estar bajista — es exactamente el contexto del setup.
  Evaluar si para Garza el BTC bias debe pesar diferente o ignorarse en FASE 4.

  ---

  ### Plan de validación antes de implementar

  **Script de backtest necesario (estimado: 1 sesión de desarrollo):**
  ```
  Input: klines históricas 15m AVAX/NEAR/SOL, últimos 6 meses (~17.000 velas por par)
  Por cada BB touch inferior detectado:
    1. Registrar precio P1, RSI P1, timestamp
    2. Seguir las siguientes 20 velas:
       - ¿RSI llegó a <35?
       - ¿Precio hizo nuevo mínimo post-P1? (trampa)
       - ¿RSI formó P2 > P1 mientras precio no perforó? (divergencia)
       - ¿RSI cruzó 50 con precio no perforado?
    3. Outcome: si se hubiera entrado en cruce RSI 50, ¿precio subió ≥1.5% en las siguientes 8 velas?
  Output: tasa de éxito del patrón, SL promedio, recorrido promedio
  ```

  **Prerequisito:** correr el backtest antes de tocar código de producción.
  Si la tasa de éxito < 55% → no vale construirlo. Si > 60% → proceder.

  **Estado:** idea conceptual documentada con 3 casos reales. No tocar hasta que Diego
  lo priorice y se corra el backtest de validación.

- [ ] **[INVESTIGACIÓN] IC Matrix — mecanismo de entrada LONG alternativo al Failure Swing**

  El sistema IC Matrix tiene edge asimétrico: 303 entries SHORT vs 85 LONG.
  La causa es estructural: LONGs requieren S1=BULL + RSI oversold — combinación rara
  porque en tendencia alcista 4h el RSI 1h raramente llega a zona oversold antes de rebotar.

  Validado en h44 y h45: ni con S1=NEUTRAL ni durante el bull run real de SOL ($20→$180)
  los LONGs alcanzan WR ≥ 84% OOS. El Failure Swing Bottom no tiene el mismo edge que el Top.

  **Hipótesis a explorar:** para LONGs, usar un mecanismo de entrada distinto al Failure Swing.
  Candidatos a backtestear:
  - Breakout de estructura (precio supera resistencia con volumen)
  - Pullback a EMA en tendencia (EMA21 o EMA50 en 1h con impulso 4h positivo)
  - RSI divergencia alcista 15m (similar a lo que hace Garza pero en timeframe mayor)

  **Prerequisito:** ninguno — investigación pura en backtesting-matrix.
  **Prioridad:** baja — el sistema funciona bien en SHORT. Esto amplía cobertura en bull markets.
  **Estado:** agendado 2026-06-13. No tocar hasta que Diego lo priorice.

---

## 🔲 Pendientes de sesión 2026-06-14 (prioridad alta)

- [ ] **[FEATURE] Gate M1A SHORT — implementar en motor**

  Spec validado con backtesting (h52→h55, 49 símbolos, OOS 2025-06→presente):
  ```
  Veto M1A SHORT si ER_1h_signed > +0.618
  ER_1h_signed = (close_1h[i] - close_1h[i-10]) / Σ|close_1h[j]-close_1h[j-1]|  → [-1,+1]
  Aplica SOLO cuando: mechanism === M1A AND dir === SHORT
  ```
  Impacto: 7727 → 6226 trades (-19.4%) | WR 88.2% → 89.5% (+1.4pp)
  CIMA no necesita gate (pérdidas distribuidas uniformemente, h55 lo confirmó).

  **Dónde implementar:** `scripts/motor/src/ic-matrix/ic-matrix.service.ts`
  Necesita: función `calcER1hSigned(closes: number[], period=10): number` y veto antes de encolar señal M1A SHORT.

- [x] **[VALIDAR] MCP binance-smartgrid — confirmar acceso a sub-cuenta** ✓ 2026-06-14

  Validado via HTTP directo con keys SG_: balance $1,000.70 USDT — distinto a la cuenta principal.
  El servidor MCP cargará correctamente tras reiniciar VS Code.
  Sin posiciones abiertas al momento de validación.

---

## 🔲 Pendientes de sesión 2026-06-14 (baja prioridad)

- [ ] **[INVESTIGACIÓN] ER para CIMA — explorar otros timeframes**

  h55 buscó gates CIMA en CI_1h. Sin resultado útil (+0.5pp máximo).
  Si en el futuro se quiere explorar más: probar ER_4h_signed (¿CIMA entra contra tendencia 4h?).
  Por ahora: CIMA no tiene gate de market mood — documentado y cerrado.

---

## 🔲 Pendientes previos (vigentes)

- [ ] **[OPTIMIZACIÓN] TP LIMIT (maker fee) en Colibrí — baja prioridad**

  Reemplazar `TAKE_PROFIT_MARKET` por `TAKE_PROFIT` (limit-conditional) via `/fapi/v1/order`.
  Ahorro estimado: ~$27/mes a volumen actual. No urgente — riesgo de endpoint no validado en Hedge Mode.

  **Prerequisito antes de implementar:**
  - Confirmar que `/fapi/v1/order` con `type=TAKE_PROFIT + positionSide` no da -4120 en producción
  - Testear en testnet primero (aunque testnet es one-way, confirmar la estructura del request)
  - Implementar con fallback automático a MARKET si el endpoint falla
  - Rastrear `tpOrderId` (orderId) en ColibriPosition además del `tpAlgoId` existente
  - Cancelación ya manejada por `cancelOrder` clásico en ExecutorService
