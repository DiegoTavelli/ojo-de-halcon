# IC Matrix — Arquitectura Completa (Junio 2026)

> Estado del modelo a 2026-06-27.
> Este documento integra la arquitectura productiva con el modelo de backtesting validado.
> Referencia anterior: `docs/arquitectura/ic-matrix/arquitectura-real-2026-06.md` (arquitectura productiva, sin cambios de modelo).

---

## El sistema en una imagen

```
Scanner 1h (ic-matrix.service.ts)  — corre a HH:00:30 ART
   │  para cada símbolo: S1 4h + S2 (CI/ADX 1h) + RSI 1h → IC_TABLES
   │  si matchea → IcSignal → EntryExecutor
   │
   └── EntryExecutor (entry-executor.service.ts)
         abre ventana, persiste en pending.json, timeout 12h
         │
         └── FailureSwing (failure-swing-entry.service.ts)
               poll cada 60s en velas 15m
               detecta M1A o CIMA → evalúa gate → activa Trigger 1m
               │
               └── Trigger 1m (ic-matrix-trigger.service.ts)
                     poll cada 1s | Block A (Lupa) + Block B (OB/vol/CLV) ≥ 5
                     → EntryReadySignal → Executor → orden Binance
```

---

## Dos mecanismos de detección: M1A y CIMA

Ambos corren en FailureSwing. El scanner produce señales para los dos en paralelo.

### M1A — Agotamiento en zona extrema

```
Condición:  RSI 15m ≥ 60 (SHORT) | ≤ 40 (LONG)
            + caída ≥ 5pp desde el pico

Dos formas de detectar la caída:
  VAV:    drop en 1 sola vela 15m
  ANCHOR: drop acumulado en ≤ 2 velas adicionales tras el pico (anchorFired=true)
```

**Gate productivo (nuevo — validado OOS):**

El ANCHOR es el discriminador estructural. Separa señal de ruido:

| tipo | WR | n (16 sym OOS) | delta |
|---|---|---|---|
| ANCHOR | **69.7%** | 36884 | +14pp vs base |
| VAV | 47.8% | 64773 | −8pp vs base |

El VAV captura spikes de liquidez. El ANCHOR captura el agotamiento gradual real.
En cripto los picos rara vez colapsan en una sola vela de 15m — el ANCHOR es la
reinterpretación cripto del failure swing de Wilder.

**Tiers por rsi1hNorm** (norm = rsi1h para SHORT, 100−rsi1h para LONG):

| tier | gate | WR | n | capitalRatio |
|---|---|---|---|---|
| 1 | ANCHOR + rsi1h≤45 | 74.2% | 1089 | 1.00 |
| 2 | ANCHOR + rsi1h 45-50 | 71.5% | 2750 | 0.85 |
| 3 | ANCHOR + rsi1h 50-55 | 69.3% | 5972 | 0.70 |
| 4 | ANCHOR + rsi1h >55 | 69.4% | 27073 | 0.55 |
| VAV rescate | VAV + rsi1h≤40 | 59.7% | 501 | 0.50 |
| DISCARD | VAV + rsi1h>40 | 47.8% | — | 0.00 |

El rsi1hNorm diferencia los tiers premium (1-2) pero Tier 3 y 4 convergen (~69%).
**El ANCHOR solo ya da el 69.7% de base** — el rsi1h es refinamiento, no el discriminador principal.

**Por símbolo y dirección:** modelo universal, sin configuración por símbolo.
ANCHOR supera VAV en los 16 símbolos sin excepción (+18 a +26pp).
SHORT y LONG son simétricos (+14pp en ambas direcciones).
XRP y ARB tienen leve asimetría SHORT>LONG (+5pp) — anotado, no requiere acción.

---

### CIMA — Continuación en zona media

```
Condición:  RSI 15m ∈ [48, 62) (SHORT) | (38, 52] (LONG)
            + S1 4h === BEAR (SHORT) | BULL (LONG)   ← stale ok
            + caída ≥ 5pp desde el pico (VAV o ANCHOR)
```

**Gate productivo: Score V2 ≥ 3**

```
rsi1hNorm ≤40 → +3 | ≤45 → +2 | ≤50 → +1 | >50 → 0
effectiveDrop ≥8pp → +1
shape1h W_BOTTOM        → +1   (1h consolidando)
shape1h FAILURE_SWING   → +1   (agotamiento real en 1h)
shape1h ASCENDING_VALS  → −1   (1h alcista — en contra)
shape1h V_BOTTOM        → −1   (1h en recuperación)
shape1h DESCENDING_PEAKS→ −1   (1h distribución activa)
shape15m V_BOTTOM       → −1   (pico 15m débil)
```

| gate | WR | n | delta vs base 61.5% |
|---|---|---|---|
| sin gate | 61.5% | 36440 | — |
| **≥ 3** | **67.5%** | **17013** | **+5.9pp** |
| ≥ 4 | 72.0% | 7547 | +10.4pp |
| ≥ 5 | 77.3% | 1740 | +15.8pp |
| < 3 (descartadas) | 56.3% | 19427 | −5.2pp |

Score V2 vs V1: recupera 2037 señales buenas que V1 descartaba (WR 66.9%), elimina 1410 malas que V1 dejaba pasar (WR 56.8%).

---

## Baseline oficial del modelo combinado

```
IC MATRIX — BASELINE OOS 2024-06-01 → 2026-06-27
16 símbolos

M1A (ANCHOR Tier 1-4):   WR 69.7%   n=36884
CIMA (score V2 ≥ 3):     WR 67.5%   n=17013
────────────────────────────────────────────
COMBINADO:                WR 69.0%   n=53897   SL 31.0%
```

Test canónico: `scripts/backtesting-matrix/tests/modelo-final-baseline.ts`

---

## Framework de backtesting — mapa de archivos

```
scripts/backtesting-matrix/
├── framework/
│   ├── data/
│   │   ├── fetcher.ts              ← fetchCandles() con caché local
│   │   └── context-builder.ts      ← build4hContextMap, build1hContextMap, lookup4h/1h
│   ├── engine/
│   │   ├── signal-scanner.ts       ← ⭐ scanSignals() — replica producción exacta
│   │   │                              produce RawSignal con anchorFired, mechanism, ctx1h
│   │   ├── drop-anchor.ts          ← evalDropAnchor() — lógica acumulación ≤2 velas
│   │   ├── trade-simulator.ts      ← simulateTrade() — simula TP/SL sobre velas reales
│   │   ├── gates.ts                ← ⭐ evaluateM1A(), evaluateCIMA() — gate oficial
│   │   ├── apex-zone-lupa.ts       ← computeZoneLupa() — Score V2 CIMA
│   │   ├── feature-extractor.ts    ← extractFeatures() — lupaScoreV3, wickRatio, etc.
│   │   ├── smc-engine.ts           ← calcSmc() — usado por tests de diagnóstico
│   │   ├── m1m2-simulator.ts       ← simulateM1M2() — análisis de secuencias M1→M2
│   │   ├── partial-exit-simulator.ts ← simulatePartialExit() — experimentos de salida
│   │   └── stats.ts                ← utilidades estadísticas
│   └── indicators/
│       ├── index.ts                ← calcWilderRsi, calcBB, freshGateOk, etc.
│       └── rsi-shape/
│           ├── precompute.ts       ← buildShapeIndex() O(k) — índice de formas RSI
│           ├── shape-classifier.ts ← ShapeType: W_BOTTOM, FAILURE_SWING, etc.
│           └── trajectory.ts       ← Trajectory: FROM_ABOVE, FROM_BELOW, NEUTRAL
└── tests/
    ├── modelo-final-baseline.ts    ← ⭐ TEST CANÓNICO — corre aquí para validar
    ├── m1a-anchor-cross.ts         ← cross ANCHOR × lupaV3 × rsi1hNorm
    ├── m1a-anchor-by-side.ts       ← SHORT vs LONG × ANCHOR/VAV
    ├── m1a-by-symbol.ts            ← breakdown por símbolo
    ├── m1a-gate-matrix.ts          ← lupaV3 × rsi1hNorm (histórico)
    ├── m1a-layers-deep.ts          ← descubrimiento VAV vs ANCHOR (histórico)
    ├── cima-score-v2.ts            ← validación Score V2 CIMA
    ├── s2-filter-matrix.ts         ← shape1h discovery (histórico)
    └── [otros tests de diagnóstico y experimentos]
```

**Regla:** para validar el modelo correr `modelo-final-baseline.ts`.
Para explorar hipótesis nuevas, crear un archivo nuevo en `tests/` — nunca modificar el baseline.

---

## Qué NO está en el framework

Los siguientes mecanismos fueron investigados y descartados. El código fue eliminado del framework.
Los resultados de backtesting quedan en los docs como referencia histórica.

| mecanismo | motivo de descarte |
|---|---|
| APEX-DOUBLE | WR 43-51% — no supera M1A ANCHOR |
| CASCADE | WR similar a base — DESCENDING_PEAKS_1h ya está capturado en CIMA Score V2 |
| CARDWELL | WR 50-52% — requiere divergencia precio+RSI demasiado estricta |

---

## Pendientes de integración en producción

- [ ] **M1A gate:** reemplazar `lupaV3 ≥ 7` en `failure-swing-entry.service.ts` por `anchorFired === true`
- [ ] **M1A tiers:** calcular `rsi1hNorm` en el executor (ctx1h.rsi ya está disponible) → pasar tier al Trigger
- [ ] **CIMA Score V2:** integrar `computeZoneLupa` con `buildShapeIndex` en el motor productivo
- [ ] **capitalRatio por tier:** implementar en `ic-matrix.config.ts` o `matrix-params.json`
- [ ] **Log anchorFired:** agregar al MatrixHistoryRecord para monitoreo post-producción
- [ ] **XRP/ARB LONG:** considerar capitalRatio 0.85× en LONG cuando se implemente sizing

---

## Cómo correr el baseline

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/modelo-final-baseline.ts
```

Resultado esperado:
```
COMBINADO:  WR 69.0%  n=53897  SL 31.0%
M1A ANCHOR: WR 69.7%  n=36884
CIMA ≥3:    WR 67.5%  n=17013
```

---

*Última actualización: 2026-06-27*
*Basado en: 101657 señales M1A + 36440 señales CIMA | OOS 2024-06-01 → 2026-06*
