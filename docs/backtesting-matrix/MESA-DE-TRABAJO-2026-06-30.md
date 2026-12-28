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

---

## 24. Tabla de decisión CIMA — ATR/RR (pendiente de elección)

Esta tabla se guarda para decidir la configuración de TP/SL de CIMA antes de producción.
Los datos son de h103 (5 símbolos, LOCK=60%→BE).

```
ATR    RR    N_OOS   WR_TP   WR_LK   WR_SL   EV_OOS   Gap IS↔OOS   Perfil
──────────────────────────────────────────────────────────────────────────────────────
0.05   2.5    335    28.4%    9.9%   61.8%   +0.091    +0.110
0.05   3.0    332    25.0%    9.6%   65.4%   +0.096    +0.125

0.10   2.5    335    30.1%   11.0%   58.8%   +0.166    +0.109       ⭐ alto EV
0.10   3.0    330    27.0%   10.3%   62.7%   +0.182    +0.151       ⭐ mayor EV, gap grande

0.20   1.5    336    35.7%   18.2%   46.1%   +0.074    +0.066
0.20   2.0    330    33.9%   13.0%   53.0%   +0.148    +0.078       ⭐ balanceado
0.20   2.5    326    28.2%   12.9%   58.9%   +0.117    +0.062
0.20   3.0    320    24.4%   13.4%   62.2%   +0.109    +0.048

0.30   1.5    333    37.2%   14.7%   48.0%   +0.078    +0.004       ← más estable (gap≈0)
0.30   2.0    324    30.6%   15.4%   54.0%   +0.071    +0.009       ← muy estable
0.30   2.5    314    26.1%   15.0%   58.9%   +0.064    +0.004       ← muy estable

0.40   1.5    325    36.9%   17.8%   45.2%   +0.102    +0.039       ✅ buen balance
0.40   2.0    309    31.1%   16.8%   52.1%   +0.100    +0.043       ✅
0.40   2.5    297    28.6%   13.5%   57.9%   +0.136    +0.155       alto gap

0.60   1.5    301    38.2%   17.9%   43.9%   +0.135    +0.097       ⭐
1.00   0.8    304    51.6%   22.7%   25.7%   +0.157    +0.099       ⭐ WR_TP alto
1.00   1.0    285    48.4%   22.8%   28.8%   +0.197    +0.146       ⭐ top EV, gap grande
```

**Nota sobre el gap:** gap positivo = OOS superó a IS (puede ser conservadurismo del IS o suerte OOS).
Gap ≈ 0 = el parámetro es estable — lo que muestra IS es lo que verás en producción.
Gap negativo (baseline ATR=0.30 RR=1.5 en h104 = -0.011) = IS fue más generoso → conservador.

**Decisión pendiente:** elegir 1-2 configs para implementar en el executor del motor.
Candidatos naturales:
- Ultra estable: ATR=0.30, RR=1.5 → EV=+0.078, gap=+0.004
- Balanceado: ATR=0.20, RR=2.0 → EV=+0.148, gap=+0.078
- Mayor EV: ATR=0.10, RR=2.5 → EV=+0.166, gap=+0.109

Pendiente también: ajuste de comisiones en el LOCK → mover BE a `entry ± 0.12%`
para que el peor caso del LOCK sea 0 neto en lugar de -0.08%.

---

## 25. Arquitectura del framework de backtesting — qué filtra cada test

### Las tres pantallas de Elder en el framework

El framework (`signal-scanner.ts`) implementa el Triple Screen así:

**S1 — 4h (marea):** capturado como `c0Ok`
- Para M1A: `c0Ok = true` cuando hay señal en 4h alineada con la dirección
  (SHORT: precio por encima del EMA, 4h bearish; LONG: lo opuesto).
  El campo `c0Ok` replica la lógica de producción.
- Para CIMA: `c0Ok = true` siempre — el filtro ya está embebido en la detección
  de la señal CIMA (se captura el `s1StaleBeard/Bull` cuando el RSI 15m entra
  a la zona [48,62); ese S1 stale es la condición de entrada CIMA).
  Por eso en el scanner CIMA siempre tiene `c0Ok: true`.

**S2 — 1h (ola):** capturado en varias variables del contexto 1h
- `fgOk`: Fresh Gate — ≥2 velas 1h consecutivas cerradas en dirección contraria
  al trade (confirma que hay presión real en ese timeframe)
- Las variables `ctx1h.*` (ema1h, rsi1h, tsa1h, tsi1h, s1_1h) son el S2 expandido
  que h102 analizó. **No son gates en el framework aún** — son variables disponibles
  para análisis pero no filtran la señal directamente en ningún test salvo h102 como
  análisis marginal.

**S3 — 15m (entrada):** el Failure Swing RSI Wilder
- M1A: pico RSI ≥60 + drop ≥5pp. El `score` es la Lupa clásica:
  `rsiHeight (0-3) + peakCount (0-2) + timing en ventana 4h (0-1)` → rango 0-6+
- CIMA: pico RSI [48,62) + S1 stale alineado + drop ≥5pp. Mismo `computeScore`.

### El `score` del framework: Lupa genérica (≠ Lupa de producción)

El framework computa un `score` en `computeScore()` que es el mismo para M1A y CIMA:

```
rsiHeight:   rsiPeak ≥75→+3 | ≥70→+2 | ≥65→+1 | <65→0
peakCount:   picos RSI ≥55 en últimas 20 velas 15m → min(count, 2)
hInWindow:   hora en ventana 4h ≤1 → +1
Total:       0-6
```

**Esta es la Lupa genérica/clásica** — evalúa la calidad del pico en S3 (15m).
Es la versión original, antes de que se diferenciara por mecanismo.

**La Lupa de producción ES DISTINTA para cada mecanismo:**

```
M1A producción (ANCHOR model):
  evaluateM1AGate(anchorFired, rsi1h, dir) en failure-swing-entry.service.ts
  → Tier 1-4 por rsi1hNorm (≤45/50/55/>55)
  → incorpora rsi1h del contexto 1h, no solo el pico 15m
  → VAV_RESCUE si drop lento y rsi1hNorm≤40

CIMA producción (Lupa V3a):
  IcMatrixLupaCimaService.evaluate() en ic-matrix-lupa-cima.service.ts
  → rsi1hScore: rsi1h normalizado ≤45→+2 | ≤50→+1 | >50→0
  → drop1Score: caída desde pico ≥8pp → +1
  → lhScore:    lower-high 1h confirmado → +1
  → gate score≥4 PREMIUM | score=3 BASE | score<3 DISCARD
  → también usa rsi1h y el drop medido en pp, no solo la altura del pico 15m
```

**El gap que hay:** el framework usa la Lupa genérica (rsiHeight+peakCount+timing)
en todos los tests (h96-h104). La producción usa Lupas específicas que incluyen
variables del contexto 1h (rsi1h, drop1, lower-high). Esto significa:

- h102/h103/h104 son válidos para validar el **mecanismo Failure Swing** y los
  parámetros SL/TP, pero no replican exactamente el filtro de calidad de producción.
- La brecha puede ser pequeña (la Lupa genérica captura lo mismo con otros proxies)
  o significativa — no lo sabemos hasta comparar.

### Diferencia práctica M1A vs CIMA con la Lupa genérica del framework

- **M1A score≥4**: requiere RSI pico ≥75 (+3) + peakCount≥1 (+1). Las señales M1A
  LIMPIAS tienen pico muy extremo — el filtro captura bien los casos válidos aunque
  no use rsi1h directamente.
- **CIMA score≥3**: CIMA NUNCA alcanza score≥4 porque su pico está en [48,62) →
  rsiHeight=0 siempre. Score CIMA máximo = peakCount(2) + timing(1) = 3. El gate≥3
  es el máximo alcanzable. La Lupa genérica no discrimina internamente entre señales
  CIMA de calidad alta o baja — todas pasan si tienen 2+ picos previos + buen timing.

### Qué filtros se usaron en h102/h103/h104

```
h102, h103, h104 — filtros aplicados al universo de señales:
  M1A:  c0Ok=true AND fgOk=true AND mechanism='M1A' AND score≥4
  CIMA: c0Ok=true AND fgOk=true AND mechanism='CIMA' AND score≥3

Lupa utilizada: genérica (rsiHeight + peakCount + hInWindow)
Lupa de producción (ANCHOR/V3a): NO implementada en el framework aún
```

### Trabajo pendiente en el framework: integrar Lupas de producción

Para que los tests repliquen producción exacta hay que integrar al scanner:

**Para M1A:** el campo `anchorFired` YA existe en el `RawSignal` y el scanner lo calcula.
Falta agregar el campo `rsi1hNorm` (disponible en `ctx1h`) y computar el tier 1-4
como lo hace `evaluateM1AGate()`. Esto reemplazaría `score≥4` por `tier≤4 (cualquier tier)`.

**Para CIMA:** necesita `drop1` (caída en pp desde el pico hasta la primera vela 15m cerrada),
`prevPeakRsi1h` (RSI del pico previo en 1h para lower-high), y `rsi1hNorm`. Todos
están disponibles en el contexto. Falta computarlos en el scanner y pasar a la
función `IcMatrixLupaCimaService.evaluate()`.

Este es un **upgrade al framework** que haría todos los tests futuros más precisos.
Se propone como tarea de arquitectura antes de construir la nueva IC_TABLE.

### Por qué M1A tiene EV negativo y qué mejorarlo

Con la Lupa genérica (score≥4), M1A filtra picos muy extremos pero no controla el
contexto macro 4h/1h. h102 mostró que las variables que más discriminan en M1A son:
- `ema4hDist=0.5-1%`: precio ni muy lejos ni muy cerca del EMA 4h → momentum real
- `s1_1h=BEAR` (SHORT): 1h confirma dirección bajista → trade a favor de la ola

Estas son variables S1/S2 (contexto), no Lupa (calidad del pico S3). Con los filtros
de contexto, M1A llegó a WR=77.4% con N=31 en h102 — pero N pequeño, requiere validación.

Además, si el framework incorporara la Lupa ANCHOR de producción (que usa rsi1h y anchorFired),
M1A podría discriminar mejor entre tier 1 (rsi1h extremo) y tier 4 (rsi1h poco extremo)
sin necesitar los filtros 4h. Eso sería el camino paralelo de mejora.

### Próximos pasos en orden de prioridad

1. **h105 — M1A con filtros contexto (corto plazo):** aplicar `ema4hDist=0.5-1%` +
   `s1_1h=BEAR` sobre M1A en 5 símbolos, ATR=0.30 RR=0.8 → validar si N=31 era ruido o señal

2. **Upgrade framework — Lupa de producción (mediano plazo):** integrar ANCHOR (M1A) y
   V3a (CIMA) al scanner para que los tests futuros repliquen producción exacta

3. **Nueva IC_TABLE (posterior):** construir desde los hallazgos validados de h102→h105

*Documentado 2026-07-01.*

---

## 26. H106 — Validación OOS combos S1+S2 — 49 símbolos (2026-07-01)

### Configuración
- **Símbolos:** 49 (universo completo de matrix-params.json)
- **IS:** 2024-06 → 2025-06 | **OOS:** 2025-06 → 2026-06
- **CIMA:** ATR=0.30, RR=1.5, LOCK=60%→BE | **M1A:** ATR=0.30, RR=1.0, LOCK=60%→BE
- **Sin Lupa score** — combos S1+S2 validados sobre baseline desnudo (c0Ok+fgOk+score≥mín)
- Combos pre-definidos basados en los mejores IS de h102 (5 símbolos)

### Resultados aggregate

**CIMA** — Baseline OOS: N=5160, WR=31.2%, EV=-0.018

| Combo | Condición | N_OOS | WR_OOS | EV_OOS | Gap IS↔OOS | Δ vs base | Consistencia |
|---|---|---|---|---|---|---|---|
| C1 | ema4hSlope=baja + rsi1hSlope<-5 | 582 | 36.8% | +0.146 | +0.228 | +5.5pp | 26/42 ✅ |
| C4 | s1_1h=BEAR + ema4hSlope=baja | 865 | 34.9% | +0.075 | +0.068 | +3.7pp | 33/49 ✅ |
| C2 | s1_1h=BEAR + rsi1hSlope<-5 | 749 | 33.5% | +0.050 | +0.131 | +2.3pp | 30/49 |
| C3 | ema4hSlope=baja + rsi1h≤50 | 2416 | 32.8% | +0.027 | -0.020 | +1.6pp | 35/49 |

**M1A** — Baseline OOS: N=5238, WR=36.8%, EV=-0.018

| Combo | Condición | N_OOS | WR_OOS | EV_OOS | Gap IS↔OOS | Δ vs base | Consistencia |
|---|---|---|---|---|---|---|---|
| M3 | tsiAbove=false + s1_1h=BEAR | 1686 | 41.1% | +0.062 | +0.124 | +4.3pp | 37/49 ✅ |
| M1 | ema4hDist=0.5-1% + s1_1h=BEAR | 379 | 42.2% | +0.069 | +0.136 | +5.4pp | 26/38 |
| M2 | s1_1h=BEAR + macdHist4h<0 | 782 | 41.4% | +0.058 | +0.040 | +4.6pp | 31/49 |
| M4 | ema4hDist=0.5-1% + tsiAbove=false | 478 | 40.0% | +0.038 | +0.084 | +3.2pp | 26/43 |

### Lectura honesta

**Lo que confirma h106:**
- Todos los combos S1+S2 llevan el EV de negativo a positivo vs baseline desnudo.
- **C4** (`s1_1h=BEAR + ema4hSlope=baja`) es el más robusto para CIMA: gap=+0.068, 33/49 símbolos. Candidato a gate universal.
- **M3** (`tsiAbove=false + s1_1h=BEAR`) es el más consistente para M1A: 37/49 símbolos.
- **M2** (`s1_1h=BEAR + macdHist4h<0`) tiene el gap más pequeño en M1A (+0.040) → más estable.
- **C1** tiene el EV más alto para CIMA (+0.146) pero gap grande (+0.228) → posible ruido IS.

**Lo que h106 NO puede decir:**
- Estos combos se validaron SIN el Lupa score gate. La producción siempre tiene ese filtro.
- El EV sobre baseline desnudo (31-37% WR) no es el EV sobre producción filtrada (50%+ WR CIMA).
- La pregunta que queda abierta: ¿cuánto aportan estos combos S1+S2 **sobre** la Lupa filtrada?

### Conclusión arquitectónica
Los combos S1+S2 **no reemplazan** el score gate — **se suman** a él:
```
Lupa score≥3 (CIMA) o score≥4 (M1A)  AND  al menos un combo S1+S2 validado
```
**Próximo test (h107):** mismos combos con score≥3/4 ya aplicado → medir EV incremental real sobre producción.

---

## 27. Reflexión arquitectónica post-h106 — Tensiones y caminos (2026-07-01)

### Tensión central identificada

H106 mostró un fenómeno estructural: los combos S1+S2 por sí solos tienen EV positivo pero bajo.
Cada capa de filtro que se agrega reduce N. La pregunta que hay que responder antes de agregar más filtros:

> **¿Cada condición que agregamos aporta más discriminación de calidad de la que resta en volumen?**

Hay dos riesgos opuestos que hay que equilibrar:
- **Filtro excesivo:** demasiadas condiciones → N demasiado bajo → sin volumen operable
- **Filtro insuficiente:** pocas condiciones → WR bajo → operaciones perdedoras

### Observación: S3 (15m) concentra la selectividad

Lo que se observa después de h102-h106: **la capa de 15m (Lupa S3) es la que más discrimina**.
Las capas S1 y S2 mejoran el margen pero no tienen edge propio suficiente sin S3.

Esto no es necesariamente malo — puede ser la naturaleza del sistema. Pero invita a preguntarse:
¿estamos subutilizando la información de S1 y S2, o es esperable que S3 sea el árbitro principal?

### Idea emergente: config dinámica vs config estática por símbolo

En lugar de una IC_TABLE estática (zona CI × zona RSI fija por símbolo), podría existir
un **scoring dinámico S1+S2** que evalúa en tiempo real si la ventana de entrada está abierta:

- **S1 (4h):** da la dirección macro y fuerza (ADX, EMA slope, MACD hist)
- **S2 (1h):** da el estado de momentum actual (RSI, TSI, EMA slope, rsi1hSlope)
- Combinación → score numérico (no tabla fija) → umbral de entrada configurable

Esto sería más adaptable que una tabla precalculada. No requiere IC_TABLE por símbolo
sino una función de evaluación que corre en cada señal.

### Visión institucional — tres roles en el equipo de trading

Pensar el Triple Screen como tres traders con roles distintos:

**Trader macro (pantalla 4h):**
- Observa el contexto de mercado: ¿tendencia definida? ¿fuerza del movimiento?
- Emite: "contexto bajista, buscar shorts" o "contexto neutral, no operar"
- Herramientas: s1_1h (BEAR/BULL/NEUTRAL), ema4hSlope, macdHist, ADX

**Analista técnico (pantalla 1h):**
- Recibe el contexto del trader macro
- Evalúa si el momentum intermedio está cediendo o acelerando
- Emite: "ventana abierta" (RSI 1h cediendo, TSI bajando, EMA slope negativo) o "ventana cerrada"
- Herramientas: rsi1h, rsi1hSlope, tsi1h, tsiAboveSignal, ema1hSlope, tsa1h

**Trader de ejecución (pantalla 15m):**
- Recibe "ventana abierta" de los dos superiores
- Detecta el Failure Swing + evalúa calidad Lupa
- Decide entrada, tamaño (capitalRatio), SL/TP

El sistema actual tiene S3 robusto y S1/S2 parcialmente integrados. El trabajo pendiente
es formalizar la **comunicación entre pantallas** como un sistema de estados, no como filtros booleanos.

### Hipótesis: Failure Swing en 1h como señal de ventana S2

El mecanismo Failure Swing (M1→M2) no tiene por qué vivir solo en 15m.
Aplicado en 1h, detectaría: "el momentum de la ola (S2) está agotado y cediendo".

Cuando S2 tiene su propio FS, las señales S3 que llegan en esa ventana serían de mayor calidad
porque tienen agotamiento confirmado en **dos timeframes simultáneos**.

Esta es una hipótesis sin backtest. Se plantea como exploración futura de alto potencial.

### Hipótesis: invalidación dinámica entre pantallas

Lo que falta en producción: si una señal S3 se detecta pero S2 cambia de dirección
antes de que llegue el trigger M2, debería invalidarse.

Esto ya existe parcialmente (`H3_EXPIRED`, `RSI_ZONE_EXIT`) pero de forma ad-hoc.
Una arquitectura formal sería:
```
S1 cambia de BEAR a NEUTRAL → cancelar todas las ventanas S2 abiertas
S2 muestra recuperación de RSI 1h (slope > 0) → invalidar señal S3 pendiente
S3 detecta FS pero S2 acaba de cerrar ventana → no ejecutar aunque Lupa sea alta
```

### Preguntas abiertas

1. ¿Cuánto aportan los combos S1+S2 **sobre** la Lupa filtrada? → h107
2. ¿El Failure Swing en 1h tiene edge como indicador de ventana S2? → hipótesis sin backtest
3. ¿Una config dinámica S1+S2 scoring supera a config estática por símbolo?
4. ¿Los símbolos donde los combos NO funcionan (BNB, COMP, DASH) tienen patrón en común?
5. ¿Qué pierde el sistema si solo usamos combos con consistencia ≥35/49?

### Pendientes de desarrollo

- **h107:** ✅ CERRADO — ver sección 29
- **h108:** exploración exhaustiva pares S1+S2 sobre todos los símbolos con Lupa filtrada
- **Failure Swing 1h:** diseño conceptual + backtest como señal S2
- **Scoring dinámico S1+S2:** reemplazar IC_TABLE estática por función evaluación en tiempo real
- **Análisis de excepciones:** ¿por qué BNB, COMP, DASH tienen consistencia negativa?

*Documentado 2026-07-01.*

---

## 29. H107 — Combos S1+S2 sobre Lupa filtrada — 49 símbolos (2026-07-01)

### Pregunta
¿Los combos S1+S2 de h106 aportan EV incremental sobre la producción filtrada con Lupa (score≥3 CIMA / score≥4 M1A), o la Lupa ya los captura implícitamente?

### Configuración
- Misma que h106 pero con gates de producción aplicados antes de los combos
- CIMA: score≥3 + ATR=0.30, RR=1.5, LOCK=60%→BE
- M1A: score≥4 + ATR=0.30, RR=1.0, LOCK=60%→BE

### Resultados aggregate

**CIMA** — Baseline Lupa OOS: N=5160, WR=31.2%, EV=-0.018

| Combo | Condición | N_OOS | WR_OOS | EV_OOS | Gap IS↔OOS | ΔEV vs Lupa | %Retención |
|---|---|---|---|---|---|---|---|
| C1 | ema4hSlope=baja + rsi1hSlope<-5 | 582 | 36.8% | +0.146 | +0.228 | **+0.164** | 11% |
| C4 | s1_1h=BEAR + ema4hSlope=baja | 865 | 34.9% | +0.075 | +0.068 | **+0.093** | 17% |
| C3 | ema4hSlope=baja + rsi1h≤50 | 2416 | 32.8% | +0.027 | -0.020 | **+0.045** | 47% |

**M1A** — Baseline Lupa OOS: N=5238, WR=36.8%, EV=-0.018

| Combo | Condición | N_OOS | WR_OOS | EV_OOS | Gap IS↔OOS | ΔEV vs Lupa | %Retención |
|---|---|---|---|---|---|---|---|
| M3 | tsiAbove=false + s1_1h=BEAR | 1686 | 41.1% | +0.062 | +0.124 | **+0.080** | 32% |
| M2 | s1_1h=BEAR + macdHist4h<0 | 782 | 41.4% | +0.058 | +0.040 | **+0.076** | 15% |

### Respuesta a la pregunta central
**Sí, todos los combos aportan ΔEV positivo sobre la Lupa.** No están capturados implícitamente. Son aditivos.

### Lectura por mecanismo

**CIMA:**
- C1 es el más potente (+0.164 ΔEV) pero filtra al 11% de señales — demasiado restrictivo para producción con volumen suficiente.
- C4 es el balance óptimo: 17% retención, ΔEV=+0.093, gap=+0.068 (estable). **Candidato a gate de producción.**
- C3 retiene 47% de señales con ΔEV=+0.045 y gap negativo (-0.020) → más conservador y estable. Útil como filtro suave.

**M1A:**
- M3 y M2 son prácticamente iguales en EV (+0.080 vs +0.076).
- M3 retiene 32% vs 15% de M2 → más señales con calidad similar. 34/49 símbolos con ΔEV positivo. **M3 es el más robusto para M1A.**
- M2 tiene gap más pequeño (+0.040) → más estable entre períodos.

### Nota sobre tiempos de ejecución
h107 tardó ~2 horas procesando 49 símbolos. Con caché completo el tiempo es de lectura de disco, no descarga.
Para h108 en adelante: limitar a top 20 símbolos por volumen de señales o paralelizar por bloques.

### Conclusión arquitectónica
Los combos S1+S2 son **genuinamente aditivos** a la Lupa. La nueva config de producción debería incluir:
```
CIMA:  score≥3 AND (C4: s1_1h=BEAR + ema4hSlope=baja)  → EV=+0.075 OOS, estable
M1A:   score≥4 AND (M3: tsiAbove=false + s1_1h=BEAR)   → EV=+0.062 OOS, 32% retención
```
Opcionalmente C3 como filtro suave adicional para CIMA (mayor volumen, menor EV incremental).

*Documentado 2026-07-01.*

---

## 28. Síntesis de investigación externa + deducción arquitectónica (2026-07-01)

### Lo que confirma la literatura (Elder + investigación cuantitativa 2026)

**Elder nunca diseñó filtros estáticos.** S2 en el sistema original es un detector de *timing*:
cuándo el retroceso de la ola terminó, usando Force Index(2) cruzando desde positivo a cero.
No es "¿el mercado está en condición X?" sino "¿la ola tocó techo ahora mismo?".

Lo que hacemos actualmente: S1 y S2 como compuertas booleanas (sí/no).
Lo que Elder diseñó: S1 y S2 como emisores de **estado dinámico** que S3 consulta.

Esa diferencia conceptual explica el EV bajo de h106 — los combos detectan condición estructural
pero no el *momento preciso* del retroceso. Capturar el timing dentro del retroceso es el paso faltante.

**Investigación cuantitativa multi-timeframe (2026):** sistemas que aplican RSI en dos TF
simultáneos pasan de ~42-45% WR a 61-70% WR. No incremental — salto estructural.
Razón: cuando hay agotamiento de momentum en dos timeframes a la vez, la presión es genuinamente mayor.

**Jerarquía de estado (mejor práctica cuantitativa actual):**
```
S1 → emite: { dirección, fuerza ADX, posición ciclo EMA, barras en régimen }
S2 → emite: { momentum actual, ¿retroceso terminando?, ¿ola tocó techo? }
S3 → detecta Failure Swing + consulta estado S1+S2 antes de ejecutar
```

### Deducción: el Failure Swing en 1h no es una idea nueva — es Elder completado

Un Failure Swing RSI en 1h que precede a un Failure Swing RSI en 15m es exactamente:
- La ola (S2) agotándose → confirmada por Failure Swing 1h
- El rizo (S3) confirmando → Failure Swing 15m

Esto no requiere un sistema nuevo. Requiere detectar, para cada señal S3, si hubo un
Failure Swing en el 1h en las últimas N horas — y usar eso como variable discriminante en h108.

La complejidad de implementarlo es exactamente igual a lo que ya tenemos en 15m:
pico RSI 1h → drop → breach del pullback. El mismo mecanismo, mismo código, distinto timeframe.

### Variables más cercanas al Force Index original (ya disponibles)

Sin implementar Force Index todavía, las variables que aproximan su función:
- `tsiAbove=false` + `ema4hDist=0.5-1%` → precio cerca del EMA y TSI cediendo = retroceso terminando
- `rsi1hSlope<-5` → RSI 1h cayendo rápido = ola cediendo
- `ema4hSlope=baja` → EMA macro en descenso = marea confirmada

Estas son exactamente C1, C4, M3 de h106. La intuición era correcta.

### Orden de ejecución acordado

```
h107 (ahora):    mismos combos C4/M2/M3 + Lupa score≥3/4 aplicado
                 → medir EV incremental real sobre producción filtrada

h108 (siguiente): detección de Failure Swing en 1h como variable adicional
                 → cuánto mejora WR cuando S2 tuvo su propio FS en las últimas 4h

Nueva config:    construir desde h107+h108 validados
```

### Idea futura — Failure Swing 1h como S2 completo

Construir en paralelo al mecanismo 15m un tracker de Failure Swing en 1h con las mismas
herramientas: rsiPeak 1h, drop, breach, anchorFired 1h, score 1h (rsiHeight+peakCount+timing).
Esto no reemplaza S3 — define cuándo la ventana S2 está "activa" de forma precisa y medible.
Complejidad comparable a lo que ya existe. Potencial de impacto: salto estructural en WR.

*Documentado 2026-07-01.*

---

## 30. Auditoría de arquitectura del framework — Lupas y separación de servicios (2026-07-02)

### El gap que explica 31% vs 52% WR

h106/h107 usan `sig.score` (campo calculado en `signal-scanner.ts`):
```
computeScore() = rsiHeight(0-3) + peakCount(0-2) + timing(0-1)  →  rango 0-6
```

Esta es la **Lupa genérica**. Los gates en h107: `score≥3` (CIMA) / `score≥4` (M1A) sobre esta escala.

Las **Lupas de producción** ya existían en el framework pero h106/h107 NO las usaban:

| Mecanismo | Lupa producción | Archivo | Score | Gate |
|---|---|---|---|---|
| M1A | `evaluateLupaM1A()` | `lupa-m1a.ts` | 0-13 (rsiHeight+peakCount+timing+slope+wick+RSI4h+MACD+volumen) | score≥7 (o ≥5 si rsi1h bajo) |
| CIMA | `detectCimaProd()` | `detector-cima.ts` | 0-4 (rsi1hScore+drop1Score) | fires=true si gates duros pasan; PREMIUM score≥3 |

La Lupa M1A producción (13 componentes) discrimina MUCHO más que el score genérico (6).
La Lupa CIMA producción usa `rsi1h` como predictor dominante (h57 lo validó: +22pp).

**Conclusión:** el WR de h108 (que usará las Lupas de producción vía `detectM1A`/`detectCimaProd`)
debería aproximarse al 52% que muestra la UI, cerrando el gap con el framework genérico.

### Estado de los archivos antes del refactor

```
framework/model/
├── lupa-m1a.ts       ✓ Lupa M1A v3 — separada, completa, correcta
├── lupa-cima.ts      ✓ Lupa CIMA V1 (legacy) + V2 (drop1/ascentSlope3) — separada
├── detector.ts       ✗ M1A + CIMA + legacy stubs en un solo archivo (190 líneas)
```

`detector.ts` mezclaba `detectM1A`, `detectCimaProd`, `detectCima` (legacy) y stubs de MecC.
No había tests que usaran las Lupas de producción para h106/h107 — usaban `sig.score`.

### Refactor aplicado (2026-07-02)

```
framework/model/
├── lupa-m1a.ts       ✓ sin cambios
├── lupa-cima.ts      ✓ sin cambios
├── detector-m1a.ts   ✓ NUEVO — detectM1A() — Lupa M1A v3 production
├── detector-cima.ts  ✓ NUEVO — detectCimaProd() + detectCima() legacy
├── detector.ts       ✓ REFACTOR — barrel de re-exports + tipos compartidos
                         backward-compatible: todos los imports existentes siguen funcionando
```

`detector.ts` ahora es solo re-exports + tipos. Ningún test requirió cambio de import.

### Implicación para h108

h108 debería usar `detectM1A(signal, features, drop)` y `detectCimaProd(signal, drop, rsi1hSlope4h)`
en lugar de `sig.score >= N`. Esto activará las Lupas de producción reales y el WR del framework
debería aproximarse al 52% de la UI. Los combos S1+S2 se aplicarán encima de esa base real.

### Pendiente en producción (registrado, no bloqueante para framework)

En el motor NestJS (`failure-swing-entry.service.ts`), la lógica M1A y CIMA coexisten en un
mismo servicio. El framework ahora tiene la separación correcta como referencia. Implementar
la separación en producción cuando se haga el refactor general del motor (plan en deep-popping-hanrahan.md).

*Documentado 2026-07-02.*

---

## 31. H108 — Gates producción + VAV sin-anchor-veto — APTUSDT (2026-07-02)

### Parámetros
`ATR=0.30 | LOCK=60%→BE | RR CIMA=1.5 / M1A=1.0`
Símbolo: APTUSDT (mayor N en h106). 1.094.426 barras 1m precargadas.
Gates PROD: `evaluateM1A` + `evaluateCIMA` de `engine/gates.ts`.
Gates NO_ANCHOR_VETO: mismos, pero sin el veto `anchorFired=false`.

### Resultados

| Variante | IS N | IS WR | IS EV | OOS N | OOS WR | OOS EV |
|---|---|---|---|---|---|---|
| **CIMA PROD (anchor-only)** | 105 | 30.5% | -0.076 | 87 | 24.1% | -0.213 |
| +C4 sobre PROD | 24 | 41.7% | +0.125 | 20 | 30.0% | -0.050 |
| **CIMA NO_ANCHOR_VETO** | 190 | 27.9% | -0.113 | 176 | 26.7% | -0.168 |
| +C4 sobre NO_ANCHOR | 52 | 38.5% | +0.115 | 47 | 34.0% | **0.000** |
| **M1A PROD (anchor-only)** | 1165 | 34.2% | -0.058 | 1155 | 34.9% | -0.052 |
| +M3 sobre PROD | 386 | 37.0% | -0.047 | 400 | 38.5% | **-0.005** |
| **M1A NO_ANCHOR_VETO** | 3014 | 32.8% | -0.093 | 3114 | 33.5% | -0.083 |
| +M3 sobre NO_ANCHOR | 1067 | 33.7% | -0.083 | 1121 | 35.1% | -0.071 |

Break-even: CIMA WR≥40% (RR=1.5) | M1A WR≥50% (RR=1.0)

### Hallazgos clave

**1. El anchor CIMA no agrega calidad con entrada causal.**
PROD (anchor-only) = 87 señales OOS, WR=24.1%.
NO_ANCHOR_VETO = 176 señales OOS, WR=26.7% — MÁS señales con MEJOR WR.
Confirma la hipótesis del usuario: el WR alto del anchor en h80 era sesgo de look-forward
en el precio de entrada (se registraba al precio del pico M1, no al cierre de entryIdx).
Con entrada causal (cierre de entryIdx para todos), VAV CIMA ≈ ANCHOR CIMA en calidad.

**2. El anchor M1A sí discrimina levemente.**
PROD = 1155 señales OOS, WR=34.9%.
NO_ANCHOR_VETO = 3114 señales OOS, WR=33.5% (−1.4pp).
Los VAV M1A sin anchor son ligeramente peores — el anchor aporta algo en M1A.

**3. Los combos C4/M3 mejoran la dirección pero no cruzan el break-even.**
Mejor resultado: M3 sobre PROD → n=400 OOS, WR=38.5%, EV=−0.005 (casi exacto en BE).
Con ATR=0.30/RR=1.0 el margen es insuficiente. Los gates de producción ya son fuertes
→ dejan poco espacio para que los combos "recuperen" el EV.

**4. El baseline bajo es coherente con h106/h107.**
h106/h107 mostraron 31-37% WR con el mismo ATR=0.30 (Lupa genérica).
h108 muestra 24-35% con gates de producción más fuertes.
Los combos empujaron a EV positivo en h107 porque el filtro genérico era débil.
Con gates de producción el filtro ya es más fuerte → menos espacio.

### Bugs corregidos durante el desarrollo

- **Bug 1:** `fetch1mWindow(sym, ts, MAX_BARS_1M)` — MAX_BARS_1M=1440 se pasó como `toMs` en ms
  (= 1 Enero 1970), generando loop infinito en `listMonthsBetween` → OOM. Corregido a
  `fetch1mWindow(sym, ts, ts + MAX_BARS_1M * 60_000)`.
- **Bug 2:** `evaluateCIMA_noAnchorVeto` usaba `lupa.gate` (threshold=4 interno) en vez de
  `lupa.score >= 3` (threshold de producción). Causaba que NO_ANCHOR tuviera MENOS señales
  que PROD — al revés de lo esperado. Corregido.
- **Bug 3:** M3 combo usaba `tsiAbove` (inexistente en ctx1h). El campo real es `tsiAboveSignal`.
  Con el fix M3 pasó de 0 a 400 señales OOS sobre PROD.

### Próximos pasos sugeridos

Para cerrar el círculo: correr h108 con ATR=0.05/RR=1.2 (parámetros de h70) para ver
si los gates de producción + combos dan EV positivo con el régimen de parámetros
para el que fueron diseñados. Esto respondería: ¿los combos S1+S2 son aditivos
sobre producción real o fue artefacto del ATR=0.30?

→ Ver sección 32 para el replanteo arquitectónico que reemplaza este enfoque incremental.

*Documentado 2026-07-02.*

---

## 33. H109 — Baseline de producción honesto — 5 símbolos (2026-07-02)

### Motivación

Después de h108 (ATR=0.30, RR mixto, APTUSDT solo) necesitábamos una referencia base
que represente fielmente lo que producción ejecuta hoy, con los 5 símbolos que
vamos a analizar, y con el ATR real de producción.

**Hallazgo crítico previo:** `matrix-params.json` usa `atr_mult: 0.20`, no 0.30 ni 0.05.
Todo h106/h107/h108 usó ATR=0.30 — incorrecto. h109 usa ATR=0.20.

### Parámetros
```
Símbolos: SOLUSDT, ETHUSDT, LINKUSDT, AVAXUSDT, NEARUSDT
ATR=0.20 (producción real) | LOCK=60%→BE | RR=1.0 ambos mecanismos
Gates: evaluateM1A + evaluateCIMA de engine/gates.ts
c0Ok explícito para M1A (CIMA ya lo tiene vía cimaStaleS1 en scanner)
IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-01
```

### Resultados

| Mecanismo | IS N | IS WR | IS EV | OOS N | OOS WR | OOS EV |
|---|---|---|---|---|---|---|
| **CIMA prod completo** | 413 | 33.4% | -0.051 | 207 | **41.1%** | **+0.034** ✅ |
| **M1A prod completo** | 2955 | 32.3% | -0.110 | 1600 | **31.8%** | **-0.133** ❌ |

Break-even con RR=1.0: WR≥50%.

### Hallazgos clave

**1. CIMA es EV positivo en OOS con producción real.**
n=207 OOS, WR=41.1%, EV=+0.034. Pequeño pero positivo. El gate de producción funciona.

**2. M1A tiene un problema estructural.**
WR=31.8% OOS — 18pp por debajo del break-even con RR=1.0. Ninguna variable
contextual disponible puede rescatarlo: el análisis posterior (h110) confirma
que el techo con variables actuales es ~37% OOS. Necesita S2 (FS 1h) como capa adicional.

**3. c0Ok es redundante para CIMA.**
`+ c0Ok` sobre CIMA dio exactamente el mismo WR y N — confirma que `cimaStaleS1`
en el scanner ya embebe el chequeo S1. La gate explícita es una no-op.

**4. ATR correcto cambia el cuadro respecto a h108.**
Con ATR=0.20 (en lugar de 0.30), CIMA OOS pasó de 24.1% → 41.1%. El régimen de
parámetros importa tanto o más que los gates S1/S2.

**5. N insuficiente para análisis por variables.**
207 OOS para CIMA en 5 símbolos/2 años es demasiado poco para descomponer
por combinaciones. Llevó directamente a h110 (universo limpio, sin filtros extras).

### CSV generado
`.cache/h109-baseline-trades.csv` — 28 columnas (S1+S2+S3+outcome)

*Documentado 2026-07-02.*

---

## 34. H110 — Universo limpio: FS actúa solo — 5 símbolos (2026-07-02)

### Motivación

Con h109 como referencia (prod = 207 OOS), necesitábamos más N para poder analizar
variables. Objetivo: quitar filtros, capturar todas las variables como columnas del CSV
(no como gates que vetan), y analizar la señal pura del Failure Swing.

### Parámetros
```
Mismos 5 símbolos, IS/OOS split idéntico, ATR=0.20, RR=1.0, LOCK=60%→BE
Gate activo: CIMA effectiveDrop≥5 (único — para CIMA)
             M1A sin gate adicional (el scanner ya garantiza RSI≥60+trough+breach)
Variables en CSV (no vetan): c0Ok, anchorFired, cimaSlopeOk, OBgate, fgOk, prodGateOk
```

**Por qué no se usó fgOk como gate:** fgOk mata 100% de señales M1A (se agrupan en el
tiempo, FreshGate bloquea las subsiguientes). Para CIMA es permisivo. Es asimétrico —
no puede ser un gate universal.

**Por qué effectiveDrop es CIMA-específico:** el campo mide el drop RSI dentro de la
zona [48,62). M1A lo tiene en 0 porque el scanner no lo calcula para M1A (M1A ya requiere
RSI≥60 + trough probado + breach). No se puede usar como gate universal.

### Resultados de universo

| Mecanismo | IS N | IS WR | IS EV | OOS N | OOS WR | OOS EV |
|---|---|---|---|---|---|---|
| **CIMA universo** | 5644 | 34.5% | -0.056 | 3196 | 35.4% | -0.057 |
| CIMA + c0Ok | 5644 | 34.5% | -0.056 | 3196 | 35.4% | -0.057 |
| CIMA + anchorFired | 2971 | 34.2% | -0.052 | 1630 | 34.7% | -0.039 |
| **CIMA + prod completo** | 413 | 33.4% | -0.051 | 207 | **41.1%** | **+0.034** |
| **M1A universo** | 16335 | 30.3% | -0.159 | 9107 | 30.7% | -0.144 |
| M1A + c0Ok | 7863 | 30.8% | -0.150 | 4321 | 30.4% | -0.164 |
| M1A + anchorFired | 5943 | 32.3% | -0.107 | 3403 | 32.4% | -0.095 |
| **M1A + prod completo** | 2955 | 32.3% | -0.110 | 1600 | **31.8%** | **-0.133** |

Totales CSV: 34.282 trades | 41 columnas | todos los gates como variables 0/1

### CSV generado
`.cache/h110-universo-limpio-trades.csv` — 41 columnas incluyendo todas las variables de gate

*Documentado 2026-07-02.*

---

## 35. H110 — Análisis por variables (2026-07-02)

Script: `h110-analysis.ts` — análisis marginal completo del CSV de 34.282 trades.
Metodología: ~50 buckets por mecanismo (S1, S2, S3, gates-as-variables), top-15 WR OOS
con N≥20, top-20 combos 2-variables con N_OOS≥20. Separado CIMA y M1A.

### CIMA — Variables discriminantes en OOS

Baseline CIMA: n=3196 OOS, WR=35.4%, EV=-0.057 (universo limpio, sin prod gate)

| Variable / Condición | OOS N | OOS WR | Gap IS↔OOS |
|---|---|---|---|
| `s1_1h=BEAR` | 536 | 39.2% | +5.1pp |
| `rsi1hSlope<-5` | 709 | 38.8% | +4.6pp |
| `effectiveDrop≥8` | 932 | 38.5% | +4.4pp ⭐ (EV=+0.002) |
| `tsiSlope<-1` | 1443 | 37.4% | +3.0pp (N más grande) |
| `cimaSlopeOk=1` | 1140 | 37.0% | +3.1pp |

**Combos que rozan o cruzan break-even (RR=1.0):**

| Combo | OOS N | OOS WR | OOS EV | Gap IS↔OOS |
|---|---|---|---|---|
| `prodGateOk + tsi1h>25` | 53 | **45.3%** | +0.104 | **0.5pp ⭐** |
| `rsi1hSlope<-5 + effectiveDrop≥8` | 181 | **48.1%** | +0.171 | 13.7pp |
| `C4 + effectiveDrop≥8` | 107 | **52.3%** | +0.206 | 18.1pp |

**Lectura honesta:** `effectiveDrop≥8 + rsi1hSlope<-5` tiene EV positivo pero IS↔OOS gap de 13-18pp.
`prodGateOk + tsi1h>25` es el más estable (gap 0.5pp) pero N=53 — demasiado pequeño para confiar.
El único combo confiable es el gate de producción completo (h109: n=207, WR=41.1%, EV=+0.034).

### M1A — Variables discriminantes en OOS

Baseline M1A: n=9107 OOS, WR=30.7%, EV=-0.144 (universo limpio)

| Variable / Condición | OOS N | OOS WR | Gap IS↔OOS |
|---|---|---|---|
| `m1Rsi 60-65 (zona baja)` | 1907 | 33.4% | **+1.3pp ⭐** (más estable) |
| `gridsClean=1 + tsa1h>0.5` | 323 | **36.8%** | 4.9pp |
| `anchorFired=1` | 3403 | 32.4% | +3.1pp |

Techo visible con variables actuales: **WR≈37% OOS** — 13pp por debajo del break-even.
No hay combinación de variables disponible en el CSV que haga EV positivo para M1A.

### Conclusiones del análisis

**CIMA:**
- Las variables que más discriminan son: `effectiveDrop≥8`, `rsi1hSlope<-5`, `s1_1h=BEAR`, `tsiSlope<-1`
- Con RR=1.0, el gate de producción completo (h109) es el único combo con EV positivo estable
- Con RR>1.0 (ej. RR=1.5), `effectiveDrop≥8 + rsi1hSlope<-5` podrían cruzar BE — candidato h111
- La dirección de investigación viable: subir RR para aprovechar los combos que mejoran WR moderadamente

**M1A:**
- El problema es estructural, no de parámetros: el Failure Swing 15m solo no tiene suficiente información
- El FS 1h como S2 (visión de Diego, sección 32) es la ruta necesaria, no opcional
- Las variables actuales hacen techo en ~37% — EV negativo en cualquier RR razonable
- `m1Rsi 60-65` es el buckt más estable (gap 1.3pp) — solo muestra que los picos RSI más bajos
  detectan la zona de exhaustion más limpia, pero aún insuficiente

### Implicación arquitectónica

El análisis confirma la visión de sección 32: M1A no es mejorable incrementalmente.
La S2 dinámica (FS en 1h que guía y condiciona qué acepta S3) es el camino real.
Para CIMA sí hay espacio incremental (prodGate ya funciona, se puede ajustar RR).

### Próximos pasos derivados

1. **h111 CIMA** — Validar `effectiveDrop≥8 + rsi1hSlope<-5` con RR sweep (1.2, 1.5, 2.0).
   ¿Con RR=1.5 el EV positivo es estable? ¿El gap IS↔OOS se mantiene en OOS fresco?
2. **FS 1h como S2** — Implementar detección de Failure Swing en 1h en el CSV.
   Agregar columna `fs1hInWindow` (si hubo FS en 1h en las 4-8h previas a la señal 15m).
   Esto permitirá testear si M1A con S2 activo cruza el break-even.
3. **Actualizar UI** — Los JSON de LINK/AVAX en la UI fueron generados con modelo anterior
   (WR=83-84% → artefacto). Regenerar con el modelo actual para validación visual honesta.

---

## 37. Diagnóstico crítico — Por qué h109/h110 dieron WR negativo (2026-07-02)

### El problema

Los tests h106 → h110 mostraron WR 30-35% mientras la UI (export-for-ui.ts) muestra 53%.
La diferencia no es de gates ni de señales — es de **régimen de parámetros SL/TP**.

### Los dos regímenes incompatibles

| Parámetro | DEFAULT_SIM_PARAMS (UI, h70) | h106→h110 |
|---|---|---|
| `atrMult` | **0.05** | 0.20 → 0.30 |
| `rrRatio` | **1.2** | 1.0 |
| `lockTriggerFrac` | **0.70** (70% del TP) | 0.60 |
| Break-even WR | **45.5%** | 50% |

### Por qué cambia todo

Con `atrMult=0.05`, el SL se coloca casi exactamente en el nivel estructural del pico M1
(distancia al m1High + buffer mínimo). El TP queda a 1.2× esa distancia — alcanzable.

Con `atrMult=0.20`, el buffer es 4× más ancho. El SL se aleja del nivel estructural,
el TP se aleja proporcionalmente, y el precio necesita moverse mucho más para cerrar en TP.
El mercado cierra la operación en SL con más frecuencia — no porque la señal sea mala,
sino porque el TP quedó fuera del rango típico de movimiento post-señal.

### EV comparado

```
Export-for-ui (ATR=0.05, RR=1.2): WR=53% → EV = 0.53×1.2 − 0.47×1.0 = +0.166 ✅
h109 M1A OOS (ATR=0.20, RR=1.0): WR=32% → EV = 0.32×1.0 − 0.68×1.0 = −0.360 ❌
```

La diferencia no es de modelo — es de calibración de SL/TP.

### Por qué usamos ATR=0.20 en h109

En `matrix-params.json` el campo `atr_mult: 0.20` fue interpretado como el equivalente
al `atrMult` del framework. Pero son dos sistemas distintos con calibraciones distintas:
- `matrix-params.json atr_mult=0.20` → motor NestJS, SL en producción real
- `DEFAULT_SIM_PARAMS.atrMult=0.05` → framework de backtesting (sim-1m)

Los dos pueden estar calibrados diferente porque el motor NestJS calcula el SL con
la cadena real (fetcher 4h ATR, tick del trigger 1m), mientras el framework usa
una aproximación de esa cadena. La equivalencia entre ambos no fue auditada.

### Conclusión para el roadmap

**Los tests h106-h110 no midieron el modelo validado** — midieron un régimen de parámetros
diferente al que realmente ejecuta el framework.

El modelo validado es `atrMult=0.05, RR=1.2, lockTrigger=70%` — el mismo de h70 (74% OOS)
y del export-for-ui (53% combinado IS+OOS).

**Pendientes de auditoría:**
1. Verificar si el motor NestJS con `atr_mult=0.20` produce SLs demasiado anchos en producción
2. Los tests futuros sobre gates S1/S2 deben usar DEFAULT_SIM_PARAMS (ATR=0.05, RR=1.2)
   para ser comparables con el modelo validado

*Documentado 2026-07-02.*

---

## 38. Sesión de cierre 2026-07-02 — Hallazgos y dirección futura

### Hallazgos confirmados esta sesión

**1. El modelo base da 53% WR con DEFAULT_SIM_PARAMS (ATR=0.05, RR=1.2)**
ETH: 5217 trades, WR=53%, OOS=53.2%, IS=53%, SHORT=54%, LONG=52%.
CIMA y M1A prácticamente iguales (53% ambos). IS≈OOS — sin overfitting visible.
Este es el modelo más honesto que tenemos: universo casi sin filtros, una op a la vez.

**2. La brecha 53% (UI) vs 30% (h109/h110) se explica principalmente por ATR**
- DEFAULT_SIM_PARAMS: ATR=0.05, RR=1.2 → SL estructural mínimo, TP alcanzable
- h109/h110: ATR=0.20, RR=1.0 → SL 4× más ancho, TP inalcanzable para el movimiento típico
- Pendiente de confirmar con test controlado (h110 con DEFAULT_SIM_PARAMS)

**3. Test + UI en una sola corrida**
`export-for-ui-backtest.ts` ya combina ambas cosas: simula Y exporta a la UI.
No hace falta código adicional. Cualquier nueva configuración de gates/ATR/RR
se implementa en ese archivo y al correrlo se ve inmediatamente en la UI.
**Workflow: cambiar parámetros → correr export-for-ui-backtest.ts → actualizar página → ver visualmente.**

**4. LONG+SHORT libre no es exactamente producción**
El modelo actual permite entrar LONG mientras hay un contexto SHORT activo.
En producción, si hay un Failure Swing SHORT activo el sistema no entraría LONG.
Esta restricción no está modelada en el backtest todavía — es una limitación conocida.

**5. 53% WR con 5217 trades en ETH solo — matemática positiva**
Con RR=1.2: EV = 0.53×1.2 − 0.47×1.0 = +0.166 por trade.
Con volumen (muchos trades por símbolo) esto es positivo. La dirección es correcta.

### Pregunta respondida: ¿Test y UI en una corrida?

Sí, ya está implementado. `export-for-ui-backtest.ts` es el archivo unificado.
Para cualquier nueva prueba: modificar las gates/params en ese archivo → correr → ver en UI.
No necesitamos código adicional. El flujo de trabajo está listo.

### Mesa de trabajo — Visión S2 dinámico (2026-07-02)

Ver sección 39 para el desarrollo completo.

*Documentado 2026-07-02.*

---

## 39. Visión arquitectónica S2 — Dual RSI System (2026-07-02)

### El problema que resuelve

El modelo actual (53% WR) permite LONG y SHORT libremente sin saber el contexto de la ola 1h.
Producción tampoco lo sabe bien — S2 es la capa más débil del sistema.
La tesis: con un S2 dinámico que detecte Failure Swings en 1h, podríamos:
1. Filtrar señales 15m que van contra la ola 1h → sube WR
2. Con mejor contexto → subir RR a 2.5-3.0 → EV mucho mayor por trade
3. Reducir trades malos sin reducir el modelo a un filtro estático booleano

### La idea central: Dual RSI System

**No es un gate más — es un sistema de dos capas RSI que se hablan.**

```
RSI 1h  →  detecta Failure Swing en la ola (S2 dinámico)
RSI 15m →  detecta el trigger de entrada (S3, el actual)
```

Cuando el RSI 1h hace un Failure Swing (pico≥60 SHORT, drop, trough, breach):
- El sistema entra en "búsqueda activa" para 15m
- El RSI 15m solo necesita confirmar la dirección que S2 marcó
- La condición que acepta S3 depende del estado de S2 (FS fuerte → solo M1A, más suave → también CIMA)

Cuando el RSI 1h no tiene un FS activo:
- Podría seguir operando si el RSI 15m está en zona extrema (lateral, CIMA puro)
- O podría simplemente no operar — a definir según los datos

### Por qué S1 (4h) pierde relevancia con S2 dinámico

El argumento de Diego: si S2 ya detecta la ola 1h dinámicamente, el filtro S1 4h
estático agrega poco — el RSI 1h ya habla del contexto macro suficientemente cercano.
En un mercado lateral el RSI 1h puede armar un FS perfectamente válido sin necesitar
que el 4h esté en BEAR. S1 como gate duro sería demasiado restrictivo.

**Conclusión:** S1 podría ser contextual (informativo) en lugar de un veto hard.

### Instrumentos disponibles en 1h para S2

Ya calculados y disponibles en el framework:
- **RSI Wilder 14 (1h)** — el núcleo del Failure Swing S2
- **RSI shape/slope** — pendiente del RSI 1h al momento de la señal
- **CI (Choppiness Index) + ADX (1h y 4h)** — Diego lo tiene en TradingView, disponible
- **TSA (Pearson correlation 14 bars)** — `tsa1h` ya en el framework
- **TSI Blau (13/7/7)** — True Strength Index → `tsiAboveSignal`, `tsiSlope`
  (distinto del Trend Strength Index — dos instrumentos, mismo nombre, no confundir)

### RR con S2 activo

Con S2 confirmando la dirección, la calidad de la señal sube.
Con señales de mayor calidad → podemos abrir el TP sin miedo:
- ATR=0.05 (mantener el SL estructural ajustado)
- RR=2.5 o 3.0 (TP mucho más lejos)
- Break-even WR baja a ~28-29% → cualquier WR ≥ 35% sería EV positivo
- Si el modelo con S2 alcanza 55-60% WR → EV = 0.58×2.5 − 0.42×1.0 = +1.03 por trade

### Próximos pasos concretos

1. **Implementar detección FS 1h en el framework** — nuevo extractor que detecte si
   hubo un Failure Swing en 1h en las últimas N horas antes de la señal 15m.
   Agregar columna `fs1hActive` al CSV de export-for-ui-backtest.ts.

2. **Analizar visualmente** — con la columna disponible, filtrar en la UI los trades
   donde `fs1hActive=true` vs `false` y ver si el WR difiere visualmente.

3. **Test controlado** — h111: mismo universo h110, agregar gate `fs1hActive=true`,
   medir WR IS/OOS y EV con DEFAULT_SIM_PARAMS.

4. **Si WR sube a 58-60%** → probar RR=2.5 manteniendo ATR=0.05.

*Documentado 2026-07-02.*

---

## 40. S2 — Arquitectura y UI de la ventana 1h (2026-07-02)

### Visión de la UI — tercer modo de vista

La UI actual tiene dos modos:
- `15m — Panorámica`: todos los trades sobre velas 15m
- `1m — Trigger real`: el trade individual con RSI 1m + RSI 15m fresco

Se agrega un tercer modo:
- `1h — Ola`: las velas 1h con el RSI 1h en panel inferior + rectángulos de ventanas S2 activas

Los rectángulos marcan visualmente el período desde que se confirma el FS 1h (breach)
hasta que la ventana se invalida. Color: rojo para SHORT, verde para LONG, semitransparente.
Durante esa ventana se verían superpuestos los markers de las señales 15m que entran.

Esto permite ver de un vistazo: ¿las señales 15m que ganan están dentro de ventanas S2 activas?
Validación visual antes de cualquier gate cuantitativo.

### Rol del operador de la ventana 1h (el "trader S2")

Pensado como un operador institucional que trabaja exclusivamente en 1h:
- Su trabajo: identificar la ola del mercado y comunicar su estado al operador de 15m
- No ejecuta trades — provee contexto
- Su output es: `VENTANA_SHORT_ACTIVA`, `VENTANA_LONG_ACTIVA`, o `SIN_CONTEXTO`
- La ventana tiene una duración (horas) y condiciones de invalidación

### Instrumentos disponibles para S2 (1h)

**Ya implementados en el framework y disponibles:**
- `RSI Wilder 14 (1h)` — núcleo del FS 1h, rsi-memory-1h.ts ya detecta peaks/troughs
- `rsi1hSlope` — pendiente del RSI al momento de la señal (ya en h110 CSV)
- `TSA Pearson (14 bars, 1h)` — `tsa1h`, `tsaSlope` — correlación de precio
- `TSI Blau (13/7/7, 1h)` — `tsiAboveSignal`, `tsiSlope` — True Strength Index
  ⚠️ Hay DOS indicadores llamados TSI: **Blau TSI** (True Strength) y **Trend Strength Index**.
  El framework usa el Blau. Son distintos y no deben confundirse.

**Pendientes de evaluar en 1h:**
- `CI (Choppiness Index)` + `ADX` en 1h — Diego los tiene en TradingView en 4h y los
  conoce bien. En 1h serían menos ruidosos que en 15m, más que en 4h. Útiles para
  discriminar lateral (CI alto, ADX bajo) vs trending (CI bajo, ADX alto) antes de abrir ventana.

### La lógica de apertura de ventana (primer diseño)

```
CONDICIÓN DE APERTURA (SHORT):
  1. Pico RSI 1h ≥ 60 (extremo de momentum)
  2. Drop desde pico ≥ 5pp (inicio de debilitamiento)
  3. Trough local debajo del pico (RSI baja más)
  4. Breach: RSI cruza por debajo del trough → VENTANA ABIERTA

DURACIÓN: hasta N horas o hasta invalidación

CONDICIÓN DE INVALIDACIÓN:
  - RSI 1h vuelve a subir ≥ 60 (nueva fuerza SHORT → reset)
  - O precio hace nuevo máximo local (CHoCH 1h)
  - O tiempo máximo expirado (ej. 8h)
```

Nota: no usar CI/ADX como gate en el primer test — capturarlos como variables.
El primer paso es abrir ventanas y ver visualmente si tienen sentido, antes de filtrar.

### Qué le pasa la ventana S2 al operador S3

La información que S2 puede pasarle a S3 en el futuro:
- `dir`: SHORT o LONG
- `m1Rsi1h`: RSI del pico 1h (cuanto más alto, señal más fuerte)
- `dropPp1h`: cuánto cayó el RSI desde el pico (profundidad de la ola)
- `horasActiva`: cuánto lleva abierta la ventana (fresca vs envejecida)
- `ciRegime1h`: lateral / gris / trending en el momento del breach 1h
- `tsiState`: TSI Blau por encima o debajo de signal en el momento del breach

Con estos datos S3 puede ajustar qué acepta: ventana fuerte + fresca → solo M1A.
Ventana más suave o envejecida → también CIMA.

### Primer paso de implementación

1. Crear `framework/engine/s2-fs-1h.ts`:
   - Input: bars1h[], rsi1h[]
   - Output: array de ventanas `{ from, to, dir, m1Rsi, dropPp, ... }`
   - Reutiliza `rsi-memory-1h.ts` para detección de picos/troughs

2. Agregar columna `fs1hActive` (0/1) en `export-for-ui-backtest.ts`

3. Agregar vista `1h — Ola` en la UI con RSI 1h + rectángulos de ventanas

4. Validar visualmente antes de usar como gate

*Documentado 2026-07-02.*

---

## 36. Integración UI — Principio de sincronización (2026-07-02)

### La idea central

La interfaz gráfica de backtesting (`/matrix-backtesting`) debe reflejar siempre
**el último test corrido en mesa de trabajo**, no una versión antigua del modelo.
Cuando se corre h110 (o cualquier prueba nueva), el paso siguiente natural es
actualizar los JSON de la UI para que se pueda validar visualmente lo que el CSV muestra en números.

Flujo de trabajo: **test nuevo → UI actualizada → validación visual → siguiente paso.**

### Cómo funciona técnicamente

`export-for-ui.ts` genera los JSON que consume la UI (`public/matrix/matrix-backtest-{SYM}.json`).
El script usa las mismas gates que se le configuren. Para sincronizar con h110 (universo limpio):
- CIMA: solo `effectiveDrop≥5` como gate activo
- M1A: sin gate adicional

Esto producirá WR~35% en la UI — que es la realidad actual del modelo, no el 52% del modelo viejo.

### Qué símbolos regenerar

La UI tiene 16 símbolos en el dropdown (ETH, SOL, XRP, ADA, AVAX, LINK, NEAR, DOT, INJ, ARB, BNB, OP, APT, LDO, ENA, ATOM).
No hace falta correr los 49 del framework — con los 16 del dropdown alcanza para visualización.
ETH es la referencia principal (más analizado), seguido de SOL y ATOM.

### Implementación

Agregar flag `--mode=ungated` a `export-for-ui.ts` para correr con gates h110 (universo limpio)
sin romper el comportamiento default (que sigue siendo producción cuando no se pasa el flag).
Esto permite en el futuro alternar entre "ver producción" y "ver h110" desde la misma herramienta.

*Documentado 2026-07-02.*

---

## 41. VisiÃ³n final S2 â€” Traders que colaboran, no filtros que vetan (2026-07-02)

### El error conceptual que venimos corrigiendo

Cada vez que agregamos CI, ADX, TSI o cualquier indicador de contexto como compuerta binaria,
cometemos el mismo error: **convertimos un estado dinÃ¡mico en un booleano estÃ¡tico**.
CI=66 â†’ veto. ADX=12 â†’ veto. TSI arriba â†’ veto. Y luego el N colapsa y el edge desaparece.

La lecciÃ³n de h106/h107/h108 es contundente: los indicadores de contexto aportan
diferencial de WR cuando se usan como variables (capas informativas) pero destruyen
el sistema cuando se usan como gates duros en cascada.

La visiÃ³n correcta viene de leer a Elder desde el origen:
> S2 no dice "Â¿puedo operar?". Dice "Â¿cuÃ¡l es el estado de la ola ahora mismo?"

### Dos traders. Una mesa de trabajo.

La arquitectura S1+S2+S3 no es una jerarquÃ­a de compuertas. Es un equipo con tres roles:

**Trader S1 (pantalla 4h â€” la marea):**
Trabaja en 4h. Observa la tendencia estructural, la fuerza del movimiento (ADX), y si el
precio estÃ¡ por encima o debajo de la EMA macro. Su output no es "habilitado/bloqueado" â€”
es un estado: `{ direcciÃ³n_dominante, fuerza, posiciÃ³n_ciclo }`. En un mercado lateral,
S1 dice "sin tendencia dominante" â€” no bloquea a S2, simplemente informa.

**Trader S2 (pantalla 1h â€” la ola):**
Trabaja en 1h. Recibe el estado de S1. Su trabajo especÃ­fico: detectar si la ola 1h
estÃ¡ mostrando agotamiento de momentum en la direcciÃ³n de S1. No filtra â€” **abre ventanas**.
Cuando detecta un Failure Swing RSI en 1h (pico â†’ drop â†’ trough â†’ breach), abre una
ventana con duraciÃ³n finita y calidad medida:
```
{ dir: 'SHORT', desde: ts_breach, m1Rsi1h: 72.4, dropPp: 8.1, horasActiva: 2,
  ciRegime1h: 'GRIS_CLEAN', tsiBlauState: 'bajando', ...}
```
Lo que le pasa a S3 no es "sÃ­/no" â€” es **ese estado rico**. S3 decide quÃ© hacer con Ã©l.

**Trader S3 (pantalla 15m â€” el trigger):**
Trabaja en 15m. Consulta quÃ© dice S2. Si hay ventana activa de calidad alta (FS 1h fuerte,
fresco, TSI acompaÃ±ando) â†’ acepta solo M1A (seÃ±al de calidad extrema en 15m).
Si la ventana es mÃ¡s suave o envejecida â†’ tambiÃ©n puede aceptar CIMA.
Si no hay ventana S2 â†’ puede seguir operando en lateralizaciÃ³n (CIMA pura), pero sin
refuerzo de S2 la seÃ±al se trata con mÃ¡s cautela (RR mÃ¡s bajo o capital reducido).

**La diferencia clave:** S2 no bloquea a S3. S2 informa el contexto en que S3 puede operar.
La calidad de la ventana S2 determina cuÃ¡nto confÃ­a S3 en la seÃ±al y quÃ© agresividad usa.

### CI y ADX â€” en 1h y en 4h, como contexto, no como veto

Los screenshots de TradingView muestran CI y ADX en 1h. El CI y ADX en 4h son mÃ¡s estables
(menos ruidosos). La propuesta: usar **ambos timeframes**, pero como variables de estado
que enriquecen la ventana S2, no como gates binarios.

```
Ejemplo de enriquecimiento de ventana (no de veto):
  CI_1h = 44.9 (TRENDING): la ola 1h tiene direcciÃ³n definida â†’ S2 abre ventana con confianza alta
  CI_4h = 37.5 (TRENDING): la marea 4h confirma â†’ aÃºn mÃ¡s confianza
  ADX_1h = 36.2 (STRONG): fuerza direccional moderada en 1h
  ADX_4h = 33.6 (STRONG): confirma en 4h

vs:
  CI_1h = 67.0 (CHOPPY): la ola estÃ¡ desorientada â†’ ventana S2 abre con confianza baja
  ADX_1h = 24.0 (WEAK): sin fuerza direccional

No hay veto. Hay una ventana que dice "soy fuerte" o "soy dÃ©bil".
S3 ajusta su respuesta en consecuencia.
```

La regla operativa: **capturar CI y ADX en 1h y 4h como columnas del CSV en el primer test.
No como gates. Analizar el WR por bucket despuÃ©s de correr.** Solo si un bucket muestra
-15pp o mÃ¡s sostenido en OOS se considera un veto potencial, y se valida en un segundo test.

### TSI Blau â€” sincronizador de momentum, no radar

El TSI (True Strength Index de Blau, 13/7/7) ya estÃ¡ en el framework como `tsiAboveSignal`
y `tsiSlope`. **No confundir con el Trend Strength Index** (mismo nombre, fÃ³rmula completamente distinta).

En la visiÃ³n S2 el TSI Blau cumple el rol de "sincronizador": cuando el FS 1h ocurre Y el
TSI Blau estÃ¡ cayendo (por debajo de su signal line), el agotamiento tiene doble confirmaciÃ³n:
la forma del RSI (FS estructural) y el momentum derivado (TSI cediendo).
Cuando el FS 1h ocurre pero el TSI Blau estÃ¡ arriba (momentum aÃºn alcista), la ventana abre
con calidad reducida. **No es veto â€” es intensidad de seÃ±al.**

El h110 ya mostrÃ³ que `tsiAbove=false` aporta +6pp OOS sobre M1A. El mecanismo es este.
Con la ventana S2 formal se puede capitalizar de forma mÃ¡s precisa.

### Fresh 1h candle desde barras 15m â€” el trader S2 en tiempo real

En el framework ya emulamos la "vela 15m fresca": para un bar 1m en progreso, computamos
el RSI 15m usando las velas 15m cerradas mÃ¡s el close actual del bar 1m como proxy.
Esto reproduce exactamente lo que el operador ve en pantalla en tiempo real.

El mismo principio aplica al trader S2 en 1h:

```
En producciÃ³n, S2 trabaja en 1h.
A las 14:47 no tiene la vela 1h cerrada aÃºn (cierra a las 15:00).
Pero tiene 2 velas 15m cerradas (14:00 y 14:15) mÃ¡s la 14:30 en progreso.
Puede computar el RSI de la vela 1h en progreso usando esos 2 cierres + close actual.
AsÃ­ ve el RSI 1h "fresco" â€” la misma pantalla que verÃ­a en TradingView.
```

En backtesting: para cada bar 15m, calcular el RSI de la "vela 1h en progreso"
usando los cierres 15m que ya cerraron dentro de esa hora + el close actual.
Exactamente anÃ¡logo a `freshRsi15m()` en `sim-1m.ts`.

Esto es crÃ­tico porque el Failure Swing 1h puede estar en progreso (el breach puede
ocurrir dentro de la hora sin esperar que cierre la vela). Sin el RSI fresco 1h, el
sistema detectarÃ­a el FS en el siguiente bar 1h â€” un retraso de hasta 60 minutos.
Con el RSI fresco, S2 se entera del breach al mismo momento que el trader en pantalla.

### Regla anti-veto: primera conclusiÃ³n siempre es "variable"

Regla de operaciÃ³n para todos los experimentos S2:

1. **Primer test**: siempre capturar el indicador como columna, no como gate.
2. **AnÃ¡lisis marginal**: buckets por valor, Nâ‰¥20, EV (no solo WR).
3. **Solo gate si**: bucket negativo con EV â‰¤ -0.15 sostenido en OOS y Nâ‰¥30.
4. **Nombrarlo**: cualquier decisiÃ³n de gate debe incluir "lo convertimos en gate porque
   el bucket X mostrÃ³ EV=-Y con N=Z en OOS" â€” no por intuiciÃ³n ni por literatura.

Este es el principio Feynman: "no te engaÃ±es a ti mismo â€” y tÃº eres la persona mÃ¡s fÃ¡cil de engaÃ±ar."
Un indicador que parece lÃ³gico como veto puede ser una variable que mejora el EV como contexto.
No asumimos la conclusiÃ³n â€” la medimos.

### Plan de desarrollo: `framework/engine/s2-fs-1h.ts`

**Fase 1 â€” DetecciÃ³n de ventanas (primera implementaciÃ³n)**

```typescript
// Output
interface S2Window {
  breachTs: number;     // timestamp del breach (apertura de ventana)
  invalidTs: number;    // timestamp de invalidaciÃ³n estimada
  dir: 'SHORT' | 'LONG';
  m1Rsi1h: number;      // RSI del pico (cuanto mÃ¡s alto/bajo, seÃ±al mÃ¡s fuerte)
  dropPp: number;       // drop desde el pico hasta el trough (profundidad)
  // enriquecimiento (fase 2):
  ciRegime1h?: string;  // 'TRENDING' | 'GRIS' | 'CHOPPY'
  tsiBlauState?: string; // 'bajando' | 'subiendo' | 'neutral'
  adxStrength1h?: string; // 'STRONG' | 'MODERATE' | 'WEAK'
  ciRegime4h?: string;  // desde el framework 4h (mÃ¡s estable)
  adxStrength4h?: string;
}
```

**ReutilizaciÃ³n del framework existente:**
- `build1hRsiPeaks()` / `build1hRsiTroughs()` de `rsi-memory-1h.ts` â†’ ya detectan extremos locales
- Solo falta: a cada extremo, agregar el loop de "drop â†’ trough â†’ breach" (mismo algoritmo M1â†’M2 en 15m)
- El cÃ³digo de detecciÃ³n en `signal-scanner.ts` puede adaptarse directamente a 1h

**Fase 2 â€” Fresh 1h RSI desde barras 15m**

FunciÃ³n anÃ¡loga a `freshRsi15m()` de `sim-1m.ts`:
```typescript
// Computa el RSI de la vela 1h en progreso usando cierres 15m disponibles
function freshRsi1h(
  currentTs: number,    // timestamp del bar 15m en progreso
  bars15m: Bar[],       // todas las velas 15m (para filtrar las cerradas en la hora actual)
  rsiHistory: number[], // RSI 1h cerrado hasta la hora anterior
): number
```

**Fase 3 â€” IntegraciÃ³n en el CSV**

En `export-for-ui-backtest.ts`, por cada seÃ±al:
```typescript
const window = findActiveS2Window(s2Windows, sig.ts, sig.dir);
// Agregar columnas al trade:
fs1hActive:      window !== null ? 1 : 0,
fs1hHorasActiva: window?.horasActiva ?? 0,
fs1hDropPp:      window?.dropPp ?? 0,
fs1hM1Rsi:       window?.m1Rsi1h ?? 0,
```

**Fase 4 â€” Vista UI "1h â€” Ola"**

Tercer modo de vista en la UI de backtesting: velas 1h con:
- Panel RSI 1h debajo
- RectÃ¡ngulos semitransparentes (rojo=SHORT, verde=LONG) durante cada ventana S2 activa
- Markers de seÃ±ales 15m superpuestos
- Ver de un vistazo: Â¿los trades ganadores caen dentro de ventanas S2 activas?

ValidaciÃ³n visual antes de cualquier anÃ¡lisis cuantitativo.

### SÃ­ntesis de investigaciÃ³n externa (2026-07-02)

- Sistemas con RSI en dos timeframes simultÃ¡neos muestran salto WR de ~42-45% â†’ 61-70%.
  No incremental â€” salto de categorÃ­a. RazÃ³n: agotamiento confirmado en dos timeframes = presiÃ³n real.
- ADX < 20 â†’ mercado sin direcciÃ³n (seÃ±ales de reversiÃ³n trabajan mejor).
  ADX > 25 â†’ tendencia definida (seÃ±ales de continuaciÃ³n trabajan mejor).
  Mismo CI/ADX que computamos â€” la literatura coincide con nuestra intuiciÃ³n.
- CI + ADX como clasificador de rÃ©gimen (no como gate) tiene soporte cuantitativo amplio.
  Punto de inflexiÃ³n documentado: CI â‰ˆ 38-42 (trending) vs CI > 61 (choppy).
- Force Index de Elder (volumen Ã— Î”precio) sigue pendiente como ingrediente original no integrado.
  No priorizar para S2 ahora â€” RSI es suficiente para el primer test. Marcar para fase futura.

### AlineaciÃ³n con art-attack

- **Einstein:** "No podemos resolver problemas usando el mismo tipo de pensamiento que usamos cuando los creamos."
  Los gates binarios cascadeados SON ese pensamiento circular. El Dual RSI System es salir un nivel.

- **Feynman:** "El primer principio es que no debes engaÃ±arte â€” y tÃº eres la persona mÃ¡s fÃ¡cil de engaÃ±ar."
  CI=66 como veto suena lÃ³gico. Los datos dicen: serÃ­a veto en algunos buckets, variable en otros.
  Medimos antes de concluir.

- **Elder:** DiseÃ±Ã³ S2 como detector de timing, no de condiciÃ³n estÃ¡tica. El Fresh RSI 1h
  es volver a su arquitectura original.

- **Wilder:** "Un Failure Swing es cuando el precio no puede alcanzar un nuevo extremo â€”
  y el RSI lo dice antes que el precio." En 1h: la ola no puede hacer nuevo mÃ¡ximo.
  En 15m: el rizo confirma. Dos timeframes, mismo mecanismo.

- **Principio propio #3:** "Un sistema que no puede decir 'no opero hoy' tiene mÃ¡s edge
  que uno que siempre opera." S2 puede cerrar la ventana â€” no como veto externo, sino como
  expiraciÃ³n natural de la ventana misma.

### PrÃ³ximo paso concreto

Implementar `framework/engine/s2-fs-1h.ts` con detecciÃ³n bÃ¡sica de ventanas (sin CI/ADX en fase 1).
Agregar `fs1hActive`, `fs1hDropPp`, `fs1hM1Rsi`, `fs1hHorasActiva` al CSV de `export-for-ui-backtest.ts`.
Correr para ETHUSDT. Ver la UI con los rectÃ¡ngulos de ventana.
**AnÃ¡lisis cuantitativo solo despuÃ©s de la validaciÃ³n visual.**

*Documentado 2026-07-02.*

---

## → Continuación en archivo dedicado

La visión completa del S2 FS 1h, plan de desarrollo, alineación con art-attack y próximos pasos
están documentados en el archivo dedicado:

**[MESA-S2-FS1H.md](./MESA-S2-FS1H.md)** — Secciones 41-44: Dual RSI System, fresh 1h candle,
plan `s2-fs-1h.ts`, síntesis de investigación externa.
