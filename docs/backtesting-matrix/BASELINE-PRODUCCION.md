# Baseline de Producción — Referencia Obligatoria

**Última actualización:** 2026-06-08

## ⚠️ Leer antes de crear cualquier test de backtesting

El motor en producción usa **Lupa v3**. El backtesting framework tiene dos sistemas de score.
Siempre usar el correcto para que los resultados sean comparables a producción.

---

## Versiones del score Lupa

### Lupa v1 — OBSOLETO para tests nuevos
- **Score:** 0–6 pts (rsiHeight 0-3 + peakCount 0-2 + timing 0-1)
- **Threshold:** ≥4 para entrar
- **Dónde aparece:** `sig.score` en `signal-scanner.ts`, `lupaScoreV1` en `feature-extractor.ts`
- **Estado:** no refleja producción desde el 2026-06-06

### Lupa v3 — PRODUCCIÓN ACTUAL
- **Score:** −1 a 13 pts
  - rsiHeight     0–3 pts  (≥65→+1, ≥70→+2, ≥75→+3)
  - peakCount     0–2 pts  (≥1→+1, ≥2→+2)
  - timing        0–1 pt   (hInWindow ≤1)
  - slopeScore    0–2 pts  (rsiSlope3>4→+2, >2→+1)
  - wickScoreV3   0/1/3    (<0.20→+3, <0.35→+1)
  - rsi4hScore    0–1 pt   (rsi4hDirectional ≥65)
  - macdComboA    0–1 pt   (slope4h<0 AND slope1h<0)
  - peakFlipPenalty 0/−1   (peakCount≥4 AND barsSince4h>8)
- **Threshold:** ≥7 para entrar (`enterOnM1=true`)
- **Dónde calcularlo:** `features.lupaScoreV3` via `extractFeatures()` en `feature-extractor.ts`
- **Estado:** ✅ producción activa desde commit `05a3e46` (2026-06-06)

---

## Cómo usar v3 en un test nuevo

```typescript
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { BarContext4h } from '../framework/data/context-builder';

// Preparar arrays auxiliares necesarios por extractFeatures
const closes15m  = bars15m.map(b => b.c);
const rsi15m     = calcWilderRsi(closes15m);
const bb15m      = calcBB(closes15m);
const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
const atrRatio4h = calcAtrRatio(atr4hArr);
const bars4hTs   = bars4h.map(b => b.ts);
const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

// En el loop de señales — reemplazar sig.score con lupaScoreV3:
const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
if (!features) continue;

const lupaV3 = features.lupaScoreV3;  // ← score real de producción
const passesProduction = lupaV3 >= 7;  // ← threshold real de producción
```

---

## Historia del cambio

| Fecha | Commit | Cambio |
|---|---|---|
| 2026-06-06 17:04 | `41c26e1` | Framework backtesting creado con Lupa v1 (score≥4) |
| 2026-06-06 18:00 | `05a3e46` | Motor actualizado a Lupa v3 (score≥7) — **producción cambia aquí** |
| 2026-06-06 19:39 | `85ee5fc` | Test `ic-matrix-lupav3-noh3.ts` creado usando `lupaScoreV3` correctamente |
| 2026-06-08 | sesión | Experimentos 1A corridos contra v1 — **resultados válidos pero sobre universo incorrecto** |

---

## Experimentos afectados por el desajuste

Los siguientes tests de la sesión 2026-06-08 usaron `sig.score ≥ 4` (v1) en lugar de `lupaScoreV3 ≥ 7`:
- `ic-matrix-grpc-anatomy.ts`
- `ic-matrix-rsi1h-split.ts`
- `ic-matrix-rsi1h-adjustments.ts`
- `ic-matrix-1a-temporal-split.ts`
- `ic-matrix-1a-live-rsi56.ts`

Los hallazgos conceptuales son válidos (relación RSI 1h → WR, estabilidad temporal).
Los números exactos deben re-validarse contra el universo v3 (ver `ic-matrix-1a-v3.ts`).

---

## Ajuste 1A sobre Lupa v3

El equivalente del Ajuste 1A en v3 es:
- Baseline v3: `lupaScoreV3 ≥ 7`
- 1A sobre v3: `lupaScoreV3 ≥ 7` OR (`lupaScoreV3 === 6` AND `ctx1h.rsi < 55` SHORT / `> 45` LONG)

Test de referencia: `tests/ic-matrix-1a-v3.ts`
