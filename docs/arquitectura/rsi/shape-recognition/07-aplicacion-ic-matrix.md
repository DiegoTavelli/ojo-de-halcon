# 07 — Aplicación al IC Matrix

## Contexto

El IC Matrix detecta picos RSI y entra SHORT/LONG. El sistema es robusto (WR ~88% OOS)
pero tiene un punto ciego: no distingue la **forma** del RSI antes del pico.

Este documento registra los hallazgos del backtesting de shape recognition sobre
16 símbolos, 2024-06-01 → hoy. Los datos desmintieron varias hipótesis iniciales.

---

## Infraestructura construida

El módulo `framework/indicators/rsi-shape/` computa `RsiShapeContext` por señal:

```
zigzag.ts       → pivotes PEAK/VALLEY (minReversal=4pp, minBars=3)
trajectory.ts   → FROM_ABOVE / FROM_BELOW / NEUTRAL (lookback 25 barras)
velocity.ts     → approachVelocity, dropVelocity (regresión lineal n=3)
sequence.ts     → tokens HP/LP/HV/LV, patternMatch
shape-classifier.ts → M_TOP, W_BOTTOM, V_BOTTOM, FAILURE_SWING, DESCENDING_PEAKS, ASCENDING_VALLEYS
context.ts      → RsiShapeContext completo: neckline (V1), prevPeakRsi, etc.
```

**Neckline (V1):** mínimo RSI entre el pico previo y el pico actual.
Según Wilder, la entrada correcta es cuando RSI rompe V1 — no un umbral fijo de 5pp.
Disponible en `rsiShape.neckline` y `rsiShape.necklineDistance`.

El shape **NO está integrado en el scanner** (sería O(n²)).
Se computa en los tests después de filtrar por Lupa, pasando el RSI 15m pre-calculado:

```typescript
const closes15m = b15m.map(c => c.c);          // campo correcto: c.c no c.close
const rsi15m    = calcWilderRsi(closes15m, 14);
const sh = computeRsiShapeContext(rsi15m, sig.m1Idx);
```

---

## Hallazgos — shape-matrix.ts (2026-06-26)

**16 símbolos · n=17.515 M1A · n=10.851 CIMA · OOS 2024-06-01 → hoy**

### M1A (baseline WR 83.0%)

| Variable | Valor | WR | Delta |
|---|---|---|---|
| Trajectory | FROM_ABOVE | 84.5% | +1.5pp |
| Trajectory | FROM_BELOW | 82.1% | −0.9pp |
| Shape | W_BOTTOM | 84.7% | +1.7pp |
| Shape | FAILURE_SWING | 81.7% | **−1.3pp** |
| Shape | ASCENDING_VALLEYS | 82.2% | −0.8pp |
| Last token | HV | 84.8% | +1.8pp |
| Last token | LP | 81.7% | **−1.3pp** |
| isRisingApproach | true | 84.8% | **+1.8pp** |
| isRisingApproach | false | 81.5% | −1.5pp |
| Approach velocity | cayendo rápido (<−1.5) | 80.9% | **−2.1pp** |
| Approach velocity | subiendo lento (0→1.5) | 84.9% | +2.0pp |
| Neckline distance | <3pp | 81.1% | **−1.8pp** |
| Neckline distance | 3-6pp | 85.2% | +2.2pp |

**Mejores combos M1A (n≥20):**

| Combo | WR | Delta | n |
|---|---|---|---|
| FROM_ABOVE × FAILURE_SWING | 87.9% | +4.9pp | 420 |
| FROM_BELOW × W_BOTTOM | 86.2% | +3.2pp | 484 |
| FROM_BELOW × DESCENDING_PEAKS | 85.5% | +2.5pp | 524 |
| FROM_BELOW × ASCENDING_VALLEYS | 80.3% | −2.7pp | 452 |
| FROM_BELOW × FAILURE_SWING | 81.1% | −1.9pp | 2967 |

### CIMA (baseline WR 95.9%)

| Variable | Valor | WR | Delta |
|---|---|---|---|
| Trajectory | FROM_BELOW | 96.5% | +0.6pp |
| Trajectory | NEUTRAL | 95.4% | −0.5pp |
| Shape | V_BOTTOM | 98.4% | **+2.5pp** |
| Shape | W_BOTTOM | 96.3% | +0.5pp |
| Shape | M_TOP | 95.2% | −0.7pp |
| Last token | HV | 96.4% | +0.5pp |
| Last token | LP | 95.4% | −0.5pp |

Las demás variables (approach velocity, neckline, prevPeakBarsAgo) tienen deltas <1pp en CIMA.

**Combos CIMA relevantes:**

| Combo | WR | Delta | n |
|---|---|---|---|
| FROM_BELOW × V_BOTTOM | **100.0%** | +4.1pp | 59 |
| FROM_BELOW × M_TOP | 98.9% | +3.0pp | 175 |
| FROM_BELOW × FAILURE_SWING | 97.7% | +1.9pp | 221 |
| NEUTRAL × DESCENDING_PEAKS | **91.7%** | **−4.1pp** | 266 |
| FROM_ABOVE × M_TOP | 94.1% | −1.7pp | 427 |
| NEUTRAL × W_BOTTOM | 96.7% | +0.8pp | 909 |

---

## Hipótesis iniciales que el data desmintió

Estas ideas surgieron del caso ENAUSDT (2026-06-25) y se suponían verdaderas
antes del backtest. El data dice lo contrario:

| Hipótesis | Realidad |
|---|---|
| FROM_BELOW es trampa en CIMA → veto | FROM_BELOW en CIMA es **+0.6pp** (mejor trajectory) |
| V_BOTTOM en CIMA → veto | V_BOTTOM en CIMA es **+2.5pp** (mejor shape) |
| isRisingApproach → −1 en M1A | isRisingApproach = true es **+1.8pp** en M1A |
| FAILURE_SWING → +1 en M1A | FAILURE_SWING es **−1.3pp** (peor shape) |
| LP token → señal bearish fuerte en M1A | LP en M1A es **−1.3pp** |

El caso ENAUSDT fue un SL por timing del trigger 1m, no por mala forma RSI.
La forma del RSI y el timing del trigger son problemas separados.

---

## Plan de integración — orden correcto

El user estableció el orden de trabajo:

### Paso 1 — Revalidar score Lupa M1A (pendiente)
El score actual (V3, −1 a 13 pts, threshold 7 o 5 con boost) fue validado en IS/OOS
sin considerar shape context. Antes de agregar shape como variable, revalidar que:
- Las variables existentes siguen discriminando WR en la ventana OOS actual
- El threshold sigue siendo óptimo
- No hay degradación desde la validación original

Test a crear: `tests/lupa-m1a-revalidacion.ts` — sweep de cada variable del score
actual por separado, igual que shape-matrix pero para las variables de Lupa.

### Paso 2 — Revalidar score Lupa CIMA V2 (pendiente)
Ídem para CIMA: drop1, ascentSlope3, rsi1hScore. Validar que cada variable
sigue siendo predictiva con la data OOS extendida (desde h58 a hoy).

Test a crear: `tests/lupa-cima-revalidacion.ts`

### Paso 3 — Incorporar shape al score (después de pasos 1 y 2)
Solo si los scores base siguen sólidos. Los candidatos a integrar basados en data:

**M1A:**
- `−1 si necklineDistance < 3pp` (−1.8pp, n=8.217) — mayor impacto por volumen
- `−1 si approach velocity < −1.5` (−2.1pp, n=6.635)
- `+1 si FROM_ABOVE × FAILURE_SWING` (+4.9pp, n=420) — boost del mejor combo

**CIMA:**
- `−1 si NEUTRAL × DESCENDING_PEAKS` (−4.1pp, n=266) — único veto claro

### Paso 4 — Trigger 1m con shape context (después de paso 3)
El caso ENAUSDT mostró que el problema real fue el timing del trigger 1m
(entró demasiado tarde, en el techo del rebote). Potencial mejora:
usar shape context para ajustar la ventana del trigger o el precio de entrada,
no como filtro de veto. Diseño separado.

---

## Reglas de implementación

1. **No modificar nada sin el test de revalidación previo** — el score base es correcto
   hasta que se pruebe lo contrario.

2. **Una variable a la vez** — agregar, medir delta OOS, confirmar, luego siguiente.

3. **Threshold mínimo para integrar: ±1.5pp en n≥500** — debajo de eso es ruido.

4. **Shape context se computa fuera del scanner** — pasando `rsi15m` y `sig.m1Idx`
   directamente. No meterlo en `scanSignals()` (O(n²) por señal).
