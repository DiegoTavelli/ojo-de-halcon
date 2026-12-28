# Cancelación adaptativa — Chop Ratio ATR multitemporal

## Problema que resuelve

El sweep de tolerancia fija mostró que el umbral óptimo de cancelación del trigger CIMA
difiere por símbolo: SOL necesita 2.5pp, NEAR necesita 4.5pp.
El ATR_RSI no discrimina porque el RSI de Wilder está auto-normalizado (0-100) —
los tres símbolos muestran ATR_RSI media ≈ 3.6pp sin importar su volatilidad real.

El mecanismo subyacente es diferente: el RSI fresco oscila durante la ventana del trigger
porque **el precio se mueve en 1m con respecto al movimiento total de la vela 15m**.
Si ese movimiento intra-vela es alto (fragmentado, choppy), el RSI fresco va a oscilar más
y necesitamos más tolerancia antes de cancelar.

---

## La hipótesis

```
chop_ratio = ATR_1m(14) / ATR_15m(14)
```

Este ratio mide cuánto del movimiento 15m ocurre en fragmentos de 1m:

- `chop_ratio` alto → precio se mueve mucho en 1m relativo a la vela 15m
  → movimiento fragmentado, choppy → RSI fresco oscila más → tolerancia mayor
- `chop_ratio` bajo → movimiento limpio, sostenido dentro de la vela
  → RSI fresco se estabiliza rápido → tolerancia menor alcanza

Luego:
```
cancelTolerance = chop_ratio × factor_base
```

El `factor_base` es el parámetro único a calibrar — debería converger entre símbolos
porque el ratio ya absorbió la diferencia de volatilidad.

---

## Base empírica esperada

| Símbolo | Umbral óptimo fijo | ATR_1m / ATR_15m esperado |
|---------|-------------------|--------------------------|
| SOL     | 2.5pp             | más bajo (movimiento sostenido) |
| NEAR    | 4.5pp             | más alto (rebotes intra-vela) |
| PEPE    | 0.5-2.5pp         | variable (meme coin) |

Si el ratio discrimina correctamente, el `factor_base` óptimo debería ser similar
para los tres — esa es la señal de que la abstracción es robusta.

---

## Referencia literaria

- **Multi-timeframe ATR analysis:** "Low daily ATR with high hourly ATR suggests intraday
  volatility within longer-term consolidation" — VT Markets ATR Guide.
  Invertido a nuestro contexto: ATR_1m alto relativo a ATR_15m = choppiness intra-vela.

- **Adaptive ATR expansion filter:** comparar ATR actual con su promedio propio en distintos
  períodos para detectar regímenes. QuantifiedStrategies + TradingView community.

- **Volatility threshold para confirmación:** "when current ATR spikes above threshold, signals
  enough energy — moving with real force rather than choppy noise" — TradersPost ATR Guide.
  Nuestro ratio invierte esto: cuando ATR_1m/ATR_15m es alto, hay más ruido por confirmar.

- **Choppiness + ATR como regime filter:** LuxAlgo Chop Zone + Choppiness Index.
  Mismo principio, aplicado a detectar cuándo el precio fragmenta dentro de la vela.

---

## Implementación en el framework trigger-1m

```typescript
// En sweep-engine.ts o en el test directo:

// Precalcular ATR_1m y ATR_15m para cada señal CIMA
function calcAtr(candles: Candle[], period = 14): number {
  // True Range = max(high-low, |high-prevClose|, |low-prevClose|)
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i-1].c),
      Math.abs(candles[i].l - candles[i-1].c),
    );
    trs.push(tr);
  }
  // Wilder smooth
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

// Para cada señal:
const chopRatio = atr1m / atr15m;
cancelTolerance = chopRatio * factorBase;
```

**Nota:** el `atr1m` se calcula con las velas 1m previas al trigger (no dentro de él).
El `atr15m` ya está disponible en `sig.ctx4h?.atr` — aunque ese es el ATR 4h.
Para rigor: calcular ATR_15m sobre las últimas 14 velas 15m cerradas antes del drop.

---

## Diferencia con ATR_4h que ya usamos

El sistema usa `ATR_4h × 0.2` para SL/TP — captura volatilidad estructural del símbolo.
El `chop_ratio` captura algo diferente: la **textura** del movimiento intra-vela.
Dos símbolos con el mismo ATR_4h pueden tener chop_ratio muy distintos si uno
hace movimientos sostenidos y el otro rebota constantemente.

---

## Próximos pasos

- [ ] Crear `cima-chop-ratio-sweep.ts` en `trigger-1m/tests/`
- [ ] Para cada señal CIMA: calcular ATR_1m (14 velas previas al trigger) y ATR_15m (14 velas)
- [ ] Sweepear `factorBase`: 0.5, 1.0, 1.5, 2.0
- [ ] Validar que el factor óptimo converge entre SOL, PEPE y NEAR
- [ ] Si converge → implementar en producción con un único `CIMA_CHOP_FACTOR` en config
- [ ] Si no converge → investigar si el ratio en % (ATR% = ATR/precio) mejora la discriminación

---

*Creado: 2026-06-28 | Continuación de cancelacion-adaptativa.md*
*Pendiente: validación empírica en backtesting trigger-1m*
