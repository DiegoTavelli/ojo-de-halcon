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

## Calidad del Peak — cuándo PEAK1 es suficiente vs cuándo se necesita PEAK2

El patrón failure swing detecta el agotamiento técnico del RSI. Pero hay dos tipos
de "pico RSI" con probabilidades de reversión muy distintas.

### Peak de distribución (PEAK1 suficiente)

```
Condiciones:
  vol_entry > 1.5x (vendedores entrando con convicción)
  ATR 1h contracting (volatilidad estable — régimen de mean-reversion)
  chochRecent1h BEARISH o null (sin estructura alcista reciente en 1h)
  precio > VWAP (precio en zona "cara" vs fair value)
  funding > 0.01% o subiendo (mercado en greed)

Interpretación: el peak es distribución real — smart money vendiendo.
El PULLBACK_FOUND es señal válida de entrada SHORT.
```

### Peak de pausa en recuperación (PEAK2 requerido)

```
Condiciones:
  vol_entry < 1.5x (sin vendedores — pausa, no distribución)
  oversoldPlateau.detected = true (RSI 1h estuvo en zona baja — recovery mode)
  chochRecent1h BULLISH (estructura 1h cambió a alcista — el HT domina)
  ATR 1h expanding (post-dump, volatilidad alta — régimen inestable)
  precio < VWAP (precio aún buscando recuperar fair value)
  funding < 0.005% (post-washout — mercado no en greed)

Interpretación: el peak es una pausa en el rebote alcista.
PEAK1 = llegada tardía al primer movimiento bajista, que ya ocurrió parcialmente.
PEAK2 con divergencia RSI (precio igual o más alto, RSI más bajo) = distribución confirmada.
```

### Caso 2026-05-28 — ejemplo de aplicación

```
SOL SHORT: vol_entry=0.86x  rsi_1h=56.9 subiendo  chochRecent1h=BULLISH
           funding=0.0029 (post-washout)  oversoldPlateau=probable
→ 5 indicadores de "peak de pausa", 0 de "peak de distribución"
→ PEAK2 hubiera sido el estándar correcto, no PEAK1
→ El sistema entró con PULLBACK_FOUND — técnicamente correcto, contextualmente débil
```

### Umbral de volumen — literatura vs intuición

```
Literatura RVOL (múltiples fuentes):
  < 1.0x = sin convicción (señal muy débil)
  1.0–1.5x = normal (señal ambigua)
  > 1.5x = elevado — threshold estándar para confirmación de señal
  > 3.0x = climático — distribución/reversión probable

Nuestro umbral intuido: 1.2x → NO tiene base en literatura.
Umbral correcto: 1.5x (respaldado por múltiples estudios de RVOL).
```

→ Ver contexto completo de régimen: [contexto-de-entrada.md](../contexto-de-entrada.md)

---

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
