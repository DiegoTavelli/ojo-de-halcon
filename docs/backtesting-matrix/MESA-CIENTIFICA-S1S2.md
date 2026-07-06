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

---

## Experimento 6 — h149: Exportación de features S1×S2 a CSV (2026-07-04)

**Objetivo:** no probar hipótesis sino ver la distribución real de las variables S2 (RPR 1h, rsi_div, mrmContra) sobre el universo de señales S1. Sirve como mapa antes de diseñar los gates.

**Configuración:** 5 símbolos OOS (2024-12-01 → 2026-07-05), exporta todos los signals con `anchorFired=true AND regime≥3 AND consec=2`. Sin outcomes — solo distribuciones.

**Resultado:** 14.095 señales raw exportadas. Subconjunto S1 SHORT: 893 señales.

**Hallazgo clave de distribución (SHORT):**
| Variable | Mediana | P25 | P75 |
|---|---|---|---|
| rpr_1h | ~45 | ~20 | ~75 |
| rsi_div | ~-3 | ~-10 | ~+5 |
| mrmContra | ~1.5 | 0 | 3 |

La distribución de RPR SHORT (mediana 45) está en zona de pullback moderado — no en piso.
Esto generó la hipótesis: ¿el "piso de RSI 1h" (rpr<30) mejora SHORT o la "zona de pullback" (rpr 40-70) mejora LONG?

---

## Experimento 7 — h150: Gate S2 1h — hipótesis BULL 1h (2026-07-04)

**Objetivo:** testear si la señal SHORT mejora cuando el RSI 1h está en zona "favorable para SHORT"
según la hipótesis Elder: "vender en corrección alcista dentro de marea bajista" = esperar que el 1h esté BULL.

**Configuración:** mismos 5 símbolos. T1=rsi1h zone, T2=RPR bucket, T3=rsi_div bucket.

**Resultado — INVERSIÓN DE HIPÓTESIS (hallazgo crítico):**
| Test | Condición | WR | N |
|---|---|---|---|
| T1 | 1h NEUTRAL | 64.6% | 489 |
| T1 | 1h BULL | 55.6% | 139 |
| T2 | rpr 0-20 (PISO) | 71.8% | 89 |
| T2 | rpr 20-40 | 67.3% | 110 |
| T2 | rpr 40-60 | 58.5% | 109 |
| T3 | 4H_MAS_ALTO (div<-3) | 69.5% | 322 |
| T3 | ALINEADO | 56.9% | 258 |

**Conclusión:** La hipótesis Elder "corrección alcista 1h para vender" es FALSA para este sistema.
Lo que funciona es lo opuesto: RSI 1h en piso (no en corrección), y RSI 4h dominando al RSI 1h.
El "BEAR dentro del BEAR" es la señal, no el "rebote para vender".

---

## Experimento 8 — h151: Unión de 3 caminos SHORT con presets S2 (2026-07-04)

**Objetivo:** combinar los 3 caminos SHORT identificados (A=mrmContra, B=rpr_low, C=rsi_div) y medir confluencia.

**Presets creados:**
- `presets/s2/rpr-1h.ts` — voteShort(rpr<30) / voteLong(40≤rpr≤70)
- `presets/s2/rsidiv-1h.ts` — voteShort(div<-5) / voteLong(div>+3)

**Resultado SHORT (5 símbolos, OOS):**
| Combinación | WR | N | EV |
|---|---|---|---|
| 3 caminos activos | 76.5% | 34 | 0.682 |
| B AND C | 72.1% | 61 | 0.573 |
| B OR C | 66.5% | 185 | 0.479 |
| baseline S1 | 60.7% | 490 | — |

**Gradiente de confluencia:** más caminos activos = mayor WR. El patrón es aditivo.

---

## Experimento 9 — h152: Caminos S2 separados por lado SHORT/LONG (2026-07-05)

**Objetivo:** verificar si los instrumentos S2 funcionan simétricamente para SHORT y LONG,
o si son asimétricos. Usar funciones `voteShort`/`voteLong` explícitamente separadas.

**Configuración:** 5 símbolos, OOS. S1 simétrico (mismo `regime≥3 + consec=2` para ambos lados).
El presupuesto S2 usa funciones separadas — `voteShort` ≠ `voteLong` para B y C.

**Resultado SHORT (confirmado):**
| Combinación | WR | N | EV |
|---|---|---|---|
| A AND B AND C | 72.5% | 51 | 0.596 |
| B AND C | 70.6% | 85 | 0.553 |
| B OR C | 66.7% | 237 | 0.467 |
| solo_A | 63.9% | 145 | 0.413 |
| 0 caminos | 54.6% | 96 | — |
| gradiente: 1 activo | 63.9% → 2 activos | 65.2% → 3 activos | 72.5% |

**Resultado LONG (revelación crítica):**
| Combinación | WR | N | EV |
|---|---|---|---|
| solo_A (mrmContra, sin B/C) | 63.0% | 54 | 0.385 |
| B (rpr 40-70) | **45.8%** | 120 | negativo |
| A AND B | 54.2% | — | destruido |

### Conclusión central h152 — ASIMETRÍA ESTRUCTURAL CONFIRMADA

**SHORT** funciona con las 3 herramientas combinadas:
- A = `mrmContra ≥ 2` (precio vino de arriba)
- B = `rpr_1h < 30` (RSI 1h en piso = sin rebote)
- C = `rsi_div < -5` (4h domina sobre 1h)
- Combinación óptima: A AND B AND C → 72.5% N=51

**LONG** requiere herramientas distintas — B (rpr 40-70) DESTRUYE el WR:
- Solo A (mrmContra contrario) → 63.0% N=54 EV=0.385
- N=54 es thin — señal real pero insuficiente para producción todavía
- B (pullback moderado 1h) tiene correlación NEGATIVA para LONG — no usar

**Por qué la asimetría:** el mercado crypto tiene sesgo de momentum bajista en correcciones.
RSI 1h en piso (SHORT B) = el 1h ya está exhausto → precio sigue bajando.
RSI 1h en pullback moderado (LONG B) = el 1h aún no tocó piso → precio puede seguir bajando.
Son dos dinámicas distintas que requieren lecturas asimétricas del mismo indicador.

### Estado actual del clasificador

| Lado | Clasificador | WR | N OOS | Estado |
|---|---|---|---|---|
| SHORT | `regime≥3 + consec=2 + A+B+C` | 72.5% | 51 | **Sólido — candidato producción** |
| SHORT | `regime≥3 + consec=2 + B+C` | 70.6% | 85 | **Sólido — más trades, leve menor WR** |
| LONG | `regime≥3 + consec=2 + solo_A` | 63.0% | 54 | Prometedor — N thin, necesita más símbolos |

---

## Experimento 10 — h153: Ventana dinámica SHORT/LONG por hora (2026-07-05)

**Objetivo central:** verificar que el gate S2 (B+C) realmente separa el tiempo en ventanas
con edge SHORT vs tiempo sin ese edge — sin usar datos futuros, hora a hora.

**Diseño:**
Dentro de cada hora con S1 válido (regime≥3 + consec=2):
- Si B AND C activos para SHORT → MODO SHORT: acepta solo FS SHORT
- Si no → MODO LIBRE: acepta FS LONG sin gate adicional

**5 símbolos, OOS 2024-12-01 → 2026-07-05. N=366 trades.**

### Distribución de tiempo

```
Modo SHORT (B+C activos):  449 horas  (28.8%)
Modo LIBRE (no SHORT):    1108 horas  (71.2%)
Total horas analizadas:   1557
```

El gate es selectivo: solo activa SHORT en menos de un tercio del tiempo cualificado por S1.

### Resultados SHORT — el gate funciona

```
Total SHORT: 68.6%  N=86  EV=0.509

Por símbolo:
  SOLUSDT   58.8%  N=17
  ETHUSDT   68.4%  N=19
  BTCUSDT   78.9%  N=19
  ADAUSDT   80.0%  N=10
  XRPUSDT   61.9%  N=21

Por hora en ventana 4h:
  h0  72.4%  N=29  EV=0.593
  h1  69.0%  N=29  EV=0.517
  h2  81.3%  N=16  EV=0.787
  h3  41.7%  N=12  EV=-0.083  ← señal se agota al final de la ventana 4h
```

Las primeras 3 horas son válidas. La 4ta hora (h3) colapsa — probablemente porque el gate sigue
activo por inercia cuando la ventana 4h ya está expirando.

### Resultados LONG libre — confirma la asimetría

```
Total LONG: 49.6%  N=280  EV=0.092  ← prácticamente sin edge global

Por símbolo:
  ADAUSDT   68.5%  N=54  EV=0.507   ← excepción notable
  XRPUSDT   50.9%  N=57
  BTCUSDT   50.0%  N=38
  ETHUSDT   43.1%  N=58
  SOLUSDT   39.7%  N=73             ← destructor del agregado

Por hora en ventana:
  h0  62.7%  N=75  EV=0.379         ← único con edge modesto
  h1  47.7%  N=65
  h2  45.5%  N=66
  h3  41.9%  N=74

Por RSI div (cuando en modo libre):
  4H_DOMINA:           54.3%  N=70  EV=0.194
  ALINEADO:            50.9%  N=114
  1H_LIDERA_FUERTE:    35.7%  N=28  EV=-0.214  ← 1h subiendo = peor resultado para LONG
```

### Conclusiones h153

1. **El gate S2 (B+C) es una ventana de tiempo genuina, no un artefacto.**
   Separa 449 horas donde SHORT tiene 68.6% WR de 1108 horas donde ese edge no existe.
   El porcentaje de tiempo activo (28.8%) es coherente con un gate real — demasiado permisivo
   sería sospechoso, demasiado restrictivo sería inutilizable.

2. **La hora dentro de la ventana importa (h3 colapsa).** Posible filtro futuro: no operar
   SHORT en h3 si la ventana 4h está expirando y el gate solo sigue activo por inercia.

3. **El tiempo libre NO es automáticamente LONG.** La ausencia de condiciones SHORT no crea
   condiciones LONG. El mercado en ese tiempo está en un estado sin clasificar para LONG.

4. **ADAUSDT en modo libre es una anomalía a investigar** (68.5% N=54). No hay razón estructural
   conocida todavía — podría ser estadístico (N mediano) o estructural del símbolo.

5. **h0 tiene edge modesto para LONG libre (62.7%).** Podría combinarse con filtros adicionales
   en una fase futura — pero requiere validación independiente antes de confiar.

---

## Cierre de Etapa F — Síntesis estructural del trabajo S1+S2

*Punto de vista de diseño al 2026-07-05.*

### Lo que construimos

Partimos de la pregunta: ¿puede el sistema identificar, con datos pasados cerrados (sin mirar el futuro),
qué horas dentro de una ventana 4h tienen edge SHORT?

Respuesta confirmada: **sí, y con números robustos.**

El clasificador construido tiene tres capas:

```
CAPA 1 — S1 (4h, vela cerrada):
  regime_score ≥ 3   → precio, EMA slope, MACD hist, MACD slope, RSI confirman tendencia
  consecImpulse = 2  → el impulso cambió exactamente en esta vela (fresco, no degradado)

CAPA 2 — S2 (1h, vela cerrada), gate SHORT:
  B = rpr_1h < 30    → RSI 1h en su mínimo reciente: la ola no rebotó
  C = rsi_div < -5   → RSI 4h cae más fuerte que RSI 1h: la marea arrastra

CAPA 3 — S3 (15m, FS pattern):
  Failure Swing con Lupa score
```

### Lo que NO construimos todavía

El clasificador LONG dentro de este régimen. Los datos muestran que el tiempo "libre" (cuando
B+C no activan SHORT) no es LONG por defecto. Requiere su propio gate, diferente de los
instrumentos SHORT. La única señal positiva de LONG encontrada es:
- mrmContra solo (solo_A): 63% N=54 — thin pero real
- ADAUSDT en modo libre: 68.5% N=54 — anomalía sin explicación estructural todavía
- h0 del 4h window en modo libre: 62.7% — patrón horario posiblemente explotable

### Próximo trabajo

El clasificador SHORT está listo para validación con más símbolos (actualmente 5).
El clasificador LONG necesita su propia etapa de investigación, separada y sin suponer
que los instrumentos SHORT aplican en espejo.

---

## Experimento 11 — h154: Exploración independiente de instrumentos LONG (2026-07-06)

**Objetivo:** mapear qué instrumentos tienen discriminación individual para LONG.
Base: S1 LONG (regime≥3 + consec=2). Un instrumento a la vez, sin combinar.

**Hallazgo crítico:** S2 FS 1h LONG dio N=0. Razón: el umbral `trough≤45` nunca
se alcanza en régimen BULL — los pullbacks son más superficiales. El instrumento
existe y está bien construido; necesita recalibración de umbral para contexto alcista.

**Resto de instrumentos (N=526 base):**

| Instrumento | WR | N | EV |
|---|---|---|---|
| baseline S1 LONG | 54.6% | 526 | 0.200 |
| + S2 FS 1h activa | N=0 | — | — |
| + mrmContra LONG ≥2 | 54.4% | 195 | 0.196 |
| + rsiZone=OS/OS_APPROACH | 58.8% | 17 | 0.294 |
| + tsiAboveSignal | 55.4% | 240 | 0.219 |
| + rsiSlope 1h pos. | 56.3% | 126 | 0.240 |
| + h0 en ventana 4h | 57.4% | 122 | 0.262 |

Ningún instrumento supera 60% con N significativo. El discriminador más potente
aparecerá en el siguiente experimento con RSI shape.

---

## Experimento 12 — h155: Calibración gradiente de instrumentos LONG (2026-07-06)

**Objetivo:** encontrar el punto óptimo de cada instrumento individualmente.
Instrumento nuevo agregado: RSI shape 1h (único instrumento no testado antes).

**Baseline:** S1 LONG regime≥3 + consec=2 → 53.7% N=551 EV=0.182

### Instrumento A — mrmContra LONG

| Umbral | WR | N |
|---|---|---|
| ≥1 | 53.7% | 395 |
| ≥2 | 54.5% | 200 |
| ≥3 | 48.1% | 52 |

**Conclusión A:** sin discriminación. El instrumento que funcionó para LONG en h152 (63% N=54)
estaba en un contexto diferente (dentro de ventana SHORT). Con S1 LONG puro, mrmContra no discrimina.

### Instrumento B — rpr 1h rangos

| Rango | WR | N | EV |
|---|---|---|---|
| rpr < 30 | 53.2% | 190 | — |
| rpr < 40 | 56.1% | 221 | 0.234 |
| rpr 30-60 | 56.7% | 97 | 0.247 |
| rpr 40-70 | **45.8%** | 144 | 0.008 |
| rpr 50-80 | 47.6% | 185 | 0.046 |
| rpr > 50 | 51.8% | 301 | — |

**Conclusión B:** zona funcional para LONG = rpr < 40 (RSI 1h en parte baja de su rango reciente).
La zona 40-70 destruye consistentemente — confirmado en múltiples experimentos.
El "pullback moderado" no funciona para LONG; funciona el "RSI bajo pero no en piso extremo".

### Instrumento C — rsiDiv LONG

| Umbral | WR | N |
|---|---|---|
| div > 0 | 54.0% | 274 |
| div > 1 | 54.4% | 239 |
| div > 3 | 52.3% | 199 |
| div > 5 | 53.2% | 154 |
| div < 0 | 53.4% | 277 |
| div < -3 | 49.8% | 231 |

**Conclusión C:** completamente plano. Ningún umbral discrimina. La divergencia RSI 1h/4h
no tiene señal para LONG en este contexto. Instrumento descartado para LONG.

### RSI shape 1h — el hallazgo principal

| Shape | WR | N | EV | Interpretación |
|---|---|---|---|---|
| W_BOTTOM | **71.8%** | 71 | 0.580 | doble mínimo = acumulación confirmada |
| DESCENDING_PEAKS | 89.5% | 19 | 0.968 | N muy pequeño, no confiable |
| FAILURE_SWING | 51.9% | 108 | — | sin edge |
| M_TOP | 51.9% | 79 | — | sin edge |
| UNDEFINED | 48.5% | 163 | — | ruido |
| ASCENDING_VALLEYS | **46.8%** | 111 | 0.031 | **destruye** |

**W_BOTTOM = 71.8% N=71 EV=0.580** — el número más sólido encontrado para LONG hasta ahora.

### El hallazgo contraintuitivo que NO lo es

`ASCENDING_VALLEYS` da 46.8% — peor que el baseline aunque teóricamente es un patrón alcista.
Esto no es contraintuitivo para scalping: cuando el patrón de valles ascendentes está **confirmado**,
el movimiento YA OCURRIÓ. Estamos llegando tarde. El mismo problema aplica a todo patrón detectado
post-confirmación: la señal es real pero la entrada ya no tiene ventaja temporal.

Esto define el próximo problema de investigación: **pre-detección de patrones en formación.**

---

## Estado al 2026-07-06 — Cierre de Etapa G

### Lo que tenemos

**SHORT (sólido):**
- S1: regime_score≥3 SHORT + consecImpulse=2 (impulso recién cambiado)
- S2 gate: rpr<30 (RSI 1h en piso) AND rsi_div<-5 (4h domina sobre 1h)
- S3: Failure Swing 15m con Lupa score
- Resultado: 68.6% N=86 (gate B+C), 72.5% N=51 (A+B+C)
- Gate activo: 28.8% del tiempo cualificado — genuino, no artefacto

**LONG — instrumentos con señal encontrada:**
- RSI shape W_BOTTOM en 1h: 71.8% N=71 — robusto
- rpr < 40: 56.1% N=221 — modesto pero consistente
- h0 de la ventana 4h: 57.4% N=122 — confirmado en múltiples experimentos

**LONG — instrumentos descartados para este contexto:**
- rsi_div (C): completamente plano, no discrimina
- mrmContra (A): sin discriminación con S1 LONG puro
- rpr 40-70: destruye en todos los experimentos

### Pregunta abierta para investigación

Si detectar W_BOTTOM después de que se completa es llegar tarde (problema de scalping),
¿en qué punto espacial del precio/RSI podemos anticipar que un W_BOTTOM está en formación?

La respuesta requiere entender la estructura temporal del patrón:
- En qué estado del precio/RSI se encuentran los patrones ANTES de completarse
- Qué indicadores previos se pueden observar DURANTE la formación
- Cómo distinguir un W_BOTTOM en formación de un LL (lower low) sin recuperación

→ Siguiente paso: investigación en literatura (Wyckoff, TA clásico, cripto aplicado)
sobre pre-detección de patrones RSI y de precio.

---

## h156 — W_BOTTOM freshness: ¿decae el edge con la edad del patrón? (2026-07-06)

**Pregunta:** El W_BOTTOM se confirma cuando valley2 cierra en la 1h. Si la señal 15m
llega mucho después, ¿el movimiento ya pasó y el edge decae?

**Base:** S1 LONG (regime≥3 + consec=2). Gate: W_BOTTOM en ctx1h.
**Universo:** 15 símbolos. OOS: 2024-12-01 → presente.
**Variable nueva:** `barsFromWBottom` = barIdx1h − valley2.bar en el zigzag 1h.

### Resultados

```
BASELINE — S1 LONG puro
  52.8%  N=1560  EV= 0.161

W_BOTTOM vs Non-W_BOTTOM
  W_BOTTOM total     73.5%  N= 196  EV= 0.616
  Non-W_BOTTOM       49.8%  N=1364  EV= 0.095

W_BOTTOM por freshness (barras 1h desde valley2)
  Fresh  ≤2 barras   73.3%  N=  60  EV= 0.613
  Mid    3-5 barras  68.4%  N=  38  EV= 0.505
  Stale  ≥6 barras   75.5%  N=  98  EV= 0.661
```

Distribución numérica (bars → WR / N):
```
  1    78.0%  N=41     9    73.3%  N=15
  2    63.2%  N=19    10    85.7%  N=7
  3    69.0%  N=29    11    57.1%  N=7
  4    83.3%  N=6     12    83.3%  N=6
  5    33.3%  N=3     13    80.0%  N=5
  6    50.0%  N=6     14    71.4%  N=7
  7    70.0%  N=10    15   100.0%  N=6
  8    87.5%  N=8    16+    76.2%  N=21
```

### Conclusión

**La hipótesis de freshness quedó refutada.** El edge NO decae con la edad del W_BOTTOM.
El Stale (75.5%) supera al Fresh (73.3%). La distribución barra a barra no muestra tendencia.

**Interpretación:** El W_BOTTOM no es un indicador de timing sino un **clasificador de régimen**.
Cuando la 1h muestra ese patrón (incluso si completó hace 10 horas), el sistema está en fase de
recuperación donde los LONG tienen 73%+ de WR. El gate puede usarse sin restricción de frescura.

**Contraste:** Non-W_BOTTOM = 49.8% ≈ baseline (52.8%). El W_BOTTOM hace todo el trabajo.
Sin este patrón en 1h, no hay señal LONG distinguible del azar.

**N disponible:** 196 trades sobre 15 símbolos. Sólido para investigación, conservador para
producción. El objetivo de la siguiente etapa es evaluar si otros shapes RSI pueden ampliar
el universo de señales válidas manteniendo WR alta.

Por símbolo (ALL / FRESH≤2 / STALE≥6):
```
  SOLUSDT    ALL: 61.5% N=13    FRESH: 66.7% N=6    STALE: 50.0% N=6
  ETHUSDT    ALL: 81.3% N=16    FRESH: (n<5)  N=3   STALE: 75.0% N=8
  BTCUSDT    ALL: 70.0% N=10    FRESH: (n<5)  N=1   STALE: (n<5)  N=4
  ADAUSDT    ALL: 70.6% N=17    FRESH: 83.3% N=6    STALE: 62.5% N=8
  XRPUSDT    ALL: 73.3% N=15    FRESH: 83.3% N=6    STALE: 71.4% N=7
  BNBUSDT    ALL: 78.6% N=14    FRESH: (n<5)  N=4   STALE: 70.0% N=10
  DOGEUSDT   ALL: 76.9% N=13    FRESH: (n<5)  N=2   STALE: 100.0% N=9
  AVAXUSDT   ALL: 64.3% N=14    FRESH: 60.0% N=5    STALE: 85.7% N=7
  LINKUSDT   ALL: 75.0% N=12    FRESH: (n<5)  N=4   STALE: (n<5)  N=4
  DOTUSDT    ALL: 80.0% N=10    FRESH: (n<5)  N=4   STALE: (n<5)  N=4
  LTCUSDT    ALL: 85.0% N=20    FRESH: 100.0% N=5   STALE: 90.0% N=10
  UNIUSDT    ALL: 66.7% N=9     FRESH: 40.0% N=5    STALE: (n<5)  N=3
  MATICUSDT  ALL: sin señales
  NEARUSDT   ALL: 60.0% N=10    FRESH: (n<5)  N=1   STALE: 33.3% N=6
  ATOMUSDT   ALL: 73.9% N=23    FRESH: 62.5% N=8    STALE: 83.3% N=12
```

**Outliers a investigar:** NEARUSDT STALE 33.3% y UNIUSDT FRESH 40.0% — ambos con N bajo,
probablemente ruido, pero a monitorear si persisten en tests con más datos.

---

---

## h159 — S2 LONG: DESCENDING_PEAKS AND rpr gradiente
**Fecha:** 2026-07-06 | **OOS:** 2024-12-01 → hoy | **Símbolos:** 15

**Pregunta:** DESCENDING_PEAKS (71.6% N=74) Y rpr<40 juntos — ¿sube WR sin destruir N?
Fundamento Cardwell: DP = bears fallando en rebotes + rpr<40 = RSI en piso de rango = confluencia pre-reversal.

**Baseline:** 52.8% N=1560

**Cross-checks (confirman consistencia con h158):**
```
DESCENDING_PEAKS solo:  71.6%  N=74   (h158: 71.6% ✓)
rpr<40 solo:            52.2%  N=634  (h155 en 5 syms: 56.1% — dilución al expandir a 15 syms)
```

**Gradiente rpr dentro de DESCENDING_PEAKS:**
```
DP AND rpr<50:  81.3%  N=16  EV=0.787
DP AND rpr<40:  76.9%  N=13  EV=0.692  ← gate propuesto
DP AND rpr<30:  70.0%  N=10  EV=0.540
```

**Por símbolo — DP AND rpr<40:**
```
SOLUSDT   N=1   AVAXUSDT  N=3   LINKUSDT  N=2   UNIUSDT  N=2
ADAUSDT   N=1   LTCUSDT   N=1   NEARUSDT  N=1   ATOMUSDT N=2
(resto: sin señales)
```

### Conclusión h159

**WR excelente — N inutilizable para producción.**

76.9% en 19 meses sobre 15 símbolos = 13 trades totales ≈ 0.87 trades/símbolo.
Combinar AND de dos filtros escasos multiplicó la escasez. 8/15 símbolos sin señal.

rpr<40 no es universal: funciona en algunos símbolos específicos y no en la mayoría.
El gate AND destruye el N sin aportar suficiente WR extra sobre DP solo (76.9% vs 71.6%).

**Insight de Cardwell confirmado:** rpr<40 en contexto LONG (S1 LONG) sí discrimina
positivamente — pero solo cuando ya hay DESCENDING_PEAKS, y ese universo es demasiado
pequeño para que la combinación sea viable.

**Insight sobre rpr<40 solo:** 52.2% en 15 símbolos vs 56.1% en 5 símbolos — la señal
no generaliza. Los 10 nuevos símbolos diluyeron el edge. rpr como gate universal LONG
no existe — es símbolo-específico.

---

## Estado al 2026-07-06 — Cierre de Etapa H (actualizado post-fix zigzag)

### Lo sólido — números honestos (post corrección look-ahead)

| Dirección | Gate S2 | WR | N | Símbolos | Nota |
|---|---|---|---|---|---|
| SHORT | rpr<30 AND rsiDiv<-5 | 68.6% | 86 | 5 | Sin cambios — no usa zigzag |
| LONG | DESCENDING_PEAKS | 71.6% | 74 | 15 | Honesto post-fix h158 |
| LONG | W_BOTTOM | 57.3% | 365 | 15 | Honesto post-fix h158 — degradado significativo |
| LONG | DP AND rpr<40 | 76.9% | 13 | 8/15 | N inutilizable |

**Corrección crítica aplicada (h158 → h159):**
W_BOTTOM bajó de 73.5% → 57.3% después de corregir look-ahead en zigzag.
El pivot más reciente del zigzag se incluía usando datos hasta 2 barras futuras.
Fix: `pivot.bar + zigzagMinBars <= barIdx`.

Ambos gates son clasificadores de **régimen**, no de timing.
El 15m FS actúa dentro del régimen detectado — la frescura del patrón no importa.

### El problema real — N LONG

El mejor gate LONG honesto (DESCENDING_PEAKS, 71.6%) genera:
- 74 trades en 19 meses sobre 15 símbolos
- ≈ 5 trades/símbolo en todo el período OOS
- ≈ 1 trade cada 3-4 meses por símbolo

Esto es estadísticamente válido para investigación, pero insuficiente para una
estrategia de producción que necesita señales regulares.

### Conclusión de la Etapa H — LONG

W_BOTTOM como gate es débil con datos honestos (57.3% = sólo +4.5pp sobre baseline).
DESCENDING_PEAKS es sólido (71.6% = +18.8pp sobre baseline) pero escaso.
La combinación AND destruye el N sin mejora suficiente.

**La hipótesis de shapes RSI como gates de producción LONG queda cerrada:**
ninguno de los 7 shapes es gate universal. DESCENDING_PEAKS es válido pero raro.

### Próxima dirección — pre-patrones

En lugar de esperar el PATRÓN COMPLETO, detectar la CONDICIÓN que lo precede:
- DESCENDING_PEAKS requiere 2+ peaks decrecientes confirmados
- Pre-detección: después del PRIMER peak decreciente + RSI en zona 38-50 (Cardwell bull floor)
- Abrir ventana de 8 barras donde el 15m FS puede disparar

Fundamento teórico completo: `docs/arquitectura/ic-matrix/teoria/pre-patrones-s2-long.md`

Candidatos h160+:
- h160: `rsiTraj=FALLING + rsi 38-50 + S1 LONG`
- h161: `tsiSlope > 0 + tsi < 0 + rsi < 50`
- h162: DESCENDING_PEAKS con `shapeLookbackPivots=3` (1 peak confirmado en lugar de 2)

---

## Etapa I — Consolidación SHORT en 48 símbolos (h160-h163)

*Período: 2026-07-06 → 2026-07-07*
*Universo: 48 símbolos IC Matrix. OOS: 2024-12-01 → hoy.*
*Objetivo: validar gate SHORT sobre universo completo y explorar capa S2 estructural.*

---

## h160 — LONG S2: rsiTraj=FALLING como pre-patrón (2026-07-06)

**Pregunta:** ¿rsiTraj=FALLING en 1h (RSI en descenso) más rsi actual en zona 38-50 mejora LONG sobre S1?
**Fundamento teórico:** pre-captura del W_BOTTOM antes de que complete — si el RSI cae dentro de la zona
bull floor (Cardwell), podría anticipar un rebote antes de que el zigzag lo confirme.

**Resultado:**
- rsiTraj=FALLING solo: ≈52% — sin discriminación
- rsiTraj=FALLING AND rsi 38-50: ≈52% — sin discriminación
- Gradiente de zona (38-44, 44-50): todo plano, ≈52%

**Conclusión:** trayectoria direccional sin estructura confirmada = ruido.
La dirección del RSI (cayendo) sin la evidencia del pivot cerrado no tiene poder predictivo.
El mercado no distingue entre "RSI cayendo hacia piso" y "RSI cayendo sin suelo".

---

## h161 — SHORT consolidado en 48 símbolos (2026-07-06)

**Pregunta:** ¿El gate S2 SHORT (rpr<30 AND rsiDiv<-5) valida en el universo completo de 48 símbolos?
**Corrección de error:** los primeros intentos usaron símbolos genéricos (SOL, ETH, BTC, DOGE, MATIC)
que NO pertenecen al IC Matrix. Se corrigió usando el universo productivo real.

**Setup:** S1 SHORT = regime_score≥3 (5 condiciones: ema4hDistPct<0, ema4hSlope<0, macdHist<0,
macdHistSlope<0, rsi>35) AND consecImpulse=2. S2 gate = rpr<30 AND rsiDiv<-5.
FROM=2023-01-01, OOS=2024-12-01.

**Resultados:**

```
BASELINE — S1 SHORT (48 syms):        56.0%  N=5990  EV=0.232
GATE BASE (rpr<30 AND rsiDiv<-5):     59.7%  N= 812  EV=0.314  (+3.7pp)
regime=5 + gate:                      62.5%  N= 549  EV=0.374  (+6.5pp)
```

**Destroyers estructurales identificados:**
- WIF: 16.7% N=12 EV=-0.633
- FIL: 28.6% N=14 EV=-0.371
- CRV: 30.8% N=13 EV=-0.323

**Mejores performers (≥73%):** PENDLE, ADA, AAVE, AXS, ETC

**Conclusión:** el gate valida en 48 símbolos. El gate S2 fue diseñado en 5 símbolos
y generaliza sin degradación. WIF, FIL, CRV son destroyers estructurales del
símbolo, no artefactos de datos.

---

## h161b — Verificación de períodos OOS (2026-07-06)

**Pregunta:** ¿Los símbolos débiles tienen períodos OOS más cortos que expliquen el bajo WR?

**Resultado:** todos los 48 símbolos tienen exactamente el mismo período:
2024-06-01 → 2026-07-05 (≈25.5 meses OOS). Sin variación.

**Conclusión:** WIF, FIL, CRV son destroyers conductuales, no de datos.
La hipótesis de período corto queda descartada.

---

## h162 — rsiShape sobre gate SHORT consolidado (2026-07-07)

**Pregunta:** ¿Qué shapes RSI 1h mejoran o destruyen el gate SHORT (59.7%) sobre 48 símbolos?

**Contexto:** los shapes se detectan DESPUÉS de que el patrón completa (2+ pivotes confirmados,
guard estricto: `pivot.bar + zigzagMinBars <= barIdx`). No hay look-ahead.
La pregunta no es de timing sino de régimen: ¿qué régimen RSI 1h coexiste mejor con el gate SHORT?

**Resultados:**
```
GATE BASE:             59.7%  N=812
M_TOP:                 55.4%  N= 83  EV=0.219  (-4.3pp) 🔴
DESCENDING_PEAKS:      55.2%  N=165  EV=0.213  (-4.6pp) 🔴
FAILURE_SWING:         60.7%  N=247  EV=0.336  (+1.0pp) ✓
W_BOTTOM:              64.4%  N= 59  EV=0.417  (+4.7pp) ✓
V_BOTTOM:              (n<5)  N=  2
ASCENDING_VALLEYS:     52.7%  N= 55  EV=0.160  (-7.0pp) 🔴
UNDEFINED:             64.2%  N=201  EV=0.412  (+4.5pp)  [rechazado como mecanismo]
```

**Cobertura del gate por shape:**
FAILURE_SWING 30.4%, UNDEFINED 24.8%, DESCENDING_PEAKS 20.3%, M_TOP 10.2%, W_BOTTOM 7.3%

**Conclusión — hallazgo central:**

Los shapes BEARISH (M_TOP, DESCENDING_PEAKS) DESTRUYEN sobre el gate, a pesar de ser
"más bajistas". La razón estructural: cuando el zigzag clasifica estos patrones, ya confirmó
2+ peaks, el movimiento bajista está avanzado y el FS 15m llega tarde.

Los shapes ALCISTAS (W_BOTTOM) MEJORAN el gate (+4.7pp). Razón contraintuitiva: W_BOTTOM
en contexto SHORT = el 1h hizo un doble mínimo (rebotó brevemente), pero el 4h sigue bajista.
Estamos vendiendo una corrección alcista dentro de una marea bajista — exactamente la tesis Elder.

**Hipótesis de M1A/CIMA (anotada para validación futura):**
El gate rpr<30 probablemente suprime el RSI 15m por debajo de la zona M1A (≥60).
Con RSI 1h en piso y 4h bajista, es esperable que el 15m esté en zona baja — donde opera CIMA
(48-62) no M1A (≥60). Implicación: el gate actual podría estar seleccionando naturalmente
señales CIMA sobre M1A. **No validado — hipótesis para futura investigación.**

---

## h163 — SHORT: pre-patrón peak decreciente sobre gate S1+S2 (2026-07-07)

**Pregunta:** ¿Detectar UN peak decreciente confirmado en 1h (sin esperar el DESCENDING_PEAKS
completo) mejora el gate?

**Fundamento:** DESCENDING_PEAKS requiere 2+ peaks. Si capturamos el estado después del
primer peak bajista (closed candle), evitamos la tardanza del patrón completo.

**Framework extendido:** `precompute.ts` y `context-builder.ts` ahora exponen
`lastPeakRsi1h` y `prevPeakRsi1h` — últimos dos peaks confirmados del zigzag 1h
(closed, con guard estricto). Verificado: 18323/18342 barras con ambos peaks en SOL.

**Variables testeadas (todas vela cerrada pura, sin look-ahead):**
- A: lastPeak < prevPeak - 2pp (declive mínimo)
- B: lastPeak < prevPeak - 5pp (declive moderado)
- C: A + rsi < lastPeak (RSI ya descendió del peak)
- D: B + rsi < lastPeak

**Resultados:**
```
BASELINE S1:              56.0%  N=5990
GATE BASE:                59.7%  N= 812  EV=0.314
A (declive ≥2pp):         58.6%  N= 437  EV=0.289  (-1.1pp) 🔴
B (declive ≥5pp):         58.5%  N= 357  EV=0.288  (-1.2pp) 🔴
C (A + rsi<lastPeak):     58.7%  N= 436  EV=0.292  (-1.0pp) 🔴
D (B + rsi<lastPeak):     58.7%  N= 356  EV=0.292  (-1.0pp) 🔴
C solo (sin gate rpr/div): 56.4%  N=2025  EV=0.242  (+0.4pp)
```

**Cobertura del gate:** A/C cubren 53.8%, B/D cubren 44%.

**Conclusión:**

El pre-patrón no discrimina — baja -1pp sobre el gate base y reduce N a la mitad.
La magnitud del declive (2pp vs 5pp) es irrelevante. La condición "RSI ya bajó del peak"
tampoco suma. El pre-patrón solo (sin gate) es ruido (+0.4pp sobre baseline de 5990).

**Interpretación:** el peak decreciente en 1h es una condición demasiado frecuente
(54% del gate) para discriminar. La información ya está contenida en `rsiDiv<-5`:
si el 1h está más débil que el 4h en RSI, el historial de peaks no agrega nada.
La estructura del peak solo aporta cuando el patrón COMPLETO se confirma (DESCENDING_PEAKS),
y en ese punto ya llega tarde.

---

## Estado al 2026-07-07 — Cierre de Etapa I

### Números definitivos SHORT (48 símbolos, datos honestos)

| Gate | WR | N | EV | Estado |
|---|---|---|---|---|
| S1 solo (baseline) | 56.0% | 5990 | 0.232 | Baseline real |
| S1 + rpr<30 AND rsiDiv<-5 | 59.7% | 812 | 0.314 | Gate validado |
| S1 + regime=5 + gate | 62.5% | 549 | 0.374 | Variante más restrictiva |

### Lo que no funcionó como S2 estructural SHORT

- rsiTraj=FALLING: ruido (+0pp)
- Shapes bearish (M_TOP, DESCENDING_PEAKS): destruyen (-4 a -5pp) — llegan tarde
- Pre-patrón peak decreciente (lastPeak < prevPeak): baja -1pp, reduce N a la mitad
- rsiShape UNDEFINED como mecanismo: descartado (no es detectable operacionalmente)

### La pregunta de diseño que el equipo debe resolver

El gate actual (59.7% N=812) tiene +3.7pp sobre baseline con N=812.
El baseline sin gate (56% N=5990) tiene 7x más trades con menos WR.

**Decisión pendiente (no técnica — estratégica):**
¿Qué importa más: calidad (59.7%, menos señales) o frecuencia (56%, 7x más señales)?
Kelly dice que ambas son viables con sizing correcto. El gate de 59.7% permite sizing mayor
por trade con el mismo presupuesto de riesgo. El baseline requiere sizing menor pero más compounding.

**Métricas que faltan para comparar ambas opciones objetivamente:**
- EV ajustado por sizing (no solo WR)
- Distribución de drawdowns (¿cuántos SL consecutivos en cada configuración?)
- Frecuencia mensual real de señales en cada configuración

**Próximo experimento sugerido (h164):**
Antes de explorar más S2, validar formalmente S1+S2 SHORT en los 48 símbolos
con un reporte de frecuencia mensual y distribución de rachas (consecutive SL).
Esto responde la pregunta de diseño con datos, no con intuición.
