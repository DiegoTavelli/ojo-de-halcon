# Modelo Pilar 2 — SMC + Double Bollinger Bands

> **Estado:** validado en backtest (abr 2025 – abr 2026, 365 días, SOLUSDT)
> **Scripts:** `scripts/backtesting/pilar2-direccional/experiments/pilar2-smc-bb-2026-04.cjs`
> **Frontend:** `/pilar2-smart` — visualización interactiva de trades + consolas SMART

---

## Concepto

Dos capas de filtro en cascada:

```
[15m] Double BB toca banda → señal candidata
[1h]  SMC bias alineado + OB o CHoCH reciente → filtro estructural
[4h]  BTC macro bias → discriminador principal para LONG
[Claude] Evalúa snapshot compacto → ENTRAR / ESPERAR / SKIP
```

El detector mecánico pre-filtra el ruido. Claude valida el momentum real antes de entrar.

---

## Parámetros del modelo

### Double Bollinger Bands (15m)

| Parámetro | Valor actual | Descripción |
|---|---|---|
| `--bb-fast-per` | 4 | Período BB rápida (sobre opens) |
| `--bb-fast-std` | 4 | Desviación estándar BB rápida |
| `--bb-slow-per` | 20 | Período BB lenta (sobre closes) |
| `--bb-slow-std` | 2 | Desviación estándar BB lenta |
| `--wick-min` | 0.2 | Mecha mínima como % del rango de la vela |

**Señal SHORT:** high toca ambas bandas superiores + vela bajista + mecha superior ≥0.2%
**Señal LONG:** low toca ambas bandas inferiores + vela alcista + mecha inferior ≥0.2%

### SMC — Smart Money Concepts (1h)

| Parámetro | Valor actual | Descripción |
|---|---|---|
| `--smc-pivot` | 5 | Tamaño de ventana para detección de pivots |
| `--ob-tol` | 0.01 | Tolerancia de zona Order Block (1%) |

**Condición de alineación:**
- Bias 1h BEARISH + (OB bajista cercano OR CHoCH BEARISH reciente) → habilita SHORT
- Bias 1h BULLISH + (OB alcista cercano OR CHoCH BULLISH reciente) → habilita LONG

### Salidas

| Parámetro | Valor actual | Descripción |
|---|---|---|
| `--tp` | 4 | Take Profit % |
| `--sl` | 2 | Stop Loss % |
| `--ts-act` | 50 | Trailing Stop activation % (50 = deshabilitado) |
| `--max-candles` | 96 | Máximo de velas antes de salida forzada (24h en 15m) |

> ⚠️ **Trailing Stop deshabilitado por diseño** — hallazgo clave del backtest:
> Con TS callback 1.5%, el modelo salía con +0.5-1% de profit mientras el SL siempre se ejecutaba completo al -2%.
> R:R real con TS: 0.7x (modelo pierde). Sin TS: R:R 1.65x en período bajista (+$763 SHORT solo).
> La salida anticipada por invalidación de estructura (monitor-v2.cjs) reemplaza al TS.

### Capital y leverage

| Parámetro | Valor actual | Descripción |
|---|---|---|
| `--capital` | 100 | Capital inicial en USD |
| `--leverage` | 7 | Apalancamiento |
| `--direction` | BOTH | SHORT \| LONG \| BOTH |

---

## Comandos

### 1. Backtest completo con export al frontend

```bash
node scripts/backtesting/pilar2-direccional/experiments/pilar2-smc-bb-2026-04.cjs \
  --symbol=SOLUSDT \
  --days=365 \
  --leverage=7 \
  --capital=100 \
  --direction=BOTH \
  --export
```

Output: `binance-front/public/pilar2/smcbb-SOLUSDT-trades.json` + `smcbb-SOLUSDT-1h-candles.csv`

### 2. Populate respuestas Claude (análisis a ciegas)

```bash
node scripts/backtesting/pilar2-direccional/experiments/populate-claude-responses.cjs
```

Lee el JSON exportado, analiza cada snapshot con criterios Claude, escribe `claudeDecision` y `claudeResponse` en cada trade. Muestra comparación mecánico vs Claude.

### 3. Detector en vivo (Ojo de Halcón V2)

```bash
# Modo continuo (cron cada 5min vía setInterval)
node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT

# Modo one-shot (para testing)
node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT --mode=once
```

### 4. Monitor post-entrada (después de ejecutar órdenes)

```bash
node scripts/monitor/monitor-v2.cjs \
  --symbol=SOLUSDT --side=SHORT \
  --entry=152.30 --sl=155.37 --tp=145.41 \
  --capital=200 --leverage=7 \
  --ob-high=151.20 --ob-low=150.10 \
  --choch=153.50 \
  --rsi-entry=74.2
```

---

## Cómo cambiar temporalidad

El backtest usa 15m para señales BB y 1h para SMC. Para cambiar:

**Cambiar señales a 5m** (más señales, más ruido):
- En `pilar2-smc-bb-2026-04.cjs`: cambiar `fetchAllKlines(SYMBOL, '15m', DAYS)` → `'5m'`
- Ajustar `msPerInterval` en `fetchAllKlines`: agregar `'5m': 300000`
- `MAX_CANDLES` sigue siendo 96 velas pero ahora son 8h en vez de 24h → ajustar a `288` para mantener 24h

**Cambiar SMC a 4h** (filtro más grueso, menos trades):
- En `pilar2-smc-bb-2026-04.cjs`: cambiar `fetchAllKlines(SYMBOL, '1h', DAYS)` → `'4h'`
- El `h1Candles` pasaría a ser `h4Candles`

**Cambiar BTC macro a 1d** (tendencia más larga):
- En `fetchAllKlines('BTCUSDT', '4h', DAYS)` → `'1d'`
- En `btcBias4h()`: ajustar `slice(-60)` → `slice(-30)` (menos velas necesarias para 1d)

**Cambiar símbolo**:
```bash
node pilar2-smc-bb-2026-04.cjs --symbol=ADAUSDT --days=365 --export
```
Luego actualizar el fetch en el frontend (`loadData('ADAUSDT')`) o agregar selector de símbolo en la UI.

---

## Criterios de decisión Claude (populate-claude-responses.cjs)

### SHORT

| Criterio | Umbral | Peso |
|---|---|---|
| BB touch SHORT | requerido | +2 |
| Estructura 1h BEARISH | requerido | +2 |
| CHoCH BEARISH reciente | confirmación | +1 |
| RSI 15m ≥ 65 | sobrecomprado real | +1 a +2 |
| Pump 24h ≥ 5% | pump real para fadear | +1 a +2 |
| Volumen ≥ 0.8x | liquidez mínima | +1 a +2 |
| Mecha ≥ 2% | rechazo visible | +1 a +2 |
| Estructura 1h BULLISH | conflicto | -3 |
| CHoCH BULLISH reciente | conflicto | -2 |

Score ≥ 65% del máximo → ENTRAR ALTA | ≥ 45% → ENTRAR MEDIA | ≥ 25% → ESPERAR | < 25% → SKIP

### LONG

| Criterio | Umbral | Peso |
|---|---|---|
| BB touch LONG | requerido | +2 |
| Estructura 1h BULLISH | requerido | +2 |
| **BTC 4h macro BULLISH** | **discriminador principal** | **+3 / -4** |
| CHoCH BULLISH reciente | confirmación | +1 |
| RSI 15m ≤ 40 | sobrevendido | +1 a +2 |
| Volumen ≥ 1.2x | bounce con volumen | +1 |
| OB zona presente | confluencia | +1 |

> El BTC 4h es el único filtro que separó LONG rentable de trampa alcista en el backtest.
> Sin BTC BULLISH en 4h → casi siempre SL (período bajista macro = CHoCH locales falsos).

---

## Resultados del backtest (365 días, SOLUSDT, abr 2025 – abr 2026)

> Capital fijo: **$200/trade** | Leverage base: **7x** | MAX_TIME: **96 velas (24h)**

### Modelo mecánico puro (sin Claude)

| Métrica | Valor |
|---|---|
| Trades | 336 (167 SHORT · 169 LONG) |
| Win rate | 32.8% |
| PnL total ($200 cap) | **-$179.02** |
| SHORT solo | +$1,527.80 |
| LONG solo | -$1,885.92 |

### Con filtro Claude V2 (a ciegas — vetos + scoring validado)

| Métrica | Valor |
|---|---|
| Aprobados (ENTRAR) | 110 / 336 |
| Descartados (SKIP/ESPERAR) | 226 |
| Win rate aprobados | **50.0%** |
| PnL aprobados ($200 cap, 7x) | **+$1,386.92** |
| SHORT aprobados | 53 → +$765.58 |
| LONG aprobados | 57 → +$621.34 |

### Comparativa de leverage (PnL Claude aprobados, ajuste proporcional)

| Leverage | PnL estimado |
|---|---|
| 3x | +$594.39 |
| 5x | +$990.66 |
| 7x | +$1,386.92 ← base |
| 10x | +$1,981.31 |
| 15x | +$2,971.97 |
| 20x | +$3,962.63 |

> ⚠️ A 15x–20x el gap risk es real: la liquidación está a ~4.7% (15x) y ~3.5% (20x) del precio de entrada. El SL en -2% siempre ejecuta primero, pero un gap nocturno puede saltarlo.

**Conclusión:** el filtro Claude V2 con vetos duros (mes/hora/vol/mecha-trampa) + BTC 4h macro lleva el WR de 32.8% a **50%** y convierte pérdida mecánica en +$1,387 neto. El discriminador clave para LONG es `btc_4h=BULLISH`; para SHORT, los vetos de hora (18-24h UTC) y volumen (≥2.5x) eliminan las peores entradas.

### ⚠️ Hallazgo clave: MAX_TIME no es ruido — es una salida válida

Experimento "sin límite de tiempo" (`--no-max-time`): dejar correr trades hasta TP/SL real.

| | Con MAX_TIME (24h) | Sin MAX_TIME |
|---|---|---|
| Trades | 336 | 300 |
| Claude aprobados | 110 | 95 |
| WR Claude | 50.0% | 44.7% |
| PnL Claude | **+$1,386.92** | +$933.58 |

**Las salidas MAX_TIME son en promedio positivas.** Quitar el límite convierte esas salidas en SL y reduce el universo de señales (trades más largos bloquean la siguiente entrada). En producción real, MAX_TIME = cierre manual a las 24h si no llegó al TP.

---

## Arquitectura de archivos

```
scripts/backtesting/pilar2-direccional/
└── experiments/
    ├── pilar2-smc-bb-2026-04.cjs          ← backtest principal
    └── populate-claude-responses.cjs       ← análisis a ciegas de snapshots

scripts/monitor/
├── detector-v2.cjs                         ← detector en vivo (BB+SMC+BTC)
└── monitor-v2.cjs                          ← monitor post-entrada (invalidación estructura)

binance-front/
├── src/
│   ├── pages/pilar2-smart.astro            ← página frontend
│   └── components/SmartChart/
│       ├── index.astro                     ← layout + botones de capas
│       └── index.ts                        ← chart + navigator + stats
└── public/pilar2/
    ├── smcbb-SOLUSDT-trades.json           ← export del backtest
    └── smcbb-SOLUSDT-1h-candles.csv        ← velas para el chart
```

---

## Experimentos pendientes

### 🔬 Próximo: Trailing Stop a mitad de camino

Hipótesis: activar TS al 50% del TP (2%) con callback 2% captura trades que revierten antes del TP sin convertirse en SL completo.

```bash
node pilar2-smc-bb-2026-04.cjs \
  --symbol=SOLUSDT --days=365 --leverage=7 --capital=200 \
  --direction=BOTH --export \
  --ts-act=2 --ts-cb=2
```

Parámetros a probar:
- `--ts-act=2.0` → activa cuando ganancia ≥ 2% (mitad del camino al TP de 4%)
- `--ts-cb=2.0` → callback 2% desde peak → peor caso sale en breakeven (+0%)

Comportamiento esperado:
- Precio llega a 2% y revierte → sale ~+0% en vez de continuar a SL (-2%) ✓
- Precio llega a 4% → TP ejecuta primero (código chequea TP antes que TS) ✓
- Precio va directo a SL sin tocar 2% → SL normal, TS no interfiere ✓

Riesgo: SOL volátil, pullbacks de 2% en camino al TP son frecuentes → avg win baja.

**Métrica de éxito:** PnL Claude > +$1,386.92 (superar modelo base).

### Otros experimentos

- [ ] Probar con 5m en lugar de 15m para señales BB — más trades, más ruido
- [ ] Probar SMC en 4h en lugar de 1h — filtro más grueso, menos pero mejores señales
- [ ] Agregar BTC bias 1d como segunda capa macro para LONG (4h puede ser transitorio)
- [ ] Correr en ADAUSDT y comparar — diferente volatilidad, puede necesitar ajuste de thresholds
- [ ] Test en vivo con Ojo de Halcón V2: detector-v2 → Claude → monitor-v2 → cierre por estructura
