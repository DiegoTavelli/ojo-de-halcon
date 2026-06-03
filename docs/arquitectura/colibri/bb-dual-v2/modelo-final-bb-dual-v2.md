# BB Dual v2 — Modelo Final Validado

**Estado:** Backtest completo — listo para integración piloto  
**Fecha:** 2026-06-02  
**Backtests:** bb-dual-v2-ci-sweep, bb-dual-v2-extended, bb-dual-v2-final, combined-all-strategies, ci-layers-both-models

---

## 1. El modelo validado — Config C

```
GATES OBLIGATORIOS (todos deben cumplirse):
  1. sqzOn = false          → no hay squeeze activo  
  2. CI > 62                → Fibonacci — lateral puro confirmado
  3. hi >= bbUpper (SHORT)  → precio toca banda superior slow (20×2)
     lo <= bbLower (LONG)
  4. wickTop >= 40% (SHORT) → mecha de rechazo intra-vela
     wickBot >= 40% (LONG)
  5. btcBias != contra      → BTC no contradice la dirección
  6. hourUTC < 18           → excluir sesión US tardía (18-23h UTC)

PARÁMETROS:
  BB slow:    período=20, std=2  (señal primaria)
  TP target:  SMA20 mid-band al momento de la señal  ← NO el 1% fijo
  Time stop:  10 velas 15m (2.5h máximo)
  SL:         1% desde entrada
  Capital:    $200 × 10x → WIN/LOSS = $20

RESULTADOS VALIDADOS (17 símbolos, 13.2m):
  N = 33.7 trades/mes  |  WR = 71.5%  |  PnL = +$258/mes
```

---

## 2. Bonus calidad — Fast 4×4 (el "dual" real)

```
BB fast: período=4, std=4
  Cuando precio rompe AMBAS bandas (slow 20×2 + fast 4×4):
    → extensión extrema en dos escalas de tiempo
    → rebote casi seguro en CI>62
    → señal premium: capital +$100 (→ $300 en vez de $200)

Config F (CI>62 + MECHA + FAST4x4 + BTC_ALIGN_NEU):
  N = 8.0/mes  |  WR = 77.9%  |  $+88/mes
  → 9.4pp sobre base

En la señal: bb_dual: true cuando ambas bandas rotas
En producción: conviction ALTA → $300 | sin fast: conviction MEDIA → $200
```

---

## 3. Distribución de regímenes y zona gris (CRÍTICO)

```
Distribución real (17 símbolos × 13.2 meses):
  T1ET  (CI<45):   26.9%  → 43.4 trades/mes filtrados
  GRAY  (45-62):   70.1%  → zona sin modelo hasta ahora
  BBDUAL (CI>62):   3.0%  → 33.7 trades/mes filtrados
```

### Punto de transición CI=50 — validado con capas

```
CI 45-47: T1+ET WR=58.8%  BB WR=52.9%  → T1+ET domina (-5.9pp)
CI 47-49: T1+ET WR=62.6%  BB WR=54.7%  → T1+ET domina (-7.9pp)
CI 49-50: T1+ET WR=61.1%  BB WR=58.4%  → T1+ET leve ventaja
────────────────────────── PUNTO DE TRANSICIÓN ≈ CI 50
CI 50-52: T1+ET WR=58.8%  BB WR=59.3%  → BBdual toma delantera
CI 52-54: T1+ET WR=56.8%  BB WR=61.0%  → BBdual domina (+4.2pp)
CI 56-58: T1+ET WR=61.5%  BB WR=66.0%  → BBdual domina (+4.5pp)
CI 58-60: T1+ET WR=61.3%  BB WR=65.5%  → BBdual domina (+4.1pp)
CI 60-62: T1+ET WR=63.3%  BB WR=69.6%  → BBdual domina (+6.3pp)
CI > 62:  BBdual WR=72.0%              → solo BBdual
```

**Switch natural:**
```
CI < 50  → solo T1+ET  (BBdual daña 5-8pp WR)
CI 50-56 → ambos modelos activos (BBdual en ligera ventaja)
CI > 56  → solo BBdual (T1+ET pierde fuerza)
```

### Potencial con zona gris habilitada

```
Sistema actual (sin zona gris):
  N=88.6/mes  |  WR=66.5%  |  $+559/mes

Sistema extendido (con zona gris CI 50-62):
  + CI 59-62: N=55/mes  WR=67.5%  $+342/mes   ← validado, activar primero
  + CI 55-59: N=153/mes WR=65.9%  $+841/mes   ← validar con piloto antes

Techo teórico (si toda la zona gris funciona igual):
  N≈297/mes  |  $+3,556/mes combinado
```

---

## 4. Resultados por símbolo — Config C (CI>62)

| Símbolo | N/mes | WR | $/mes | SHORT | LONG |
|---|---|---|---|---|---|
| AVAX | 1.3 | **80%** | +$9 | 100% | 67% |
| ATOM | 2.0 | **79%** | +$21 | 92% | 64% |
| OP | 2.5 | **79%** | +$24 | 87% | 69% |
| NEAR | 1.7 | 75% | +$12 | 83% | 70% |
| DOT | 2.5 | 75% | +$21 | 78% | 74% |
| APT | 2.5 | 74% | +$23 | 65% | 86% |
| SEI | 2.2 | 74% | +$20 | 71% | 77% |
| SOL | 1.4 | 73% | +$11 | 67% | 78% |
| SUI | 2.0 | 73% | +$18 | 73% | 73% |
| LINK | 1.4 | 72% | +$12 | 75% | 70% |
| ARB | 2.0 | 70% | +$17 | 69% | 71% |
| INJ | 1.7 | 67% | +$11 | 50% | 77% |
| WLD | 1.8 | 67% | +$11 | 64% | 70% |
| PENDLE | 1.7 | 68% | +$11 | 78% | 60% |
| RUNE | 2.2 | 68% | +$14 | 60% | 73% |
| TIA | 2.4 | 68% | +$17 | 71% | 64% |
| LDO | 2.3 | 59% | +$8 | 59% | 58% |
| **TOTAL** | **33.7** | **71.5%** | **+$258** | | |

**Piloto recomendado:** ATOM, OP, AVAX — WR más alto, N suficiente.

---

## 5. Puntos críticos de integración — Analista (2026-06-02)

> *"No conectaría BB Dual v2 como una señal más dentro del flujo actual sin separar ruta."*

### 5.1 RSI pattern filter — INCOMPATIBLE sin source-aware routing

El `rsi-pattern.filter.ts` fue calibrado para T1/ET (RSI 1h neutral 40-60). BB Dual v2 es mean-reversion lateral — sus señales pueden tener RSI 1h en extremos (>65 para SHORT), que el filtro vetaría como "contra tendencia". **Si BB_DUAL_V2 pasa por el mismo RSI gate que T1/ET, el edge validado desaparece.**

**Fix requerido:** el filtro ya distingue por `signal.source`. Agregar lógica específica:
```typescript
// rsi-pattern.filter.ts — ya tiene la estructura
if (ctx?.signalSource === 'BB_DUAL_V2') {
  // skip RSI 1h gate — BB dual opera en extremos por diseño
  // mantener stale adverso (precio no debe alejarse contra dirección)
  // skip stale favorable (precio en banda = ancla válida)
}
```

### 5.2 signal.types.ts — ampliar SignalSource

```typescript
// Actual:
export type SignalSource = 'T1' | 'ET';

// Requerido:
export type SignalSource = 'T1' | 'ET' | 'BB_DUAL_V2';
```

### 5.3 signal-dedup.ts — lógica incompatible en lateral

El dedup actual limpia cuando `sqzOn=false`. Para BB Dual v2 eso genera reemisiones repetidas en lateral (el squeeze está off por definición en CI>62). **Necesita dedup por tiempo/vela/régimen**, no por estado de squeeze.

**Fix:** crear dedup separado en bb-scanner-v2 basado en cooldown de tiempo (90min) independiente del estado de squeeze.

### 5.4 colibri-params.json — TP fijo vs mid-band

```json
// Actual (T1+ET):
"tp_pct": 1.0   ← TP fijo 1%

// BB Dual v2 requiere:
// TP = distancia precio→SMA20 al momento de la señal (dinámico)
// Esto NO existe en el executor actual
```

**Fix:** dos opciones:
1. El scanner calcula `tp_pct` dinámico = `(bbMid - entry) / entry * 100` y lo envía en la señal
2. El motor detecta `source === 'BB_DUAL_V2'` y usa `signal.bb_mid` para el TP en vez del porcentaje fijo

Opción 1 es más simple — el scanner ya conoce `bbMid` al calcular `bbPct`.

### 5.5 Filtros por símbolo — source-aware

Los `xxx.filter.ts` tienen vetos calibrados para T1/ET o heredados de BB dual v1. Para BB Dual v2 necesitan segmentarse por `signal.source`:

```typescript
// Ejemplo en sol.filter.ts:
export function filterSOL(s: ColibriSignal): FilterResult {
  if (s.source === 'BB_DUAL_V2') return filterSOL_bbdual(s);
  return s.direction === 'SHORT' ? filterSOL_short(s) : filterSOL_long(s);
}

function filterSOL_bbdual(s: ColibriSignal): FilterResult {
  // Lógica específica para mean-reversion lateral
  // Vetos propios (hora, vol) calibrados con backtest BB dual v2
}
```

### 5.6 Trazabilidad — signal_source en trades

Agregar `signal_source` al estado/trades para medir T1, ET y BB_DUAL_V2 separados en producción. Sin esto no se puede validar si el modelo real se comporta como el backtest.

---

## 6. Arquitectura del scanner (heredada de ema-scanner-v2)

```
bb-scanner-v2 (nuevo PM2 independiente)
│
│  tick cada 60s por símbolo:
├─ GET /squeeze/:symbol   → motor (sqzOn, CI14, sqzDur, bb.upper, bb.lower, bb.mid)
│
├─ [GATE 1] sqzOn = false?     → NO → skip
├─ [GATE 2] CI > 50?           → NO → skip (zona T1+ET)
├─ precio toca bbUpper/bbLower? → NO → skip
├─ mecha >= 40% en dirección?   → NO → skip
├─ btcBias no contrario?        → NO → skip
├─ hourUTC < 18?                → NO → skip
│
├─ CI > 62?  → bb_dual_zone=true  (señal de máxima calidad)
│   CI 50-62? → bb_dual_zone=false (zona gris — activar en Fase 2)
│
├─ fast4x4 rompe también? → bb_dual=true  (capital premium $300)
│
├─ calcular tp_pct dinámico = (bbMid - entry) / entry × 100
│
└─ POST /colibri/signal
     source: 'BB_DUAL_V2'
     bb_dual: boolean
     bb_pct: calculado real
     bb_mid: SMA20 al momento
     tp_pct: dinámico (distancia al mid-band)
     mechaPct, funding, btcBias, hourUTC, ci14, sqzOn
```

---

## 7. Diferencias v1 → v2

| Aspecto | BB dual v1 | BB dual v2 |
|---|---|---|
| CI gate | ❌ ninguno | ✅ CI > 62 (switch a 50) |
| Squeeze gate | ❌ ninguno | ✅ sqzOn=false |
| Mecha (rechazo) | ❌ ninguno | ✅ wick ≥ 40% |
| Hora gate | ❌ ninguno | ✅ < 18h UTC |
| Fast band | ✅ obligatoria | ✅ opcional (capital boost) |
| TP | 1% fijo | SMA20 mid-band dinámico |
| Time stop | ❌ ninguno | ✅ 10 velas 15m |
| Dedup | por squeeze state | por tiempo (90min) |
| Source en señal | ❌ undefined | ✅ 'BB_DUAL_V2' |
| RSI gate motor | igual que T1/ET | bypass (source-aware) |
| WR sin filtros | ~50% | 68.5% (CI>62) |

---

## 8. Plan de implementación

```
FASE 1 — Prerequisitos motor (antes de cualquier scanner)
  □ signal.types.ts: agregar 'BB_DUAL_V2' a SignalSource
  □ rsi-pattern.filter.ts: bypass RSI 1h gate para BB_DUAL_V2
  □ colibri.service.ts: soporte tp_pct dinámico desde señal (source=BB_DUAL_V2)
  □ Filtros por símbolo: agregar rama source==='BB_DUAL_V2'
    Prioridad: ATOM, OP, AVAX, DOT (piloto)
  □ signal_source en trades/estado para trazabilidad separada

FASE 2 — Scanner mínimo viable (después de motor listo)
  □ Estructura: mismo patrón que ema-scanner-v2 (TypeScript, PM2 standalone)
  □ Lee /squeeze/:sym del motor (CI, sqzOn, bbMid, bbUpper, bbLower)
  □ Calcula mecha, bb_dual, tp_pct dinámico localmente
  □ Dedup propio por tiempo (90min) independiente del squeeze state
  □ Envía POST /colibri/signal con todos los campos nuevos
  □ 1 símbolo piloto: ATOM (WR=79%, N=2/mes) — 2 semanas antes de escalar

FASE 3 — Piloto y validación
  □ Activar ATOM solamente
  □ Monitorear 20+ trades reales
  □ Comparar WR real vs backtest (71.5% esperado)
  □ Validar que tp_pct dinámico se ejecuta correctamente
  □ Si WR real ≥ 65%: escalar a OP + AVAX + DOT

FASE 4 — Zona gris (CI 59-62)
  □ Con datos reales de Fase 3 validados:
  □ Bajar threshold a CI>59 en el scanner
  □ Medir WR adicional en zona CI 59-62 (backtest: 67.5%)
  □ CI 55-59 solo si CI 59-62 confirma en producción

FASE 5 — Escala completa
  □ 17 símbolos activos
  □ Calibrar filtros per-símbolo con datos reales
  □ Evaluar zona gris completa (CI 50-62)
```

---

## 9. Notas sobre los números

Los $559/mes (combinado CI>62) y el potencial $3,556/mes (con zona gris) son **brutos de backtest**. No incorporan:
- Fees de trading (~0.02% × 2 = 0.04% por trade → ~$8/mes a 100 trades)
- Funding rate en posiciones abiertas (variable)
- Slippage en entradas LIMIT (~0.05%)
- Fills parciales en mercados ilíquidos
- Impacto del RSI engine / worker en el timing de entrada
- Cooldown de 90min entre señales (reduce N real)

El **RSI engine en producción** actúa como filtro adicional — el WR real puede ser 3-7pp más alto que el backtest, pero el N será menor (no todas las señales confirman el failure swing). En T1+ET la diferencia fue ~+4pp WR en producción vs backtest.

---

## 10. Referencias

- Backtest scripts: `scripts/backtesting/pilar2-direccional/ema-bb-compare/`
  - `bb-dual-v2-ci-sweep.cjs` — CI 50-62 con TOUCH/REJECT/MECHA/BOTH
  - `bb-dual-v2-extended.cjs` — Fast band, vol, BTC bias, hora
  - `bb-dual-v2-final.cjs` — Configs finales validadas
  - `combined-all-strategies.cjs` — T1+ET + BBdual combinado con régimen tracking
  - `ci-layers-both-models.cjs` — Capas CI 45-62, ambos modelos simultáneos
- Análisis externo: `docs/reporte-analisis-seguridad/reporte-ejecutivo-20260602.md`
- Mesa de trabajo: `docs/arquitectura/colibri/bb-dual-v2/mesa-de-trabajo-bb-dual-v2.md`
- Scanner de referencia: `scripts/scanner/` (ema-scanner-v2)
