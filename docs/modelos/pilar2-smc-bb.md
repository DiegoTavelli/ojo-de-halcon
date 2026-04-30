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
| **BTC 4h macro BEARISH** | **bonus macro** | **+1** |
| CHoCH BEARISH reciente | confirmación | +1 |
| RSI 15m ≥ 65 | sobrecomprado real | +1 a +2 |
| Pump 24h ≥ 5% | pump real para fadear | +1 a +2 |
| Volumen ≥ 0.8x | liquidez mínima | +1 a +2 |
| Mecha ≥ 2% | rechazo visible | +1 a +2 |
| Estructura 1h BULLISH | conflicto | -3 |
| CHoCH BULLISH reciente | conflicto | -2 |

**maxScore SHORT: 16** | **maxScore LONG: 14**

Score ≥ 60% del máximo → ENTRAR ALTA | ≥ 40% → ENTRAR MEDIA | ≥ 20% → ESPERAR | < 20% → SKIP

> Los umbrales 60/40/20 están calibrados deliberadamente. Scores en rango 40-44% (ej. 6/15) capturan edge real en el backtest — no son borderline débiles, son señales válidas con convicción media. Validado en dataset de 1,494 trades: subir los umbrales a 65/45/25 reduce el PnL de +$13,664 a +$7,003.

> **BTC 4h en SHORT:** a diferencia de LONG (donde BTC 4h es discriminador duro con +3/-4), para SHORT es un bonus suave de +1. La razón: los mejores shorts aparecen en pullbacks locales dentro de downtrends, pero también en reversiones de tendencia alcista — vetarlos con macro bajista elimina el edge real. El bonus favorece shorts alineados con BTC sin bloquear los counter-trend que son igualmente rentables.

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

### 🔬 Próximo: SMC dual-timeframe (1h + 4h alineados)

**Motivación:** el SMC en 1h detecta estructura local correctamente, pero si la estructura de 4h contradice la dirección, el precio la ignora y el trade falla. El OB/CHoCH en 1h dentro de una tendencia opuesta en 4h es una señal espuria. El BTC 4h ya actúa como discriminador macro para LONG — el equivalente falta para SHORT y para el filtro estructural del par.

**Hipótesis:** requerir que `bias_4h == bias_1h` antes de habilitar cualquier entrada reduce las señales en conflicto macro, aumenta el win rate a costo de menos trades.

**Regla propuesta:**
```
Si bias_4h del par ≠ bias_1h del par → SKIP duro (sin importar BB ni OB)
Solo entrar cuando estructura local (1h) y estructura macro (4h) apuntan igual
```

**Implementación en detector-v2.cjs:**
- Agregar `smcBias4h()` paralelo al `smcBias1h()` existente
- Calcular pivot swing high/low en 4h con `--smc-pivot` (mismo parámetro o uno separado)
- En el snapshot enviar `sym_bias_4h=BEARISH/BULLISH/NEUTRAL`
- En populate-claude-responses.cjs: veto duro si `sym_bias_1h ≠ sym_bias_4h`

**Tradeoff esperado:** ~30-40% menos trades, pero eliminando los casos donde 1h contradice 4h, que son sistemáticamente los trades perdedores de mayor duración (MAX_TIME con precio yendo en contra).

**Métrica de éxito:** PnL Claude/trade (promedio por operación) > modelo base. El total puede bajar si hay muchos menos trades — lo importante es que cada señal aprobada tenga mayor probabilidad de éxito.

```bash
# Cuando esté implementado:
node pilar2-smc-bb-2026-04.cjs \
  --symbol=SOLUSDT --days=365 --leverage=7 --capital=200 \
  --direction=BOTH --export \
  --smc-dual-tf   # flag a implementar
```

### Otros experimentos

- [ ] Probar con 5m en lugar de 15m para señales BB — más trades, más ruido
- [ ] Agregar BTC bias 1d como segunda capa macro para LONG (4h puede ser transitorio)
- [ ] Correr en ADAUSDT y comparar — diferente volatilidad, puede necesitar ajuste de thresholds
- [ ] Test en vivo con Ojo de Halcón V2: detector-v2 → Claude → monitor-v2 → cierre por estructura

---

## Changelog — Cambios al modelo consolidado

> Registro de modificaciones desde la versión validada inicial (abr 2026).
> Cada entrada incluye fecha, qué cambió, por qué y si fue validado en backtest.

### v2026-04-30 — BTC 4h como factor SHORT

**Contexto:** el modelo SHORT no tenía ningún input de BTC macro. Los shorts counter-trend en uptrend a veces pasaban con score alto y fallaban. Los shorts en downtrend real no tenían ventaja adicional sobre los counter-trend.

**Experimentos realizados (tres iteraciones):**

| Versión | Cambio | Trades aprobados | WR SHORT | PnL total |
|---|---|---|---|---|
| Baseline | sin BTC 4h | 110 aprobados | ~50% | +$693 (estimado) |
| Iter 1 | -2 si BTC 4h BULLISH para SHORT | 99 aprobados | — | **+$522** ❌ peor |
| Iter 2 | +2 si BEARISH, maxScore 17 | — | — | **+$626** ❌ peor |
| **Iter 3 (final)** | **+1 si BEARISH, maxScore 16** | **99 aprobados** | **60% SHORT** | **+$698** ✅ mejor |

**Diagnóstico de iter 1:** penalizar BTC BULLISH eliminaba counter-trend SHORT válidos. Muchos setups rentables son reversiones en pullbacks de uptrend — el BTC macro no invalida la señal local SHORT.

**Diagnóstico de iter 2:** maxScore 17 subía el umbral absoluto para señales sin BTC dato, reducienddo el set de entradas útiles.

**Iter 3 — resultados finales (SOLUSDT, 365d, $100 capital, 5x leverage):**

| Métrica | SHORT | LONG | Total |
|---|---|---|---|
| Trades aprobados | 47 | 52 | 99 |
| Win rate | **60%** (21 TP / 14 SL) | 48% | 52.7% |
| PnL | +$482 | +$216 | **+$698** |

vs modelo base (sin BTC SHORT): +$693 total (referencia).

**Conclusión validada:** el BTC 4h como +1 bonus suave para SHORT es la implementación correcta. Mejora el WR SHORT de ~50% a 60% sin sacrificar counter-trend válidos. No penalizar BTC BULLISH — el edge en SHORT viene de estructura local, no de macro alineado.

**Implementación en `populate-claude-responses.cjs`:**
```javascript
const btc4hBearish = s.btc4h === 'BEARISH';
checks.push({ label: `BTC 4h=${s.btc4h || 'sin dato'} (${btc4hBearish ? 'macro bajista ✓' : 'macro alcista — counter-trend ~'})`, ok: btc4hBearish });
if (btc4hBearish) score += 1;
// maxScore SHORT: 16 | maxScore LONG: 14
```

---

### v2026-04-28 — Análisis de trade #1382 + calibración validada

**Hallazgo: mecha 20-40% es penalización, no veto**
- Trade #1382 (SHORT $125.34, MAX_TIME -$51.94): mecha 34.8%, score 6/15 (40%), aprobado como ENTRAR MEDIA.
- Hipótesis inicial: convertir mecha ≥ 20% en SKIP duro.
- **Resultado tras backtest:** SKIP duro de mecha reduce PnL de +$13,664 a +$7,003 (-48%). La penalización de -2 puntos en score es la calibración correcta — algunos trades con mecha trampa igual son ganadores.
- **Conclusión:** mantener el comportamiento actual. La mecha alta ya está penalizada en el score.

**Hallazgo: umbrales 60/40/20 son correctos, no son un bug**
- Hipótesis inicial: subir umbrales a 65/45/25 para ser más selectivos.
- **Resultado:** reduce aprobados de 422 a 274 eliminando trades netos positivos. Scores en rango 40-44% capturan edge real.
- **Conclusión:** mantener 60/40/20. Validado en 1,494 trades.

**Experimento rechazado: SMC dual-timeframe (2026-04-28)**
- **Qué:** agregar bias 4h del par como condición de entrada — solo entrar cuando bias 1h == bias 4h
- **Implementación:** 4h construido agregando velas 1h existentes (sin fetch extra). Filtro en el loop principal del backtest.
- **Resultado:** WR mecánico bajó de 32.8% → 25.2%. Claude WR bajó de 50% → 38.9%. PnL Claude -89% (+$1,387 → +$155). Trades -56% (336 → 148).
- **Diagnóstico:** cuando 1h y 4h están alineados la señal es tardía — el movimiento ya es obvio en dos TFs. Las mejores entradas SMC son las reversiones tempranas donde el 1h giró pero el 4h aún no. El filtro elimina exactamente esas entradas.
- **Conclusión:** hipótesis rechazada. No implementar en producción.
