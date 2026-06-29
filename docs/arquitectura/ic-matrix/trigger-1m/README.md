# Trigger 1m — Investigación y Resultados

> Carpeta creada 2026-06-28. Contiene toda la investigación del comportamiento del gate
> de confirmación a 1 minuto del IC Matrix.

---

## Qué es el trigger 1m

El Trigger es la Capa 4 del IC Matrix. Recibe el contexto del pico M1 aprobado por Lupa
y opera tick a tick (cada 1s) para decidir el momento exacto de entrada dentro de la
ventana de la vela 15m activa.

La arquitectura completa del trigger está en [`../capa-4-trigger.md`](../capa-4-trigger.md).

---

## Contenido de esta carpeta

| Archivo | Qué contiene |
|---|---|
| [cima-gate.md](cima-gate.md) | Gate de confirmación CIMA: investigación completa, validación 49 símbolos, producción |
| [m1a-gate.md](m1a-gate.md) | Matriz 2D cancelTol × entryBuf para M1A: resultado → producción actual es óptima |
| [cancelacion-adaptativa.md](cancelacion-adaptativa.md) | Propuesta: ATR_RSI como normalizador de cancelTolerance (pendiente de validación) |
| [cancelacion-chop-ratio.md](cancelacion-chop-ratio.md) | Propuesta: chop ratio ATR_1m/ATR_15m como alternativa (pendiente de validación) |

---

## Framework de backtesting

Scripts en `scripts/backtesting-matrix/trigger-1m/`:

```
trigger-1m/
├── framework/
│   ├── trigger-sim.ts      ← simulateTrigger() — núcleo hermético
│   └── sweep-engine.ts     ← runToleranceSweep() — barridos de parámetros
└── tests/
    ├── cima-entry-buffer-sweep.ts   ← 1ª validación: entryBuf óptimo (SOL/PEPE/NEAR)
    ├── cima-gate-universe.ts        ← 2ª tanda: ETH, BNB, ARB, OP, INJ, RUNE, PENDLE, LDO, TIA, STRK
    ├── cima-gate-final.ts           ← 3ª tanda: 31 símbolos restantes del universo
    └── m1a-gate-matrix.ts           ← Matriz 2D para M1A (SOL, ETH, XRP)
```

**Cómo correr cualquier test:**
```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/<nombre>.ts
```

---

## Pendientes de investigación

- [ ] ATR_RSI adaptativo — ver [cancelacion-adaptativa.md](cancelacion-adaptativa.md)
- [ ] Chop Ratio — ver [cancelacion-chop-ratio.md](cancelacion-chop-ratio.md)
