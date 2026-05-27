# Sistema RSI Colibrí — Estado productivo + Pendientes

> Generado: mayo 2026 | Basado en lectura directa del código de producción
> Archivos fuente: `rsi-engine.ts`, `rsi-pattern.filter.ts`, `rsi-trend-watcher.ts`

---

## Lo que corre en producción ahora

### Capa 1 — RSI 15m: Failure Swing (pre-entrada)

**Algoritmo:** Wilder Failure Swing, ventana de 20 velas 15m (~5h).

Parámetros fijos en producción:

```
peakThreshold  = 60 (SHORT) / 40 (LONG)
minPivotDrop   = 7 pts   ← caída mínima desde el peak/trough para el pullback
minRebound     = 5 pts   ← rebound mínimo para buscar peak2
CONFIRM_GAP    = 2.0 pts ← margen extra para estado CONFIRMED
lookback       = 20 velas
```

**Fases del patrón (SHORT como referencia):**

```
1. NONE          → sin señal
2. PEAK1_FOUND   → RSI hace local max ≥ 60, pero pullback aún < 7pts
3. PULLBACK_FOUND → RSI cayó ≥ 7pts desde peak1  ← PASA el filtro
4. PEAK2_FOUND   → RSI rebotó ≥ 5pts desde pullback + peak2 < peak1  ← PASA
5. CONFIRMED     → RSI rompe el nivel del pullback ← PASA solo si además gap ≥ 2pts
```

LONG: lógica espejo (trough1 ≤ 40, sube ≥ 7pts, baja ≥ 5pts pero trough2 > trough1, rompe rebound).

**Condición de PASS exacta:**

```typescript
phaseConfirmedWithGap =
  phase === 'PULLBACK_FOUND' ||
  phase === 'PEAK2_FOUND'   ||
  (phase === 'CONFIRMED' && currentRsi <= pivot - 2.0)  // SHORT
  (phase === 'CONFIRMED' && currentRsi >= pivot + 2.0)  // LONG
```

**Puntos clave:**

- **No requiere doble pico.** Con solo `PULLBACK_FOUND` (peak1 + caída ≥ 7pts) ya habilita la entrada.
- El doble pico (`PEAK2_FOUND`) es uno de los escenarios posibles, no el requisito mínimo.
- Invalidación: si el rebound supera peak1 (peak2 ≥ peak1) → vuelve a NONE, patrón cancelado.
- La detección usa siempre el **último** peak local ≥ threshold (no el más alto, el más reciente).

---

### Capa 2 — RSI 1h: Gate de zona (pre-entrada)

```
Válido para LONG:  RSI 1h ∈ [40, 60]
Válido para SHORT: RSI 1h ∈ [40, 60]
```

- Zona simétrica para ambas direcciones.
- Corre **dentro** del bloque `phaseConfirmedWithGap` — es el último filtro antes de declarar PASS.
- Fuera de 40–60 en 1h → veto, sin excepción.

---

### Capa 3 — 5m gate: `check5mDecline` — **BYPASSEADO**

El método existe en `rsi-pattern.filter.ts` con dos paths:

- **Path A**: 3 velas 15m consecutivas en decline desde peak1
- **Path B**: vela fresca con decline + gap > 2pts

Nunca se llama en el flujo productivo. Comentario en el código (línea ~474):
*"BYPASSEADO en producción (backtest validó mejor WR sin gate 5m)"*

El código está intacto — se puede reactivar comentando el bypass.

---

### Monitor post-entrada — `rsi-trend-watcher.ts`

No es filtro de entrada. Monitorea la posición cada 60s una vez abierta:

```
SOFT_DELTA = 3 pts adversos vs rsiEntry → ALERT:COLIBRI:RSI_TREND_WARN
HARD_DELTA = 5 pts adversos             → ALERT:COLIBRI:RSI_TREND_EXIT

SHORT: además alerta si RSI > 60 (PEAK_THRESHOLD_SHORT) desde zona baja
LONG:  además alerta si RSI < 40 (PEAK_THRESHOLD_LONG) desde zona alta
```

---

## Flujo completo pre-entrada

```
Señal BB 15m
     ↓
[RSI 15m Failure Swing] — ventana 20 velas
  phase ∈ {PULLBACK_FOUND, PEAK2_FOUND, CONFIRMED+gap}?
     ↓ SÍ
[RSI 1h Gate]
  RSI 1h ∈ 40–60?
     ↓ SÍ
→ PASS → entrada habilitada
```

---

## Pendientes — ideas diseñadas, no implementadas

| Idea | Descripción | Estado |
|---|---|---|
| **RSI Context Engine** | DCB (Dead Cat Bounce detector) + Slope de 1h. Evita entradas en tendencia fuerte. | Diseñado en docs, **no codificado** (`rsi-context-engine.service.ts` no existe) |
| **Capa 1B — RSI 1h direccional** | En vez de zona simétrica, usar 1h RSI como bias: LONG solo si >50, SHORT solo si <50. | Idea post-30 trades, no implementada |
| **FORMING como preset** | Entrada con parámetros propios cuando el patrón está en formación (PULLBACK o PEAK2, no CONFIRMED). | Post 20-30 casos reales, no implementado |
| **Signal flip** | Si llega señal opuesta con score alto mientras hay posición → cerrar y entrar contrario. | Post-30 trades, no implementado |
| **SMC 15m como factor de score** | BOS/CHoCH en 15m suma/resta puntos según acompañe la dirección. | No implementado |
| **check5mDecline reactivado** | Código completo, solo requiere descomentar el bypass. Probar si mejora WR en régimen actual. | Disponible, no activado |

---

## Referencias de código

- `scripts/motor/src/rsi/rsi-engine.ts` — Wilder RSI calc + detectFailureSwing()
- `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts` — filtro pre-entrada completo
- `scripts/motor/src/colibri/rsi-trend-watcher.ts` — monitor post-entrada
- `scripts/motor/src/rsi/rsi-context-engine.service.ts` — **no existe aún** (pendiente)
