# Mecanismos de Entrada — Colibrí

Diseño de los 3 caminos válidos de entrada al sistema. Cada mecanismo tiene su propio
gatillo, sus confirmaciones y su relación con el FormingCandleWorker.

**Base teórica**: `../vsa-wyckoff-library.md` | `../candle-patterns/vsa-framework.md` | `../candle-patterns/wyckoff-distribution.md`

---

## Mapa general

```
BB signal (precio toca banda)
    │
    └─ RsiPatternFilter.evaluate()
          │
          ├─ peak1 con sell pressure fuerte?
          │     └─ SÍ → MECANISMO 1: entrada directa en PULLBACK_FOUND
          │
          ├─ peak1 débil / SC detectado → effectiveRequirePeak2 = true
          │     │
          │     ├─ RSI rebota y falla (peak2 formal)?
          │     │     └─ SÍ → MECANISMO 2: Failure Swing → FormingCandleWorker
          │     │
          │     └─ RSI declina directo, sin retest
          │           ├─ Velas muestran LPSY (no demand)?
          │           │     └─ SÍ → MECANISMO 3: LPSY entry [implementación pendiente]
          │           └─ NO → seguir esperando peak2
          │
          └─ RSI sin peak → PENDING / ABORT
```

---

## Mecanismo 1 — PULLBACK_FOUND directo

### Cuándo activa
- RSI peak1 ≥ threshold (SHORT: 65 | LONG: 35)
- RSI bajó ≥ 7pts desde peak1
- `effectiveRequirePeak2 = false` — la vela de peak1 ya confirmó distribución:
  - CLV ≤ +0.5 (no hubo absorción compradora en el techo)
  - peak1Quality.requirePeak2 = false (vol ≥ 1.5x + OB confirmó)

### Wyckoff equivalente
Fase C → UTAD con sell pressure real → el mercado ya mostró la mano.

### Snaps y datos de contexto
La decisión usa datos de **vela cerrada** — no hay worker:
- Vela de peak1: CLV, vol, spread (de buffer)
- Última vela cerrada: evaluateFreshCandle() — CLV relacional, patrones multi-vela
- OB ratio live: fetchObRatio() al momento de evaluar
- RSI 1h gate: confirma que TF mayor no contradice

No hay iteración de snapshots. Se evalúa, pasa, entra.

### Worker
**NO** — la entrada hay que aprovecharla rápido. Cada snapshot perdido en el worker
es precio recorrido en la dirección correcta.

### Archivos clave
- `entry-filters/peak1/peak1-quality.evaluator.ts` — decide si requirePeak2
- `entry-filters/peak1/conditions/vol-ob-aggressive.condition.ts` — vol + OB
- `entry-filters/peak1/conditions/clv-peak-confirm.condition.ts` — CLV + spread
- `rsi-pattern.filter.ts` línea 487 — gate `phaseConfirmedWithGap`

---

## Mecanismo 2 — Failure Swing + FormingCandleWorker

### Cuándo activa
- RSI peak1 detectado pero `effectiveRequirePeak2 = true`:
  - SC detectado en peak1 (CLV > +0.5 = compradores absorbieron)
  - o peak1Quality débil (vol bajo en el techo)
- RSI rebota y forma peak2 (lower high) → `PEAK2_FOUND`
- RSI rompe el pivot → `CONFIRMED`

### Wyckoff equivalente
Fase C → UTAD confirmado por failure swing RSI (peak2 = lower high estructural).

### Snaps y datos de contexto
El FormingCandleWorker entra porque estamos parados sobre la **vela de peak2 en formación**:
- Riesgo: peak2 puede ser solo el inicio de un rebound hacia peak3
- El worker toma 2/4 snapshots en minutos 5-12 de la vela 15m
- Cada snap: OB ratio + CLV + volPace + bodyDir → confirma que el techo se sostiene

**Por qué el worker SÍ tiene sentido aquí**: entrar en minuto 1 de la vela de peak2
que luego rebota 1.5% arriba = loss innecesario. El worker da certeza antes de comprometer capital.

### Worker
**SÍ** — 2 confirmaciones mínimas en ventana min 5-12 antes de ejecutar.

### Archivos clave
- `entry-filters/peak2/peak2-quality.evaluator.ts`
- `entry-filters/peak2/conditions/utad.condition.ts`
- `forming-candle/forming-candle.worker.ts`
- `rsi-pattern.filter.ts` línea 488 — `PEAK2_FOUND`

---

## Mecanismo 3 — LPSY (Last Point of Supply) [IMPLEMENTACIÓN PENDIENTE]

### Cuándo activa
- `effectiveRequirePeak2 = true` (SC en peak1 u otro trigger)
- RSI declina directo desde peak1 sin formar peak2 formal
- Las velas de declive muestran **No Demand** (LPSY Wyckoff):
  - Eje 1 — Volumen: `vol < 0.70x baseline` + `NTI < -0.15`
  - Eje 2 — Resultado: `CLV < -0.20`
  - Eje 3 — Contexto: `OB < 0.65`

### Gate RSI dinámico (basado en cuántos ejes confirman)
```
3/3 ejes confirmados → RSI drop ≥ 5pts suficiente
2/3 ejes confirmados → RSI drop ≥ 6pts
1/3 o menos         → RSI drop ≥ 7pts → seguir esperando peak2
```

**Base literaria**: "5pt RSI drop + 3 independent VSA factors = justified" (Research 2026-05-30).
LPSY es price/volume puro — el RSI es solo validación secundaria (Wyckoff Institute).

### Wyckoff equivalente
Fase D → LPSY: precio no puede rebotar de vuelta al rango de distribución.
El SOW (Sign of Weakness) fue el peak1 declinando. El LPSY es la confirmación de que
no hay compradores para defender.

### Snaps y datos de contexto
El patrón LPSY se detecta sobre **velas cerradas** (no worker):
- Últimas 2-3 velas cerradas: vol, NTI, CLV, spread del declive
- forming_snap (ctx.obRatio + CLV fresco): chequeo final antes de entrar
- Si `looksGood = true` (OB < 0.60 + forming_clv < -0.10) → confirmar entrada

### Worker
**NO** — la señal viene del patrón de velas cerradas, no de una vela específica en formación.
El forming_snap cumple el rol de "último chequeo" sin necesidad del ciclo completo.

### Archivos a crear
- `entry-filters/lpsy/lpsy-quality.types.ts` — tipos
- `entry-filters/lpsy/lpsy.evaluator.ts` — función pura: detecta LPSY en últimas N velas
- Modificar `rsi-pattern.filter.ts` — bloque PULLBACK_FOUND+requirePeak2 llama `evaluateLpsy()`
- Modificar `rsi-pattern.filter.ts` buffer — agregar `takerBuyVol` a `PriceCandle`

---

## Los 3 ejes VSA — por qué son 3 y no 4

El Mecanismo 3 usa 4 indicadores pero 3 ejes conceptuales:

| Eje VSA | Indicadores | Lo que miden juntos |
|---|---|---|
| **Volumen (effort)** | vol_ratio + NTI | *Cuánto* volumen + *en qué dirección* fluye. Dos medidas del mismo eje porque se complementan: vol bajo puede ser sin compradores O sin vendedores; NTI < 0 distingue cuál. |
| **Resultado (spread/close)** | CLV | Dónde terminó la vela — quién ganó el período. |
| **Contexto externo** | OB ratio | Presión del libro actual, independiente de la vela pasada. |

Cuando los 3 ejes apuntan en la misma dirección, la probabilidad de señal falsa cae
porque cada eje mide algo estructuralmente diferente (fuente de datos independiente).

---

## Tabla comparativa

| | M1 Directo | M2 Failure Swing | M3 LPSY |
|---|---|---|---|
| **RSI gate** | 7pts (peak1) | 7pts + failure swing | 5-7pts dinámico |
| **Trigger** | PULLBACK_FOUND | PEAK2_FOUND / CONFIRMED | PULLBACK_FOUND + requirePeak2 + LPSY |
| **Worker** | NO | SÍ | NO |
| **Datos** | Vela cerrada | Vela en formación | Patrón 2-3 velas cerradas |
| **Wyckoff** | Fase C directa | Fase C (UTAD full) | Fase D (LPSY) |
| **Velocidad** | Más rápido | Más lento | Intermedio |
| **Confianza** | Alta (peak1 fuerte) | Más alta (doble peak) | Alta (multi-eje) |
| **Implementado** | ✅ | ✅ | ✅ |

---

## Evidence Bundle — contexto compartido entre mecanismos

La evidencia del peak1 no se descarta cuando M1 no entra — viaja a M2 y M3
y ajusta sus umbrales de confirmación. Ver `failure-swing-evidence.md`.

```
peak1 detectado
    │
    ├─ Peak1ContextCache → guarda OB/vol/CLV en JSON (cross-restart)
    │
    └─ FailureSwingEvidenceBundle
           ├─ Peak1Snapshot  (rsi, qualityScore, obRatio, clv, htf4hBias)
           ├─ PivotSnapshot  (rsi, depth, crossedBelow50)
           └─ Peak2Snapshot  (rsi, obDelta, volDivergence, rsiMarginBelowPeak1)
                    ↓
           calculateConfidence() → score 0–10
                    ↓
           workerMinConfirmations (1/2/3) → FormingCandleWorker M2
           lpsyMinAxes (2/3)              → evaluateLpsy M3
```

**obDelta** es el dato más valioso: `peak1.obRatio - peak2.obRatio`.
Si OB pasó de 3.12 → 0.7 entre peaks, los compradores se fueron — señal fuerte.

---

## RSI Engine — highest peak wins (2026-05-31)

El engine busca el peak1 **más alto** en el window, no el más reciente.

```
Antes: overwrite → último peak local ≥ threshold gana
Ahora: keep max  → el techo estructural desde la señal BB es la referencia
```

**Por qué**: el failure swing mide "RSI intentó superar un techo y falló".
El techo relevante es el más alto desde la señal, no el más reciente.
Si el RSI hizo 71 → bajó a 63 → rebotó a 69, el techo es 71, no 69.
Con la lógica anterior, 69 sobreescribía a 71 y el M2 (71→63→69) se perdía.

El window de lookback limita la antigüedad naturalmente — si el peak viejo
cayó fuera del window (>20-30 velas / ~5-7h), ya no aplica.

---

## Gates de contexto activos

| Gate | Mecanismo | Condición | Efecto |
|------|-----------|-----------|--------|
| A | M1 SHORT | 4h BULLISH + fresh_score < 3 | ABORT — HTF absorbe distribución 15m |
| B | M3 LPSY | rsiDropFromPeak1 > 15pts | ABORT — caída directa, no rally fallido |
| C | M1 | SHORT: RSI ≥ 62 / LONG: RSI ≤ 38 | ABORT — RSI aún en zona extendida |
| D | M3 LPSY | peak1CandlesAgo > 8 velas | Eleva bar a 3/3 VSA (stale) |
| E | M1 SHORT | peak1 obRatio > 1.5 | requirePeak2 — libro comprador en peak1 |
| F | M2 SHORT | CONFIRMED + 4h BULLISH + peak2Quality < 1 | ABORT — upwave disfrazado (lección SUI) |
| Q | M3 LPSY | peak1QualityScore < 1 | Eleva bar a 3/3 VSA (peak débil) |

**Dimensiones cubiertas por los gates:**

| Dimensión | Gate(s) |
|---|---|
| Estructura HTF (4h) | A, F |
| RSI zona / posición | C |
| Profundidad del evento | B |
| Tiempo / staleness | D |
| OB en peak1 | E |
| Calidad del peak1 | Q |
| Peak2 vs HTF | F |

→ Evidencia y razonamiento detallado: `m1-m3-pivot-validation.md`
→ Evidence bundle y confidence score: `failure-swing-evidence.md`

---

## Gaps arquitectónicos conocidos (2026-06-01)

### 1. executionCooldown no persiste en restart
`executionCooldown` es un `Map<string, number>` in-memory. En crash/restart se pierde.

**Riesgo:** tras TP_HIT o PRESSURE_EXIT, si el motor se reinicia antes de que expire
el cooldown (~5min), el sistema puede recibir una nueva señal BB y encollarla de inmediato.

**Mitigación actual:** `sl_gate_active` (persiste) cubre SL_HIT. `m1EarlyConsumed` cubre
re-entrada M1_EARLY. El gap real es TP/PRESSURE en M1/M2/M3 con restart inmediato.

**Fix posible:** persistir el Map como JSON (`colibri-cooldown.json`) y cargarlo en
`onModuleInit`. Postergar hasta que haya un incidente real que lo justifique.

### 2. RSI 1h gate evaluado en evalPending, no durante el worker
El gate se calcula cuando el filtro RSI pasa (cada 60s). Durante los 8-13 minutos que
corre el worker, el RSI 1h puede cambiar y cruzar el threshold.

**Mitigación actual:** worker verifica RSI 1h cada ~100s (cada 5 snaps) y hace DEFER si
veta. El check usa thresholds fijos (40-60) sin el threshold dinámico de 65 que se aplica
cuando sma4h < 52. El dynamic adjustment no está en el worker — acepta un falso DEFER
en contextos donde RSI 1h = 62 pero sma4h = 48 (legítimo para SHORT).

**Fix posible:** pasar el threshold dinámico computado en el filtro al worker via
`rsi1hGate.max`. Requiere exponer `dynamicShortMax` desde el filtro al servicio.

### 3. Direction flip con worker activo no cancela inmediatamente
~~Resuelto en 2026-06-01~~: si llega señal VÁLIDA en dirección contraria mientras el
worker está activo, el worker se cancela. Ver `onSignal()` en `colibri.service.ts`.

**Lo que falta:** si la señal contraria NO supera el score del pending (mercado ambiguo)
→ pending se cancela pero el worker sigue (ahora está resuelto, worker sí se cancela).
Caso edge: si el direction flip tiene score igual o menor → cancela pending Y worker.
Revisar si este caso extremo necesita tratamiento diferente.

### 4. Worker M2 minMinutes dinámico (parcialmente resuelto)
Resuelto: `minMinutes=2` cuando `rsi_phase=CONFIRMED`, `minMinutes=8` para PEAK2_FOUND.
El threshold dinámico de SHORT_MAX (60 vs 65) tampoco viaja al M2 worker por el mismo
motivo que el punto 2. Baja prioridad.

---

→ Worker config por mecanismo: `forming-candle-config.builder.ts`
→ Pressure config por mecanismo: `../../../colibri-guard/services/pressure-config.builder.ts`

---

*Última actualización: 2026-06-01 — Worker dinámico M1/M1_EARLY/M2/M3, CLV AND body,
watchdog dispatch, RSI 1h en worker, direction flip protection, M1_EARLY consumed*
*Sesiones: 2026-05-30 (APTUSDT/SUIUSDT) · 2026-05-31 (NEARUSDT, evidence) · 2026-06-01 (worker arch)*
