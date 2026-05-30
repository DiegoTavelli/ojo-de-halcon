# Peak1 Quality Engine — Detección de exhaustión en 5m

## Estado: INVESTIGACIÓN — candidato a implementar post-30 trades APT/SUI

---

## El problema actual

El Failure Swing 15m detecta el patrón correcto, pero peak1 solo se evalúa con:
- RSI 15m ≥ 60 (SHORT) o ≤ 40 (LONG)
- Caída ≥ 7 puntos desde el peak
- CLV como gate binario: si CLV > 0.5 en peak1 → requirePeak2

**Lo que no evaluamos en peak1:**
- ¿Hubo volumen real en esa vela? Un peak sin volumen es una pausa, no distribución.
- ¿La mecha de la vela de peak1 confirma rechazo del nivel?
- ¿El CVD en los 5m internos del peak muestra absorción o solo drift?

---

## Dos mejoras identificadas

### Mejora A — Volumen en peak1 (corto plazo, bajo riesgo)

**Evidencia empírica:**
- Literature (Bulkowski, CVD Absorption/Exhaustion): "CVD divergence from price at a known reference level = early exhaustion signal"
- Nuestro propio sistema ya aplica vol >0.8x en peak2. La asimetría no tiene justificación técnica.

**Propuesta:**
```
vol_peak1 < 0.8x baseline → peak1 "débil" → forzar requirePeak2 = true
vol_peak1 > 1.5x baseline → peak1 "fuerte" → bonus +1 score (distribución real)
vol_peak1 entre 0.8x y 1.5x → neutro, sin efecto
```

**Implementación:** usa `peakBufCandle()` ya existente en `rsi-pattern.filter.ts`.
El volumen baseline ya está calculado (20 velas promedio).

**Riesgo:** bajo. No agrega API calls. No cambia el patrón — solo califica el peak.

---

### Mejora B — Motor 5m en paralelo (mediano plazo, mayor impacto)

**Concepto:**
El 15m ve el failure swing completo. El 5m puede ver exhaustión de peak antes de que 15m lo confirme.

```
Timeline típico SHORT:
  15m vela 1: RSI sube → peak1 registrado (RSI=67)
  15m vela 2: RSI baja → PULLBACK_FOUND (caída 7pts)
  15m vela 3+: RSI sube → PEAK2_FOUND o falla

  5m resolución:
  Minuto 0-5:   3 velas 5m forman el peak
  Minuto 5-10:  CVD empieza a divergir (precio igual, flujo vendedor)
  Minuto 10-15: RSI 5m ya muestra failure swing propio
  → entrada 5-10 minutos antes que el 15m confirme
```

**Señales del motor 5m que indican exhaustión en peak1:**

1. **CVD divergence 5m:** precio hace nuevo local-high pero CVD hace lower-high en 5m
   → compradores están pagando precios más altos pero con menos volumen agresivo

2. **RSI failure swing 5m propio:** peak1_5m (RSI>60) + caída + peak2_5m < peak1_5m
   → el mismo patrón en timeframe inferior confirma que el peak 15m es el techo

3. **CLV 5m en peak zone:** si las últimas 2-3 velas 5m del peak tienen CLV < 0 (close en parte baja del rango) → a pesar de estar en zona alta de precio, los cierres son débiles → distribución sin fuerza

4. **Vela de absorción 5m:** volumen muy alto + rango chico (precio no avanza con el volumen)
   → smart money absorbiendo la compra de retailers = señal clásica de techo

**Evidencia externa:**
- [The Kingfisher Candle Exhaustion + CVD](https://docs.thekingfisher.io/tools/candle-exhaustion-indicator-and-cvd): "Intraday exhaustion shows up when CVD surges late in a push but price stops gaining ground"
- [CVD Absorption/Exhaustion (TradingView)](https://www.tradingview.com/script/E2C4jV4E-CVD-Absorption-Exhaustion-Indicator/): detecta cuando precio-high ≠ CVD-high
- Multi-TF RSI: "una señal en 5m que confirma la señal del 15m es más confiable que una sola TF"

---

## Arquitectura propuesta — Motor 5m

```
ColibriScanner (existente)
  └─ detecta BB touch 15m → dispara ColibriService

ColibriService (nuevo hook en peak1)
  ├─ rsiPattern.filter.ts: peak1 detectado → emit PEAK1_DETECTED
  └─ Peak1QualityEngine (nuevo módulo)
       ├─ lee últimas 6 velas 5m (= últimas 30 minutos)
       ├─ calcula: cvd_5m_divergence, rsi_5m_failure, clv_5m_close, absorption_candle
       └─ retorna: peak1Score (0-4) + requirePeak2 override
```

**Reglas de output:**

| peak1Score | Acción |
|---|---|
| 0-1 | `requirePeak2 = true` forzado — peak débil, esperar confirmación |
| 2 | neutro — respetar lógica actual |
| 3-4 | `+1 score global` + `requirePeak2 = false` si vol también ok |

---

## Comparación con lo que tenemos

| Aspecto | Actual | Con Peak1 Quality Engine |
|---|---|---|
| Volumen en peak1 | No evaluado | vol < 0.8x → requirePeak2 |
| CVD en peak | Solo en 1m post-entrada | CVD 5m en el peak mismo |
| Timeframe inferior | No existe | 5m corre en paralelo |
| Detección anticipada | Fallback vela virtual 1m (entry) | Peak1 anticipado en 5m |
| Costo API | — | +6 velas 5m (mínimo) |

---

## Relación con mecanismos existentes

- **sc-bc.detector.ts:** detecta capitulación en las últimas 2 velas. El motor 5m complementa esto mirando la zona del PEAK en vez del momento actual.
- **pressure-1m.service.ts:** actúa post-entrada. El motor 5m actúa pre-entrada (calidad del peak).
- **peakBufCandle():** ya trackea la vela exacta del peak1/peak2 en el buffer. Es el punto de entrada natural para agregar el análisis 5m.

---

## Plan de implementación

### Fase 0 — Inmediata (Mejora A)
Agregar vol_peak1 a `rsi-pattern.filter.ts`:
- `< 0.8x` → `requirePeak2 = true`
- `> 1.5x` → `score += 1`
Sin nueva data, sin nuevo módulo.

### Fase 1 — Post-30 trades SUI/APT
Construir `peak1-quality.engine.ts`:
- Input: symbol + timestamp del peak1 + buffer de velas
- Calcula CVD 5m + CLV 5m + absorción
- Retorna peak1Score

### Fase 2 — Validación
Backtest del motor 5m sobre los mismos 365d:
- Medir: ¿cuántos SL_HIT tenían peak1Score < 2?
- Medir: ¿cuántos TP_HIT tenían peak1Score ≥ 3?
- Si la correlación es >60%: implementar en producción

---

## Fuentes

- [The Kingfisher — Candle Exhaustion + CVD](https://docs.thekingfisher.io/tools/candle-exhaustion-indicator-and-cvd)
- [CVD Absorption/Exhaustion Indicator — TradingView](https://www.tradingview.com/script/E2C4jV4E-CVD-Absorption-Exhaustion-Indicator/)
- [Cumulative Volume Delta — Bookmap Guide](https://bookmap.com/blog/how-cumulative-volume-delta-transform-your-trading-strategy)
- [Exhaustion Candle Indicator — TradingView](https://www.tradingview.com/script/lAOQaRnm-Exhaustion-Candle-Indicator-ECI/)
- [Multi-TF RSI Scalping — Coinrule](https://help.coinrule.com/articles/575260-multi-time-frame-rsi-scalping)
- [Bulkowski on Failure Swings](https://thepatternsite.com/failswing.html)
