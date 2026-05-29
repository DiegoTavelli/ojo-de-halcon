# Pending Queue — Cola de señales en espera

## Propósito

Cuando el filtro aprueba una señal pero el RSI pattern 15m aún no confirmó (PULLBACK_FOUND, PEAK2 pendiente), la señal entra a la cola pending. El motor la re-evalúa cada 60s hasta que el pattern confirma o expira.

Archivo: `scripts/motor/src/colibri/colibri.service.ts` — `evalPending()`

---

## Direction flip — señal contraria mientras hay pending

Implementado: `evalPending()` detecta si la nueva señal es SAME o OPPOSITE direction al pending existente.

```
Señal nueva = misma dirección que pending:
  → Replace siempre (nueva señal ya pasó el filtro = válida)

Señal nueva = dirección opuesta:
  → Mostrar box: 🔄 DIRECTION FLIP EN PENDING
  → Si newScore <= existing.filterScore → ABORT (señal menor no justifica el flip)
  → Si newScore > existing.filterScore → Replace con nueva dirección
```

**Fundamento:** una señal contraria de menor score no justifica cancelar un pending en espera de confirmación. Una señal contraria de mayor score sí — indica que el mercado giró con más convicción.

---

## Timeouts contextuales

El timeout base es 75 minutos. Se extiende según el contexto detectado durante evalPending:

```typescript
const PENDING_MAX_MS       = 75 * 60_000;    // base: 75 min
const PENDING_MAX_MS_PEAK2 = 4 * 60 * 60_000; // requirePeak2: 4h
const PENDING_MAX_MS_LONG  = 3 * 60 * 60_000; // LONG: 3h
const PENDING_HARD_CAP_MS  = 6 * 60 * 60_000; // máximo absoluto: 6h
```

**requirePeak2 activa timeout extendido porque:**
- requirePeak2 = mercado en zona de absorción o estructura 1h bullish → necesita el segundo pico RSI para confirmar agotamiento real
- El segundo pico puede tardar 1-3 horas en formarse
- 75 minutos sería insuficiente y expiraría señales válidas

**LONG timeout extendido porque:**
- Los longs en altcoins mid-cap tienen movimientos más lentos que los shorts
- El pullback puede consolidar 1-2h antes de continuar
- 75 minutos es demasiado estricto para el ritmo del LONG

---

## requirePeak2 — cuándo se activa

RequirePeak2 exige que se complete el ciclo completo del failure swing (Peak1 → Pullback → Peak2) antes de permitir la entrada.

Se activa cuando cualquiera de estos contextos es verdadero:

| Condición | Motivo |
|---|---|
| `oversoldPlateau` | RSI lleva varias velas en zona baja — agotamiento no confirmado |
| `chochRecent1h === BULLISH` | Estructura 1h bullish reciente → short necesita más confirmación |
| `scDetectedFromClv` (CLV > 0.5 en peak1 SHORT) | Selling Climax — compradores absorbieron el sell → esperar peak2 |
| `bcDetectedFromClv` (CLV < -0.5 en trough1 LONG) | Buying Climax — sellers absorbieron el buy → esperar peak2 |

**Vol gate en peak2:** cuando requirePeak2 está activo, el volumen en la vela del peak2 debe ser ≥ 1.5× el promedio de 20 velas. Sin volumen real, la divergencia RSI no tiene respaldo de flujo real → ABORT.

---

## Log del flujo pending

```
⏱ RSI PATTERN PENDING
  NEARUSDT SHORT PULLBACK_FOUND — esperando peak2
  peak1=64.4 pivot=48.3 rsiNow=54.1 — esperando peak2
  requirePeak2=true (chochRecent1h=BULLISH) | rsi1h=56.2 thr=60 ✅ ok
  Timeout extendido: 75min → 240min

🔄 DIRECTION FLIP EN PENDING
  NEARUSDT: pending=SHORT(score=6) nueva=LONG(score=5)
  Score nuevo (5) ≤ pending (6) → ABORT flip
```
