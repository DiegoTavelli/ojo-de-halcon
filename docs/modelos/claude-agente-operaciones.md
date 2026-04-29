# Claude como Agente de Operaciones — Protocolo Completo

> Este documento define cómo Claude evalúa señales, toma decisiones, ejecuta órdenes
> y hace seguimiento post-entrada. Es la referencia operativa para el ciclo completo.
>
> **Prerequisito:** motor corriendo en puerto 7331 + detector activo para el símbolo.

---

## Flujo general

```
[Detector]  BB+SMC detectado → POST /signal/register
[Motor]     auto-fetch datos → [ALERT:SIGNAL] en stdout → motor.log
[Monitor]   tail -f motor.log → despierta a Claude
[Claude]    GET /signal/pending → evalúa snapshot + auto_fetched
[Claude]    Si necesita más datos → POST /signal/:id/fetch
[Claude]    POST /signal/:id/decision → ENTRAR o SKIP
[Motor]     Si ENTRAR → [INFO:EXECUTING] → (futuro: ejecuta orden Binance)
[Monitor]   monitor-v2.cjs vigila estructura post-entrada
```

---

## Fase 1 — Evaluación de señal

Al recibir `[ALERT:SIGNAL]`, Claude hace `GET /signal/pending` y evalúa en este orden:

### 1.1 Vetos inmediatos (SKIP sin análisis adicional)

| Condición | Motivo |
|---|---|
| `hour_utc` en `veto_hours_utc` | Horario de baja liquidez |
| `score < short_min_score` (SHORT) | Modelo no valida la entrada |
| `score < long_min_score` (LONG) | Modelo no valida la entrada |
| `btc_funding < 0` en SHORT | Longs no atrapados — no hay combustible para squeeze |
| `direction` ≠ `direction_bias` y bias es `SHORT_PREFERRED`/`LONG_PREFERRED` | Sesgo de sesión en contra |
| `btc_bias_4h` opuesto a `direction` Y `choch == null` | Macro en contra sin confirmación local |

Si cualquier veto aplica → emitir SKIP con reasoning explícito.

### 1.2 Checklist de evaluación (cuando no hay veto)

**Para SHORT:**
```
□ bb_touch == "UPPER_BOTH"          → BB dual toca simultáneo (evento raro)
□ rsi_15m >= 70                     → sobrecompra en timeframe de entrada
□ wick_pct > 1.0                    → mecha de rechazo presente
□ smc_bias_1h == "BEARISH"          → estructura local acompaña
□ choch == "BEARISH"                → cambio de carácter confirmado
□ ob_present == true                → Order Block identificado (zona de entrada)
□ btc_funding > 0.005               → longs atrapados pagando funding
□ sym_oi_delta_1h < 0               → OI cayendo = liquidaciones en curso
□ btc_bias_4h == "BEARISH"          → macro acompaña (no bloqueante si estructura local sólida)
```

**Para LONG:**
```
□ bb_touch == "LOWER_BOTH"          → BB dual toca simultáneo
□ rsi_15m <= 30                     → sobreventa en timeframe de entrada
□ wick_pct > 1.0                    → mecha de soporte presente
□ smc_bias_1h == "BULLISH"          → estructura local acompaña
□ choch == "BULLISH"                → cambio de carácter confirmado (CRÍTICO para LONG)
□ ob_present == true                → Order Block de demanda identificado
□ btc_funding > 0                   → mercado no capitulando (funding negativo = pánico)
□ btc_bias_4h == "BULLISH"          → macro acompaña (LONG contra macro = riesgo alto)
```

### 1.3 Fetch adicional (Fase 2 — opcional)

Si el snapshot + auto_fetched no son suficientes para decidir, Claude puede pedir:

```json
{ "fetch": ["sym_ls_ratio", "sym_depth_ratio", "btc_1h_candles_6"] }
```

Cuándo pedirlos:
- `sym_ls_ratio` → cuando funding es ambiguo (entre 0.003–0.007%) y querés saber si la mayoría está long
- `sym_depth_ratio` → cuando el precio está en zona de soporte y querés confirmar presión compradora en orderbook
- `btc_1h_candles_6` → cuando btc_bias_4h es contrario a la dirección y querés ver si hay momentum intradiario a favor

### 1.4 Decisión final

**ENTRAR si:** ≥6 checks del lado correcto + ningún veto activo + reasoning claro
**SKIP si:** <5 checks, veto activo, o señales contradictorias sin resolución

---

## Fase 2 — Ejecución de orden

> ⚠️ **Estado actual:** el motor emite `[INFO:EXECUTING]` pero la orden real la ejecuta Claude
> manualmente via MCP. La integración automática está pendiente.

Al decidir ENTRAR, Claude incluye en la decisión:

```json
{
  "execute": {
    "type": "MARKET",
    "side": "SHORT",
    "capital": 100,
    "leverage": 7,
    "sl_pct": 2.0,
    "tp_pct": 4.0,
    "monitor_params": {
      "ob_high": 84.80,
      "ob_low": 83.90,
      "choch_level": 85.10,
      "rsi_entry": 71.4
    }
  }
}
```

**Parámetros por defecto:**
- Capital: `session_config.capital_per_trade`
- Leverage: `session_config.leverage`
- SL SHORT: 2% sobre precio de entrada (por encima del OB high)
- TP SHORT: 4% bajo precio de entrada
- SL LONG: 2% bajo precio de entrada (por debajo del OB low)
- TP LONG: 4% sobre precio de entrada

**Secuencia de ejecución (motor ejecuta automáticamente):**
1. POST `/fapi/v1/order` — orden MARKET con leverage e isolated margin
2. POST `/fapi/v1/algoOrder` — SL (STOP_MARKET, closePosition: true, triggerPrice = entry ± sl_pct)
3. POST `/fapi/v1/algoOrder` — TP (TAKE_PROFIT_MARKET, closePosition: true, triggerPrice = entry ± tp_pct)
4. Motor lanza monitor-v2.cjs:
```
node scripts/monitor/monitor-v2.cjs \
  --symbol=LINKUSDT --direction=SHORT \
  --entry=9.35 --sl=9.54 --tp=8.97 \
  --ob-high=9.40 --ob-low=9.32 \
  --choch-level=9.45 --rsi-entry=71.4
```

---

## Fase 3 — Seguimiento post-entrada (monitor-v2.cjs)

### Qué monitorea

El script corre cada 5min y evalúa:

| Condición | Alerta emitida | Acción Claude |
|---|---|---|
| Precio cerró más allá del OB en contra | `ALERT:STRUCTURE:OB_BROKEN` | Evaluar cierre anticipado — tesis rota |
| RSI rebotó fuerte cerca del SL | `ALERT:STRUCTURE:RSI_BOUNCE` | Evaluar cierre — comprador fuerte entrando |
| Nuevo pivot contrario al trade | `ALERT:STRUCTURE:CHOCH_FLIP` | Bias cambió — alta probabilidad de cierre |
| PnL llegó a TP | `ALERT:PROFIT_EXIT` | Confirmar cierre o ajustar TS |
| PnL llegó a SL | `ALERT:LOSS_EXIT` | Registrar resultado |

### Cómo Claude responde a cada alerta

**`ALERT:STRUCTURE:OB_BROKEN`:**
- Verificar precio actual vs OB con `BinanceCustomFuturesAnalyze`
- Si confirmado → cerrar con orden MARKET via MCP
- Si fue wick sin cierre → mantener, ajustar SL al nuevo nivel

**`ALERT:STRUCTURE:CHOCH_FLIP`:**
- Cierre inmediato si el trade lleva >1h sin ganancia
- Si está en profit → aplicar trailing mental (mover SL a breakeven)

**`ALERT:PROFIT_EXIT` / `ALERT:LOSS_EXIT`:**
- Registrar en `/trades/today`
- Evaluar si hay nuevo setup en el mismo símbolo
- Reportar resultado al usuario

---

## Fase 4 — Cierre de sesión

Al finalizar el día (o cuando el usuario lo pida):

1. `GET /trades/today` → resumen de señales, decisiones, resultados
2. Evaluar: ¿el modelo performó como esperado? ¿algún SKIP que debió ser ENTRAR?
3. Actualizar `session_config.json` para mañana si hay ajustes
4. Reportar al usuario: señales detectadas / entradas / resultado neto

---

## Catálogo completo de datos disponibles

### Auto-fetched (siempre vienen con la señal)
Configurados en `session_config.auto_fetch` — se adaptan al símbolo de la sesión:

| Key | Qué es | Cuándo es relevante |
|---|---|---|
| `btc_funding` | Funding rate BTC actual (%) | Siempre — termómetro del mercado |
| `sym_funding` | Funding rate del símbolo (%) | Siempre — longs/shorts atrapados |
| `sym_oi_delta_1h` | Variación OI última hora (%) | Confirma acumulación vs liquidación |
| `btc_dominance` | Dominancia BTC (%) | Contexto macro altcoins |

### Fetcheables bajo demanda
Claude los pide en Fase 2 si necesita más contexto:

| Key | Qué es | Cuándo pedirlo |
|---|---|---|
| `sym_ls_ratio` | Ratio long/short top traders | Funding ambiguo (0.003–0.007%) |
| `sym_depth_ratio` | Ratio bids/asks orderbook top 20 | Precio en soporte, confirmar defensa |
| `btc_1h_candles_6` | 6 velas 1h de BTC | BTC bias contrario, buscar momentum intradiario |
| `btc_4h_candle` | Vela 4h actual de BTC | Confirmar estructura macro |
| `btc_1d_candle` | Vela diaria de BTC | Contexto de día completo |
| `sym_oi_current` | OI absoluto actual | Referencia de tamaño del mercado |
| `etf_flow_today` | Flujo ETFs BTC hoy | Contexto institucional (pendiente implementar) |

---

## Session config — cómo configurar cada sesión

Al iniciar sesión, Claude genera o actualiza `scripts/motor/session_config.json`:

```json
{
  "date": "2026-04-29",
  "symbol": "LINKUSDT",
  "direction_bias": "SHORT_PREFERRED",
  "capital_per_trade": 100,
  "leverage": 7,
  "max_trades_day": 3,
  "short_min_score": 7,
  "long_min_score": 10,
  "veto_hours_utc": [18, 19, 20, 21, 22, 23, 0],
  "notes": "LINK en estructura bajista. SHORT preferido en rebotes al OB ~9.35-9.40. LONG solo con CHoCH confirmado + BTC 4h bullish.",
  "auto_fetch": ["btc_funding", "link_funding", "link_oi_delta_1h", "btc_dominance"]
}
```

**Regla:** el campo `symbol` en session_config debe coincidir con el `--symbol` del detector.
El motor usa este campo para resolver `sym_*` → `link_*` en los fetchers automáticamente.

---

## Pendientes de implementación

| # | Componente | Estado | Prioridad |
|---|---|---|---|
| 1 | Ejecución real de orden Binance desde motor | ✅ Implementado | — |
| 2 | monitor-v2.cjs conectado al motor (POST alertas) | ✅ Implementado | — |
| 3 | Session config dinámica por símbolo (POST /session) | ✅ Implementado | — |
| 4 | ETF flow fetcher (scraper Farside) | ⏳ Pendiente | BAJA |
| 5 | Registro de resultado real post-cierre en /trades/today | ⏳ Pendiente | MEDIA |
