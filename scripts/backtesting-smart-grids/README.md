# Smart Grids — Backtesting Framework

Framework de backtesting para grids inteligentes. **Completamente separado de matrix.**
No toca ningún archivo de `backtesting-matrix/`. Reutiliza indicadores via imports.

## Cómo correr

```bash
cd scripts/backtesting-smart-grids
../motor/node_modules/.bin/ts-node --transpile-only tests/<nombre>.ts
```

## Estructura

```
scripts/backtesting-smart-grids/
├── framework/
│   ├── indicators/
│   │   └── index.ts         ← Re-exports matrix + ADX + CI + GridRegime
│   ├── data/
│   │   └── fetcher.ts       ← Re-export del fetcher de matrix (cache compartido)
│   ├── engine/
│   │   ├── grid-simulator.ts  ← Simulador barra a barra: fill, round-trips, DGT, WEL
│   │   ├── grid-regime.ts     ← Capa 0: ADX+DI+CI+S1 → NEUTRAL/LONG/SHORT/NO_GRID
│   │   └── grid-stats.ts      ← Estadísticas y print de resultados
│   └── strategies/
│       ├── neutral.ts         ← Parámetros para grid NEUTRAL (BB limits, ATR spacing)
│       └── directional.ts     ← Parámetros para LONG/SHORT (WEL conservador, asimétrico)
└── tests/
    └── h-grid-1-dgt-exit-impact.ts  ← Primer backtest: SOL/ADA con y sin DGT
```

## Principio de aislamiento

- `framework/` nunca modifica código de `backtesting-matrix/`
- Los imports son **solo de lectura**: re-exports de indicadores y fetcher
- El cache de datos (`.cache/`) es compartido — si ya descargaste SOL 4h para matrix, aquí lo reutiliza
- Cada estrategia (neutral/long/short) es un archivo separado — fácil de modificar sin afectar las otras

## Tests planificados

| Test | Hipótesis | Estado |
|---|---|---|
| H-Grid-1 | DGT exit reduce drawdown sin sacrificar round-trip profits | ✅ Creado |
| H-Grid-2 | ATR × 0.6 es el spacing óptimo (sensibilidad 0.4–0.8) | ⏳ Pendiente |
| H-Grid-3 | Funding > 0.03% destruye el edge del grid long | ⏳ Pendiente |
| H-Grid-4 | NEUTRAL en LATERAL supera NEUTRAL en GRIS_NOISY | ⏳ Pendiente |

## Relación con el motor productivo

Cuando los backtests validen los parámetros, la implementación irá en:
```
scripts/motor/src/grid/          ← nuevo módulo, no toca ic-matrix/
```
El `GridRegimeService` consumirá los mismos indicadores (ADX, CI, S1) que ya calcula el motor.

---
*Investigación: Diego Tavelli + Claude | 2026-06-11*
