# Live Data — Estructura de datos en producción

## Directorio base: `scripts/motor/data/live-operations/colibri/`

```
live-operations/colibri/
├── trades/                    ← registros de trades cerrados
│   └── YYYY-MM-DD.json        ← un archivo por día
├── pressure-1m/               ← snapshots 1m por trade abierto
│   └── YYYY-MM-DD/
│       └── COL-YYYYMMDD-SYMBOL-DIR-PRICE.jsonl
└── archives/                  ← histórico archivado
    ├── 5m-snapshots/          ← velas 5m del contexto de entrada
    │   └── YYYY-MM-DD/
    │       └── SYMBOL.jsonl
    └── pressure-1m/           ← pressure logs archivados
        └── YYYY-MM-DD/
            └── COL-....jsonl
```

---

## trades/YYYY-MM-DD.json — trade log diario

Array de objetos. Se actualiza en tiempo real: se escribe al abrir y se completa al cerrar.

### Campos completos (trade cerrado)

```json
{
  "trade_id":      "COL-20260529-NEARUSDT-SHORT-7913",
  "entry_trigger": "15M",
  "exit_source":   "binance_tp",
  "exit_class":    "profit",
  "ts_open":       "2026-05-29T09:42:37.982Z",
  "ts_close":      "2026-05-29T11:01:41.833Z",
  "symbol":        "NEARUSDT",
  "direction":     "SHORT",
  "entry":         2.513,
  "exit":          2.48,
  "tp":            2.48,
  "sl":            2.538,
  "qty":           1193,
  "pnl_usd":       37.89,
  "pnl_net_usd":   36.41,
  "fees_usd":      1.4793,
  "outcome":       "TP_HIT",

  "score":         3,
  "conviction":    "MEDIA",
  "score_effective": 5,
  "score_adj":     2,
  "queue_wait_ms": 0,

  "rsi_15m_entry":   53.89,
  "rsi_1h_entry":    56.95,
  "vol_entry":       0.63,
  "mecha_entry":     15.2,
  "btc_bias":        "BEARISH",
  "hour_utc":        9,
  "funding_entry":   0.0011,
  "bb_pct_entry":    0.386,

  "rsi_phase_entry":     "PEAK2_FOUND",
  "rsi_swing_peak1":     64.41,
  "rsi_swing_pullback":  48.28,
  "rsi_swing_rsi_now":   61.40,

  "smc_swing_bias":       "BULLISH",
  "smc_nearest_ob_dist":  -4.658,
  "smc_nearest_ob_type":  "BEARISH",
  "smc_last_choch_bias":  "BULLISH",

  "ctx_label":                null,
  "ctx_score":                null,
  "ctx_oversold_plateau":     null,
  "ctx_choch_1h":             null,
  "ctx_nearest_bullish_ob_dist": null,
  "ctx_require_peak2":        null
}
```

### Campos clave para análisis

| Campo | Para qué |
|---|---|
| `rsi_phase_entry` | Calidad del setup — PEAK2_FOUND vs CONFIRMED |
| `score_effective` | Score total incluyendo ajuste SignalContext |
| `rsi_swing_peak1/pullback` | Magnitud del failure swing |
| `smc_swing_bias` | Contexto estructural en el momento de entrada |
| `ctx_require_peak2` | Si se necesitó esperar peak2 (setup más complejo) |
| `bb_pct_entry` | Profundidad del toque BB (0=band, 1=mid) |
| `queue_wait_ms` | Tiempo que estuvo en pending antes de entrar |

---

## pressure-1m/YYYY-MM-DD/COL-...-SYMBOL-DIR-PRICE.jsonl

Snapshots de cada vela 1m evaluada durante un trade activo. Un archivo por trade.

### Formato

```jsonl
{"type":"OPEN","symbol":"NEARUSDT","direction":"SHORT","entryPrice":2.513,"baseline":70133,"baseline5m":609296,"mode":"ACTIVE"}
{"t":0,"dir":"bear","net":-0.281,"vol":248732,"vsBase":3.55,"body":0.833,"clv":-0.833,"price":2.501,"exitScore":0,"cvdRunning":-1.362,"wouldExit":false}
{"t":1,"dir":"bull","net":0.338,"vol":103097,"vsBase":1.47,"body":0.6,"clv":0.2,"price":2.503,"exitScore":0.5,"cvdRunning":-1.024,"wouldExit":false}
...
{"type":"CLOSE","outcome":"UNKNOWN","candles":80,"durationMin":79,"cvdFinal":-1.2}
```

### Campos por vela

| Campo | Descripción |
|---|---|
| `t` | Minuto desde apertura del trade |
| `dir` | Dirección de la vela: `bull`, `bear`, `doji` |
| `net` | NTI: (takerBuy - takerSell) / vol → [-1, +1] |
| `vol` | Volumen de la vela |
| `vsBase` | vol / baseline_1m_promedio |
| `body` | Cuerpo real / rango total → [0, 1] |
| `clv` | Close Location Value → [-1, +1] |
| `price` | Precio de cierre de la vela |
| `exitScore` | Score acumulado de condiciones de salida |
| `cvdRunning` | CVD acumulado desde apertura |
| `wouldExit` | Si `exitScore ≥ threshold` en este tick |

**`outcome: "UNKNOWN"` en el CLOSE:** indica que el trade fue cerrado por Binance (TP/SL) mientras pressure monitoring estaba activo, no por pressure. Es el caso normal cuando el trade funciona bien.

---

## Uso de los datos — análisis post-hoc

### Ver todos los trades del día

```bash
node -e "
const t = require('./scripts/motor/data/live-operations/colibri/trades/2026-05-29.json');
t.forEach(t => console.log(t.trade_id, t.outcome, t.pnl_net_usd));
"
```

### Analizar CVD de un trade específico

```bash
# Ver evolución del CVD y momentos de riesgo
node -e "
const fs = require('fs');
const lines = fs.readFileSync('scripts/motor/data/live-operations/colibri/pressure-1m/2026-05-29/COL-20260529-NEARUSDT-SHORT-7913.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const candles = lines.filter(l => l.t !== undefined);
console.log('cvdFinal:', candles.at(-1)?.cvdRunning);
console.log('maxExitScore:', Math.max(...candles.map(c => c.exitScore)));
console.log('wicks adversos (vsBase>2):', candles.filter(c => c.vsBase > 2 && c.dir !== 'doji').length);
"
```

### Segmentación para calibrar filtros

Los campos `rsi_15m_entry`, `smc_swing_bias`, `hour_utc`, `mecha_entry`, `vol_entry` permiten replicar el análisis de la matriz de filtros directamente sobre trades reales de producción (vs el backtest histórico).

Mínimo sugerido: 30 trades por símbolo para segmentación confiable.
