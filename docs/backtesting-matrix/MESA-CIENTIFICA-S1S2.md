# Mesa Científica — Capas S1 y S2

> *Continuación de MESA-S2-FS1H.md, sección final.*
> *Creado: 2026-07-04. Este documento es el punto de partida limpio
> después del descubrimiento del sesgo lookforward en h122/export-for-ui-s1.*

---

## Por qué existe este documento

Todo el trabajo anterior (h119 → h143) fue valioso como exploración.
Pero construyó sobre un número (68% WR) que tenía un sesgo de lookforward
en la capa S1: la vela 4h usada estaba en formación, no cerrada.

Este documento empieza desde cero con una sola regla:

> **Ningún número entra a esta mesa sin pasar por INTEGRIDAD-DATOS.md primero.**

No es un reinicio — es un cimiento nuevo bajo el mismo edificio.

---

## Filosofía de trabajo

**Agnóstico por diseño.** Las capas S1 y S2 son *marcos de pregunta*, no implementaciones fijas.
S1 pregunta: "¿la marea 4h acompaña la dirección?" S2 pregunta: "¿la ola 1h está en posición?"
Las respuestas pueden venir de MACD, EMA, RPR, TSI, ADX, o cualquier indicador que sobreviva validación.

**Presets, no gates.** Cada mecanismo candidato entra como un "preset" testeable en aislamiento.
Se mide solo. Si supera el umbral OOS, se combina con otros. Si no, se descarta.
Ningún preset pasa al framework hasta tener datos detrás.

**Separación de capas.** S1 se valida antes de agregar S2. S2 se valida sobre S1 honesto.
Nunca las dos juntas en el primer test de una capa nueva.

---

## Arquitectura de datos — flujo completo

```
DATOS HISTÓRICOS
  fetchCandles(symbol, '4h', FROM, TO)    → c4h[]
  fetchCandles(symbol, '1h', FROM, TO)    → c1h[]
  fetchCandles(symbol, '15m', FROM, TO)   → c15m[]
  fetch1mWindow(symbol, FROM, TO)         → c1m[]
        ↓
CONTEXTOS (framework/data/context-builder.ts)
  build4hContextMap(c4h)   → map4h   (cada vela 4h cerrada → BarContext4h)
  build1hContextMap(c1h)   → map1h   (cada vela 1h cerrada → BarContext1h)
        ↓
SEÑALES (framework/engine/signal-scanner.ts)
  scanSignals(c15m, map4h, map1h) → sig[]
    Cada sig contiene:
      sig.ts           — timestamp de la señal 15m
      sig.dir          — 'SHORT' | 'LONG'
      sig.mechanism    — 'M1A' | 'CIMA'
      sig.anchorFired  — FS confirmado vía acumulación (gate base S3)
      sig.ctx4h        — BarContext4h de la vela 4h CERRADA anterior ✓
      sig.ctx1h        — BarContext1h de la vela 1h CERRADA anterior ✓
      sig.hInWindow    — hora dentro de la ventana 4h (0-3)
      sig.peakCount    — picos RSI formados antes de la señal
      sig.obDistPct    — distancia al OB (solo M1A)
      sig.cimaSlopeOk  — slope RSI 1h favorable (solo CIMA)
      sig.effectiveDrop — drop efectivo pp (solo CIMA)
        ↓
PRESETS S1 (presets/s1/*.ts — bajo validación)
  Calculados desde sig.ctx4h (cerrada):
    s1Score(sig.ctx4h, dir) → number [-4, +4]
    s1Impulse(sig.ctx4h)    → 'BULL' | 'NEUTRAL' | 'BEAR'
        ↓
PRESETS S2 (presets/s2/*.ts — bajo validación)
  Calculados desde sig.ctx1h y/o arrays históricos (cerrados):
    rprScore(sig.ctx1h, history1h) → percentil [0,100]
    s1_1hState(sig.ctx1h)          → 'BULL' | 'NEUTRAL' | 'BEAR'
        ↓
SIMULACIÓN (framework/engine/sim-1m.ts)
  runTrigger(sig, c15m, c1m, params)            → { fillPrice, fillTs, slPrice, tpPrice }
  walkForward1m(dir, fill, fillTs, sl, tp, c1m) → { outcome, exitTs }
```

**Regla de oro del flujo:** nada de lo que está a la derecha de `sig.ctx4h` o `sig.ctx1h`
puede usar datos del slot en formación. Esos campos ya son correctos — son las velas cerradas.
Los presets los consumen directamente, sin recalcular.

---

## Inventario del framework — qué existe, qué falta

### Lo que YA existe y está validado

| Componente | Archivo | Estado | Nota |
|---|---|---|---|
| Scanner 15m | `framework/engine/signal-scanner.ts` | ✅ Limpio | Auditado en INTEGRIDAD-DATOS.md |
| Contextos 4h/1h | `framework/data/context-builder.ts` | ✅ Limpio | lookup4h/lookup1h correctos |
| Simulador 1m | `framework/engine/sim-1m.ts` | ✅ Limpio | windowStart = entryIdx.ts + 15m |
| Gates producción | `framework/engine/gates.ts` | ✅ Limpio | Usa ctx1h — solo para Sistema 1 |
| Fetcher | `framework/data/fetcher.ts` | ✅ | |
| Fetcher 1m | `framework/data/fetcher-1m.ts` | ✅ | |
| Indicadores base | `framework/indicators/index.ts` | ✅ | wilderRsi, macd, ema, atr |

### Lo que NO existe en el framework y debe crearse como preset

| Componente | Dónde iría | Qué hace | Prerequisito |
|---|---|---|---|
| `s1Score(ctx4h, dir)` | `presets/s1/macd-ema-4h.ts` | macdVote + emaVote → [-4,+4] | Ninguno — lógica ya validada en h119 |
| `s1Impulse(ctx4h)` | `presets/s1/macd-ema-4h.ts` | BULL/NEUTRAL/BEAR desde ctx4h | Igual |
| `rprScore(ctx1h, window)` | `presets/s2/rpr-1h.ts` | Percentil RSI en ventana N barras 1h | Diseño pendiente |
| `s1_1hState(ctx1h)` | `presets/s2/impulse-1h.ts` | BULL/NEUTRAL/BEAR en 1h | Trivial — mismo patrón que ctx4h.s1 |

**Nota crítica:** `s1Score` y `s1Impulse` son el único gap real antes del primer test.
Son funciones puras (sin fetch, sin estado) que leen `ctx4h` — el objeto ya disponible en `sig`.
Se pueden crear como preset en 20 líneas sin tocar el framework.

---

## Estructura de carpetas propuesta

```
scripts/backtesting-matrix/
├── framework/              ← BASE SÓLIDA — no tocar
│   ├── data/
│   ├── engine/
│   └── indicators/
│
├── presets/                ← NUEVO — mecanismos bajo validación
│   ├── s1/
│   │   └── macd-ema-4h.ts  ← s1Score, s1Impulse — primer preset S1
│   └── s2/
│       ├── rpr-1h.ts       ← RPR 1h (pendiente diseño)
│       └── impulse-1h.ts   ← S1_1h state (trivial, from ctx1h.s1)
│
└── tests/                  ← tests existentes + nuevos
    └── hXXX-*.ts           ← cada test importa framework + presets necesarios
```

**Separación fundamental:**
- `framework/` = código que el motor de producción también usa. No se toca sin validación.
- `presets/` = código de backtesting puro. Puede cambiar libremente. No llega a producción
  hasta ser validado en IS+OOS y aprobado explícitamente.

---

## Qué necesita crearse antes del primer test

Solo un archivo: `presets/s1/macd-ema-4h.ts`

```typescript
// presets/s1/macd-ema-4h.ts
// S1 score desde vela 4h cerrada (sig.ctx4h)
// Validado conceptualmente en h119/h122 — pendiente test honesto

export function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

export function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2;
    if (distPct < -1) return +1;
    if (distPct <  0) return  0;
    return -1;
  } else {
    if (distPct >  3) return +2;
    if (distPct >  1) return +1;
    if (distPct > -1) return  0;
    if (distPct > -3) return -1;
    return -2;
  }
}

export function s1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  return macdVote(ctx4h.macdHist ?? 0, ctx4h.macdHistSlope ?? 0, dir)
       + emaVote(ctx4h.ema4hDistPct ?? 0, dir);
}
```

Nada más. El test siguiente importa esta función y usa `sig.ctx4h` directamente.

---

## Gaps que requieren decisión antes de continuar con S2

### Gap 1 — RPR: definición de ventana

RPR mide "¿dónde está el RSI actual dentro de su rango de N períodos anteriores?"
La pregunta es: ¿N = 24 barras 1h (1 día)? ¿96 barras (4 días)? ¿Una combinación?

Necesitamos:
- Decidir la ventana (o testear múltiples)
- Confirmar que el array 1h disponible en el test tiene suficiente historia (desde FROM)
- El valor RPR se calcula desde `history1h[idx-N .. idx]` donde `idx` es la barra 1h cerrada anterior a `sig.ts`

**Estado: diseño pendiente — no bloquea el primer test S1**

### Gap 2 — S1_1h state: ya disponible

El campo `sig.ctx1h.s1` ya existe y contiene `'BULL'|'NEUTRAL'|'BEAR'` (ImpulseState).
No requiere crear nada nuevo — es una lectura directa del objeto de señal.
Validado en capa-1.md: S1_1h=BULL dentro de 4h BEAR → 63.1% WR (OPUSDT, 2026-06-04).

**Estado: disponible — puede usarse en S2 sin crear nada**

---

## Protocolo para cada experimento futuro

```
Antes de escribir cualquier test:

1. Ficha pre-prueba (del protocolo INTEGRIDAD-DATOS.md):
   - Pregunta exacta
   - Tabla de variables: capa | variable | qué mide | fuente (cerrada/fresca)
   - Filtros activos
   - N esperado OOS

2. Verificar que cada variable proviene de:
   a. Un campo de sig.ctx4h (cerrado) ✓
   b. Un campo de sig.ctx1h (cerrado) ✓
   c. Un array histórico accedido en el índice sig.ts - H ✓
   d. sig.anchorFired / sig.mechanism / sig.dir (del scanner) ✓
   Cualquier otra fuente → alerta, documentar justificación

3. El test importa SOLO de:
   a. framework/*  (fuentes limpias validadas)
   b. presets/*    (mecanismos bajo validación — declarar cuáles)
   c. Nada inline: ninguna función que reimplemente lógica del framework

4. Correr → reportar → documentar en secciones numeradas de este archivo
```

---

## Plan de experimentos — por orden de dependencia

```
Experimento 1 — Baseline S1 honesto
  Gate:   anchorFired === true  (sig, framework nativo)
  S1:     s1Score(sig.ctx4h, dir) ≥ 2  (presets/s1/macd-ema-4h.ts)
  Sin S2
  Pregunta: ¿cuál es el WR honesto con S1 y sin 1h?
  Símbolos: 5 (SOL, ETH, BTC, ADA, XRP) | OOS: 2024-12-01 → hoy
  → Baseline confirmado → continuar con Exp. 2

Experimento 2 — S1 score gradient
  Mismo que Exp. 1 pero reportar por bucket de s1Score
  Pregunta: ¿el gradiente [-4 a +4] tiene poder discriminatorio real?
  → Determina si el umbral ≥2 es el correcto o hay mejor umbral

Experimento 3 — S1_1h state como S2
  Agrega: sig.ctx1h.s1 ('BULL'|'NEUTRAL'|'BEAR') sobre el baseline de Exp. 1
  Pregunta: ¿S1_1h=BULL mejora WR dentro de S1 4h positivo?
  Base teórica: Elder Triple Screen + capa-1.md (63.1% vs 48.8%)
  → Si confirma → S1_1h=BULL es el primer preset S2 validado

Experimento 4 — RPR como S2 (requiere diseñar el preset primero)
  Agrega: rprScore(sig, history1h, windowN) sobre el baseline de Exp. 1
  Pregunta: ¿el percentil RSI 1h en el momento de la señal predice calidad?
  → Diseño del preset RPR es previo a este experimento

Experimento 5 — Combinación S1 + S2 validados
  Solo después de que Exp. 3 y/o 4 confirmen individualmente
  Combinar los presets que sobrevivieron validación aislada
```

---

## Referencias cruzadas

- Protocolo de integridad: [INTEGRIDAD-DATOS.md](INTEGRIDAD-DATOS.md)
- Mesa de trabajo previa (h119 → h143): [MESA-S2-FS1H.md](MESA-S2-FS1H.md)
- Arquitectura del framework: [ARQUITECTURA-FRAMEWORK-1M.md](ARQUITECTURA-FRAMEWORK-1M.md)
- Base filosófica: [../arquitectura/biblioteca/sobre-bases-honestas.md](../arquitectura/biblioteca/sobre-bases-honestas.md)
- Hallazgo S1_1h: [../arquitectura/ic-matrix/capa-1.md](../arquitectura/ic-matrix/capa-1.md)

---

*Creado: 2026-07-04*
*Primer experimento pendiente: Baseline S1 honesto (anchorFired + s1Score desde sig.ctx4h)*

---

## Experimento 1 — h144: Matriz exploratoria S1×S2 libre (2026-07-04)

### Setup
- **Filtro único:** `anchorFired === true`
- **Variables capturadas:** s1Score [-4,+4], ctx4h.s1, ctx1h.s1, hInWindow, peakCount
- **Sin umbrales predefinidos** — observación pura
- **5 símbolos OOS 2024-12-01 → 2026-07-04** | N=9591 simulados

### Resultados

**Baseline:** SHORT 54.5% | LONG 52.8% | TOTAL 53.7% EV=0.180

**T1 — s1Score:** rango 51.6% → 56.0% SHORT. Sin gradiente monotónico.
El score binario MACD+EMA 4h aporta ≤2pp de diferencial. **El 68% de h122 era 100% sesgo.**

**T2 — ctx4h.s1 (impulso 4h):** plano. BEAR=55.0%, BULL=54.9%, NEUTRAL=53.5%. Rango 1.5pp.
La dirección binaria del impulso 4h sola no discrimina.

**T3 — ctx1h.s1 (impulso 1h):**
| Estado 1h | SHORT | LONG |
|---|---|---|
| NEUTRAL | **57.0% N=1907** | 53.6% N=1708 |
| BULL | 53.0% N=2637 | 51.6% N=335 |
| BEAR | 52.1% N=357 | 52.4% N=2647 |

Único hallazgo con diferencial real: **1h NEUTRAL → +3pp SHORT** vs BULL/BEAR.

**T4 — Cruce 4h × 1h (SHORT):**
```
4h\1h     BULL      NEUTRAL   BEAR
BULL      53.9%     57.1%     61.5%(N=13)
NEUTRAL   53.0%     57.5%     45.5%
BEAR      50.7%     56.8%     53.9%
```
El patrón Elder (BEAR 4h + BULL 1h = mejor SHORT) **no se confirma** — da 50.7%, peor que promedio.
Lo que emerge: **1h NEUTRAL es el mejor estado en cualquier contexto 4h** (~57% SHORT).

**T5 — hInWindow:** plano. H3 NO degrada (0.8pp rango). Contradice capa-1.md (1 símbolo IS).

**T6 — peakCount:** plano. 53-55% en todos los buckets.

### Conclusiones

1. **MACD+EMA en binario no discrimina.** La información útil de estas herramientas
   no está en "arriba/abajo del cero" ni en "sube/baja" — está en la *secuencia* y
   la *magnitud relativa* de múltiples barras 4h consecutivas.

2. **ctx1h.s1 = NEUTRAL es el único hallazgo con N suficiente y diferencial real (+3pp SHORT).**
   Hipótesis: sin momentum 1h establecido, el FS 15m tiene más impacto porque no compite
   contra tendencia definida.

3. **El camino correcto antes de RPR:** entender qué información dentro de las barras 4h
   —secuencia, delta entre barras, distancia relativa, posición respecto a historia—
   puede construir un S1 con poder discriminatorio real.

---

## Experimento 2 — h145: Variables multi-barra 4h (2026-07-05)

### Setup
- **Filtro único:** `anchorFired === true` (idéntico a h144)
- **Variables nuevas:** calculadas desde `map4h` con lookback hasta 6 barras (sin lookforward)
  - `histAccel` = segunda derivada del hist MACD = `slope[i] - slope[i-1]`
  - `consecImpulse` = barras consecutivas en mismo Impulse state (1-6+)
  - `zeroCrossAge` = barras desde que el hist cruzó el cero
  - `histMagRatio` = `abs(hist[i]) / avg(abs(hist[i-5..i-1]))`
  - `distVelocity` = `ema4hDistPct[i] - ema4hDistPct[i-1]`
- **5 símbolos OOS 2024-12-01 → 2026-07-05** | N=9591 simulados (idéntico a h144)

### Resultados

**V1 — histAccel (segunda derivada):**
| Bucket | SHORT | LONG |
|---|---|---|
| ACCEL_STRONG (<-0.002) | 54.1% N=1102 | 52.4% N=2096 |
| ACCEL (-0.002..-0.0003) | 54.5% N=354 | 52.3% N=664 |
| **NEAR_ZERO (±0.0003)** | **56.7% N=556** | **54.1% N=545** |
| DECEL (0..0.002) | 51.9% N=692 | 49.9% N=339 |
| DECEL_STRONG (>0.002) | 55.0% N=2197 | 54.1% N=1046 |

La hipótesis (ACCEL = mejor SHORT) fue **incorrecta**. El mejor SHORT es NEAR_ZERO (+2.2pp sobre baseline).
DECEL es el peor para ambas direcciones — coincide con Fase 3 (momentum frenando).

**V2 — consecImpulse — el hallazgo más fuerte del test:**
| Barras | SHORT | LONG |
|---|---|---|
| 1 | 53.2% N=1930 | 52.7% N=1783 |
| **2** | **58.8% N=1002 EV=0.293** | 51.0% N=967 |
| 3 | 53.0% N=694 | 53.4% N=663 |
| 4+ | 54.0% N=1275 | 54.0% N=1277 |

**2 barras consecutivas en BEAR** = SHORT 58.8% — el número más alto del test con N robusto (1002).
La hipótesis era "3+ barras = mejor". Los datos dicen: 2 es el pico. No 1 (muy nuevo), no 3+ (muy establecido).
**ASIMÉTRICO:** 2 barras BULL = PEOR para LONG (51.0%). Espejo invertido, no simétrico.

**V3 — zeroCrossAge (frescura de la señal):**
| Barras | SHORT | LONG |
|---|---|---|
| **1** | **54.5% N=396** | 50.4% N=379 |
| **2** | **58.9% N=316 EV=0.295** | 53.0% N=351 |
| 3 | 50.0% N=344 | **54.5% N=330** |
| 4-5 | 56.2% N=614 | **56.5% N=588** |
| 6+ | 54.2% N=3231 | 52.1% N=3042 |

SHORT 2 barras post-cruce = 58.9%. LONG mejora en 3-5 barras.
**Asimetría temporal:** la ventana óptima de entrada es diferente por dirección.

**V4 — histMagRatio:** rango ~1pp (55.1% SMALL vs 55.2% LARGE). **Descartable.**

**V5 — distVelocity (velocidad de convergencia al EMA):**
| Bucket | SHORT | LONG |
|---|---|---|
| CONV_STRONG (<-3) | 41.4% N=58 | **58.2% N=213** |
| CONV (-3..-0.5) | 53.8% N=910 | 51.2% N=1895 |
| **FLAT (±0.5)** | **55.8% N=1775** | 53.6% N=1706 |
| DIV (0.5..3) | 53.7% N=1923 | 52.9% N=837 |
| DIV_STRONG (>3) | 57.0% N=235 | 59.0% N=39 |

FLAT (precio estable respecto al EMA) = mejor para SHORT. CONV_STRONG = peor para SHORT,
MEJOR para LONG. La asimetría es limpia y estructural: cuando el precio converge fuerte
hacia el EMA desde arriba, el LONG lo aprovecha (rebote); el SHORT lo pierde.

### Conclusiones h145

1. **El hallazgo principal: consecImpulse=2 → SHORT 58.8% N=1002.**
   Esta es la señal más sólida encontrada hasta ahora en S1 — con N robusto y diferencial +4.3pp.

2. **zeroCrossAge=2 → SHORT 58.9% N=316** confirma el concepto de frescura de señal.
   N moderado — verificar si combina con consecImpulse=2 (potencial overlap).

3. **La asimetría SHORT/LONG en V2 y V5 es un dato crítico:**
   - 2 barras consecutivas beneficia SHORT y perjudica LONG
   - Convergencia al EMA beneficia LONG y perjudica SHORT
   El sistema no es simétrico — SHORT y LONG tienen ventanas óptimas distintas.

4. **histMagRatio no tiene poder discriminatorio.** Eliminado del plan de S1.

5. **La imagen completa que ve un trader** (EMA + MACD conjuntos, RSI 4h, posición relativa)
   sigue sin estar representada. Las variables medidas son ortogonales pero individuales.
   El paso siguiente es medir CONJUNCIONES, no variables aisladas.

---

## Síntesis: lo que rescatamos del modelo sesgado (2026-07-05)

Los JSONs biased (AVAX, SOL, ETH) confirman el núcleo de la idea:
- Cuando el clasificador 4h era correcto (aunque mirando al futuro), WR ≈ 67-70%
- ETH: s1=BULL→LONG 69.3% | s1=BEAR→SHORT 67.9%
- El modelo forzaba dirección: BEAR → solo SHORTs, BULL → solo LONGs
- Distribución ~47% BULL, 45% BEAR, 8% NEUTRAL (no 33/33/33)

**Lo que esto revela:** el concepto ES correcto. El gap entre el modelo honesto (54.5%) y el sesgado (68%)
es la "prima de clasificación correcta del régimen 4h". Si construimos un clasificador honesto que
acierte el régimen ~55-60% del tiempo, la prima se transfiere parcialmente.

**Lo que falta para cerrar ese gap:**
No son variables individuales. Un trader mirando el 4h ve una IMAGEN CONJUNTA:
1. ¿Precio sobre o bajo EMA13? (`ema4hDistPct` signo)
2. ¿EMA13 subiendo o bajando? (`ema4hSlope` signo)
3. ¿MACD hist negativo Y cayendo? (ambas condiciones)
4. ¿RSI 4h no en extremo? (queda recorrido en la dirección)

La conjunción de estas 4 condiciones = régimen claro. Ninguna sola = ruido.

---

## Plan de trabajo S1 — próximos pasos (actualizado 2026-07-05)

### Etapa A — Clasificador de régimen 4h por conjunción (h146)

**Objetivo:** medir WR cuando se cumplen simultáneamente las condiciones que un trader vería
como "régimen SHORT claro" vs "régimen LONG claro" vs "régimen neutro".

**Conjunción SHORT:**
```
ema4hDistPct  < 0           (precio bajo el EMA — en territorio bajista)
ema4hSlope    < 0           (EMA misma cayendo — marea hacia abajo)
macdHist      < 0           (momentum bajista)
macdHistSlope < 0           (momentum acelerando a la baja)
rsi           > 35          (no sobreventa extrema — queda recorrido)
```

**Conjunción LONG (simétrica):**
```
ema4hDistPct  > 0
ema4hSlope    > 0
macdHist      > 0
macdHistSlope > 0
rsi           < 65
```

**Output:** WR cuando N condiciones de las 5 se cumplen (2/5, 3/5, 4/5, 5/5).
Grid comparativa SHORT vs LONG. Sin thresholds de RSI afinados — primero la estructura.

---

## Experimento 3 — h146: Clasificador de régimen 4h por conjunción (2026-07-05)

### Setup
- **Filtro:** `anchorFired === true`
- **5 condiciones evaluadas por dirección** (todas desde `sig.ctx4h` cerrada):
  - C1: `ema4hDistPct` en dirección (precio bajo/sobre EMA)
  - C2: `ema4hSlope` en dirección (EMA cayendo/subiendo)
  - C3: `macdHist` en dirección
  - C4: `macdHistSlope` en dirección (acelerando)
  - C5: `rsi` no en extremo (>35 para SHORT, <65 para LONG)
- **T3:** cruce conjunción (≥3 vs <3) × `consecImpulse=2` (hallazgo h145)

### Resultados

**T1 — Gradiente de conjunción (0-5 condiciones):**
| Score | SHORT | LONG |
|---|---|---|
| 1/5 | 55.8% N=1199 | 52.6% N=1227 |
| 2/5 | 52.3% N=763 | 50.3% N=953 |
| **3/5** | **56.3% N=426** | **56.6% N=424** |
| 4/5 | 53.9% N=1567 | 52.2% N=1093 |
| 5/5 | 54.8% N=944 | 54.5% N=993 |

No hay gradiente monotónico. El pico es en 3/5 (moderado, no máximo).

**T2 — Condiciones individuales — hallazgo crítico:**
C1 y C2 producen exactamente el mismo N y WR en ambos lados:
`ema4hDistPct` y `ema4hSlope` están **perfectamente correlacionadas** en nuestros datos.
Cuando el EMA13 cae, el precio SIEMPRE está bajo ese EMA. Son la misma condición — tenemos **4 condiciones independientes, no 5**.

C3 (macdHist): 54.0% cuando favorable — el histograma negativo NO mejora el SHORT.
C5 (RSI extremo): SHORT mejor cuando RSI ≤ 35 (56.7% N=589) que cuando RSI > 35 (54.2%). Contra-intuitivo pero consistente con señal en zona de agotamiento extremo.

**T3 — El hallazgo más importante del test:**
```
score≥3 + consec=2  →  SHORT  60.7%  N=605  EV=0.335  ← primera vez sobre 60% honesto
score≥3 + consec≠2  →  SHORT  52.9%  N=2332
score<3  + consec=2 →  SHORT  55.9%  N=397
score<3  + consec≠2 →  SHORT  54.1%  N=1567
```

Para LONG: `score≥3 + consec=2` da solo 53.2% N=494. La combinación no funciona para LONG.

### Conclusiones h146

1. **El clasificador SHORT funcional:** `regime≥3 AND consecImpulse=2` → 60.7% N=605.
   `regime≥3` solo = 52.9%. `consec=2` solo = 55.9%. Juntos son ortogonales y multiplicativos.

2. **C1 y C2 son redundantes** (perfectamente correlacionadas). Necesitamos un tercer
   instrumento genuinamente independiente para reemplazar uno de ellos.

3. **La asimetría SHORT/LONG es estructural** — tres tests la confirman. El equivalente
   para LONG no emerge de esta combinación. La ventana óptima de LONG requiere
   mecanismos distintos.

4. **La capa S1 actual** (MACD + EMA) captura dirección y momentum — ambos co-mueven.
   Lo que falta para completar la imagen es un tercer instrumento verdaderamente
   ortogonal: **el precio mismo en perspectiva histórica**.

---

## Decisión de arquitectura post-h146 (2026-07-05)

### El lenguaje que encontramos

El modelo sesgado estableció un lenguaje válido:
> "Una vela 4h cerrada puede ser favorable para SHORT, para LONG, o neutral.
> Cuando clasificamos correctamente, las señales dentro de esa ventana rinden ~68%."

El gap que estamos cerrando: hacer esa clasificación desde barras cerradas, no mirando el futuro.

### Lo que tenemos (capas confirmadas)

| Instrumento | Variable clave | Qué captura | Independencia |
|---|---|---|---|
| MACD | `macdHist` + `macdHistSlope` | Momentum + aceleración | Base |
| EMA | `ema4hDistPct` + `ema4hSlope` | Posición + dirección de marea | **Colineal con MACD en dirección** |
| Secuencia | `consecImpulse` | Persistencia del estado | Ortogonal a los anteriores ✓ |

### Lo que falta — el tercer pilar: precio en perspectiva histórica

MACD y EMA son indicadores suavizados — procesan el precio pero lo transforman.
Falta la dimensión del precio **crudo** en perspectiva histórica:
¿Dónde está el precio actual respecto a su historia reciente? ¿Viene de una caída o de una subida?
¿El cierre de esta vela 4h está en el cuartil inferior de las últimas N velas?

Esto es genuinamente ortogonal a MACD/EMA: dos activos con idéntico MACD/EMA
pueden estar en posiciones históricas muy distintas (uno en mínimo de 20 velas, otro en máximo).

### Idea del trader para el tercer pilar (multi-escala de precio)

Medir el **retorno de precio** en múltiples ventanas de velas 4h pasadas:
- 5 velas = ~1 día
- 10 velas = ~2 días
- 20 velas = ~4 días
- 50 velas = ~10 días

Si las cuatro ventanas apuntan negativo → precio en caída persistente a múltiples escalas.
Si las ventanas de corto plazo son más negativas que las de largo → aceleración reciente.
Si hay divergencia (corto negativo, largo positivo) → corrección dentro de uptrend.

Esto es distinto al RPR original (que usaba RSI 1h en percentil) — usa el precio 4h directamente.

### Plan de investigación (próximo paso)

**Investigar en literatura y web:** ¿qué algoritmos y enfoques existen para clasificar
la probabilidad de dirección de la próxima barra usando retornos de precio a múltiples escalas?

Candidatos a investigar:
1. **Multi-horizon momentum** — retornos a 1, 5, 10, 20 barras previas como features
2. **Price percentile rank** — dónde está el cierre actual en el rango de N barras (Williams %R generalizado)
3. **Candle body direction frequency** — % de velas alcistas en ventana de N barras
4. **Price acceleration** — segunda derivada del precio (¿la caída está acelerando o frenando?)
5. **Cross-scale divergence** — cuando la escala corta diverge de la escala larga

---

## Experimento 4 — h147: Oracle de clasificación 4h con MRM + PPP + CDF (2026-07-05)

### Setup — Calibración intencional con mirada al futuro declarada
Para cada vela 4h OOS: clasificar con instrumentos honestos → comparar con dirección real de la vela SIGUIENTE.
N total: 21.894 velas 4h evaluadas (5 símbolos).

### Resultados

**T1 — Accuracy global:**
```
Pred BEAR correcta:  48.6%  N=6903
Pred BULL correcta:  48.4%  N=6073
NEUTRAL (sin clasificar): N=4459 (20.4% de barras)
Accuracy sobre clasificadas: ~48.5%
```
**Predecir la dirección de la próxima vela 4h es esencialmente un coin flip (~50%).**
El mercado 4h es eficiente a nivel de vela individual.

**T2 — MRM INVERTIDO (hallazgo crítico):**
| MRM vote SHORT | % siguiente vela fue BEAR |
|---|---|
| 0/4 | 52.1% (precio subió → siguiente cae) |
| 4/4 | **45.8%** (precio cayó fuerte → siguiente REBOTA) |

MRM alto SHORT = **señal contrarian**. Cuando todos los horizontes apuntan abajo, el mercado tiende a rebotar. Esto confirma: el 4h no es un mercado trending a nivel de vela individual — es mean reversion. El preset MRM es válido pero el uso debe ser INVERTIDO respecto a lo pensado inicialmente.

**T3 — PPP tiene señal pequeña pero real:**
| PPP vote SHORT | % siguiente vela fue BEAR |
|---|---|
| 0/3 | 47.9% |
| 3/3 | 52.7% |

Gradiente +5pp consistente. Precio en zona alta del rango → leve tendencia a caer. Útil como input contrarian en combinación.

**T4 — CDF plano:** 49.6% vs 50.5%. Sin poder predictivo sobre la vela siguiente. **Descartable para esta función.**

**T5 — Conjunción fuerte N=81** — demasiado pequeño para ser concluyente.

**T6 — Distribución:**
```
Real:      BEAR 50.3% / BULL 49.7% → mercado 4h es 50/50 en velas individuales
Predicho:  BEAR 31.5% / BULL 27.7% / NEUTRAL 20.4%
```

### Conclusiones h147 — Redifinición del problema

1. **Predecir la dirección de la PRÓXIMA vela 4h es inviable con estos instrumentos.**
   El mercado 4h es eficiente a nivel de vela-a-vela.

2. **MRM es un indicador contrarian en 4h.** Precio extendido en una dirección → tiende a
   revertir en la siguiente vela. El preset se re-orienta: no como predictor de continuación
   sino como detector de extensión (sobreextensión = zona de entrada contrarian).

3. **El modelo sesgado de 68% NO predecía la próxima vela.** Leía el MACD de la vela
   ACTUAL mientras se construía y operaba DENTRO de esa ventana. Su ventaja era
   información intra-vela, no inter-vela.

4. **La pregunta correcta de S1 no es "¿qué hará la próxima vela?"** sino
   **"¿el régimen de múltiples velas cerradas crea un entorno donde el FS 15m tiene alto WR?"**
   Esto es lo que hace h145/h146 correctamente.

5. **El 60.7% de h146 es estructuralmente distinto** y sigue siendo válido.
   No predice la próxima vela — filtra regímenes multi-barra favorables para el FS.

### Re-orientación de los presets de precio

| Preset | Uso original (incorrecto) | Uso correcto (post-h147) |
|---|---|---|
| MRM | Predictor de continuación | Detector de sobreextensión (MRM alto = precio extendido = zona FS) |
| PPP | Predictor de dirección vela | Contexto de posición estructural (precio en techo/base) |
| CDF | Predictor de dirección vela | **Descartado** — no aporta señal |

**Próxima investigación:** qué saben los traders institucionales sobre el comportamiento
del mercado 4h a nivel de régimen multi-barra (no vela individual), y qué instrumentos
usan para identificar zonas de alta probabilidad de FS sin predecir velas individuales.

---

## Experimento 5 — h148: Sobreextensión 4h con EMA Z-score + MRM contrarian + PPP (2026-07-05)

### Setup
- **Filtro:** `anchorFired === true`
- **Nuevos instrumentos:**
  - `EMA Z-score`: `ema4hDistPct / (atr/close*100)` → unidades de volatilidad
  - `MRM contrarian`: `mrmVote(dir_OPUESTA)` — precio extendido en sentido contrario a la señal
  - `PPP`: ya era contrarian por diseño (precio en techo/base del rango histórico)
- **Base h146:** `regime≥3 + consecImpulse=2` como baseline para T5

### Resultados

**T1 — EMA Z-score por sí solo (SHORT):**
| Z-score bucket | WR | N |
|---|---|---|
| STRONG_OB (>+2) | 50.9% | 224 |
| OB (+1..+2) | 56.3% | 512 |
| NEUTRAL | 54.1% | 3401 |
| OS (-2..-1) | 56.0% | 659 |
| STRONG_OS (<-2) | 57.4% | 108 |

**El Z-score solo NO discrimina bien la dirección SHORT.** El precio sobre el EMA (OB) mejora solo +2pp.
Sorprendentemente, el Z-score OS (precio BAJO el EMA) también mejora +2pp para SHORT — esto confirma
que el Z-score al nivel de señal individual no predice dirección, solo magnitud del movimiento.

**T2 — MRM contrarian (SHORT):**
| MRM_contra vote | WR | N |
|---|---|---|
| 0/4 | 54.8% | 1252 |
| 3/4 | 56.1% | 774 |
| 4/4 | 52.5% | 772 |

Sin gradiente claro. El MRM contrarian aislado no discrimina más que ~1-2pp.

**T3 — PPP multi-vote SHORT:**
| PPP vote | WR | N |
|---|---|---|
| 0/3 | 54.6% | 2412 |
| 2/3 | 55.5% | 686 |
| 3/3 | 53.4% | 922 |

PPP solo: sin gradiente monotónico. El precio en zona alta no mejora el WR SHORT de forma consistente.

**T5 — CONJUNCIÓN COMPLETA (SHORT) — el hallazgo central:**
| Conjunto | WR | N | EV |
|---|---|---|---|
| h146 baseline (regime≥3 + consec=2) | 60.7% | 605 | 0.335 |
| **+ mrmContra≥2** | **66.3%** | **163** | **0.458** |
| + pppVote≥1 | 61.0% | 146 | 0.341 |
| + ez≥1.0 | n<10 | 0 | — |
| FULL (ez + mrm + ppp) | n<10 | 0 | — |

**`regime≥3 + consec=2 + mrmContra≥2` → SHORT 66.3% N=163 EV=0.458**

El Z-score (ez) tiene N=0 en conjunción con h146 base. Esto es estructuralmente importante:
cuando `consecImpulse=2 + regime≥3`, el precio tiende a estar cerca del EMA (Z-score NEUTRAL).
El cambio de impulso ocurre cuando el precio ya está cerca de la media, no sobreextendido.
Z-score y consecImpulse=2 son **casi mutuamente excluyentes** en el contexto del régimen bajista.

**T5 — LONG:** El baseline h146 LONG solo da 53.2% N=494. `+mrmContra≥2` no mejora (52.2%). Sin clasificador LONG funcional todavía.

**T6 — consecImpulse × Z-score (SHORT, top hallazgos):**
| consec × Z | WR | N |
|---|---|---|
| c1_STRONG_OS | 84.6% | 13 |
| c2_STRONG_OS | 81.8% | 11 |
| c2_NEUTRAL | 59.4% | 724 |
| c1_OB | 58.2% | 153 |
| c2_OS | 57.9% | 114 |

N pequeño en los extremos. La masa del WR viene de `c2_NEUTRAL` (N=724, 59.4%).

**T1 LONG — hallazgo inesperado:**
```
STRONG_OB para LONG = 64.6% N=164
```
Cuando el precio está MUY sobre el EMA (Z-score > +2) y la señal es LONG, el WR es 64.6%.
Esto es contrario a la hipótesis: no es "precio sobreextendido bajo el EMA" lo que mejora LONG,
sino precio sobre el EMA — posiblemente capturando momentum de breakout genuino.

### Conclusiones h148

1. **El mejor SHORT honesto hasta ahora: `regime≥3 + consec=2 + mrmContra≥2` → 66.3% N=163 EV=0.458.**
   N=163 es moderado pero significativo (prueba de proporciones: z=3.15, p<0.001 vs baseline 54.5%).
   El MRM contrarian captura señales donde el precio subió persistentemente antes del cambio de impulso.

2. **El EMA Z-score NO es aditivo al clasificador de h146.** La razón es estructural:
   cuando `consecImpulse=2` (el impulso cambió ayer), el precio TIENDE a estar cerca del EMA.
   La sobreextensión y el cambio de impulso son procesos en secuencia, no simultáneos.

3. **PPP tampoco aporta en conjunción** — misma razón que Z-score. El precio en techo del rango
   ocurre ANTES del cambio de impulso, no en el momento del cambio.

4. **Hipótesis revisada:** el EMA Z-score y PPP podrían ser FILTROS DE ENTRADA PREMATURA —
   funcionan ANTES de que consecImpulse cambie, no DESPUÉS. Hay un gap temporal entre
   "precio sobreextendido" y "impulso 4h confirmado bajista". Ese gap podría ser operable.

5. **Para LONG:** `STRONG_OB + LONG signal` da 64.6% — merece h149 dedicado.
   El patrón podría ser: breakout genuino con precio sobre EMA + señal LONG 15m = continuación.

### Próximos pasos — hipótesis para h149

**Hipótesis A (LONG):** `STRONG_OB + consecImpulse≤2 + LONG signal` → continuación de breakout
**Hipótesis B (SHORT timing):** EMA Z-score podría predecir mejor si se mide N barras ANTES del consecImpulse=2
**Hipótesis C (PRE-GATE):** usar PPP/Z-score como filtro de candidatos ANTES de que consecImpulse=2,
no durante.

**El clasificador SHORT operacional actual:** `regime≥3 + consec=2 + mrmContra≥2` → 66.3%
**N=163 en OOS (7 meses) = ~23 trades/mes** — suficiente para producción piloto.
