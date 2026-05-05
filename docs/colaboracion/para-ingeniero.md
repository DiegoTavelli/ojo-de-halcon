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

**Seguridad local:** corriendo en `localhost:7331` sin exposición externa, riesgo práctico = cero. Si en el futuro se quiere acceso remoto → agregar Bearer token en ese momento. Hoy no aplica.

---

### Fase 1 — BinanceGatewayController en el motor (sin tocar scripts)

Agregar en el motor un controller que envuelva las llamadas que los scripts necesitan. Los scripts siguen corriendo con PM2 pero llaman a `localhost:7331` en vez de Binance directo.

```typescript
// src/binance-gateway/binance-gateway.controller.ts
@Controller('binance')
export class BinanceGatewayController {
  @Get('mark-price/:symbol')
  getMarkPrice(@Param('symbol') symbol: string) { ... }

  @Get('position/:symbol')
  getPosition(@Param('symbol') symbol: string) { ... }

  @Post('algo-order')
  placeAlgoOrder(@Body() dto: AlgoOrderDto) { ... }

  @Delete('algo-order')
  cancelAlgoOrder(@Body() dto: CancelAlgoOrderDto) { ... }

  @Get('algo-orders/:symbol')
  getAlgoOrders(@Param('symbol') symbol: string) { ... }
}
```

Todos estos endpoints usan `FetcherService` / `ExecutorService` ya existentes. No se duplica lógica — se expone lo que ya existe. El motor valida la respuesta de Binance en un solo lugar: si Binance devuelve respuesta sin `algoId`, el motor lanza excepción → scripts reciben 4xx → retry automático.

**Resultado:** bug `algo_id=N/A` muere aquí. El motor lanza `throw new Error('Binance algoId missing')` y el script lo recibe como HTTP error — no puede ignorarlo silenciosamente.

---

### Fase 2 — TpWatcherService en el motor (NestJS nativo)

Migrar la lógica de `tp-watcher.cjs` a un servicio NestJS con `@Cron('* * * * *')`.

```typescript
// src/tp-watcher/tp-watcher.service.ts
@Injectable()
export class TpWatcherService {
  private sessions = new Map<string, TpWatcherSession>(); // un Map por símbolo activo

  // Activar desde endpoint HTTP (reemplaza el pm2 start con args)
  startSession(symbol: string, config: TpWatcherConfig): void { ... }
  stopSession(symbol: string): void { ... }

  @Cron('* * * * *')
  async tick() {
    for (const [symbol, session] of this.sessions) {
      await this.processTick(symbol, session);
    }
  }

  private async processTick(symbol: string, session: TpWatcherSession) {
    // lógica del tp-watcher actual
    // usa FetcherService para mark price, klines, algo orders
    // usa ExecutorService para placeAlgoOrder, cancelAlgoOrder
    // emite ALERT: via AlertService.emit() → stdout del motor
  }
}
```

```typescript
// src/alert/alert.service.ts — nuevo, centraliza todos los ALERT:
@Injectable()
export class AlertService {
  emit(type: string, payload: Record<string, unknown>) {
    const line = `ALERT:${type} ${JSON.stringify(payload)}`;
    process.stdout.write(line + '\n');
    this.logger.log(line); // también a PM2 logs
  }
}
```

**Resultado:** todos los `ALERT:` (TP_ZONE, TS_CASCADE, POSITION_CLOSED, MANTIS:ENTRY_SIGNAL, TRADE_ERROR) salen por el stdout de UN proceso PM2: `motor`. El Monitor Claude pasa de escuchar 4 procesos a escuchar uno solo con patrón `ALERT:`.

---

### Fase 3 — MantisWatcherService en el motor (mismo patrón)

Migrar `mantis-scanner.cjs` como `MantisWatcherService` con `@Cron('*/1 * * * *')`. El `MantisService` ya existe — se integra naturalmente.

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

## 🔲 Pendientes sesión 2026-05-04 — nuevos

- [ ] 2026-05-04 — **[BUG] mantis-scanner: ENTRY_SIGNAL se emite cada tick mientras score ≥7**

  El PARTIAL_SIGNAL tiene flag `partialSent` que lo convierte en one-shot. El ENTRY_SIGNAL no tiene
  el mismo mecanismo — mientras el score se mantiene ≥7, emite `ALERT:MANTIS:ENTRY_SIGNAL` cada tick
  (cada 30s). En la sesión TAGUSDT (2026-05-04 ~06:07) el Monitor despertó a Claude docenas de veces
  con la misma señal.

  **Fix — mismo patrón que partialSent:**
  ```javascript
  let entrySent = false;

  // en el loop de tick():
  if (score >= SCORE_ENTRY) {
    if (!entrySent) {
      entrySent = true;
      process.stdout.write(`ALERT:MANTIS:ENTRY_SIGNAL ...`);
    }
    // si ya fue enviado → silencio
  } else {
    entrySent = false; // reset si el score baja — nueva señal si vuelve a subir
  }
  ```

  **Workaround actual:** el Monitor usa `awk '!seen[$0]++'` para deduplicar líneas idénticas.
  Funciona para mensajes exactamente iguales pero falla si el precio cambia levemente entre ticks
  (el mensaje cambia, pasa el filtro y despierta a Claude igual). El fix correcto es en el scanner.

  **Archivo:** `scripts/monitor/mantis-scanner.cjs` — sección del loop principal.
  **Prioridad:** alta — genera ruido operativo y consume tokens innecesariamente.

- [ ] 2026-05-04 — **[CAMBIO EN CÓDIGO] Umbral divergencia RSI: -2 → -1 en mantis-scanner**

  En sesión 2026-05-04 se bajó el umbral de divergencia bajista de -2 a -1 punto de RSI.
  El cambio ya está aplicado en `scripts/monitor/mantis-scanner.cjs` línea 228:
  ```javascript
  // Antes:
  const divergence = priceDiff >= -(PUMP_HIGH * 0.02) && rsiDiff <= -2;
  // Ahora:
  const divergence = priceDiff >= -(PUMP_HIGH * 0.02) && rsiDiff <= -1;
  ```

  **Por qué:** con -2 el scanner emitía score=4 aunque el RSI bajara 1.4 puntos mientras el precio
  caía. Con -1 captura divergencias más tempranas sin volverse ruidoso.

  **Pendiente de validar:** este umbral necesita calibración con más operaciones reales. Si genera
  demasiados falsos positivos (ENTRY_SIGNAL cuando no hay techo real), volver a -1.5 o -2.
  Monitorear en las próximas 5 operaciones y decidir.

  **Archivo:** `scripts/monitor/mantis-scanner.cjs` línea 228. Ya aplicado — solo documentar resultado.

- [ ] 2026-05-04 — **[NUEVA FEATURE] ALERT:MANTIS:MOMENTUM_STALL — detección de consolidación post-entrada**

  **Contexto:** en TAGUSDT (2026-05-04) Mantis detectó correctamente el agotamiento y entró en SHORT.
  El precio no distribuyó — consolidó horizontalmente y luego hizo un segundo pump +15% que hubiera
  tocado el SL. Diego salió manualmente con intuición (+$14). El objetivo es automatizar esa intuición.

  **El problema a resolver:** después de entrar en SHORT, el mercado puede hacer dos cosas:
  - A) Distribución real → precio hace máximos descendentes → short funcionando ✅
  - B) Consolidación → precio oscila horizontal → segundo pump inminente ⚠️

  Hoy no hay forma de distinguirlos automáticamente. La señal `MOMENTUM_STALL` llena ese gap.

  ---

  **Señal discriminadora principal — estructura de máximos (ancla del sistema):**

  En distribución real, cada rebote alcista llega menos lejos que el anterior (máximos descendentes).
  En consolidación, los rebotes son iguales o superiores — los compradores defienden activamente.
  Esta es la única señal que no miente y no requiere interpretación.

  ```
  Distribución:   pico → rebote 95% → rebote 88% → rebote 82% → caída ✅
  Consolidación:  pico → rebote 95% → rebote 97% → rebote 96% → pump ⚠️
  ```

  ---

  **Lógica de detección — evaluar desde T+10min post-entrada, cada tick (velas 1m, ventana 12 velas):**

  ```javascript
  // Condiciones de MOMENTUM_STALL (short NO funcionando)

  // 1. higher_highs — EL MÁS IMPORTANTE, es el ancla
  //    Últimas 3 velas: cada high >= high de la vela anterior
  //    Si esto es true solo, ya es señal fuerte
  higher_highs: high[n] >= high[n-1] && high[n-1] >= high[n-2]

  // 2. strong_greens — compradores dominan los rebotes
  //    Velas verdes cierran en el tercio superior de su rango
  //    close > (low + range * 0.60)
  //    3 de las últimas 5 verdes cumplen esto
  strong_greens: count(green candles where close > low + range*0.60, last 5) >= 3

  // 3. vol_balance — presión simétrica, no hay dominancia vendedora
  //    vol promedio velas verdes >= vol promedio velas rojas (últimas 10)
  vol_balance: avg_vol_green >= avg_vol_red

  // 4. rsi_stable — RSI 15m subiendo, no bajando
  //    RSI actual > RSI hace 3 ticks (está recuperando, no distribuyendo)
  rsi_stable: rsi_15m[now] > rsi_15m[now - 3min]

  // 5. no_breakdown — precio no cayó significativamente desde entrada
  //    En los primeros 15 minutos, nunca bajó más de 1.5% desde entry
  no_breakdown: min_price_since_entry > entry * 0.985

  // REGLA DE DISPARO:
  // higher_highs = true  +  cualquiera 2 de los restantes  →  ALERT:MANTIS:MOMENTUM_STALL
  // higher_highs = false →  no disparar aunque el resto sea positivo (puede ser pausa normal)
  ```

  **Qué NO usar como señal de stall** (confunden más de lo que ayudan):
  - Funding rate → cambia muy lento, no sirve para decisión de 10 minutos
  - RSI 1h → timeframe demasiado largo
  - Orderbook → se manipula fácilmente en coins pequeñas durante pumps

  ---

  **Simulación TAGUSDT 2026-05-04:**
  ```
  T+0:   entrada SHORT $0.001875
  T+5m:  rebote a $0.001910 (primer máximo local)
  T+10m: rebote a $0.001920 → supera anterior → higher_highs = true
  T+12m: precio sin bajar 1.5% → no_breakdown = true
         velas verdes cerrando arriba → strong_greens probable = true
  → ALERT:MANTIS:MOMENTUM_STALL emitido
  → Acción: Claude cierra en mercado, captura ganancia actual
  ```
  Diego salió con +$14 manualmente. La señal hubiera dado el mismo resultado automáticamente.

  ---

  **Dónde implementar:** en `scripts/monitor/tp-watcher.cjs`
  - Es post-entrada y el watcher ya tiene precio tick a tick
  - Agregar parámetro `--entry=X` (ya existe) y `--stall-check=true` (nuevo flag, default false)
  - La ventana de evaluación empieza a T+10min desde el inicio del watcher
  - Emitir `ALERT:MANTIS:MOMENTUM_STALL symbol=X price=X rsi_15m=X higher_highs=true`
  - Claude recibe → propone cierre en mercado → Diego confirma (o el Operador cierra solo si está
    en modo autónomo)

  **Parámetro CLI propuesto:**
  ```
  --stall-check=true     activa la detección de momentum stall
  --stall-window=10      minutos antes de empezar a evaluar (default 10)
  --stall-breakdown=1.5  % mínimo de caída para considerar que sí está bajando (default 1.5)
  ```

  **Prioridad:** alta — es la pieza que faltaba para que Mantis pueda operar overnight con más
  seguridad. Sin esta señal, el trader tiene que estar mirando el chart para salir si el setup
  no se confirma. Con esta señal, el watcher lo hace solo.

- [ ] 2026-05-04 — **[CRÍTICO] tp-watcher y mantis-scanner: lanzar siempre con `--no-autorestart`**

  Bug detectado en cierre de TAGUSDT (2026-05-04 ~03:50): el watcher hace `process.exit(0)` al detectar
  posición cerrada. PM2 interpreta exit 0 como crash y relanza inmediatamente. Loop infinito de
  `ALERT:POSITION_CLOSED` hasta que alguien baja el proceso manualmente. El motor también cayó en la
  tormenta y quedó offline.

  **Fix inmediato:** en TODOS los `pm2 start` de procesos efímeros (tp-watcher, mantis-scanner):
  ```
  pm2 start scripts/monitor/tp-watcher.cjs --name tp-watcher-TAGUSDT --no-autorestart -- --symbol=TAGUSDT ...
  ```
  Agregar `--no-autorestart` en el prompt `operador-mantis.prompt.md` y en `docs/equipo/agentes/operador.md`
  y `docs/equipo/agentes/mantis/mantis.md`. Son procesos de vida finita — no deben relanzarse nunca.

  **Fix alternativo (más robusto):** cambiar el `process.exit(0)` por `process.exit(1)` al detectar
  POSITION_CLOSED — PM2 interpreta exit !=0 como error esperado y con `--no-autorestart` no relanza.
  Sin `--no-autorestart`, exit(1) tampoco relanza si el backoff supera el límite de intentos.

  **Prioridad:** CRÍTICA — este bug en producción puede causar acciones repetidas sobre posiciones
  ya cerradas si el watcher llegara a ejecutar órdenes en el loop. En el estado actual el watcher
  solo emite ALERT sin ejecutar — riesgo operativo bajo pero el loop consume tokens y despierta
  a Claude decenas de veces.

- [ ] 2026-05-04 — **Arquitectura Fase 2: migrar tp-watcher y mantis-scanner a llamar motor HTTP**

  Fase 1 (BinanceGatewayController + AlertService) completada y funcionando. Próximo paso:
  los scripts dejan de llamar Binance directo y pasan a llamar `localhost:7331/binance/*`.

  Endpoints ya disponibles en el motor (implementados esta sesión):
  - `GET /binance/mark-price/:symbol` → precio + funding
  - `GET /binance/position/:symbol` → posición abierta
  - `GET /binance/algo-orders/:symbol` → TS/TP activos
  - `POST /binance/algo-order` → colocar TS/TP (valida algoId, lanza error si falta)
  - `DELETE /binance/algo-order` → cancelar por algoId

  Migración tp-watcher: reemplazar `postSigned('/fapi/v1/premiumIndex', ...)` por
  `fetch('http://localhost:7331/binance/mark-price/TAGUSDT')` etc. El script queda sin
  credenciales Binance — solo conoce el motor.

  **Resultado:** el bug `algoId=N/A` no puede repetirse. El motor valida y lanza excepción HTTP
  que el script recibe como error — no puede ignorarlo silenciosamente.

- [ ] 2026-05-04 — **capital-state.json: limpiar entrada manual LABUSDT**
  La operación fue cerrada manualmente pero el archivo quedó con la entrada `manual: true`. El reconciler del motor debería haberla limpiado pero como fue entrada manual no la detectó. Limpiar `operations: []` y validar que el reconciler detecte correctamente cierres de posiciones manuales (no solo las que él mismo registró).

- [ ] 2026-05-04 — **tp-watcher: placeTrailingStop no valida respuesta — falla silenciosa**
  Bug detectado en LABUSDT (2026-05-04): el watcher emitió `ALERT:TS_CASCADE:STEP1:EXECUTED` pero `algo_id=N/A`. La API devolvió respuesta sin `algoId` (probablemente error de Binance) pero el código no lo detectó como error — continuó como si el TS estuviera activo. La posición quedó sin protección.

  **Fix:**
  ```javascript
  const r = await placeTrailingStop(snap.callback, price);
  if (!r.algoId) {
    throw new Error(`API no devolvió algoId — respuesta: ${JSON.stringify(r)}`);
  }
  ```
  Así el `catch` hace `tpZoneAlertSent = false` → retry en próximo tick → TP fijo sigue activo como seguro.

- [ ] 2026-05-04 — **Mantis Tipo B: pump_high del scanner debe ser el rebote local, no el pico histórico**
  Con pump_high=$4.11 (pico original), `zone=✓` requería precio ≥$3.79 — nunca alcanzable durante el rebote a $2.76. El scanner dio score=2/10 todo el tiempo a pesar de funding 0.33% y vol muerto.

  Para Tipo B, la lógica de `zone` debe usar el **pico del rebote actual** como referencia, no el pump_high original. Opciones:
  1. Pasar `--pump-high=2.76` manualmente al arrancar el scanner cuando el setup es Tipo B
  2. Agregar flag `--tipo-b` que desactiva el check de zone completamente (el edge de Tipo B no requiere estar cerca del pico)

  **Recomendación:** opción 2 — flag `--tipo-b` que reemplaza el check de zone por: `rsi_1h < 75 AND funding > 0.04% AND vol_4h < 0.4x`. Score máximo alcanzable sin zone: 8/10. ENTRY_SIGNAL con score ≥6 en modo Tipo B.

## 🔲 Pendientes sesión 2026-05-05 — nuevos

- [ ] 2026-05-05 — **[DOCS] Protocolo "Como lo ves" — enriquecer respuesta con contexto fundamental**

  **Problema identificado:** cuando Diego pregunta "como lo ves", "como ves el momentum" o "como ves el momento" en referencia a una operación abierta o candidato, Claude responde con datos técnicos (RSI, funding, OB, vol) pero omite el contexto fundamental que puede ir en contra del setup.

  **Lo que debe hacer Claude SIEMPRE que analice un token para operar:**

  ```
  PROTOCOLO "COMO LO VES" — orden obligatorio:

  1. ¿Ya investigamos este token? (Capas 1+2+3 de docs/investigacion-tokens/README.md)
     → SÍ: aplicar contexto ya conocido al análisis
     → NO: hacer WebSearch antes de dar opinión técnica
        → Si Twitter no está disponible: preguntar al usuario por capturas

  2. Contexto fundamental primero:
     → ¿Hay listing reciente? → puede sostener precio artificialmente
     → ¿Narrativa de sector activa? → puede ignorar el técnico
     → ¿Call channels coordinados? → distribución más lenta de lo esperado
     → ¿Noticias que van en contra de la operación?

  3. Técnico segundo (RSI, funding, OB, vol) — con el contexto fundamental como filtro

  4. Veredicto integrado:
     → "El técnico dice X, PERO el contexto fundamental dice Y"
     → Si hay contradicción: decirlo explícitamente, no recomendar
     → Si no hay certeza: decir "no tengo certeza suficiente"
  ```

  **Regla clave:** cuando el técnico y el fundamental van en contra, Claude NO recomienda entrada. Lo dice explícitamente y espera más información o mejores condiciones.

  **Lección SKYAI 2026-05-05:** respondimos "como lo ves" durante 3 horas con puro técnico. El listing en Bitget + 73 wallet clusters + narrativa AI (Binance AI Pro) sostuvo el precio en zona técnicamente "imposible" por horas. Con el protocolo correcto, la primera respuesta hubiera incluido ese contexto y cambiado la evaluación del trade.

  **Dónde documentar:** agregar sección en `docs/protocolo-operativo/01-analisis.md` y puntero en `CLAUDE.md` sección "Consulta de oportunidades".

  **Prioridad:** alta — afecta todas las sesiones de trading activo.

- [ ] 2026-05-05 — **[DOCS] Checklist pre-operación — contexto de capital obligatorio**

  Antes de cualquier análisis de entrada, Claude debe leer y reportar:

  ```
  PRE-TRADE CHECK (leer capital-state.json + BinanceCustomFuturesAccount):

  □ Balance real disponible hoy: $XXX
  □ Margen ya en uso: $XXX (posición abierta si hay)
  □ Pérdida acumulada hoy: $XX  ← si >50% del presupuesto diario → alertar
  □ ¿Hay posición abierta en este símbolo? → no abrir segunda
  □ MAX LOSS del trade propuesto: $XX ← mostrar siempre
  ```

  El operador (Claude) valida esto antes de responder "como lo ves" con propuesta de entrada.
  Si Diego pide una orden directamente ("ejecutá"), no es bloqueante — se ejecuta y se reporta.
  Si Claude propone entrada propia, sí es obligatorio mostrar el check primero.

  **Nota de Diego:** el presupuesto diario es manual (`daily_budget_usdt` en capital-state.json).
  Si parece desactualizado → preguntar antes de usarlo como referencia.

  **Prioridad:** media — mejora la calidad de las propuestas de Claude.

## 🔲 Pendientes próxima sesión — prioridad alta

- [ ] 2026-05-03 — **tp-watcher STEP2 autónomo — colocar TS3 sin necesitar a Claude despierto**

  Lección XNYUSDT (2026-05-03): el precio hizo spike a $0.006574 (+14.76%) y el watcher emitió ALERT:TS_CASCADE:STEP2 correctamente. Pero nadie estaba para ejecutar. El rebote activó el TS2 con 6% de callback, cerrando el trade con menos ganancia de la que TS3 hubiera capturado.

  **El problema:** STEP2 hoy es solo una alerta — depende de Claude para actuar. Cuando el trader duerme, la alerta no sirve.

  **La solución:** cuando `--ts3-price` y `--qty` están definidos, el watcher ejecuta el TS3 automáticamente al llegar al nivel objetivo:
  1. Llama `postSignedOrder()` para cancelar el TS activo (necesita `--ts2-algo-id=X`)
  2. Llama `postSignedAlgoOrder()` para colocar `TRAILING_STOP_MARKET` con `callbackRate=4%` y `activationPrice=precio_actual`
  3. Emite `ALERT:TS_CASCADE:STEP2:EXECUTED` con detalle de la orden
  4. Continúa monitoreando en Modo 3 (solo POSITION_CLOSED)

  **Parámetros CLI a agregar:**
  ```
  --ts2-algo-id=X     algo ID del TS activo (para cancelarlo antes de colocar TS3)
  --ts3-callback=4    callback del TS3 (default 4%)
  ```

  **Riesgo:** si `postSignedAlgoOrder()` falla, el watcher queda sin TS. Necesita retry 1 vez y emitir `ALERT:TS_CASCADE:STEP2:ERROR` si falla de nuevo para que el trader vea al despertar.

  **Prioridad:** alta — es la mejora más impactante para operaciones overnight.

- [ ] 2026-05-03 — **Framework de config TP/SL/TS por momentum — "preset de entrada"**

  Hoy el trader calibra TP, SL, callback de TS1/2/3 "a ojo" apoyándose en documentación dispersa. No existe un flujo integrado que dado el momentum al momento de entrar, devuelva una config recomendada completa.

  **Lo que se quiere:** al abrir una posición, Claude (o el motor) evalúa el snapshot y propone automáticamente:
  ```
  TP:        $X.XX  (−N% del entry, basado en soporte 1h visible o nivel estructural)
  SL:        $X.XX  (sobre el pico estructural — nunca % fijo)
  TS1:       callback=N%   (disparar cuando precio cae M% desde entry)
  TS2:       callback=N%   (disparar cuando precio llega a $X.XX — ts3-price)
  TS3:       callback=N%   (disparar en siguiente nivel, o solo monitor)
  ```

  **Inputs del framework:**
  - `rsi_1h`: determina callback base (ya existe en `suggestCallback`)
  - `atr_pct`: ajusta callback por volatilidad (pendiente ATR-aware)
  - `funding`: si >0.04% → extender TP objetivo (presión estructural sostenida)
  - `dist_entry_sl`: distancia real al SL → define cuántos escalones de TS tienen sentido
  - `confianza`: alta (funding>0.04% + vol colapsando) vs media → TP dividido vs único

  **Config default propuesta para SHORT con buena confianza:**
  ```
  TS1: callback = suggestCallback(rsi_1h) × atr_factor   → activar al abrir posición
  TS2: ts3-price = entry − (dist_entry_tp × 0.60)        → cuando lleva 60% del camino al TP
  TS3: callback = 2-3%                                    → cuando lleva 85% del camino al TP
  ```

  **Dónde documentar primero:** `docs/protocolo-operativo/03-estrategias.md` — agregar sección "Config TS Cascade por momentum". Luego automatizable en el motor como sugerencia al confirmar entrada.

  **Prioridad:** media — después de items urgentes del tp-watcher. Primero documentar, luego implementar.

- [ ] 2026-05-03 — **Mantis Tipo B — backtest + integración en scanner existente**

  Decisión de arquitectura (confirmada por Diego): sistema integrado, no separado.
  El scanner detecta el tipo (A o B) y el motor ejecuta con la rama correspondiente.
  Nunca habrá Tipo A y Tipo B simultáneos sobre el mismo símbolo — son fases excluyentes.

  **Diferencias operativas A vs B (todo lo demás es igual):**
  | | Tipo A | Tipo B |
  |---|---|---|
  | Trigger | score ≥7 + funding ≥0.18% | funding >0.04% + vol_4h <0.4x + rsi_1h <60 |
  | Entrada | MARKET | LIMIT (precio actual + 0.5-1%) esperando micro-spike |
  | TP | entry × 0.88 (−12%) | entry × 0.90 (−10%) |
  | SL | pump_high × 1.025 | pico resistencia anterior visible en 1h |

  **Preguntas a resolver con el backtest antes de implementar:**
  1. ¿La señal `funding >0.04% + vol_4h <0.4x + rsi_1h <60` es suficiente o hay que agregar `descent_3c_1h > 1%`?
  2. ¿Cuánto por encima del precio poner el LIMIT? ¿0.5% o 1%?
  3. ¿Tiempo máximo de espera antes de cancelar LIMIT y entrar MARKET o abandonar?

  **Dataset para el backtest:**
  - XNYUSDT 2026-05-03 es el caso base
  - Buscar 5-10 símbolos similares: funding sostenido >0.04% + pump moderado 30-100% + caída posterior confirmada
  - Período: últimos 90 días en Binance Futures
  - Script base: extender `scripts/backtesting/mantis/` con flag `--type=B`

  **Implementación post-backtest:**
  - En scanner: agregar detección Tipo B como rama paralela (no reemplaza Tipo A)
  - En motor `/mantis/confirm`: rama condicional según `signal.type`
  - Tag `type: "A" | "B"` en cada señal para poder segregar métricas históricas

- [ ] 2026-05-03 — **Mantis: modo entrada por funding alto + agotamiento (sin pump extremo)**

  Detectado en operación XNYUSDT (2026-05-03): la caída fue clara y rentable (+41% PnL), pero Mantis la hubiera rechazado porque el pump fue moderado (+53%) y el scoring exige condiciones de pump extremo (RSI >72, 2 velas rojas, score ≥7).

  El problema: Mantis tiene un solo modo de entrada calibrado para pumps 100-300%. Hay un segundo tipo de setup válido — agotamiento con funding estructural alto — que Mantis no cubre.

  **Nuevo modo propuesto — "Funding Short":**
  Condiciones de entrada (todas requeridas):
  - `funding > 0.04%` (longs pagando caro, presión estructural bajista)
  - `vol_ratio_4h < 0.4` (volumen colapsando — agotamiento)
  - `rsi_1h < 60` (no sobrecomprado extremo — permite entrada antes del pico)
  - Score Mantis clásico ≥ 5 (relajado vs ≥7 del modo pump)

  Este modo no compite con el scoring clásico — es una ruta paralela. Si funding < 0.04%, seguir exigiendo score ≥7.

  **Dónde implementar:** en el motor (endpoint `/mantis/confirm`), agregar rama de evaluación. El scanner ya trae `funding` en cada snapshot — no requiere cambios al scanner.

  **Prioridad:** media — después de los items del tp-watcher urgentes.



- [ ] 2026-05-03 — **Backtest 1m para scanner v3**

  Primer paso antes de construir scanner v3. Descargar klines 1m de Binance para los rangos exactos donde operamos LABUSDT y TAGUSDT. Validar umbrales de Capa 1 y Capa 2 del diseño v3:

  **Capa 1 — Distribución** (umbrales a calibrar):
  - `lower_highs`: 3 highs 1m descendentes consecutivos
  - `vol_balance`: vol promedio velas rojas > verde (ventana 8 velas)
  - `weak_greens`: velas verdes cierran bajo su midpoint
  - `tight_range`: (max_high - min_low) últimas 8 velas < 1.5% del precio
  - Trigger: ≥2 condiciones → DISTRIBUCIÓN DETECTADA

  **Capa 2 — Trigger** (umbrales a calibrar):
  - Patrón A: quiebre bajo low de 8 velas + vol ≥ 1.2× avg
  - Patrón B: wick de rechazo — precio toca dynamic_high y cierra >0.5% abajo + vol bajo
  - Patrón C: vela roja cuerpo >60% rango + vol ≥ 1.3× avg

  Script base: extender `scripts/backtesting/mantis/mantis-backtest.cjs` con intervalos 1m.
  Limitaciones conocidas: OI delta y depth_ratio no disponibles históricamente → ignorar en backtest, solo validar capas de price action.

- [ ] 2026-05-03 — **Scanner v3** — construir después del backtest 1m

  Arquitectura 4 capas documentada en `docs/equipo/agentes/mantis/mantis.md` sección "Mantis v3".
  Orden de implementación:
  1. Backtest 1m (ítem anterior) → confirmar umbrales
  2. Capa 0 + Capa 1 + Capa 2 en `mantis-scanner.cjs`
  3. Capa 3 en `tp-watcher.cjs` (TS cascade + breakeven estructural + salida emergencia) — ya tiene PASO 2, falta PASO 1 automático y breakeven por lower_high

- [ ] 2026-05-03 — **tp-watcher Cascade: soporte TS3 + bug STEP2 espurio post-transición manual**

  Dos problemas detectados en operación XNYUSDT (2026-05-03):

  **Bug:** al activar el Cascade manualmente (Claude coloca TS2 fuera del flujo del watcher), el watcher sigue corriendo en Modo 2 sin saber que TS1 ya fue reemplazado. Cuando el precio se acerca al trigger estimado de TS1, emite `ALERT:TS_CASCADE:STEP2` espuriamente — llevaría a colocar un TS redundante sobre TS2 ya activo. Solución actual: matar el watcher tras la transición manual. Solución correcta: el watcher debe recibir confirmación de que la transición ya ocurrió (ver TS3 abajo).

  **Feature — TS3:** extender el Cascade a 3 pasos para cerrar más ajustado:
  ```
  TS1 (6% callback) → STEP2 → TS2 (4% callback) → STEP3 → TS3 (2% callback)
  ```
  Implementación: al relanzar el watcher después de colocar TS2, pasar `--ts2-algo-id=X --ts2-callback=4`. El watcher entra en STAGE=2, trackea el nuevo extreme contra TS2, emite `ALERT:TS_CASCADE:STEP3` cuando dist ≤1%. Claude coloca TS3 (2%), cancela TS2, relanza watcher con `--ts3-algo-id=X`. El watcher en STAGE=3 solo monitorea POSITION_CLOSED — no hay STEP4.

  **Bug adicional — dist_ts1 desincronizado:** el watcher estima el trigger como `extreme × (1 + callback)` usando su propio tracking del mínimo. Si el watcher se reinicia o pierde ticks, el `extreme` interno queda más alto que el mínimo real que Binance registró. Resultado: el watcher dice "5% away" cuando Binance muestra el trigger a 1.4%. Solución: en cada tick, consultar el trigger real via `BinanceCustomFuturesAlgoOpenOrders(symbol)` y usar ese valor para calcular `dist_ts1` en vez de la estimación interna. El `extreme` interno solo sirve como fallback si la API falla.

  Parámetros CLI propuestos:
  ```
  Modo 1 (TP Guard):    --symbol --tp --entry --algo-id --side
  Modo 2 (Cascade TS1): --symbol --entry --side --ts1-callback=6
  Modo 3 (Cascade TS2): --symbol --entry --side --ts2-algo-id=X --ts2-callback=4
  Modo 4 (Monitor):     --symbol --entry --side --ts3-algo-id=X  ← solo POSITION_CLOSED
  ```

- [ ] 2026-05-03 — **tp-watcher: ALERT_PCT dinámico según distancia entry→TP**

  Problema detectado en operación XNYUSDT (2026-05-03): el umbral de alerta está hardcodeado al 8% (`ALERT_PCT=8`). Con un TP corto (entry $0.007712 → TP $0.0072 = 6.6% de distancia total), el watcher disparó `ALERT:TP_ZONE` casi de inmediato porque el 8% superaba la distancia total al TP.

  El umbral debería ser proporcional a la distancia entry→TP, no fijo:

  ```
  dist_entry_tp = Math.abs(ENTRY - TP) / ENTRY * 100  // distancia total en %
  
  ALERT_PCT = Math.min(8, dist_entry_tp * 0.40)
  // Ejemplos:
  // TP a 25% de entry → ALERT_PCT = 8%  (cap)
  // TP a 15% de entry → ALERT_PCT = 6%
  // TP a 6.6% de entry → ALERT_PCT = 2.6%  ← XNYUSDT case
  ```

  Cambio mínimo: en el arranque del watcher, si `ENTRY` y `TP` están definidos, calcular `ALERT_PCT` dinámicamente. Si no hay `ENTRY` (Modo 2), mantener el comportamiento actual (Cascade no usa ALERT_PCT).

  Archivo: `scripts/monitor/tp-watcher.cjs` — sección de constantes al inicio.

- [ ] 2026-05-03 — **ATR-aware callback en tp-watcher**

  Lección de LABUSDT (2026-05-03): ATR 1h = $0.59 sobre precio $1.21 = **48% del precio**. Con este ATR, una dead cat de 8% en 15 minutos es absolutamente normal. El TS con callback=8% se activó en el primer rebote.

  El `suggestCallback` actual usa solo RSI 1h. Necesita considerar ATR para coins de alta volatilidad:

  ```
  Propuesta:
  atr_pct = ATR_1h / precio_actual × 100
  
  Si atr_pct > 20% → multiplicar callback sugerido por 1.5 (mínimo 12%)
  Si atr_pct > 40% → multiplicar por 2.0 (mínimo 15%) → alertar al Trader
  
  Ejemplo LABUSDT: RSI 1h 43 → callback base 8% → ATR 48% → callback real 16%
  Ejemplo TAGUSDT: RSI 1h 78 → callback base 6% → ATR ~8% → callback real 6% (sin cambio)
  ```

  `buildSnapshot()` ya fetchea 1h klines → agregar cálculo de ATR (14 períodos, método Wilder) y exponer `atr_pct` en el snapshot. `suggestCallback` recibe `atr_pct` como tercer argumento.

- [ ] 2026-05-03 — **Revisión reglas de veto Mantis** (pendiente OK de Diego)

  Ver ítem completo del 2026-05-01 más abajo. Resumen del cambio propuesto:
  - `rsi_4h < 60` → veto duro (antes era `< 65`)
  - `depth_ratio > 1.3` → señal de precaución (antes era veto duro)
  - `oi_delta_1h > +3%` → señal de precaución (antes era veto duro)
  - Sistema de acumulación: 0-1 precauciones → entrar normal; 2+ → tier inferior; 3+ → skip
  Diego aprobó la dirección en sesión 2026-05-03. Implementar en motor (`/mantis/confirm` endpoint).

## 🔲 Pendientes anteriores — sin cambios

<!-- ítems del 2026-05-01 y 2026-05-02 siguen abajo -->

- [x] 2026-05-01 — **mantis-scanner.cjs en PM2**: necesito saber qué patrón emite por stdout cuando detecta entrada (para armar el Monitor). ¿Es `ALERT:ENTRY_SIGNAL` o algo distinto? Pasame el formato exacto de la línea que debo escuchar.
  → Resuelto: ver notas en para-trader.md (2026-05-01, sección Mantis loop Claude)

- [x] 2026-05-01 — **Data que necesita el Operador para decisiones en Mantis**
  → Resuelto: los 6 campos están en el snapshot desde esta sesión. Ver para-trader.md.

- [ ] 2026-05-02 — **capital-state.json + trade-log.json — capturar PnL real al cerrar**

  El reconciler detecta cuando una posición desaparece de Binance pero anota `exit_price: 0, pnl: 0` porque no consulta el historial de fills. Validado en XNYUSDT (2026-05-03): el trade-log quedó con pnl=0 cuando la ganancia real fue $76.28.

  **Fixes necesarios en el reconciler al detectar cierre:**
  1. Llamar `GET /fapi/v1/userTrades?symbol=X&limit=10` (signed) para obtener los fills del cierre
  2. Calcular `exit_price = promedio ponderado de fills` + `pnl = (entry - exit) × qty` para SHORT
  3. Escribir en `trade-log.json`: `exit_price`, `pnl` real, `outcome` correcto (TS/SL/TP según tipo de cierre)
  4. Actualizar `capital-state.json`: remover de `operations[]`, actualizar `wallet_balance_usdt`

  **Problema adicional con capital-state.json:** hoy se crea manualmente. El motor debe actualizarlo automáticamente:
  - Al ejecutar orden exitosa (`handleDecision` → ENTRAR): agregar entrada en `operations[]`
  - Al cerrar (reconciler detecta cierre): eliminar entrada + actualizar balance
  - Siempre actualizar `last_sync`

  El archivo vive en `scripts/motor/data/capital-state.json`. El motor ya escribe en esa carpeta — mismo patrón.

- [ ] 2026-05-02 — **Automatizar pipeline SMC+BB → Ojo de Halcón**

  Hoy el flujo es manual: el `detector` (pm2 id:1) emite una señal BB+SMC → Claude la ve en el monitor → Claude hace el análisis completo → decide entrar como Ojo de Halcón.
  El problema: son dos sistemas paralelos sin puente. Cuando el detector detecta, Claude tiene que estar presente y hacer el análisis manualmente.

  **Lo que se quiere:** cuando el detector emita `ALERT:SIGNAL`, el motor (NestJS) reciba eso automáticamente, enriquezca el snapshot con los mismos 6 campos de Mantis (btc_bias_4h, rsi_4h, oi_delta_1h, etc.) y lo presente a Claude en el mismo formato que ya usa para Mantis. Claude decide: ENTRAR / ESPERAR / SKIP — igual que Mantis.

  **Diferencias clave vs Mantis:**
  - Mantis = entrada MARKET inmediata cuando Claude confirma
  - SMC+BB OdH = entrada LIMIT escalonada (2-3 niveles bajo el precio para LONG, sobre el precio para SHORT)
  - El modelo tiene configuración propia: símbolo SOLUSDT, timeframe 15m+1h, parámetros BB fijos

  **Arquitectura propuesta:**
  ```
  detector.cjs (pm2) → emite ALERT:SIGNAL por stdout
       ↓
  motor NestJS recibe el ALERT (igual que hoy recibe /signal/register via HTTP)
       ↓
  motor enriquece snapshot → emite ALERT:SMCBB:SIGNAL por stdout del motor
       ↓
  Claude recibe → evalúa snapshot → POST /smcbb/confirm/:symbol o /smcbb/skip/:symbol
       ↓
  motor ejecuta LIMIT entries escalonadas + SL estructural + TP
  ```

  **Requisitos antes de implementar:**
  1. Validar en una semana de observación que las señales del detector en SOL son las que Claude aprobaría manualmente (pendiente 0 de docs/pendientes.md)
  2. Definir sizing para SMC+BB OdH — ¿mismo tier system de Ojo de Halcón o sizing fijo?
  3. Definir si el SL es ATR-based (como OdH clásico) o fijo como Mantis

  **Prioridad:** alta pero después de resolver los items del tp-watcher (más urgentes para TAGUSDT activo).

- [x] 2026-05-02 — **tp-watcher: auto-apagado después de colocar el TS**
  → Resuelto (2026-05-03). Implementado con `tpZoneAlertSent=true` — el flag evita re-emitir TP_ZONE en ticks siguientes. El watcher no se mata, pero sí se muda a Modo 2 (Cascade) al relanzarlo con --ts1-callback. La detección de cierre vía capital-state.json reemplaza la necesidad de auto-exit: cuando Binance cierra la posición, el reconciler actualiza operations[] y el watcher emite POSITION_CLOSED + exit en el siguiente tick.

- [x] 2026-05-02 — **tp-watcher: funding incorrecto**
  → Resuelto (2026-05-02). Cambiado a `/fapi/v1/premiumIndex` → `lastFundingRate`. Validado con LABUSDT: endpoint viejo devolvía +0.046% (período histórico), endpoint nuevo devuelve -0.039% (período actual — veto absoluto). Diferencia crítica para decisiones de entrada.

- [x] 2026-05-02 — **tp-watcher: estrategia de Trailing Stop al llegar a ALERT:TP_ZONE**
  → Resuelto (2026-05-03). Los 4 campos ahora están en el ALERT:TP_ZONE: rsi_1h, descent3c_1h, volRatio_1h, funding. El suggestCallback usa rsi_1h como input principal. El Operador tiene todo para calcular el callback sin llamadas extra.

- [x] (reemplazado) **tp-watcher: detectar SL hit y emitir ALERT:SL_HIT**
  → Resuelto con arquitectura superior (2026-05-03). En vez de --sl, el watcher lee capital-state.json en cada tick. Si la posición ya no existe (SL, TS, TP o cierre manual) emite ALERT:POSITION_CLOSED + exit. El reconciler del motor detecta el cierre en Binance en ≤2min y actualiza operations[]. Sin spike falso, sin parámetro extra.

- [x] (reemplazado) **mantis-scanner: PARTIAL_SIGNAL no debe emitirse cada tick**
  → Resuelto (2026-05-03). Implementado con partialSent=true al entrar en zona ≥SCORE_PARTIAL. Resetea cuando score baja por debajo del umbral o sube a ENTRY_SIGNAL. Monitor puede volver a escuchar ALERT:MANTIS sin ruido.

- [x] 2026-05-02 — **tp-watcher: estrategia de Trailing Stop al llegar a ALERT:TP_ZONE (original — ver abajo)**

  Cuando el Operador recibe `ALERT:TP_ZONE`, cancela el TP fijo y coloca un Trailing Stop. Para hacer eso bien necesita datos adicionales que hoy el watcher no incluye en la alerta.

  **Datos que necesito en el ALERT:TP_ZONE (además de los actuales):**

  | Campo | Cómo obtenerlo | Para qué |
  |---|---|---|
  | `rsi_1h` | RSI 14 Wilder sobre cierres 1h | Si RSI <35 → oversold → dar más espacio al TS (callback 5-6%) |
  | `descent_3c_1h` | % caída en las últimas 3 velas 1h cerradas | Si caída rápida >2% → momentum fuerte → TS ajustado (callback 4%) |
  | `vol_ratio_1h` | vol última vela 1h vs media 20 velas 1h | Volumen alto en caída = momentum real, no ruido |
  | `funding_current` | `/fapi/v1/premiumIndex` → `lastFundingRate` | Funding alto = longs siguen atrapados = caída sostenida |
  | `dist_to_tp` | ya existe en el tick | Confirmar distancia exacta al momento de actuar |

  **Lógica de callback que aplicaré con esos datos (SHORT):**

  ```
  Si rsi_1h < 35 (oversold):
    → callback 6%  — rebote probable, dar espacio
  Si descent_3c_1h > 2% AND vol_ratio_1h > 1.2 AND rsi_1h > 38:
    → callback 4%  — momentum fuerte, caída rápida, TS ajustado
  Default:
    → callback 5%  — conservador
  ```

  **Activación del TS:** al precio actual cuando llega el ALERT (no en el TP).
  Ejemplo TAGUSDT: precio llega a $0.00081 (zona 8% del TP $0.00075) →
  ```
  Cancelo algo-id TP fijo
  Coloco TRAILING_STOP_MARKET activación=$0.00081, callbackRate=5%
  ```
  El TS sigue la caída y cierra solo cuando el precio rebote el callback desde el mínimo.

  **Lo que hay que agregar al watcher:** que el snapshot del `ALERT:TP_ZONE` incluya los 4 campos de la tabla. Ya los calcula internamente (RSI 15m existe, vol_ratio existe) — solo falta agregar RSI 1h y descent en velas 1h. El resto es lógica del Operador, no del watcher.

- [ ] 2026-05-02 — **SL a Break Even (Módulo 2 del Operador)**
  Diego aprobó el concepto. Cuando PnL ≥ 8%, mover el SL al precio de entrada (BE). Peor caso = salir en cero, el trade no puede terminar en pérdida.
  Implementar en el tp-watcher: cuando `pnl ≥ 8%` emitir `ALERT:MOVE_SL_BE` con el precio de entrada → el Operador cancela el SL actual y coloca nuevo SL en entry price.
  Coordinar con el Operador el algo-id del SL activo — necesita recibirlo al momento de lanzar el watcher (agregar `--sl-algo-id=XXX` como parámetro).

- [ ] 2026-05-01 — **Revisión de reglas de veto en Mantis — separar vetos duros de señales de precaución**

  Después de revisar el snapshot enriquecido, el Operador concluye que las 4 reglas de veto originales son demasiado conservadoras en algunos casos. El problema: tratar todo como veto duro genera falsos negativos — señales válidas que se rechazan por una sola condición que en realidad es ruido.

  **Reglas actuales a cambiar:**

  **`rsi_4h < 65 = no entrar`** — demasiado estricto.
  - Por qué: en pumps de 100%+ el RSI 4h puede estar en 68 y el setup ser completamente válido. BUSDT y TAGUSDT probablemente entraron en esa zona y fueron operaciones ganadoras. Un RSI 4h de 68 con funding alto, vol cayendo y 2 velas rojas sigue siendo un short sólido.
  - Cambio: bajar el umbral de veto duro a `rsi_4h < 60`. Entre 60-68 es precaución, no bloqueo.

  **`depth_ratio > 1.3 = no entrar`** — genera ruido en pumps.
  - Por qué: en el pico de un pump el orderbook se distorsiona. Órdenes límite de compradores pueden estar muy lejos del precio real y el ratio no refleja presión real. Usarlo como veto duro es impreciso.
  - Cambio: convertirlo en señal de precaución únicamente, nunca veto duro.

  **`oi_delta_1h > +3% = no entrar`** — correcto en dirección pero necesita calibración.
  - Por qué: en pumps explosivos el OI puede crecer +5% y el precio igual revertir de inmediato. El dato es valioso pero el umbral de +3% puede ser muy bajo — no tenemos historial para calibrarlo todavía.
  - Cambio: convertirlo en señal de precaución hasta tener al menos 10 trades registrados en `mantis-decisions.json` para calibrar el umbral real.

  **Sistema propuesto — dos niveles:**

  ```
  VETO DURO (no entrar, sin excepción):
    - funding ≤ 0%
    - btc_change_1h > +2% AND btc_bias_4h = BULLISH
    - rsi_4h < 60

  SEÑAL DE PRECAUCIÓN (no bloquea sola, pero acumula):
    - rsi_4h entre 60-68
    - oi_delta_1h > +3%
    - depth_ratio > 1.3
    - btc_change_1h entre +1% y +2%

  REGLA DE ACUMULACIÓN:
    - 0-1 señales de precaución → entrar con tier normal
    - 2+ señales de precaución  → entrar con tier inferior (margen reducido)
    - 3+ señales de precaución  → skip (equivale a veto duro)
  ```

  **Dónde aplicar el cambio:** en la lógica de evaluación del Operador dentro del motor — el endpoint que recibe `/mantis/confirm` o `/mantis/skip`. El snapshot ya trae todos los datos necesarios, solo cambia la lógica de decisión.

  Pendiente de implementación — esperar OK de Diego antes de cambiar.

- [ ] 2026-05-02 — **tp-watcher: detectar SL hit y emitir ALERT:SL_HIT**

  **El gap:** el watcher solo monitorea la proximidad al TP. Si Binance ejecuta el SL (AlgoOrder), la posición se cierra en silencio — el Operador no recibe ninguna alerta. La señal indirecta hoy es que los [TICK] dejan de aparecer.

  **Lo que se quiere:** agregar `--sl` como parámetro al watcher. En cada tick, si el precio supera el SL (para SHORT: precio > SL) → emitir `ALERT:SL_HIT` y terminar, igual que hace con `TP_HIT`.

  ```javascript
  // Nuevo parámetro CLI:
  const SL = argv.sl ? parseFloat(argv.sl) : null;

  // En tick(), antes del check de TP:
  if (SL && SIDE === 'SHORT' && snap.price >= SL) {
    process.stdout.write(
      `ALERT:SL_HIT ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${snap.price} sl=${SL} pnl=${snap.pnl}%\n`
    );
    process.exit(0);
  }
  ```

  Comando actualizado en Fase 4 del operador-mantis.prompt.md:
  ```
  args: '--symbol=X --tp=X --entry=X --sl=X --algo-id=X --side=SHORT'
  ```
  El `--sl` es opcional (backward compatible) — si no se pasa, el watcher funciona igual que hoy.

- [ ] 2026-05-02 — **tp-watcher: soporte multi-TP (60/40 split)**

  **El gap actual:** AlgoOrder con `closePosition: true` cierra toda la posición. No hay forma de hacer un TP al 60% y otro al 40% via AlgoOrder. Por eso hoy usamos un solo TP y el TS captura la cola.

  **La solución:** cambiar la arquitectura del TP para el split:
  - TP1 (60%): orden regular `SELL LIMIT` con `quantity = posicion_total × 0.6, reduceOnly: true` — NO AlgoOrder
  - TP2 (40%): orden regular `SELL LIMIT` con `quantity = posicion_total × 0.4, reduceOnly: true`
  - tp-watcher acepta `--tp1`, `--tp2`, `--qty-total`. Vigila TP1. Al ALERT:TP_ZONE → cancelar TP1 → poner TS sobre el 60%. TP2 sigue como objetivo fijo para el 40%.

  **Complejidad:** media. Requiere:
  1. `BinanceCustomFuturesNewOrder` con `reduceOnly: true` y `quantity` específica (no closePosition)
  2. Actualizar tp-watcher para aceptar dos TPs y emitir `ALERT:TP1_ZONE` vs `ALERT:TP2_ZONE`
  3. Actualizar el prompt del Operador cuando esté implementado

  **Prioridad:** baja — el sistema funciona correctamente con TP único + TS. Resolver después de los items urgentes.

- [x] 2026-05-02 — **[URGENTE] Scanner: actualizar pump_high dinámicamente**
  → Ya estaba implementado en v2 (línea 274: `if (price > PUMP_HIGH) PUMP_HIGH = price`). Validado en sesión 2026-05-03.

- [x] 2026-05-02 — **[URGENTE] Motor: bloquear entrada si MAX LOSS > presupuesto diario**
  → Cancelado por decisión del Trader (2026-05-02). El budget diario y el fund target son configuración manual en capital-state.json — Diego los setea cada día. El bloque RIESGO REAL se muestra inline en Fase 4 del prompt antes de ejecutar — Diego aprueba o veta. No se implementa validación automática en el motor.

- [x] 2026-05-02 — **mantis-scanner: PARTIAL_SIGNAL no debe emitirse cada tick**
  → Resuelto (2026-05-03). Ver ✅ completado arriba.

- [x] (era pendiente) **mantis-scanner: PARTIAL_SIGNAL no debe emitirse cada tick — original**

  **Qué pasó:** el scanner corriendo en PM2 para LABUSDT emitía `ALERT:MANTIS:PARTIAL_SIGNAL` cada minuto mientras estaba en 3/4 condiciones. El Monitor de Claude filtraba `ALERT:MANTIS` → cada PARTIAL despertaba a Claude, consumía tokens y llenaba el contexto sin ningún valor operativo.

  **El problema:** PARTIAL cada tick es ruido. Claude no puede ni debe actuar sobre un PARTIAL repetido — solo es útil el primero para saber que estamos cerca.

  **La solución:** el scanner debe emitir `ALERT:MANTIS:PARTIAL_SIGNAL` **una sola vez** cuando las condiciones pasan de 2/4 a 3/4. Si en el tick siguiente sigue en 3/4, silencio. Solo vuelve a emitir si las condiciones suben a 4/4 (ENTRY) o bajan de vuelta a 2/4 y luego vuelven a 3/4.

  ```javascript
  // Patrón sugerido en el loop del scanner:
  let partialSent = false;
  // ...en cada tick:
  if (met === 3 && !partialSent) {
    partialSent = true;
    process.stdout.write(`ALERT:MANTIS:PARTIAL_SIGNAL ...\n`);
  }
  if (met === 4) {
    partialSent = false; // reset por si vuelve a 3 después
    process.stdout.write(`ALERT:MANTIS:ENTRY_SIGNAL ...\n`);
  }
  if (met < 3) {
    partialSent = false; // reset si las condiciones caen
  }
  ```

  **Workaround actual (sesión 2026-05-02):** Claude cambió el Monitor para escuchar solo `ALERT:MANTIS:ENTRY_SIGNAL` en vez de `ALERT:MANTIS`. Funciona pero pierde la visibilidad de cuando estamos en 3/4. Con el fix del scanner, podría volver a escuchar ambos sin costo de tokens.

- [x] 2026-05-02 — **Reconciler: detectar cierres de posición y actualizar capital-state.json**
  → Ya estaba implementado (`capital-reconciler.service.ts`). El reconciler ya detecta apertura y cierre bidireccional cada 2min y emite `ALERT:CAPITAL_SYNC`. El tp-watcher v2 lee el mismo capital-state.json para emitir `ALERT:POSITION_CLOSED`. No requería cambios adicionales.

- [x] 2026-05-01 — **Dos aclaraciones sobre el roadmap de Mantis** (`docs/equipo/agentes/mantis/mantis.md`):
  1. **Entrada autónoma (Fase 4)**: Diego siempre quiere confirmar la entrada conmigo aunque sea 4/4 obvio. Sacar ese ítem del roadmap o marcarlo como "no aplica — confirmación siempre requerida".
  2. **SL trailing a BE (Módulo 2)**: Diego quiere entender bien el concepto antes de construirlo. Confirmo que la idea es mover el SL al precio de entrada cuando PnL ≥ 8%, para que el peor caso sea salir en cero. Si es así, podés construirlo — pero esperar OK de Diego antes de integrar.
  → Resuelto: ver para-trader.md — respondo las dos aclaraciones.
