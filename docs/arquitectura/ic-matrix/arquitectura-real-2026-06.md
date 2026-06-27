# IC Matrix — Arquitectura Real (Junio 2026)

> Documento de modelo interno. Basado en lectura directa del código productivo.
> No supone nada. Cada afirmación tiene su fuente en los archivos del motor.

---

## El sistema completo en una sola imagen

```
Scanner 1h (ic-matrix.service.ts)
   │  corre a HH:00:30 ART
   │  para cada símbolo:
   │     S1 4h + S2 (CI/ADX 1h) + RSI 1h → lookup en IC_TABLES
   │     si matchea → IcSignal → EntryExecutor
   │     también llama checkEntry() para gestionar ventanas abiertas
   │
   ├── EntryExecutor (entry-executor.service.ts)
   │     recibe IcSignal → abre ventana con tradeId
   │     persiste en pending.json
   │     única invalidación activa hoy: TIMEOUT (12h desde apertura)
   │     cooldown 30min post-entrada (anti-colisión)
   │     re-arma ventana después de cada entrada (permite T2)
   │     │
   │     └── FailureSwing (failure-swing-entry.service.ts)
   │           poll cada 60s en velas 15m
   │           estados:
   │             WAITING_M1 → detecta M1A o CIMA
   │             WATCHING_FRESH_DROP → M1A con vela abierta
   │             WAITING_M1_CONFIRMATION → CIMA espera 1 tick
   │             (WAITING_PULLBACK / WAITING_M2 / WAITING_BREAK → M2, ruta legada)
   │             │
   │             └── Trigger 1m (ic-matrix-trigger.service.ts)
   │                   poll cada 1s en velas 1m
   │                   tiempo de vida = resto de la vela 15m
   │                   Block A: herencia Lupa (estático, 2-5 pts)
   │                   Block B: OB + vol + CLV + RSI 1m (dinámico, 0-4 pts)
   │                   entra si total ≥ 5
   │                   invalidaciones: TIMEOUT / M1_INVALIDATED /
   │                                   PRICE_BREACH_M1H / CHOCH_INVALIDATION /
   │                                   FRESH_RECOVERED
   │
   └── Executor (ic-matrix-executor.service.ts)
         recibe EntryReadySignal → coloca órdenes en Binance
```

---

## Capa 1 — Scanner horario

**Fuente:** `ic-matrix.service.ts`

### Qué hace exactamente

- Corre en `HH:00:30` — los 30s de margen garantizan que Binance publicó la vela cerrada
- Para cada símbolo, fetchea en paralelo: 60 velas 1h + 40 velas 4h + 40 velas BTC 4h
- Usa `candles1h[length - 2]` — la penúltima, que es la última **cerrada**
- Construye claves de lookup en orden de especificidad: `S1+S2+RSI` → `S1+RSI` → `S2+RSI`
- Primera clave que matchea en IC_TABLES → emite señal. Una sola por símbolo por hora.
- `lastS1` persiste en memoria el S1 4h calculado en cada scan (para pre-alertas 15m)

### Pre-alertas (scanner B, 15m)

- Corre cada `HH:MM:15` — 15s de margen
- Solo usa RSI de la vela 1h **en formación** (no cerrada) → detecta setups madurando
- No emite señal: solo Telegram con cooldown 1h por símbolo
- No entra si ya hay ventana activa para ese símbolo

### Dos limpiezas importantes post-backtesting OOS

```
H3 veto — REMOVIDO (línea 499-500)
  Razón: señales en H3 con Lupa ≥7 tienen WR 72-77%, igual que el universo.
  Eliminaba 166 ops válidas por símbolo sin mejorar WR neto.

Fresh Gate (2 velas 1h opuestas) — REMOVIDO de checkEntry()
S1_FLIP (S1 cambia mientras ventana está abierta) — REMOVIDO de checkEntry()
  Razón: backtesting OOS (N=7802, 4 símbolos): WR sin FG = 85.3% vs con FG = 84.8%.
  FS 15m + Lupa discriminan sin necesitar estos vetos.
```

---

## Capa 2 — EntryExecutor

**Fuente:** `entry-executor.service.ts`

### Ciclo de vida de una ventana

```
IcSignal recibida
  → cooldown activo? → ignorar
  → ventana ya abierta misma dirección? → actualizar señal, reset timeout
  → ventana ya abierta dirección opuesta? → OPPOSITE_SIGNAL → invalidar
  → nueva ventana:
      genera tradeId (formato MTX-YYYYMMDD-SYM-DIR-HHMMSS-RRRR)
      persiste en pending.json
      delega a FailureSwing.startTracking()

checkEntry() cada hora (desde Scanner):
  → solo chequea TIMEOUT: si >12h desde startedAt → invalidar
  → expiresAt: se extiende auto (no mata la ventana, solo referencia)

onEntryFound():
  → registra cooldown 30min
  → escribe MatrixHistoryRecord con status ENTERED
  → re-arma ventana: nuevo tradeId, reset startedAt (12h frescos para T2)
  → llama FailureSwing.rearmAfterEntry() → lastEvaluatedPeakRsi = m1Rsi anterior
  → llama Executor.execute()
```

### Lo que NO hace checkEntry() hoy

S1_FLIP y FRESH_GATE fueron los únicos filtros post-apertura. Ambos removidos.
El único cierre activo de una ventana hoy es:
- TIMEOUT (12h)
- OPPOSITE_SIGNAL (señal contraria en la misma hora)
- H3_EXPIRED (método existe, pero **nadie lo llama desde el scanner**) ← código muerto

---

## Capa 3 — FailureSwing (detector de picos 15m)

**Fuente:** `failure-swing-entry.service.ts`

### Mecanismo M1A

```
WAITING_M1:
  cada 60s, sobre velas cerradas (closes.slice(0,-1)):
  si prevRsi ≥ 60 (SHORT) Y prevRsi > prevPrevRsi Y currentRsi < prevRsi Y drop ≥ 5pp
  → es M1A (vela-a-vela)

  — O — (accumulated drop, ver más abajo)

  → fetchLupaFeatures(): en paralelo 4h + 1h (RSI 4h, MACD slopes, barsSinceFlip, rsi1hSlope)
  → Lupa v3.evaluate() → score (típico rango válido: 7-13)

  → score ≥ 7:
      Gate OB SMC: si demand OB a <0.5% del entry → WAITING_M1 (h40)
      → WATCHING_FRESH_DROP
          freshDropPeakRsi = effectivePrevRsi (peak del anchor si acumulado)
          invalidationLevel = effectivePrevRsi - 4.5 (SHORT)
          freshDropCandleTs = ts de la vela en formación actual

  → score < 7:
      lastEvaluatedPeakRsi = effectivePrevRsi
      → WAITING_M1 (barrera: próximo pico debe ser más extremo)

WATCHING_FRESH_DROP:
  en el próximo tick (puede ser en segundos si el poll cae pronto):
  → RSI fresco incluye vela en formación
  → si vela cerró (nuevo freshDropCandleTs) → WAITING_M1
  → si RSI fresco superó peakRsi → WAITING_M1
  → si precio (high 15m abierto) tocó m1High → WAITING_M1
  → si freshDrop ≥ 5pp → lanzar Trigger 1m

  IMPORTANTE: la vela 15m abierta puede tener RSI fresco muy distinto al RSI cerrado.
  El drop fresco mide cuánto cayó el RSI desde el pico DURANTE la vela actual.
```

### Mecanismo CIMA

```
WAITING_M1 (camino CIMA):
  si prevRsi ∈ [48, 62) (SHORT) Y pico local Y S1 4h === BEAR Y drop ≥ 5pp
  → es CIMA vela-a-vela (M1A tiene precedencia: !isM1A && isCima)

  — O — (accumulated drop, ver más abajo)

  → Gate B slope: rsi1hSlope4h debe ser < 0 para SHORT (RSI 1h bajando en últimas 4h)
      si slope OK → continúa
      si slope falla → WAITING_M1 (sin guardar lastEvaluatedPeakRsi → se re-evalúa)

  → Lupa CIMA V2: rsi1hScore (0-3) + drop1Score (0-1) — usa effectiveCimaDrop
      capitalRatio: score≥3→1.0, score=2→0.75, score≤1→0.50
      enterOnCima: siempre true (gate drop≥5pp ya validado)

  → WAITING_M1_CONFIRMATION (espera 1 tick más = 1 vela 15m cerrada)

WAITING_M1_CONFIRMATION:
  → si currentRsi ≥ m1Rsi → el candidato era sub-pico → WAITING_M1 (actualiza referencia)
  → si RSI sigue declinando → lanzar Trigger 1m (sin invalidationLevel)
```

### Accumulated Drop — cap=2 ticks (2026-06-24)

```
Motivación: el drop vela-a-vela ≥5pp exigido por M1A y CIMA perdía setups donde
la caída era gradual (2-3pp por vela). El anchor permite acumular el drop en 2 velas.

Backtest OOS SOLUSDT 2024-06 → 2026-06 (cap=2, mismos gates productivos):
  Baseline VAV:  404 señales  WR 83.6%
  Con anchor:   +188 señales nuevas  WR 79.3%  (M1A: +61 WR 78.7% | CIMA: +127 WR 79.5%)

Estado en SwingState: dropAnchor?: { peakRsi, peakBarIndex, zone, ticksActive }

Flujo por tick en WAITING_M1:
  1. Si dropAnchor activo y RSI superó peakRsi → invalidar anchor (peak superado)
  2. Si dropAnchor.ticksActive > 2 → expirar anchor
  3. Si VAV detecta M1A o CIMA directamente → usar VAV, limpiar anchor
  4. Si hay anchor y drop acumulado ≥ 5pp Y RSI bajando:
       → usar effectivePrevRsi/effectiveCimaDrop/effectivePeakBarIndex
       → disparar el mecanismo correspondiente (M1A → WATCHING_FRESH_DROP, CIMA → WAITING_M1_CONFIRMATION)
       → re-validar cimaS1Gate para CIMA (puede haber cambiado en 30 min)
  5. Si no hay M1 y pico local válido detectado sin drop suficiente:
       → crear anchor (zone=M1A si ≥60, zone=CIMA si [48,62)+S1)
       → ticksActive = 1

Invariantes:
  - M1A tiene precedencia sobre CIMA (igual que hoy)
  - peakBar = candles[effectivePeakBarIndex] → m1High se calcula desde el peak real
  - lastEvaluatedPeakRsi usa effectivePrevRsi → barrera funciona correctamente
  - Gate OB SMC (M1A) y slope gate (CIMA) se evalúan al momento de disparar, no al anclar
```

### RSI Zone Exit

```
en WAITING_M1, cada tick acumula m1WaitTicks (+1 cada 60s)
si m1WaitTicks ≥ 120 (2h):
  si RSI nunca llegó a zona media (≥50 para SHORT, ≤50 para LONG):
    → RSI_ZONE_RESET → EntryExecutor.onRsiZoneReset()
    → FailureSwing.resumeFrom(WAITING_M1)
    (no cierra la ventana — solo resetea el swing)
  si sí llegó a zona media:
    → dar otras 2h (reset m1WaitTicks, reset m1RsiExtreme)
```

### Signals que FailureSwing emite a EntryExecutor

```
EntryExecutor.onRsiZoneReset()     ← price moved without M1 in 2h
EntryExecutor.onEntryFound()       ← WAITING_BREAK path (ruta M2 legacy)
Trigger.startTracking()            ← main path (M1A o CIMA confirmado)
```

---

## Capa 4 — Trigger 1m

**Fuente:** `ic-matrix-trigger.service.ts`

### Tiempo de vida real

```
timeoutAt = Math.max(now + 60_000, Math.ceil(now / 900_000) * 900_000)

Si el Trigger arranca a :14m de la vela 15m → TTL = ~1m
Si el Trigger arranca a :00m de la vela 15m → TTL = ~15m
Si el Trigger arranca a :07m → TTL = ~8m

No hay guard mínimo de TTL al lanzar.
Con TTL < 2min, el obHistory nunca llega a 3 ticks (necesario para eje 1 de Block B).
```

### Block A — estático durante el Trigger

```
calcBlockA(lupaScore, lupaCapitalRatio):
  lupaScore ≥ 12 → 4 pts
  lupaScore ≥ 10 → 3 pts
  lupaScore 7-9  → 2 pts
  + bonus: si lupaCapitalRatio ≥ 1.0 → +1 pt

Para CIMA: lupaScore es 0-4 → siempre cae en "else → 2 pts"
  + si cimaScore ≥ 3 → capitalRatio = 1.0 → A = 3 pts
  + si cimaScore = 2 → capitalRatio = 0.75 → A = 2 pts
  + si cimaScore ≤ 1 → capitalRatio = 0.50 → A = 2 pts
```

### Block B — dinámico, cada 1s

```
calcBlockB(direction, rsi1m, prevRsi1m, obHistory, vol1m, vol1mAvg, clv):

Eje 1 — OB sostenido (obHistory últimas 8 velas):
  obRatio = 1 - takerBuyRatio (SHORT) o takerBuyRatio (LONG)
  obAvg ≥ 0.65 Y obHistory.length ≥ 3 → +1 pt
  Problema: primeros 3 ticks = 3s → sin dato. TTL corto no alcanza.

Eje 2 — Volumen:
  vol1m ≥ vol1mAvg × 1.2 → +1 pt
  vol1mAvg = promedio de 20 velas cerradas previas

Eje 3 — CLV (Close Location Value):
  SHORT: clv < -0.3 (cierre cerca del mínimo, distribución) → +1 pt
  LONG: clv > +0.3 (cierre cerca del máximo, acumulación) → +1 pt

Eje 4 — RSI 1m en zona y declinando:
  SHORT: rsi1m ∈ [55, 75] Y rsi1m < prevRsi1m → +1 pt
  LONG: rsi1m ∈ [25, 45] Y rsi1m > prevRsi1m → +1 pt
  
  OBSERVACIÓN CRÍTICA: este eje solo funciona si el RSI 1m está en zona
  de transición cuando el Trigger arranca. Si el RSI 1m ya cayó (<55) en el
  momento de activación → eje 4 inactivo desde el inicio. Para llegar a ≥5
  con A=2 necesita los 3 ejes restantes: OB+Vol+CLV juntos simultáneamente.
```

### Invalidaciones del Trigger (en orden de evaluación)

```
1. TIMEOUT: now >= timeoutAt → FailureSwing.resumeFrom(WAITING_M1)
2. FRESH_RECOVERED: solo si invalidationLevel presente (M1A):
   RSI fresco (incluye vela abierta) superó invalidationLevel → WATCHING_FRESH_DROP
3. M1_INVALIDATED: RSI 15m cerrado > m1Rsi + 1pp (SHORT) → FailureSwing.resumeFrom(WAITING_M1)
4. PRICE_BREACH_M1H: precio tocó m1High en ≥1 close o ≥2 highs cerradas desde m1Ts,
   o high actual toca m1High → FailureSwing.resumeFromWithBarrier(barrera=m1Rsi)
5. CHOCH_INVALIDATION: lastChoch SMC posterior a m1Ts en dirección contraria
   → FailureSwing.resumeFromWithBarrier(barrera=m1Rsi)
```

### Gate BTC Momentum

```
BtcMomentumService.isBtcPushing(direction):
  Solo para SHORT (y LONG si dirección == LONG — código simétrico).
  Si BTC en impulso BULL mientras SHORT: retener sin cerrar la ventana.
  El tick se descarta, el siguiente tick (1s) lo re-evalúa.
  No invalida — solo pausa momentáneamente.
```

### Decisión de entrada

```
total ≥ 7 → enter con lupaCapitalRatio completo
total ≥ 5 → enter con lupaCapitalRatio × 0.75
total <  5 → esperar (si 3-4) o ignorar (si <3)

SL = max(slDistAbs/entryPrice × 100, 0.5%)
TP = SL (simétrico 1:1)
```

---

## Edge cases que el código revela

### EC-1: Block A estático + RSI 1m ya caído → Trigger exigente

Escenario frecuente en CIMA: el pico 15m es a RSI 55. El precio cayó. El RSI 1m
cuando arranca el Trigger puede ser 40-50. Eje 4 de Block B: necesita RSI 1m ≥55 y bajando.
**No aplica.** Con A=2, el Trigger necesita B=3, que exige OB+Vol+CLV simultáneos.
Esto es exigente — 3 de 3 condiciones de microestructura.

Para M1A con RSI 15m de 70: el RSI 1m probablemente está en [55-75] cuando arranca
el Trigger (mercado rebotando / pico formándose). Eje 4 activo → más fácil llegar a B=3.

**Implicación**: M1A en rebote de mercado (como el que muestra la screenshot) tiene
más probabilidad de activar el Trigger porque el RSI 1m está en zona activa.
CIMA en el mismo contexto de rebote: el RSI 1m puede estar más alto →
potencialmente también activo. Pero si el RSI 1m ya cayó → B exige los 3 ejes.

### EC-2: TTL del Trigger según timing del M1

WATCHING_FRESH_DROP lanza el Trigger cuando detecta drop fresco ≥5pp.
El poll de FailureSwing es cada 60s. Si el pico M1A ocurre en el minuto 13
de la vela 15m y el poll cae en ese momento, lanza el Trigger con ~2min de vida.
Con 2min, el obHistory difícilmente llega a 3 ticks → eje OB inactivo.
Necesita Vol + CLV + RSI 1m (3 de 3 restantes) para llegar a B=3.

Para M1A el guard del código es `Math.max(now + 60_000, ...)` → mínimo 60s de vida.
Con 60s y A=2: casi imposible llegar a ≥5 si eje 1 (OB, necesita 3s) no arrancó.

### EC-3: H3_EXPIRED es código muerto

`onH3Expired()` existe en EntryExecutor pero nadie lo llama desde el scanner.
El H3 veto fue removido del scanner (línea 499) pero el método quedó.
Las ventanas nunca se invalidan por H3. Solo por TIMEOUT (12h) o OPPOSITE_SIGNAL.

### EC-4: CIMA siempre entra pero con TTL reducido

CIMA usa WAITING_M1_CONFIRMATION: espera 1 tick extra (60s) post-detección.
Eso consume parte del tiempo de la vela 15m actual. Si el pico CIMA fue en el
minuto 12, espera 60s → el Trigger arranca con ~3min de vida. Mismo problema que EC-2.

### EC-5: Gate OB SMC solo para M1A

El gate OB SMC (<0.5% del entry) bloquea M1A pero no CIMA.
CIMA puede entrar aunque haya un OB de demanda muy cercano.
El razonamiento implícito: CIMA ya es una señal más débil (zona media),
agregar el gate OB la haría demasiado restrictiva.

### EC-6: lastEvaluatedPeakRsi como memoria anti-loops

Esta barrera es sutil: si un pico M1A de RSI=70 es evaluado y rechazado por Lupa
(score <7), `lastEvaluatedPeakRsi = 70`. El próximo pico debe superar 70.
Después de una entrada (rearmAfterEntry), la barrera se setea al m1Rsi del pico
que originó la entrada → el T2 no puede ser el mismo pico.
Después de PRICE_BREACH (resumeFromWithBarrier), la barrera se setea al m1Rsi
del pico violado → el T2 debe ser más extremo que ese nivel.

### EC-7: obHistory window de 8 vs takerBuyVol

El OB proxy usa takerBuyVol (campo de klines de Binance). Esto mide qué porcentaje
del volumen de la última vela cerrada fue del lado comprador. Es un proxy de flujo,
no un order book real. La window de 8 ticks = últimos 8s de velas de 1m cerradas.
Es una medida de presión sostenida, no de un spike puntual.

---

## Qué mejoras tienen sentido desde esta base

### Mejora 1 — TTL mínimo garantizado al lanzar el Trigger

**Problema:** Trigger con 60-120s de vida no puede acumular obHistory(3) ni evaluar RSI 1m.

**Solución:** En `FailureSwingEntryService`, antes de llamar `trigger.startTracking()`,
verificar que `timeoutAt - now >= 180_000` (3 minutos mínimos).
Si TTL < 3min → no lanzar Trigger, mantener en WATCHING_FRESH_DROP hasta siguiente vela.

**Impacto medible:** Reduce entradas con B=0-1 que hoy se procesan por descarte rápido
en el tick 1. El TIMEOUT inmediato igual devuelve control al FailureSwing.
Pero evita el overhead de lanzar para nada.

### Mejora 2 — Eje 4 adaptativo para CIMA

**Problema:** RSI 1m fuera de [55-75] cuando el Trigger arranca para CIMA.
El eje 4 está pensado para M1A (RSI alto declinando). Para CIMA el RSI puede estar
en zona baja ya que el pico fue moderado y el precio cayó.

**Solución:** Si `mechanism === 'CIMA'`, el eje 4 de Block B acepta zona ampliada:
RSI 1m ∈ [45, 70] declinando (en lugar de [55, 75]).
Esto captura el caso donde el RSI 1m está en zona media y bajando — típico post-CIMA.

**Condición de validación:** comparar WR de CIMA con eje 4 estricto vs adaptado
en los ~25 trades CIMA que tenemos en history.

### Mejora 3 — Distinguir mercado en rebote vs distribución en el Trigger

**Observación:** La screenshot muestra el escenario clave: mercado saliendo de zona baja,
muchos símbolos en WAITING_M1 esperando el pico de rebote.
En este contexto el RSI 1m va a estar subiendo hacia zona alta cuando se detecta M1A.
El Trigger arranca con RSI 1m en [60-70] → eje 4 activo inmediatamente.
Esto es el escenario de mejor timing: el rebote llegó, el pico formó, el 1m confirma.

En distribución real (precio lateral en techo): RSI 1m oscila 45-65, menos nítido.
En free-fall (caso BNB): RSI 1m en 16-30, eje 4 imposible.

La diferencia no está en agregar un filtro nuevo — está en entender que los 3 escenarios
producen comportamientos distintos del Block B y eso es por diseño.
El Trigger es más exigente en free-fall (correcto: más riesgo).
El Trigger es más sensible en rebote limpio (correcto: mejor timing).

### Mejora 4 — Logs de timing al lanzar el Trigger

**Problema:** No hay telemetría de cuántos ticks duró el Trigger antes de entrar o expirar.
No se puede analizar si los TIMEOUT son por TTL corto o por score insuficiente.

**Solución simple:** Al hacer TIMEOUT, loguear:
- `tickCount` al momento del timeout
- `obHistory.length` (si <3, el eje OB nunca activó)
- `maxTotal` alcanzado durante la vida del Trigger

Esto permite detectar si el problema es TTL corto o calidad de microestructura insuficiente.

### Mejora 5 — Eliminar H3_EXPIRED (código muerto)

`onH3Expired()` en EntryExecutor no tiene llamador. Puede eliminarse.
Igual que la referencia en CLAUDE.md a "H3 veto removido" — ya está documentada correctamente.

---

## Lo que el backtest OOS de MFS-1m nos enseñó sobre el Trigger actual

Corrimos 2336 señales CIMA (OOS 2024-2026). WR naive = 88.7%. WR con MFS-1m = 60.5%.
Conclusión: agregar un filtro de mini-failure-swing en 1m no mejora CIMA.

**Por qué tiene sentido desde el código:**

1. CIMA ya tiene WR 88.7% naive → el sistema base discrimina bien sin más filtros
2. El Trigger 1m ya evalúa microestructura (OB + vol + CLV + RSI) → hay 4 ejes de calidad
3. Agregar un quinto filtro (MFS-1m) en secuencia reduce el volumen sin mejorar WR
4. El caso que motivó MFS-1m (BNB RSI 16→74) es EC-1 arriba: eje 4 no aplica por RSI bajo.
   La solución correcta para ese caso es la Mejora 2 (eje 4 adaptativo), no un nuevo mecanismo.

**Lo que sí tiene valor del análisis MFS-1m:**
- Entendimos que el RSI 1m al inicio del Trigger varía enormemente por contexto de mercado
- Eso informa la Mejora 2 (eje 4 adaptativo para CIMA)
- Eso informa que M1A en rebote de mercado es el escenario de mejor timing (Mejora 3)

---

## Estado actual de señales vivas (2026-06-23, 21:51 ART)

De la screenshot: todos los símbolos en WAITING_M1, RSI 15m entre 40-75.
Mercado en rebote general (precio subiendo desde zona baja).

El escenario esperado para las próximas horas:
- RSI 15m sigue subiendo en todos o mayoría de símbolos
- Cuando alguno llegue a ≥60 con drop ≥5pp → M1A detectado
- Con BTC en impulso, BTC Momentum Gate puede retener algunas entradas

OP/USDT muestra RSI 75 (zona M1-A). Si el RSI baja ≥5pp en la siguiente vela 15m cerrada
→ M1A detectado → Lupa evalúa → si score ≥7 → Trigger 1m.
El Trigger va a ver RSI 1m probablemente en transición [55-75] → eje 4 potencialmente activo.
