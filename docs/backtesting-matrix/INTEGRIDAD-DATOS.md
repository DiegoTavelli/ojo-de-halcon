# Integridad de Datos en Backtesting
## Reglas obligatorias para todos los tests del framework IC Matrix
### Versión 1.1 — 2026-07-04

---

## Protocolo pre-prueba — comunicar ANTES de correr

Antes de escribir o correr cualquier test, presentar al trader una ficha breve con:

```
Prueba: hXXX — [nombre descriptivo]
Pregunta: [qué se está midiendo en una línea]

Variables utilizadas:
  Capa  │ Variable        │ Qué mide                        │ Fuente (cerrada/fresca)
  ──────┼─────────────────┼─────────────────────────────────┼────────────────────────
  S1    │ sig.ctx4h       │ MACD+EMA 4h, gate direccional   │ vela 4h cerrada ✓
  S1    │ barsInS1_4h     │ cuántos períodos 4h en régimen  │ historial cerrado ✓
  S2    │ rpr24[last1h]   │ percentil RSI en ciclo diario   │ última 1h cerrada ✓
  15m   │ anchorFired     │ patrón FS confirmado vía anchor │ vela 15m cerrada ✓
  1m    │ sim-1m          │ fill, SL, TP                    │ post-fill ✓

Filtros aplicados: [anchorFired / S1≥2 / peakCount≥N / etc.]
Sin filtros: [lo que se deja sin gate para observar]
N esperado OOS: ~XXX trades
```

Este resumen sirve para:
1. Que el trader entienda qué mide la prueba sin leer el código
2. Que el equipo valide que no hay datos frescos donde no deben estar
3. Dejar registro científico en el chat de cada decisión de diseño

Si alguna variable no tiene fuente verificada como "cerrada", se indica como
`⚠️ fresca — pendiente justificación` antes de correr.

---

## Por qué existe este documento

El equipo experimentó en primera persona el costo de no aplicar estas reglas.
Dos episodios concretos que generaron resultados falsos durante semanas:

1. **Look-forward en señales:** los tests usaban datos de velas futuras para
   confirmar el pico RSI. El modelo marcaba como "señal válida" algo que solo
   podía saberse después. WR inflado ~20-30pp versus la realidad.

2. **Same-candle SL/TP en simulador 15m:** el simulador evaluaba si el precio
   tocaba SL o TP en la misma vela que generaba la señal. Una vela con RSI alto
   en el pico y un cuerpo bajista grande "ganaba" en el mismo instante de la señal.
   WR inflado ~15-25pp.

Ambos se corrigieron. Los mecanismos 15m (signal-scanner) y 1m (sim-1m) son hoy
correctos y sirven como referencia. Los tests de S2 (h139/h140/h141) tienen sesgos
documentados en la sección de historial al final de este archivo.

La regla fundamental es simple:

> **En cualquier punto `t` del tiempo, el modelo solo puede usar datos
> cuyo timestamp de cierre es estrictamente menor a `t`.**

Sin excepciones, salvo las documentadas explícitamente a continuación.

---

## Reglas por temporalidad

### Regla 1 — Datos de 4h

**Correcto:** para una señal 15m a las 14:15, usar la vela 4h que cerró a las 12:00.

```typescript
// CORRECTO — lookup4h del framework
const ctx4h = lookup4h(sig.ts, map4h);
// equivalente: map4h.get(Math.floor(sig.ts / H4) * H4 - H4)

// INCORRECTO — vela 4h en formación
const ctx4h = map4h.get(Math.floor(sig.ts / H4) * H4);  // ← bloque actual, no cerrado
```

**Verificación rápida:** `lookup4h` en `context-builder.ts` usa `slot - SLOT_4H`. Si un test
hace `map4h.get(alignTo4h(sig.ts))` sin restar `H4`, tiene look-forward en S1.

**¿Cuánto infla esto?** ~5-12pp en WR para segmentos filtrados por S1, porque
`macdHistSlope` y `ema4hSlope` del bloque en formación reflejan el movimiento del precio
durante el período que incluye el trade — información del futuro.

---

### Regla 2 — Datos de 1h

**Correcto:** para una señal 15m a las 10:15 en H=2 de una ventana 4h, la última
barra 1h cerrada es la de las 09:00-10:00.

```typescript
// CORRECTO — barra 1h cerrada anterior a la señal
const tsSlot1h = alignTo1h(sig.ts - H1);
const idx1h    = ts1hToIdx.get(tsSlot1h);

// INCORRECTO — barra 1h del slot actual (en formación)
const tsSlot1h = alignTo1h(ts4h + hSlot * H1);   // ← apertura del slot, vela sin cerrar
const idx1h    = ts1hToIdx.get(tsSlot1h);
```

**Nota sobre los slots 1h de la ventana 4h:** si se quiere analizar las 4 horas de una
ventana 4h, los datos disponibles al momento de la señal son solo las horas YA CERRADAS
antes de la señal. Para una señal en H=2 (10:15 en una ventana que abrió a las 08:00):
- H0 (08:00-09:00): ✅ cerrada
- H1 (09:00-10:00): ✅ cerrada
- H2 (10:00-11:00): ❌ en formación (cierra a las 11:00)

Trabajar con datos del slot de la señal siempre introduce look-forward.

**¿Cuánto infla esto?** ~8-15pp cuando los indicadores 1h del slot se usan para scoring
de transición (ej: `tendenciaRsi`, `rprTendencia`), porque la vela en formación ya refleja
el movimiento de precio del período que incluye el trade.

---

### Regla 3 — Arrays de indicadores calculados sobre la serie completa

RSI, MACD, EMA, RPR, ATR — cuando se calculan sobre el array completo de cierres,
el valor en el índice `i` solo depende de `closes[0..i]` (causalidad matemática).
No hay look-forward estructural. Esto es correcto siempre que el índice `i` al que
se accede corresponda a una barra YA CERRADA (ver Regla 2).

```typescript
// CORRECTO — calcular sobre serie completa, acceder al índice de la barra cerrada
const rsiArr = calcWilderRsi(c1h.map(b => b.c));
const idx    = ts1hToIdx.get(alignTo1h(sig.ts - H1));  // barra cerrada
const rsiVal = rsiArr[idx];

// INCORRECTO — mismo array, índice de barra en formación
const idx    = ts1hToIdx.get(alignTo1h(sig.ts));  // barra actual
const rsiVal = rsiArr[idx];                        // dato del futuro
```

---

### Regla 4 — Datos de 15m en el simulador

La vela 15m confirmatoria de la señal (`entryIdx`) ya está cerrada al momento de
activar el simulador. El simulador 1m empieza a buscar entrada a partir de la primera
vela 1m DESPUÉS del cierre de esa vela 15m.

```typescript
// CORRECTO — ventana 1m empieza después del cierre de entryIdx
const windowStart = bars15m[sig.entryIdx].ts + SLOT_15M;
// las velas 1m válidas tienen ts > fillTs (excluyendo la vela de fill)
```

**Excepción explícita — RSI fresco 15m en el Trigger:**
El Trigger 1m usa `freshRsi15m(ts)` — RSI calculado con la vela 15m en formación
reconstruida desde datos 1m. Esto es intencional y está documentado: permite replicar
el comportamiento de producción donde el Trigger evalúa el RSI fresco en cada tick.
No es look-forward porque la "vela en formación" se reconstruye con datos 1m reales
del pasado inmediato, no con el close futuro de esa vela.

---

### Regla 5 — SL y TP en la misma vela de fill (same-candle bias)

El simulador NO evalúa SL ni TP contra la vela donde ocurre el fill.
La evaluación comienza en la vela 1m siguiente al fill.

```typescript
// CORRECTO — excluir vela de fill
const path = bars1m.filter(b => b.ts > fillTs && b.ts <= capEnd);
```

Si SL y TP se tocan en la misma vela 1m (vela posterior al fill),
el SL se registra primero — conservador, no infla WR.

---

### Regla 6 — Uso de `sig.ctx4h` vs lookup manual

El objeto `sig` devuelto por `scanSignals` ya contiene el contexto 4h correcto,
obtenido con `lookup4h` (vela 4h cerrada anterior). Usar `sig.ctx4h` directamente
es siempre más seguro que recalcular el lookup manualmente.

```typescript
// CORRECTO — usar el ctx4h del scanner (ya usa lookup4h correcto)
const ctx4h = sig.ctx4h;

// RIESGO — recalcular manualmente puede usar la vela en formación
const ctx4h = map4h.get(alignTo4h(sig.ts));  // ← bug frecuente
```

---

## Checklist antes de crear un test nuevo

Antes de correr cualquier test de backtesting, verificar cada ítem:

```
[ ] Para cada acceso a map4h: ¿usa lookup4h(sig.ts, map4h) o sig.ctx4h?
    ❌ Alerta si usa: map4h.get(alignTo4h(sig.ts))

[ ] Para cada acceso a indicadores 1h: ¿el índice es alignTo1h(sig.ts - H1)?
    ❌ Alerta si usa: alignTo1h(sig.ts) o alignTo1h(ts4h + hSlot * H1)

[ ] Si analiza múltiples slots 1h de una ventana 4h: ¿solo accede a slots
    con timestamp de cierre anterior a sig.ts?
    ❌ Alerta si accede al slot cuyo inicio == alignTo1h(sig.ts)

[ ] El simulador 1m: ¿la ventana empieza en entryIdx.ts + 15m?
    ❌ Alerta si empieza antes o en entryIdx.ts

[ ] El simulador 1m: ¿evalúa SL/TP con b.ts > fillTs (excluyendo fill)?
    ❌ Alerta si usa b.ts >= fillTs

[ ] Si calcula tendencias entre horas de la ventana 4h: ¿ambos extremos
    son barras ya cerradas al momento de sig.ts?
```

---

## Excepción documentada: datos frescos 1h como señal

Los datos de la vela 1h en formación NO son automáticamente prohibidos.
Están prohibidos como inputs de scoring o filtros en pruebas retrospectivas
porque introducen look-forward. Pero tienen un uso válido documentado:

**Hipótesis de "señal fresca 1h":** si en producción el motor puede acceder al RSI 1h
en formación (cada 15m, antes del cierre), esa información podría mejorar el timing
de entrada vs. esperar el cierre completo de la hora.

Si se quiere explorar esto:
1. Marcar el test explícitamente como "usa datos frescos — no comparar con baseline"
2. Correr en paralelo con la versión limpia (datos cerrados)
3. El delta entre ambas versiones es el "valor de la frescura 1h"
4. Solo considerar si el delta es >3pp WR Y se puede replicar en producción

Este es el modelo que ya aplica la capa 15m/1m con `freshRsi15m` — su uso está
justificado allí porque producción lo hace también.

---

## Historial de sesgos detectados

| Test | Sesgo | Variable afectada | Inflación estimada | Corregido |
|---|---|---|---|---|
| h139 | S1: `map4h.get(alignTo4h(sig.ts))` — vela 4h en formación | S1 score (calcS1Score) | ~5-12pp WR con S1≥2 | ❌ Pendiente h142 |
| h140 | S2_transicion: `idxSlot = alignTo1h(ts4h + hSlot * H1)` — slot 1h en formación | tendenciaRsi, rprTendencia, todos los indicadores 1h del slot de señal | ~8-15pp en variables de transición | ❌ Pendiente h142 |
| h141 | S1 (mismo que h139) + S2_ciclo y S2_transicion (mismo que h140) | S1 score + calcS2Ciclo + tendenciaRsi | ~10-20pp en S2_total | ❌ Pendiente h142 |
| simulador 15m (pre-2026-06) | Same-candle SL/TP — evaluaba TP/SL en la misma vela de la señal | WR general | ~15-25pp | ✅ Corregido en sim-1m.ts |
| signal-scanner v1 (pre-2026-06) | Look-forward en peak RSI — `rsi15m[j+1]` para confirmar el pico | Detección de picos CIMA | ~20-30pp | ✅ Corregido en signal-scanner.ts |
| `scanCimaSignalsProd` | Look-forward en peak RSI — función legada, NO usada en tests activos | N/A | N/A | ⚠️ Bug existe, función desactivada |
| h155/h156/h157/h158 | Zigzag look-ahead: pivot en bar `j` confirmado en bar `k > barIdx` pero incluido porque `j < barIdx`. Afecta al pivot más reciente — hasta 2 barras 1h (2h) de adelanto. | rsiShape en BarContext1h | Estimado pequeño (Fresh≈Stale en h156 sugiere <3pp), validado con fix en h159 | ✅ Corregido en precompute.ts: guard `pivot.bar + zigzagMinBars <= barIdx` |

**Nota sobre h139/h140/h141:** los resultados son indicativos de una dirección real
(el gradiente positivo con S1+S2 es genuino), pero los valores absolutos de WR están
inflados. h142 replicará los mismos tests con los lookups corregidos para obtener
los números honestos.

---

## anchorFired — qué es y qué queda pendiente validar

### Qué mide anchorFired

`anchorFired` es un campo del objeto de señal del scanner. Indica cómo se confirmó
la caída desde el pico M1:

- **`anchorFired = false`** — la caída fue un drop directo ≥5pp en UNA sola vela 15m
  (caída brusca, confirmación rápida)
- **`anchorFired = true`** — la caída se acumuló via "anchor": la suma de drops en
  varias velas alcanzó el umbral (caída gradual, confirmación acumulada)

En h143 usamos `anchorFired === true` como filtro porque eso es el "bare FS" documentado
en h124. La señal que pasa este filtro tiene un patrón de caída acumulada y confirmada.

**Relación con peakCount:** `anchorFired` es sobre el mecanismo de confirmación de la
caída. `peakCount` es cuántos picos RSI se formaron antes de la señal. Son independientes:
una señal puede tener `anchorFired=true` y `peakCount=1` (primer pico, caída gradual).

### Pregunta del trader — pendiente de validar

> "No recordaba si anchorFired permitía entrar en el primer pico o si debían
> esperarse determinadas velas y que baje ese RSI."

Hipótesis a probar en la siguiente prueba (h144 candidato):

```
Filtro actual (h143):  anchorFired=true + S1≥2
Variante A:  anchorFired=true + S1≥2 + peakCount≥2  (esperar 2+ picos = RSI ya bajó una vez)
Variante B:  anchorFired=true + S1≥2 + peakCount=1  (solo primeros picos)
```

**Por qué importa:** si `peakCount≥2` (el RSI hizo un pico, bajó, y volvió a subir para
bajar de nuevo) tiene mejor WR que `peakCount=1` (primer intento), entonces el filtro
selecciona señales donde el mercado ya demostró resistencia — patrón Elder más limpio.

Estado: **abierto — pendiente h144** una vez confirmado el baseline con h143.

---

## Referencia cruzada

- Arquitectura del framework: [ARQUITECTURA-FRAMEWORK-1M.md](ARQUITECTURA-FRAMEWORK-1M.md)
- Invariantes del código (sección final de ARQUITECTURA-FRAMEWORK-1M.md)
- Mesa de trabajo activa: [MESA-S2-FS1H.md](MESA-S2-FS1H.md)
- Signal scanner (código): `scripts/backtesting-matrix/framework/engine/signal-scanner.ts`
- Context builder (código): `scripts/backtesting-matrix/framework/data/context-builder.ts`
- Simulador 1m (código): `scripts/backtesting-matrix/framework/engine/sim-1m.ts`
