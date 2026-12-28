# 05 — Detección de Divergencia RSI/Precio

## Qué es divergencia

Divergencia = el precio y el RSI se mueven en direcciones contrarias entre
dos pivotes del mismo tipo.

```
Regular Bearish: precio hace higher high, RSI hace lower high → señal SHORT
Regular Bullish: precio hace lower low, RSI hace higher low  → señal LONG
Hidden Bearish:  precio hace lower high, RSI hace higher high → continuación SHORT
Hidden Bullish:  precio hace higher low, RSI hace lower low  → continuación LONG
```

La divergencia es una de las señales de mayor calidad para confirmar que
un pico RSI es distribución genuina (no recovery bounce).

## Algoritmo canónico (de `SpiralDevelopment/RSI-divergence-detector`)

Requiere correr ZigZag **tanto en precio como en RSI** simultáneamente.
Luego se comparan pivotes del mismo tipo (pico con pico, valle con valle).

```typescript
interface PriceRsiPivot {
  type: 'PEAK' | 'VALLEY';
  bar: number;
  price: number;
  rsi: number;
}

type DivergenceType =
  | 'REGULAR_BEARISH'   // precio HH + RSI LH → SHORT
  | 'REGULAR_BULLISH'   // precio LL + RSI HL → LONG
  | 'HIDDEN_BEARISH'    // precio LH + RSI HH → SHORT continuación
  | 'HIDDEN_BULLISH'    // precio HL + RSI LL → LONG continuación
  | 'NONE';

function detectDivergence(
  pivots: PriceRsiPivot[],
  currentBar: number,
  maxLookback: number = 50,
  minBars: number = 5,
): DivergenceType {

  const recent = pivots.filter(p =>
    p.bar >= currentBar - maxLookback && p.bar < currentBar
  );

  const peaks   = recent.filter(p => p.type === 'PEAK');
  const valleys = recent.filter(p => p.type === 'VALLEY');

  // Comparar los dos picos más recientes
  if (peaks.length >= 2) {
    const [p1, p2] = peaks.slice(-2);
    if (p2.bar - p1.bar < minBars) { /* muy cerca, ignorar */ }
    else {
      // Regular Bearish: precio sube, RSI baja
      if (p2.price > p1.price && p2.rsi < p1.rsi - 1) return 'REGULAR_BEARISH';
      // Hidden Bearish: precio baja, RSI sube
      if (p2.price < p1.price && p2.rsi > p1.rsi + 1) return 'HIDDEN_BEARISH';
    }
  }

  // Comparar los dos valles más recientes
  if (valleys.length >= 2) {
    const [v1, v2] = valleys.slice(-2);
    if (v2.bar - v1.bar < minBars) { /* muy cerca, ignorar */ }
    else {
      // Regular Bullish: precio baja, RSI sube
      if (v2.price < v1.price && v2.rsi > v1.rsi + 1) return 'REGULAR_BULLISH';
      // Hidden Bullish: precio sube, RSI baja
      if (v2.price > v1.price && v2.rsi < v1.rsi - 1) return 'HIDDEN_BULLISH';
    }
  }

  return 'NONE';
}
```

## Reglas críticas para no generar señales falsas

### 1. Solo comparar pivotes homólogos
No comparar un pico de RSI con un pico de precio que no son contemporáneos.
Los dos pivotes deben ser del mismo tipo (pico con pico, valle con valle)
y en el mismo período temporal.

### 2. Distancia mínima entre pivotes (minBars)
Pivotes muy cercanos generan ruido. Mínimo 5 barras (75 min en 15m) de
separación entre el primer y segundo pivote de la comparación.

### 3. Distancia máxima (maxLookback)
Una divergencia de 80 barras (20h) es arqueología, no señal. Máximo
recomendado: 50 barras (12.5h en 15m).

### 4. Magnitud mínima de la divergencia
El RSI del segundo pico debe ser al menos 1-2 puntos diferente del primero.
Evita "divergencias" de ruido donde RSI1=62.4 y RSI2=62.1.

## Implementación práctica — Divergencia paralela

Para el IC Matrix, el lugar natural donde detectar divergencia es en el momento
de la señal M1A o CIMA. En ese punto, el "segundo pico" del RSI acaba de
confirmarse (es el pico detectado). El "primer pico" es el pico RSI anterior
en los últimos 50 bars.

```typescript
function hasBearishDivergence(
  priceSeries: number[],
  rsiSeries: number[],
  currentPeakBar: number,       // el pico RSI que acaba de detectar el sistema
  maxLookback: number = 40,
): boolean {

  const currentPeakRsi = rsiSeries[currentPeakBar];
  const currentPeakPrice = priceSeries[currentPeakBar];

  // Buscar el pico RSI anterior en los últimos maxLookback bars
  let prevPeakRsi = -Infinity;
  let prevPeakPrice = -Infinity;
  let prevPeakBar = -1;

  for (let i = currentPeakBar - 5; i >= Math.max(0, currentPeakBar - maxLookback); i--) {
    // Es un máximo local si es mayor que sus vecinos
    if (rsiSeries[i] > rsiSeries[i-1] && rsiSeries[i] > rsiSeries[i+1] && rsiSeries[i] > rsiSeries[i-2]) {
      prevPeakRsi = rsiSeries[i];
      prevPeakPrice = priceSeries[i];
      prevPeakBar = i;
      break;
    }
  }

  if (prevPeakBar === -1) return false;

  // Regular Bearish: precio hace HH pero RSI hace LH
  return currentPeakPrice > prevPeakPrice && currentPeakRsi < prevPeakRsi - 2;
}
```

## Valor para el IC Matrix

La divergencia bearish es el **mejor confirmador posible** de que un pico RSI
es distribución genuina:

- Precio hizo nuevo máximo → compradores todavía activos
- RSI hizo mínimo más bajo → momentum debilitándose
- **Conclusión:** el precio está subiendo "por inercia", no por momentum real → SHORT de alta calidad

Si un pico detectado tiene:
1. Trayectoria FROM_ABOVE ✓
2. Forma M_TOP o DESCENDING_PEAKS ✓
3. Divergencia REGULAR_BEARISH ✓

→ La señal SHORT es de máxima calidad posible.

## Diferencia con lo que ya hace el sistema

El IC Matrix detecta Failure Swing (segundo pico más bajo que el primero en RSI)
pero **no chequea el precio**. La divergencia agrega la dimensión precio:
no solo el RSI hace un lower high, sino que el **precio hace un higher high**.
Eso es el caso de distribución más puro.
