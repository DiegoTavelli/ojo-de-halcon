# Cierre de Arquitectura — Sistema Colibrí
**Fecha:** 2026-06-02  
**Estado:** En implementación — documento vivo hasta cierre productivo  
**Propósito:** Referencia completa para continuar trabajo entre sesiones sin perder contexto

---

## 1. Visión general del sistema

Colibrí opera **por régimen de mercado**, no como un modelo único. Hay dos estrategias que se activan según el CI14 (Choppiness Index) del símbolo:

```
CI < 50   → T1+ET activo   — momentum post-squeeze y liberación de squeeze
CI 50-62  → Zona gris      — ambos modelos tienen edge (validado en backtest)
CI > 62   → BB Dual v2     — mean-reversion lateral puro
```

Esto NO es una heurística — está validado con backtest 13.2 meses, 17 símbolos, `ci-layers-both-models.cjs`.

### Dos scanners independientes → un motor

```
ema-scanner-v2  (source: T1 | ET)     ─┐
                                        ├→ POST /colibri/signal → ColibriService (motor)
bb-scanner-v2   (source: BB_DUAL_V2)  ─┘
```

El motor valida coherencia de fuente vs régimen actual antes de procesar cualquier señal. Si el CI cambió entre que el scanner disparó y el motor recibió → rechaza.

---

## 2. Componentes implementados

### 2.1 RegimeService + zone-router (IMPLEMENTADO)

**Archivos:**
- `scripts/motor/src/colibri/colibri-regime/zone-router.ts`
- `scripts/motor/src/colibri/colibri-regime/colibri-regime.service.ts`

**Zonas:**
```
T1ET_ONLY        CI < 50   — BBdual daña 5-8pp WR
T1ET_PREFERRED   CI 50-56  — zona gris, ambos válidos
BBDUAL_PREFERRED CI 56-62  — zona gris, ambos válidos
BBDUAL_ONLY      CI > 62   — T1+ET sin edge
```

**Coherencia (tabla exhaustiva):**
```
Zona              T1/ET    BB_DUAL_V2
T1ET_ONLY         ✅        ❌
T1ET_PREFERRED    ✅        ✅
BBDUAL_PREFERRED  ✅        ✅
BBDUAL_ONLY       ❌        ✅
Sin source         ❌        ❌   ← sistema cerrado, fuente obligatoria
```

Cache lazy TTL 60s por símbolo usando `SqueezeService` interno. Fallback si falla el fetch: `T1ET_PREFERRED` (acepta ambos, no bloquea).

Check insertado en `colibri.service.ts` entre paso 3.6 (BB-EMA filter) y paso 3.7 (SMC enrichment).

### 2.2 Signal types (IMPLEMENTADO)

**Scanner** `scripts/scanner/src/signal/signal.types.ts`:
```typescript
export type SignalSource = 'T1' | 'ET' | 'BB_DUAL_V2';
```

**Motor** `scripts/motor/src/colibri/colibri.config.ts` — `ColibriSignal` extendido:
```typescript
source?: SignalSource;   // obligatorio en sistema cerrado
ci14?: number;           // CI al momento del trigger — trazabilidad
bb_mid?: number;         // SMA20 mid-band — TP dinámico para BB_DUAL_V2
```

### 2.3 ColibribbdualService (IMPLEMENTADO — en colibri-bb-dual/)

**Archivo:** `scripts/motor/src/colibri/colibri-bb-dual/colibri-bb-dual.service.ts`

Ruta completamente separada de T1+ET. Maneja señales `BB_DUAL_V2`:
- Cooldown propio 90min (independiente del cooldown T1+ET)
- Sin pending queue — ejecución directa (no hay RSI failure swing que esperar)
- TP dinámico: `(|entry - bb_mid|) / entry × 100` calculado al momento de entrada
- Stale check: si el precio ya recorrió >N% del camino al mid-band desde el trigger → rechazar
- ThesisWatcher interno (ver sección 3)
- Trade IDs propios: `BBD-YYYYMMDD-SYMBOL-DIR-XXXX`

### 2.4 RSI pattern filter — bypass parcial (PENDIENTE completar)

**Archivo:** `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts`

El filtro actual distingue `source` (línea 400 tiene `ctx?.signalSource !== 'T1'`), pero **no tiene bypass completo para `BB_DUAL_V2`**.

**El problema:** el RSI pattern filter fue calibrado para T1/ET (momentum, RSI 1h neutral 40-60). BB_DUAL_V2 es mean-reversion — sus señales VALIDAS tienen RSI 1h en extremos (>65 SHORT, <35 LONG). Si pasa por el mismo gate → veta señales correctas.

**Fix pendiente:** en `rsi-pattern.filter.ts`, cuando `signalSource === 'BB_DUAL_V2'`:
- Skip gate RSI 1h neutral
- Mantener stale adverso (precio no debe alejarse contra dirección)
- Skip stale favorable (en BB_DUAL el precio moviéndose hacia el mid-band es la tesis, no un stale)

**IMPORTANTE:** Las señales BB_DUAL_V2 van por `ColibribbdualService`, que NO pasa por `entryFilters.evaluate()`. El RSI pattern filter solo aplica a T1+ET en `ColibriService`. Sin embargo, si en el futuro se integra algún filtro de entrada en `ColibribbdualService`, hay que tener esto presente.

---

## 3. ThesisWatcher — diseño detallado (IMPLEMENTADO base, pendiente completar)

### 3.1 Qué es

El ThesisWatcher monitorea si la tesis de una posición BB_DUAL_V2 sigue válida.
La tesis de BB_DUAL_V2 es: "el mercado está en lateral puro, el precio va a regresar al mid-band".
Si el lateral termina (CI cae o squeeze se activa) → la tesis se rompe.

### 3.2 Implementación actual

En `ColibribbdualService`, timer de 60s por posición activa:

```typescript
const thesisBroken = ci < 45 || sqzOn;

if (!thesisBroken) → resetear breakTicks, tesis intacta
if (thesisBroken)  → breakTicks++
```

**Niveles de respuesta actuales:**
- `breakTicks = 1` → ALERT:COLIBRI_BBD:THESIS_BREAK (warning, dar tiempo al ruido)
- `breakTicks = 2` → ALERT:COLIBRI_BBD:THESIS_PRESSURE (señal para ColibriGuard — **pendiente**)
- `breakTicks >= 3` → ALERT:COLIBRI_BBD:THESIS_CLOSE → `closeMarket()` inmediato

### 3.3 Diseño completo pendiente — ThesisWatcher gradual

El tick 2 actualmente solo loggea. La intención es que en ese punto active **pressure_1m elevada** en lugar de esperar al cierre market en tick 3. Así:

```
Tick 1 (CI<45 o sqzOn):    WARNING — puede ser ruido
Tick 2:                     Activar pressure_1m con threshold bajo (salida rápida si hay momentum adverso)
Tick 3:                     Cierre MARKET — tesis definitivamente rota
```

**Interconexión con pressure_1m:**
La idea acordada es que ThesisWatcher no cierre solo en tick 2 — le pase config dinámica al ColibriGuard de BB_DUAL (cuando exista). El pressure_1m ya tiene todos los mecanismos (axe score, consecutive exit candles, etc.) — aprovecharlos en lugar de ignorarlos.

**Arquitectura de interconexión pendiente:**
```typescript
// tick 2: ThesisWatcher llama a ColibriGuardBbDual con parámetros elevados
this.colibriGuardBbDual.escalatePressure(symbol, {
  exit_score_threshold: 3,  // más agresivo que el default
  loss_zone_pct: 0.1,       // entra antes al modo de salida
  consecutive_exit_candles: 2,
});
```

**Dudas abiertas a resolver:**
1. ¿El ThesisWatcher debe dar "rango de entrada" al trade? Es decir, al momento de detectar tesis rota, ¿el precio puede estar en la mitad del recorrido hacia el mid-band y aun así hay tiempo? El tick 1 como warning justamente intenta manejar esto — dar 1 tick de gracia porque CI puede oscilar brevemente.
2. ¿El umbral de tesis rota debe ser `CI < 45` (igual que el umbral de T1ET_ONLY) o algo diferente? Actualmente es 45. Podría ser 50 (cuando el régimen sale de BBDUAL_PREFERRED/BBDUAL_ONLY).

---

## 4. Estructura de archivos live-operations — PENDIENTE migración

### 4.1 Estado actual (T1+ET, todo mezclado)

```
scripts/motor/data/live-operations/colibri/
  trades/           ← YYYY-MM-DD.json — trades del día (T1+ET mezclados)
  events/           ← YYYY-MM-DD.jsonl — eventos generales
  pressure-1m/      ← YYYY-MM-DD/COL-*.jsonl — datos de pressure por trade
  peak2-quality/    ← YYYY-MM-DD/SYMBOL.jsonl — evaluaciones peak2
  forming-candle/   ← YYYY-MM-DD/FORM-*.json — worker forming candle
  lpsy/             ← YYYY-MM-DD/SYMBOL.jsonl — evaluaciones LPSY
  peak1-context/    ← SYMBOL-DIR.json — contexto del peak1 actual
  pending-history/  ← YYYY-MM-DD.jsonl — historial de pendings (EXPIRED/ENTERED/etc.)
  archives/         ← histórico organizado por fecha
```

### 4.2 Estructura target (bifurcada por estrategia)

```
scripts/motor/data/live-operations/colibri/
  t1et/
    trades/           ← YYYY-MM-DD.json
    events/           ← YYYY-MM-DD.jsonl
    pressure-1m/      ← YYYY-MM-DD/COL-*.jsonl
    peak2-quality/    ← por símbolo y fecha
    forming-candle/   ← FORM-*.json
    lpsy/
    peak1-context/
    pending-history/  ← historial de pendings T1+ET
  bb-dual/
    trades/           ← YYYY-MM-DD.json (BBD-*.json por trade)
    events/           ← YYYY-MM-DD.jsonl
    thesis-watcher/   ← YYYY-MM-DD/BBD-*.jsonl — snapshots por tick del watcher
    pressure-1m/      ← cuando ColibriGuardBbDual esté implementado
```

**Criterio de migración:** hacer este cambio ANTES de tener datos reales de BB_DUAL en producción. Si se hace después, los datos quedan mezclados y es más difícil validar por modelo.

**Impacto:** cambiar todos los `LIVE_OPS_DIR` en `ColibribbdualService` + `ColibriService`. Bajo riesgo — solo rutas de filesystem, sin lógica.

**Trade ID por estrategia:**
- T1+ET: `COL-YYYYMMDD-SYMBOL-DIR-XXXX` (actual, no cambiar)
- BB_DUAL_V2: `BBD-YYYYMMDD-SYMBOL-DIR-XXXX` (ya implementado)

---

## 5. Stale checks — estado actual y dudas abiertas

### 5.1 T1+ET — stale adverso y favorable (en rsi-pattern.filter.ts)

**Stale adverso:** el precio se fue en contra desde el trigger. Si el nuevo extremo (HH para SHORT, LL para LONG) es X% peor que el precio original del toque BB → señal muerta, expirar pending.

**Stale favorable:** el precio se fue en la dirección correcta sin confirmar el patrón RSI. Puede ser que el patrón ya no sea necesario (el precio hizo el movimiento sin el patrón completo). Según source:
- `source === 'T1'` → **bypass stale favorable** (en T1 el precio moviéndose hacia la dirección en mid-band es esperado — el trigger fue en la salida del squeeze)
- `source === 'ET'` y `source === 'BB_DUAL_V2'` → **aplica stale favorable** (si el precio ya recorrió demasiado el camino, la señal está obsoleta)

**Línea clave en rsi-pattern.filter.ts (línea 400):**
```typescript
ctx?.signalSource !== 'T1' &&  // T1 bypassa stale favorable
```

### 5.2 BB_DUAL_V2 — stale en ColibribbdualService

BB_DUAL_V2 tiene su propio stale check directo (no pasa por rsi-pattern.filter.ts):

```typescript
// En checkStale() de ColibribbdualService:
const pctConsumed = 1 - distToMid / totalRange;
if (pctConsumed > staleThresholdPct) → rechazar
// + check adverso: precio >0.5% en contra desde el trigger
```

`staleThresholdPct` viene de `colibri-params.json` por símbolo (campo `bb_dual.stale_threshold_pct`).

### 5.3 Duda abierta — ¿ThesisWatcher maneja el rango de entrada?

La pregunta planteada: cuando ThesisWatcher detecta tesis rota en tick 1, el precio puede estar **a mitad del camino hacia el mid-band** (posición aún en ganancia). ¿Debe el ThesisWatcher tener en cuenta esto?

**Propuesta pendiente de validar:**
- Si tesis rota Y posición en pérdida (precio se fue en contra) → tick 1 ya es crítico
- Si tesis rota Y posición en ganancia (precio ya se acercó al mid-band) → el ThesisWatcher podría mover el TP al precio actual o al mid-band ajustado, en lugar de seguir con el TP original

Esto requiere que el ThesisWatcher tenga acceso al precio actual de la posición en el momento de cada tick. `SqueezeService.getSeries()` devuelve `curClose` — ya disponible.

---

## 6. Resultados de backtest — evidencias

### 6.1 BB Dual v2 — Config C validada (17 símbolos, 13.2 meses)

```
GATES OBLIGATORIOS:
  sqzOn = false          → no hay squeeze activo
  CI > 62                → lateral puro confirmado
  precio toca BB 20×2    → SHORT: hi >= bbUpper | LONG: lo <= bbLower
  mecha >= 40%           → rechazo intra-vela confirmado
  btcBias != contra      → BTC no contradice la dirección
  hourUTC < 18           → excluir sesión US tardía

PARÁMETROS:
  BB slow: período=20, std=2
  TP: SMA20 mid-band al momento de la señal (dinámico)
  Time stop: 10 velas 15m (2.5h máximo)
  SL: 1% desde entrada
  Capital: $200 × 10x

RESULTADOS (17 símbolos):
  N = 33.7 trades/mes | WR = 71.5% | PnL = +$258/mes
```

**Por símbolo:**
| Símbolo | N/mes | WR | $/mes |
|---|---|---|---|
| AVAX | 1.3 | 80% | +$9 |
| ATOM | 2.0 | 79% | +$21 |
| OP | 2.5 | 79% | +$24 |
| NEAR | 1.7 | 75% | +$12 |
| DOT | 2.5 | 75% | +$21 |
| APT | 2.5 | 74% | +$23 |
| SEI | 2.2 | 74% | +$20 |
| SOL | 1.4 | 73% | +$11 |
| SUI | 2.0 | 73% | +$18 |
| LINK | 1.4 | 72% | +$12 |
| ARB | 2.0 | 70% | +$17 |
| INJ | 1.7 | 67% | +$11 |
| WLD | 1.8 | 67% | +$11 |
| PENDLE | 1.7 | 68% | +$11 |
| RUNE | 2.2 | 68% | +$14 |
| TIA | 2.4 | 68% | +$17 |
| LDO | 2.3 | 59% | +$8 |

### 6.2 Config F — Fast 4×4 bonus

```
Cuando precio rompe AMBAS bandas (slow 20×2 + fast 4×4):
  N = 8.0/mes | WR = 77.9% | $+88/mes
  → señal premium → capital $300 en lugar de $200
  → bb_dual: true en la señal
```

### 6.3 CI layers — transición validada (ci-layers-both-models.cjs)

```
CI 45-47: T1+ET WR=58.8%  BB WR=52.9%  → T1+ET domina (-5.9pp)
CI 47-49: T1+ET WR=62.6%  BB WR=54.7%  → T1+ET domina (-7.9pp)
CI 49-50: T1+ET WR=61.1%  BB WR=58.4%  → T1+ET leve ventaja
────────────────── TRANSICIÓN CI=50 ──────────────────
CI 50-52: T1+ET WR=58.8%  BB WR=59.3%  → BBdual toma delantera
CI 52-54: T1+ET WR=56.8%  BB WR=61.0%  → BBdual domina (+4.2pp)
CI 56-58: T1+ET WR=61.5%  BB WR=66.0%  → BBdual domina (+4.5pp)
CI 58-60: T1+ET WR=61.3%  BB WR=65.5%  → BBdual domina (+4.1pp)
CI 60-62: T1+ET WR=63.3%  BB WR=69.6%  → BBdual domina (+6.3pp)
CI > 62:  BBdual WR=72.0%              → solo BBdual
```

### 6.4 Distribución de régimen (17 símbolos × 13.2 meses)

```
T1ET  (CI<45):   26.9%  → 43.4 trades/mes
GRAY  (45-62):   70.1%  → zona sin modelo hasta ahora
BBDUAL (CI>62):   3.0%  → 33.7 trades/mes
```

### 6.5 Potencial con zona gris habilitada

```
Sistema actual (solo CI>62):       N=88.6/mes  WR=66.5%  +$559/mes
+ CI 59-62 (validado, activar 1°): N=55/mes    WR=67.5%  +$342/mes adicional
+ CI 55-59 (validar primero):      N=153/mes   WR=65.9%  +$841/mes adicional
Techo teórico (zona gris completa): N≈297/mes            +$3,556/mes
```

---

## 7. Plan de implementación — estado actual

```
FASE 1 — Prerequisitos motor ✅ COMPLETO
  ✅ signal.types.ts: 'BB_DUAL_V2' en SignalSource (scanner + motor)
  ✅ colibri.config.ts: source?: SignalSource, ci14?, bb_mid?
  ✅ zone-router.ts: ciToZone() + isCoherentWithZone()
  ✅ ColibriRegimeService: cache lazy CI14, integrado en colibri.module.ts
  ✅ colibri.service.ts: check de coherencia paso 3.65
  ✅ ColibribbdualService: ruta separada BB_DUAL_V2 con ThesisWatcher base

FASE 2 — Completar prerequisitos ✅ COMPLETO (2026-06-03)
  ✅ Bifurcación live-operations → DECISIÓN: NO separar carpetas
       Motivo: trade_id con prefijo de estrategia es suficiente para trazabilidad
       Reemplaza la separación por carpetas — grep por ID encuentra todo
  ✅ ThesisWatcher tick 2 → conectado a ColibriGuard.escalatePressure()
       Tick 1: warning | Tick 2: guard.escalatePressure() (score 2, 8min) | Tick 3: closeMarket
  ✅ ColibriGuard integrado en BB_DUAL_V2
       guard.start() post-entrada con config relajada (score 4, 20min, 4 velas)
       onGuardClose() limpia thesisMap + sharedState
       ColibriGuardModule importado en ColibribbdualModule
  ✅ colibri-params.json: sección bb_dual agregada en los 17 símbolos
       { enabled: false, capital: 200, leverage: 10, sl_pct: 1.0,
         stale_threshold_pct: 0.35, thesis_break_grace_ticks: 3 }
  ✅ ColibriGuardService.escalatePressure() — nuevo método API pública
       Parchea umbrales de pressure en caliente sobre posición abierta
       Llamado desde ThesisWatcher tick 2 cuando tesis se debilita
  ✅ Reconciler: gap cerrado — limpiar ThesisWatcher + guard al cerrar externamente
       Detecta estrategia por prefijo trade_id (COL-BB- vs COL-T1ET-)
       Llama bbDual.onPositionClosed() + colibriGuard.stop() para BB_DUAL_V2
       Llama colibriGuard.stop() como seguridad para T1+ET también

FASE 2b — Trazabilidad live-operations ✅ COMPLETO (2026-06-03)
  ✅ Prefijos de trade_id renombrados:
       T1+ET:     COL-T1ET-YYYYMMDD-SYMBOL-DIR-XXXX
       BB_DUAL_V2: COL-BB-YYYYMMDD-SYMBOL-DIR-XXXX
  ✅ trade_id en registro OPEN de pressure-1m (antes solo en filename)
  ✅ trade_id en cada línea de peak2-quality (antes: sin trade_id)
  ✅ trade_id en cada línea de lpsy (antes: sin trade_id)
  ✅ EntryFilterContext.tradeId — fluye desde pending/signal al rsi-pattern.filter
  ✅ squeeze-state.json movido a live-operations/colibri/squeeze/squeeze-state.json
  
  Búsqueda cruzada: grep "COL-T1ET-20260603-SOLUSDT-SHORT-1234" live-operations/**/*
  encuentra pressure-1m, peak2-quality, lpsy, trades, events en un solo comando.

FASE 3 — bb-scanner-v2 (nuevo proceso PM2) ← PRÓXIMO
  ☐ Estructura: scripts/bb-scanner/ — mismo patrón que scripts/scanner/
      main.ts: bootstrap genérico (idéntico al ema-scanner)
      bb-dual-detector.ts: lee /squeeze/:sym, evalúa gates BB_DUAL_V2
        Gates: sqzOn=false, CI>50, precio toca bbUpper/bbLower,
               mecha≥40% en dirección, btcBias no contrario, hourUTC<18
        Calcula: tp_pct = |entry - bbMid| / entry × 100
                 bb_dual = true si fast4x4 (período=4, std=4) también roto
      bb-dual-dedup.ts: cooldown 90min por symbol+direction (NO por sqzDur)
        Persiste en live-operations/scanner-bb-dedup-state.json
      ecosystem.config.js: proceso PM2 'bb-scanner-v2', mismo env que ema-scanner
  ☐ 1 símbolo piloto: ATOM (WR=79%, N=2/mes)
  
  PENDIENTE — Bonus fast4x4 (capital premium):
    Cuando el scanner detecta bb_dual=true (ambas bandas rotas):
      → señal premium: capital $300 en lugar de $200
      → registrar en el trade: bb_dual_bonus: true para análisis posterior
    No activar todavía — esperar 20+ trades base para comparar
    Implementar: bb_dual field ya está en ColibriSignal, solo falta
    que colibri-bb-dual.service lea bb_dual=true y use capital premium desde params

FASE 4 — Piloto y validación
  ☐ Activar ATOM únicamente
  ☐ Monitorear 20+ trades reales
  ☐ Comparar WR real vs backtest 71.5%
  ☐ Si WR real ≥ 65% → escalar a OP + AVAX + DOT

FASE 5 — Zona gris (CI 59-62)
  ☐ Con datos reales de Fase 4 validados
  ☐ Bajar threshold a CI>59 en bb-scanner-v2
  ☐ CI 55-59 solo si CI 59-62 confirma en producción
```

---

## 8. Pendientes de arquitectura — mesa de trabajo

### 8.0 Log de régimen en terminal ✅ IMPLEMENTADO (2026-06-03)

Al arrancar el motor, se emite un bloque estilizado por símbolo mostrando CI14 actual,
zona de régimen y qué estrategia está activa/inactiva. Si en cualquier señal posterior
el CI cambia de zona, se emite el mismo bloque con tag "← CAMBIO DE RÉGIMEN".

```
┌─ 🟢 COLIBRÍ RÉGIMEN ─────────────────────────────────────┐
|  SOLUSDT  CI14=44.2  →  T1+ET EXCLUSIVO
|  ─────────────────────────────────────────────────────────
|  T1+ET     ✅ ACTIVO    (momentum post-squeeze, failure swing RSI)
|  BB_DUAL   ❌ INACTIVO  (mean-reversion lateral, toque de banda)
|  CI<50→T1ET  50-56→gris-T1ET  56-62→gris-BB  >62→BB_DUAL
└──────────────────────────────────────────────────────────┘
```

ALERT machine-readable: `ALERT:COLIBRI:REGIME sym=X ci14=Y zone=Z reason=STARTUP|CHANGE`

### 8.1 Hysteresis de cambio de régimen — pendiente de diseño y mesa de trabajo

**El problema:** el CI14 puede oscilar entre dos zonas en períodos cortos (ej: 48-52 rebota
entre T1ET_ONLY y T1ET_PREFERRED). El sistema actual cambia de régimen en cada señal que
encuentra un CI diferente — esto puede generar flip-flop y confusión operativa.

**Propuesta pendiente de validar:**

1. **Tiempo mínimo entre cambios:** no cambiar de zona hasta que el nuevo CI se mantenga
   estable por ≥ 3 ticks consecutivos (3 × 60s = 3 min). El `ColibriRegimeService` ya
   tiene cache TTL 60s — agregar un contador de ticks estables por zona.

2. **Zona de transición explícita:** cuando CI oscila en 48-52, declarar
   `zone = TRANSITION` durante las primeras N velas. En TRANSITION:
   - No emitir ningún nuevo trade (modelo en pausa)
   - Mostrar en terminal: "⏳ COLIBRÍ RÉGIMEN — TRANSICIÓN (esperando estabilización)"
   - Timeout: si después de 2h sigue en TRANSITION → asumir zona nueva como confirmada

3. **Rangos por zona** (a validar con datos reales):
   - T1ET → BB_DUAL: requiere CI > 56 por 3+ ticks (no solo CI > 50)
   - BB_DUAL → T1ET: requiere CI < 50 por 3+ ticks (no solo CI < 56)
   - Esto añade hysteresis de ±6 puntos CI en cada dirección

Activar después de tener 20+ trades reales y poder observar los cambios de régimen en producción.

### 8.2 Time stop BB_DUAL_V2 — pendiente de diseño

El backtest valida 10 velas 15m (2.5h) como time stop máximo. No está implementado.

Opciones de implementación:
A) Dentro de ThesisWatcher: trackear `openTs` en `ThesisState` y cerrar market si
   `Date.now() - openTs > 10 * 15 * 60 * 1000`
B) Dentro de ColibriGuard: usar `pressureNoProgressMinutes` como proxy (ya existe)
   — el time stop "no progress" en 20min es más agresivo, cubre parcialmente

Recomendación: opción A directamente en ThesisWatcher — es un cierre por tiempo,
no por presión, y mantiene la separación de concerns. El guard maneja momentum adverso;
el ThesisWatcher maneja régimen y tiempo.

Activar después de cerrar el scanner y tener los primeros trades reales.

### 8.3 Capital premium fast4×4 (bb_dual bonus) — listo para activar

El campo `bb_dual: true` ya fluye del bb-scanner-v2 al motor en el payload.
El motor lo recibe en `ColibriSignal.bb_dual`.

**Qué falta:** una línea en `colibri-bb-dual.service.ts` al calcular `effectiveCapital`:
```typescript
const effectiveCapital = result.bbDual
  ? bbDualParams.capital_premium ?? bbDualParams.capital  // $300 si fast4×4
  : bbDualParams.capital;                                 // $200 base
```
Y agregar `capital_premium: 300` en `colibri-params.json` por símbolo piloto.

**Cuándo activar:** después de 20+ trades base validados — para poder comparar
WR y PnL con y sin bonus antes de escalar el capital.

### 8.4 Piloto ATOM — activar primer trade real

Cuando se decida iniciar producción BB_DUAL_V2, el único cambio necesario es:
```json
// colibri-params.json → ATOMUSDT → bb_dual:
"enabled": true   ← cambiar de false a true
```
El scanner ya corre, el motor ya está preparado. Solo este flag habilita la ejecución.

---

## 9. Pendientes de arquitectura futura (post-cierre productivo)

### 9.1 MongoDB / Mongoose migration

Cuando el modelo esté cerrado y validado en producción, migrar los JSON a esquemas Mongoose:
- `capital-state.json` → Schema CapitalState
- `colibri-params.json` → Schema ColibriParams
- `colibri-state.json` → Schema ColibriPosition
- Archivos de live-operations → colecciones indexadas por fecha + symbol + strategy

**Condición:** después de que el ciclo JSON esté completamente validado. La estructura actual ya es prácticamente un schema — el mapeo es directo. No cambiar lógica de negocio, solo la capa de persistencia. Resultado: interfaz gráfica conectada sin nuevas abstracciones.

### 9.2 TP T1+ET → ~2%

Los datos de producción avalan que ~2% TP supera el 1% actual para T1+ET. Es una calibración, no una refactorización. Activar después de cerrar el ciclo productivo con BB_DUAL_V2.

### 9.3 Signal flip

Cuando llega señal opuesta con score alto mientras hay posición abierta → cerrar la posición actual y entrar en la contraria. Pendiente post-30 trades reales para tener suficiente data.

### 9.4 Sizing proporcional (Colibrí)

Pool de capital que crece con ganancias + sizing proporcional al pool. Backtest: +$2,476 vs +$888 fixed, DD 7.1%. Activar cuando Diego lo pida explícitamente.

---

## 9. Arquitectura de archivos — motor (mapa completo)

```
scripts/motor/src/
  colibri/
    colibri.config.ts          ← ColibriSignal, COLIBRI_SYMBOLS, tipos
    colibri.service.ts         ← onSignal() T1+ET, pending queue, rsi pattern
    colibri.module.ts          ← wiring de todos los módulos
    colibri.controller.ts      ← POST /signal, GET /state, DELETE /pending/:sym
    colibri-analytics.service.ts
    rsi-trend-watcher.ts

    colibri-regime/
      zone-router.ts           ← ciToZone(), isCoherentWithZone(), tipos
      colibri-regime.service.ts ← cache lazy CI14, getZone(), getSnapshot()

    colibri-bb-dual/
      colibri-bb-dual.module.ts
      colibri-bb-dual.service.ts ← handleSignal(), ThesisWatcher, stale check

    bb-ema-filters/
      filter.types.ts          ← filtros per-símbolo T1+ET (applyBbEmaFilter)

    filters/
      sol.filter.ts, near.filter.ts, ... (17 archivos)
      [cada uno tiene rama T1ET calibrada con backtest]
      [rama BB_DUAL_V2 por símbolo: PENDIENTE agregar]

    entry-filters/
      entry-filter.module.ts   ← cadena activa: [RsiPatternFilter]
      entry-filter.service.ts
      rsi-pattern.filter.ts    ← failure swing M1/M2/M3/M1Early, stale checks
      [solo aplica a T1+ET — BB_DUAL no pasa por acá]

    forming-candle/            ← worker de vela en formación (T1+ET)
    colibri-guard/             ← presión post-entrada (T1+ET)

  squeeze/
    squeeze.service.ts         ← getSeries() → ci14, sqzOn, bb, slope
    squeeze.controller.ts      ← GET /squeeze/:symbol

  market-regime/
    market-regime.service.ts   ← régimen macro BTC (F&G + BTC 30d) — diferente al CI regime
```

---

## 10. Dudas abiertas y preguntas pendientes

1. **ThesisWatcher tick 2 — interconexión con pressure_1m:**
   ¿Cómo pasa ThesisWatcher la config elevada al pressure? ¿Interfaz HTTP interna, método directo en el service, o evento NestJS? Diseñar antes de implementar.

2. **Umbral de tesis rota:**
   Actualmente `CI < 45`. ¿Debería ser `CI < 50` (cuando sale del régimen BBDUAL)? Con CI=50 el régimen ya es T1ET_PREFERRED — la tesis de BB_DUAL está debilitada pero no rota. Con CI=45 es más conservador. **Pendiente validar con datos reales.**

3. **ThesisWatcher y ganancia parcial:**
   Si en tick 1 el precio ya recorrió el 70% del camino al mid-band (posición en ganancia), ¿tiene sentido dar el mismo tiempo de gracia que si estuviera en pérdida? Propuesta: si `pctConsumed > 0.7` en tick 1 → mover TP al precio actual en lugar de esperar tick 3.

4. **Bifurcación live-operations — ¿cuándo hacer la migración?**
   Recomendación: ANTES de tener cualquier trade BB_DUAL en producción. Si se hace después hay que migrar archivos existentes.

5. **Rama BB_DUAL_V2 en filters/ por símbolo:**
   Los 17 archivos `xxx.filter.ts` tienen lógica calibrada para T1+ET. Para BB_DUAL_V2 cada filtro necesita una rama separada (las reglas de hora, vol, mecha son distintas). Actualmente los filtros per-símbolo en `bb-ema-filters/filter.types.ts` y en `filters/` son solo para T1+ET. La rama BB_DUAL_V2 va en los `filters/xxx.filter.ts` individuales según source:
   ```typescript
   export function filterATOM(signal: ColibriSignal): FilterResult {
     if (signal.source === 'BB_DUAL_V2') return filterATOM_bbdual(signal);
     // lógica T1+ET existente...
   }
   ```
   PENDIENTE implementar para los símbolos piloto (ATOM, OP, AVAX, DOT).

6. **bb-scanner-v2 — dedup:**
   El scanner nuevo necesita dedup propio por tiempo (90min por símbolo+dirección). No puede usar el dedup del ema-scanner-v2 (que limpia en sqzOn=false — exactamente el estado permanente de BB_DUAL). Diseñar dedup por cooldown de tiempo, persistido en JSON propio: `bb-scanner-dedup-state.json`.

---

## 11. Scripts de backtest — referencia

```
scripts/backtesting/pilar2-direccional/ema-bb-compare/
  bb-dual-v2-ci-sweep.cjs      ← CI 50-62 con TOUCH/REJECT/MECHA/BOTH
  bb-dual-v2-extended.cjs      ← Fast band, vol, BTC bias, hora
  bb-dual-v2-final.cjs         ← Configs finales (A-F) validadas
  combined-all-strategies.cjs  ← T1+ET + BBdual combinado con régimen tracking
  ci-layers-both-models.cjs    ← 11 capas CI 45-62, ambos modelos simultáneos
```

Todos leen de `sim/data/SYMBOL-15m.json` (klines históricos). BTC 4h bias se fetcha live desde Binance en el momento del backtest.

---

*Documento generado 2026-06-02. Actualizar con cada cambio de arquitectura significativo.*
