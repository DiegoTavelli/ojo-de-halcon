# Capa 4 — IcMatrixTriggerService (Motor 1m)

> Diseño: 2026-06-05. En producción desde 2026-06. Última actualización: 2026-06-28.
> Investigación gates: [`trigger-1m/`](trigger-1m/README.md)

---

## Propósito

Motor de precisión de entrada a 1 minuto. Recibe de FailureSwingEntryService (Capa 2/3)
el contexto del pico M1 aprobado por Lupa y opera tick a tick para encontrar el momento
exacto de entrada dentro de la ventana de esa vela 15m.

**Lo que el Trigger NO hace:**
- No monitorea capas superiores — la invalidación le llega en cascada
- No ejecuta órdenes — reporta a `EntryExecutorService → IcMatrixExecutorService`
- No evalúa contexto 4h/1h — eso es Capas 0-1

---

## Contexto que recibe del padre

```typescript
interface TriggerContext {
  signal: IcSignal;
  m1Rsi: number;        // RSI del pico M1
  m1High: number;       // HIGH (SHORT) o LOW (LONG) de la vela M1 — SL estructural
  m1Price: number;      // Precio de cierre de la vela M1
  m1Ts: number;         // Timestamp (ms) de la vela M1 — anchor para gates históricos
  lupaScore: number;    // Score Lupa (4-8)
  lupaCapitalRatio: number;
  slDistAbs: number;    // SL pre-calculado con ATR 4h
  invalidationLevel?: number;   // Solo en path WATCHING_FRESH_DROP (M1A) — el pico RSI
  cimaPivotRsi?: number;        // RSI al cierre de la vela drop (m1Idx+1). Solo CIMA.
  cimaCancelTolerance?: number; // pp sobre el pivot → CANCELLED. Default 2.5
  cimaEntryBuffer?: number;     // pp bajo el pivot → ENTER. Default 0.5
}
```

`m1Ts` es el campo clave para los gates estructurales: todos los checks históricos
arrancan desde ese timestamp, no desde el inicio del Trigger.

---

## Ciclo de vida

### Activación

Lanzado por `FailureSwingEntryService` desde dos paths:

- **M1A** (WATCHING_FRESH_DROP): cuando freshDrop ≥ 5pp en la vela abierta
- **CIMA** (WAITING_M1_CONFIRMATION): al confirmar que RSI sigue declinando

### Tiempo de vida

Tiempo restante hasta el cierre de la vela 15m en curso. Floor de 60s para evitar
activaciones simbólicas. Al cerrar la vela → TIMEOUT → devuelve control a FailureSwing.

### Desactivación

**Desde arriba (cascada):** `EntryExecutorService.invalidate()` → `stopTracking(symbol)`

**Desde adentro (auto):** uno de los gates de validación, o score ≥ 5 → entrada.

---

## Gates de validación — orden de ejecución

Cada tick evalúa los gates en este orden. El primero que dispara termina el tick.

### 1. TIMEOUT
Vela 15m cerró. Devuelve control a FailureSwing → WAITING_M1.

### 2. FRESH_RECOVERED (solo M1A)
RSI fresco (vela 15m abierta) subió sobre `invalidationLevel` (peakRsi - 4.5).
→ Devuelve control a WATCHING_FRESH_DROP (no WAITING_M1 — el pico M1 sigue vigente).

### 3. M1_INVALIDATED (RSI duro)
RSI 15m cerrado > m1Rsi + 1 (SHORT) / < m1Rsi - 1 (LONG).
El momentum del pico original se anuló. → WAITING_M1 (reset completo).

### 4. PRICE_BREACH_M1H — gate estructural de precio

Detecta si el precio tocó el nivel estructural del pico M1 (m1High) en cualquier
vela cerrada desde m1Ts. Un único wick en una vela no dispara — evita falsos positivos.

**Criterio de breach:**
```
CLOSE >= m1High en ≥ 1 vela cerrada desde m1Ts   → breach definitivo
HIGH  >= m1High en ≥ 2 velas cerradas desde m1Ts  → breach sostenido
HIGH  >= m1High en la vela abierta actual          → breach en curso
```

Si cualquiera se cumple → **Option B**: soft reset con barrera RSI.

**Caso validado (2026-06-20 — SEIUSDT):**
- M1 pico a las 04:00 UTC, m1High = 0.05430
- Velas 05:00-05:15 y 05:15-05:30 ambas con HIGH > 0.05430
- Gate hubiera disparado antes de la entrada a las 05:34 → trade vetado ✓

### 5. CHOCH_INVALIDATION — gate estructural SMC

Corre `calcSmc(closedCandles15m, 50, 5)` sobre las velas cerradas y verifica si
el último CHoCH detectado es contrario a la dirección del trade y ocurrió después de m1Ts.

```typescript
const smc = calcSmc(closedCandles15m, 50, 5);
const chochInvalidation =
  smc.lastChoch !== null &&
  smc.lastChoch.time >= ctx.m1Ts &&
  (direction === 'SHORT'
    ? smc.lastChoch.bias === 'BULLISH'
    : smc.lastChoch.bias === 'BEARISH');
```

Un CHoCH BULLISH para SHORT significa que la estructura interna 15m cambió de carácter
y el precio rompió un swing high relevante — la tesis bajista está estructuralmente rota.

Si dispara → **Option B**: soft reset con barrera RSI. Log: `CHOCH_INVALIDATION`.

**Caso validado (2026-06-20 — RUNEUSDT):**
- M1 pico SHORT, señal 05:00 UTC
- Vela 05:00-05:15 cerró a 0.3954, rompiendo internal pivot high 0.3928
- SMC detectó CHoCH BULLISH @ 05:00 UTC, posterior a m1Ts ✓
- Gate hubiera vetado antes de la entrada a las 05:35 ✓

### 6. CIMA_GATE (solo mecanismo CIMA)

Activo cuando `lupaMechanism === 'CIMA'` y `cimaPivotRsi` está definido.
Evalúa el RSI fresco contra el pivot (RSI al cierre de la vela drop) con dos umbrales:

```
pivotRsi = RSI de la vela m1Idx+1 (el drop ≥5pp ya confirmado en 15m cerrado)

CANCELLED: RSI_fresco > pivotRsi + 2.5pp  → señal recuperó sobre el pivot → invalidada
WAIT:      entre los dos umbrales          → esperar siguiente tick
ENTER:     RSI_fresco ≤ pivotRsi - 0.5pp  → decline confirmado con buffer
```

Implementado como `checkCimaGate()` pura exportada desde `ic-matrix-trigger.service.ts`.
Log al cancelar: `CIMA_RSI_RECOVERED`.

**Validado en 49 símbolos (90 días OOS):** 38✓ / 3~ / 8✗ → 78% de símbolos mejoran.
Delta WR promedio: **+10.3pp**. Parámetros: cancelTol=2.5pp, entryBuf=0.5pp.
→ Documentación completa: [`trigger-1m/cima-gate.md`](trigger-1m/cima-gate.md)

### 7. BTC Momentum Gate (solo SHORT)
Si BTC está en impulso alcista sostenido → bloquea el tick (no veta, espera).

---

## Option B — Soft reset con barrera RSI

Cuando PRICE_BREACH_M1H o CHOCH_INVALIDATION disparan, el sistema NO mata la ventana.
En cambio hace un soft reset que exige mayor convicción en el próximo setup:

```
onTriggerPriceBreach(symbol, m1Rsi)
  → EntryExecutor.onTriggerPriceBreach
  → FailureSwing.resumeFromWithBarrier('WAITING_M1', barrierRsi = m1Rsi)
      → state.lastEvaluatedPeakRsi = m1Rsi   ← barrera
      → resumeFrom('WAITING_M1')              ← reset completo (m1Ts=0, m1High=0...)
```

**Efecto:** el próximo M1A o CIMA debe tener RSI más extremo que el pico fallido.
Si el mercado genuinamente distribuye → RSI sube más → nueva señal más fuerte → entrada.
Si el mercado invierte → RSI nunca supera la barrera → no entra nunca. ✓

---

## Scoring 1m

Score total = Bloque A (estático, herencia Lupa) + Bloque B (dinámico, microestructura).

### Bloque A — herencia Lupa

| Lupa score | Puntos |
|---|---|
| 4-5 | +2 |
| 6-7 | +3 |
| 8   | +4 |
| capitalRatio = 1.0 | +1 adicional |

Rango: 2-5 pts.

### Bloque B — microestructura 1m

| Métrica | Condición | Puntos |
|---|---|---|
| OB sostenido | obHistory (8 ticks): promedio ≥ 0.65 | +1 |
| Volumen | vol1m ≥ 1.2× vol20_avg | +1 |
| CLV | < -0.3 (SHORT) / > +0.3 (LONG) | +1 |
| Momentum RSI 1m | RSI1m declina en rango 55-75 | +1 |

Rango: 0-4 pts. Umbral de entrada: **total ≥ 5**.

---

## Persistencia y trazabilidad

| Dato | Dónde vive |
|---|---|
| m1High, m1Ts, m1Rsi | SwingState → pending.json (via getSwingState) |
| Trigger activo (scores, rsi1m) | trigger-state.json (snapshot cada 5s) |
| PRICE_BREACH_M1H | pm2 logs (logTriggerReturn) |
| CHOCH_INVALIDATION | pm2 logs con bias + precio + timestamp del CHoCH |
| Option B (soft reset) | pm2 logs — NO escribe en trade JSON (no es trade cerrado) |
| Entrada ejecutada | trade JSON diario + matrix-history |

**Restart del motor:** si el motor reinicia con Trigger activo, el Trigger se pierde
(es efímero). FailureSwing restaura desde pending.json con el SwingState completo
(incluye m1Ts) y re-evalúa desde WAITING_M1 o WATCHING_FRESH_DROP según la fase guardada.

---

## Flujo completo de un tick

```
setInterval(1_000ms):
  1. TIMEOUT check → devuelve control (TIMEOUT)
  2. Fetch velas 1m (25) + velas 15m (100)
  3. Calcular rsi1m, clv, obRatio, vol1m
  4. FRESH_RECOVERED check (si invalidationLevel presente — M1A)
  5. M1_INVALIDATED check (RSI 15m cerrado)
  6. PRICE_BREACH_M1H check (lookback desde m1Ts)
  7. CHOCH_INVALIDATION check (SMC desde m1Ts)
  8. CIMA_GATE check (si lupaMechanism=CIMA y cimaPivotRsi definido)
  9. BTC Momentum Gate (solo SHORT)
 10. Score = BlockA + BlockB
 11. Si score ≥ 5 → entrada
     Si timeout inminente → esperar
     Else → próximo tick
```
