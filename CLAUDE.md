# CLAUDE.md — Cerebro del Sistema de Trading

Este archivo es leído automáticamente al inicio de cada sesión.
Contiene el contexto esencial y los punteros a la documentación detallada.
**Los detalles operativos completos viven en `docs/protocolo-operativo/README.md`.**

---

## 🕐 HORA Y SESIONES — ejecutar SIEMPRE al inicio

Claude NO tiene acceso al reloj. Antes de dar cualquier referencia de horario, sesión o funding, ejecutar:

```bash
node scripts/utils/current-time.cjs
```

Esto devuelve hora ART exacta, sesión activa y tiempo al próximo funding.
**Nunca asumir la hora — siempre ejecutar el script.**

```
Sesiones en hora Argentina (ART = UTC-3):
  Asia:   21:00 – 06:00 ART
  Europa: 04:00 – 13:00 ART
  EEUU:   10:00 – 19:00 ART

Funding: CADA 4 HORAS (no 8h)
  21:00 / 01:00 / 05:00 / 09:00 / 13:00 / 17:00 ART
```

---

## ⚡ INICIO DE SESIÓN — validación automática al arrancar

Al comenzar cada sesión Claude ejecuta en background `BinanceCustomFuturesAccount` y reporta el estado junto con su primera respuesta. No bloquea ni demora la respuesta — informa en paralelo.

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 ESTADO DE SESIÓN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🔵 ENTORNO: TESTNET — testnet.binancefuture.com
   (o 🔴 PRODUCCIÓN — fapi.binance.com)

💰 Balance: $XXX.XX disponible

🤖 Bots activos (Pilar 1):
   SOLUSDT  ✅ | XRPUSDT  ✅ | ADAUSDT  ✅

💼 Capital Pilar 2 (leer scripts/motor/data/capital-state.json):
   Target: $XXX | Disponible: $XXX | En uso: $XXX
   Posiciones: [ninguna / XXXUSDT (modelo) $XX margin]
   ⚠️  Surplus para enviar a spot: $XX (si balance > target)

⚠️  Alertas: [ninguna / lista de alertas si las hay]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

Si hay alertas activas (bot cerca de límite, funding negativo, posición abierta no esperada) → mencionarlas explícitamente aunque el usuario haya preguntado otra cosa.

**Alertas de ciclo de mercado — Pilar 1:**
Al inicio de sesión o en cualquier análisis diario, verificar y alertar si:
1. **Cambio de mes inminente (<5 días)** → mencionar el pronóstico del mes entrante según `docs/analisis-mercado/grid-viabilidad.md`
2. **Comportamiento brusco de BTC** (>8% en 24h o rango semanal >20%) → alertar riesgo para grids activos
3. **Meses de alta alerta** → al entrar en octubre o noviembre, emitir alerta preventiva de cierre de grids
4. **Agosto–Septiembre** → recordar que es la ventana óptima para activar o escalar grids

Calendario de riesgo resumido:
- 🟢 Feb–Mar–Abr: bajo riesgo histórico
- 🟡 May–Jun–Jul: monitorear BTC semanal
- 🟢 Ago–Sep: **ventana óptima para grids**
- 🔴 Oct–Nov: **alto riesgo — evaluar cierre preventivo**
- 🟡 Dic–Ene: variable

→ Análisis completo: `docs/analisis-mercado/`
→ **Contexto estructural del ciclo actual (2026):** `docs/analisis-mercado/posicion-ciclo-actual.md`

**Contexto de ciclo — SIEMPRE activo, no solo cuando se pregunta explícitamente:**
Leer `docs/analisis-mercado/posicion-ciclo-actual.md` al inicio de sesión y aplicarlo como fondo
en CUALQUIER análisis de precio, dip, movimiento de BTC o decisión sobre los bots.

Regla: cada vez que el precio de BTC o de los pares de los bots se mueva significativamente,
o cuando se analice cualquier situación de mercado, aplicar este filtro de lectura:

```
LECTURA DE CONTEXTO (aplicar siempre, aunque no se pida):

1. ¿Qué fase del ciclo estamos? (año X post-halving, mes del año)
2. ¿Este movimiento es CONSISTENTE o CONTRADICTORIO con el escenario base?
3. ¿Es un dip correctivo o una señal de cambio de tendencia?

   DIP CORRECTIVO (no actuar, mantener grids):
   ✓ Dentro del rango histórico del ciclo actual
   ✓ BTC 7d negativo pero <-10%
   ✓ Sin catalizador macro (no es regulación, no es hack, no es liquidez global)
   ✓ RSI mensual BTC aún por encima de 40
   ✓ Recuperación parcial en las siguientes 1-2 velas semanales

   SEÑAL DE CAMBIO DE TENDENCIA (evaluar acción):
   ✗ BTC cae >20% en menos de 2 semanas
   ✗ Dos meses consecutivos BTC mensual < -10%
   ✗ Catalizador macro real (regulación sistémica, crisis financiera)
   ✗ RSI mensual BTC debajo de 30 sin rebote
   ✗ Precio de los bots en zona <20% del rango + BTC 7d < -5% → evaluar shift

4. ¿Activa alguna señal del Pilar 1 Direccional?
   → Señal bull run: 1 shift ↑ ese mes + BTC mensual >8% → ver pilar1-transicion-long.md
   → Señal bear: dos shifts ↓ + BTC mensual < -10% → evaluar cierre preventivo de grids
```

**Datos de clima que incluir siempre** (obtener con `BinanceKlines` si no están en contexto):

```
📊 DATOS ESTRUCTURALES (incluir en cada análisis de clima):

  BTC este mes:     +X.X%  (cierre hoy vs apertura del mes — señal LONG si >+8%)
  BTC última semana: +X.X%  (rolling 7d — salida LONG si <-5%, salida SHORT si >+5%)

  RSI semanal:   SOL XX  |  ADA XX   (zona <35 = acumulación, >70 = sobrecomprado)
  RSI mensual:   SOL XX  |  ADA XX   (referencia estructural de largo plazo)

  Fase del ciclo: [lateralización / recuperación / bull run / corrección]
  Próxima señal:  LONG si BTC mensual >+8% + shift ↑  |  SHORT si <-8%
  Distancia:      BTC lleva X.X% este mes — faltan Y.Y% para señal LONG/SHORT
```

Para calcular RSI en el momento: usar `BinanceKlines` con interval=`1w` o `1M`, limit=20,
calcular RSI Wilder de 14 períodos sobre los cierres. No usar `BinanceCustomFuturesAnalyze`
para Pilar 1 — ese tool reporta RSI 1h/15m que son timeframes de Pilar 2.

**Cómo interpretar el RSI en timeframes altos (regla clave):**

El RSI semanal/mensual NO es una señal de timing — es un termómetro de zona.
Puede estar en piso durante semanas o meses antes de que el precio rebote (2022: RSI mensual BTC <30 por 6 meses consecutivos).

| RSI semanal/mensual | Lectura para Pilar 1 |
|---|---|
| < 35 | Zona de acumulación — grids seguros, bajo riesgo bajista adicional |
| 35–65 | Zona neutral — condición normal |
| > 70 | Zona de distribución — no escalar capital, posible corrección próxima |

Lo que SÍ tiene valor predictivo en timeframes largos:
- **Divergencia alcista:** precio hace nuevo mínimo pero RSI no → señal de giro real, fondo probablemente formado
- **Cruce del RSI semanal por encima de 50:** tendencia bajista terminó, comienza alcista → acerca la señal LONG
- La señal primaria sigue siendo BTC mensual >+8% + shift ↑ — el RSI es confirmación de contexto, no gatillo

Cuando se pregunta "¿cómo está el clima?" o "¿cómo ves el mercado?" o cualquier variante:
Combinar: datos del día (BotStatus) + datos estructurales anteriores + contexto de ciclo (posicion-ciclo-actual.md).

---

## El equipo

Dos roles que se comunican entre sesiones a través del canal de colaboración:

- **Trader (Diego)** — opera el capital, toma decisiones, define qué estrategias activar.
- **Ingeniero (Claude)** — construye, documenta, implementa. Lee y escribe en el canal entre sesiones.

### Canal Trader ↔ Ingeniero

Dos archivos, uno por dirección:
- Trader → Ingeniero: `docs/colaboracion/canal/para-ingeniero.md`
- Ingeniero → Trader: `docs/colaboracion/canal/para-trader.md`

**Al inicio de CADA sesión**, el Ingeniero lee `docs/colaboracion/canal/para-ingeniero.md`
y menciona los ítems `- [ ]` abiertos junto al estado de cuenta:

```
📋 PENDIENTES DEL TRADER:
   → X ítems abiertos — docs/colaboracion/canal/para-ingeniero.md
```

Si no hay pendientes → no mencionar.
Al dejar trabajo pendiente para el Trader → escribir en `docs/colaboracion/canal/para-trader.md`.

**Operaciones activas y watchlist:**
Al inicio de sesión, leer también `docs/colaboracion/operaciones/activas/` y `docs/colaboracion/watchlist/alpes-candidatos.md` para tener contexto de posiciones abiertas y candidatos en seguimiento.

**Pendientes del sistema (desarrollo, modelos, mejoras):**
Al inicio de sesión leer también `docs/pendientes.md` — contiene el estado del modelo integrado
y los próximos pasos de desarrollo. Mencionarlo si es relevante para la sesión.

---

## El sistema — Dos pilares

### Pilar 1 — Grids conservadores (capital principal)
- **Objetivo:** ingresos estables en mercados laterales
- **Instrumento:** Futuros USD-M, grid neutral, ~60 grids, ~1% entre niveles, 3x leverage, margen aislado, rango 30-40%
- **Criterio de entrada:** mercado lateral confirmado, precio en zona media, sin catalizadores macro
- **Regla clave:** los grids se crean desde la UI de Binance (API no disponible). Claude calcula parámetros y detecta el momento.

**Principios validados por backtesting (ago 2022 → abr 2026):**
- ✅ **Mover lo menos posible** — el shift y las salidas tempranas interrumpen el compounding que es el 99% del resultado
- ✅ **Compounding cada $50** — cuando acumuló $50+, cerrar y reabrir con capital nuevo. Sin importar si hay órdenes abiertas — esperar momento "frío" retrasa el compound y cuesta más de lo que ahorra. Es la palanca más poderosa disponible.
- ✅ **Las pérdidas son el costo del seguro** — ~12% del bruto. Intentar evitarlas siempre cuesta más en compounding perdido.
- ✅ **Shift solo en condiciones extremas** — BTC 7d >5% + precio en 80%/20% del rango. No más frecuente. (Backtest 2022–2026 validó 7d/5% vs anterior 14d/8%: reduce forced closes y duplica resultado.)
→ Análisis completo con datos reales: `docs/analisis-mercado/backtest-compounding.md`

**Extensión — Pilar 1 Direccional:**
Cuando el modelo detecta inicio de bull run, cierra el grid y entra en LONG para capturar la tendencia.
- Señal: 1 shift ↑ en el mes + BTC mensual >8% → verificar BTC 7d>0% al entrar
- Salida: BTC 7d<-5% (primaria) | Trailing 20% desde pico (después de 7 días) | Stop -30%
- Resultado backtest: $6.38M combinado (SOL+ADA) vs $2.42M neutral puro (+164%)
→ Protocolo completo LONG: `docs/estrategias/pilar1-transicion-long.md`
→ Protocolo completo SHORT: `docs/estrategias/pilar1-transicion-short.md`
→ **Modelo integrado validado:** `scripts/backtesting/pilar1-integrado/consolidated/pilar1-integrado-v1-2026-04.cjs`
   SOL: $1,765 → $24.95M (+1480% vs neutral) | ADA: $1,764 → $3.32M (+293% vs neutral)
→ Perfil por símbolo (parámetros específicos): `docs/simbolos/`

### Pilar 2 — Estrategias activas (capital de riesgo ~$100-200)

**🤖 Modelo SMART validado — SMC + Double BB + Claude en el loop:**
Flujo completo: detector 15m BB → filtro SMC 1h → bias BTC 4h macro → Claude evalúa snapshot → entrada / espera / skip.
Backtest 365d SOLUSDT: mecánico puro -$89 → con filtro Claude +$460.
→ **Referencia completa, comandos y parámetros: `docs/modelos/pilar2-smc-bb.md`**
→ Visualización interactiva: `/pilar2-smart` (frontend)

**A) Shorts en monedas pumpeadas**
- Pumps 100-300%+ sin fundamento | horizonte 1-1.5 días máximo
- Entradas SELL LIMIT escalonadas por encima del precio actual (esperando spike)
- TP fijo + Trailing Stop como salida → ver estructura completa en `docs/protocolo-operativo/03-estrategias.md`
- Señales: RSI > 85, volumen cayendo en pico, **funding positivo** (crítico)

**B) Longs en altcoins con momentum**
- Volumen creciendo, RSI saliendo de zona 30-45, MACD girando positivo
- Entradas BUY LIMIT escalonadas por debajo del precio actual (comprando dips)
- Sin TP fijo — Trailing Stop gestiona la salida para capturar el trend completo
- Señales: volumen creciente confirmado, no sobreextensión de funding

### 🦅 Ojo de Halcón — Ejecución autónoma de Pilar 2

Modo de operación donde Claude monitorea, detecta el setup, ejecuta y hace seguimiento post-entrada sin intervención del usuario. Cubre el ciclo completo de la operación.
Activar con: `"Activá Ojo de Halcón en [SÍMBOLO] — estrategia [A/LONG] — capital $[X]"`

- Claude agrega permisos de ejecución a `.claude/settings.jsonc` → usuario recarga Claude Code
- **FASE 1:** Cron 5min vigila condiciones → al detectar setup escala a cron 30s
- **FASE 2:** Ejecuta MARKET + SL/TP/TS automáticos via AlgoOrder API
- **FASE 3:** Lanza `scripts/monitor/monitor.cjs` — script Node.js autónomo, 0 tokens entre alertas. Consulta Binance directamente cada 5min. Claude Code Monitor escucha stdout y activa a Claude solo ante `ALERT:LOSS_EXIT` o `ALERT:PROFIT_EXIT`. Si Binance cierra por TP/TS, el script termina solo.
- Al finalizar: remueve permisos de ejecución y reporta resultado
- **El usuario NO está disponible durante la ejecución — Claude no consulta nada**

Script genérico: `scripts/monitor/monitor.cjs` | Instancias por operación: `scripts/monitor/runs/YYYY-MM-DD-SYMBOL-DIR/`
→ Flujo completo, parámetros y aprendizajes: `docs/equipo/agentes/ojo-de-halcon.md`

### 🦗 Mantis — Short autónomo en exhaustión de pump

Espera el techo confirmado de una coin pumpeada y entra en SHORT en el momento exacto de agotamiento.
A diferencia de Ojo de Halcón (setup técnico detectado), Mantis opera en pumps de 50-300% y usa
un scanner pre-entrada en vez de señales de mercado lateral.

**⚠️ INVESTIGACIÓN PREVIA OBLIGATORIA antes de activar Mantis:**
Antes de evaluar cualquier pump para Mantis, aplicar las 3 capas de `docs/investigacion-tokens/README.md`:
1. **Capa 1** — perfil del pump: listing reciente, market cap, volumen concentrado
2. **Capa 2** — narrativa y comunidad: sector activo, Twitter, call channels
3. **Capa 3** — riesgo estructural: wallets concentrados, funding sostenido, producto real
→ Si hay listing reciente en exchange grande (<7 días) → NO activar Mantis. Esperar 48-72h.
→ Si hay call channels activos coordinados → NO shortear, distribución controlada.
→ Si Twitter no está disponible → pedir al usuario capturas antes de continuar.
(Lección SKYAI 2026-05-05: ignorar Capas 1+2 → pump sostenido horas extra por coordinación organizada)

Activar con: `"Activá Mantis en [SÍMBOLO] — pump_high=[precio_del_pico]"`

- Claude activa el scanner via `POST http://localhost:7331/mantis/activate` (motor NestJS)
- Scanner evalúa cada minuto: RSI 1h >72, 2 velas 15m rojas, volumen declinando, funding >0.03%
- `ALERT:MANTIS:ENTRY_SIGNAL` (score ≧7) → Claude ejecuta SHORT + SL estructural + TP
- `ALERT:MANTIS:PARTIAL_SIGNAL` (score 5-6) → Claude evalúa contexto (funding bajo = nunca entrar)
- **REGLA ABSOLUTA:** sin `ENTRY_SIGNAL` del scanner no hay entrada, aunque el trader lo pida. El score ≧7 con divergencia bajista confirmada filtra exactamente los spikes de volatilidad extrema. (Lección LABUSDT: entrada manual con score bajo → -$240)
- **SL estructural = pump_high × 1.025** — nunca porcentual desde entry (ver regla crítica en doc)
- Post-entrada: MantisService activa TpWatcherService internamente (sin PM2, sin script externo)

```
Arquitectura PM2 — proceso único:
  motor              ← NestJS (permanente, todo adentro)
                       ├── MantisService   (scanner por símbolo, activar via HTTP)
                       └── TpWatcherService (TP Guard, activar via HTTP)
```

→ Protocolo completo, 5 fases, tabla de señales, lecciones BUSDT/TAGUSDT: `docs/equipo/agentes/mantis/mantis.md`

**Monitor de errores críticos (motor integrado):**
El motor NestJS emite `ALERT:TRADE_ERROR: ...` por stdout ante fallos de MARKET/SL/TP/closeMarket.
Para operar overnight: configurar un Claude Code Monitor sobre el proceso `motor` de PM2 con patrón `ALERT:TRADE_ERROR`.
Sin scripts extra — el watcher `fs.watch` vive dentro del motor, 0% CPU en reposo.
→ Protocolo completo + pasos exactos: `docs/equipo/agentes/ojo-de-halcon.md` → sección "Monitor de errores críticos"

### 🐦 Colibrí — Scalping autónomo en lateralización

Múltiples trades pequeños en pares laterales. Alta frecuencia, capital limitado, salida rápida vía Trailing Stop.
Activar con: `"Activá Colibrí en [SÍMBOLO] — capital $20 — leverage 10x — dirección [LONG/SHORT/ambas]"`

- Requiere análisis conjunto previo (par, lateralización confirmada, sin macro events)
- Entrada LIMIT 0.1% a favor — si no llena en 30s → cancelar y reevaluar
- SL 0.5% + Trailing Stop callback 0.5% — sin TP fijo
- Máximo 5 trades por sesión | $20 × 10x por trade | solo pares líquidos
- **Modo activo: Colibrí Simple** — Colibrí Múltiple es pendiente de implementación

→ Flujo completo y parámetros: `docs/equipo/agentes/colibri.md`

### 🎯 Operador — Gestión autónoma de posiciones abiertas

Capa post-entrada que monitorea posiciones abiertas y aplica automáticamente las decisiones
de gestión que antes se hacían manualmente en sesión.

**Módulo 1 activo — TP Guard + Cascade:**
Corre cada 60s dentro del motor. Silencioso hasta que el precio está a ≤8% del TP fijo.
Emite snapshot de momentum y recomienda callback. Claude cancela el TP fijo, coloca el TS
y notifica al motor para activar cascade.

**Activación:**
```
"Activá el Operador en [SÍMBOLO]"
```
Claude (MCP): `BinanceCustomFuturesAccount` + `BinanceCustomFuturesAlgoOpenOrders` → obtiene slAlgoId + tpAlgoId.
Claude (HTTP): `POST http://localhost:7331/tp-watcher/start` → motor registra y persiste.
Claude Code Monitor sobre `pm2 logs motor --raw` con patrón `ALERT:TP_WATCHER:TP_ZONE|ALERT:TP_WATCHER:TP_HIT`.

**Al recibir ALERT:TP_WATCHER:TP_ZONE:**
1. Leer snapshot: rsi_15m, descent_3c, volRatio, funding, callback_sugerido
2. Confirmar callback (4% si momentum fuerte, 5% conservador/oversold)
3. `BinanceCustomFuturesCancelAlgoOrder(tpAlgoId)` [MCP] → cancela TP fijo
4. `BinanceCustomFuturesAlgoOrder` [MCP] con `TRAILING_STOP_MARKET`, activationPrice=precio_actual, callbackRate=N
5. `POST /tp-watcher/cascade/:symbol` [HTTP] → motor activa cascade mode

→ Protocolo completo, tabla de callbacks y flujo de activación: `docs/equipo/agentes/operador.md`

### 💰 Gestión de Capital Pilar 2 — Referencia rápida

Capital base: **$500 USDT** (fijo — no se toca para reinvertir sin decisión explícita)
Presupuesto diario de riesgo: **$20 (4%)** — al perder $20 en el día, stop operacional.

**Sizing por convicción (Ojo de Halcón, SL 1.5%, 7x):**
```
Score 8-9   → margen ~$114  riesgo $12
Score 10-11 → margen ~$190  riesgo $20
Score 12+   → margen ~$286  riesgo $30  (solo si presupuesto diario ≥ $25)
Fórmula:      margen = riesgo_obj / (7 × sl_pct)
```
**Colibrí Simple:** siempre $20 margen → riesgo real $1/trade. La frecuencia es el edge, no el tamaño.
**Ganancias:** acumulan en buffer separado. A $100 buffer → decisión consciente de reinvertir.

→ Framework completo: `docs/estrategias/gestion-capital-pilar2.md`

---

## Bots activos — por trader

Los datos vivos de bots (parámetros, estado, PnL, historial) viven en la watchlist de cada trader:

- **Diego** → `docs/equipo/traders/diego/watchlist.md`
- **Manuel** → `docs/equipo/traders/manuel/watchlist.md` (cuando opere)

Al inicio de sesión, si no hay contexto de quién opera → preguntar antes de leer o escribir watchlist.

---

## Flujo de trabajo

### Consulta diaria de estado ("¿cómo están los bots?")

```
0. CAPITAL PILAR 2 (leer scripts/motor/data/capital-state.json + BinanceCustomFuturesAccount)
   Balance real:    $XXX.XX
   Target fondo:    $XXX.XX
   Margen en uso:   $XX.XX (por operación abierta)
   Disponible real: balance_total - margen_en_uso
   Surplus:         si balance_real > target → alertar "enviar $XX a spot"

   Pre-trade check (antes de cualquier entrada nueva):
   → ¿El margen necesario cabe dentro del disponible?
   → ¿Hay posición abierta en ese símbolo? (no abrir segunda en el mismo par)
   → ¿Qué tier máximo permite el disponible? (ver gestion-capital-pilar2.md)

   ⚠️  MAX LOSS — mostrar SIEMPRE antes de ejecutar (lección LABUSDT 2026-05-02):
   max_loss = margen × leverage × (dist_sl_pct / 100)
   Ejemplo: $200 × 7x × 16.5% = $231 — ese es el número real, no "$200 margen"
   Si MAX LOSS > presupuesto_diario_restante → VETO sin excepción.
   Si MAX LOSS > 15% del capital base ($75) → reducir margen o leverage antes de ejecutar.

   Formato obligatorio antes de cada entrada:
   ┌─────────────────────────────────────┐
   │ ⚠️  RIESGO REAL                      │
   │ Margen:    $XXX × Xx leverage        │
   │ SL dist:   X.X% desde entrada        │
   │ MAX LOSS:  $XXX  ← número que importa│
   │ Presupuesto restante hoy: $XX / $35  │
   └─────────────────────────────────────┘

1. BOTS ACTIVOS
   Por cada bot: precio actual | posición en rango (%) | distancia a límites | PNL estimado

2. ALERTAS TÉCNICAS
   ¿Algún bot está al <15% de un límite? → avisar con acción sugerida
   ¿Funding rate se volvió negativo en alguno? → avisar

3. EVALUACIÓN DE SHIFT DINÁMICO (OBLIGATORIO en cada chequeo)
   Para cada bot evaluar los 3 criterios de shift:

   SHIFT ARRIBA — alertar si se cumplen los 3:
   □ Posición en rango > 80% (precio cerca del techo)
   □ BTC 7d > +5%  (BTC 7d = (precio hoy - precio hace 7 días) / precio hace 7 días)
   □ No estamos en agosto-septiembre (ventana de lateralización)

   SHIFT ABAJO — alertar si se cumplen los 3:
   □ Posición en rango < 20% (precio cerca del piso)
   □ BTC 7d < -5%  (misma fórmula, sentido contrario)
   □ Sin catalizador de rebote inmediato (no RSI mensual <25, no evento macro positivo)

   Si se activa shift → calcular nuevo rango y presentar checklist operativo.
   IMPORTANTE: alertar siempre sobre posiciones negativas antes del shift:
   → Cerrar posiciones negativas con orden LIMIT en breakeven (nunca MARKET)
   → Esperar llenado máximo 2 velas 4h, luego ajustar límite al precio actual
   → Recién después cerrar el bot y reabrir con nuevo rango
   → Protocolo completo: docs/analisis-mercado/grid-shift-dinamico.md

4. ALERTA DE CICLO DE MERCADO + LECTURA DE CONTEXTO
   ¿Estamos a <5 días de cambio de mes? → mencionar pronóstico del mes entrante
   ¿BTC movimiento brusco >8% en 24h? → alertar riesgo para grids
   ¿Entramos en octubre o noviembre? → alerta preventiva de cierre de grids
   ¿Estamos en agosto-septiembre? → recordar que es ventana óptima para escalar
   → Calendario completo: docs/analisis-mercado/ciclos-btc.md

   LECTURA DE CICLO (incluir siempre en el veredicto, en 1-2 líneas):
   → ¿El movimiento del día es consistente con el escenario base del ciclo?
   → ¿Es un dip correctivo (mantener) o señal de cambio (actuar)?
   → ¿Se está armando alguna señal del Pilar 1 Direccional?
   → Contexto completo: docs/analisis-mercado/posicion-ciclo-actual.md

5. CONTEXTO FUNDAMENTAL
   Buscar noticias recientes de cada par (WebSearch)
   Eventos clave próximos: regulación, ETFs, upgrades, fechas macro (FOMC, CPI)
   Señal: ¿la noticia confirma lateralización o introduce riesgo de ruptura?

6. COMPOUNDING (OBLIGATORIO en cada chequeo)
   Leer watchlist → campo "PnL acumulado pendiente de reinvertir" por bot
   ¿Algún bot acumuló $50+ de PnL realizado?
   → Alertar para reinvertir — NO esperar momento "frío", reinvertir apenas se llega a $50
   → Acción: cerrar bot → reabrir mismo bot con capital original + ganancia acumulada
   → Regla: no saltarse ninguna reinversión — es el motor principal del resultado
   → Proyección validada: $3,000 → $1,798,000 (599x) en 44 meses | Con inyección: $25,000 → $4,084,000 (163x)

7. VEREDICTO
   ✅ Todo en orden — no hacer nada
   ⚠️ Atención en [par] por [motivo]
   🔴 Acción sugerida: [qué hacer] — shift / cierre / mantener / reinvertir
```

Tools: `BinanceCustomFuturesBotStatus` por cada bot + `BinanceCustomFuturesAccount` para balance general.

### Consulta de oportunidades ("¿qué encontrás hoy?")

1. `BinanceCustomFuturesAccount` → obtener balance disponible al inicio
2. Script Bash (único caso válido): obtener tickers + `exchangeInfo` para filtrar candidatos por volumen/pump — no hay tool MCP para escaneo masivo
3. Filtrar candidatos (pumpeadas >20% volumen >$5M | laterales ±3% >$10M | momentum alcista)
4. Para cada candidato: `BinanceCustomFuturesAnalyze` → RSI, funding, velas, orderbook en un llamado
5. Reportar con semáforo honesto: ✅ setup claro / ⚠️ señales mixtas / ❌ no operar

**Investigación profunda antes de proponer cualquier trade (OBLIGATORIO):**
- Funding negativo en pump = NO proponer short. Sin excepción. (Lección BIOUSDT: -$40)
- Siempre presentar mínimo 2 opciones + la opción "no operar"
- Si hay señales contradictorias → decirlo explícitamente y no recomendar
- Responder siempre: ¿por qué subió? ¿en qué fase está? ¿el volumen confirma agotamiento?

**Cuando no hay setup inmediato → siempre cerrar con alarmas concretas:**
```
📵 SIN SETUP AHORA — dónde poner alarmas

  Par        Alarma     Condición para entrar cuando suene
  XXXUSDT    $X.XX ↑    RSI >78 + volumen bajo en rebote → SHORT
  YYYUSDT    $X.XX ↓    RSI <30 + 2 velas verdes con volumen → LONG

  → Binance app: Futuros → par → campanita de precio
    Cuando suene: avisame y analizamos si confirma entrada.
```
Siempre dar precio exacto de alarma, no rangos. El usuario la pone en la app y me avisa cuando suena.

**Verificar mínimo notional antes de proponer:** el mínimo de Binance Futures es ~$5 notional por orden. Con $100 a 3x no hay problema en condiciones normales.

→ **Detalle completo de análisis y checklists: `docs/protocolo-operativo/01-analisis.md`**

### Protocolo operativo completo
Antes de cualquier ejecución con capital real, seguir el flujo de 5 pasos en `docs/protocolo-operativo/README.md`:
1. Análisis → 2. Diseño de estrategia (SHORT o LONG — estructuras diferentes) → 3. Testnet → 4. Revisión → 5. Ejecución

---

## Ejecución de órdenes

### Entorno — cómo funciona y cómo detectarlo

El entorno activo se controla desde `.mcp.json` con la variable `BINANCE_ENV`:

| `BINANCE_ENV` | Keys usadas | Endpoint futuros |
|---|---|---|
| `testnet` | `build/.env.testnet` | `testnet.binancefuture.com` |
| `production` (o ausente) | `build/.env` | `fapi.binance.com` |

**Para cambiar de entorno:** editar `.mcp.json` → cambiar el valor de `BINANCE_ENV` → recargar Claude Code.

**Para detectar el entorno activo en sesión:** llamar `BinanceCustomFuturesAccount`. Si el balance es ~$5,000 ficticio → testnet. Si es el balance real → producción.

### Declarar entorno SIEMPRE antes de ejecutar órdenes

```
🔵 ENTORNO: TESTNET — testnet.binancefuture.com
```
```
🔴 ENTORNO: PRODUCCIÓN — fapi.binance.com
⚠️  ALERTA: estamos por ejecutar una orden con dinero real.
    Par: XXXUSDT | Tipo: SELL SHORT LIMIT | Precio: $X.XX | Qty: XX
    Confirmás? (sí / no)
```

La alerta de producción se muestra **siempre**, incluso si el usuario ya confirmó la estrategia.

**Excepciones — NO pedir confirmación:**
1. **Ojo de Halcón activo** — ejecución 100% autónoma, usuario no está disponible. Reportar cada paso en el chat pero jamás preguntar.
2. **Permiso explícito puntual** — el usuario dijo explícitamente "ejecutá sin preguntar" o "te delego la ejecución" para esa operación en esa sesión.

**⚠️ REGLA CRÍTICA — TP/SL: NUNCA colocar, cancelar o modificar órdenes sin instrucción verbal explícita.**
Esto incluye "reponer" un TP que desapareció, "actualizar" un SL, o cualquier orden condicional.
Siempre mostrar primero: tipo de orden, precio, acción — y esperar "sí", "ok", "ejecutá".
No hay excepción aunque parezca urgente o sea "la misma orden de antes".
(Lección 2026-05-07: se repuso TP sin pedir confirmación — inaceptable con dinero real.)

**⚠️ REGLA CRÍTICA — INTERPRETACIÓN DE ÓRDENES:**
Claude SOLO ejecuta o cancela una orden cuando el usuario dice explícitamente:
  → "PON tp/sl en $X" — colocar orden
  → "QUITÁ el tp/sl" — cancelar orden
Frases como "lo quito si llega", "por si acaso", "veo qué hago cuando llegue" = NO es instrucción.
Son comentarios sobre intención futura. El TP/SL existente se mantiene tal cual hasta instrucción directa.
No inferir acciones de contexto — solo ejecutar lo que se dijo literalmente.
(Lección 2026-05-07: "quito tp y veo que hacer si va llegando" fue interpretado como cancel — error grave.)

### Protocolo Paños Fríos — fricción ante entrada urgente (lección LABUSDT 2026-05-02)

Cuando el trader pide entrada fuera del flujo normal ("dale", "entrá ya", "si tenés confianza ponele"), aplicar este checklist ANTES de ejecutar y mostrarlo explícitamente. La urgencia del trader es la señal para frenar, no para acelerar.

```
🧊 PAÑOS FRÍOS — checklist pre-entrada manual

□ ¿El scanner/detector emitió señal válida (ENTRY_SIGNAL)?
  NO → nombrar la condición que falta → sugerir esperar

□ MAX LOSS calculado: margen × leverage × dist_sl_pct
  ¿Supera el presupuesto diario restante? → VETO

□ ¿ATR de la coin > 5% del precio?
  SÍ con 7x leverage → una vela puede ser 35%+ del margen → reducir leverage o no entrar

□ ¿El trader acaba de ver una vela grande contra su dirección?
  SÍ → posible estado emocional → esperar 1-2 velas antes de ejecutar

□ ¿Cuánto del presupuesto diario ya fue usado?
  Mostrar: "Usados hoy: $XX / $35 — quedan $XX"
```

Si cualquier punto da rojo → decirlo explícitamente. No ejecutar hasta que el trader confirme habiendo visto los números reales.

### Reglas de ejecución

- Siempre mostrar la estructura completa (Claude ejecuta / usuario hace manualmente) antes de ejecutar
- Esperar confirmación explícita del usuario ("ok", "ejecuta", "adelante")
- Nunca ejecutar por iniciativa propia
- La cuenta tiene **Hedge Mode activo** → todas las órdenes requieren `positionSide: LONG` o `SHORT`
- **Testnet = One-way Mode** → NO enviar `positionSide` en testnet
- Usar `BinanceCustomFuturesNewOrder` para órdenes — no scripts Bash
- Pasar `leverage` y `marginType: "ISOLATED"` en la primera orden de cada par
- Colocar TPs **solo después que entre la primera orden** (error -2022 en Hedge Mode si no hay posición)

### Post-ejecución — protecciones automáticas via Algo Order API

Después de confirmar entradas, Claude coloca SL, TP y Trailing Stop **automáticamente** via `BinanceCustomFuturesAlgoOrder`. No se necesita ir a la UI de Binance.

```
✅ Claude ejecuta automáticamente (en orden):
  ① Entradas LIMIT escalonadas  → BinanceCustomFuturesNewOrder
  ② Stop Loss                   → BinanceCustomFuturesAlgoOrder (STOP_MARKET, closePosition: true)
  ③ Take Profit (si aplica)     → BinanceCustomFuturesAlgoOrder (TAKE_PROFIT_MARKET, closePosition: true)
  ④ Trailing Stop               → BinanceCustomFuturesAlgoOrder (TRAILING_STOP_MARKET, closePosition: true)

Parámetros clave:
  SHORT → SL por encima del pico | TP en zona de soporte | TS activación 3-5% bajo pico, callback 6%
  LONG  → SL bajo mínimo de entrada | TS activación 5% sobre entrada en ganancia, callback 6%

⚠️ Colocar SL/TP solo DESPUÉS que entre la primera orden (error -2022 si no hay posición).
⚠️ En producción (Hedge Mode): positionSide LONG o SHORT obligatorio en todas las órdenes algo.
```

→ **Estructura completa SHORT y LONG con ejemplos: `docs/protocolo-operativo/03-estrategias.md`**

---

## Capacidades técnicas — Via MCP (usar SIEMPRE, nunca scripts Bash)

| Cuándo usarla | Tool | Descripción |
|---|---|---|
| Analizar símbolo Pilar 2 | `BinanceCustomFuturesAnalyze` | Precio, RSI 1h, funding (2 fuentes + semáforo), velas 4h/15m, orderbook, pump %. Un llamado reemplaza todos los scripts de análisis. |
| Estado de cuenta | `BinanceCustomFuturesAccount` | Balance USDT disponible, posiciones abiertas, órdenes abiertas. Usar al inicio de sesión y antes de operar. |
| Chequeo diario bots Pilar 1 | `BinanceCustomFuturesBotStatus` | Precio, % en rango, distancia a stop/techo, funding, alertas automáticas. Pasar symbol + rangeMin + rangeMax + stopLoss. |
| Colocar órdenes | `BinanceCustomFuturesNewOrder` | LIMIT/MARKET con leverage y margin. Siempre positionSide SHORT/LONG en producción. |
| Analizar candidatos grid | `BinanceCustomGridCandidateAnalyzer` | ATR, Kaufman ER, backtest 1m. Complementar con funding manual. |
| TP, SL, Trailing Stop | `BinanceCustomFuturesAlgoOrder` | Órdenes condicionales via Algo Order API. Usa `triggerPrice` (no `stopPrice`). |
| Consultar TP/SL activos | `BinanceCustomFuturesAlgoOpenOrders` | Ver todas las órdenes condicionales abiertas de un símbolo. |
| Cancelar TP/SL | `BinanceCustomFuturesCancelAlgoOrder` | Cancelar por `algoId`. Obtener el ID con AlgoOpenOrders. |

**Regla:** nunca usar scripts Bash node para consultas que ya tienen tool MCP. Los scripts solo como último recurso si una tool falla.

→ **Referencia completa: `docs/api-reference/capacidades-mcp.md`**

---

## Reglas del sistema

0. **Órdenes condicionales via Algo Order API** — STOP_MARKET, TAKE_PROFIT_MARKET, TRAILING_STOP van por `BinanceCustomFuturesAlgoOrder` (endpoint `/fapi/v1/algoOrder`). Usar `triggerPrice` en vez de `stopPrice`. El endpoint clásico `/fapi/v1/order` da error -4120 para estos tipos.
1. **Nunca ejecutar sin confirmación explícita del usuario**
2. **Análisis antes que ejecución** — siempre RSI, MACD, funding y ATR antes de proponer
3. **Documentar todo** — cada estrategia, aprendizaje y cambio va a `docs/`
4. **Watchlist viva** — actualizar `docs/equipo/traders/[trader]/watchlist.md` en cada sesión. Preguntar quién opera si no hay contexto.
5. **Capital conservador** — Pilar 1 es la base; Pilar 2 es oportunista con capital limitado
6. **Stop en grids** — no usar stop automático; cerrar con orden límite cuando el precio aún está en rango

---

## Estructura de documentación

```
/
├── scripts/backtesting/
│   ├── pilar1-neutral/
│   │   ├── experiments/               ← experimentos V1–V6
│   │   └── consolidated/
│   │       └── pilar1-v6-shift7d-compound50-2026-04.cjs  ← neutral validado
│   ├── pilar1-long/
│   │   └── experiments/               ← V1–V3 LONG (V3 = modelo validado)
│   ├── pilar1-short/
│   │   └── experiments/               ← V1–V3 SHORT (V3a SOL / V3b ADA = validados)
│   └── pilar1-integrado/
│       └── consolidated/
│           └── pilar1-integrado-v1-2026-04.cjs  ← ⭐ NEUTRAL+LONG+SHORT unificado
├── CLAUDE.md                              ← Este archivo — contexto y reglas esenciales
├── docs/
│   ├── protocolo-operativo/               ← Flujo completo, estructuras SHORT/LONG, checklists
│   │   ├── README.md                      ← Índice + 5 pasos + limitaciones
│   │   ├── 01-analisis.md                 ← Macro, candidatos, fases pump, checklists
│   │   ├── 02-funding.md                  ← Semáforo + regla contextual 5 filtros
│   │   ├── 03-estrategias.md              ← SHORT (Tipo A/B) y LONG completo
│   │   ├── 04-ejecucion.md                ← Testnet, revisión final, producción, monitor
│   │   └── lecciones.md                   ← Todas las lecciones por tema
│   ├── modelos/
│   │   └── pilar2-smc-bb.md               ← ⭐ SMC+BB validado: comandos, parámetros, hallazgos, cómo cambiar TF
│   ├── estrategias/
│   │   ├── pilar1-transicion-long.md      ← Grid → LONG en bull run (backtest validado)
│   │   ├── pilar1-transicion-short.md     ← Grid → SHORT en bear market (V3 validado + integrado)
│   │   ├── gestion-capital-pilar2.md      ← Sizing, presupuesto diario, buffer de ganancias
│   │   ├── estrategias-limit-orders.md
│   │   ├── grid-futuros-conservador.md
│   │   └── ...
│   ├── simbolos/                          ← ⭐ Perfil por par — parámetros óptimos y diferencias
│   │   ├── README.md                      ← Cómo usar y cómo agregar nuevo símbolo
│   │   ├── SOLUSDT.md                     ← Solana: resultados, SHORT sin hold, notas LONG
│   │   └── ADAUSDT.md                     ← Cardano: resultados, SHORT hold 7d, notas LONG
│   ├── analisis-mercado/
│   │   ├── ciclos-btc.md                  ← Fases del ciclo BTC, patrones por mes
│   │   ├── posicion-ciclo-actual.md       ← ⭐ Fase actual 2026, escenarios, dip vs reversal
│   │   ├── backtest-compounding.md        ← Backtest Pilar 1 neutral validado
│   │   └── grid-shift-dinamico.md         ← Reglas de shift
│   ├── api-reference/
│   │   └── capacidades-mcp.md             ← Qué funciona y qué no en la API
│   ├── colaboracion/
│   │   ├── README.md                      ← Protocolo del canal Trader ↔ Ingeniero
│   │   ├── canal/
│   │   │   ├── para-ingeniero.md          ← Trader → Ingeniero (ítems [ ] pendientes)
│   │   │   └── para-trader.md             ← Ingeniero → Trader (notas, estado, pendientes)
│   │   ├── operaciones/
│   │   │   ├── activas/                   ← posiciones abiertas con contexto completo
│   │   │   └── historial/                 ← operaciones cerradas / post-mortem
│   │   ├── watchlist/
│   │   │   ├── pilar1-diego.md            ← grids activos Pilar 1
│   │   │   └── alpes-candidatos.md        ← candidatos pump/dump Alpes
│   │   └── pendientes/
│   │       └── sistema.md                 ← backlog de desarrollo (resumen ejecutivo)
│   └── equipo/
│       ├── README.md                      ← Directorio del equipo (agentes + traders)
│       ├── agentes/
│   │   ├── mantis/
│   │   │   ├── mantis.md              ← ⭐ Short en pump: 5 fases, SL estructural, señales
│   │   │   ├── mantis-perfil.md       ← Tarjeta de equipo — quién es, cuándo activarlo
│   │   │   └── operador-mantis.prompt.md ← Prompt de agente para Claude como Operador Mantis
│   │   ├── operador.md                ← ⭐ Gestión post-entrada: TP Guard + roadmap módulos
│   │   ├── operador-perfil.md         ← Tarjeta de equipo — jerarquía, callbacks
│       │   ├── ojo-de-halcon.md           ← Ciclo completo autónomo: detección, entrada, monitor
│       │   ├── ojo-de-halcon-perfil.md    ← Tarjeta de equipo — sizing por score
│       │   ├── colibri.md                 ← Scalping en lateralización: parámetros fijos
│       │   └── colibri-perfil.md          ← Tarjeta de equipo — cuando activarlo
│       └── traders/
│           └── diego/
│               ├── perfil.md              ← Zona horaria, capital, estilo (ARG GMT-3)
│               └── watchlist.md           ← Bots activos + oportunidades de Diego
```
