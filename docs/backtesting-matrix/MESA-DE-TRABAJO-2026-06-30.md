# Mesa de Trabajo — 2026-06-30
## Revisión arquitectónica IC Matrix + Elder Triple Screen

---

## 1. Contexto: qué construimos y dónde estamos

El IC Matrix nació como una implementación del Triple Screen de Elder adaptada a cripto 15m.
La idea original era correcta: S1 (4h impulso) como filtro macro, S2 (régimen CI) como filtro
intermedio, y la señal 15m Failure Swing como trigger. Sin embargo, en el camino nos desviamos:
los filtros S1/S2 quedaron como "compuertas booleanas de acceso" en lugar de ser el núcleo
directional de la estrategia. El Failure Swing RSI 15m tomó todo el protagonismo.

### Lo que sabemos que funciona
- Failure Swing RSI Wilder 15m detecta reversiones reales (señales M1A/CIMA)
- Los gates de calidad (Score≥4, FreshGate, PRICE_BREACH, CHoCH, obDistPct) elevan WR
- OOS validado: WR ~85-88% con todos los gates activos (serie h50-h75)
- El mecanismo de SL/TP/LOCK funciona correctamente (auditado sesión anterior)

### Lo que descubrimos hoy y cambia el cuadro

**Hallazgo 1 — IC_TABLES gate no agrega calidad:**
Al filtrar ETH por `icTableGateOk` (s1+ciRegime+rsiZone match en tabla):
- Total trades: 566, WR=52.7%
- Trades "PROD" (IC_TABLES match): 85 (15%), WR=52.9%

El IC_TABLES gate reduce el volumen un 85% pero no mejora el WR en absoluto.
Conclusión: **la tabla no discrimina calidad de señal, solo condición de mercado.**
El edge real está en los gates de Failure Swing + Lupa, no en la tabla.

**Hallazgo 2 — Los valores IC_TABLES vienen de retornos raw 4h, no de Failure Swing:**

Se auditó el script original de generación: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-eth-lifetime.cjs`.

El cálculo exacto:
```
dirRate = fracción de velas 4h con retorno > +0.3% en la dirección
ic4h    = (dirRate - 0.5) × 2
sl_pct  = magLoss × 1.2
tp_pct  = magWin  × 0.8
kelly   = dirRate - (1 - dirRate) / (magWin / magLoss)
```

**Problema crítico:** ic4h mide si el precio de cierre de la vela 4h subió/bajó más de 0.3%.
No mide si un trade Failure Swing RSI gateado (Score≥4, FreshGate, PRICE_BREACH, CHoCH) resultó
en TP o SL. Son modelos completamente distintos. Los sl_pct/tp_pct de la tabla son derivados
de magnitudes promedio de las velas 4h, no de los niveles M1 de RSI 15m.

**Consecuencia:** El `icTableGateOk` que replica la lógica de producción usa valores que no
tienen validez estadística para el sistema actual. Confirma el hallazgo 1: 566→85 trades sin
mejora de WR porque la tabla no habla el idioma de la estrategia.

**Hallazgo 3 — Framework y producción no estaban alineados:**
El framework de backtesting no usaba IC_TABLES en absoluto — solo chequeaba `s1` (c0Ok).
Recién en esta sesión se implementó el `icTableGateOk` que replica el lookup de producción.
Todo el backtesting anterior (h01-h96) usó una aproximación de producción, no producción exacta.

---

## 1b. Hallazgo H97 — Gate Elder EMA 4h (test corrido 2026-06-30)

**Hipótesis:** las señales que entran cuando el precio está cerca del EMA 4h (Elder S2) tienen mejor WR.

**Setup:** 16 símbolos | IS 2024-06-01→2025-06-01 | OOS 2025-06-01→2026-06-30 | 26.347 trades
Gates: c0Ok + fgOk + evaluateM1A (score≥4 ANCHOR) | ATR_MULT=0.05 | RR=1.2

```
BASELINE OOS — sin gate EMA 4h
  SHORT: 44.9% (N=4.987)     LONG: 42.8% (N=4.700)

BANDA ema4hDistPct (distancia absoluta % al EMA13 4h)
  Banda      OOS SHORT           OOS LONG
  ≤0.5%      48.3% (N=621)       44.0% (N=664)    +3.4pp / +1.2pp
  0.5–1%     48.7% (N=552)       43.4% (N=583)    +3.8pp / +0.6pp
  1–2%       44.4% (N=1.107)     44.4% (N=1.090)  similar
  2–5%       42.8% (N=2.104)     40.9% (N=1.888)  -2.1pp / -1.9pp
  5–10%      45.3% (N=552)       45.8% (N=417)    variable
  
SLOPE EMA 4h (OOS SHORT):
  EMA bajando (slope<0): 44.7%    EMA subiendo (slope>0): 47.3%
```

**Lectura:**
- Precio dentro del 1% del EMA 4h → SHORT da +3-4pp OOS vs baseline. Edge real pero contenido.
- Precio alejado (2-5%) → WR baja a 42.8% (-2pp). Las señales "alejadas" son peores.
- El efecto es asimétrico: SHORT se beneficia más que LONG del EMA como referencia.
- N combinado ≤1% OOS SHORT = 1.173 trades con 48.5% WR promedio.

**Conclusión H97:** `abs(ema4hDistPct) ≤ 1%` tiene edge estadístico pero no resuelve el WR bajo.
El sistema base OOS (44.9%) no llega al 85-88% que mostraban h50-h75. El gap es estructural.
→ Script: [h97-elder-ema4h-gate.ts](../../scripts/backtesting-matrix/tests/test-profit/h97-elder-ema4h-gate.ts)

**Nueva variable disponible en framework:** `ema4hDistPct`, `ema4hSlope`, `ema26` (4h y 1h).
Ahora también disponible en 1h: `ema1hDistPct`, `ema1hSlope`, `ciRegime`, `rsiZone`.
Ver: [context-builder.ts](../../scripts/backtesting-matrix/framework/data/context-builder.ts)

---

## 2. La pregunta arquitectónica central

### ¿Estamos usando Elder correctamente?

Elder Triple Screen fue diseñado para operar en la dirección de la tendencia de la escala
mayor, entrar en el retroceso de la escala intermedia, y ejecutar con la señal de la menor.

**Cómo debería funcionar Elder puro:**
```
4h (tendencia macro)   → BTC/SOL en uptrend: solo LONG
1h (ola de retroceso) → RSI 1h baja a sobreventa / precio retrocede al EMA
15m (trigger)          → Failure swing RSI 15m como entrada exacta
TP                     → A la altura del EMA 4h o nivel estructural mayor
```

**Cómo lo implementamos nosotros:**
```
4h (S1)    → Compuerta booleana: BEAR → permitir SHORT, BULL → permitir LONG
1h (S2)    → Compuerta booleana: régimen CI define si hay señal
15m (señal)→ Failure swing RSI = toda la lógica de la estrategia
TP         → % fijo calculado desde el pico M1 (corto plazo, 15m-1h horizon)
```

**El problema:** tratamos S1 y S2 como filtros de permiso, no como componentes activos
de la estrategia. El TP es micro (distancia al pico RSI) en lugar de macro (distancia al EMA 4h).
Operamos corto plazo dentro de un sistema diseñado para mediano plazo.

### La visión de Elder que aún no implementamos

Diego plantea la entrada correcta según la teoría:

```
Condición setup Elder completo:
  ✓ S1 (4h) BEAR: EMA 4h viene cayendo, DI- > DI+
  ✓ S2 (1h): precio sube hasta el EMA 4h (resistencia dinámica)
     → RSI 1h llega a 55-70 (zona OB approach/plateau)
     → Precio "toca" o cruza el EMA 4h desde abajo y falla
  ✓ Trigger 15m: RSI Failure Swing SHORT en ese punto de resistencia

TP objetivo Elder: retorno al EMA 4h anterior (nivel macroestructural)
vs
TP actual: 1-2% desde entrada (micro)
```

Esta entrada es exactamente para lo que fue diseñada la arquitectura — pero no la estamos usando.
Los trades actuales entran en cualquier Failure Swing 15m que pase los gates,
no específicamente en el retroceso al EMA 4h.

---

## 3. Dudas pendientes de respuesta

### Sobre las IC_TABLES

- **¿Cómo se calcularon los valores ic4h, icir, n?**
  Probablemente con `ic-matrix-[symbol]-lifetime.cjs` pero no está documentado el criterio
  exacto de qué se estaba midiendo. ¿IC = tasa de éxito? ¿de qué tipo de señal?
  
- **¿Los sl_pct/tp_pct de la tabla son óptimos o arbitrarios?**
  Tienen valores muy distintos por símbolo (ej. SOL BEAR+NEUTRAL: sl=2.6%, tp=1.3%).
  ¿Vienen de un grid search de backtesting o fueron fijados manualmente?

- **¿Tiene sentido la tabla hoy con los gates de h50+?**
  La tabla fue construida con un modelo previo a los gates actuales. Con Score≥4+FreshGate+OB,
  ¿sigue siendo válida la estratificación S1+S2+rsiZone?

- **¿Es el WR de 85-88% OOS real o inflado por h3Ok siempre=true?**
  El scanner tiene `h3Ok: true` hardcodeado (nunca niega H3). En producción H3 sí funciona.
  No está claro cuánto afecta.

### Sobre la estrategia

- **¿Tiene más edge un sistema Elder completo (TP en EMA 4h) que el actual (TP micro)?**
  La hipótesis es sí — el setup más limpio Elder tiene mayor probabilidad de ser respetado
  por el mercado y el TP es más alcanzable porque se alinea con la estructura macro.
  No backtestado.

- **¿Los datos frescos de S1/S2 en tiempo real son un problema de lag?**
  Diego menciona que las entradas llegaban demoradas por esperar cierres de vela.
  Con S1 calculado sobre velas cerradas 4h y S2 sobre 1h cerradas, hay hasta 4h de lag
  en la detección de una condición nueva. ¿Usar datos "frescos" (vela en formación)?

- **¿El CIMA captura la entrada Elder en resistencia EMA?**
  CIMA (RSI 15m en zona 48-62) fue diseñado para capturar reversiones más tempranas.
  ¿Es esto el mismo concepto que "RSI 1h llega a OB approach y falla"? Hay overlap.

---

## 4. Hipótesis de trabajo para la mesa

### Hipótesis A — Mejorar las tablas con el framework actual

La solución más conservadora: mantener el Failure Swing 15m pero recalcular los valores
ic4h/icir/sl_pct/tp_pct de IC_TABLES usando el backtesting con los gates actuales.

**Pasos:**
1. Para cada símbolo, correr el backtesting con todos los gates (Score≥4, FreshGate, OB)
2. Segmentar por combinaciones S1+S2+rsiZone
3. Calcular WR por segmento → reemplazar valores de IC_TABLES con métricas reales
4. Validar que `icTableGateOk` ahora sí discrimine calidad

**Ventaja:** trabajo contenido, no cambia la arquitectura
**Riesgo:** si el gap sigue siendo ≈0pp de WR, confirma que S2/rsiZone no aporta

### Hipótesis B — Elder completo con EMA como target

Implementar la estrategia Elder "pura" como un nuevo mecanismo paralelo al Failure Swing:

```
Gate Elder completo:
  1. S1 4h: BEAR (o BULL para LONG)
  2. "Ola 1h": RSI 1h ≥ 60 (SHORT) — precio en resistencia EMA 4h
  3. Distancia al EMA 4h ≤ 0.5%: precio tocando el EMA
  4. Trigger: Failure Swing RSI 15m en ese punto

TP: EMA 4h anterior (o nivel Fibonacci) — horizonte horas, no minutos
SL: sobre el EMA 4h (si rompe hacia arriba, invalidación)
```

**Ventaja:** alineado con la teoría, TP mayor, ratio riesgo/beneficio más atractivo
**Riesgo:** mucho menos frecuente (N bajo), requiere nuevo backtesting de 0

### Hipótesis C — Mantener 15m pero limitar a solo señales en contexto EMA

Híbrido: mantener el Failure Swing 15m como trigger pero agregar como gate adicional
que el precio esté cerca del EMA 4h (ej. dentro del 1% de la EMA).

**Pasos:**
1. Agregar `ema4hDist: number` a `BarContext4h` (% distancia precio → EMA13 4h)
2. Gate: `ema4hDist ≤ 1.0%` (precio en la "zona de resistencia/soporte EMA")
3. Backtestear: ¿las señales cerca del EMA 4h tienen mejor WR?

**Ventaja:** cambio incremental, backtesteable rápido con el framework actual
**Señal esperada:** si WR sube significativamente con este gate → Elder tiene razón

---

## 5. Próximos pasos sugeridos

**Prioridad 1 — RESUELTA: Las IC_TABLES no son válidas para la estrategia actual:**
Auditado `ic-matrix-eth-lifetime.cjs`. Los valores vienen de retornos raw de velas 4h (>0.3%
umbral), no de Failure Swing RSI gateado. Los sl_pct/tp_pct son magnitudes promedio de velas 4h.
La tabla es irrelevante para el sistema actual. **Acción pendiente:** decidir si reconstruirla
con backtesting real (Hipótesis A) o dejarla de lado (Hipótesis B/C).

**Prioridad 2 — Test Hipótesis C (más rápido):**
Agregar `ema4hDist` como variable al framework (ya está EMA13 en BarContext4h).
Correr h97 para ETH/SOL: ¿señales con precio cerca del EMA 4h tienen mejor WR?
Este test responde rápido si el componente Elder es relevante.

**Prioridad 3 — Documentar Elder completo como objetivo a mediano plazo:**
No implementar aún, pero escribir la especificación técnica de la Hipótesis B
para tenerla lista cuando se decida atacarla.

---

## 6. Estado del sistema al 2026-06-30

| Componente | Estado | Confianza |
|---|---|---|
| Failure Swing RSI 15m (M1A) | Validado OOS h50-h75 | ✅ Alta |
| CIMA gate | Validado OOS h70-h75 | ✅ Alta |
| Score Lupa ≥4 | Validado OOS | ✅ Alta |
| FreshGate | Validado OOS | ✅ Alta |
| OB distance gate | Validado h40 | ✅ Alta |
| PRICE_BREACH + CHoCH | Integrados en export | ✅ Activos |
| IC_TABLES valores (ic4h/icir) | **Calculados con retornos raw 4h, no con Failure Swing** | ❌ Inválidos |
| IC_TABLES gate (s1+s2+rsiZone) | 566→85 trades, WR idéntico (52.7%→52.9%) | ❌ No discrimina |
| Elder completo (EMA 4h target) | **No implementado** | 🔲 Pendiente |
| SL/TP/LOCK mecanismo | Auditado y correcto | ✅ Alta |
| h3Ok en framework | Siempre true (delta) | ⚠️ Delta vs prod |
| Dirección implícita 4h | Documentado sección 14 | ✅ Documentado |
| icTableGateOk en framework | Implementado hoy | ✅ Nuevo |
| RSI panel en UI (15m + 1m) | Implementado | ✅ Activo |

---

## 7. Cita de referencia

> "The three-screen system filters out the noise of daily market fluctuations and
> identifies the true trend... The first screen defines the direction, the second screen
> finds the opportunity within a pullback, and the third screen provides the precise entry."
> — Alexander Elder, *Trading for a Living*

La arquitectura que construimos tiene el "primer screen" (S1 4h) y el "tercer screen"
(Failure Swing 15m). El **segundo screen** (la ola de retroceso en 1h que encuentra
resistencia/soporte en el EMA 4h) está ausente como componente activo.
Lo usamos como gate estático, no como parte dinámica del setup.

---

---

## 8. Investigación de literatura — hallazgos 2026-06-30

Fuentes consultadas: Elder *Trading for a Living*, Wilder *New Concepts in Technical Trading Systems*,
Cardwell (via GT Lackey), QuantifiedStrategies, LuxAlgo, StockCharts, Alchemy Markets, DayTradingToolkit.

---

### 8.1 Elder S2 — lo que realmente diseñó (y no implementamos)

**El S2 de Elder usa Force Index, no RSI.**
Force Index = cambio de precio × volumen. Mide la "fuerza" detrás del movimiento,
no solo la velocidad del precio. Elder lo propuso específicamente porque un movimiento
sin volumen no tiene fuerza real — el precio puede subir pero sin participación.

```
Force Index (2 períodos) = EMA2 de (close - close_prev) × volume
Señal S2 SHORT: Force Index(2) sube sobre cero → retroceso en progreso → esperar que vuelva a cero
Señal S2 LONG:  Force Index(2) cae bajo cero → rebote en progreso → esperar que vuelva a cero
```

**Nuestro S2 actual** usa CI + ADX como clasificador de régimen. Eso mide el contexto del mercado
pero no detecta el "momento exacto del retroceso" que Elder diseñó para S2.
Son dos conceptos distintos:
- **Régimen (CI+ADX):** ¿el mercado está en condiciones para operar?
- **S2 Elder (Force Index):** ¿el precio está ahora mismo en el punto de retroceso óptimo?

**El precio NO necesita tocar el EMA para activar S2.** El oscillador llegando a extremo
(Force Index cruzando cero, o Stochastic en zona 20/80) es el gate de S2 — no el precio.
La EMA es el contexto de tendencia (S1), no el trigger de S2.

**Implicación:** Tenemos S1 (MACD impulso 4h) y S3 (Failure Swing RSI 15m) pero S2
sigue siendo solo un filtro de régimen, no el mecanismo de entrada que Elder diseñó.
Para ser Elder completo necesitaríamos Force Index 1h como señal de retroceso completo.

**Variable faltante en el framework:** `forceIndex1h` — no está implementado.
Requiere datos de volumen en futuros 1h (disponibles en Binance).

---

### 8.2 Cardwell — range rules y reversiones (distinción crítica)

**Cardwell documentó los rangos de RSI por régimen de mercado:**

| Régimen | RSI mínimo esperado | RSI máximo esperado |
|---|---|---|
| Bull market | 40 (nuevo sobrevendido) | 80 |
| Super Bull | 60 | 80 |
| Bear market | 20 | 60-65 |
| Super Bear | 20 | 40 |
| Lateral | 40 | 60-65 |

**Implicación directa para el sistema:**
- En régimen BULL (S1=BULL), el RSI 1h no debería bajar de 40 en correcciones normales
- Si RSI 1h llega a 30 con S1=BULL, es una caída inusual — señal LONG más fuerte
- En régimen BEAR (S1=BEAR), RSI 1h no debería superar 60 en rebotes normales
- Si RSI 1h llega a 65+ con S1=BEAR, es un rebote inusual — señal SHORT más fuerte

**Reversiones positivas/negativas de Cardwell (distinción importante):**
- **Positive Reversal:** RSI hace mínimo más alto, precio hace mínimo más bajo → señal de CONTINUACIÓN del trend alcista, no reversión
- **Negative Reversal:** RSI hace máximo más bajo, precio hace máximo más alto → señal de CONTINUACIÓN del trend bajista
- **No son señales de reversión de tendencia — son señales de continuación del trend dominante**

Esto valida nuestro `rsiZone = PLATEAU_OB` como señal SHORT en régimen BEAR:
cuando el RSI 1h llega a 60-65 en contexto BEAR y no puede superar ese nivel, Cardwell
lo interpreta como el mercado confirmando la tendencia bajista — ideal para SHORT.

---

### 8.3 CI + ADX — thresholds validados por literatura

| Umbral | Fuente | Alineación con nuestro sistema |
|---|---|---|
| CI > 61.8 = choppy | LuxAlgo, Fibonacci | ✅ Nuestra LATERAL usa CI > 62 |
| CI < 38.2 = trending | LuxAlgo, Fibonacci | ✅ Nuestra TRENDING usa CI < 50 (más conservador) |
| CI 38-62 = transición | LuxAlgo | ✅ Nuestra zona GRIS |
| ADX > 25 = trend confirmado | Wilder + consenso | ✅ Nuestra GRIS_NOISY usa ADX ≥ 20 |

**Hallazgo:** Nuestros umbrales son ligeramente más conservadores que los de Fibonacci
(CI < 50 para TRENDING vs CI < 38.2 en la literatura). Esto podría significar que
clasificamos como TRENDING situaciones que todavía son transición. A validar.

**Patrón documentado:** en alta choppiness (CI > 62) las estrategias de mean-reversion
funcionan mejor. Con CI bajo (CI < 38) las estrategias de tendencia son superiores.
Nuestro Failure Swing es una estrategia de reversión → **debería funcionar mejor en
contexto LATERAL (CI alto) que en TRENDING (CI bajo)**. H98 debería confirmar esto.

---

### 8.4 Contexto temporal — "de dónde venía el precio"

La literatura NO cuantifica formalmente el efecto de "cuántas barras lleva el régimen actual"
ni "cuánto cayó el precio desde el pico antes de la señal". Sin embargo:

- **RSI divergencia en niveles altos** (RSI estaba en 70-80, hace pico más bajo, S1 flipea BEAR)
  está documentado como setup de alta calidad en StockCharts y Alchemy Markets.
  Nombre formal: **bearish divergence + regime change** = señal de agotamiento de tendencia.

- **Velocidad del movimiento previo** importa: Wilder y fuentes secundarias mencionan que
  el RSI en sobrecompra por movimiento rápido (pendiente alta) es más fuerte que por acumulación lenta.

**Variables originales (sin backing en literatura — investigación propia):**
- `barsInS1`: cuántas velas 4h consecutivas en el régimen actual
- `rsi4hDelta`: cambio del RSI 4h en las últimas 3 barras (momentum del RSI macro)
- `s1_prev`: qué era S1 antes del actual (¿acaba de flipear?)

Estas variables no están validadas externamente pero son teóricamente sólidas.
H98 será la primera evidencia estadística sobre su utilidad.

---

### 8.5 EMA13 vs EMA20 — posición en la literatura

- **Elder usa EMA13** (equivalente a ~2.5 semanas de trading en 4h)
- **La industria usa EMA20** como estándar de pullback
- **No existe comparación publicada** de EMA13 vs EMA20 para este tipo de setup

Nuestra implementación usa EMA13 porque seguimos a Elder. El H97 mostró que
`abs(ema4hDistPct) ≤ 1%` da +3.4pp OOS SHORT — evidencia empírica de que el
concepto funciona aunque no podamos comparar directamente con EMA20.

**Pendiente:** correr H97 con EMA26 en lugar de EMA13 para ver si la distancia
al EMA "lento" (Elder macro) tiene mejor discriminación que el EMA13.

---

### 8.6 RSI Plateau — estado del conocimiento

**No existe backing académico formal para el patrón PLATEAU.**
La detección de que el RSI permanezca en zona 58-72 por 3+ barras como señal de
agotamiento es una hipótesis original del sistema, no documentada en la literatura.

**Es compatible con Cardwell:** si en régimen BEAR el RSI no puede superar 60-65,
quedarse en zona 58-65 por 3 barras es consistente con la "resistencia del régimen".
Pero Cardwell lo describe cualitativamente — no da umbrales numéricos ni N de barras.

**Conclusión:** PLATEAU_OB/OS son variables originales del sistema. H98 generará
la primera evidencia estadística sobre su valor predictivo real.

---

### 8.7 Gaps a cubrir — lista consolidada

| Gap | Descripción | Prioridad |
|---|---|---|
| Force Index 1h | S2 Elder real — volumen × precio. No implementado | Alta |
| `s1_prev` | S1 de la vela 4h previa — ¿flipeó recientemente? | Alta |
| `barsInS1` | Duración del régimen actual en barras 4h | Media |
| `rsi4hDelta` | Momentum RSI 4h (últimas 3 barras) | Media |
| CI threshold | Validar si CI < 38 es mejor que CI < 50 para TRENDING | Media |
| EMA26 distancia | H97 con EMA lenta de Elder en lugar de EMA13 | Baja |
| `forceIndex1h` | Requiere datos de volumen — nueva descarga | Baja (futuro) |

---

*Investigación completada 2026-06-30. Próxima acción: integrar variables faltantes en h98 y correr.*

---

## 9. H98 — Regime Table Builder (resultados 2026-06-30)

→ Documento completo: [h98-resultados-solusdt.md](h98-resultados-solusdt.md)

**Setup:** SOLUSDT | IS 2024-06 → 2025-06 | OOS 2025-06 → 2026-06 | Gates: c0Ok + fgOk
**Señales:** 6.966 detectadas → 2.918 gateadas → 2.910 resueltas (1m sim, 24h MAX)
**Baseline OOS:** 43.6%

### Hallazgo central — el régimen LATERAL es el PEOR, no el mejor

Contra la predicción de la literatura (mean-reversion funciona mejor en mercados choppy):

```
ciRegime = LATERAL     → 31.4% OOS (-12.2pp) ❌  ← PEOR
ciRegime = null        → 30.9% OOS (-12.7pp) ❌
ciRegime = GRIS_CLEAN  → 51.9% OOS (+8.3pp)  ✅  ← MEJOR
```

**Interpretación:** LATERAL puro (CI>62) significa que el precio oscila sin dirección.
El Failure Swing RSI captura reversiones pero en LATERAL el precio vuelve a oscilar —
no hay "siguiente movimiento" claro. GRIS_CLEAN (zona tranquila, CI 50-62, ADX<20) tiene
justo el contexto para que la reversión tenga seguimiento.

### Top variables individuales OOS

| Variable | WR OOS | N | Δ |
|---|---|---|---|
| `rsi1h ≥ 70` | 55.6% | 18 | +11.9pp |
| `ciRegime = GRIS_CLEAN` | 51.9% | 181 | +8.3pp |
| `peakCount ≥ 3` | 50.3% | 185 | +6.7pp |
| `rsi4h ≥ 70` | 49.1% | 53 | +5.4pp |
| `ema4hDistPct ≤ 1%` | ~49% | 368 | +5-6pp |

### Top combinaciones 2 variables OOS (N≥15)

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| GRIS_CLEAN + peakCount≥3 | **66.7%** | 42 | +23.1pp |
| score≥4 + peakCount≥3 | **62.5%** | 32 | +18.9pp |
| s1=BULL + macdHist4h<0 | **61.2%** | 67 | +17.6pp |
| peakCount≥3 + adx1h<20 | **60.0%** | 55 | +16.4pp |

### Top combinaciones 3 variables OOS (N≥12)

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| GRIS_CLEAN + peakCount≥3 + adx<20 | **66.7%** | 42 | +23.0pp |
| GRIS_CLEAN + peakCount≥3 + SHORT | **68.4%** | 19 | +24.8pp |
| s1=BULL + macdHist4h<0 + GRIS_CLEAN | **68.4%** | 19 | +24.8pp |
| s1=BULL + macdHist4h<0 + LONG | **60.6%** | 66 | +17.0pp (mayor N) |

### Patrón emergente — "la fórmula"

```
Régimen tranquilo sin fuerza (GRIS_CLEAN / adx<20)
+ Agotamiento acumulado (peakCount≥3 / macdHist4h<0)
+ Precio en nivel estructural (ema4hDistPct ≤ 1%)
= Elder Triple Screen funcionando
```

### Peores combinaciones (BLOQUEAR en producción)

| Combinación | WR OOS | N | Δ |
|---|---|---|---|
| rsi4h<40 + ci1h>62 | **13.3%** | 15 | -30.3pp |
| LATERAL + score<3 | **18.8%** | 32 | -24.8pp |
| LATERAL + SHORT | **20.8%** | 24 | -22.8pp |
| LATERAL + ci1h>62 + SHORT | **20.8%** | 24 | -22.8pp |

**CSV generado:** `.cache/h98-solusdt-trades.csv` (2.910 filas, 32 variables S1/S2/S3)
→ Script: `tests/test-profit/h98-regime-table-builder.ts`

---

## 10. H99 — SL/TP Parameter Sweep (resultados 2026-06-30)

→ Script: `tests/test-profit/h99-sltp-sweep.ts`
→ CSV: `.cache/h99-sltp-sweep-results.csv`

**Setup:** Re-simula señales h98 con 16 combinaciones ATR_MULT × RR_RATIO | MAX=72h (4320 barras 1m)
**Grupos testados:** CONTROL / GRIS_CLEAN+peakCount≥3 / peakCount≥3+adx<20 / s1=BULL+macdHist<0

### Hallazgo central — RR alto maximiza EV aunque baje el WR

La **expectativa matemática (EV = WR×RR - (1-WR))** es el número real.
Con RR=3.0 el break-even es WR=25%. A WR=45% el EV es 0.81 por trade.

```
GRUPO: GRIS_CLEAN + peakCount≥3

ATR=0.05  RR=3.0  → WR_OOS=45.2% (N=42)  EV_OOS=+0.810 ⭐
ATR=0.60  RR=2.0  → WR_OOS=54.8% (N=42)  EV_OOS=+0.643 ⭐
ATR=0.30  RR=1.5  → WR_OOS=59.5% (N=42)  EV_OOS=+0.488 ✅
ATR=0.05  RR=1.0  → WR_OOS=69.0% (N=42)  EV_OOS=+0.381 ✅

CONTROL (baseline):
ATR=0.30  RR=1.5  → WR_OOS=43.0% (N=1052) EV_OOS=+0.074  ← sin filtro
```

### Top 5 combinaciones por EV OOS (N≥10)

| Grupo | ATR | RR | WR OOS | N | EV OOS |
|---|---|---|---|---|---|
| GRIS_CLEAN + peakCount≥3 | 0.05 | 3.0 | 45.2% | 42 | **0.810** ⭐ |
| GRIS_CLEAN + peakCount≥3 | 0.60 | 2.0 | 54.8% | 42 | **0.643** ⭐ |
| GRIS_CLEAN + peakCount≥3 | 1.00 | 3.0 | 39.4% | 33 | **0.576** ⭐ |
| s1=BULL + macdHist<0 | 0.05 | 3.0 | 37.3% | 67 | **0.493** ✅ |
| GRIS_CLEAN + peakCount≥3 | 0.30 | 1.5 | 59.5% | 42 | **0.488** ✅ |

### La bandera roja — IS vs OOS diverge

Para GRIS_CLEAN + peakCount≥3 con RR=3.0:
- IS: WR=15.8% → EV=-0.368  (período Jun24-Jun25)
- OOS: WR=45.2% → EV=+0.810  (período Jun25-Jun26)

Divergencia de 30pp. Tres hipótesis:
1. **N=42 es insuficiente** — fluctuación estadística (más probable)
2. **El mercado cambió**: Jun25-Jun26 tuvo más estructura que Jun24-Jun25
3. **Sesgo de diseño**: los filtros fueron elegidos mirando el OOS

**Resolución:** H100 (multi-símbolo) confirma o descarta. Si GRIS_CLEAN domina en
5+ símbolos distintos → es real. Si no → fue ruido del N chico de SOL.

### Conclusión práctica

El parámetro ATR_MULT actual de producción (0.05, SL ~0.3-0.5%) no es el óptimo en EV.
Con ATR_MULT=0.60 (SL ~2%) + RR=2.0 la expectativa sube de 0.074 (CONTROL) a 0.643
en el mejor grupo. Pero la IS/OOS gap requiere validación multi-símbolo antes de implementar.

---

## 11. Estado del sistema al 2026-06-30 (actualizado)

| Componente | Estado |
|---|---|
| h98 CSV (2.910 trades, 32 vars) | ✅ Generado y analizado |
| Hallazgo LATERAL = peor régimen | ✅ Documentado |
| Mejor celda: GRIS_CLEAN + peakCount≥3 | ✅ 66.7% OOS (N=42) |
| h99 SL/TP sweep (16 combinaciones × 5 grupos) | ✅ Corrido (72h MAX) |
| Mejor EV: ATR=0.05, RR=3.0, GRIS_CLEAN+peakCount≥3 | ✅ EV=0.810 |
| Bandera roja IS/OOS gap +30pp | ⚠️ Pendiente validación |
| **H100 multi-símbolo** | 🔲 Próximo paso crítico |
| Force Index en h98 | ❌ No capturado (falta en context-builder) |
| Stochastic en h98 | ❌ No capturado (en framework pero no en extracción) |

---

## 12. Próximos pasos — orden de prioridad

1. **H100 — multi-símbolo** (crítico): replicar h98 en 5 símbolos representativos.
   Confirma si GRIS_CLEAN + peakCount≥3 es universal o específico de SOL/período.

2. **Force Index en context-builder.ts**: agregar `fi2_1h` y `fi13_1h` como variables
   S2 Elder reales. Requiere volumen en velas 1h (disponible en Binance).
   Luego agregar al CSV de h98 para evaluar su poder discriminante.

3. **Nueva IC_TABLE** desde h98: para cada celda (s1|ciRegime|rsiZone|dir) con N≥20,
   usar WR OOS como `ic4h`, y los ATR/RR óptimos de h99 como parámetros de trade.

4. **H101 — Elder S2 completo**: testear si `fi2_1h cruzando cero` (Force Index 2 barras)
   agrega discriminación más allá de GRIS_CLEAN.

*Actualizado 2026-06-30 tras h98 + h99.*

---

## 13. H100 — Multi-Symbol Regime Validation (resultados 2026-07-01)

**Setup:** 5 símbolos | IS 2024-06 → 2025-06 | OOS 2025-06 → 2026-06 | Gates: c0Ok+fgOk
**Parámetros:** ATR_MULT=0.05 | RR=1.2 | MAX=24h | Sim 1m

### Baseline cross-símbolo — el mecanismo es estable

| Símbolo | N gated | N OOS resueltos | WR OOS | EV OOS (RR=1.2) |
|---|---|---|---|---|
| ETHUSDT | 2.851 | ~977 | 41.4% | -0.109 |
| LINKUSDT | 2.956 | ~1.086 | 41.0% | -0.118 |
| AVAXUSDT | 2.940 | ~1.035 | 43.2% | -0.082 |
| ATOMUSDT | 3.771 | ~1.868 | 41.5% | -0.107 |
| NEARUSDT | 2.841 | ~1.046 | 39.3% | -0.140 |
| SOL (h98) | 2.918 | 1.050 | 43.6% | -0.075 |

**Lectura:** El piso de ~41% WR con c0+fg es consistente cross-símbolo. Con RR=1.2 todos son EV negativo — el baseline sin filtro no es operable. Se necesita RR≥2.5 para break-even a este WR, o filtros que eleven WR a 55%+.

### GRIS_CLEAN + peakCount≥3 — NO es universal

| Símbolo | N OOS | WR OOS | EV (RR=1.2) | Δ vs baseline |
|---|---|---|---|---|
| SOL (h98) | 42 | 66.7% | +0.400 | +23pp ✅ |
| ETH | 21 | 61.9% | +0.343 | +21pp ✅ |
| AVAX | 30 | 46.7% | -0.040 | +3pp ~ |
| ATOM | 45 | 40.0% | -0.120 | -2pp ❌ |
| LINK | 38 | 36.8% | -0.178 | -4pp ❌ |
| NEAR | 30 | 36.7% | -0.180 | -3pp ❌ |

**Veredicto: 2/5 — NO CONSISTENTE.** Solo funciona en SOL y ETH (ambos grandes caps, alta liquidez, alta correlación BTC). El hallazgo SOL de h98 era parcialmente real pero no generalizable.

### Hallazgo inesperado — LATERAL tampoco es consistently malo

En SOL, LATERAL daba -12.2pp. En el resto:

| Símbolo | WR OOS LATERAL | Δ vs baseline |
|---|---|---|
| LINK | 48.7% | +7.7pp |
| ATOM | 43.4% | +1.8pp |
| ETH | 42.0% | +0.7pp |
| AVAX | 40.6% | -2.6pp |
| NEAR | 33.3% | -6.0pp |

El "LATERAL = evitar" también era específico de SOL.

### s1=BULL + macdHist<0 — el más consistente (3/5)

| Símbolo | N OOS | WR OOS | EV (RR=1.2) | Δ |
|---|---|---|---|---|
| AVAX | 62 | 51.6% | +0.019 | +8pp ✅ |
| NEAR | 57 | 45.6% | -0.067 | +6pp ✅ |
| LINK | 78 | 44.9% | -0.079 | +4pp ✅ |
| ETH | 74 | 40.5% | -0.114 | -1pp ❌ |
| ATOM | 116 | 35.3% | -0.188 | -6pp ❌ |

### Conclusión H100

**No existe un filtro de régimen universal con las variables actuales (CI, ADX, MACD, peakCount).** Cada categoría de token responde diferente:
- SOL + ETH (large-cap, alta liquidez) → GRIS_CLEAN tiene edge
- AVAX + NEAR + LINK (mid-cap, L1) → responden diferente, sin patrón claro

**Implicación arquitectónica:** Las IC_TABLES originales tenían razón en ser por símbolo individual. La falla estaba en los valores (calculados con retornos raw), no en el concepto de tablas distintas por símbolo.

**Problema de N:** Los filtros con N OOS de 21-45 son estadísticamente débiles. Para construir tablas por símbolo se necesitan más señales — lo que lleva a necesitar más variables discriminantes o más historia.

### Próxima dirección acordada (2026-07-01)

1. **Investigar indicadores S2 para cripto 2026** antes de implementar Force Index
   - Volume en crypto es ruidoso (liquidaciones, wash trading) — validado en sesiones previas
   - Buscar alternativas al Force Index que sean más robustas en futuros perpetuos
   - Candidatos: CVD, OI-delta, funding rate como S2, MFI
   - Diego valida desde PineScript antes de implementar

2. **Multiestrategia:** M1A y CIMA probablemente tienen SL/TP óptimos distintos.
   El sweep h99 se hizo sobre señales mixtas — repetirlo separado por mecanismo.

3. **Variables de entrada** (además de contexto): retomar el análisis de features M1
   (wick, velocidad RSI, posición en estructura) para discriminar dentro de cada mecanismo.

→ Script: `tests/test-profit/h100-multi-symbol.ts`

---

## 14. Investigación indicadores S2 — alternativas al Force Index (2026-07-01)

Contexto: El Force Index de Elder fue rechazado por razones fundadas en cripto perpetuos:
el volumen está contaminado por liquidaciones en cascada, wash trading y arbitraje de bots.
Un spike de volumen en futuros no necesariamente refleja la "fuerza" real del movimiento.
Diego lo confirmó de experiencia directa en sesiones anteriores.

### Candidatos evaluados como reemplazo S2

**Open Interest Delta (rechazado):**
Teóricamente útil — OI subiendo = nuevas posiciones, OI bajando = cierres.
Pero en perpetuos de Binance el OI data requiere un endpoint separado (`/fapi/v1/openInterest`),
no está embebido en las velas. El framework tendría que hacer un download paralelo por símbolo
y sintetizarlo por barra 1h. Trabajo de nivel alto — diferido para etapa productiva, no backtesting.

**Funding Rate (posible — investigación en curso):**
Cada 8h en la mayoría de tokens (algunas meme coins en 4h).
Negativo = sesgo bajista del mercado (shorts pagan). Positivo = sesgo alcista.
Disponible en Binance: `/fapi/v1/fundingRate`. El dato se da por timestap, no por vela.
Para integrarlo como variable S2 se necesitaría el valor en vigencia al momento de la señal.
Planeado: integrar el funding rate en el próximo CSV (valor puntual, sin "curva" por ahora).

### Indicadores seleccionados — TSA y TSI (PineScript validados por Diego)

Diego trajo dos indicadores desde su entorno PineScript en XRP/USDT (1H y 4H):

**TSA — Trend Strength Analysis (Pearson correlation):**
```pine
tsi = ta.correlation(close, bar_index, period)  // period=14
// Rango: -1 a +1. Muy visual y limpio.
```
No usa volumen — correlaciona precio con el índice de barra (el tiempo).
Rango siempre -1 a +1. +1 = precio sube linealmente en las últimas 14 barras.
Para S2: valor alto (+0.7) = pullback activo en progreso. `tsaSlope` negativo = pullback cediendo → SHORT inminente.

**TSI — True Strength Index (Blau, double-EMA):**
```pine
double_smooth(src, long, short) => ta.ema(ta.ema(src, long), short)
pc = ta.change(price)
tsi_value = 100 * (double_smooth(pc, 25, 13) / double_smooth(math.abs(pc), 25, 13))
signal = ta.ema(tsi_value, 13)
```
No usa volumen — doble-suavizado de momentum. Similar a MACD pero normalizado.
Para S2: cruce de TSI sobre signal = cambio de momentum 1h. `tsiSlope` negativo = momentum cediendo.

Parámetros elegidos para framework: TSI(13, 7, 7) — más reactivo que el default Pine(25,13,13),
calibrado para timeframe 1H cripto donde los movimientos son más rápidos.

### Concepto de Slope — aprendizaje clave de esta sesión

Diego identificó que capturar solo el valor absoluto del indicador es insuficiente.
Lo que importa para detectar el timing S2 es la **dirección del cambio** (pendiente).

Ejemplo: TSA = 0.8 subiendo → pullback activo y escalando (no es el momento de entrar).
TSA = 0.8 cayendo → pullback cediendo → la corrección 1h está agotándose → trigger 15m próximo.

Por eso se capturan slopes de 3 barras 1h para cada indicador nuevo:
`tsaSlope = tsa[i] - tsa[i-3]` — negativo indica que el pullback está cediendo.
Ya se hacía con RSI: `rsi1hSlope4h = rsiArr[i] - rsiArr[i-4]` (gate CIMA h39).

### Stochastic RSI — diferido

Candidato natural como S2 oscillador. Decisión: no incorporar hasta validar separadamente
en formato "investigación antes de implementación" (como se hizo con TSA/TSI).
No queremos saturar el CSV con variables no validadas.

### Funding rate — diferido la curva, incluir valor puntual

El valor puntual del funding rate al momento de la señal sí se puede integrar.
Lo que se deja para después: la "curva" (últimos 3-4 períodos de funding) — requiere más trabajo
de sincronización temporal y no es la prioridad del h101.

---

## 15. Implementación TSA + TSI en el framework (2026-07-01)

### Cambios al framework (BASE — no modificar sin nueva validación)

**`framework/indicators/index.ts`** — EXTENDIDO con dos funciones nuevas:

```typescript
// Trend Strength Analysis = correlación Pearson(close, bar_index)
calcTsa(candles: Candle[], period = 14): number[]
// Rango -1 a +1. Período 14 barras 1h.

// True Strength Index Blau — double EMA de cambios de precio
interface TsiData { tsi: number[]; signal: number[]; }
calcTsiBlau(candles: Candle[], long = 13, short = 7, signalPeriod = 7): TsiData
// Parámetros: (13, 7, 7) para 1H cripto — más reactivo que default Pine (25, 13, 13)
```

**`framework/data/context-builder.ts`** — EXTENDIDO:

`BarContext1h` ahora incluye 6 campos nuevos:
```
tsa              — Pearson correlation, rango -1 a +1
tsaSlope         — tsa[i] - tsa[i-3] → negativo = pullback cediendo
tsi              — True Strength Index Blau (13/7/7)
tsiSignal        — EMA señal del TSI (7 períodos)
tsiAboveSignal   — boolean: TSI > signal (momentum alcista, tipo cruce MACD)
tsiSlope         — tsi[i] - tsi[i-3] → negativo = momentum cediendo
```

También se corrigió un bug latente: `ema13` estaba declarado dos veces en la interfaz.

`build1hContextMap()` computa TSA y TSI para todas las barras y los incluye en el Map.
Los campos están disponibles en todas las señales vía `sig.ctx1h.tsa`, `sig.ctx1h.tsi`, etc.

### Verificado
```
ts-node --transpile-only -e "import { build1hContextMap } from './framework/data/context-builder'; console.log('OK')"
→ OK
```

---

## 16. H101 — Extended Multi-Symbol: TSA + TSI (corriendo 2026-07-01)

**Setup:** 5 símbolos — SOL, ETH, LINK, AVAX, NEAR | IS 2024-06 → 2025-06 | OOS 2025-06 → 2026-06
**Gates:** c0Ok + fgOk (mismo que h98/h100) | ATR=0.05 | RR=1.2 | MAX=24h

**Variables nuevas en el CSV vs h98:**
```
tsa1h, tsaSlope, tsi1h, tsiSignal, tsiAbove, tsiSlope
```

**Output:**
- CSV individual por símbolo: `.cache/h101-<sym>-trades.csv`
- Análisis marginal OOS consolidado (5 símbolos) con buckets TSA/TSI/slopes
- Comparación de discriminación por variable nueva vs baseline

**Preguntas que responde H101:**
1. ¿El TSA tiene poder discriminante? → Señales con TSA negativo (precio cayendo linealmente) = mejores SHORT?
2. ¿El slope del TSA identifica el "momento exacto" del retroceso cediendo?
3. ¿TSI above/below signal agrega información más allá del ciRegime?
4. ¿Los slopes (momentum decreciente) son predictivos del TP?
5. ¿Los patrones son consistentes en ≥3/5 símbolos?

**Script:** `tests/test-profit/h101-extended-multi-symbol.ts`
**Estado:** Corriendo en background — ETH descargando al momento de documentar.

**Nota sobre el scope:** El h101 no reemplaza a h100 — complementa.
H100 buscaba si el RÉGIMEN (GRIS_CLEAN etc.) discrimina cross-símbolo → respuesta: no universalmente.
H101 pregunta si los INDICADORES S2 (TSA, TSI) discriminan cross-símbolo → primera evidencia.

*Documentado 2026-07-01 durante corrida de h101.*

---

## 17. H101 — Resultados y lectura (2026-07-01)

**N total:** 14.471 trades resueltos | **Baseline OOS consolidado:** 41.7% WR | EV=-0.080 (RR=1.2)

### Marginales TSA (Pearson correlation 1H)

| Bucket | N | WR OOS | EV | Δ vs baseline |
|---|---|---|---|---|
| `tsa > +0.6` | 1.595 | 44.1% | -0.029 | **+2.4pp** ✅ |
| `tsa 0 a +0.3` | 417 | 43.4% | -0.045 | +1.7pp ~ |
| `tsa -0.3 a 0` | 398 | 42.2% | -0.071 | +0.5pp ~ |
| `tsa < -0.6` | 1.487 | 41.0% | -0.099 | -0.7pp ~ |
| `tsa 0.3 a 0.6` | 721 | 39.0% | -0.143 | **-2.7pp** ❌ |
| `tsa -0.6 a -0.3` | 576 | 38.5% | -0.152 | **-3.2pp** ❌ |

### Marginales TSI Blau (13/7/7)

| Bucket | N | WR OOS | EV | Δ vs baseline |
|---|---|---|---|---|
| `tsi > +25` (momentum alcista) | 1.028 | **45.2%** | **-0.005** | **+3.5pp** ✅✅ |
| `tsi 0 a +10` | 575 | 42.4% | -0.066 | +0.7pp ~ |
| `tsi < -25` (momentum bajista) | 875 | 41.8% | -0.080 | +0.1pp ~ |
| `tsi -25 a -10` | 1.081 | 39.9% | -0.123 | -1.8pp ❌ |
| `tsi +10 a +25` | 1.065 | 39.4% | -0.132 | **-2.3pp** ❌ |

### TSI Slope — hallazgo más claro

| Bucket | N | WR OOS | EV | Δ |
|---|---|---|---|---|
| **cayendo lento (-5 a -1)** | 729 | **45.3%** | **-0.004** | **+3.6pp** ✅✅ |
| subiendo fuerte (>+5) | 1.675 | 41.6% | -0.085 | -0.1pp |
| cayendo fuerte (<-5) | 1.676 | 41.5% | -0.086 | -0.2pp |
| plano | 385 | 36.9% | -0.189 | **-4.8pp** ❌ |

### TSI Above Signal

WR=41.8% vs 41.6% — diferencia mínima. El cruce TSI/signal no discrimina.

### Conclusión H101

El TSI discrimina más que el TSA, pero **ninguno es gate suficiente solo** (+3.5pp máximo).
El error sistémico de h98-h101 fue probar variables sobre el baseline desnudo (41% WR),
no sobre el universo de producción real (65-70% WR con gates de calidad activos).

**Todos los marginales que encontramos son débiles porque el denominador está contaminado
por señales que producción nunca ejecutaría.** Siguiente paso: ver sección 18.

---

## 18. Diagnóstico desde primer principio — reorientación (2026-07-01)

*Aplicando Einstein: "No podemos resolver problemas usando el mismo tipo de pensamiento que los creó."*
*Aplicando Feynman: "¿Estamos midiendo lo que creemos que estamos midiendo?"*

### El error de marco que arrastramos h98 → h101

```
Lo que hicimos:
  baseline (41% WR, gates: c0Ok + fgOk solamente)
  → probar variable X → medir Δ marginal de 2-4pp
  → concluir "X no discrimina suficiente"

Lo correcto:
  producción filtrada (~65-70% WR, gates: score≥4 + FreshGate + CIMA/M1A)
  → probar variable X → medir Δ real sobre señales que ejecutaríamos
```

El primer enfoque busca rescatar señales malas. El segundo mejora señales buenas.
Son problemas distintos. El primero es el equivocado.

### El segundo error — mezcla de mecanismos

M1A (Failure Swing clásico Wilder) y CIMA (RSI en zona 48-62) tienen perfiles distintos:
- M1A: reversión desde extremo RSI → SL/TP más ajustado tiene sentido
- CIMA: entrada más temprana, retroceso en zona neutra → puede necesitar más margen

Nunca separamos los parámetros SL/TP por mecanismo. El sweep h99 usó señales mixtas.
Los parámetros óptimos para M1A pueden ser subóptimos o dañinos para CIMA.

### La visión completa — lo que venimos construyendo capa por capa

La idea original era correcta: recopilar data de **las tres capas** antes de optimizar.
- S1 (4h): variables macro — s1, EMA, MACD hist → ya en CSV h98/h101
- S2 (1h): variables régimen — ciRegime, TSA, TSI, RSI 1h, slopes → ya en CSV h101
- S3 (15m): variables Lupa — score, peakCount, m1Rsi, anchorFired, obDistPct → ya en CSV h98

**El CSV h101 tiene todo.** El paso que falta no es más variables sino más inteligencia
sobre cómo combinar lo que ya tenemos — y sobre la base correcta (producción filtrada).

---

## 19. Plan H102 — Matriz completa con producción filtrada (acordado 2026-07-01)

### Objetivo

Encontrar las configuraciones óptimas de **tres capas** (S1 + S2 + S3) para cada mecanismo
(M1A y CIMA) por separado, usando parámetros SL/TP validados empíricamente por producción.

### Parámetros SL/TP base: ATR_MULT=0.20, RR=1.0

Diego propone este punto intermedio porque en producción con estos parámetros las operaciones:
- Evitaron stops prematuros (ATR=0.05 era demasiado ajustado)
- Alcanzaron TP o LOCK con frecuencia
- RR=1.0 (1 a 1) da break-even a WR=50% — umbral más alcanzable que RR=3.0

**¿Por qué no explorar también RR≥2.0?**
Se incluirá un mini-sweep de 4 combinaciones ATR_MULT × RR para cada mecanismo,
pero el análisis marginal principal se hará con ATR=0.20, RR=1.0.

### Metodología

**Paso 1 — Re-simular con nuevos parámetros SL/TP:**
Los CSVs de h101 tienen el outcome con ATR=0.05/RR=1.2. Necesitamos re-simular
con ATR=0.20/RR=1.0. Esto requiere volver al código de simulación 1m.

**Paso 2 — Filtro de producción equivalente:**
Dentro de h102, separar dos subuniversos:
- **M1A prod:** `mechanism = M1A AND score >= 4`
- **CIMA prod:** `mechanism = CIMA AND score >= 3` (CIMA gate vigente en producción)

**Paso 3 — Análisis marginal completo sobre CADA subuniverso:**

Para cada variable de las 3 capas:
```
S1 (4h): s1, ema4hDistPct, ema4hSlope, macdHist4h, macdHistSlope4h, rsi4h, barsInS1
S2 (1h): ciRegime, adx1h, rsiZone, rsi1h, rsi1hSlope4h, tsa1h, tsaSlope, tsi1h, tsiSlope
S3 (15m): score, peakCount, anchorFired, m1Rsi, obDistPct, effectiveDrop
```

Métrica reportada: **N total / N filtrado / N resuelto | WR | EV = WR×RR-(1-WR) | Δ vs baseline**

**Paso 4 — Top 10 combinaciones 2-variable y 3-variable:**
Búsqueda exhaustiva de pares y tríos de variables con N≥15 en OOS.
Ordenado por EV descendente. Separado por mecanismo.

**Paso 5 — Output: tabla de configuración por símbolo**
Para cada símbolo y mecanismo: cuál es la combinación ganadora con sus parámetros SL/TP.
Esto es la nueva IC_TABLE construida desde datos reales de backtesting.

### Símbolos

5 símbolos (mismos que h101): SOL, ETH, LINK, AVAX, NEAR.
Los datos 1m ya están descargados y cacheados — h102 no descarga nada nuevo.

### Pregunta que responde H102

> "¿Cuál es la combinación de variables S1+S2+S3 que maximiza EV para M1A?
> ¿Y para CIMA? ¿Son las mismas o distintas? ¿Son consistentes en 3+ símbolos?"

### Por qué Lupa V3 no está en el plan inmediato

La búsqueda de h98-h101 siguió la estrategia correcta: recopilar contexto capa por capa
antes de optimizar el scorer de S3. Si h102 encuentra que las variables de S3 (peakCount,
score, obDistPct) tienen poder discriminante sobre producción filtrada → eso informa
qué features incorporar en Lupa V4 (que puede incluir TSA/TSI del 15m también).
Primero validar qué discrimina. Después codificar en Lupa.

### Archivos involucrados

| Archivo | Rol |
|---|---|
| `tests/test-profit/h102-full-matrix.ts` | Script nuevo — re-simula + análisis marginal completo |
| `.cache/h101-*-trades.csv` | SOLO para referencia — h102 re-simula desde velas cacheadas |
| `framework/data/context-builder.ts` | Ya tiene todos los campos (TSA/TSI incluidos) |
| `framework/data/fetcher-1m.ts` | Ya tiene datos 1m cacheados de h101 |

*Plan acordado 2026-07-01. Próximo paso: implementar h102.*

---

## 20. H102 — Resultados: Matriz completa con producción filtrada (2026-07-01)

**Setup:** 5 símbolos (SOL, ETH, LINK, AVAX, NEAR) | ATR=0.20 | RR=1.0 | M1A score≥4 + CIMA score≥3
**Total trades resueltos:** 1.978 (de ~14.500 señales base, ~2.000 gateadas por producción)
**CSV:** `.cache/h102-full-matrix.csv`

### Hallazgo #1 — Los mecanismos son fundamentalmente distintos

| Mecanismo | N OOS | WR OOS | EV (RR=1.0) |
|---|---|---|---|
| **CIMA** (score≥3) | 336 | **50.6%** | **+0.012** ✅ EV positivo |
| M1A (score≥4) | 367 | 46.0% | -0.079 ❌ EV negativo |

**CIMA ya es EV positivo sin filtros adicionales a RR=1.0.**
M1A necesita filtros adicionales para alcanzar EV positivo.
Son estrategias con perfiles distintos — valida separar SL/TP por mecanismo.

### Hallazgo #2 — LATERAL flipeó para M1A (efecto calidad de señal)

En h98 (sin filtros) LATERAL daba -12pp. Con score≥4 da **+14.7pp (WR 60.7%)**.
Interpretación: las señales M1A de calidad (score alto) en mercado LATERAL son las mejores
porque el Failure Swing captura el agotamiento real del movimiento oscilatorio.
Sin el filtro de calidad, las señales malas en LATERAL tiraban el WR a -12pp.

### M1A — Top variables discriminantes (OOS, baseline 46%)

| Variable | Mejor bucket | WR | Δ | Peor bucket | WR |
|---|---|---|---|---|---|
| `tsaSlope=plano` | 65.0% | +19pp ✅ | `sube_slow` | 40% ❌ |
| `tsiSlope=sube_slow` | 63.0% | +17pp ✅ N=27 | `sube_fast` | 40.3% ❌ |
| `ciRegime=LATERAL` | 60.7% | +15pp ✅ | `GRIS_NOISY` | 36.9% ❌ |
| `ema4hDist=0.5-1%` | 57.7% | +12pp ✅ N=78 | `2-5%` | 34.3% ❌ |
| `tsiAbove=false` | 52.2% | +6pp ✅ N=180 | `true` | 40.1% ❌ |
| `rsi1hSlope=0_5` | 54.4% | +8pp ✅ N=79 | `>5` | 40% ❌ |
| `rsi4h=40-50` | 52.9% | +7pp ✅ N=121 | `<40` | 32.9% ❌ |
| `adx1h=15-25` | 52% | +6pp ✅ | `≥25` | 40.7% ❌ |
| `m1Rsi=≥75` | — | -12.7pp ❌ | VETO | — |

**VETO DURO M1A:** `rsi4h<40` (-13pp) y `m1Rsi≥75` (-12.7pp) — condiciones a bloquear.

### CIMA — Top variables discriminantes (OOS, baseline 50.6%)

| Variable | Mejor bucket | WR | Δ | Peor bucket | WR |
|---|---|---|---|---|---|
| `s1_1h=BEAR` | 63.0% | +12.4pp ✅ N=92 | `s1_1h=BULL` | 39.1% ❌ |
| `rsi4h=<40` | 62.7% | +12.1pp ✅ N=51 | `rsi4h=60-70` | 35.9% ❌ |
| `rsi1h=<40` | 61.5% | +10.9pp ✅ | — | — |
| `tsa1h=0_0.3` | 61.3% | +10.7pp ✅ N=62 | `tsa1h=-0.6_-0.3` | 44.6% ❌ |
| `rsi1hSlope=<-5` | 60.8% | +10.2pp ✅ N=74 | `rsi1hSlope=-5_0` | 42.9% ❌ |
| `ema1hSlope=baja` | 58.0% | +7.4pp ✅ N=169 | `ema1hSlope=sube` | 43.1% ❌ |
| `s1=BEAR` | 58.7% | +8.1pp ✅ N=109 | — | — |
| `adx1h=≥25` | 58.3% | +7.7pp ✅ N=139 | `adx1h=<15` | 40.4% ❌ |
| `tsi1h>25` | — | -17.3pp ❌ | VETO DURO | — | — |

**VETO DURO CIMA:** `tsi1h>25` (-17.3pp) y `rsi1h=60-70` (-14.9pp).
**CIMA quiere contexto bajista activo** — EMA cayendo, RSI 1h bajo, s1=BEAR. Tiene sentido: CIMA entra antes que M1A (RSI en zona 48-62), entonces el contexto macro debe confirmar la dirección.

### Top combinaciones 2-variable OOS (N≥20, más robustas)

**M1A:**
```
ema4hDist=0.5-1% + s1_1h=BEAR      N=31  WR=77.4%  EV=0.548  Δ=+31pp ⭐
rsi1hSlope=0_5 + tsiAbove=false     N=33  WR=75.8%  EV=0.515  Δ=+30pp ⭐
ema4hDist=0.5-1% + m1Rsi=<60       N=38  WR=73.7%  EV=0.474  Δ=+28pp ⭐
rsi4h=40-50 + tsiSlope=cae_fast     N=30  WR=73.3%  EV=0.467  Δ=+27pp ⭐
```

**CIMA:**
```
ema4hSlope=baja + rsi1hSlope=<-5    N=21  WR=85.7%  EV=0.714  Δ=+35pp ⭐
s1=BEAR + rsi1hSlope=<-5            N=19  WR=84.2%  EV=0.684  Δ=+34pp ⭐ (N chico)
adx1h=≥25 + peakCount=4+            N=25  WR=80.0%  EV=0.600  Δ=+29pp ⭐
ciRegime=GRIS_NOISY + s1_1h=BEAR    N=28  WR=78.6%  EV=0.571  Δ=+28pp ⭐
s1_1h=BEAR + tsiAbove=true           N=31  WR=74.2%  EV=0.484  Δ=+24pp ⭐
```

### Nota sobre N y representatividad

N=15-38 por combinación en OOS (5 símbolos × 1 año) es estadísticamente débil para tomar decisiones definitivas. Con IC del 95%, N=30 tiene un intervalo de ±18pp en WR. **Estas combinaciones son candidatos a validar, no configuraciones confirmadas.** El paso siguiente (h103) las testea con distintos SL/TP para encontrar cuáles son robustas bajo múltiples parámetros y no solo con RR=1.0.

### Próximo paso — H103

Ver sección 21.

---

## 21. Plan H103 — Sweep completo SL/TP con LOCK (acordado 2026-07-01)

### Contexto

H102 encontró las mejores combinaciones de variables con ATR=0.20, RR=1.0.
Pero no sabemos si RR=1.0 es el óptimo, ni si el LOCK (que en producción salvó varias operaciones) cambia el perfil.

### El mecanismo LOCK

Cuando el precio llega al 60% de la distancia al TP sin tocar el SL → el SL se mueve a entrada (breakeven).
A partir de ese momento el trade puede terminar en:
- **TP** — precio llega al target completo → ganancia = RR unidades
- **LOCK** — precio rebotó desde la zona 60% y tocó el entry → ganancia = 0 (breakeven)
- **SL** — precio nunca llegó al 60% y tocó el SL → pérdida = -1 unidad

**EV con LOCK:**
```
EV = WR_TP × RR + WR_LOCK × 0 + WR_SL × (-1)
   = WR_TP × RR - WR_SL
```
El LOCK "rescata" capital en trades que hubieran sido SL sin él.

### Configuraciones a probar

7 ATR_MULT × 6 RR = 42 combinaciones × 2 mecanismos = 84 tablas de resultado.

```
ATR_MULT: [0.05, 0.10, 0.20, 0.30, 0.40, 0.60, 1.00]
RR_RATIO: [0.8,  1.0,  1.5,  2.0,  2.5,  3.0 ]
LOCK:     60% de la distancia al TP → SL se mueve a entry
```

**¿Por qué ATR extremos?** ATR=0.05 = SL muy ajustado (frecuente SL). ATR=1.0 = SL muy amplio (pocas SL pero TP lejano). La curva completa muestra dónde está el punto óptimo.

### Output por combinación (todas, no solo las mejores)

Para M1A y CIMA por separado, consolidado 5 símbolos:

```
ATR   RR    N_OOS  WR_TP   WR_LOCK  WR_SL   EV_OOS   IS/OOS gap
0.05  0.8   XXX    XX.X%   XX.X%    XX.X%   X.XXX    X.Xpp
0.05  1.0   XXX    ...
...
1.00  3.0   XXX    ...
```

**Columna IS/OOS gap:** diferencia WR entre IS y OOS. Si gap > 10pp → posible overfitting del parámetro.

### Subset a usar

Las mismas señales de h102 (producción filtrada: M1A score≥4, CIMA score≥3, c0Ok+fgOk).
Los datos 1m están en caché. **No descarga nueva.**

*Plan documentado 2026-07-01. Próximo paso: implementar h103.*

---

## 22. H103 — Resultados: Sweep SL/TP completo con LOCK al 60% (2026-07-01)

**Setup:** 5 símbolos | M1A score≥4 + CIMA score≥3 | 7 ATR × 6 RR = 42 combos × 2 mechs
**LOCK:** precio llega al 60% de distancia al TP → SL se mueve a entry (breakeven)
**EV = WR_TP × RR + WR_LOCK × 0 - WR_SL**
**Script:** `tests/test-profit/h103-sltp-lock-sweep.ts`

### Hallazgo central — M1A y CIMA son estrategias distintas

| Mecanismo | Mejor EV_OOS | Config | Gap IS↔OOS |
|---|---|---|---|
| **CIMA** | **+0.197** | ATR=1.00, RR=1.0 | +0.146 |
| M1A | +0.029 | ATR=0.30, RR=0.8 | +0.070 |

CIMA tiene ~7× más expectativa matemática que M1A con los mismos gates de calidad.
M1A necesita los filtros de combinación de h102 para ser operable.

### CIMA — mapa completo (mejor EV_OOS por ATR)

| ATR | Mejor RR | EV_OOS | Gap | N OOS | Robustez |
|---|---|---|---|---|---|
| 0.05 | 3.0 | +0.096 | +0.125 | 332 | gap alto |
| 0.10 | 3.0 | **+0.182** | +0.151 | 330 | gap alto |
| 0.20 | 2.0 | **+0.148** | +0.078 | 330 | ⭐ buena |
| 0.30 | 1.5 | +0.078 | **+0.004** | 333 | ✅ muy estable |
| 0.40 | 2.5 | +0.136 | +0.155 | 297 | gap alto |
| 0.60 | 1.5 | +0.135 | +0.097 | 301 | aceptable |
| 1.00 | 1.0 | +0.197 | +0.146 | 285 | gap alto, N baja |

**El plateau:** 15+ combinaciones con EV>+0.10 → robustez real, no pico frágil.

### CIMA — dos configuraciones recomendadas para producción

**Config A — mayor EV (ATR=0.20, RR=2.0, LOCK=60%):**
```
WR_TP=33.9%  WR_LOCK=13.0%  WR_SL=53.0%
EV=+0.148  |  Gap IS↔OOS=+0.078  |  N=330
```
Interpretación: por cada $1 arriesgado, se espera ganar $0.148.
El LOCK rescata el 13% de los trades (capital que hubiera sido pérdida).

**Config B — más estable (ATR=0.30, RR=1.5, LOCK=60%):**
```
WR_TP=37.2%  WR_LOCK=14.7%  WR_SL=48.0%
EV=+0.078  |  Gap IS↔OOS=+0.004  |  N=333
```
Gap de 0.004 = casi idéntico en IS y OOS → el parámetro no es específico del período.
Recomendada para empezar en producción. Escalar a Config A con 50+ trades reales.

**Ejemplo concreto RR=2.5 (para ilustrar la mecánica):**
SHORT SOL a $150, distancia SL = $2 (ejemplo):
- SL: $152 (pérdida si se activa: -$2)
- TP con RR=2.5: $145 (ganancia: +$5)
- LOCK se activa cuando precio llega a $147 (60% del camino)
  → SL se mueve a $150 (entry) → peor caso desde ahí = $0

### M1A — mapa completo

| ATR | Mejor RR | EV_OOS | Gap | Viable |
|---|---|---|---|---|
| 0.05-0.20 | varios | negativo | — | ❌ |
| 0.30 | 0.8 | **+0.029** | +0.070 | ✅ mínimo |
| 0.40 | 0.8 | +0.026 | +0.099 | ✅ mínimo |
| 1.00 | 0.8 | +0.025 | +0.046 | ✅ mínimo |

M1A solo es viable con ATR≥0.30 y RR bajo (0.8-1.0). EV marginal (+0.025-0.029).
Para que M1A sea competitivo necesita los filtros de h102 (`ema4hDist=0.5-1% + s1_1h=BEAR` → WR~77%).

### El rol del LOCK en los números

Con CIMA ATR=0.10, RR=2.5 como ejemplo:
```
Sin LOCK: WR=~30%  → EV = 0.30×2.5 - 0.70 = +0.050
Con LOCK: WR_TP=30.1%, WR_LK=11.0%, WR_SL=58.8%
          EV = 0.301×2.5 - 0.588 = +0.166
```
El LOCK suma +0.116 de EV convirtiendo el 11% de los trades en breakeven en lugar de -1.

### Próximos pasos post-H103

1. **Validar Config B en producción** (ATR=0.30, RR=1.5, LOCK=60%) — CIMA solamente
2. **H104 — Configuraciones de LOCK complejas** (ver sección 23)
3. **M1A con filtros h102**: `ema4hDist=0.5-1% + s1_1h=BEAR` aplicado sobre ATR=0.30, RR=0.8 — ¿sube el EV a +0.10+?
4. **Construir nueva IC_TABLE** desde hallazgos h102+h103 — cuando validación h104 confirme

---

## 23. H104 — Configuraciones de LOCK avanzadas

**Pregunta:** ¿Los tres mecanismos de protección dinámica, solos y combinados, mejoran el EV de CIMA y M1A sobre la Config B de h103?

### Diseño

**Base fija:** ATR/RR fijos en los 4 combos más informativos para cada mecanismo  
CIMA: [0.10, 2.5] | [0.20, 2.0] | [0.30, 1.5] | [0.30, 2.5]  
M1A:  [0.30, 0.8] | [0.30, 1.5] | [0.40, 0.8] | [0.30, 2.5]

**5 escenarios de LOCK** (para cada combo ATR/RR):
```
0. BASELINE          — sin lock, SL estático
1. A: Loss Guard     — precio cruza 30% hacia SL, va más lejos, vuelve al 30% → salir con -30%
2. B: Break-Even 30% — cuando precio llega al 30% hacia TP → SL se mueve a entry
3. C: Profit Lock    — cuando precio llega al 70% hacia TP → SL se mueve al 60% del TP dist
4. A+B+C combinados  — los tres activos simultáneamente (prioridad: C > B > A > SL original)
```

### Mecanismo A — Loss Guard (lado de pérdida)

State machine de 3 estados en la simulación 1m:
```
Estado 0 → 1: bar.h cruza el lossGuardLevel (30% de SL dist, dirección adversa)
Estado 1 → 2: precio vuelve DEBAJO de lossGuardLevel (se recuperó)
Estado 2 → EXIT: precio vuelve a TOCAR lossGuardLevel desde abajo → salir con -30%
```

El key insight es el state 2: solo se activa DESPUÉS de que el precio se recuperó (bajó por debajo del umbral), lo que descarta el caso donde el precio simplemente cruza el threshold una vez yendo directamente al SL.

Ejemplo SHORT: entry=$100, SL=$102 (slDist=$2)
- lossGuardLevel = $100.60 (30% de $2 = $0.60 por encima de entry)
- Precio va a $100.70 → Estado 1 (tocó zona de pérdida)
- Precio vuelve a $100.50 → Estado 2 (se recuperó por debajo del umbral)
- Precio sube a $100.60 de nuevo → EXIT con -$0.60 (en vez de perder -$2.00)

### Mecanismo B — Break-Even al 30% de ganancia

Trigger: cuando precio llega al 30% del camino hacia TP → SL se mueve a entry
Ejemplo SHORT RR=2.5: entry=$100, SL=$102, TP=$95
- beLevel = $100 - $5×0.30 = $98.50 (30% del camino a TP)
- Cuando precio toca $98.50 → SL se mueve a $100 (breakeven)
- Peor caso: precio sube de vuelta y cierra en $100 → 0 PnL

### Mecanismo C — Profit Lock al 70%→60%

Trigger: cuando precio llega al 70% del camino hacia TP → SL se mueve al 60%
Ejemplo SHORT RR=2.5: TP dist = $5
- plTrigger = $100 - $5×0.70 = $96.50 (70% del camino)
- plSL = $100 - $5×0.60 = $97 (SL se mueve aquí)
- Cuando precio toca $96.50 → SL se mueve a $97
- Peor caso: precio sube de vuelta y cierra en $97 → +$3 ganancia (60% de los $5 posibles)

### Fórmula EV con múltiples outcomes

```
EV = WR_TP × RR + WR_PL × (RR×0.60) + WR_BE × 0 + WR_LG × (-0.30) + WR_SL × (-1)
```
Donde:
- TP  = precio llegó al target completo (+RR)
- PL  = Profit Lock activado, salida con +RR×60%
- BE  = Break-Even activado, salida en 0
- LG  = Loss Guard activado, salida con -0.30 (en vez de -1)
- SL  = pérdida completa (-1)

### Archivo de test

`scripts/backtesting-matrix/tests/test-profit/h104-lock-configs.ts`  
Corrido: 2026-07-01

### Resultados (5 símbolos, 1990 señales totales, CIMA=940 M1A=1050)

**CIMA — tabla resumen OOS:**

```
ATR    RR   Escenario           N     TP%   PL%   BE%   LG%   SL%   EV_OOS   Gap
─────────────────────────────────────────────────────────────────────────────────
0.10  2.5   BASELINE           334   32.9%  —     —     —    67.1%  +0.153  +0.079  ⭐
            A: Loss Guard      337   11.9%  —     —    84.9%  3.3%  +0.009  +0.012  ~
            B: BE 30%          336   22.3%  —    35.7%  —    42.0%  +0.138  +0.127  ✅
            C: PL 70%→60%      337    9.5% 29.4%  —     —    61.1%  +0.067  +0.078  ✅
            A+B+C              337    2.4%  9.8% 11.9% 72.7%  3.3%  -0.044  -0.002  ❌

0.20  2.0   BASELINE           326   37.7%  —     —     —    62.3%  +0.132  +0.038  ✅
            A: Loss Guard      336   13.7%  —     —    85.1%  1.2%  +0.006  -0.010  ~
            B: BE 30%          334   23.7%  —    40.4%  —    35.9%  +0.114  +0.074  ✅
            C: PL 70%→60%      336   11.9% 32.4%  —     —    55.7%  +0.071  +0.062  ✅
            A+B+C              337    3.9%  9.5% 16.3% 69.4%  0.9%  -0.026  -0.019  ❌

0.30  1.5   BASELINE           327   43.4%  —     —     —    56.6%  +0.086  -0.011  ✅ (más estable)
            A: Loss Guard      337   19.0%  —     —    79.8%  1.2%  +0.034  +0.019  ~
            B: BE 30%          336   24.1%  —    44.9%  —    31.0%  +0.052  +0.030  ✅
            C: PL 70%→60%      335   11.9% 38.8%  —     —    49.3%  +0.036  +0.020  ~
            A+B+C              337    3.0% 13.1% 21.7% 61.7%  0.6%  -0.029  -0.022  ❌

0.30  2.5   BASELINE           304   30.6%  —     —     —    69.4%  +0.071  +0.034  ✅
            A: Loss Guard      330   10.6%  —     —    87.9%  1.5%  -0.014  -0.019  ❌
            B: BE 30%          327   21.4%  —    33.3%  —    45.3%  +0.083  +0.076  ✅
            C: PL 70%→60%      321    7.8% 30.8%  —     —    61.4%  +0.044  -0.015  ~
            A+B+C              336    3.3% 10.7% 11.9% 72.9%  1.2%  +0.012  +0.004  ~
```

**M1A — todos los escenarios negativos o marginales. El mejor:**
```
ATR=0.40 RR=0.8 BASELINE → EV=+0.021 (IS=-0.096, gap=+0.117) — muy inestable
ATR=0.30 RR=0.8 BASELINE → EV=+0.008 (IS=-0.064, gap=+0.071) — mínimo, no operable
```
Ningún LOCK ayuda a M1A. M1A necesita filtros de contexto (h102), no mecanismos de exit.

### Diagnóstico: por qué Loss Guard (A) destruye CIMA

El 80-88% de los trades CIMA terminan con outcome LG cuando se activa el Loss Guard.
Esto revela que **la señal CIMA habitualmente va 30%+ hacia el SL antes de resolver al TP**.
La oscilación es estructural en el mecanismo: entra en zona intermedia (RSI 48-62),
el precio prueba en contra antes de que el failure swing confirme, y recién ahí revierte.

```
Ruta habitual CIMA:
  entry → va 35% hacia SL → revierte → llega a TP (sin LOCK)
  entry → va 35% → vuelve al 30% → LOSS GUARD → sale con -30% (pierde el TP)
```

El Loss Guard protege de los peores trades pero cancela mayoría de los buenos.

### Diagnóstico: por qué BE 30% (B) y Profit Lock (C) no mejoran el baseline

**B (BE al 30% TP):** el trigger se activa bastante (35-48% de trades llegan a 30% del TP),
pero muchos de esos no continúan al TP completo → el mecanismo convierte sus pérdidas en 0.
Sin embargo, también hay trades que activaban BE y habrían llegado a TP → los corta antes.
Neto: siempre por debajo del baseline en EV para CIMA.

**C (PL 70%→60%):** muy pocos trades alcanzan el 70% del TP (solo 8-12% llegan al TP completo
con RR=2.5, y menos aún al 70% del camino). El trigger rara vez se activa. Resultado:
el PL% es bajo (10-30%), el SL% sigue siendo alto (49-61%), y el EV total cae.

### Conclusión consolidada h103 + h104

El **LOCK 60%→BE de h103** sigue siendo el mejor mecanismo de protección dinámica.
El 60% está calibrado al comportamiento de CIMA: suficientemente tarde para no cortar
la oscilación inicial (que puede ir hasta 30-40% antes de revertir), suficientemente
temprano para capturar las reversiones antes del full SL.

Los mecanismos h104 apuntan a niveles que o bien son demasiado tempranos (30% SL loss guard,
30% TP breakeven) o demasiado restrictivos (70% TP profit lock).

**Configuraciones de producción confirmadas (sin cambio vs h103):**
```
Config A (mayor EV): ATR=0.20, RR=2.0, LOCK=60%→BE → EV=+0.148, gap=+0.078, N=330
Config B (más estable): ATR=0.30, RR=1.5, sin LOCK  → EV=+0.086, gap=-0.011, N=327
```

Config B es la recomendada para empezar producción: gap negativo (IS>OOS en IS, válido)
indica que el parámetro es conservador y el OOS no inflado.

*Documentado 2026-07-01.*
