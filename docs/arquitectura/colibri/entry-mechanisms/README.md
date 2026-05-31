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
| **Implementado** | ✅ | ✅ | ⏳ pendiente |

---

---

## Gates de contexto activos (implementados 2026-05-31)

| Gate | Mecanismo | Condición | Efecto |
|------|-----------|-----------|--------|
| A | M1 SHORT | 4h BULLISH + fresh_score < 3 | ABORT — estructura HTF absorbe distribución 15m |
| B | M3 LPSY | rsiDropFromPeak1 > 15pts | ABORT — caída directa, no rally fallido |
| C | M1 | SHORT: RSI ≥ 62 / LONG: RSI ≤ 38 al entrar | ABORT — precio aún en zona extendida |
| D | M3 LPSY | peak1CandlesAgo > 8 velas | Eleva bar a 3/3 VSA axes (vs 2/3 normal) |

→ Evidencia, razonamiento y pendientes: `m1-m3-pivot-validation.md`

---

*Última actualización: 2026-05-31 — gates de contexto M1/M3 + investigación de literatura*
*Investigación de base: sesiones 2026-05-30 y 2026-05-31, análisis APTUSDT + SUIUSDT*
