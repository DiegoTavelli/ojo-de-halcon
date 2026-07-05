# Backtesting Matrix — Framework de Pruebas IC Matrix

## Fundamento teórico — leer primero

Antes de diseñar un test o interpretar resultados, entender la base intelectual del sistema:

| Documento | Contenido |
|---|---|
| [Elder Triple Screen aplicado](../../docs/arquitectura/ic-matrix/teoria/elder-triple-screen-aplicado.md) | S1/S2/S3 — implementación actual + S1 scoring + S2 scoring validados jul-2026 |
| [Variables por capa](../../docs/arquitectura/ic-matrix/teoria/variables-por-capa.md) | Lista completa S1/S2/S3 — implementado, scoring validado, pendientes |
| [Clasificador de régimen](../../docs/arquitectura/ic-matrix/teoria/regime-classifier.md) | CI + ADX + Cardwell range rules |
| [Force Index](../../docs/arquitectura/ic-matrix/teoria/indicadores/force-index.md) | S2 Elder real — pendiente de integrar |
| [MESA-S2-FS1H](MESA-S2-FS1H.md) | ⭐ Mesa de trabajo activa — h82→h138 — estado al 2026-07-04 |
| [AUDITORÍA GATES](AUDITORIA-GATES-PRODUCCION-VS-FRAMEWORK.md) | Delta producción vs framework, sección 14 = IC_TABLES gap |
| ⚠️ [INTEGRIDAD DE DATOS](INTEGRIDAD-DATOS.md) | **Leer antes de escribir cualquier test.** Reglas de causalidad, checklist anti-sesgo, historial de sesgos detectados |

---

## Dónde vive todo

```
scripts/backtesting-matrix/
├── framework/          ← BASE SÓLIDA — NO MODIFICAR
│   ├── data/
│   │   ├── fetcher.ts           → descarga klines de Binance, con caché local en .cache/
│   │   └── context-builder.ts   → construye mapas 4h y 1h con S1, RSI, MACD, ATR
│   ├── indicators/
│   │   └── index.ts             → calcWilderRsi, calcBB, calcATR, calcForceIndex, calcStochastic,
│   │                               freshGateOk, detectFailureSwing, calcChoppiness, calcAdx
│   ├── engine/
│   │   ├── signal-scanner.ts    → detecta señales M1/L1 con flags de filtro calculados
│   │   ├── feature-extractor.ts → extrae features LEADING del pico M1 (rsiSlope, wick, vol, etc.)
│   │   ├── trade-simulator.ts   → simula SL/TP ATR-dinámico con MAX_BARS=192
│   │   ├── m1m2-simulator.ts    → simulación con confirmación M2 (experimental)
│   │   └── stats.ts             → analyzeBuckets, correlation, printBucketTable
│   └── template/
│       └── backtest-runner.ts   → LayerConfig + runBacktest() + quickStats()
└── tests/              ← AQUÍ VAN NUESTROS EXPERIMENTOS
    ├── ic-matrix-feature-research.ts   ← test principal: features + Lupa v1/v2/v3
    ├── ic-matrix-m1m2-analysis.ts      ← análisis de confirmación M2
    ├── ic-matrix-m1-traceability.ts    ← trazabilidad de señales individuales
    ├── ic-matrix-lupav3-noh3.ts        ← validación lupa v3 sin filtro H3
    └── ic-matrix-exhaustion-m1-55.ts  ← [ACTUAL] exhaustion quality a RSI 55-59
```

---

## Principio fundamental: qué se toca y qué no

**La base sólida (`framework/`) nunca se modifica en un experimento.**
Si hay que cambiar algo del framework, es una decisión de arquitectura separada,
con su propio backtest de validación cruzada.

**Los tests (`tests/`) son los únicos archivos que cambian.**
Cada test es un archivo independiente. Puede usar el framework de dos formas:

### Forma 1 — Usar el template (tests estándar)

```typescript
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';

const result = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
  ...LAYERS_ALL,
  scoreMin: 4,
  captureFeatures: true,
});
```

El template aplica las capas configuradas en `LayerConfig`. El scanner usa threshold 60/40 por defecto.

### Forma 2 — Llamar al scanner directamente (tests experimentales)

Cuando se quieren probar parámetros que el template no expone (ej: threshold M1 distinto):

```typescript
import { scanSignals } from '../framework/engine/signal-scanner';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { simulateTrade } from '../framework/engine/trade-simulator';

// El scanner acepta thresholdShort / thresholdLong como opciones
const signals = scanSignals(bars15m, map4h, map1h, {
  thresholdShort: 55,   // <-- experimento: bajar de 60 a 55
  from: FROM_OOS,
  to: TO_OOS,
});

// Aplicar filtros manualmente
const filtered = signals.filter(s => s.c0Ok && s.fgOk);

// Extraer features y simular
for (const sig of filtered) {
  const sim = simulateTrade(sig, bars15m);
  const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h, bars4hTs);
  // ...analizar
}
```

---

## Cómo correr un test

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-feature-research.ts

# Variables de entorno disponibles:
RESEARCH_SYMBOLS=SOLUSDT,LINKUSDT,ATOMUSDT  # símbolos a analizar
VERBOSE=1                                    # output detallado por bucket
```

---

## Cómo interpretar resultados

### WR (Win Rate)
- **Baseline productivo**: WR ≈ 87% (OOS, C0 + FG + RSI≥65 + score≥4)
- **Umbral de viabilidad**: WR > 80% con N≥30 en OOS
- **Señal de overfitting**: ΔWR(OOS - IS) > -5pp

### Correlación con outcome
- Correlación de Pearson entre feature numérico y resultado binario (1=TP, 0=SL)
- `+0.1` = feature ligeramente predictivo en la dirección correcta
- `+0.2` = feature robusto (raro en trading)
- Signo negativo = feature correlacionado con pérdidas (considerar invertir o excluir)

### Lupa Score breakdown
El feature-extractor calcula tres versiones del score Lupa:
- **v1** (productivo, 0-8): rsiHeight + peakCount + timing
- **v2** (0-12): v1 + slopeScore + wickScore + rsi4hScore
- **v3** (0-14): v2 con wick boosted + macdComboA + peakFlipPenalty

---

## Features ya disponibles en el framework

Todos estos se calculan en `feature-extractor.ts` y están disponibles en cualquier test:

| Feature | Qué mide | Relevancia para M1 55-59 |
|---|---|---|
| `rsiPeak` | Nivel RSI en el pico M1 | Directo — es el threshold que queremos bajar |
| `rsiSlope3` | Velocidad de subida (RSI[i] - RSI[i-3]) / 3 | RSI rápido al pico = impulso más limpio |
| `rsiSlope5` | Velocidad de subida (RSI[i] - RSI[i-5]) / 5 | Versión más suavizada |
| `rsiDwellBars` | Velas consecutivas en zona ≥60 antes de caer | Poco dwell = reversión rápida = exhaustion |
| `rsiDivGap` | Gap RSI entre pico actual y pico previo | >0 = divergencia bajista (Cardwell) |
| `failureSwingPhase` | Fase del FS de Wilder (0-4) | 4=CONFIRMED es la señal más limpia |
| `volRatioM1` | Vol vela M1 / avg vol 20 barras | Control (ya validado como errático) |
| `wickRatio` | Mecha superior / rango total | Mecha grande = rechazo en precio |
| `rsi4hDirectional` | RSI 4h normalizado por dirección | >65 = condición extrema favorable |
| `macdComboA` | slope4h<0 AND slope1h<0 | Momentum cediendo en ambos TF |
| `lupaScoreV3` | Score mejorado (0-14) | Candidato a reemplazar v1 en producción |

---

## Reglas del proceso de pruebas

1. **Un test = un archivo nuevo en `tests/`** — nunca pisar el anterior
2. **El framework no se modifica** — si falta una feature, se agrega al extractor en una sesión separada con su propia validación
3. **OOS siempre separado del IS** — los parámetros se evalúan en datos que no se usaron para diseñarlos
4. **N mínimo**: 30 trades resueltos en OOS para considerar un resultado estadísticamente relevante
5. **Documentar el resultado en el mismo test** (header + comentario al final) antes de pasar al siguiente

---

## Tests activos — estado al 2026-07-01

| Test | Pregunta | Estado |
|---|---|---|
| `ic-matrix-feature-research.ts` | ¿Qué features predicen el outcome? ¿Lupa v3 supera v1? | Validado OOS |
| `ic-matrix-lupav3-noh3.ts` | ¿Lupa v3 sin filtro H3 mejora N sin perder WR? | Pendiente resultado |
| `ic-matrix-exhaustion-m1-55.ts` | ¿RSI 55-59 + velocity/depth → agotamiento válido? | **CERRADO — umbral 60/40 confirmado** |
| `ic-matrix-btc-context-guard.ts` | ¿Vetar señales con BTC FS contrario tiene edge? | **CERRADO — veto invertido** |
| `test-profit/h97-elder-ema4h-gate.ts` | ¿Precio cerca del EMA 4h (+1%) mejora WR? | CERRADO — +3.4pp OOS SHORT, validado |
| `test-profit/h98-regime-table-builder.ts` | Capturar todas variables S1/S2/S3 + simular 1m, construir tabla de régimen | **CERRADO — 2.910 trades SOL. LATERAL=-12pp, GRIS_CLEAN=+8pp** |
| `test-profit/h99-sltp-sweep.ts` | ¿Qué ATR_MULT×RR maximiza EV en los mejores regímenes? | **CERRADO — GRIS_CLEAN+peakCount≥3: EV=0.810 con RR=3.0** |
| `test-profit/h100-multi-symbol.ts` | ¿GRIS_CLEAN es universal cross-símbolo? | **CERRADO — 2/5 símbolos. NO UNIVERSAL. Ver sección 13.** |
| `test-profit/h101-extended-multi-symbol.ts` | ¿TSA (Pearson) + TSI (Blau) discriminan outcome 1H? | **CERRADO — TSI>+25 = +3.5pp OOS pero en baseline contaminado (41% WR). Ver sección 17-18.** |
| `test-profit/h102-full-matrix.ts` | Matriz completa variables S1+S2+S3 sobre filtros de producción (M1A≥4, CIMA≥3) | **CERRADO — CIMA baseline OOS: 50.6% EV=+0.012. M1A: 46.0% EV=-0.079. Top combos 77-85% WR. Ver sección 20.** |
| `test-profit/h103-sltp-lock-sweep.ts` | 7 ATR × 6 RR × 2 mechs (con/sin LOCK 60%→BE). EV = WR_TP×RR - WR_SL | **CERRADO — CIMA Config A: ATR=0.20 RR=2.0 LOCK→EV=+0.148. Config B: ATR=0.30 RR=1.5 LOCK→EV=+0.078. Ver sección 22.** |
| `test-profit/h104-lock-configs.ts` | 5 escenarios LOCK (Loss Guard / BE 30% / PL 70%→60% / A+B+C) × 4 ATR/RR × CIMA+M1A | **CERRADO — Loss Guard destruye CIMA (80%+ trades terminan en LG). BASELINE domina. Ver sección 23.** |

## Resultados clave — estado del conocimiento 2026-07-01

Ver documentos detallados:
- [MESA-DE-TRABAJO-2026-06-30.md](MESA-DE-TRABAJO-2026-06-30.md) — estado completo, secciones 1-23
- [h98-resultados-solusdt.md](h98-resultados-solusdt.md) — tabla de régimen SOL completa
- [teoria/README.md](../../docs/arquitectura/ic-matrix/teoria/README.md) — fundamento Elder/Cardwell/Wilder

**Estado del framework al 2026-07-01:**
- `framework/indicators/index.ts` — `calcTsa()` y `calcTsiBlau()` implementados
- `framework/data/context-builder.ts` — `BarContext1h` tiene 6 campos nuevos (tsa, tsaSlope, tsi, tsiSignal, tsiAboveSignal, tsiSlope)

**Hallazgos consolidados h102-h104:**
- CIMA y M1A son estrategias distintas — parámetros óptimos incompatibles, no testear juntas
- **CIMA**: EV>0 sin filtros extra. Plateau amplio de combinaciones ATR×RR rentables.
- **M1A**: EV negativo sin filtros de contexto. Necesita `ema4hDist=0.5-1% + s1_1h=BEAR` (h102).
- **LOCK 60%→BE (h103)**: el mejor mecanismo de exit dinámico. Suma +0.07 EV vs no-lock en CIMA.
- **Loss Guard (A, h104)**: contraproducente. CIMA oscila 30%+ antes de resolver al TP → guard cancela buenos trades.
- **Producción CIMA recomendada**: Config B (ATR=0.30, RR=1.5, LOCK=60%→BE) → EV=+0.086, gap=-0.011
