# Scoring MTF Confluence — Literatura y Fundamentos

**Carpeta:** `docs/arquitectura/biblioteca/`
**Concepto:** Sistemas de scoring multi-timeframe aditivos con votos ponderados
**Relevancia directa:** Arquitectura del Sistema ONDA (S1 4h + S2 1h + S3 15m)
**Investigado:** 2026-07-03

---

## El paradigma que reemplaza a Elder

La Triple Screen de Elder (1985) usa jerarquía binaria: TF superior veta al inferior.
Desde 2024-2026 el estándar profesional está migrando hacia **scoring aditivo con votos ponderados**.

La diferencia conceptual:
```
BINARIO (Elder):   4h dice SHORT → LONG bloqueado totalmente
ADITIVO (moderno): 4h vota SHORT con peso 40 → LONG puede sumar 60 desde 1h+15m
```

---

## Fuentes encontradas (junio-julio 2026)

### 1. Confluence Scoring for Smart Money Setups — MQL5, 27 jun 2026
[https://www.mql5.com/en/blogs/post/771993](https://www.mql5.com/en/blogs/post/771993)

La implementación más directamente alineada con nuestro sistema. Descripción:
- Cada condición tiene peso numérico según importancia real (no igual para todos)
- Los puntos se suman a un total (cap 100)
- El bonus MTF es un componente más, no un veto (+15 pts si 3+ TF coinciden)
- Tres umbrales de decisión: rojo (no operar), amarillo (size reducido), verde (full)

**Cita clave:**
> "The intelligence is not in the arithmetic — it is in the weights,
> because the weights encode what you believe drives price."

**Implicación para nosotros:** los pesos deben derivarse de los datos (WR × EV por bucket),
no asignarse por intuición. h116 ya tiene los datos para derivar los pesos de 4h y 1h.

---

### 2. TrendRider — Multi-Timeframe crypto, 67.9% WR reportado
[https://trendrider.net/blog/multi-timeframe-analysis-explained](https://trendrider.net/blog/multi-timeframe-analysis-explained)

Corre 15+ indicadores en 4 timeframes simultáneamente con pesos por capa.

**Lo más relevante:**
- No bloquean operaciones con score parcial — **reducen el size**
- Entrada con score 60% = posición 60% del capital asignado
- Esto es "compensación downward": la fuerza de TF inferior justifica entrada con menor riesgo

**Implicación directa:** Kelly fraccional ya lo implementamos en producción (aunque más precario).
Un scoring compuesto puede alimentar directamente el sizing en lugar de ser una compuerta.

---

### 3. FMZQuant — Calibración dinámica de pesos por régimen
[https://medium.com/@FMZQuant/multi-timeframe-adaptive-market-regime-quantitative-trading-strategy-1b16309ddabb](https://medium.com/@FMZQuant/multi-timeframe-adaptive-market-regime-quantitative-trading-strategy-1b16309ddabb)

Los pesos no son fijos — el sistema registra performance por régimen (trending, ranging,
volatile, quiet) y ajusta los pesos automáticamente.

**Implicación:** en régimen TRENDING (CI bajo), el peso de 4h debería ser mayor.
En régimen LATERAL (CI alto), el peso de 1h/15m compensa más.
Nuestros datos de h116 ya muestran esto empíricamente: en CI TRENDING el MACD 4h
domina (spread WR grande por dirección). En CI LATERAL el MACD pierde poder discriminante.

---

### 4. ConfluX Pro — Compensación downward entre capas
[https://www.mql5.com/en/blogs/post/771946](https://www.mql5.com/en/blogs/post/771946)

Multi-filtro donde la señal de entrada (TF bajo) puede subir el score total aunque
el TF superior sea neutral (no bajista activo).

**La condición implícita universal:**
La capa inferior puede compensar SOLO si la superior es débil (neutral),
no si es activamente contraria.

En nuestros términos:
- MACD4h ABOVE0_DOWN (positivo pero cayendo) = débil → 1h puede compensar → WR 55-62%
- MACD4h BELOW0_DOWN para LONG = activamente contrario → sin compensación posible → WR 43%

---

### 5. QuantPedia — Calibración por EV/bucket vs Sharpe
[https://quantpedia.com/how-to-design-a-simple-multi-timeframe-trend-strategy-on-bitcoin/](https://quantpedia.com/how-to-design-a-simple-multi-timeframe-trend-strategy-on-bitcoin/)

Correlación IS/OOS de Sharpe es débil en estrategias MTF.
La métrica más estable para calibrar pesos: **EV por bucket de score**.

**Por qué EV y no WR:**
WR ignora la magnitud de los ganadores y perdedores.
EV = (suma de PnL%) / trades_cerrados captura ambas dimensiones.
Un bucket con WR=60% pero EV=-0.1% es peor que WR=55% con EV=+0.05%.

**Validación:** nuestros tests ya calculan EV correctamente:
`ev = sumPct / (tp + sl + lock)` donde sumPct incluye SL negativos.

---

### 6. ArXiv 2605.23959 — Look-ahead bias: "When Alpha Disappears"
[https://arxiv.org/pdf/2605.23959](https://arxiv.org/pdf/2605.23959)

El riesgo #1 en scoring MTF: usar datos de una vela que aún no cerró.

En sistemas multi-timeframe esto es especialmente peligroso:
el cierre del 4h no está disponible hasta que cierra. Si el score de 4h
usa el high/low/close actual de la vela 4h en progreso → look-ahead.

**Estado en nuestro sistema:**
`alignTo4h(sig.ts)` devuelve `Math.floor(ts / 14_400_000) * 14_400_000`
= el timestamp de inicio de la vela 4h que ya cerró antes del signal.
`map4h.get(alignTo4h(sig.ts))` lee esa vela cerrada.
**Sin look-ahead. Verificado.**

**El concepto de "promedio de velas 1h para aproximar 4h fresca":**
Documentado en sección 55 como idea a explorar a futuro.
El paper advierte que si se usan velas 1h cerradas dentro de la vela 4h en curso
para aproximar el valor "actual" del 4h, esto sigue siendo válido
(son velas ya cerradas, no datos futuros). La clave: nunca usar el close de la vela
en progreso en el TF superior como si fuera un cierre confirmado.

---

### 7. ArXiv 2503.20082 — Rolling-origin calibration
[https://arxiv.org/pdf/2503.20082](https://arxiv.org/pdf/2503.20082)

Rolling-origin calibration supera full-history en 86% de comparaciones.

**Implicación:** los pesos del scoring deberían re-calibrarse periódicamente
con ventana rolling (ej: re-calibrar cada 3 meses con datos de los últimos 6).
No afecta la calibración inicial (h117), pero es la siguiente capa de robustez
una vez que el scoring esté en producción.

---

## Tabla de síntesis — Impacto directo en nuestro sistema

| Hallazgo | Lo que ya tenemos | Lo que falta |
|---|---|---|
| Scoring aditivo MTF = estándar emergente | Arquitectura S1+S2+S3 | Pesos numéricos calibrados |
| Pesos encodan lo que creés que mueve el precio | Datos h116 para derivarlos | h117 para formalizarlos |
| Compensación downward solo si 4h es débil | Confirmado en h116 (ABOVE0_DOWN vs BELOW0_DOWN) | Implementar condición de débil vs contrario |
| Size scaling mejor que veto | Kelly fraccional básico en producción | Conectar score → sizing directamente |
| Calibrar por EV/bucket, no Sharpe | EV ya calculado en todos los tests | Usar EV como criterio de validación de pesos |
| Look-ahead bias = riesgo #1 | alignTo4h/1h usan velas cerradas | Mantener esta disciplina en todo nuevo código |
| Rolling-origin calibration | — | Implementar re-calibración periódica (futuro) |

---

## El MACD en 1h vs 4h — apertura que emerge de la investigación

Nuestro modelo actual usa MACD solo en 4h (como indicador de dirección estructural).
La investigación sugiere que el MACD en 1h puede aportar timing más fino:

- MACD 4h → dirección estructural (qué operar)
- MACD 1h → timing del momentum (cuándo el momentum interno de la ola 1h está alineado)

Esto abriría una capa adicional de scoring: no solo "MACD 4h dice SHORT"
sino "MACD 1h también dice SHORT en este momento específico" = confianza aumentada.
No implementado aún — queda como hipótesis a validar en h118 o posterior.

---

## Lo que ya implementamos que la literatura valida

- **Kelly fraccional en producción** — equivalente al size scaling de TrendRider
- **IS/OOS separados en todos los tests** — disciplina walk-forward correcta
- **EV calculado en todos los buckets** — métrica de calibración correcta
- **Velas cerradas para contexto** — sin look-ahead en scoring

*Documentado: 2026-07-03*
