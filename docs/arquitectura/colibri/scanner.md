# Colibrí Scanner — Detección de señales BB

## Estado: ACTIVO (proceso PM2 `colibri-scanner`)

Archivo: `scripts/monitor/colibri-scanner.cjs`
Config PM2: `ecosystem.config.cjs` → `args: '--symbols=SOLUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,LINKUSDT,SUIUSDT'`

---

## Rol en el sistema

El scanner es el **único punto de entrada** de señales a Colibrí. Es un proceso Node.js independiente del motor NestJS — si el motor cae y vuelve, el scanner sigue corriendo y reintenta el POST en el siguiente tick.

```
colibri-scanner (PM2, Node.js puro)
  ↓  POST /colibri/signal  (cada vez que detecta BB touch)
motor NestJS (PM2, proceso separado)
```

---

## Ciclo de ejecución — cada 1 minuto

```
Para cada símbolo EN PARALELO:
  1. Fetch 15m klines (120 velas) — precio + vol
  2. Fetch 1h klines (150 velas) — RSI 1h
  3. Fetch BTC 4h klines (100 velas) — bias macro
  4. Fetch funding rate (premiumIndex)
  5. Fetch order book depth (20 niveles) — obRatio

  → Calcular indicadores
  → Evaluar señal BB
  → Si hay señal: POST /colibri/signal al motor
  → Siempre: emitir [TICK] a stdout
```

Después de procesar todos los símbolos: esperar hasta el próximo minuto completo (no `setInterval` fijo — compensa el tiempo de fetching).

---

## Double Bollinger Bands — parámetros

```javascript
bbFast = calcBB(opens15.slice(0,-1), period=4, stdMult=4)   // abre en opens, excluye vela viva
bbSlow = calcBB(closes15.slice(0,-1), period=20, stdMult=2)  // cierra en closes, excluye vela viva
```

**¿Por qué dos BB?**
- bbFast (4,4): sensible a movimientos bruscos — detecta extensiones de corto plazo
- bbSlow (20,2): banda estándar — da contexto del rango actual

**Señal SHORT** (precio toca banda superior):
```
precio_actual > bbFast.upper  AND  precio_actual > bbSlow.upper
AND  wick_top > 0.2% del rango  (hay rechazo real, no solo toque)
```

**Señal LONG** (precio toca banda inferior):
```
precio_actual < bbFast.lower  AND  precio_actual < bbSlow.lower
AND  wick_bottom > 0.2% del rango
```

La vela "live" (en formación) se excluye de los cálculos BB — se usan solo velas cerradas para evitar señales que desaparecen cuando la vela cierra.

**Detección 1m virtual:** al detectar el toque en la vela 15m viva, el scanner usa el precio 1m para calcular un punto de entrada más favorable que esperar al cierre de la vela 15m. Mejora promedio: 0.20-0.23% en el precio de entrada.

---

## Datos calculados por símbolo

| Campo | Cálculo | Uso en motor |
|---|---|---|
| `rsi15m` | RSI Wilder 14 sobre cierres 15m | Filtro per-símbolo, pattern detection |
| `rsi1h` | RSI Wilder 14 sobre cierres 1h | RSI 1h gate (40-60 dinámico) |
| `btcBias` | SMC swing bias sobre 4h BTC | Filtro per-símbolo |
| `volRatio` | vol_vela / avg_20_velas | Filtro per-símbolo |
| `mechaPct` | (wick_adverso / rango_total) × 100 | Filtro per-símbolo |
| `bb_pct` | (price - bbSlow.mean) / (bbSlow.upper - bbSlow.mean) | Análisis post-trade |
| `funding` | funding rate % | Filtro per-símbolo (algunos) |
| `obRatio` | bid_vol / ask_vol (depth 20) | Análisis post-trade |
| `smcContext` | swing bias 1h + 4h (via motor SMC service) | Per-símbolo filters |

**SMC context:** el scanner calcula un SMC básico (pivots 4h) para el `btcBias`. El SMC completo del par (smc4hBias, smc1hBias para smcContext en los filtros) es calculado por el motor NestJS en el momento de procesar la señal.

---

## Formato de señal enviada al motor

```json
{
  "symbol": "SUIUSDT",
  "direction": "SHORT",
  "score": 0,
  "entry": 3.847,
  "tp": 3.808,
  "sl": 3.885,
  "volRatio": 1.83,
  "mechaPct": 12.4,
  "btcBias": "BEARISH",
  "rsi15m": 58.3,
  "rsi1h": 54.7,
  "hourUTC": 14,
  "monthUTC": 5,
  "funding": 0.0012,
  "bb_pct": 0.412,
  "obRatio": 0.94
}
```

El `score` del scanner es siempre 0 — el scoring real lo hace el filtro per-símbolo en el motor.

---

## Logs stdout

```
[TICK] 2026-05-29T14:12 btc=BEAR | SOLUSDT:63.2rsi|BEAR | NEARUSDT:58.1rsi|BEAR | SUIUSDT:54.7rsi|BEAR
[POST] SUIUSDT SHORT score=0 → motor:accepted
[POST] NEARUSDT LONG score=0 → motor:rejected (posición abierta)
[START] colibri-scanner syms=SOLUSDT,NEARUSDT,... interval=1min motor=localhost:7331
[ERR] SUIUSDT fetch error: connect ECONNREFUSED — motor caído
```

---

## Agregar un nuevo símbolo

1. Agregar a `ecosystem.config.cjs` → `args: '--symbols=...,NUEVOUSDT'`
2. `pm2 reload ecosystem.config.cjs --only colibri-scanner`
3. Verificar que aparece en el siguiente `[TICK]`

El scanner no necesita conocer el filtro del símbolo — esa lógica vive en el motor.
