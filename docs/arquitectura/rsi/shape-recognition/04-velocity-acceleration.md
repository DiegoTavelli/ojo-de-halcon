# 04 — Velocidad y Aceleración del RSI (Delta-RSI)

## Por qué importa la velocidad

Dos picos RSI al mismo valor (ej. 58) con la misma trayectoria pueden tener
comportamientos radicalmente distintos según **cómo llegaron** a ese valor:

```
Caso A: RSI cayó de 72 a 58 en 3 velas → velocidad alta → distribución agresiva → buena señal SHORT
Caso B: RSI cayó de 72 a 58 en 12 velas → velocidad baja → distribución lenta → menos confiable
Caso C: RSI subió de 40 a 58 en 4 velas → velocidad alta → recovery fuerte → peligroso para SHORT
```

La velocidad distingue estos casos.

## Fórmulas

### Velocidad simple (delta 1 barra)

```typescript
function rsiDelta(rsiSeries: number[], i: number): number {
  return rsiSeries[i] - rsiSeries[i - 1]; // puntos RSI por vela
}
```

### Velocidad suavizada (slope por regresión lineal)

Más robusta — elimina el ruido de vela a vela:

```typescript
function rsiSlope(rsiSeries: number[], i: number, n: number = 5): number {
  if (i < n - 1) return 0;
  const window = rsiSeries.slice(i - n + 1, i + 1);
  const xMean = (n - 1) / 2;
  const yMean = window.reduce((s, v) => s + v, 0) / n;

  let num = 0, den = 0;
  for (let j = 0; j < n; j++) {
    num += (j - xMean) * (window[j] - yMean);
    den += (j - xMean) ** 2;
  }
  return den > 0 ? num / den : 0;  // puntos RSI por vela
}
```

Con `n=5` en 15m: la slope representa el cambio de RSI por vela, promediado
sobre los últimos 75 minutos. Un valor de -2.0 significa "RSI cae 2 puntos cada
15 minutos" = velocidad alta de caída.

### Aceleración (segunda derivada)

```typescript
function rsiAcceleration(rsiSeries: number[], i: number, n: number = 5): number {
  return rsiSlope(rsiSeries, i, n) - rsiSlope(rsiSeries, i - 1, n);
}
// Positivo → RSI acelerando hacia arriba (o desacelerando hacia abajo)
// Negativo → RSI acelerando hacia abajo (o desacelerando hacia arriba)
```

### Perfil completo de movimiento

```typescript
type MovementPhase = 'RISING_FAST' | 'RISING_SLOW' | 'FALLING_FAST' | 'FALLING_SLOW' | 'FLAT';

interface RsiMovement {
  velocity: number;         // puntos RSI/vela (con signo)
  speed: number;            // |velocity|
  acceleration: number;     // cambio de velocity
  isAccelerating: boolean;
  phase: MovementPhase;
}

function rsiMovementProfile(rsiSeries: number[], i: number, n: number = 5): RsiMovement {
  const velocity = rsiSlope(rsiSeries, i, n);
  const acceleration = rsiAcceleration(rsiSeries, i, n);
  const speed = Math.abs(velocity);

  const phase: MovementPhase =
    speed < 0.3 ? 'FLAT' :
    velocity > 0 && speed > 1.2 ? 'RISING_FAST' :
    velocity > 0 ? 'RISING_SLOW' :
    speed > 1.2 ? 'FALLING_FAST' : 'FALLING_SLOW';

  return {
    velocity,
    speed,
    acceleration,
    isAccelerating: Math.abs(acceleration) > 0.2,
    phase,
  };
}
```

## Umbrales calibrados para RSI 14 en 15m

| Velocidad (puntos/vela) | Interpretación |
|---|---|
| < 0.3 | RSI plano — sin momentum |
| 0.3 – 0.8 | Movimiento lento — distribución gradual |
| 0.8 – 1.5 | Movimiento normal — swing típico |
| > 1.5 | Movimiento rápido — caída/subida agresiva |
| > 2.5 | Flush o short squeeze — evento extremo |

## Cruce del delta por cero = inflexión

El cruce de la velocidad por cero (de negativa a positiva) es exactamente
el momento en que el RSI hace un mínimo local (valley). El Delta-RSI es
el indicador del indicador — su cruce por cero es equivalente a detectar
el pivote ZigZag en tiempo real.

```
RSI velocity cruza 0 de negativo a positivo → RSI acaba de tocar fondo → VALLEY
RSI velocity cruza 0 de positivo a negativo → RSI acaba de tocar techo → PEAK
```

Esto permite **detectar pivotes en tiempo real** (aunque sea 1 vela después),
sin esperar la confirmación retroactiva del ZigZag.

## Aplicación al IC Matrix

### Filtro de velocidad para CIMA

Un pico CIMA (RSI 48-62) que llegó **subiendo rápido** (velocity > 1.0 positivo
en las 3 velas antes del pico) es FROM_BELOW → recovery bounce → penalizar.

Un pico CIMA que llegó **cayendo lento** (velocity negativo, decelerando) es
distribución gradual → FROM_ABOVE → señal válida.

```typescript
function cimaVelocityContext(rsiSeries: number[], peakIdx: number): {
  approachVelocity: number;    // velocidad al llegar al pico (neg = venía bajando)
  dropVelocity: number;        // velocidad después del pico (neg = está bajando)
  isRisingApproach: boolean;   // llegó subiendo (recovery)
  isFallingApproach: boolean;  // llegó bajando (distribución)
} {
  const approachVelocity = rsiSlope(rsiSeries, peakIdx, 3);
  const dropVelocity = peakIdx + 2 < rsiSeries.length
    ? rsiSlope(rsiSeries, peakIdx + 2, 3)
    : 0;

  return {
    approachVelocity,
    dropVelocity,
    isRisingApproach: approachVelocity > 0.5,   // llegó subiendo rápido → sospechoso
    isFallingApproach: approachVelocity < -0.3,  // llegó bajando → distribución
  };
}
```

### Velocidad en M1 (confirmatoria)

La vela M1 (confirmación del drop) debería mostrar velocidad negativa fuerte.
Un M1 con velocidad muy débil (drop lento) es menos confiable que uno con
drop rápido y acelerado.

---

## Delta-RSI como indicador adicional (referencia TradingView)

El indicador "Delta-RSI Oscillator" de `tbtkg` usa regresión polinomial de
orden 2 sobre el RSI con longitud 18, suavizado con EMA de señal 9.

El cruce de Delta-RSI sobre la línea de señal es una señal de entrada/salida.
No está implementado en el IC Matrix actualmente, pero podría ser un score
adicional para el módulo Lupa.
