# Backtesting Matrix — Framework de Pruebas IC Matrix

## Dónde vive todo

```
scripts/backtesting-matrix/
├── framework/          ← BASE SÓLIDA — NO MODIFICAR
│   ├── data/
│   │   ├── fetcher.ts           → descarga klines de Binance, con caché local en .cache/
│   │   └── context-builder.ts   → construye mapas 4h y 1h con S1, RSI, MACD, ATR
│   ├── indicators/
│   │   └── index.ts             → calcWilderRsi, calcBB, calcATR, freshGateOk, detectFailureSwing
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

## Tests activos — estado al 2026-06-07

| Test | Pregunta | Estado |
|---|---|---|
| `ic-matrix-feature-research.ts` | ¿Qué features predicen el outcome? ¿Lupa v3 supera v1? | Validado OOS |
| `ic-matrix-lupav3-noh3.ts` | ¿Lupa v3 sin filtro H3 mejora N sin perder WR? | Pendiente resultado |
| `ic-matrix-exhaustion-m1-55.ts` | ¿RSI 55-59 + velocity/depth → agotamiento válido? | **CERRADO — umbral 60/40 confirmado** |
| `ic-matrix-btc-context-guard.ts` | ¿Vetar señales con BTC FS contrario tiene edge? | **CERRADO — veto invertido: BTC FS contrario = mejor WR (84.8%), no peor** |
