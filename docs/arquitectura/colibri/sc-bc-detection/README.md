# SC/BC Detection — Detección de velas de capitalización en 15m

## Estado: IMPLEMENTADO EN PRODUCCIÓN (2026-05-29)

Validado en: NEAR (75.6%), SUI (67.4%), APT (64.5%) — ver [backtest-resultados.md](backtest-resultados.md)

---

## Concepto

Una vela de **Selling Climax (SC)** o **Buying Climax (BC)** en 15m es un evento
de capitalización violenta donde el mercado intenta moverse en una dirección pero
los participantes del otro lado absorben todo el flujo y el precio revierte dentro
de la misma vela.

```
Selling Climax (SC) — setup LONG:
  Precio cae violentamente → los compradores absorben todo → precio cierra
  cerca del máximo de la vela a pesar del spike bajista

  CLV > 0.5  (cerró en la mitad superior tras el spike abajo)
  vol > 3x baseline (evento de alta participación, no ruido)
  range > 1.5× ATR (movimiento extremo, no vela normal)

Buying Climax (BC) — setup SHORT:
  Precio sube violentamente → los vendedores absorben todo → precio cierra
  cerca del mínimo de la vela a pesar del spike alcista

  CLV < -0.5 (cerró en la mitad inferior tras el spike arriba)
  vol > 3x baseline
  range > 1.5× ATR
```

**Evidencia visual:** AVAXUSDT 15m 2026-05-29 11:15
  - Spike de -6.7% con recovery completo en la misma vela
  - CLV ≈ +0.56, vol muy elevado
  - RSI 1h bajó a 30 por el evento — pero NO era un downtrend estructural

---

## El problema que resuelve

Actualmente el RSI 1h gate bloquea LONGs cuando RSI 1h < 35-40.
Un SC puede llevar el RSI 1h a 25-30 en minutos — no porque haya downtrend,
sino porque el evento fue puntual.

El gate no distingue entre:
- RSI 1h = 30 porque lleva 3 días bajando (downtrend real) → vetar correcto
- RSI 1h = 30 porque hubo un SC violento hace 2 velas (capitalización) → vetar incorrecto

La detección de SC/BC provee el contexto que falta: "este RSI bajo es consecuencia
de un evento, no de una tendencia".

---

## Diseño del mecanismo

### Ventana de detección
Vela actual (señal BB) + 2 velas anteriores en 15m.

```
Razón: el SC suele ser la vela PREVIA a la señal BB.
El precio baja y recupera (SC) → la siguiente vela toca la banda inferior (señal).
Buscar solo en la vela actual perdería la mayoría de los casos.
```

### Criterios de detección

```typescript
// SC (Selling Climax) → habilita excepción para LONG
const isSC = (candle) =>
  clv(candle) > 0.5              // cerró en la mitad superior
  && candle.volume > 3 * baseline // vol ≥ 3× promedio 20 velas
  && (candle.high - candle.low) > 1.5 * atr14; // range extremo

// BC (Buying Climax) → habilita excepción para SHORT
const isBC = (candle) =>
  clv(candle) < -0.5
  && candle.volume > 3 * baseline
  && (candle.high - candle.low) > 1.5 * atr14;
```

### Efecto sobre el RSI 1h gate

```typescript
const scBcDetected = direction === 'LONG'
  ? recentCandles.some(isSC)
  : recentCandles.some(isBC);

// Con SC/BC → relajar threshold RSI 1h a 25 (en lugar de 35-40)
// Sin SC/BC → threshold normal dinámico (35 o 40)
const dynamicLongMin = scBcDetected ? 25
  : rsi1hSma4Long > 50 ? 35
  : RSI_1H_LONG_MIN;
```

**No modifica el score.** Actúa solo como contexto del gate RSI 1h.

### Compatibilidad con el stale check

Los SC/BC generan velas muy rápidas. El stale check existente es compatible:
- **Stale adverso** (precio bajó más): no aplica — post-SC el precio sube
- **Stale favorable** (precio ya subió demasiado): sí aplica y es correcto.
  Si el precio ya recuperó 2% antes de procesar la señal → el setup caducó → ABORT correcto.

---

## Ubicación del código

```
scripts/motor/src/colibri/entry-filters/
  climax/
    sc-bc.detector.ts     ← detección y tipos (stub, pendiente de implementación)
```

**Diseño de integración:** NO se agrega a `rsi-pattern.filter.ts` (ya es demasiado grande).
Se importa desde `climax/sc-bc.detector.ts` y se llama puntualmente en el gate RSI 1h.

Ver: [sc-bc.detector.ts](../../../../scripts/motor/src/colibri/entry-filters/climax/sc-bc.detector.ts)

---

## Validación pendiente — backtest

Script: `scripts/backtesting/pilar2-direccional/colibri/sc-bc-recovery-v1-2026-05.cjs`

**Pregunta central:** dado un SC/BC en 15m, ¿con qué probabilidad el precio
se mueve ≥1% a favor en las próximas 1-5 velas 15m?

**Condición de viabilidad:** SC+RSI1h<30 debe tener WR ≥ 65% en próximas 3 velas
para justificar relajar el gate de RSI 1h.

Ver resultados: [backtest-resultados.md](backtest-resultados.md) ← a completar

---

## Notas de diseño — midcaps

El sistema Colibrí apunta a escalar hacia midcaps con volatilidad limpia.
Las SC/BC son más frecuentes y más nítidas en midcaps que en largecaps porque:
- Menor liquidez → eventos de absorción más visibles
- Movimientos más bruscos → CLV más extremo
- Mejor discriminación entre SC genuino y ruido

Candidatos midcap para futura expansión del sistema:
→ Ver [midcap-candidatos.md](midcap-candidatos.md)
