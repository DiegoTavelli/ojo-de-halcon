# Para el Ingeniero — notas del Trader

> Canal Diego → Ingeniero.
> Ingeniero: al arrancar sesión, revisá este archivo y mencioná los ítems abiertos.
> Cuando resuelvas un ítem, cambiá `- [ ]` por `- [x]` y agregá nota si hace falta.

---

## ✅ Completado en sesión 2026-05-03

- [x] **tp-watcher v2** — reescritura completa. Modo 1 (TP Guard) + Modo 2 (Cascade). Detección de cierre via capital-state.json (`ALERT:POSITION_CLOSED`). Snapshot enriquecido con 1h (rsi_1h, descent3c_1h, volRatio_1h). `suggestCallback` usa RSI 1h. `tpZoneAlertSent` evita duplicados. Cascade: rastrea precio extremo, emite `ALERT:TS_CASCADE:STEP2` cuando precio está a ≤1% del trigger de TS1.
- [x] **mantis-scanner: PARTIAL_SIGNAL one-shot** — `partialSent` flag con reset al subir a ENTRY o bajar a <PARTIAL. Monitor puede escuchar ambas señales sin ruido.
- [x] **pump_high dinámico** — ya estaba implementado en v2 (línea 274). No requería cambios.
- [x] **Reconciler operations[]** — ya estaba implementado en NestJS (`capital-reconciler.service.ts`). Detecta apertura y cierre automático via Binance API. Emite `ALERT:CAPITAL_SYNC`. No requería cambios.

## 🏗️ Arquitectura — Plan de migración motor-first (2026-05-04)

> Contexto: tp-watcher y mantis-scanner son scripts CJS autosuficientes (~300 líneas de HTTP Binance duplicado cada uno). El motor NestJS tiene FetcherService + ExecutorService pero los scripts no lo usan. El bug `algo_id=N/A` de LABUSDT fue silencioso exactamente por eso — cada script maneja (o ignora) errores por su cuenta.

**Objetivo:** Motor como único gateway Binance. Scripts = runners livianos que llaman al motor por HTTP. Un solo proceso PM2 emite todos los `ALERT:` → un solo Monitor Claude captura todo.

---

### Orden de implementación recomendado

| # | Tarea | Impacto | Complejidad |
|---|---|---|---|
| 1 | Fix inmediato: validar `algoId` en tp-watcher.cjs (bug de hoy) | Crítico — producción | Baja |
| 2 | `BinanceGatewayController` con 5 endpoints | Centraliza errores | Media |
| 3 | `AlertService` centralizado | Un Monitor Claude | Baja |
| 4 | `TpWatcherService` con @Cron | Motor como runner | Alta |
| 5 | `MantisWatcherService` con @Cron | Motor como runner | Alta |
| 6 | Activación por HTTP (`POST /watcher/start`) | Reemplaza pm2 args | Media |

Los pasos 1-3 son seguros y mejoran el sistema sin romper nada. Los pasos 4-6 son la migración real — hacerlos con testnet antes de producción.

---

## 🔲 Pendientes sesión 2026-05-17 — nuevos

- [ ] 2026-05-17 — **[REFACTOR] Separar PositionWatcherService de TpWatcherService**

  TpWatcherService es un servicio compartido que mezcla lógica de Mantis/Halcón (cascade, TS steps, funding auto-close) con la de Colibrí (solo detección de cierre + BE). Para Colibrí el nombre y la función son incorrectos.

  **Plan:**
  - Crear `PositionWatcherService` — loop 60s, solo detecta si la posición cerró en Binance y llama `onClose()`. Sin cascade, sin TS, sin TP_ZONE.
  - Renombrar `TpWatcherService` → `CascadeWatcherService` — exclusivo Mantis/Halcón.
  - ColibriService usa `PositionWatcherService`. Mantis/Halcón usan `CascadeWatcherService`.
  - Crear `PositionWatcherModule` e importarlo donde corresponda.

  **Estado actual:** workaround funcional con `suppressTpZone: true`. No urgente.

- [ ] 2026-05-17 — **[MEJORA] Agregar taker buy/sell ratio al scanner de Colibrí**

  Dato más relevante para validar reversiones en scalp 15m. Indica si los compradores/vendedores agresivos confirman el rechazo en la BB.

  **Implementación:** agregar llamada a `/fapi/v1/takerbuybasevolume` en `buildSnap()` del `colibri-scanner.cjs`. Enviar como campo `takerRatio` en la señal al motor. El filtro per-símbolo puede usarlo como condición adicional.

  **Segundo candidato:** Open Interest delta (3 velas) via `/fapi/v1/openInterest` — diferencia OI nuevo vs liquidaciones. Evaluar después del taker ratio.

## 🔲 Pendientes sesión 2026-05-05 — nuevos

- [ ] 2026-05-05 — **[LECCIÓN ALPES] Entrada manual LABUSDT en zona alcista — posición bajo agua**

  La posición actual LABUSDT (SHORT entry $1.6376) fue una entrada técnica en zona de rebote alcista,
  no en el ATH. El resultado: posición bajo agua con precio en $2.69, liq $3.6238, sin SL ni TP.
  
  **Lo que pasó:** presión por desempleo → entrada apurada sin esperar señal del scanner ni validar
  que $1.6376 era el piso del primer dump (zona de rebote técnico ideal para LONG, no SHORT).
  
  **Regla reforzada para Alpes:**
  - La entrada en Alpes es SOLO en el ATH confirmado (no en el rebote post-ATH)
  - ATH real de LAB: $3.83 — la entrada debió ser ahí con 3x, no $1.6376 con 7x
  - Capital Alpes: $100 margen, 3x leverage — no 7x
  
  **Estado de la posición hoy (2026-05-05):**
  - Entry: $1.6376 | Qty: 651 | Leverage: 7x | Margen: ~$736 (se sumaron $492)
  - Liq: $3.6238 | Pico: $2.88 | Precio actual: ~$2.70
  - TP: ninguno (usuario lo eliminó para probar Alpes pasivo)
  - SL: ninguno
  - Funding: 0.138% y subiendo — tesis intacta
  - Tesis: colapso en semanas, hold pasivo

- [ ] 2026-05-05 — **[REGLA CRÍTICA] NO colocar órdenes automáticamente en sesión activa**

  En esta sesión Claude detectó posición sin SL/TP y colocó automáticamente:
  - SL $2.4038 (algoId 3000001442891730) — cancelado por usuario
  - TP $1.35 (algoId 3000001442892077) — cancelado por usuario
  
  El usuario lo rechazó: "no pongas ordenes asi nomas, te consultaba como lo ves nomas".
  La regla ya existía en CLAUDE.md pero no se respetó.
  
  **Reforzar:** en sesión activa con usuario presente, CERO ejecución autónoma.
  Solo Ojo de Halcón activo o permiso explícito puntual permiten ejecución sin confirmación.

- [ ] 2026-05-05 — **[DOCS] Protocolo "Como lo ves" — enriquecer respuesta con contexto fundamental**

  Lección SKYAI 2026-05-05: respondimos "como lo ves" con puro técnico durante horas.
  El listing en Bitget + clusters de wallets + narrativa AI Binance sostuvo el precio en zona
  técnicamente "imposible". Con el protocolo correcto, la primera respuesta hubiera incluido eso.
  
  Agregar sección en `docs/protocolo-operativo/01-analisis.md` y puntero en CLAUDE.md.

- [ ] 2026-05-05 — **[DOCS] Checklist pre-operación — contexto de capital obligatorio**

  Antes de cualquier análisis de entrada Claude debe reportar estado de capital completo.
  Ver detalle en versión anterior de este archivo.

## 🔲 Pendientes sesión 2026-05-04 — nuevos

- [ ] 2026-05-04 — **[BUG] mantis-scanner: ENTRY_SIGNAL se emite cada tick mientras score ≥7**
  Fix — mismo patrón que partialSent con flag `entrySent`.
  Archivo: `scripts/monitor/mantis-scanner.cjs`
  Prioridad: alta.

- [ ] 2026-05-04 — **[CAMBIO EN CÓDIGO] Umbral divergencia RSI: -2 → -1 en mantis-scanner**
  Ya aplicado en línea 228. Pendiente de validar con 5 operaciones reales.

- [ ] 2026-05-04 — **[NUEVA FEATURE] ALERT:MANTIS:MOMENTUM_STALL — detección de consolidación post-entrada**
  Implementar en `scripts/monitor/tp-watcher.cjs`. Parámetros: `--stall-check=true`, `--stall-window=10`, `--stall-breakdown=1.5`.
  Prioridad: alta — permite operar overnight con más seguridad.

- [ ] 2026-05-04 — **[CRÍTICO] tp-watcher y mantis-scanner: lanzar siempre con `--no-autorestart`**
  Bug: process.exit(0) hace que PM2 relance en loop. Agregar `--no-autorestart` en todos los pm2 start de procesos efímeros.
  Actualizar: `docs/equipo/agentes/operador.md`, `docs/equipo/agentes/mantis/mantis.md`, `operador-mantis.prompt.md`.
  Prioridad: CRÍTICA.

- [ ] 2026-05-04 — **Arquitectura Fase 2: migrar tp-watcher y mantis-scanner a llamar motor HTTP**
  Endpoints ya disponibles en el motor. Migración: reemplazar llamadas Binance directas por `localhost:7331/binance/*`.

- [ ] 2026-05-04 — **capital-state.json: limpiar entrada manual LABUSDT**
  Operación cerrada manualmente pero archivo quedó con entrada manual. Limpiar `operations: []`.

- [ ] 2026-05-04 — **tp-watcher: placeTrailingStop no valida respuesta — falla silenciosa**
  Fix: validar que `r.algoId` existe antes de continuar. Sino → throw → retry en próximo tick.

- [ ] 2026-05-04 — **Mantis Tipo B: pump_high del scanner debe ser el rebote local, no el pico histórico**
  Opción recomendada: flag `--tipo-b` que reemplaza check de zone por `rsi_1h < 75 AND funding > 0.04% AND vol_4h < 0.4x`.

## 🔲 Pendientes anteriores — sin cambios

- [ ] 2026-05-03 — **tp-watcher STEP2 autónomo** — colocar TS3 sin necesitar a Claude despierto.
- [ ] 2026-05-03 — **Framework de config TP/SL/TS por momentum** — "preset de entrada".
- [ ] 2026-05-03 — **Mantis Tipo B — backtest + integración en scanner existente**.
- [ ] 2026-05-03 — **Mantis: modo entrada por funding alto + agotamiento (sin pump extremo)**.
- [ ] 2026-05-03 — **Backtest 1m para scanner v3**.
- [ ] 2026-05-03 — **Scanner v3** — construir después del backtest 1m.
- [ ] 2026-05-03 — **tp-watcher Cascade: soporte TS3 + bug STEP2 espurio post-transición manual**.
- [ ] 2026-05-03 — **tp-watcher: ALERT_PCT dinámico según distancia entry→TP**.
- [ ] 2026-05-03 — **ATR-aware callback en tp-watcher**.
- [ ] 2026-05-03 — **Revisión reglas de veto Mantis** (pendiente OK de Diego).
- [ ] 2026-05-02 — **capital-state.json + trade-log.json — capturar PnL real al cerrar**.
- [ ] 2026-05-02 — **Automatizar pipeline SMC+BB → Ojo de Halcón**.
- [ ] 2026-05-02 — **SL a Break Even (Módulo 2 del Operador)**.
- [ ] 2026-05-01 — **Revisión de reglas de veto en Mantis — separar vetos duros de señales de precaución**.
- [ ] 2026-05-02 — **tp-watcher: soporte multi-TP (60/40 split)**.
