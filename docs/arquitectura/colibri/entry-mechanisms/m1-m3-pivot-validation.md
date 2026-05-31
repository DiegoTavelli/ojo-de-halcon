# M1 y M3 — Validación de Pivots y Contexto de Mercado

> Documento de investigación post-implementación — 2026-05-31
> Motivación: ¿puede el sistema detectar cambios de contexto?
> Cambios implementados: Gates A–F + Q, evidence bundle, highest peak, peak1 persistence

---

## La pregunta central

El sistema detecta **formas de patrones** (peak1 → pullback → peak2, o LPSY) pero no siempre detecta
si esa forma ocurre en un contexto de mercado que la hace válida.

El caso SUI (2026-05-31) demostró esto exactamente: el engine encontró la forma correcta de M2
pero el contexto era un upwave nuevo, no distribución. La lección se extendió a M1 y M3:

```
M1: Entra sin worker → velocidad = ventaja, pero también = sin filtro de contexto
M3: Evalúa velas recientes → si peak1 es stale, las velas no son del evento original
```

Los 4 gates implementados abordan exactamente esto: **contexto de mercado en tiempo real**,
no solo forma del patrón.

---

## Gate A — M1 SHORT con 4h BULLISH: exige fresh candle score ≥ 3

### Implementación
```typescript
if (isMech1 && direction === 'SHORT' && ctx?.smcContext?.smc4h?.swingBias === 'BULLISH') {
  if ((freshResult?.score ?? 0) < 3) → ABORT
}
```

### Evidencia de literatura

**Dato fuerte — tradewiththepros.com (estudio multi-timeframe):**
```
All 3 TF aligned:    71% WR
2 TF aligned:        58% WR
No alignment:        39% WR

Weekly + Daily + 4H: 68% WR
Daily + 4H + 1H:     64% WR
```

La diferencia entre alineado y no alineado es **+19% a +32% de WR**.
Tradear contra la estructura HTF es el mayor factor de degradación de WR disponible.

**El mecanismo de absorción (por qué ocurre):**
En un mercado con 4h BULLISH, los compradores institucionales están activos.
Una distribución puntual en 15m puede ser completamente absorbida por el flujo comprador
del TF mayor — el precio sigue subiendo aunque el 15m mostró "peak1 fuerte".

**Nuestra decisión:**
No veto duro (igual que en M2 → `htf4hBullishRequireConfirmed`). En cambio, el bar
de confirmación sube: fresh candle score ≥ 3 (HIGH) significa que la vela entrada
tiene: pullback magnitude correcta + volumen + CLV confirmando + patrón japonés.
Si la distribución es real incluso contra 4h BULLISH, todas esas señales deberían
estar presentes. Si alguna falta, el contexto HTF gana.

**Zona de validación post-trades:**
Cuando tengamos 20+ M1 SHORT con 4h BULLISH → comparar WR con/sin el gate.
Si WR con gate ≥ WR sin gate, confirmar. Si gate bloquea más ganadores que perdedores,
bajar a score ≥ 2.

---

## Gate B — M3: rsiDropFromPeak1 > 15pts → no LPSY

### Implementación
```typescript
if (rsiDropFromPeak1 > LPSY_MAX_RSI_DROP) return noLpsy("corrección completa, no LPSY")
```

### Evidencia de literatura

**Wyckoff Institute + fuentes LPSY (arongroups.co, stoicfx.com, luxalgo.com):**

El LPSY Wyckoff es un rally fallido **en bajo volumen** después del Sign of Weakness.
Estructura esperada:
```
SOW (ruptura) → precio baja → LPSY: intento débil de rebotar → vuelve a caer
```

La clave es que el LPSY ocurre cuando el precio ya mostró la dirección (SOW confirmado).
El RSI en el LPSY baja DESDE el peak1 solo levemente — el "rally fallido" implica que
el RSI volvió a subir un poco desde el pivot y no pudo. Un drop de 15+ pts sin rebote
no es un "rally fallido" — es directamente un move bajista sin intento de recuperación.

**Condiciones de invalidación de LPSY (literatura):**
- Rally con volumen alto → no LPSY (hay compradores)
- Rally que recupera la resistencia original → distribución incompleta
- Sin SoW previo → no buscar LPSY (condición estructural previa)

**Nuestro gate (15pts):**
Si el RSI cayó > 15pts desde peak1 sin rebote, el "rally" que esperaríamos para el LPSY
nunca ocurrió — estamos midiendo VSA de la caída directa, no del rally fallido.
El 15pt threshold es conservador (podría ser 12 como en el gate de corrección de M2,
pero LPSY opera en Fase D = distribución más avanzada → toleramos un poco más de drop).

**Pendiente de validar:**
Si tenemos LPSY reales con rsiDropFromPeak1 en rango 12-15, revisar si son ganadores
o perdedores → posible ajuste del threshold a 12 o subir a 18.

---

## Gate C — M1 RSI zone exit: SHORT debe cruzar por debajo de 62

### Implementación
```typescript
const RSI_ZONE_EXIT_SHORT = 62;
const RSI_ZONE_EXIT_LONG = 38;
if (isMech1 && direction === 'SHORT' && swing.currentRsi >= RSI_ZONE_EXIT_SHORT) → ABORT
```

### Evidencia de literatura

**Hallazgo clave — StockCharts (chartschool) / Wilder original:**

Wilder definió dos "rangos de operación" del RSI según el contexto:
```
Bull market: RSI fluctúa entre 40–90; zona de soporte: 40–50
Bear market: RSI fluctúa entre 10–60; zona de resistencia: 50–60
```

Esto implica: **para un SHORT válido (entrar en modo bajista), el RSI debe haber
entrado en el rango de operación bajista, es decir, cruzado por debajo de 60.**

Nuestro threshold de 62 coloca el gate justo 2pts por encima de esta frontera,
dando el mismo buffer de ruido que usamos en `CONFIRM_GAP = 2.0pts`. Es consistente
con la filosofía del sistema.

**Fuentes adicionales:**
- OANDA, ExclusiveMarkets, StockMarketWatch: "RSI entre 60-40 = zona neutral sin tendencia"
- GoatFundedTrader: "RSI above 60 = bullish momentum zone, below 40 = bearish momentum zone"

**Efecto en la práctica:**
```
peak1=65 → drop 7pts → RSI=58 → 58 < 62 ✓ → PASS (siempre pasó con peak1 cerca del threshold)
peak1=72 → drop 7pts → RSI=65 → 65 ≥ 62 → ABORT (precio puede re-extenderse)
peak1=72 → drop 12pts → RSI=60 → 60 < 62 → PASS (drop más profundo confirma salida de zona)
```

El gate naturalmente requiere **más caída** cuando el peak1 fue más alto, lo cual
es teóricamente correcto: un peak1 extremo (72+) necesita confirmar más extensamente
que el momentum se agotó antes de shortear.

**Zona de validación post-trades:**
Si vemos muchos M1 SHORT abortados con RSI=61-63 que después sí hubieran sido ganadores
→ bajar threshold a 60. Si los abortos son mayoritariamente correctos → mantener 62.

---

## Gate D — M3: peak1CandlesAgo > 8 → exige 3/3 ejes VSA

### Implementación
```typescript
const peak1CandlesAgo = swing.windowSize - 1 - swing.peak1WinIdx;
// En lpsy.evaluator.ts:
const isStale = peak1CandlesAgo !== undefined && peak1CandlesAgo > LPSY_STALE_CANDLES; // 8
const minAxes = isStale ? 3 : 2;
```

### Evidencia de literatura

**VSA framework (algostorm.com, alphaexcapital.com, thinkcapital.com):**

"VSA signals gain immense significance when they occur at important profile levels."
"Pairing VSA with price structure and trend context reduces false signals."
"Successful tests validate that the opposite side is exhausted — la validación depende
 del contexto en que ocurre el patrón."

La literatura VSA no define un número exacto de velas para "staleness". Sin embargo,
el principio es claro: el VSA mide **la relación entre el esfuerzo (volumen) y el resultado
(spread/cierre) en el contexto actual**. Si el contexto cambió (el mercado lateralizó
2 horas post-peak1), el "no demand" puede ser simplemente quietud de sesión, no
la ausencia de compradores del evento original.

**La evidencia indirecta más sólida — el caso SUI:**
```
peak1 detectado: ~07:30
Corrección profunda: 07:30 → 19:30 (12 horas)
Evaluación de peak2: ~01:35 del día siguiente
peak1CandlesAgo estimado: >>8 velas
```

Si M3 hubiera podido evaluarse en ese caso: vol bajo en madrugada + NTI levemente
negativo (quietud de sesión asiática) → habría confirmado "LPSY" en un contexto
completamente desconectado del evento de distribución original.

**La lógica del threshold de 8 velas:**
8 × 15min = 2 horas. En 2 horas:
- El mercado puede haber completado un ciclo de corrección
- La sesión puede haber cambiado (Europa → EEUU → Asia)
- El precio puede haber hecho múltiples soportes/resistencias nuevos

Con peak1 stale, el VSA "fresco" mide un mercado diferente. Exigir 3/3 en lugar de 2/3
es la respuesta conservadora: si los 3 ejes confirman a pesar del tiempo, la señal
es suficientemente fuerte para sobreponerse al staleness.

**Pendiente de validar:**
Con 15+ M3 trades registrados, ver distribución de peak1CandlesAgo:
- Si la mayoría de ganadores tienen peak1CandlesAgo < 4 → bajar threshold a 4-5
- Si hay ganadores con peak1CandlesAgo > 8 con 3/3 → el threshold de 8 + 3/3 funciona bien

---

## Tabla resumen — evidencia por gate

| Gate | Threshold elegido | Evidencia | Fuente | Confianza |
|------|-------------------|-----------|--------|-----------|
| A — 4h BULLISH → fresh ≥ 3 | score ≥ 3 (HIGH) | WR: 39% → 71% con alineación HTF | tradewiththepros.com | **Fuerte** |
| B — LPSY max rsiDrop | 15pts | LPSY = rally fallido, no caída directa; >15pts = SOW en curso | Wyckoff Institute, stoicfx, arongroups | **Fuerte** |
| C — Zone exit M1 SHORT | RSI < 62 | RSI < 60 = entrada en rango bajista (Wilder); +2pts buffer | StockCharts, OANDA, GoatFundedTrader | **Fuerte** |
| D — LPSY staleness | >8 velas → 3/3 | VSA válido solo en contexto relevante; lección SUI directa | VSA practitioners, caso SUI | **Moderada** |

---

## Gaps que quedan — datos que no encontramos

### 1. Threshold exacto de profundidad pullback RSI para failure swing

La literatura NO define un umbral numérico en puntos para distinguir
"distribución" de "corrección + nuevo upwave". Solo describe la forma:

```
Wilder: "peak2 debe fallar por debajo del peak1" — no dice nada sobre la profundidad
         del pullback entre peak1 y pivot.
```

**Lo que sí sabemos:**
- Si el pivot cruzó 50 → el RSI entró en territorio neutro → corrección probable
- Si el pivot quedó arriba de 50 → RSI nunca salió de bullish range → distribución más creíble
- Nuestro threshold de 12/18pts (PULLBACK_CONFIRMED_THRESHOLD / PULLBACK_ABORT_THRESHOLD) se correlaciona con el cruce de 50 cuando peak1 ≈ 65-72:
  ```
  peak1=65, pivot>50 → drop < 15pts (en rango razonable)
  peak1=68, pivot=52 (caso SUI) → drop 16pts → cruzó 50 → corrección real ✓
  ```
  El threshold empírico y el criterio teórico (cruce de 50) son consistentes.

**Qué recolectar:** en cada M2 logueado, guardar si pivot cruzó por debajo de 50.
Correlacionar con resultado del trade. Si 80%+ de los SL_HIT tienen pivot < 50 → elevar
el threshold de corrección a "pivot < 50" como criterio directo en lugar de 18pts absolutos.

### 2. Time decay numérico de VSA

La literatura VSA no define cuántas velas "caducan" un patrón. El principio es cualitativo.
El threshold de 8 velas (2h) es nuestra estimación basada en el caso SUI y sentido de mercado.

**Qué recolectar:** en cada M3 logueado, guardar `peak1CandlesAgo` y el resultado.
Después de 20+ trades M3: ¿existe correlación entre peak1CandlesAgo y WR?

### 3. WR específico M1 SHORT contra 4h BULLISH con fresh score alto

El dato de 39% WR sin alineación HTF es de un estudio general (forex/crypto, múltiples TF).
No es específico a "M1 SHORT con 4h BULLISH pero fresh candle score = HIGH (3+)".

**Hipótesis:** si fresh score = 3 (HIGH) y 4h BULLISH, el WR debería recuperarse respecto
a los 39% del caso sin confirmación. ¿Cuánto? No lo sabemos.

**Qué recolectar:** en cada M1 SHORT abortado por el gate A, registrar el fresh score.
Si los abortos con fresh score=3 tienen 3 velas bajistas después → el gate fue demasiado estricto.
Si el precio siguió subiendo en mayoría → gate correcto.

---

## Respuesta a la pregunta central

**¿El sistema detecta cambios de contexto de mercado?**

Antes de estos gates: **parcialmente**. El sistema detectaba:
- RSI 1h gate (contexto TF mayor hora)
- SMC 4h context en score (-)
- Peak1 quality (vol+OB del evento)

No detectaba:
- 4h BULLISH como filtro de acción en M1 (solo en M2)
- RSI todavía en zona alta al entrar en M1 (momentum no agotado)
- Staleness del evento peak1 en M3
- Drop demasiado profundo = nuevo ciclo, no LPSY

Después de estos gates: **más vivo**. El sistema ahora lee:
- Contexto estructural 4h antes de entrar en M1 SHORT
- Posición del RSI dentro de las zonas de Wilder antes de M1
- Edad del evento peak1 antes de evaluar LPSY
- Profundidad del drop antes de evaluar LPSY

**Lo que el sistema todavía no hace** (próxima iteración con datos reales):
- Detectar si el pivot cruzó 50 (capturado en PivotSnapshot.crossedBelow50 y en confidence score, pero no como gate duro)
- Correlacionar peak1CandlesAgo con WR real en M3
- Validar fresh score ≥ 3 vs 2 como threshold en gate A
- Ajustar thresholds de confidence score (workerMinConfirmations) con datos empíricos

---

## Gate E — M1: OB dominante en peak1 → requirePeak2

### Implementación
```typescript
// peak1-quality.evaluator.ts
const OB_DOMINANT_SHORT = 1.5;
if (direction === 'SHORT' && obRatio > OB_DOMINANT_SHORT) → requirePeak2
```

### Razonamiento

OB > 1.5 al momento del peak1 SHORT = 1.5× más bids que asks en el libro.
Los compradores están activos y dominan el libro de órdenes en ese instante.
Una distribución en el precio puede ser absorbida por ese flujo comprador —
el "peak1" es real pero el contexto de libro contradice la entrada directa.

**El libro de órdenes es más inmediato que el CLV** — el CLV describe lo que
pasó en la última vela cerrada; el OB describe lo que está pasando ahora mismo.
Un OB dominante es la señal más directa disponible de que compradores activos
están en el mercado.

**Threshold 1.5×**: simétrico con VOL_HIGH y OB_LONG_MIN en LPSY (1/0.65 ≈ 1.54).
No tiene validación empírica propia — primer umbral a revisar con 20+ M1 trades.

**Pendiente:** con 20+ M1 trades filtrados por este gate, verificar:
- ¿Los trades con ob 1.2–1.5 que bloqueó habrían sido ganadores?
- Si sí → bajar a 2.0. Si no → mantener o subir a 1.5.

---

## Gate F — M2 SUI: CONFIRMED + 4h BULLISH + peak2 débil → ABORT

### Implementación
```typescript
// rsi-pattern.filter.ts — bloque phaseConfirmedWithGap → peak2Quality check
if (swing.phase === 'CONFIRMED' && direction === 'SHORT'
    && htf4hBias === 'BULLISH' && peak2Quality.score < 1) → ABORT
```

### Lección SUI 2026-05-31

```
RSI: peak1=71 → pivot=52 (cruzó bajo 50) → peak2=63 (lower high) → CONFIRMED
4h bias: BULLISH
peak2Quality: distribución débil, vol bajo sin convicción
Resultado esperado sin gate: SHORT entró → upwave nuevo, SL hit
```

El engine encontró la forma correcta del failure swing (lower high + pivot roto)
pero el contexto era un upwave nuevo disrazado de distribución.

**Señal de alerta combinada:**
- `CONFIRMED` = el RSI ya rompió el pivot → la estructura está confirmada
- `4h BULLISH` = la tendencia de TF mayor es alcista
- `peak2Quality.score < 1` = el lower high no mostró No Demand ni Distribución real

Los tres juntos = el RSI puede haber confirmado la forma del pattern, pero el
mercado no está distribuyendo — está corrigiendo dentro de un uptrend.

**Por qué solo en CONFIRMED (no en PEAK2_FOUND):**
`htf4hBullishRequireConfirmed` ya bloquea PEAK2_FOUND y exige CONFIRMED cuando
4h es BULLISH. Este gate es la segunda capa: si llegaste a CONFIRMED pero el
peak2 fue débil, el contexto HTF aún gana.

**Pendiente:** con datos reales, verificar si `peak2Quality.score < 1` es el
threshold correcto o si debería ser `< 0` (solo bloquear si score negativo).

---

## Gate Q — M3 LPSY: peak1QualityScore < 1 → eleva a 3/3 ejes

### Implementación
```typescript
// lpsy.evaluator.ts
const isWeakPeak1 = peak1QualityScore !== undefined && peak1QualityScore < 1;
const minAxes = isStale || isWeakPeak1 ? 3 : 2;
```

### Razonamiento

Un LPSY sobre un peak1 débil (vol bajo, OB sin confirmar) tiene menos respaldo
estructural. La señal LPSY evalúa "no demand" en el declive — pero si el evento
original (peak1) era débil, el declive puede ser simplemente quietud de mercado,
no distribución activa.

**Dos dimensiones ortogonales para el mismo umbral:**
```
Gate D (tiempo):   peak1CandlesAgo > 8 → stale  → 3/3
Gate Q (calidad):  peak1QualityScore < 1 → débil → 3/3
Ambos OK:          fresco + fuerte       → 2/3
```

La calidad del peak1 y su antigüedad son independientes — un peak viejo puede
haber sido fuerte (Gate D activa, Gate Q no), un peak reciente puede ser débil
(Gate Q activa, Gate D no). La combinación de ambas dimensiones es más precisa
que cualquiera sola.

**Pendiente:** con 15+ M3 trades, correlacionar peak1QualityScore con WR.
Si peak1QualityScore=0 con 3/3 tiene WR similar a score=2 con 2/3 → threshold correcto.

---

## RSI Engine — highest peak wins (2026-05-31)

### Cambio
```typescript
// rsi-engine.ts — SHORT path, Step 1
// Antes:
peak1Val = window[i]; // overwrite → más reciente gana
// Ahora:
if (window[i] > peak1Val) { peak1Val = window[i]; } // highest gana
```

### Razonamiento

El failure swing mide "RSI intentó superar un techo estructural y falló".
El techo relevante es el más alto desde la señal BB, no el más reciente.

**Caso NEAR 2026-05-31:**
```
RSI: 71 (peak real) → 63 (pivot) → 69 (rebound)
Antes: peak1=69 (sobreescribió 71) → PEAK1_FOUND esperando drop desde 69
Ahora: peak1=71 (más alto) → pivotDetectado=63 → PEAK2_FOUND con peak2=69
```

Con la lógica anterior, el M2 estructural (71→63→69) se perdía porque 69
sobreescribía al techo original y el sistema veía un M1 nuevo desde 69.

**Límite natural:** el window de lookback (20-30 velas / ~5-7h) descarta
peaks muy viejos automáticamente — no hay riesgo de usar picos de días anteriores.

---

*Investigación: 2026-05-31*
*Fuentes: StockCharts, tradewiththepros.com, arongroups.co, stoicfx.com, luxalgo.com, Wyckoff Institute*
*Sequential Mechanisms for Evidence Acquisition (BU), Macrosynergy signal quality*
*Ver también: `failure-swing-evidence.md` | `rsi-failure-swing-gaps.md` | `README.md`*
