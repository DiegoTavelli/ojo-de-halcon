# Experimento: Ajuste 1A — Score Boost por RSI 1h Bajo
**Fecha:** 2026-06-08  
**Autor:** Diego + Claude  
**Tests:** `ic-matrix-grpc-anatomy.ts` · `ic-matrix-rsi1h-split.ts` · `ic-matrix-rsi1h-adjustments.ts` · `ic-matrix-1a-temporal-split.ts` · `ic-matrix-1a-live-rsi56.ts` · `ic-matrix-1a-v3.ts` · `ic-matrix-1a-boost2-v3.ts`  
**OOS:** 2024-06-01 → hoy

---

## Origen del hallazgo

Experimento `live1h-rsi` reveló que el Grupo C (señales sin alineación 1h) tenía WR=76.5% — **mayor** que Grupo A (con alineación 1h, WR=69.2%). Esto motivó investigar qué caracteriza al Grupo C.

## Hallazgo principal

El RSI de la **última vela 1h cerrada** en el momento del M1 tiene una **relación inversa con el WR**. Cuanto más bajo el RSI 1h, mejor el trade.

### Curva RSI 1h → WR (5pp buckets, SHORT+LONG, 15 símbolos)

| rsi1h | WR | N |
|---|---|---|
| 45-49 | 78.3% | 812 |
| 50-54 | 75.9% | 839 |
| 55-59 | 69.9% | 1144 |
| 60-64 | 68.8% | 825 |
| 65-69 | 67.7% | 533 |

### Split acumulado (corte óptimo)

| Umbral | WR(≤) | WR(>) | Δ |
|---|---|---|---|
| ≤50 | 82.7% ±3.9% | 70.4% | +12.3pp |
| ≤55 | 77.4% ±2.0% | 69.2% | +8.2pp |
| ≤60 | 73.2% ±1.4% | 68.6% | +4.7pp |

### Interpretación (Elder Triple Screen)

Para un SHORT en 15m:
- 4h en BEAR (ola bajista) — ya filtrado por C0
- 1h debería estar en **inicio** del pullback alcista (RSI < 55), con recorrido disponible
- Si RSI 1h ≥ 60, el pullback ya está maduro — el recorrido está consumido, menor WR

## Ajuste 1A — definición final (Boost+2)

> Bajar el `enterThreshold` efectivo de 7 a **5** cuando `ctx1h.rsi < 55` (SHORT) o `ctx1h.rsi > 45` (LONG).  
> El umbral de M1 en 15m (RSI ≥60/≤40) y todos los filtros existentes permanecen sin cambio.

En producción: `ctx1h.rsi` = RSI-14 de la última vela 1h cerrada al momento del M1.

Se evaluaron dos variantes (boost+1 = threshold 6, boost+2 = threshold 5). Se implementó boost+2 tras validación.

## Validación sobre Lupa v1 (histórico — universo incorrecto)

Los pasos 1-4 iniciales usaron `sig.score ≥ 4` (Lupa v1) en lugar de `lupaScoreV3 ≥ 7`.
Los hallazgos conceptuales son válidos; los números exactos reflejan el universo v1.

### Paso 1-3 — Resumen sobre v1

| Variante | N | WR | ΔWR |
|---|---|---|---|
| Baseline score≥4 | 11902 | 71.7% ±0.8% | — |
| 1A agregadas (sc3+bajo) | 6397 | 73.4% ±1.1% | +1.7pp |
| Control MID | 3872 | 67.7% | — |

### Paso 4 — RSI-56 live vs ctx1h.rsi

| Grupo | N | WR | Interpretación |
|---|---|---|---|
| AMBOS bajos (coinciden) | 6267 | 72.9% | núcleo sólido |
| SOLO_C (closed sí, live no) | 130 | **96.9%** | live rechazaría erróneamente |
| SOLO_L (live sí, closed no) | 3556 | **60.9%** | live agrega señales débiles |

**Conclusión:** `ctx1h.rsi` (vela cerrada) es más preciso. **Mantener vela cerrada.**

## Validación sobre Lupa v3 (producción) — definitiva

### Baseline v3 (test `ic-matrix-1a-v3.ts`)

| Grupo | N | WR | ΔWR vs base |
|---|---|---|---|
| Baseline (v3 ≥7) | 11152 | 72.0% ±0.8% | — |
| sc6 + rsi1h bajo | 2604 | 75.9% ±1.6% | +4.0pp |
| sc6 + rsi1h alto (control) | 3788 | 66.9% | — |
| sc5 + rsi1h bajo | 2287 | 75.0% ±1.8% | +3.0pp |

**Hallazgo clave:** sc5+bajo ≈ sc6+bajo en WR (75.0% vs 75.9%). Ambos sobre baseline (72.0%). Esto sugiere que rsi1h bajo compensa **2 puntos de score**, no 1.

### Boost+2 validado (test `ic-matrix-1a-boost2-v3.ts`)

Hipótesis: threshold efectivo 5 (no 6) cuando rsi1h bajo.

| Variante | N | WR | ΔWR | ΔN |
|---|---|---|---|---|
| Baseline (v3 ≥7) | 11152 | 72.0% | — | — |
| Boost+1 (v3≥7 \| sc6+bajo) | 13756 | 72.8% | +0.8pp | +2604 |
| **Boost+2 (v3≥7 \| ≥5+bajo)** | **16043** | **73.0%** | **+1.0pp** | **+4891** |

Señales marginales añadidas:
- sc6+bajo: WR=75.9% ±1.6%
- sc5+bajo: WR=75.0% ±1.8%

### Split temporal boost+2 (estabilidad)

| Período | Baseline | sc5+bajo añadidos | Δ H1→H2 |
|---|---|---|---|
| H1 2024-06→2025-06 | WR=72.0% | WR=74.5% | — |
| H2 2025-06→hoy | WR=72.0% | WR=77.1% | +2.6pp ✓ |

Criterios aprobados:
- [✓] WR(sc5+bajo) ≥ baseline−3%
- [✓] WR(sc5+bajo) > WR(sc5+alto) — rsi1h discrimina en score=5
- [✓] N(sc5+bajo) ≥ 200
- [✓] Degradación temporal < 8pp

## Estado de implementación

**✅ Implementado y desplegado en producción** — 2026-06-08

### Archivos modificados

**`scripts/motor/src/ic-matrix/lupa/ic-matrix-lupa.service.ts`**

Añadido `rsi1h?: number` a `LupaInput` y nueva lógica de threshold:

```typescript
// Ajuste 1A boost+2: rsi1h bajo (<55 SHORT / >45 LONG) compensa 2 pts de score.
// Validado OOS 2024-06→hoy, 25 símbolos: sc5+bajo WR=75.0% vs baseline WR=72.0%.
const rsi1hLow =
  input.rsi1h != null
    ? input.direction === 'SHORT'
      ? input.rsi1h < 55
      : input.rsi1h > 45
    : false;
const enterThreshold = hasV3Features ? (rsi1hLow ? 5 : 7) : 4;
```

El `4` es un safety net de backward-compatibility para cuando los features v3 (wickRatio, rsiSlope3, rsi4hDirectional) son todos null (e.g., falla de fetch). En operación normal de producción nunca se alcanza.

**`scripts/motor/src/ic-matrix/entry-executor/failure-swing-entry.service.ts`**

Añadido `rsi1h: state.signal.context.rsi1h` al call de `lupa.evaluate()`:

```typescript
const lupaResult = this.lupa.evaluate({
  rsiPeak: currentRsi,
  direction,
  peakCount,
  hInWindow,
  rsiSlope3,
  wickRatio,
  rsi1h: state.signal.context.rsi1h,  // ← Ajuste 1A
  ...lupaFeatures,
});
```

`state.signal.context.rsi1h` es `IcContext.rsi1h` — RSI-14 de la última vela 1h cerrada en el momento de detección del M1.

## Monitoreo en producción

Primeras 2 semanas: comparar WR de señales `score=5+boost` vs `score≥7` baseline.
Señal de alerta: si WR(score=5+boost) cae por debajo de 65% sostenido en ≥30 trades.
