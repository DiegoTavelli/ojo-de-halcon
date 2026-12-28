# SL Dinámico — Trailing Lock T70→L60

> Mecanismo de protección de ganancia implementado 2026-06-22.
> Actúa después de la entrada, no como filtro de señal.

---

## Motivación

Una operación en +$16 (ganancia flotante) pasó la noche en break-even y cerró en -$22 por SL.
El análisis confirmó que la tesis era correcta y el precio había viajado bien hacia el TP,
pero sin protección de ganancia el retroceso nocturno consumió todo el float.

El SL estático 1:1 no captura el valor generado cuando el precio ya recorrió la mayor
parte del camino al TP.

---

## Validación en backtest

**Dataset:** SOL, NEAR, LINK, ADA — 2024-06 → 2026-06 — N=7,802 señales M1A+Lupa
**Framework:** modelo productivo real (sin H3, sin FG)

| Config | WR% | E(R) | ΔE vs base |
|---|---|---|---|
| Sin lock (baseline) | 72.7% | 0.455R | — |
| **T70%→L60% (elegido)** | **WR mix** | **0.516R** | **+0.061R** |
| T80%→L70% | — | 0.507R | +0.052R |
| T90%→L80% | — | 0.499R | +0.044R |
| T70%→BE | — | 0.340R | -0.115R |
| T60%→BE | — | 0.297R | -0.158R |

**Conclusión:** T70%→L60% es el óptimo. Break-even locks destruyen expectancy porque
en el tramo 50→100% del camino hay retrocesos normales que tocan entry antes de continuar.

---

## Lógica

```
dist = |entry - tp|

Cuando el precio viaja ≥ 70% de dist en dirección favorable:
  nuevo SL = entry + (dist × 60%)   (LONG)
  nuevo SL = entry - (dist × 60%)   (SHORT)

Resultado: garantiza cerrar con ≥60% del potencial TP si el precio retrocede.
```

Ejemplo SHORT: entry=100, TP=90, dist=10
- Trigger: precio ≤ 93 (viajó 70% = 7 puntos)
- Nuevo SL: 100 - (10 × 0.60) = 94 → cierre garantizado en +6 puntos = 60% del TP

---

## Arquitectura — IcMatrixGuardService

Servicio dedicado en `scripts/motor/src/ic-matrix/guard/ic-matrix-guard.service.ts`.
**No reutiliza ColibriGuardService** — arquitectura limpia, sin dependencias legacy.

```
IcMatrixExecutorService.execute()
  → coloca entrada + SL + TP en Binance
  → IcMatrixGuardService.start(cfg)        ← activa watcher

IcMatrixGuardService.tick() cada 60s:
  → verifica posición abierta en Binance
  → calcula pctTraveled = inFavor / distTotal
  → si pctTraveled ≥ 0.70 y lockSent=false:
      → placeAlgoSL(newSlPrice)             ← nuevo SL en Binance
      → actualiza cfg.slAlgoId
      → lockSent = true
      → persist() → data/ic-matrix-guard-state.json
      → onSlMoved(newSlPrice, newSlId)      ← callback al executor
      → cancelAlgoOrder(oldSlId)            ← cancela SL viejo (best effort)
```

### Callback onSlMoved → active.json

El executor actualiza `positions/active.json` vía callback para que el reconciler
clasifique correctamente: un cierre en 60% del dist es LOCK_HIT (ganancia), no SL_HIT.

```typescript
onSlMoved: (newSlPrice, newSlAlgoId) => {
  this.updatePositionSl(symbol, newSlPrice, newSlAlgoId);
}
```

### Persistencia entre reinicios

El guard persiste su estado en `data/ic-matrix-guard-state.json`.
En `onModuleInit()` restaura todos los watchers activos.

**Edge case conocido y aceptado:** si el motor reinicia mientras un guard está activo,
el callback `onSlMoved` no se restaura (funciones no serializables en JSON). Binance
recibe el nuevo SL correctamente, pero `active.json` no actualiza `sl_price`. El
reconciler clasificaría el cierre como SL_HIT en vez de LOCK_HIT. Impacto: solo de trazabilidad,
no afecta la operación real ni el dinero.

---

## Parámetros de producción

En `scripts/motor/data/matrix-params.json`, sección `global`:

```json
"lock_trigger_dist_frac": 0.70,
"lock_floor_dist_frac":   0.60
```

Configurables por deployment sin rebuild. El guard usa estos valores al inicio de cada operación.

---

## Integración en framework de backtest

`scripts/backtesting-matrix/framework/engine/trade-simulator.ts` soporta el lock
via `SimulatorConfig`:

```typescript
simulateTrade(signal, bars15m, {
  lockTriggerFrac: 0.70,
  lockFloorFrac:   0.60,
})
```

`SimResult.result` puede ser `'TP' | 'SL' | 'LOCK' | 'OPEN'`.
`SimResult.exitPct` indica la fracción del TP capturada (+1.0=TP, 0.60=LOCK, -1.0=SL).

---

## Relación con ColibriGuardService

ColibriGuardService existe para Colibrí (SMC+BB) y tiene una lógica diferente.
El IcMatrixGuardService es independiente por diseño — distintos mecanismos, distintos
parámetros, sin acoplamiento.
