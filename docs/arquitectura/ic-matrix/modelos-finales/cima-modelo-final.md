# CIMA — Modelo Final
## Estado: Score V2 validado ✅ | Pendiente integrar en producción

> Alias en arquitectura: ZONE (nombre conceptual), CIMA (nombre productivo — no cambia).
> Este documento usa CIMA para mantener coherencia con el código.

---

## Qué es CIMA

CIMA detecta picos RSI en zona media ([48, 62) para SHORT) dentro de un contexto S1 bajista.
Es un mecanismo de **continuación en zona media** — no requiere RSI extremo, sino contexto S1 BEAR confirmado.

```
Condición de detección (producción actual):
  RSI 15m ∈ [48, 62)   (SHORT) | (38, 52]  (LONG)
  + S1 4h === BEAR      (SHORT) | BULL       (LONG)   ← S1 stale ok
  + drop ≥ 5pp desde el pico
  — O — accumulated drop cap=2 velas (anchor)
  + slope gate: rsi1hSlope4h < 0 (SHORT)
  + Gate B: sin OB de demanda a <0.5% del entry
```

Universo OOS validado: **16 símbolos, 2024-06-01 → 2026-06**

---

## Score V1 — Producción actual

```typescript
rsi1hScore   0-3   norm = rsi1h (SHORT) | 100-rsi1h (LONG)
                    ≤40 → +3 | ≤45 → +2 | ≤50 → +1 | >50 → 0

dropScore    0-1   effectiveDrop ≥ 8pp → +1

shape1hMod  -1/0/+1
              W_BOTTOM          → +1
              ASCENDING_VALLEYS → -1
              V_BOTTOM          → -1
              otros             →  0

shape15mMod  0/-1
              V_BOTTOM 15m → -1

Gate actual: score ≥ 3
```

**Resultados V1 (16 símbolos OOS, n=36440 base):**

| gate | WR | delta | n | cov |
|---|---|---|---|---|
| sin filtro | 61.5% | — | 36440 | 100% |
| ≥ 2 | 63.9% | +2.3pp | 26793 | 74% |
| **≥ 3** | **66.6%** | **+5.1pp ◄** | **16386** | **45%** |
| ≥ 4 | 71.2% | +9.6pp ◄ | 6018 | 17% |
| ≥ 5 | 77.9% | +16.4pp ◄ | 1014 | 3% |

---

## Score V2 — Validado en backtesting, pendiente producción

**Cambio respecto a V1:** dos shape1h nuevos descubiertos en la matriz de filtros S2.

```typescript
shape1hMod  -1/0/+1   (V2)
  W_BOTTOM          → +1   (igual que V1)
  ASCENDING_VALLEYS → -1   (igual que V1)
  V_BOTTOM          → -1   (igual que V1)
  FAILURE_SWING     → +1   ← NUEVO  (+6.3pp en 6698 señales)
  DESCENDING_PEAKS  → -1   ← NUEVO  (−6.2pp en 4058 señales)
  otros             →  0
```

**Por qué funciona:**
- `FAILURE_SWING_1h`: la 1h está en estructura de failure swing → la 15m pica en ese contexto de agotamiento → señal de calidad.
- `DESCENDING_PEAKS_1h`: la 1h ya está en distribución activa. Los picos CIMA en ese contexto son rebotes peligrosos dentro de una tendencia bajista ya establecida en 1h → peor WR.

**Resultados V2 (mismos 16 símbolos OOS):**

| gate | WR V1 | WR V2 | delta V1→V2 | n V1 | n V2 | Δn |
|---|---|---|---|---|---|---|
| ≥ 3 | 66.6% | **67.5%** | +0.9pp | 16386 | **17013** | **+627** |
| ≥ 4 | 71.2% | **72.0%** | +0.8pp | 6018 | **7547** | **+1529** |
| ≥ 5 | 77.9% | 77.3% | -0.6pp | 1014 | 1740 | +726 |

**Movimiento de señales con gate ≥3:**

| grupo | n | % del total | WR |
|---|---|---|---|
| Estables DENTRO (V1≥3 y V2≥3) | 14976 | 41.1% | 67.6% |
| Recuperadas (V1<3 pero V2≥3) | 2037 | 5.6% | **66.9%** ← buenas que V1 descartaba |
| Descartadas (V1≥3 pero V2<3) | 1410 | 3.9% | **56.8%** ← malas que V1 dejaba pasar |
| Estables FUERA (V1<3 y V2<3) | 18017 | 49.4% | 56.3% |

El V2 hace exactamente lo que un buen score debe hacer:
recupera señales buenas que el V1 dejaba afuera, y descarta señales malas que el V1 dejaba pasar.

---

## Distribución completa del score V2

| score exacto | n | WR | SL | % total |
|---|---|---|---|---|
| -1 | 467 | 49.7% | 50.3% | 1.3% |
| 0 | 2545 | 51.7% | 48.3% | 7.0% |
| 1 | 6362 | 54.8% | 45.2% | 17.5% |
| 2 | 10053 | 58.8% | 41.2% | 27.6% |
| **3** | **9466** | **63.9%** | **36.0%** | **26.0%** |
| **4** | **5807** | **70.4%** | **29.6%** | **15.9%** |
| **5** | **1740** | **77.3%** | **22.5%** | **4.8%** |

La distribución es monotónica y clara. Scores 3-5 concentran la calidad.

---

## Thresholds recomendados para producción

```
Gate estándar:  score ≥ 3  → WR 67.5%  n=17013  cov=47%
Gate premium:   score ≥ 4  → WR 72.0%  n=7547   cov=21%
Gate señal top: score ≥ 5  → WR 77.3%  n=1740   cov=5%
```

**Recomendación:** usar gate ≥3 en producción con capitalRatio basado en score:
```
score ≥ 5 → capitalRatio 1.0   (señal top)
score = 4 → capitalRatio 0.85
score = 3 → capitalRatio 0.70
```
El capitalRatio diferenciado permite capturar el volumen (cov=47%) sin apostar igual en todas.

---

## Pendientes antes de producción

- [ ] Integrar `shape1h` en `fetchLupaFeatures()` del motor (extender fetch con buildShapeIndex)
- [ ] Reemplazar Lupa CIMA V2 (producción) con score V2 (este documento)
- [ ] Adaptar Block A del Trigger 1m al nuevo rango de score (hoy asume score 0-4, V2 puede llegar a 5)
- [ ] Validar que shape1h FAILURE_SWING se computa correctamente con RSI 1h fresco en cada poll
- [ ] Monitorear 30 primeros trades en producción con score V2 antes de activar capitalRatio diferenciado

---

## Archivos de referencia

```
Backtesting:
  tests/cima-score-v2.ts              ← test que generó estos resultados
  tests/s2-filter-matrix.ts           ← matriz de filtros S2 (shape1h discovery)
  framework/engine/apex-zone-lupa.ts  ← computeZoneLupa() (implementación score V2)
  framework/indicators/rsi-shape/precompute.ts ← buildShapeIndex O(k)

Producción:
  scripts/motor/src/ic-matrix/failure-swing-entry/failure-swing-entry.service.ts
    → función checkSwing() → ruta CIMA → Lupa CIMA V2 (a reemplazar con V2 de este doc)
```

---

*Última actualización: 2026-06-27 — basado en 36440 señales CIMA OOS 16 símbolos*
