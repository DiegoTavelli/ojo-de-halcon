# IC Matrix — Arquitectura de Mecanismos V2
## Versión: Junio 2026 | Estado: PLANIFICADO 📐 — pendiente backtesting y producción

> Este documento captura el diseño acordado para la próxima generación del IC Matrix.
> Cada sección indica qué está validado en OOS, qué necesita backtest, y qué es diseño pendiente.
> Antes de implementar cualquier mecanismo nuevo: validar números, luego código.

---

## Principio central

El sistema NO cambia su flujo de detección. Lo que se amplía es el **universo de patrones**
que el FailureSwing puede detectar dentro de una ventana ya abierta.

```
S1 (4h) → abre ventana 12h
S2 (1h) → informa en tiempo real (fresco en cada tick de FailureSwing)
S3 (15m) → detecta el mecanismo correcto en cada poll de 60s
Trigger 1m → mismo Block A/B de hoy, sin cambios
```

La clave: el FailureSwing ya re-evalúa cada 60s y puede detectar distintos mecanismos
en distintos ticks de la misma ventana. Eso no es nuevo — M1A y CIMA ya coexisten así.
Lo que cambia es que el pool de mecanismos disponibles crece de 2 a 5.

---

## Los cinco mecanismos

### 1. APEX-SINGLE (ex M1A — sin cambios en producción)

**Condición de detección:**
```
RSI 15m ≥60 (SHORT) | ≤40 (LONG)
+ RSI venía subiendo (prevPrevRsi < prevRsi)
+ RSI cayó ≥5pp desde el pico
— O — accumulated drop ≥5pp en cap=2 ticks (ya en producción)
```

**Lupa:** lupaScoreV3 actual, gate ≥7 (sin tocar)

**S2 context (informativo, no gate):**
- Si `shape1h === 'V_BOTTOM'` → bandera de baja confianza (no bloquea, puede reducir sizing)
- Si `trajectory1h === 'NEUTRAL'` → bandera de baja confianza
- Si `ci1h < 38.2` → bandera de contexto trending (el RSI peak puede no revertir)
- Si `rsi1hNorm ≤ 45` → bandera de alta confianza (divergencia entre timeframes)

**Estado:** ✅ En producción hoy. Las banderas S2 son mejora futura sin urgencia.

---

### 2. APEX-DOUBLE (Wilder real — nuevo)

**Concepto:** El failure swing auténtico de Wilder requiere dos picos.
Pico1 → Pullback → Pico2 (más bajo que Pico1) → RSI rompe mínimo entre los dos (V1 = neckline).

**Condición de detección:**
```
RSI 15m tiene pico previo dentro de N barras (N = parámetro a validar, candidato: 40)
+ RSI actual ≥ 55 (SHORT) — evitar peaks demasiado bajos
+ RSI actual < RSI pico previo (lower high)
+ RSI actual cruza por debajo de V1 (mínimo RSI entre los dos picos)
```

**Convivencia con APEX-SINGLE:**
- Si hay pico previo y V1 computable → APEX-DOUBLE tiene precedencia (más confirmado)
- Si no hay pico previo o V1 no computable → APEX-SINGLE (5pp directo)
- Coexisten en la misma ventana: posible tener APEX-SINGLE en tick T y luego
  que el mismo pico forme un APEX-DOUBLE en tick T+2 cuando el segundo pico cae bajo V1

**Lupa:** pendiente de diseño. Probablemente similar a APEX-SINGLE con modificador
de `necklineDistance` (cuán lejos estaba V1 = cuán confirmada es la estructura).

**Parámetros a backtestear antes de implementar:**
- [ ] Ventana de búsqueda de pico previo: 20 / 30 / 40 / 60 barras — cuál da mejor WR
- [ ] Threshold de RSI para el pico actual: ≥55 / ≥58 / ≥60 — hay suficiente n?
- [ ] Comparar WR APEX-DOUBLE vs APEX-SINGLE en los mismos setups donde coexisten
- [ ] Validated delta: neckline ya mostró +2.9pp en backtesting OOS (N=14k). Validar por bucket de necklineDistance.

**Estado:** 🔬 Diseñado. Infraestructura disponible (neckline en RsiShapeContext). Pendiente backtest.

---

### 3. ZONE (ex CIMA — con score nuevo)

**Condición de detección:** igual que CIMA hoy
```
RSI 15m ∈ [48, 62) (SHORT) | [38, 52) (LONG)
+ S1 4h === BEAR (S1 stale ok)
+ drop ≥5pp desde el pico
— O — accumulated drop cap=2 ticks
```

**Score nuevo (reemplaza Lupa CIMA V2):**
```
rsi1hNormScore   0-3   RSI 1h normalizado por dirección (≤40→+3 | ≤45→+2 | ≤50→+1)
dropScore        0-1   effectiveDrop ≥ 8pp → +1
shape1hScore    -1/0/+1  W_BOTTOM→+1 | ASCENDING_VALLEYS→-1 | V_BOTTOM→-1
shape15mScore    0/-1  V_BOTTOM_15m → -1
```

**Gate:** score ≥ 3 (validado OOS en 16 símbolos)

**Thresholds validados:**
```
≥3  WR 66.7%  +5.1pp ◄  n=16320  cov=45%   ← umbral de producción
≥4  WR 71.3%  +9.7pp ◄  n=5970   cov=16%   ← premium
≥5  WR 77.8%  +16.3pp◄  n=1010   cov=3%    ← excepcional
```

**Block A en Trigger 1m:** adaptar a score ZONE (hoy usa cimaScore 0-4 → A=2 o 3).
Con score nuevo 0-5, el mapeo a Block A puede ser: score≥4→A=3, score=3→A=2, score<3→no entra.

**Parámetros a validar antes de implementar en producción:**
- [ ] Confirmar que el score nuevo ZONE en producción da WR consistente con backtest
- [ ] Validar que shape1h se computa correctamente con fetchLupaFeatures extendido
- [ ] Adaptar Block A del Trigger al nuevo score

**Estado:** ✅ Score validado en OOS. Pendiente integración en producción (fetchLupaFeatures + Trigger Block A).

---

### 4. CASCADE (nuevo)

**Concepto:** Cuando el RSI 1h muestra picos decrecientes (DESCENDING_PEAKS), el mercado
está en distribución activa. Cada pico RSI 15m dentro de esa estructura es una entrada válida
aunque no llegue a ≥60. La 1h es el ancla, la 15m es el timing.

**Condición de detección:**
```
shape1h === 'DESCENDING_PEAKS' (≥2 picos 1h decrecientes activos)
+ RSI 15m pico ≥ 48 (SHORT) — más permisivo que APEX
+ drop ≥5pp desde el pico 15m (o accumulated cap=2)
+ S1 4h no necesita ser BEAR estricto — shape1h ya confirma la dirección
```

**Diferencia clave con APEX/ZONE:**
- No requiere RSI ≥60 — el contexto 1h reemplaza la exigencia del nivel
- SL se calcula desde el último high 1h (no solo el pico 15m) — más amplio, más estable
- El sizing puede ser diferente (pendiente de definir)

**Lupa CASCADE (pendiente de diseño):**
```
shape1hScore   0-2   DESCENDING_PEAKS con N picos (2 → +1, 3+ → +2)
rsi1hNorm      0-2   cuán bajo está el RSI 1h en relación al pico 15m (divergencia)
drop           0-1   drop ≥8pp → +1
ciScore        0-1   ci1h < 50 (trending) → +1
```

**Parámetros a backtestear:**
- [ ] WR de señales donde shape1h === DESCENDING_PEAKS por sí solo (sin otros filtros)
- [ ] Impacto de threshold RSI 15m: ≥48 vs ≥50 vs ≥53
- [ ] SL desde último high 1h vs SL desde pico 15m — ¿mejora RR o empeora?
- [ ] Interacción con APEX en la misma ventana: si shape1h es DESCENDING_PEAKS y el pico 15m
  llega a ≥60, ¿dispara CASCADE o APEX? Hipótesis: APEX tiene precedencia (señal más fuerte)

**Estado:** 📐 Diseñado conceptualmente. Sin infraestructura ni backtest. Es el siguiente paso de desarrollo.

---

### 5. CARDWELL (nuevo)

**Concepto:** Basado en Andrew Cardwell (1994) — Negative Reversal.
El precio hace un nuevo máximo (o igual al anterior) pero el RSI hace un pico más bajo.
Es divergencia precio/RSI confirmada — el momentum se agota aunque el precio siga subiendo.

**Condición de detección:**
```
Buscar en últimas 40 barras 15m:
  prevPeakIdx: último pico RSI ≥55 (SHORT)
  prevPeakPrice: precio (high) en ese índice

En el pico actual:
  RSI actual ≥ 55 (SHORT)
  precio actual HIGH ≥ prevPeakPrice (precio igual o más alto)
  RSI actual < prevPeakRsi - 2pp (RSI definitivamente más bajo)
  → CARDWELL detectado
```

**Por qué difiere de APEX-DOUBLE:**
- APEX-DOUBLE: RSI hace lower high (pico más bajo). No requiere que el PRECIO sea igual o más alto.
- CARDWELL: el precio hace high igual o más alto. Cuando el PRECIO sube pero el RSI no sigue → el momentum está agotado estructuralmente.
- Son patrones distintos que pueden coexistir pero no son el mismo.

**Prioridad:** CARDWELL > APEX-DOUBLE > APEX-SINGLE. Si en el mismo tick se detectan múltiples,
CARDWELL tiene la mayor convicción (divergencia precio/RSI es más fuerte que divergencia RSI solo).

**Lupa CARDWELL (pendiente):**
```
rsiDivGap      0-2   cuánto más bajo está el RSI vs el pico previo (3-6pp→+1, >6pp→+2)
priceGap       0-1   cuánto más alto está el precio vs el pico previo (señal más fuerte)
shape1hMod    -1/+1  si DESCENDING_PEAKS 1h acompaña → +1 (doble confirmación)
```

**Parámetros a backtestear:**
- [ ] WR base de divergencia precio/RSI (bearishDivergence ya está en feature-extractor)
- [ ] Ventana de búsqueda del pico previo: 20 / 40 / 60 barras
- [ ] Threshold de RSI mínimo para el pico previo: ≥55 / ≥58 / ≥60
- [ ] Threshold de rsiDivGap mínimo: ≥2pp / ≥3pp / ≥5pp
- [ ] WR por nivel de divergencia de precio (cuánto más subió el precio)

**Infraestructura disponible:** `bearishDivergence` y `rsiDivGap` ya calculados en `feature-extractor.ts`.
Para CARDWELL como mecanismo necesita estar en el scanner/FailureSwing, no solo en features.

**Estado:** 📐 Diseñado. Infraestructura parcial. Pendiente backtest y detección en WAITING_M1.

---

## Prioridad de mecanismos en WAITING_M1

```
En cada tick (60s), el FailureSwing evalúa en este orden:
(solo el PRIMERO que matchea dispara el Trigger)

1. CARDWELL   — divergencia precio/RSI (más fuerte)
2. APEX-DOUBLE — neckline Wilder (confirmado)
3. APEX-SINGLE — caída directa ≥5pp (actual)
4. CASCADE     — 1h DESCENDING_PEAKS + pico permisivo
5. ZONE        — zona media + S1 BEAR stale (actual CIMA)

M1A tiene precedencia sobre CIMA hoy → se mantiene en nueva jerarquía
(APEX-SINGLE sobre ZONE por el mismo razonamiento)
```

---

## Extensión de fetchLupaFeatures()

Para que S2 llegue fresco a cada tick del FailureSwing, hay que agregar al fetch existente:

```typescript
// Hoy fetcha: rsi4h, macd4h slopes, barsSinceFlip, rsi1h, rsi1hSlope4h
// Agregar:
ci1h:      number;     // Choppiness Index 14 en 1h (ya en BarContext1h)
shape1h:   ShapeType;  // del buildShapeIndex(rsi1h) precomputado
traj1h:    Trajectory; // del mismo shapeIndex
```

El `buildShapeIndex` se construye una vez al abrir la ventana y se pasa como closure,
o se reconstruye con el RSI 1h más reciente en cada tick. El primero es más eficiente.

---

## Orden de desarrollo

```
Fase 1 — ZONE score en producción
  a. Extender fetchLupaFeatures() con ci1h y shape1h
  b. Reemplazar Lupa CIMA V2 con computeZoneLupa() (ya implementado en framework)
  c. Adaptar Block A del Trigger 1m al nuevo score
  d. Monitorear 30 trades en producción antes de APEX-DOUBLE

Fase 2 — APEX-DOUBLE
  a. Backtest: ventana de pico previo, threshold RSI, impacto neckline
  b. Agregar detección a WAITING_M1 (arriba de APEX-SINGLE)
  c. Nuevo campo en RawSignal: mechanism='APEX_DOUBLE', neckline, prevPeakBarsAgo
  d. Monitorear vs APEX-SINGLE en producción

Fase 3 — CASCADE
  a. Backtest completo: WR con shape1h DESCENDING_PEAKS como única condición
  b. Definir Lupa CASCADE y gate
  c. Agregar detección a WAITING_M1
  d. SL desde último high 1h — implementar en Executor

Fase 4 — CARDWELL
  a. Backtest: bearishDivergence ya existe, medir WR como mecanismo independiente
  b. Definir threshold de price gap y rsiDivGap
  c. Agregar al scanner — requiere acceso a historial de precios, no solo RSI

Fase 5 — Banderas S2 en APEX-SINGLE
  a. Usar ci1h y shape1h como modificadores de sizing (no gate)
  b. Solo después de tener datos reales de Fase 1
```

---

## Parámetros abiertos (a validar antes de implementar)

| Parámetro | Mecanismo | Candidato | Estado |
|---|---|---|---|
| Ventana pico previo APEX-DOUBLE | APEX-DOUBLE | 40 barras | ❓ backtestear |
| RSI mínimo para APEX-DOUBLE | APEX-DOUBLE | ≥55 | ❓ backtestear |
| necklineDistance mínima | APEX-DOUBLE | >0pp (cualquier break) | ❓ backtestear |
| RSI mínimo para CASCADE | CASCADE | ≥48 | ❓ backtestear |
| SL CASCADE: 1h vs 15m | CASCADE | último high 1h | ❓ backtestear |
| Ventana pico previo CARDWELL | CARDWELL | 40 barras | ❓ backtestear |
| rsiDivGap mínimo CARDWELL | CARDWELL | ≥2pp | ❓ backtestear |
| Gate ZONE en producción | ZONE | ≥3 | ✅ validado OOS |

---

## Simetría SHORT/LONG

Todos los mecanismos son simétricos por diseño. Los thresholds se flipean:

| Parámetro SHORT | Equivalente LONG |
|---|---|
| RSI ≥60 peak | RSI ≤40 valley |
| RSI ∈ [48,62) | RSI ∈ [38,52) |
| Precio hace new HIGH | Precio hace new LOW |
| shape1h DESCENDING_PEAKS | shape1h ASCENDING_VALLEYS |
| V1 = mínimo RSI entre picos | V1 = máximo RSI entre valles |
| SL desde high más alto | SL desde low más bajo |

En cripto los uptrends son más explosivos → el WR LONG puede diferir del SHORT
para el mismo mecanismo. La simetría es de diseño, la asimetría es del mercado.
Backtestear SHORT y LONG por separado para cada mecanismo antes de producción.

---

## Archivos de referencia

```
Producción (motor):
  scripts/motor/src/ic-matrix/failure-swing-entry/failure-swing-entry.service.ts
  scripts/motor/src/ic-matrix/entry-executor/entry-executor.service.ts
  scripts/motor/src/ic-matrix/ic-matrix.service.ts

Framework (backtesting):
  framework/engine/apex-zone-lupa.ts           ← computeApexLupa, computeZoneLupa
  framework/indicators/rsi-shape/precompute.ts ← buildShapeIndex O(k)
  framework/indicators/rsi-shape/context.ts    ← computeRsiShapeContext
  framework/data/context-builder.ts            ← BarContext1h con CI y ADX

Tests OOS validados:
  tests/apex-zone-lupa-validation.ts           ← ZONE score: ≥3 WR 66.7%
  tests/shape-sync-matrix.ts                   ← shape1h × shape15m cross-matrix
  tests/ci-gate-all.ts                         ← CI como discriminador 16 símbolos
  tests/s1s2-cross-matrix.ts                   ← RSI4h × CI1h y RSI4h × RSI1h

Documentación:
  docs/arquitectura/ic-matrix/mecanismos-apex-zone.md     ← APEX y ZONE detallados
  docs/arquitectura/ic-matrix/arquitectura-real-2026-06.md ← flujo productivo actual
  docs/arquitectura/ic-matrix/arquitectura-mecanismos-v2.md ← este archivo
```
