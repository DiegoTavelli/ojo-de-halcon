# Entry Filters — Pipeline de validación pre-entrada

## Estado: ACTIVO

Archivos:
- `scripts/motor/src/colibri/entry-filters/entry-filter.interface.ts` — contrato
- `scripts/motor/src/colibri/entry-filters/entry-filter.service.ts` — orquestador
- `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts` — único filtro activo

---

## Arquitectura — pipeline secuencial

```typescript
// EntryFilterService corre los filtros en orden
// Primer ABORT corta el pipeline — no evalúa los siguientes
for (const filter of this.filters) {
  result = await filter.evaluate(symbol, direction, ctx);
  if (result.tag === 'ABORT') return { pass: false, ... };
}
return { pass: true };
```

**Diseño:** si un filtro lanza excepción, se loguea y se continúa al siguiente (no bloquea la entrada por error técnico). Solo un `tag: 'ABORT'` explícito detiene el pipeline.

---

## Interface IEntryFilter

```typescript
interface IEntryFilter {
  name: string;  // identificador en logs: 'RsiPattern15m'
  evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    ctx?: EntryFilterContext,
  ): Promise<EntryFilterResult>;
}

type EntryFilterResult = {
  pass: boolean;
  tag: 'PASS' | 'ABORT' | 'PENDING';
  reason?: string;
  meta?: RsiPatternMeta;  // datos del swing para el trade log
}
```

---

## RsiPatternFilter — el filtro activo

Es el único filtro activo en producción. Valida la calidad del setup técnico antes de ejecutar.

### Etapas internas (en orden de evaluación)

#### 1. Buffer de precio — warm-up

El filtro mantiene un buffer de las últimas 20 velas 15m cerradas por símbolo, refrescado cada 60s. Permite calcular ATR(14) sin llamar a la API en cada evaluación.

#### 2. Cache RSI 15m — invalidación por vela

El RSI 15m se cachea con TTL de 10 minutos. Dos mecanismos invalidan el cache automáticamente:
- `invalidateRsi1hIfNewCandle()`: detecta cambio de hora UTC → invalida RSI 1h para incluir la vela recién cerrada
- `invalidateRsi15mIfNewCandle()`: detecta cambio de slot 15m (`Math.floor(ms/900_000)`) → invalida RSI 15m

Sin esta invalidación, evalPending podría tomar decisiones con una serie RSI que no incluye el último cierre de vela.

#### 3. Stale check — precio movido desde la señal

```
Si precio_actual está >SL_PCT% adverso desde el precio de señal:
  → ABORT: "stale adverso — SL ya inviable"

Si precio_actual está demasiado favorable (>1.5% SHORT / >0.7% LONG):
  → ABORT: "stale favorable — setup caducó"
```

El stale adverso relajado se activa cuando el RSI pattern está en `PULLBACK_FOUND` (el agotamiento está más confirmado, se puede tolerar un poco más de movimiento en contra).

#### 4. Peak1 extremum gate

```
LONG: si trough1 < 20 → ABORT (capitulación, no scalping)
SHORT: si peak1 > 85 → ABORT (pump extremo, ruido en zona de techo)
```

#### 5. CLV detection en peak1 (SC/BC)

```
CLV = (close - low) / (high - low) × 2 - 1

En peak1 SHORT: CLV > 0.5 → Selling Climax (compradores absorbieron)
  → activa requirePeak2 (necesita segunda confirmación)

En trough1 LONG: CLV < -0.5 → Buying Climax (sellers absorbieron)
  → activa requirePeak2
```

#### 6. Failure swing RSI 15m — el corazón del filtro

Fases del failure swing (detectadas por `rsi-engine.ts`):

```
SHORT:
  PEAK1_FOUND     → RSI 15m > 60 (primera cima RSI)
  PULLBACK_FOUND  → RSI 15m bajó desde peak1 (pivot identificado)
  PEAK2_FOUND     → RSI 15m subió de nuevo pero < peak1 (segunda cima más baja)
  CONFIRMED       → RSI 15m rompió hacia abajo el pivot + gap > 2 pts

LONG (espejo):
  TROUGH1_FOUND / PULLBACK / TROUGH2_FOUND / CONFIRMED
```

Si el pattern no está en `CONFIRMED` o `PEAK2_FOUND` con vol gate → `PENDING` (se re-evalúa en 60s).

**Vol gate en PEAK2:** cuando `requirePeak2` activo, la vela del peak2 debe tener vol ≥ 1.5× promedio. Sin volumen real en el peak2, la divergencia RSI no tiene respaldo de flujo → ABORT.

#### 7. RSI 1h gate — threshold dinámico

Ver [rsi-1h-gate.md](../rsi/rsi-1h-gate.md) para detalle completo.

```
SHORT MAX: sma4h < 52 ? 65 : 60
LONG MIN:  sma4h > 50 ? 35 : 40
LONG direction: rsi1h < sma14 → ABORT (RSI 1h declinando)
```

#### 8. PASS — enrichment del trade log

Si todos los gates pasan, el filtro devuelve `tag: 'PASS'` con metadata del swing:

```typescript
meta: {
  swing,           // fase completa del failure swing
  effectiveScore,  // score total incluyendo adj del SignalContext
  adj: SCORE_ADJ,  // ajuste de score del contexto (+2 si RSI confirma)
  rsi_phase,       // 'PEAK2_FOUND' | 'CONFIRMED'
}
```

Este metadata fluye al trade log para análisis post-hoc.

---

## evalPending — re-evaluación en cola

Cuando el pattern devuelve `PENDING`, la señal entra a la cola y se re-evalúa cada 60s. El filtro corre de nuevo completo en cada ciclo, pero el `effectiveScore` puede subir si el `SignalContextService` detecta condiciones adicionales (oversoldPlateau, chochRecent1h, nearestBullishObDist).

Ver [pending-queue.md](pending-queue.md) para detalles de timeouts y direction flip.

---

## Agregar un filtro nuevo

1. Crear clase que implemente `IEntryFilter`
2. Registrar en el módulo NestJS con `ENTRY_FILTERS_TOKEN`
3. El pipeline lo incluirá automáticamente — orden determinado por el array de inyección

```typescript
// En el módulo:
provide: ENTRY_FILTERS_TOKEN,
useFactory: (rsiFilter, myNewFilter) => [rsiFilter, myNewFilter],
inject: [RsiPatternFilter, MyNewFilter],
```
