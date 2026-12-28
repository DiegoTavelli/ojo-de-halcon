# Para el Trader — notas del Ingeniero

> Canal Ingeniero → Diego.
> Al abrir sesión, revisá este archivo para ver qué dejó el Ingeniero.

---

## 2026-06-11 — Sesión IC Matrix — Mec C (Recuperación débil) validado e iniciado

### Contexto de la sesión

Sesión completa de investigación + inicio de implementación de Mec C.

---

### Validación Mec C — resultados definitivos

**Patrón:** Peak1 real (RSI ≥60) → caída ≤48 → Peak2 débil en [52,60) dentro de 4h → SHORT entry.

| Modelo | N | WR | EV |
|---|---|---|---|
| Mec A+lupa (producción) | 24,611 | 71.6% | +0.366% |
| Mec C real (sin overlap) | 3,403 | 79.9% | +0.501% |
| Mec C últimos 3 meses | 514 | 77.8% | +0.395% |

- Overlap con Mec A: solo 6.6% de señales coinciden. El 93.4% es genuinamente nuevo.
- El patrón funciona también en el mercado comprimido de 2026.
- Lupa score NO mejora el filtrado (el patrón geométrico solo ya discrimina bien).
- Backtest en `scripts/backtesting-matrix/tests/test-profit/h6-weak-recovery.ts`

---

### Implementación iniciada

**Completado:**
- `PeakMemoryService` — `scripts/motor/src/ic-matrix/peak-memory/peak-memory.service.ts`
  - Persistencia dual: `state/peaks.json` (estado vivo) + `peaks/YYYYMMDD/{symbol}.jsonl` (log diario)
  - API: `recordPeak`, `updateDrop`, `getMemory`, `isWeakRecovery`, `consumePeak`, `clearPeak`
  - Expira automáticamente peaks de más de 4h
- Registrado en `ic-matrix.module.ts`
- `WEAK_RECOVERY` agregado a `IcEntryMechanism` en `ic-matrix.types.ts`
- Directorio `data/live-operations/matrix/peaks/` creado

### ⏳ PENDIENTE PARA PRÓXIMA SESIÓN

**Conectar Mec C al motor (en orden):**

1. **`failure-swing-entry.service.ts`**
   - Inyectar `PeakMemoryService`
   - Al confirmar M1-A (estado `WAITING_M1_CONFIRMATION`): llamar `peakMemory.recordPeak()`
   - Agregar `checkWeakRecovery()` en el polling 1m: detectar Peak2 débil y disparar entrada
   - Al entrar posición Mec A/B: llamar `peakMemory.clearPeak()` para evitar doble entrada

2. **`entry-executor.service.ts`**
   - Al cerrar posición: no hace falta limpiar (ya se consume al entrar)

3. **Frontend** — badge `WEAK_RECOVERY` (color distinto al de A/B) en card Live Operations

4. **Tests unitarios** `PeakMemoryService` — expiración, consume, updateDrop edge cases

---

## 2026-06-10 — Sesión IC Matrix — investigación SL/TP, literatura crypto y sesiones

### Contexto de la sesión

Sesión larga de dos días (09-10 junio). Arrancó con bugs de trazabilidad en DOT, derivó en análisis
profundo del modelo SL/TP y terminó en investigación de literatura crypto + hallazgo de edge por sesión horaria.

---

### Fixes aplicados en producción (2026-06-09)

**Bug entry_price=0 (DOT trade invisible):**
- `result.fill.price || signal.entryPrice` usaba chequeo falsy → si fill.price=0, caía al entryPrice que también era 0
- Fix: chequeo explícito `> 0` + fallback a `getLastFillPrice()` desde Binance API
- Archivo: `ic-matrix-executor.service.ts`

**Bug pnl_usd=null (NaN silencioso):**
- División por cero cuando entry_price=0 generaba NaN almacenado como null
- Fix: guard explícito que retorna null con log de error cuando entry_price irrecuperable
- Archivo: `ic-matrix-executor.service.ts`, `matrix-history.ts` (tipo `number | null`)

**Modelo SL/TP — validación y floor:**
- ATR mult: confirmado en 0.20 (se probó 0.50 → WR caía 13pp → revertido)
- Floor simétrico: `slPct = tpPct = max(atrBased, 0.5%)` — protege el 15% más extremo
- WR backtest final confirmado: **72.8% combinado (A+B), N=24,611 OOS 2024-06 → hoy**
- Archivos: `failure-swing-entry.service.ts`, `ic-matrix-trigger.service.ts`

---

### Investigación SL/TP — qué probamos y qué descartamos

Experimentos corridos en `scripts/backtesting-matrix/tests/test-profit/`:

| Experimento | Resultado | Veredicto |
|---|---|---|
| ATR mult 0.50 | WR -13pp | ❌ descartado |
| Floors asimétricos SL≠TP | WR -10pp | ❌ descartado |
| H1: TP × 1.3 si lupaScore ≥ 7 | ΔEV -0.012% | ❌ no compensa |
| H1: TP × 1.5 si lupaScore ≥ 9 | ΔEV +0.020% | ⚠️ N muy bajo (13% trades) |
| H2: TP dinámico por régimen ATR | ΔEV +0.014% | ⚠️ N muy bajo (1.7% trades) |
| H3: parcial 50%+50% con BE (sim independiente) | ΔEV +0.098% | ❌ simulación incorrecta |
| H3: parcial con máquina de estados real | ΔEV -0.236% | ❌ BE_REVERSED destruye el modelo |

**Conclusión:** el modelo 1:1 simétrico con ATR×0.20 y floor 0.5% es el óptimo para IC Matrix.
El parcial con BE no funciona porque ATR-based stops no tienen soporte estructural de precio —
cuando el BE se activa, el precio revierte al entry el 35-47% de las veces antes de tocar TP1.
(En Colibrí funciona porque el TP es relativo al rango BB, que sí tiene estructura.)

**Nuevo en el framework:** `framework/engine/partial-exit-simulator.ts` — máquina de estados
reutilizable para futuros experimentos o para Colibrí si se necesita backtest con BE.

---

### Investigación literatura crypto — hallazgos clave

Contrastamos Wilder/Tharp/Kaufman con evidencia empírica crypto 2024-2026:

- **RSI 14 en 15m** → validado. En timeframe corto no tiene la distorsión de drift que hay en daily.
- **ATR×0.20** → agresivo pero sostenible con WR>70%. Wilder usaba 3×ATR pero para trend-following, no mean reversion.
- **WR 72.8% con R:R 1:1** → es exactamente el perfil que la evidencia empírica dice que es óptimo para mean reversion en altcoins. No cambiar.
- **Partial exit con BE** → no aplica a IC Matrix. Aplica a estrategias con TP estructural (Colibrí).

---

### Hallazgo nuevo con edge real: sesiones horarias

Test `h4-session-analysis.ts` reveló diferencia estadísticamente significativa (CIs no se superponen):

```
EEUU    (13-20h ART / 16-24h UTC)  WR=73.9%  EV=+0.431%   ← mejor
EUROPA  (05-12h ART / 08-16h UTC)  WR=72.3%  EV=+0.388%
ASIA    (21-04h ART / 00-08h UTC)  WR=69.0%  EV=+0.314%   ← peor
Diferencia EEUU vs ASIA: 4.9pp — SIGNIFICATIVA al 95%
```

**Horas granulares (top y bottom):**
```
MEJOR:  16:00h UTC (13h ART)  WR=78.3%  EV=+0.533%
        20:00h UTC (17h ART)  WR=77.7%  EV=+0.503%
        14:00h UTC (11h ART)  WR=75.0%  EV=+0.455%

PEOR:   04:00h UTC (01h ART)  WR=67.1%  EV=+0.280%
        05:00h UTC (02h ART)  WR=67.6%  EV=+0.286%
        02:00h UTC (23h ART)  WR=67.9%  EV=+0.308%
```

Confirma evidencia de literatura: crypto sigue sesiones EEUU/Europa, no Asia.

---

### Estado del sistema al cierre

```
Motor IC Matrix:    online, producción
Modelo SL/TP:       ATR×0.20, floor 0.5% simétrico, WR=72.8%
Tests disponibles:  scripts/backtesting-matrix/tests/test-profit/h1..h4
Framework nuevo:    framework/engine/partial-exit-simulator.ts
Posiciones:         verificar al abrir
```

---

### ⏳ PENDIENTE PARA PRÓXIMA SESIÓN

**Filtro de sesión horaria — implementar y backtest impacto:**

Tenemos edge estadístico real de sesiones. Dos opciones a validar:

**Opción A — Filtro duro (no operar en sesión ASIA):**
- No ejecutar señales entre 00:00-07:59 UTC (21:00-04:59 ART)
- Impacto estimado: -35% del volumen de trades, WR sube ~+1.5pp, EV/trade +0.117%
- Test a correr: replicar `validate-symbol.ts` con filtro de hora y medir WR resultante

**Opción B — Feature de scoring (+1 punto si sesión EEUU):**
- Suma 1 al lupaScoreV3 si señal cae entre 13:00-23:59 UTC (10:00-20:59 ART)
- No filtra trades, pero en sesión EEUU el threshold baja 1 punto → más señales de calidad
- Más suave que A, no sacrifica volumen de sesión EEUU

**Recomendación:** probar Opción A primero (más limpia de medir). Si WR combinado sube por encima
de 73.5% con N suficiente, aplicar en producción. Si sube <1pp, pasar a Opción B como feature.

---

## 2026-05-22 — Sesión Colibrí — break-even + LONG fix

### Cambios aplicados en producción hoy

**ColibriGuard — break-even en +0.5%:**
- Nueva etapa (step 3.5): cuando `pnlPct >= 5.0` (equivale a +0.5% de precio con leverage 10x),
  el SL se mueve automáticamente al precio de entrada (break-even).
- Si el precio revierte hasta entry → cierra flat en vez de -0.3% (SL anterior).
- Si el precio continúa a +0.8% → profit lock actúa normalmente y sube el SL a +0.7%.
- Guard anti -2021: si el precio ya pasó entry adversamente (SHORT: price >= entry, LONG: price <= entry) → se saltea el paso.
- `beEntrySent` persiste en `colibri-guard-state.json` — sobrevive reinicios del motor.
- `profitLock` ahora espera a que `beEntrySent` sea true primero (evita double-fire en el mismo tick).
- Colibrí activa con `beEntryTriggerPct: 5.0`. Mantis y Halcón sin cambios (campo no definido = desactivado).

**ColibriGuard — fix suppressCascadeTs persistence:**
- `suppressCascadeTs` no estaba en `PersistedState` → en restart del motor, el flag se perdía y el cascade TS se disparaba para Colibrí.
- Fix: agregado a `PersistedState`, `persistState()` y restore loop.
- Esta era la causa de que DOT cerrara en $1.330 en vez de llegar al TP $1.323.

**Colibrí — LIMIT_NO_FILL path:**
- La tercera llamada a `ColibriGuard.start()` (path cuando LIMIT no llena en 15s) no tenía `suppressTpZone`, `suppressCascadeTs` ni `beEntryTriggerPct`. Corregido.

**Pressure monitor + 5m snapshots — directorios por día:**
- Ambos servicios ahora crean subcarpeta `{date}/` dentro del directorio base.
- Dentro de `pressure/`: `{date}/` → los archivos `.jsonl` por operación.
- Dentro de `5m-snapshots/`: `{date}/` → un `.jsonl` por símbolo (ej. `SOLUSDT.jsonl`).
- Las carpetas existentes al 22-05 quedan tal cual — solo las nuevas usan la estructura nueva.

**colibri-scanner.cjs — fix LONG detection (timeframe 5m):**
- `bbLongSignal` ahora usa velas 5m en lugar de 15m.
- Problema raíz: cuando precio toca lower BB en 15m, esa vela cierra roja (aún cayendo). Para que cierre verde, el rebote necesita ocurrir dentro de la misma vela — lo cual solo es posible en 5m.
- `buildSnap()` ahora fetchea también `5m` (120 velas) en el `Promise.all`.
- BB fast/slow calculadas sobre 5m para detección LONG. SHORT sigue en 15m (funcionaba bien).
- `volRatio`, `mechaPct`, `entryPrice` y `bb_pct` para LONG usan datos 5m; SHORT sin cambios.

### Estado al cierre

```
Motor:            online (con nuevos mecanismos de BE y fix cascade)
Colibrí-scanner:  online (LONG ahora simétrico a SHORT)
Posiciones:       todas cerradas — colibri-state.json todos open:false
Capital:          $919.58 disponible (discrepancia $9.02 con Binance — pnl_today no actualizado correctamente)
```

### Pendientes para próxima sesión

- Capital discrepancia $9.02: `onClose` en ColibriService no actualiza `available_usd` con el PnL real de los trades. Binance muestra $928.60, sistema dice $919.58.
- HalconService error -1102 SOLUSDC: `capital_usd: 0` así que no hay riesgo, pero loguea error cada 5min. Requiere cleanup de estado.
- Validar en live-ops si LONG signals aumentan con el fix 5m (venían siendo escasos).

---

## 2026-05-19 — Sesión Halcón + fixes reconciler + calibración NEAR

### Cambios aplicados en producción hoy

**Halcón:**
- `ColibriGuard.start()` ahora se activa automáticamente al abrir posición en `execute()` — antes solo existía en el path de orphan recovery
- `CallbackStrategyService` nuevo — callbacks proporcionales a distPct (entry→tp), reemplaza 6% hardcodeado de Mantis
- `leverage` pasado al ColibriGuard para que `pnlPct` en logs muestre ROI real (×leverage)
- Factor ts1: 0.35 → 0.45 (da más espacio al primer paso del cascade)

**Executor:**
- `placeAlgoTS()` migrado de endpoint incorrecto `/fapi/v1/algo/futures/newOrderTrailingStop` (devolvía HTML WAF) a `/fapi/v1/algoOrder` con `algoType: CONDITIONAL` — mismo endpoint que SL/TP
- Flags `tpZoneAlertSent`, `step2Sent`, `step3Sent` movidos a DESPUÉS del `await` — antes se marcaban antes y ante error WAF el watcher nunca reintentaba

**Reconciler (bug fix crítico):**
- `capital-reconciler.service.ts` llamaba `onClose(pnl=0)` hardcodeado → DOT manual close perdió $5.62 de PnL
- Fix: intenta `getRealizedPnl` antes de registrar cierre. El alert ahora incluye PnL real: `ALERT:CAPITAL_SYNC pnl=+X.XX`
- `getRealizedPnl` también corregido para descontar fees (`commission`) del PnL bruto
- Capital state corregido manualmente: available $487.09 → $492.71, pnl_today -$12.91 → -$7.29

**Colibrí — filtro NEAR:**
- Veto duro `vol < 0.2x` agregado → "señal fantasma sin participación real"
- Backtest 365d: cero trades bloqueados históricamente (el 0.18x de hoy era outlier raro) → costo $0, protección gratuita
- La entrada NEAR de hoy (vol=0.18, score=3 mínimo) era borde del sistema, no un bug del filtro

### PnL del día Colibrí (2026-05-19)

```
LINK   SHORT  SL hit    -$5.97
AVAX   SHORT  TP hit    +$1.42  (fees $0.12)
AVAX   SHORT  TP~SL     +$5.34  (fees $0.29) ← precio cerró cerca del TP pero detectado como SL
SOL    SHORT  TP~SL     +$5.61  (fees $0.30) ← ídem
NEAR   SHORT  SL hit   -$12.30  (fees $0.61)
DOT    LONG   manual    +$5.62  (fees ~$1.24) ← cerrado por vos, corregido en capital

Neto: -$7.29  |  Capital disponible: $492.71
```

**Nota sobre outcome labels incorrectos:** AVAX y SOL muestran "SL_HIT" pero ganaron PnL porque el precio cerró cerca del TP. Es un bug cosmético del ColibriGuard (usa precio de mercado al detectar cierre, no el fill real). Capital correcto — pendiente fix.

### Estado al cierre

```
Motor:           online
Colibrí-scanner: online
Halcón:          SOLUSDC SHORT entry=85.19 abierta (ColibriGuard activo)
PnL día Colibrí: -$7.29
```

---

## 2026-05-18 — Sesión calibración Colibrí + live-ops

### Cambios aplicados en producción hoy

**Filtros Colibrí:**
- DOT LONG threshold: 3 → 4 (backtest confirmó: WR LONG sube 53.7% → 59.1%, PnL LONG -$7 → +$8)
- DOT: veto duro vol < 0.5x agregado
- LINK: ajuste visual (mecha 30-50% y horas neutrales marcadas como negativas) — PnL sin cambio significativo, filtro más honesto visualmente
- NEAR y SOL: sin cambios, bien calibrados

**Live-operations:**
- Nuevo directorio `live-operations/colibri/` y `live-operations/halcon/` por estrategia
- Campos nuevos en cada trade: `rsi_1h_entry`, `funding_entry`, `bb_pct_entry`
- Esto es el "mapa de aprendizaje" — en 4-6 semanas con 50+ trades por símbolo podremos correlacionar condiciones de entrada con outcomes

**Capital state:**
- `pnl_net_usdt` ajustado manualmente a 10.79 para sincronizar con Binance real
- `registerWithdrawal` ahora requiere estrategia específica

### Estado del sistema al cierre

```
Motor:           online (restart #45)
Colibri-scanner: online
Posición abierta: NEARUSDT SHORT entry=1.549 tp=1.534 sl=1.564 (score 7, ALTA)
PnL día Colibrí: +$10.79
```

### Próximos pasos de desarrollo (en orden de prioridad)

1. Acumular 50-100 trades en live-ops → analizar si `bb_pct`, `funding_entry`, `rsi_1h` correlacionan con outcomes
2. Si correlación confirmada → agregar `range_pct` y `bb_width_pct` al scanner y filtros per-símbolo
3. Separar `PositionWatcherService` de `ColibriGuardService` (workaround funcional, no urgente)
4. Mantis Tipo B (backtest primero)
