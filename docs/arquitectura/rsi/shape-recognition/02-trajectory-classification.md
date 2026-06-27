# 02 — Clasificación de Trayectoria: ¿De dónde viene el RSI?

## El problema central

El IC Matrix detecta picos RSI en zonas 48-62 (CIMA) o ≥60 (M1A). Pero un pico
en RSI=55 puede significar dos cosas opuestas:

```
Caso A — DISTRIBUTION (SHORT válido):
  RSI venía de 72 → bajó → hizo pico en 55 → sigue bajando
  Trayectoria: FROM_ABOVE (descendiendo desde overbought)

Caso B — RECOVERY BOUNCE (SHORT inválido):
  RSI venía de 35 → rebotó → hizo pico en 55 → puede seguir subiendo
  Trayectoria: FROM_BELOW (ascendiendo desde oversold)
```

El valor RSI=55 es idéntico en ambos casos. La diferencia está en la **trayectoria**.

## Algoritmo 1 — State Machine (recomendado para producción)

Método más eficiente: O(1) por barra, sin lookback, determinístico.

```typescript
type RsiZone = 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL';
type Trajectory = 'FROM_ABOVE' | 'FROM_BELOW' | 'NEUTRAL';

interface TrajectoryState {
  lastExtreme: RsiZone;        // última zona extrema visitada
  barsAgo: number;             // cuántas barras hace que salió de esa zona
  extremeRsiValue: number;     // valor RSI en el momento del cruce
}

function updateTrajectory(
  rsi: number,
  prevRsi: number,
  state: TrajectoryState,
  overboughtThreshold = 65,
  oversoldThreshold = 35,
  maxLookback = 25,            // velas 15m = ~6h de memoria
): Trajectory {

  // Detectar salida de zonas extremas
  if (prevRsi >= overboughtThreshold && rsi < overboughtThreshold) {
    state.lastExtreme = 'OVERBOUGHT';
    state.barsAgo = 0;
    state.extremeRsiValue = prevRsi;
  } else if (prevRsi <= oversoldThreshold && rsi > oversoldThreshold) {
    state.lastExtreme = 'OVERSOLD';
    state.barsAgo = 0;
    state.extremeRsiValue = prevRsi;
  } else {
    state.barsAgo++;
  }

  // Clasificar basado en última zona visitada
  if (state.barsAgo > maxLookback) return 'NEUTRAL';

  if (state.lastExtreme === 'OVERBOUGHT') return 'FROM_ABOVE';
  if (state.lastExtreme === 'OVERSOLD')   return 'FROM_BELOW';
  return 'NEUTRAL';
}
```

**Uso en el IC Matrix:**
```typescript
// Al evaluar un pico SHORT candidato:
const trajectory = updateTrajectory(rsiNow, rsiPrev, trajectoryState);

if (trajectory === 'FROM_BELOW') {
  // RSI viene de oversold — recovery bounce, no distribución
  // → reducir score Lupa o vetar directamente
}
```

## Algoritmo 2 — Position in Recent Range

Complemento rápido sin estado: mira la posición del RSI actual dentro de su
rango reciente.

```typescript
function rsiPositionInRange(
  rsiSeries: number[],
  i: number,
  lookback: number = 20,
): number {
  // Retorna 0.0 (en el mínimo del rango) a 1.0 (en el máximo del rango)
  const window = rsiSeries.slice(Math.max(0, i - lookback), i + 1);
  const min = Math.min(...window);
  const max = Math.max(...window);
  const range = max - min;
  if (range < 3) return 0.5; // RSI plano, sin tendencia

  return (rsiSeries[i] - min) / range;
}

// Interpretación:
// positionInRange < 0.35 → RSI cerca del mínimo reciente → FROM_ABOVE (ya bajó bastante)
// positionInRange > 0.65 → RSI cerca del máximo reciente → FROM_BELOW (sigue subiendo)
// 0.35–0.65 → zona media, ambiguo
```

## Algoritmo 3 — Último pivote ZigZag

Si ya corremos ZigZag (módulo 01), la clasificación es trivial:

```typescript
function trajectoryFromLastPivot(pivots: Pivot[], currentBar: number): Trajectory {
  const recentPivot = [...pivots]
    .filter(p => p.bar < currentBar)
    .sort((a, b) => b.bar - a.bar)[0];

  if (!recentPivot) return 'NEUTRAL';
  return recentPivot.type === 'PEAK' ? 'FROM_ABOVE' : 'FROM_BELOW';
}
```

Si el último pivote fue un PEAK → el RSI viene bajando → FROM_ABOVE.
Si el último pivote fue un VALLEY → el RSI viene subiendo → FROM_BELOW.

## Combinación de los tres métodos

```typescript
function classifyRsiTrajectory(
  rsiSeries: number[],
  i: number,
  pivots: Pivot[],
  state: TrajectoryState,
): { trajectory: Trajectory; confidence: 'HIGH' | 'MEDIUM' | 'LOW' } {

  const sm  = updateTrajectory(rsiSeries[i], rsiSeries[i-1], state);
  const pos = rsiPositionInRange(rsiSeries, i);
  const piv = trajectoryFromLastPivot(pivots, i);

  // Los tres métodos concuerdan → alta confianza
  const posTrajectory = pos < 0.35 ? 'FROM_ABOVE' : pos > 0.65 ? 'FROM_BELOW' : 'NEUTRAL';

  const votes = [sm, piv, posTrajectory].filter(t => t !== 'NEUTRAL');
  const fromAboveVotes = votes.filter(t => t === 'FROM_ABOVE').length;
  const fromBelowVotes = votes.filter(t => t === 'FROM_BELOW').length;

  if (fromAboveVotes > fromBelowVotes) {
    return { trajectory: 'FROM_ABOVE', confidence: fromAboveVotes >= 2 ? 'HIGH' : 'MEDIUM' };
  }
  if (fromBelowVotes > fromAboveVotes) {
    return { trajectory: 'FROM_BELOW', confidence: fromBelowVotes >= 2 ? 'HIGH' : 'MEDIUM' };
  }
  return { trajectory: 'NEUTRAL', confidence: 'LOW' };
}
```

## Calibración para el IC Matrix

| Parámetro | Valor sugerido | Razón |
|---|---|---|
| `overboughtThreshold` | 65 | Umbral M1A SHORT arranca en 60, usamos 65 como "genuinamente overbought" |
| `oversoldThreshold` | 35 | Flush severo = RSI < 35, zona de recuperaciones peligrosas |
| `maxLookback` | 25 velas | 6.25h en 15m — cubre una sesión completa sin memoria excesiva |

## Impacto esperado en CIMA

El backtest de `cima-origin-gate.ts` mostró WR de "vetados" ≈ baseline porque
la condición `min(RSI_last_N_bars) < threshold` es demasiado cruda. La state machine
de trayectoria debería ser más precisa porque:

1. Distingue **cuándo** cruzó la zona extrema, no solo si alguna vez fue baja
2. Tiene memoria temporal limitada (maxLookback) que decae naturalmente
3. Se actualiza barra a barra sin recomputar toda la ventana

Para validar: agregar `trajectory` al featureset de `cima-origin-gate.ts` y comparar
WR de `FROM_BELOW` vs `FROM_ABOVE`. Si la hipótesis es correcta, FROM_BELOW debería
tener WR notablemente menor.
