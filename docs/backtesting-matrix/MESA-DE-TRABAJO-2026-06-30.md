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

*Generado en sesión 2026-06-30. Retomar en próxima mesa de trabajo.*
