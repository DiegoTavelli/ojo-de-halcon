# RSI Failure Swing — Patrón Wilder

## Estado actual: IMPLEMENTADO en 15m

Archivo: `scripts/motor/src/rsi/rsi-engine.ts` + `rsi.service.ts`
Trigger principal de entrada en Colibrí.

## Definición

El Failure Swing es el patrón de confirmación de reversión de Wilder.
No depende del precio — es una señal pura del RSI.

### Failure Swing BAJISTA (señal SHORT)

```
RSI sube a Peak1 (zona alta)
→ RSI baja a Trough (pullback)
→ RSI sube a Peak2 < Peak1 (no logra superar el pico anterior)
→ RSI rompe por debajo del Trough (pivot break)
   ← SEÑAL aquí
```

Lógica: el RSI no pudo hacer nuevo máximo → la presión compradora se agotó.

### Failure Swing ALCISTA (señal LONG)

```
RSI baja a Trough1 (zona baja)
→ RSI sube a Peak (rebote)
→ RSI baja a Trough2 > Trough1 (no logra superar el mínimo anterior)
→ RSI rompe por encima del Peak (pivot break)
   ← SEÑAL aquí
```

Lógica: el RSI no pudo hacer nuevo mínimo → la presión vendedora se agotó.

## Parámetros actuales (15m)

```typescript
// rsi-engine.ts
minPivotDrop: 7    // caída mínima entre Peak1 y Trough (era 5, ajustado 2026-05)
minRebound: 5      // rebote mínimo entre Trough y Peak2 (era 3, ajustado 2026-05)
CONFIRM_GAP: 2.0   // RSI debe romper el pivot por ≥2 puntos, no solo tocarlo
```

```typescript
// rsi.service.ts
lookback: 12       // velas hacia atrás para buscar el patrón (era 20, ajustado 2026-05)
```

**Motivo del ajuste:** valores más estrictos validados contra investigación de cripto
(2022-2026 BTC/altcoins). Reducir lookback a 12 filtra patrones "antiguos" de baja relevancia.

## Límites de zona

```typescript
TROUGH1_FLOOR_LONG = 20   // Trough1 < 20 = capitulación, no scalping → RECHAZAR
PEAK1_CEIL_SHORT = 85     // Peak1 > 85 = RSI extremo, patrón poco confiable → RECHAZAR
```

**TROUGH1_FLOOR_LONG = 20:**
Si el RSI 15m cayó a 20 o menos, el precio está en caída libre (capitulación).
El failure swing en ese contexto no indica reversión de scalping — indica fondo de ciclo.
Colibrí no es para ese contexto.

**PEAK1_CEIL_SHORT:**
RSI 15m > 85 es sobrecompra extrema. El patrón failure swing en esa zona tiene mayor ruido
porque los spikes de RSI muy altos son más inestables.

## Uso en 1h — pendiente de investigar

El Failure Swing en 1h no está implementado como trigger, pero tiene uso potencial
como **confirmación de sesgo HTF** antes de evaluar el gate de valor.

→ Ver: [rsi-direction-signal.md](rsi-direction-signal.md)

## Relación con el gate 1h

El failure swing 15m es el **trigger** (señal de entrada).
El gate 1h es el **contexto** (¿el HTF permite esta dirección?).

```
Flujo:
  1. Scanner detecta BB touch en 15m
  2. Gate RSI 1h valora = 40-60?  →  NO = veto inmediato
  3. ¿Failure swing 15m confirmado?  →  NO = PENDING, esperando
  4. Si ambos pasan → entrada
```
