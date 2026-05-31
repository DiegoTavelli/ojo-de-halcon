# Worker ↔ Engine — Sincronización de mecanismos de entrada

> Implementado: 2026-05-31
> Motivación: el worker era una caja negra aislada del RSI pattern engine.
> La señal de RSI se "congelaba" cuando el worker tomaba control.
> Ahora ambos corren en paralelo con handoff bidireccional.

---

## Arquitectura en capas — qué dato consume cada capa

### Capa 0 — BB Scanner (colibri-scanner, proceso separado)

**Frecuencia:** cada 30s  
**Datos:** precio actual vs bandas de Bollinger (20p, 2σ) sobre velas 15m  
**Fuente:** `GET /fapi/v1/klines?interval=15m&limit=21`  
**Output:** `ALERT:BB_SIGNAL` con precio de toque y dirección (SHORT/LONG)

---

### Capa 1 — RSI Pattern Engine (rsi-pattern.filter.ts)

**Frecuencia:** cada 60s mientras hay señal pending  
**Rol:** detecta el failure swing del RSI y decide qué mecanismo aplica (M1/M2/M3)

| Dato | Fuente | Timeframe | Granularidad |
|---|---|---|---|
| RSI series | `getRsiSeries(limit:60, liveCandle:false)` | 15m | 60 velas CERRADAS |
| RSI 1h gate | `getRsiSeries(interval:'1h', limit:60)` | 1h | 60 velas cerradas |
| OB ratio actual | `fetchObRatio()` — depth limit:20 | live | cada evaluación |
| OB history | `obHistory` buffer en memoria | live | últimas 8 lecturas (~8min) |
| Price buffer | 40 velas 15m cerradas (en memoria) | 15m | CLOSED_SIZE=40 |
| CLV peak1 | de `p1Candle` (buffer) | 15m | vela cerrada del peak1 |
| CLV peak2 | de `p2Candle` (buffer) | 15m | vela cerrada del peak2 |
| VSA LPSY axes | últimas 3 velas cerradas del buffer | 15m | promedio 3 velas |
| vol20avg | promedio últimas 20 velas cerradas | 15m | baseline para ratios |
| SMC context | inyectado desde colibri.service | 4h / 1h | static por evaluación |

**Cálculos derivados:**
```
obAvg     = media(obHistory últimas 8 lecturas)
obSustained = count(obHistory < 0.65) para SHORT
peak1Quality.score = evalVolObAggressive + evalBidWithdrawal + evalClvPeakConfirm
pullbackDepth = extremum1 - pivot (pts RSI)
rsiVelocity (pattern) → NO calculado aquí, el engine usa swing detection estático
```

**Output cuando PASS:**
```
RsiPatternMeta {
  swing:                   FailureSwingResult (phase, extremum1/2, pivot, currentRsi)
  mechanismTag:            'M1' | 'M2' | 'M3'
  workerMinConfirmations:  1 | 2 | 3 (desde FailureSwingEvidenceBundle)
  swingConfidenceScore:    0-10
  vol20avg:                number
  entryCandleScore:        0-3
}
```

---

### Capa 2 — FormingCandleWorker (forming-candle.worker.ts)

**Frecuencia:** cada 20s (POLL_MS)  
**Rol:** timing intra-vela — confirma que la vela EN FORMACIÓN apoya la dirección

| Dato | Fuente | Timeframe | Granularidad |
|---|---|---|---|
| OHLCV forming | `getFreshCandleOhlcv()` — `klines?limit=2` (última fila) | 15m live | cada 20s |
| OB ratio | `fetchObRatio()` | live | cada 20s fresco |
| RSI live | `getCurrentRsiValue()` — `getRsiSeries(limit:20, liveCandle:true)` | 15m | incluye vela formándose |
| vol20avg | heredado del engine al momento de activación | 15m | estático durante worker |

**Por qué `liveCandle:true` en el worker y `false` en el engine:**
- Engine: necesita RSI estable de velas cerradas para swing detection — la vela forming haría que el peak1 se "mueva" en cada tick → ruido en la estructura
- Worker: necesita RSI que cambie entre sus 20s polls para detectar velocity → si usara closed, todos los snaps dentro de la misma vela darían el mismo RSI → velocity = 0 siempre

**Cálculos derivados por snapshot:**
```
midClv     = (close - low) / (high - low) * 2 - 1  [−1, +1] — posición del precio en el rango formado
volRate    = volume_acumulado / (minutesElapsed/15 * vol20avg)  — ¿va a ritmo "normal"?
bodyBias   = close vs open  — cuerpo de la vela en dirección correcta
score      = 0-4 (ob + clv + volRate + bodyBias)
rsiAtSnapshot = RSI live en este momento
```

**RSI velocity (sobre snapshots del propio worker):**
```
rsiSnaps   = snapshots con rsiAtSnapshot definido
rsiVelocity = rsiSnaps.last - rsiSnaps.first

SHORT: velocity > +1.0 → RSI subiendo → DEFER_TO_M2 (posible peak2)
SHORT: velocity < -2.0 → RSI cayendo rápido → fast entry (threshold -1)
LONG:  velocity < -1.0 → RSI bajando → DEFER_TO_M2
LONG:  velocity > +2.0 → RSI subiendo rápido → fast entry
```

**Estados de salida del worker:**
```
ENTER       → N/confirmThreshold snapshots confirmados → ejecutar trade
EXPIRED     → minutesElapsed > 12 sin confirmar → RSI engine retoma
DEFER_TO_M2 → rsiVelocity va contra la dirección → RSI engine retoma en M2 path
CANDLE_CLOSE→ vela cerró antes de confirmar → RSI engine retoma nueva vela
```

---

### Capa 3 — Handoff y estado compartido (colibri.service.ts)

**`workerActiveSymbols: Set<string>`** — bloquea re-evaluación de RSI mientras worker corre  
**`pendingSignals: Map`** — NUNCA se borra al activar worker (a diferencia del diseño anterior)

```
Estado WORKER_ACTIVE:
  workerActiveSymbols.has(symbol) = true
  pendingSignals.has(symbol)      = true (señal viva)
  evalPending → skip (worker tiene control)

Al ENTER:
  workerActiveSymbols.delete(symbol)
  pendingSignals.delete(symbol)   ← aquí sí se borra
  → onSignal() → trade ejecutado

Al EXPIRED / CANDLE_CLOSE:
  workerActiveSymbols.delete(symbol)
  pendingSignals VIVE             ← evalPending retoma próximo tick

Al DEFER_TO_M2:
  workerActiveSymbols.delete(symbol)
  pendingSignals VIVE             ← RSI engine ve bounce, busca peak2
```

---

## Flujo completo — timeline ejemplo SHORT

```
t=0   BB toca banda superior → ALERT:BB_SIGNAL NEARUSDT SHORT

t=60  evalPending → rsi-pattern.filter.evaluate()
      → RSI: peak1=70.9, phase=PULLBACK_FOUND, M1 gate: clv ok, ob ok
      → PASS: mechanismTag=M1, workerMinConfirmations=2
      → workerActiveSymbols.add(NEARUSDT)
      → formingCandleWorker.activate()

t=80  Worker snap 1: midClv=-0.3✓ ob=0.55✓ volRate=1.1✓ bodyBias=✓ score=4
                     rsiAtSnapshot=62.1

t=100 Worker snap 2: midClv=-0.4✓ ob=0.51✓ volRate=1.2✓ bodyBias=✓ score=4
                     rsiAtSnapshot=61.5  velocity=-0.6 (flat, sin acción)

t=120 Worker snap 3: rsiAtSnapshot=62.8  velocity=+1.7 (bounce detectado!)
      → decision: DEFER_TO_M2
      → log: "🔄 FORMING DEFER → M2 — rsi_velocity=+1.7pts"
      → onDeferToM2()
      → workerActiveSymbols.delete(NEARUSDT)

t=180 evalPending retoma → RSI engine ve RSI en 62.8 subiendo
      → phase: peak1=70.9, pivot=61.5, peak2 formándose
      → PEAK2_FOUND en siguiente vela → M2 activa FormingCandleWorker de nuevo

t=240 Worker M2 snap: midClv=-0.5✓ ob=0.48✓ score=4 → ENTER
      → Trade ejecutado a mejor precio que el t=80 original
```

---

## Validación de consistencia — casos simétricos

| Escenario | Direction | velocity | Resultado |
|---|---|---|---|
| RSI cayendo fuerte | SHORT | < -2.0 | ENTER rápido (threshold -1) |
| RSI flat | SHORT | ≈ 0 | ENTER normal (standard threshold) |
| RSI subiendo | SHORT | > +1.0 | DEFER_TO_M2 |
| RSI subiendo fuerte | LONG | > +2.0 | ENTER rápido (threshold -1) |
| RSI flat | LONG | ≈ 0 | ENTER normal |
| RSI bajando | LONG | < -1.0 | DEFER_TO_M2 |

---

## Oportunidad: datos 5m y 1m en el worker

**El problema actual:** el worker usa la vela 15m en formación para midCLV.  
Al minuto 5 de una vela 15m, solo el 33% de la vela se formó → CLV es ruidoso.

**Propuesta 5m:**
```
Reemplazar getFreshCandleOhlcv() por la última vela 5m CERRADA:
  klines?symbol=X&interval=5m&limit=2 → fila[-2] = última 5m cerrada
  midClv de vela 5m cerrada >> midClv de 15m parcial (más datos, más confiable)
  volRate: vol de las 2 últimas 5m vs (vol20avg_5m / 3) ← baseline por período
  RSI 5m para velocity: cambia cada 5m → más señal que RSI 15m live
```

**Propuesta 1m:**
```
Para el bodyBias y CLV: 3 últimas velas 1m cerradas → patrón micro de distribución
  Si las 3 últimas velas 1m son rojas (SHORT) → señal más limpia que 1 sola vela 15m
  Costo: call extra a klines 1m cada 20s → latencia moderada
```

**Cuándo implementar:** después de 20-30 trades con el worker actual.  
Comparar: ¿el midCLV de 15m formándose da señales ruidosas (score alto pero precio sube)?  
Si sí → implementar 5m para CLV. Los datos de `rsiAtSnapshot` en los logs de session ya lo registran.

---

## Archivos clave

| Archivo | Rol |
|---|---|
| `colibri.service.ts` | Orquestador — `workerActiveSymbols`, callbacks, pendingSignal lifecycle |
| `entry-filters/rsi-pattern.filter.ts` | Engine — swing detection, `getCurrentRsiValue()` |
| `forming-candle/forming-candle.worker.ts` | Worker — snapshots, velocity, DEFER_TO_M2 |
| `forming-candle/forming-candle.types.ts` | Tipos — `FormingSnapshot.rsiAtSnapshot`, `onDeferToM2` |

---

*Implementado: 2026-05-31*  
*Próxima iteración: datos 5m en midCLV y volRate del worker (post 20-30 trades)*
