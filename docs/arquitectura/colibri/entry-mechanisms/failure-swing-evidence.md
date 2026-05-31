# Failure Swing Evidence Bundle

> Implementado: 2026-05-31
> Motivación: la evidencia del peak1 no debe perderse cuando M1 no entra.
> Viaja a M2 y M3 y ajusta sus umbrales de confirmación.

---

## El problema que resuelve

Antes del evidence bundle, cada mecanismo era evaluado de forma independiente:

```
M1 bloqueado (OB=3.12 en peak1) → requirePeak2=true
    ↓
M2 evalúa peak2... sin saber que el OB era 3.12 en peak1
M3 evalúa LPSY...  sin saber que el peak1 fue débil o fuerte
```

La evidencia del peak1 — cuán fuerte fue el evento original, qué dijo el libro,
cuál era el contexto HTF — no viajaba a los mecanismos siguientes.

**La consecuencia:** M2 y M3 aplicaban el mismo umbral de confirmación
independientemente de si el peak1 fue cleaner que un setup de libro o dudoso.

**La solución:** un bundle que acumula evidencia progresivamente y ajusta
los umbrales de M2 (worker) y M3 (LPSY) en función de lo que ya se sabe.

---

## Arquitectura del bundle

```
Archivos:
  entry-filters/failure-swing-evidence.types.ts  ← tipos
  entry-filters/failure-swing-evidence.ts         ← builder + calculateConfidence

Flujo:
  rsi-pattern.filter.ts
      │
      ├─ peak1Quality evaluado → guarda Peak1ContextCache en JSON
      │
      ├─ buildEvidenceBundle() → FailureSwingEvidenceBundle
      │      ├─ Peak1Snapshot   (datos del evento peak1 — desde caché persistida)
      │      ├─ PivotSnapshot   (profundidad pullback, cruzó bajo 50?)
      │      └─ Peak2Snapshot   (si existe: deltas vs peak1)
      │
      └─ calculateConfidence() → FailureSwingConfidence
             ├─ score 0–10
             ├─ breakdown (por componente)
             └─ thresholds
                    ├─ workerMinConfirmations (1/2/3) → colibri.service.ts
                    └─ lpsyMinAxes (2/3)              → evaluateLpsy()
```

---

## Peak1ContextCache — persistencia cross-restart

El OB al momento del peak1 es el dato más valioso para calcular `obDelta`.
Problema: `ctx.obRatio` en ticks posteriores (peak2, CONFIRMED) ya es el OB actual,
no el OB cuando se formó el pico original.

**Solución:** guardar un JSON cuando peak1 se detecta por primera vez.

```
Directorio: scripts/motor/data/live-operations/colibri/peak1-context/
Archivo:    NEARUSDT-SHORT.json
Contenido:  { rsiPeak1, obRatio, volRatio, clv, priceHigh, htf4hBias, rsi1h, ts }
```

**Lógica de actualización:**
- Si `|cached.rsiPeak1 - swing.extremum1| > 0.5` → nuevo peak1 detectado → actualizar
- Si `swing.phase === 'NONE'` → cycle terminado → eliminar archivo
- Al reiniciar el motor → `loadPeak1ContextCache()` lee todos los JSON existentes

Esto resuelve el problema de que `obDelta` era siempre 0 (ambos lados usaban
`ctx.obRatio` del mismo tick). Ahora:

```
obDelta = peak1.obRatio (guardado al momento del pico) - peak2.obRatio (OB actual)
```

---

## Confidence Score — cómo se calcula (0–10)

El score acumula evidencia de cinco componentes:

| Componente | Máx | Condición |
|---|---|---|
| peak1Quality | 3 | Score del peak1-quality.evaluator (0–3) |
| pivotDepth | 2 | +1 si drop ≥7pts · +1 si pivot cruzó bajo 50 |
| lowerHighMargin | 2 | +1 si peak2 ≥3pts bajo peak1 · +2 si ≥6pts |
| obFlip | 2 | +1 si obDelta>0.5 · +2 si obDelta>1.5 |
| volumeDivergence | 1 | +1 si vol cayó >0.3x en el retest |

**Máximos por path:**
- M1 (sin peak2): solo peak1Quality + pivotDepth = máx **5**
- M2 (con peak2): todos los componentes = máx **10**
- M3 (sin peak2): igual que M1 = máx **5**

### Thresholds de umbrales

```
workerMinConfirmations (M2):
  score ≥ 7 → 1/4 snapshots (alta confianza previa, worker confirma rápido)
  score 4–6 → 2/4 snapshots (estándar)
  score < 4 → 3/4 snapshots (peak débil, compensar con más confirmación)

lpsyMinAxes (M3):
  score ≥ 7 → 2/3 ejes   ← nunca alcanzable en M3 (max=5), ver Gate Q
  score < 7 → 3/3 ejes   ← siempre activo en M3 sin peak2

  Nota: en M3 path, lpsyMinAxes del confidence es siempre 3/3.
  Gate Q (peak1QualityScore < 1) lo complementa permitiendo 2/3 cuando
  peak1 fue fuerte (score ≥ 1) y el patrón no es stale.
```

---

## obDelta — el dato más valioso

Si el OB pasó de 3.12 en peak1 a 0.70 en peak2:

```
obDelta = 3.12 - 0.70 = +2.42
```

Eso significa que los compradores que dominaban el libro al momento del techo
**se fueron** antes del segundo pico. La distribución fue real — el libro lo confirma.

Por el contrario, si OB pasó de 1.1 a 0.9 (`obDelta = +0.2`): movimiento marginal,
el libro apenas cambió, la señal es más débil.

**Este delta es más informativo que cualquier valor absoluto de OB.**

---

## Evidence line en logs de PASS

Cuando un trade entra (PASS), el log incluye una línea de evidence:

```
evidence p1q=2 pivot_depth=8.3↓50 margin=4.1pts ob_delta=+2.42 vol_div=0.41
  → conf=7/10 [worker≥1 lpsy≥2]
```

Campos:
- `p1q=2` — peak1Quality score
- `pivot_depth=8.3↓50` — profundidad del pullback; `↓50` = cruzó bajo 50
- `margin=4.1pts` — lower high: peak2 quedó 4.1pts debajo de peak1
- `ob_delta=+2.42` — OB se hizo más bajista entre peaks (compradores salieron)
- `vol_div=0.41` — vol cayó 41% en el retest vs peak1 (no demand)
- `conf=7/10` — score acumulado
- `[worker≥1 lpsy≥2]` — umbrales ajustados para este evento

---

## Pendientes de calibración

| Dato | Cómo calibrar | Cuándo |
|---|---|---|
| `workerMinConfirmations` thresholds (4/7) | Correlacionar score con WR real en M2 | 30+ M2 trades |
| `lpsyMinAxes` via confidence | Verificar si score=5 (M3 max) debería dar 2/3 | 15+ M3 trades |
| `obDelta` thresholds (0.5/1.5) | Ver si obDelta bajo predice SL_HIT | 20+ trades con peak2 |
| `volDivergence` threshold (0.3) | Ver si vol_div bajo predice SL_HIT | 20+ trades con peak2 |

---

*Implementado: 2026-05-31*
*Fuentes teóricas: "Sequential Mechanisms for Evidence Acquisition" (BU/Lipman 2023)*
*"VSA signals gain immense significance at structural levels" (AlgoStorm/AlphaExCapital)*
*Ver también: `README.md` | `m1-m3-pivot-validation.md` | `failure-swing-evidence.types.ts`*
