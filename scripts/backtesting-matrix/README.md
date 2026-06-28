# IC Matrix — Framework de Backtesting

> Última actualización: 2026-06-28

Sistema de backtesting para el IC Matrix. Diseñado como réplica analítica del motor NestJS
de producción. No simula ticks de 1 minuto — trabaja en 15m/1h/4h y produce
resultados comparables al comportamiento estructural del sistema.

---

## Estructura

```
backtesting-matrix/
├── framework/              ← BASE INMUTABLE — no modificar en un experimento
│   ├── data/
│   │   ├── fetcher.ts          Descarga velas desde Binance (caché local)
│   │   └── context-builder.ts  Construye contexto 4h y 1h por vela 15m
│   ├── engine/
│   │   ├── signal-scanner.ts   Detecta señales M1A/CIMA en las velas 15m
│   │   ├── trade-simulator.ts  Simula TP/SL desde la señal detectada
│   │   ├── feature-extractor.ts  Features derivadas de la señal (slopes, wicks, etc.)
│   │   ├── gates.ts            ★ GATE DEFINITIVO — único punto de verdad para filtros
│   │   ├── cima-lupa.ts        Score Lupa CIMA V2 (rsi1h + drop + shape)
│   │   └── smc-engine.ts       BOS/CHoCH para gate estructural
│   ├── indicators/             RSI Wilder, BB, ATR, RSI Shape (zigzag + clasificador)
│   └── model/
│       ├── lupa-m1a.ts         Lupa M1A V3 completa (réplica de producción)
│       ├── lupa-cima.ts        Lupa CIMA V1 (legacy) y V2 (producción)
│       └── detector.ts         Clasificador M1A/CIMA con evaluación Lupa completa
├── tests/                  ← experimentos — organizar en subcarpetas temáticas
└── README.md               ← este archivo
```

---

## El gate definitivo

**`framework/engine/gates.ts`** — importar siempre desde aquí, no reimplementar.

```typescript
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';

// M1A — solo necesita la señal
const ev = evaluateM1A(sig);
if (!ev.gate) continue;
// ev.tier: 1 | 2 | 3 | 4 | 'VAV_RESCUE' | 'DISCARD'

// CIMA — necesita ShapeContext (requiere shape index 1h)
const ev = evaluateCIMA(sig, shapeCtx);
if (!ev.gate) continue;
// ev.score, ev.tier: 'PREMIUM' | 'BASE' | 'DISCARD'
```

### Reglas del gate

**M1A:**
| Condición | Resultado | WR base |
|---|---|---|
| `anchorFired === true` | GATE (tiers 1-4 por rsi1hNorm) | ~69.7% |
| `anchorFired === false && rsi1hNorm ≤ 40` | VAV_RESCUE | ~60% |
| resto | DISCARD | — |

Tiers M1A (solo afectan capitalRatio, no vetan):
- Tier 1: rsi1hNorm ≤ 45 → capitalRatio 1.0
- Tier 2: rsi1hNorm 45-50 → capitalRatio 0.85
- Tier 3: rsi1hNorm 50-55 → capitalRatio 0.70
- Tier 4: rsi1hNorm > 55 → capitalRatio 0.55

**CIMA:**
| Score | Resultado | WR base |
|---|---|---|
| ≥ 5 | PREMIUM | ~77% |
| ≥ 4 | PREMIUM | ~72% |
| ≥ 3 | BASE | ~67.5% |
| < 3 | DISCARD | — |

### Baseline oficial (validado 2026-06-27)

```
16 símbolos | OOS 2024-06-01 → hoy | sin look-forward

M1A ANCHOR total:   WR 69.7%  n=36.884
CIMA score≥3:       WR 67.5%  n=17.013
Combinado:          WR 69.0%  n=53.897
```

Referencia: `tests/model-baseline/modelo-final-baseline.ts`

### Gap vs producción (WR ~88%)

El framework no incluye:
- H3 gate (hora en ventana 4h)
- FreshGate (RSI 1m fresco)
- Precisión de entrada 1m (framework entra al cierre de la vela 15m post-señal)

Esa diferencia es estructural y aceptada. El framework da el análisis de señales,
producción agrega los filtros de microestructura y timing exacto.

---

## Cómo crear un test nuevo

### Regla de organización

Los tests van en **subcarpetas temáticas** dentro de `tests/`. Nunca sueltos en la raíz de `tests/`.

```
tests/
├── model-baseline/         ← baseline oficial — no modificar
│   └── modelo-final-baseline.ts
├── vav-vs-anchor/          ← ejemplo de subcarpeta temática
│   └── vav-anchor-breakdown.ts
├── trigger-windows/        ← análisis de ventanas c1/c2/c3
│   ├── trigger-1m-proxy.ts
│   └── chain-window-analysis.ts
└── ...
```

### Template mínimo

```typescript
/**
 * tests/<tema>/<nombre>.ts
 *
 * [Descripción clara del objetivo del test]
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/<tema>/<nombre>.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A }                          from '../../framework/engine/gates';
// Para CIMA: import { evaluateCIMA } from '../../framework/engine/gates';
// Para shape 1h: import { buildShapeIndex } from '../../framework/indicators/rsi-shape/precompute';

const SYMBOLS = [/* los 49 productivos o subset */];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;  // warmup RSI

async function main() {
  for (const sym of SYMBOLS) {
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) continue;

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);

    for (const sig of scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, anchorCap: 2 })) {
      const ev = evaluateM1A(sig);
      if (!ev.gate) continue;

      const { result } = simulateTrade(sig, b15m);
      // ... acumular en buckets
    }
  }
  // ... imprimir resultados
}

main().catch(console.error);
```

### Reglas

1. **El framework no se toca.** Si falta algo en el framework, reportar antes de agregar.
2. **Un archivo por experimento.** No agregar variantes en el mismo archivo.
3. **Imports relativos desde la subcarpeta** (`../../framework/...`).
4. **Gate siempre desde `gates.ts`** — no reimplementar umbrales ni lógica de Lupa.
5. **`anchorCap: 2`** en `scanSignals` salvo que el test evalúe el cap explícitamente.

---

## Universo de símbolos productivos (49)

```typescript
const SYMBOLS_49 = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];
```

Subset de desarrollo (16 — más rápido, suficiente para exploración):
```typescript
const SYMBOLS_16 = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
```
