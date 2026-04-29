# Modelo Colibrí — SMC + Double BB (Scalping 2h)

> **Estado:** validado en backtest SHORT (abr 2025 – abr 2026, 365 días, SOLUSDT)
> **Basado en:** misma arquitectura que Ojo de Halcón (`pilar2-smc-bb-2026-04.cjs`)
> **Diferencia clave:** ventana de salida 2h en vez de 24h — scalping de movimientos locales

---

## Concepto

Colibrí es la versión scalping del modelo SMC+BB. Misma lógica de detección, parámetros de salida radicalmente más cortos. El objetivo no es capturar tendencias sino aprovechar **extensiones locales en 15m** que revierten en el mismo día.

```
[15m] Double BB toca banda → señal candidata
[1h]  SMC bias alineado + OB o CHoCH → filtro estructural
[4h]  BTC macro bias → discriminador para LONG
[Claude] Evalúa snapshot → ENTRAR / ESPERAR / SKIP
[MAX 2h] Si no llegó a TP/SL en 8 velas 15m → cierre manual
```

**Diferencia con Ojo de Halcón:**
| | Ojo de Halcón | Colibrí |
|---|---|---|
| TP | 4% | **2%** |
| SL | 2% | **1%** |
| Tiempo máximo | 24h (96 velas 15m) | **2h (8 velas 15m)** |
| Trailing Stop | deshabilitado | **deshabilitado** |
| Leverage default | 7x | **15x** |
| Chart en UI | 1h | **15m** |
| Frecuencia | ~9 trades/mes (Claude) | **~8 trades/mes (Claude SHORT)** |

---

## Parámetros del modelo

### Salidas (diferencia principal vs Ojo de Halcón)

| Parámetro | Valor | Descripción |
|---|---|---|
| `--tp` | 2 | Take Profit 2% |
| `--sl` | 1 | Stop Loss 1% |
| `--max-candles` | 8 | Máximo 8 velas 15m = 2h |
| `--ts-act` | 50 | Trailing Stop deshabilitado |
| `--leverage` | 15 | Leverage default |

> ⚠️ **Trailing Stop deshabilitado — hallazgo crítico:**
> Con TS activación 1% y callback 0.8%, el precio toca +1% y si retrocede mínimo sale en +0.2%.
> El SL siempre cobra -1% completo → avg_win ≈ avg_loss → R:R 0.99x → modelo inviable.
> Sin TS: R:R 1.22x, modelo mecánico SHORT positivo (+$0.17/trade). Nunca activar TS en Colibrí.

### Signal detection (igual que Ojo de Halcón)

| Parámetro | Valor |
|---|---|
| `--bb-fast-per` | 4 |
| `--bb-fast-std` | 4 |
| `--bb-slow-per` | 20 |
| `--bb-slow-std` | 2 |
| `--wick-min` | 0.2 |
| `--smc-pivot` | 5 |
| `--ob-tol` | 0.01 |

---

## Comandos

### 1. Backtest Colibrí SHORT (validado)

```bash
node scripts/backtesting/pilar2-direccional/experiments/pilar2-smc-bb-2026-04.cjs \
  --symbol=SOLUSDT \
  --days=365 \
  --leverage=15 \
  --capital=100 \
  --direction=SHORT \
  --tp=2 --sl=1 \
  --max-candles=8 \
  --mode=colibri \
  --export --populate
```

Output: `binance-front/public/pilar2/smcbb-SOLUSDT-colibri-trades.json` + `smcbb-SOLUSDT-15m-candles.csv`

### 2. Populate standalone (recalcular decisiones Claude)

```bash
node scripts/backtesting/pilar2-direccional/experiments/populate-claude-responses.cjs \
  --symbol=SOLUSDT --mode=colibri
```

---

## Resultados del backtest (365 días, SOLUSDT, abr 2025 – abr 2026)

> Capital fijo: **$100/trade** | Leverage: **15x** | MAX_TIME: **8 velas (2h)**

### SHORT — Modelo mecánico puro

| Métrica | Valor |
|---|---|
| Trades | 289 (23.8/mes) |
| Win rate (incl. MAX_TIME) | **45.7%** |
| PnL total | **+$48.45** ✅ |
| PnL/trade | +$0.17 |
| R:R | 1.22x |
| Expectancy | +$0.17/trade |
| Salidas | 24 TP · 91 SL · 174 MAX_TIME |

### SHORT — Con filtro Claude

| Métrica | Valor |
|---|---|
| Aprobados | **101 / 289** (35%) |
| WR TP/(TP+SL) | 26.3% |
| PnL total | **+$157.06** ✅ |
| PnL/trade | **+$1.55** |
| Mejora vs mecánico | **+3.2x** |

### Proyección en producción con $500 capital × 15x

| Escenario | Trades/mes | PnL/mes est. |
|---|---|---|
| Solo mecánico SHORT | ~24 | +$4/mes |
| Claude aprobados SHORT | **~8** | **+$12/mes** |
| Claude aprobados × capital ($500) | ~8 | **+$60/mes est.** |

> ⚠️ Proyección lineal sobre backtest 1 año. Sin compounding ni drawdown tracking.

### LONG — Estado actual

| Métrica | Valor |
|---|---|
| Estado | ❌ No validado — pendiente calibración separada |
| PnL LONG mecánico (BOTH run) | -$474 sobre 365 días |
| Causa probable | Ventana 2h insuficiente para rebotes en macro bajista |

**Conclusión LONG:** el contexto abr 2025 - abr 2026 incluye un bear de -48% en SOL.
En esas condiciones, los rebotes LONG de 2% no se sostienen en 2h. Pendiente probar
en períodos alcistas o con MAX_TIME extendido a 4h.

---

## Criterios de decisión Claude (populate-claude-responses.cjs)

Los criterios son los mismos que Ojo de Halcón — el populate no diferencia por modo.
Ajustes pendientes para Colibrí:

| Criterio | Estado actual | Ajuste propuesto |
|---|---|---|
| RSI SHORT ≥ 65 | en uso | Probar ≥ 60 — extensión local se da antes |
| Pump 24h ≥ 5% | en uso | Considerar remover — scalping no necesita pump grande |
| Hora veto 18-24h UTC | en uso | Mantener |

> Pendiente: calibrar populate específico para Colibrí y medir impacto en PnL.

---

## Arquitectura de archivos

```
scripts/backtesting/pilar2-direccional/
└── experiments/
    └── pilar2-smc-bb-2026-04.cjs   ← backtest unificado (--mode=colibri activa parámetros)

binance-front/
└── public/pilar2/
    ├── smcbb-SOLUSDT-colibri-trades.json  ← export Colibrí (separado de Ojo de Halcón)
    └── smcbb-SOLUSDT-15m-candles.csv      ← velas 15m para chart Colibrí
```

---

## Diferencias operativas vs Ojo de Halcón

| Aspecto | Ojo de Halcón | Colibrí |
|---|---|---|
| Señal trigger | BB 15m toca banda | Igual |
| Filtro SMC | 1h bias + OB/CHoCH | Igual |
| Ejecución | MARKET o LIMIT | LIMIT 0.1% a favor si es posible |
| Cierre si no llena en 30s | No aplica | **Cancelar y reevaluar** |
| Monitor post-entrada | monitor-v2.cjs (24h) | Misma lógica, timeout 2h |
| Trades simultáneos | 1 a la vez | **Posible tener 2 activos** (scalping) |
| Reinversión | Al llegar a $50 PnL acumulado | Igual |

---

## Changelog

### v2026-04-28 — Primera versión validada (SHORT)

- **Backtest:** 365 días SOLUSDT, SHORT only, $100 × 15x, tp=2% sl=1% max=2h
- **Resultado mecánico:** +$48.45 (+$0.17/trade) — primer modelo mecánico SHORT positivo
- **Resultado Claude:** +$157.06 (+$1.55/trade) — 3.2x mejora sobre mecánico
- **Hallazgo TS:** TS activ=1% cb=0.8% destruye R:R (avg_win ≈ avg_loss). Deshabilitado.
- **LONG:** no validado en este período. Pendiente calibración.
- **Infra:** `--mode=colibri` genera archivos separados sin tocar Ojo de Halcón.
  Export: `smcbb-SOLUSDT-colibri-trades.json` + `smcbb-SOLUSDT-15m-candles.csv`

---

## Experimentos pendientes

- [ ] Calibrar populate para Colibrí: RSI threshold 60 en vez de 65, remover requisito pump 24h ≥5%
- [ ] Validar LONG en período alcista (abr–oct 2025) con MAX_TIME=8
- [ ] Probar MAX_TIME=16 (4h) — más tiempo para resolver el trade, menos señales cortadas
- [ ] Test en ADA — menor volatilidad, ¿mejora el SHORT en períodos laterales?
- [ ] Test en vivo con Ojo de Halcón V2 adaptado: detector → Claude → monitor 2h → cierre
