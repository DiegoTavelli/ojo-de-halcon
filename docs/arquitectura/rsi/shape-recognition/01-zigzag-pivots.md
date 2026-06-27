# 01 — ZigZag: Detección de Picos y Valles en RSI

## Qué es y por qué importa

ZigZag es el algoritmo base para convertir una serie de RSI (números continuos)
en una secuencia discreta de **picos** (máximos locales) y **valles** (mínimos locales).
Sin esto, no hay forma de hablar de "el dibujo del RSI" — solo hay un número cambiando.

El output de ZigZag es el ingrediente de todos los análisis posteriores:
trayectoria, formas, divergencias, secuencias.

## El algoritmo

```typescript
type PivotType = 'PEAK' | 'VALLEY';
interface Pivot { type: PivotType; rsi: number; bar: number; }

function computeZigZagRsi(
  rsiSeries: number[],
  minReversal: number = 4.0,   // RSI points mínimos para registrar un giro
  minBars: number = 3,          // bars mínimos entre pivotes
): Pivot[] {

  const pivots: Pivot[] = [];
  let state: 'UP' | 'DOWN' | 'INIT' = 'INIT';
  let extremeRsi = rsiSeries[0];
  let extremeBar = 0;

  for (let i = 1; i < rsiSeries.length; i++) {
    const rsi = rsiSeries[i];

    if (state === 'INIT') {
      if (rsi > extremeRsi) state = 'UP';
      else if (rsi < extremeRsi) state = 'DOWN';
      extremeRsi = rsi;
      extremeBar = i;
      continue;
    }

    if (state === 'UP') {
      if (rsi > extremeRsi) {
        // Nuevo máximo — actualizar extremo
        extremeRsi = rsi;
        extremeBar = i;
      } else if (rsi < extremeRsi - minReversal && i - extremeBar >= minBars) {
        // Giro a la baja — emitir PEAK
        pivots.push({ type: 'PEAK', rsi: extremeRsi, bar: extremeBar });
        state = 'DOWN';
        extremeRsi = rsi;
        extremeBar = i;
      }
    } else { // DOWN
      if (rsi < extremeRsi) {
        // Nuevo mínimo — actualizar extremo
        extremeRsi = rsi;
        extremeBar = i;
      } else if (rsi > extremeRsi + minReversal && i - extremeBar >= minBars) {
        // Giro al alza — emitir VALLEY
        pivots.push({ type: 'VALLEY', rsi: extremeRsi, bar: extremeBar });
        state = 'UP';
        extremeRsi = rsi;
        extremeBar = i;
      }
    }
  }

  return pivots;
}
```

## Parámetros críticos

### `minReversal` — umbral de ruido
El parámetro más importante. Cuántos puntos de RSI debe revertir para que se registre
un pivote.

| Valor | Efecto |
|---|---|
| < 3 | Demasiado ruido — pivotes en cada pequeña fluctuación |
| **4-5** | **Óptimo para RSI 14 en 15m** — captura swings significativos |
| > 8 | Solo captura movimientos grandes — pierde estructura media |

Para el IC Matrix con RSI 14 en 15m, **recomendado: 4.0 puntos**.

### `minBars` — distancia mínima
Cuántas velas 15m mínimo entre dos pivotes consecutivos.
- Valor 3 = 45 minutos mínimos entre pivotes
- Valor 5 = 75 minutos mínimos

**Recomendado: 3 barras** para captura de estructura intradía.

## Variante con prominencia (más robusta)

La prominencia mide "cuánto se destaca un pico sobre su entorno" — más sofisticado
que el umbral fijo y auto-normalizante:

```typescript
// Un pico tiene prominencia P si para llegar desde el pico hasta cualquier
// otro pico más alto hay que descender al menos P puntos de RSI.
// Equivale a: cuánto cae el RSI hacia los lados antes de superar el pico.

function prominence(rsi: number[], peakIdx: number): number {
  const peakRsi = rsi[peakIdx];
  // Mínimo a la izquierda hasta el siguiente pico más alto
  let leftMin = peakRsi;
  for (let i = peakIdx - 1; i >= 0; i--) {
    leftMin = Math.min(leftMin, rsi[i]);
    if (rsi[i] > peakRsi) break;
  }
  // Mínimo a la derecha hasta el siguiente pico más alto
  let rightMin = peakRsi;
  for (let i = peakIdx + 1; i < rsi.length; i++) {
    rightMin = Math.min(rightMin, rsi[i]);
    if (rsi[i] > peakRsi) break;
  }
  return peakRsi - Math.max(leftMin, rightMin);
}
```

Un `minProminence = 5` filtra picos que no sobresalen más de 5 puntos RSI
sobre sus valles laterales.

## Nota sobre causalidad (real-time vs batch)

**El ZigZag clásico es retroactivo**: no confirma un pico hasta que el precio
ya giró. Esto significa que en tiempo real, el último pivote siempre está
"en progreso" y puede moverse.

Para el IC Matrix esto es **una ventaja, no un problema**: el sistema ya espera
la confirmación del giro (M1 = la vela que confirma que el pico quedó atrás).
M1 es exactamente el momento en que el ZigZag confirmaría el pico anterior.

## Implementación sugerida en el framework

```typescript
// En framework/indicators/zigzag-rsi.ts
export { computeZigZagRsi, Pivot };
```

El output de `computeZigZagRsi` alimenta directamente los módulos de:
- Trayectoria (02)
- Formas (03)
- Secuencias (06)
- Divergencia (05)
