# Preguntas Abiertas e Hipótesis a Validar

**Estado**: Post-investigación primera ronda. Estas preguntas guían la próxima iteración de investigación o backtest.

---

## Preguntas Resueltas por la Investigación ✅

### ¿Los 6 patrones tienen base en literatura?
**SÍ** — todos tienen equivalente exacto en VSA, Wyckoff o japonés.
Ver [patron-map.md](patron-map.md).

### ¿Hay win rates documentados?
**SÍ** para Patrón B y C:
- Upthrust/UTAD (Wyckoff): 65-70%
- Bearish Engulfing: 65-75%
- Evening Star: 72%

Para Patrón A, D, E, F los win rates aislados no están publicados — son señales de contexto, no de entrada.

### ¿El CLV que usamos está bien definido?
**SÍ** — nuestra fórmula CLV = (close-low)/(high-low)×2-1 es equivalente exacta al "close_position" de VSA.
Conversión: CLV = close_position×2 - 1

### ¿Hay contradicción en el Buying Climax?
**SÍ, y está resuelta** — ver [vsa-framework.md](vsa-framework.md).
- Close alto (CLV > 0.40) + vol climax = Stopping Volume (puede continuar)
- Close medio (CLV entre -0.40 y +0.40) + vol climax = Buying Climax real (distribución)
Nuestro sistema usa CLV > 0.50 para `requirePeak2` — correcto pero podría afinar el rango.

---

## Preguntas Abiertas 🔍

### 1. ¿Los ratios propuestos (rango 0.8-1.3x, cobertura ≥ 70%) son los óptimos?
**Hipótesis**: Son razonables pero no están validados empíricamente para AVAX 15m.
**Para resolver**: Backtest de 60 días etiquetando manualmente cada techo de AVAX.
**Prioridad**: Media.

### 2. ¿Los patrones son estables cross-par (SOL, NEAR, LINK, APT)?
**Hipótesis**: Los ratios de rango necesitan ajuste por par según volatilidad.
AVAX es más volátil que ADA/SOL → spike_ratio > 2.5x puede ser normal en AVAX pero extremo en ADA.
**Para resolver**: Calcular ATR promedio por par y normalizar los ratios.
**Prioridad**: Alta para implementación futura.

### 3. ¿El volumen de futuros perpetuos es confiable para VSA?
**Problema conocido**: Vol en futuros incluye liquidaciones forzadas.
**Hipótesis**: Vol de liquidaciones infla artificialmente el "vol climax" → falsos BC.
**Mitigación propuesta**: Comparar vol ratio con vol ratio del mismo momento en spot (ya tenemos `BinanceCustomMultiExchangeSpot`).
**Prioridad**: Alta antes de implementar.

### 4. ¿El Evening Star (3 velas) funciona en 15m crypto?
**Lo que sabemos**: 72% win rate documentado, pero estudios son sobre 1h+.
**Hipótesis**: En 15m el ruido es mayor → el Evening Star puede tener WR más bajo (~60-65%).
**Para resolver**: Backtest sobre datos históricos 15m.
**Prioridad**: Media.

### 5. ¿La vela de lucha (Patrón D) es distinguible de re-accumulation?
**Problema**: Una vela con cuerpo pequeño y rango amplio puede ser:
- a) LPSY (último rebote débil antes de caída) → entrar SHORT
- b) Spring/re-accumulation (absorción bullish) → NO entrar, puede romper arriba

**Hipótesis**: La distinción requiere contexto de volumen:
- Si vol de la lucha es BAJO: No Demand → señal débil, esperar
- Si vol de la lucha es ALTO: absorción activa de vendedores → bearish

**Para resolver**: Investigar "LPSY vs Spring" en literatura Wyckoff. Backtest en los casos de imagen 6 y 7.
**Prioridad**: Alta — es el patrón más ambiguo.

### 6. ¿Cuántas velas previas consecutivas definen un "momentum previo" confiable?
**Contexto**: Patrón F (spike) fue precedido por 4-5 velas verdes consecutivas en imagen 8.
**Hipótesis**: El threshold es 3+ velas consecutivas.
**Para resolver**: Backtest simple: contar velas previas antes de cada BC conocido.
**Prioridad**: Baja.

### 7. ¿Los patrones son simétricos para LONG?
**Hipótesis**: Sí en teoría, pero con ajustes:
- En crypto, las caídas son más rápidas y explosivas que las subidas
- El "Selling Climax" (equivalente bullish del BC) puede ser más brusco
- Los ratios de volumen y spread pueden ser distintos en suelos vs techos

**Para resolver**: Análisis visual de 8 suelos de AVAX (espejo del ejercicio actual).
**Prioridad**: Media — implementar después de validar SHORT.

---

## Hipótesis Combinadas Nuevas (emergentes de la investigación)

### Hipótesis 1 — "Jerarquía de señales VSA"
Los patrones no son iguales — tienen jerarquía de fuerza:

```
Fuerza 4/4: Buying Climax + Upthrust combinados (Patrón B + F juntos)
Fuerza 3/4: Upthrust solo (Patrón B) | No Demand solo (Patrón A)
Fuerza 2/4: Weakness / Engulfing (Patrón C)
Fuerza 1/4: Vela de lucha aislada (Patrón D)
```

Cuando el RSI Failure Swing coincide con señal VSA ≥ 3/4 → entrada de mayor calidad.
Cuando coincide con 1-2/4 → `requirePeak2 = true` automático.

### Hipótesis 2 — "El BC siempre precede al peak1 del RSI failure swing"
Si es correcto, detectar el BC (Patrón F) podría servir como **alerta temprana** de que el RSI va a formar failure swing en los próximos N candles. Esto da más tiempo para preparar la entrada.

**Para validar**: En los 8 casos visuales, ¿el spike siempre precedió el peak1 del RSI?

### Hipótesis 3 — "El Upthrust en 15m crypto siempre coincide con peak2 del RSI"
El UTAD de Wyckoff (false breakout al final de la distribución) coincide estructuralmente con el peak2 del failure swing (segundo intento de subida que falla). Si esto es sistemático, el `peak2-quality` evaluador podría incorporar la detección de Upthrust directamente.

---

## Próximos Pasos de Investigación

1. **[PRIORIDAD ALTA]** Investigar "LPSY vs Spring" en Wyckoff — resolver ambigüedad del Patrón D.
2. **[PRIORIDAD ALTA]** Investigar si vol de futuros perpetuos es fiable para VSA en crypto (comparar con spot vol).
3. **[PRIORIDAD MEDIA]** Buscar backtest de Evening Star en crypto 15m/1h — win rates reales.
4. **[PRIORIDAD MEDIA]** Investigar implementaciones open-source de VSA en crypto (GitHub) para ver cómo otros resolvieron los umbrales.
5. **[PRIORIDAD BAJA]** Análisis visual de 8 suelos de AVAX → validar simetría LONG.

---

*Actualizado: 2026-05-30 | Siguiente revisión: post-backtest manual o nueva sesión de investigación*
