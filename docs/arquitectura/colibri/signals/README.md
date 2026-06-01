# Señales de entrada — mecanismos alternativos y complementarios a BB

> Investigado: 2026-06-01
> Estado: pendientes de evaluación e implementación
> Contexto: el scanner actual usa BB (20p, 2σ) en 15m como trigger de extremo.
> Estos mecanismos pueden reemplazarlo, complementarlo, o actuar como filtros de calidad.

---

## Sistema actual

```
Scanner (BB 20p 2σ) → trigger de extremo
RSI Failure Swing 15m → confirmación de reversión
Worker 5m → timing de entrada
```

---

## Pendientes de evaluación

### 1. TTM Squeeze (BB + Keltner Channels combinados)
**Prioridad: ALTA**

Detecta compresión de volatilidad previa al movimiento. Cuando las BB se contraen
dentro de los Keltner Channels (squeeze ON) y luego salen (squeeze FIRED), el breakout
es más significativo. Un BB touch que coincide con un squeeze fire reciente tiene
mayor probabilidad de agotamiento real.

**Uso propuesto:** filtro de calidad sobre el scanner actual. No reemplaza el BB touch
— lo califica. Un BB touch durante squeeze fire = señal de mayor convicción.

**Parámetro crítico:** squeezes de < 4 velas son poco confiables. 6+ velas = alta confianza.

**Implementación estimada:** cálculo de KC (EMA 20 + ATR×1.5) en el scanner. Bajo costo.

---

### 2. VWAP Deviation Bands
**Prioridad: ALTA**

El VWAP pondera el precio por volumen real. Un precio a ±2σ del VWAP significa que
el mercado está lejos de donde *realmente* transaccionó. Si el BB touch coincide con
±2σ del VWAP → confluencia de dos medidas distintas de extremo.

**Uso propuesto:** filtro de confluencia. BB touch + VWAP deviation en la misma zona
= señal de calidad superior. BB touch solo sin confluencia VWAP = señal estándar.

**Limitación importante:** el VWAP se reinicia cada sesión. Para crypto 24/7 se necesita
Anchored VWAP (anclado a último máximo/mínimo relevante o apertura del día UTC).
Sin el anchor correcto las bandas no tienen significado.

**Implementación estimada:** media — requiere definir la estrategia de anchor.

---

### 3. Choppiness Index — filtro de régimen de mercado
**Prioridad: MEDIA**

Valor > 61.8 = mercado lateral (BB touches son reversals válidos para Colibrí).
Valor < 38.2 = mercado en tendencia (BB touches son trampas de breakout).

**Uso propuesto:** pre-filtro del scanner. Si CI < 40, el mercado está en tendencia
y las señales BB de reversión tienen tasa de SL alta. Omitir señales en ese contexto.

**Relevancia:** podría explicar una parte de los SL_HIT en contextos trending.
Validar contra el historial de trades en `live-operations/colibri/`.

**Implementación estimada:** baja — cálculo simple sobre las últimas 14 velas 15m.
Fórmula: `100 × log10(ATR_sum_14 / (max_high_14 - min_low_14)) / log10(14)`

---

## Comparación con BB actual

| Indicador | Tipo | Reemplaza BB | Complementa BB | Complejidad |
|---|---|---|---|---|
| Keltner Channels solo | Bandas ATR | No | Sí (contexto) | Baja |
| TTM Squeeze (BB+KC) | Compresión vol | No | Sí (calidad) | Baja |
| VWAP Deviation | Bandas vol-ponderadas | Parcial | Sí (confluencia) | Media |
| Choppiness Index | Régimen mercado | No | Sí (pre-filtro) | Baja |
| Volume Profile | Contexto estructural | No | Sí (niveles) | Alta |
| Order Book Imbalance | Microestructura | No | Sí (ejecución) | Alta |

---

## Orden de implementación sugerido

1. **Choppiness Index** — más fácil, impacto directo en reducir SL_HIT en trending
2. **TTM Squeeze** — agrega calidad al scanner con poco código
3. **VWAP Deviation** — mayor impacto pero requiere decisión de anchor strategy
4. **Volume Profile / OBI** — requiere infraestructura adicional, postergar

---

*Fuentes: investigación 2026-06-01 — Mudrex, PyQuantLab, FMZQuant, VolatilityBox,
StockCharts, ElectronicTradingHub, TradingView, LuxAlgo*
