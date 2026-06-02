# BB Dual v2 — Modelo Final Validado

**Estado:** Backtest validado — 17 símbolos, 13.2 meses  
**Fecha:** 2026-06-02  
**Fuente:** bb-dual-v2-final.cjs + bb-dual-v2-ci-sweep.cjs

---

## Modelo base — Config C

```
GATES (todos obligatorios):
  1. sqzOn = false          → no hay squeeze activo (T1+ET territorio)
  2. CI > 62                → Fibonacci — lateral puro confirmado
  3. hi >= bbUpper (SHORT)  → precio toca banda superior slow (20×2)
     lo <= bbLower (LONG)   → precio toca banda inferior slow (20×2)
  4. wickTop >= 40% (SHORT) → mecha de rechazo confirma que el precio volvió adentro
     wickBot >= 40% (LONG)
  5. btcBias != contra      → BTC no contradice (BEARISH ok SHORT, BULLISH ok LONG, NEUTRAL ok ambos)
  6. hourUTC < 18           → excluir sesión US tardía (18-23h daña en lateral)

PARÁMETROS:
  BB slow:   período=20, std=2  (señal primaria)
  CI:        período=14
  TP:        SMA20 mid-band (target natural en mean-reversion)
  Time stop: 10 velas 15m (2.5h — si no llega al mid-band, cerrar)
  SL:        1% desde entrada
  Capital:   $200 × 10x leverage → WIN/LOSS = $20

RESULTADOS (17 símbolos, 13.2m, datos reales):
  N = 33.7 trades/mes
  WR = 71.5%
  PnL = +$258/mes
```

---

## Bonus de calidad — Fast 4×4 (el "dual" real)

La segunda banda del modelo. Cuando el precio rompe TANTO la banda slow (20×2) como la banda fast (4×4) simultáneamente, la extensión es extrema en dos escalas de tiempo:

```
BB fast: período=4, std=4
  → Mide volatilidad de las últimas 4 velas con threshold de 4 desvíos
  → En CI>62 (lateral quieto), la fast band es muy sensible
  → Romper ambas bandas = evento estadísticamente raro en lateral = rebote casi seguro

bb_dual = hi >= bbFastUpper (SHORT) / lo <= bbFastLower (LONG)

Resultados de Config F (CI>62 + MECHA + FAST4x4 + BTC_ALIGN_NEU):
  N = 8.0 trades/mes
  WR = 77.9%
  → 9.4pp más WR que la base
  → Señal "premium" — activar con capital aumentado
```

### Aplicación en producción

```typescript
// Scanner envía en la señal:
{
  source: 'BB_DUAL_V2',
  bb_dual: true,    // si ambas bandas rotas simultáneamente (fast 4×4)
  bb_pct: ...,      // posición relativa en la slow band
  session: 'EU'|'ASIA'|'US_EARLY'
}

// Filtro per-símbolo puede usar bb_dual para scoring extra:
// bb_dual=true → conviction ALTA → capital $300 (vs $200 base)
// bb_dual=false → conviction MEDIA → capital $200
```

---

## Resultados por símbolo — Config C

| Símbolo | N/mes | WR | $/mes | SHORT WR | LONG WR |
|---|---|---|---|---|---|
| AVAX | 1.3 | **80.0%** | +$9 | 100% | 66.7% |
| ATOM | 2.0 | **79.2%** | +$21 | 92.3% | 63.6% |
| OP | 2.5 | **78.6%** | +$24 | 86.7% | 69.2% |
| NEAR | 1.7 | 75.0% | +$12 | 83.3% | 70.0% |
| DOT | 2.5 | 75.0% | +$21 | 77.8% | 73.7% |
| APT | 2.5 | 74.2% | +$23 | 64.7% | 85.7% |
| SEI | 2.2 | 74.1% | +$20 | 71.4% | 76.9% |
| SOL | 1.4 | 73.3% | +$11 | 66.7% | 77.8% |
| SUI | 2.0 | 73.1% | +$18 | 72.7% | 73.3% |
| LINK | 1.4 | 72.2% | +$12 | 75.0% | 70.0% |
| ARB | 2.0 | 70.4% | +$17 | 69.2% | 71.4% |
| PENDLE | 1.7 | 68.4% | +$11 | 77.8% | 60.0% |
| INJ | 1.7 | 66.7% | +$11 | 50.0% | 76.9% |
| WLD | 1.8 | 66.7% | +$11 | 63.6% | 70.0% |
| RUNE | 2.2 | 68.0% | +$14 | 60.0% | 73.3% |
| TIA | 2.4 | 67.7% | +$17 | 70.6% | 64.3% |
| LDO | 2.3 | 58.6% | +$8 | 58.8% | 58.3% |
| **TOTAL** | **33.7** | **71.5%** | **+$258** | | |

---

## Sistema combinado — T1+ET + BB dual v2

```
Sin solapamiento garantizado:
  T1+ET activa cuando:  CI < 45  (momentum post-squeeze)
  GRAY ZONE:            CI 45-62 (ningún modelo — zona de transición)
  BB dual v2 activa:    CI > 62  (lateral puro Fibonacci)

Resultados combinados (17 símbolos, 13.2m):
  T1+ET:        46/mes  WR=66.0%  $+292/mes
  BB dual v2:   34/mes  WR=71.5%  $+258/mes
  ─────────────────────────────────────────
  TOTAL:        80/mes  WR≈68.5%  $+550/mes
  
Con capital boost en bb_dual=true (Fast4x4):
  ~$380-600/mes estimado (depende de frecuencia Fast4x4)
```

---

## Distribución de tiempo por régimen (17 símbolos × 13.2m)

```
T1+ET activo (CI<45):       27.2% del tiempo  → 605 trades filtrados
GRAY ZONE (CI 45-62):       36.4% del tiempo  → sin modelo hoy
BB dual v2 (CI>62):         36.4% del tiempo  → 445 trades filtrados Config C
```

La GRAY ZONE (36.4%) es el territorio sin cubrir. Si se baja el threshold a CI>55:
- Agrega ~19 trades/mes más en BB dual v2 (TOUCH)
- WR baja de 71.5% a ~65% (acceptable)
- Explorar en futura iteración post-validación en producción

---

## Diferencias clave v1 → v2

| Aspecto | BB dual v1 | BB dual v2 |
|---|---|---|
| CI gate | ❌ ninguno | ✅ CI > 62 |
| Squeeze gate | ❌ ninguno | ✅ sqzOn=false |
| Mecha (rechazo) | ❌ ninguno | ✅ wick ≥ 40% |
| BTC bias gate | ✅ scoring | ✅ gate: no-contra |
| Hora gate | ❌ ninguno | ✅ < 18h UTC |
| Fast band | ✅ obligatoria | ✅ scoring bonus |
| TP | 1% fijo | SMA20 mid-band |
| Time stop | ❌ ninguno | ✅ 10 velas |
| WR sin filtros | ~50% | ~68.5% |

---

## Próximos pasos

```
1. Backtest combinado T1+ET + BB dual v2 con régimen tracking
   → ver solapamiento real, distribución mensual, períodos por régimen
   → explorar CI 55-62 gray zone en futura iteración

2. Scanner mínimo viable (misma arquitectura que ema-scanner-v2)
   → leer /squeeze + CI del motor
   → calcular mecha intra-barra
   → enviar bb_dual field (boolean)
   → 1 símbolo piloto: ATOM o OP (WR más alto)

3. Calibración por símbolo con datos reales
   → LDO (58.6%) y PENDLE/INJ/WLD (~67%) son los más débiles
   → con 30+ trades reales: ver si hay horas/bias específicos que mejoren
```
