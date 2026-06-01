# Regime Engine — Choppiness Index

> Estado: diseño — implementar en Fase 2 (después de validar las señales EMA a ciegas)
> El CI es el selector de modo, no la señal. Las señales se validan primero sin él.

---

## Qué es el Choppiness Index

Mide si el mercado está en tendencia o lateralización en las últimas N velas.

```
CI(N) = 100 × log10( Σ ATR_1 / (max_high_N - min_low_N) ) / log10(N)
```

- **CI > 61.8**: mercado lateral (energía dispersa, el precio no va a ningún lado)
- **CI < 38.2**: mercado en tendencia fuerte
- **CI 38.2-61.8**: zona de transición

Para crypto (más volátil que equity): thresholds sugeridos 35/65 (LuxAlgo).

**Período:** CI(14) es el estándar. Para scalping 15m = 3.5 horas de historia.

---

## Cálculo paso a paso

```typescript
function calcChoppinessIndex(klines: Kline[], period = 14): number {
  if (klines.length < period) return 50; // neutral si no hay datos

  const window = klines.slice(-period);

  // Σ ATR(1) para cada vela del período
  const atrSum = window.reduce((sum, c, i) => {
    if (i === 0) return sum;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - window[i-1].close),
      Math.abs(c.low  - window[i-1].close),
    );
    return sum + tr;
  }, 0);

  // Rango total del período
  const highMax = Math.max(...window.map(c => c.high));
  const lowMin  = Math.min(...window.map(c => c.low));
  const totalRange = highMax - lowMin;

  if (totalRange === 0) return 100; // completamente plano

  return 100 * Math.log10(atrSum / totalRange) / Math.log10(period);
}
```

---

## Integración en el sistema dual

### Producción (Fase 2)

```
Cada tick del scanner (cada 1 min por símbolo):

ci = calcCI(klines_15m, period=14)

SI ci > 65:
  → activar BB scanner para este símbolo (modo reversión)
  → suprimir señal EMA si se generaría

SI ci < 35:
  → activar EMA scanner para este símbolo (modo tendencia)
  → suprimir señal BB si se generaría

SI 35 ≤ ci ≤ 65 (transición):
  → mantener el modo que estaba activo (evitar flip-flop)
  → reducir score de cualquier señal generada en -1
```

### Backtesting (Fase 1 — NO se usa)

El backtest inicial corre sin CI. Los dos scanners (BB y EMA) corren independientemente
sobre los mismos datos históricos. Primero vemos si cada uno tiene edge por sí solo.

El CI se agrega en la Fase 2 como análisis: "¿cuántos trades BB habrían sido bloqueados
en CI < 35?" y "¿cuántos trades EMA habrían sido bloqueados en CI > 65?".

---

## Preguntas abiertas

### D1 — ¿Threshold 35/65 o 40/60 para crypto 15m?
No hay backtest específico para crypto 15m con CI. LuxAlgo sugiere 35/65 para activos
volátiles pero no publica los números detrás de esa recomendación. Los thresholds
de Fibonacci (38.2/61.8) son convención, no resultado de optimización.

**Cómo calibrar:** con el backtest, analizar el CI en cada señal generada:
- ¿Los SL_HIT del BB scanner ocurren mayoritar cuando CI < 40?
- ¿Los TP_HIT del EMA scanner ocurren mayoritariamente cuando CI < 40?
Esto determina el threshold empírico correcto para nuestros pares.

### D2 — ¿Período 14 es el correcto para 15m?
CI(14) en 15m = 3.5 horas de historia. Alternativas: CI(10) = 2.5h, CI(20) = 5h.
En scalping, más corto es más reactivo pero más ruidoso.
**Hipótesis:** CI(14) como base, comparar con CI(10) en el análisis post-backtest.

### D3 — ¿Cómo manejar el flip-flop en la transición?
Si CI oscila entre 38 y 42, el modo cambiaría tick a tick generando señales incoherentes.
**Propuesta:** hysteresis — el modo solo cambia si el CI sale de la zona de transición
por ≥ 3 velas consecutivas. Implementación simple, evita el ruido.

---

*Creado: 2026-06-01*
*Implementar en Fase 2 — después de validar señales EMA en backtest*
