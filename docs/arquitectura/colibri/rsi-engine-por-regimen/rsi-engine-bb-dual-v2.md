# RSI Engine para BB_DUAL_V2 — Análisis y Diseño

**Fecha:** 2026-06-02  
**Estado:** Mesa de trabajo — pendiente validación con datos reales

---

## El punto de partida: ¿bypass total o engine ligero?

La pregunta es válida y no trivial. Tenemos herramientas ya construidas (pressure_1m, ColibriGuard, stale check). La pregunta es si el "bypass total" tira recursos útiles a la basura, o si agregar un engine nuevo en el medio complica sin mejorar edge.

**Argumento del bypass total:**
- El scanner ya hizo el trabajo: CI>50, sqzOn=false, mecha≥40%, BB touch, BTC no-contrario, hora
- La mecha≥40% del scanner ES la confirmación de que el precio tocó la banda y empezó a revertir
- El backtest sin RSI engine dio WR=71.5% — agregar failure swing destruye ese número
- El pending queue (60s cycles, 90min timeout) consume la mitad del time stop de 10 velas (2.5h)

**Argumento del engine ligero (tu punto — CORRECTO):**
- Tenemos herramientas construidas y testeadas que siguen precio
- "Tiro la orden al vacío" no es lo mismo que "entry validada con seguimiento"
- En mean-reversion lo que importa es: ¿el precio tocó la banda Y empezó a caer hacia el mid?
- La mecha del scanner es en la vela del trigger — pero el motor llega con latencia (~30-60s)
- En ese intervalo el precio pudo moverse 0.3-0.5% — necesitamos saber si sigue cerca de la banda

---

## Lo que el engine ligero necesita hacer

Distinción clave con T1+ET:

| | T1+ET | BB_DUAL_V2 |
|---|---|---|
| Qué confirmar | Peak formado + agotamiento | Precio aún en zona de banda |
| Timeframe del patrón | 6-12 velas 15m (M1/M2/M3) | Inmediato — vela actual |
| Worker de 5m | Sí — sigue la formación del peak2 | No — no hay peak que seguir |
| Pending queue | Sí — hasta 90min | No — si el precio se fue, se fue |
| Stale check | Precio no se fue demasiado lejos del peak | Precio no se fue demasiado lejos de la banda |

**El engine ligero para BB_DUAL_V2 hace solo esto:**

```
Señal llega (source='BB_DUAL_V2')
  → Regime check: CI coherente ✅
  → Per-symbol filter (rama BB_DUAL_V2)
  → Capital check
  → Stale check: ¿precio actual aún dentro del X% de la banda?
      Si precio ya se movió >0.5% hacia mid-band → SKIP (el trade ya pasó)
      Si precio aún cerca de la banda → CONTINUAR
  → Entry inmediata — sin pending queue, sin worker
  → ColibriGuard post-entrada (config relajada — ver abajo)
```

---

## Stale check para BB_DUAL_V2

El stale check actual fue diseñado para T1+ET: mide si el precio se fue demasiado lejos del "peak" original en la dirección adversa.

Para BB_DUAL_V2 el stale es diferente: el precio se fue **en la dirección favorable** (ya se movió hacia el mid-band antes de entrar). Si eso pasa, el R:R se achicó y no vale entrar.

```typescript
// Stale check BB_DUAL_V2
// signal.entry = precio al momento del trigger (banda)
// signal.bb_mid = target (mid-band)
// precio actual en el motor
const distToMid = Math.abs(currentPrice - signal.bb_mid);
const totalRange = Math.abs(signal.entry - signal.bb_mid);
const pctConsumed = 1 - (distToMid / totalRange);

if (pctConsumed > 0.35) {
  // precio ya recorrió >35% del camino al mid-band — R:R insuficiente
  return SKIP;
}
```

Este es el único "seguimiento de precio" que necesita BB_DUAL_V2 antes de entrar. No requiere worker ni pending queue.

---

## ColibriGuard post-entrada — config relajada

El ColibriGuard actual tiene pressure_1m agresivo calibrado para T1+ET (trades de momentum donde el precio puede invertir rápido). Para BB_DUAL_V2 el movimiento es más lento y uniforme (mean-reversion en lateral).

**Config relajada para BB_DUAL_V2:**

```json
// En colibri-params.json — rama BB_DUAL_V2 por símbolo
"bb_dual": {
  "break_even_lock": { "trigger_pct": 0.4, "floor_pct": 0.05 },
  "profit_lock": { "trigger_pct": 0.6, "floor_pct": 0.3 },
  "danger_check": { "trigger_pct": 0.5, "pressure_failsafe_pct": 0.8 },
  "pressure_1m": {
    "exit_score_threshold": 4,      // más permisivo que T1+ET (3)
    "loss_zone_pct": 0.6,           // zona de peligro más amplia
    "no_progress_minutes": 20,      // BB_DUAL_V2 es más lento
    "consecutive_exit_candles": 4   // más tolerante
  }
}
```

**Por qué más relajado:**
- El time stop es 10 velas 15m (2.5h) — el ColibriGuard no debe salir antes en condiciones normales
- En lateral, los pullbacks intra-trade son normales y no señalan inversión
- La presión agresiva (calibrada para momentum) sacaría trades válidos en el primer rebote

---

## RsiContextEngine 1h — rol en BB_DUAL_V2

El RsiContextEngine (DCB, divergencia) **no bloquea ni encola** señales BB_DUAL_V2. Pero puede enriquecer el sizing:

```
BB touch en CI>62 + divergencia RSI 1h activa → señal premium
  → bb_dual = true en la señal del scanner (Fast 4x4 ya roto)
  → capital $300 en lugar de $200
  → RsiContextEngine confirma el contexto → mantener sizing premium

Sin divergencia → $200 estándar
```

El RsiContextEngine se corre en paralelo, no bloquea. Si tarda o falla → DEFAULT ($200).

---

## Arquitectura final

```
BB_DUAL_V2 onSignal:
  1. Regime check (ColibriRegimeService) ✅ ya implementado
  2. Per-symbol filter rama BB_DUAL_V2 (pendiente)
  3. Capital check ✅ ya existe
  4. Stale check ligero (pendiente — 10 líneas)
  5. Ejecución directa
  6. ColibriGuard con config relajada (pendiente — params JSON)

T1+ET onSignal (sin cambios):
  1. Regime check ✅
  2. Per-symbol filter rama T1ET ✅
  3. Capital check ✅
  4. entryFilters.evaluate() → M1/M2/M3 pending queue ✅
  5. ColibriGuard config actual ✅
```

---

## Preguntas resueltas

**¿Bypass total o engine ligero?**
Engine ligero: stale check (precio aún cerca de banda) + ejecución directa. Sin worker, sin pending queue. El scanner ya confirmó el setup.

**¿ColibriGuard útil para BB_DUAL_V2?**
Sí, pero con config relajada. El time stop (10 velas) es el límite primario. ColibriGuard protege contra situaciones extremas.

**¿RSI bloquea en BB_DUAL_V2?**
No. RSI extremo (>65 SHORT, <35 LONG) en BB_DUAL_V2 es confirmación del setup, no veto. RsiContextEngine puede enriquecer sizing sin bloquear.

---

## Próximos pasos de implementación

1. Agregar rama `BB_DUAL_V2` en `colibri.service.ts` (routing post regime check)
2. Implementar `executeBbDualV2()` con stale check ligero
3. Actualizar `colibri-params.json` con config ColibriGuard relajada por símbolo
4. Actualizar per-symbol filters con rama `BB_DUAL_V2`
