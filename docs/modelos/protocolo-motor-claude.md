# Protocolo Motor ↔ Claude — Diseño del Canal Bidireccional

> **Estado:** diseño aprobado — implementación pendiente
> **Objetivo:** hacer del motor el agente personal de Claude en producción — sin tokens en reposo,
> decisiones enriquecidas con datos de mercado en tiempo real bajo demanda.

---

## El problema que resuelve

El flujo actual del detector es **unidireccional**: el motor emite un snapshot y espera la decisión.
El snapshot fue calibrado para backtest. En vivo hay contexto crítico que cambia la decisión
y que hoy requiere llamadas MCP directas (tokens) o queda afuera:

- Funding de BTC en tiempo real (no solo del símbolo)
- Delta de Open Interest en la última hora (acumulación vs distribución)
- Dominancia BTC (altcoins bajo presión o no)
- Flujo de ETFs hoy (institucional a favor o en contra)
- Long/short ratio de top traders

Este protocolo convierte ese flujo en **bidireccional**: Claude puede pedir exactamente los datos
que necesita para una señal específica, el motor los fetcha y devuelve. Claude solo procesa,
no fetcha — cero tokens en el ciclo de enriquecimiento.

---

## Arquitectura general

```
[Mañana — sesión de contexto ~10min]
  Diego + Claude → consenso de mercado → session_config.json

[Motor activo todo el día — 0 tokens en reposo]
  detector-v2.cjs carga session_config
  Loop cada 5min: chequea señal BB+SMC

[Por cada señal detectada]
  Motor → Claude:  SIGNAL con snapshot
  Claude → Motor:  FETCH request (qué datos adicionales necesita)
  Motor → Claude:  datos enriquecidos (fetched)
  Claude → Motor:  DECISION + EXECUTE (o SKIP)
  Motor:           ejecuta orden si EXECUTE, lanza monitor-v2.cjs

[Post-entrada — 0 tokens hasta alerta]
  monitor-v2.cjs vigila estructura, SL, TP
  Solo activa a Claude ante ALERT:STRUCTURE:* o ALERT:LOSS/PROFIT_EXIT

[Fin del día]
  Motor genera summary.json → Claude revisa → ajusta session_config para mañana
```

---

## Protocolo de objetos JSON

### Fase 0 — Configuración de sesión (generada en la conversación matutina)

```json
{
  "session": {
    "date": "2026-04-29",
    "symbol": "SOLUSDT",
    "direction_bias": "SHORT_PREFERRED",
    "capital_per_trade": 100,
    "leverage": 7,
    "max_trades_day": 3,
    "short_min_score": 8,
    "long_min_score": 10,
    "long_extra_condition": "btc_bias_4h == BULLISH",
    "veto_hours_utc": [18, 19, 20, 21, 22, 23, 0],
    "notes": "Funding SOL elevado, sesgo SHORT. BTC en recuperación — LONG solo con 4h confirmado.",
    "auto_fetch": ["btc_funding", "sol_funding", "sol_oi_delta_1h", "btc_dominance"]
  }
}
```

`auto_fetch`: lista de datos que el motor fetcha automáticamente con cada señal, sin que Claude
los pida. Son los datos que siempre son relevantes — Claude puede pedir adicionales caso a caso.

---

### Fase 1 — Motor emite señal

```json
{
  "event": "SIGNAL",
  "id": "sig_20260429_143022_SOLUSDT",
  "symbol": "SOLUSDT",
  "direction": "SHORT",
  "snapshot": {
    "price": 84.32,
    "bb_touch": "UPPER_BOTH",
    "rsi_15m": 71.4,
    "wick_pct": 1.8,
    "pump_24h": 6.2,
    "vol_ratio": 1.3,
    "smc_bias_1h": "BEARISH",
    "choch": "BEARISH",
    "ob_high": 84.80,
    "ob_low": 83.90,
    "ob_present": true,
    "btc_bias_4h": "BULLISH",
    "hour_utc": 14,
    "score": 9
  },
  "auto_fetched": {
    "btc_funding": 0.0081,
    "sol_funding": 0.0124,
    "sol_oi_delta_1h": -3.2,
    "btc_dominance": 56.8
  },
  "ts": 1745934622000
}
```

`auto_fetched` viene incluido en la señal — son los datos que el motor siempre trae.
Claude puede leerlos directamente, o pedir datos adicionales si los necesita.

---

### Fase 2 — Claude pide datos adicionales (opcional)

Si con el snapshot + auto_fetched ya tiene suficiente → va directo a Fase 4.
Si necesita más contexto → emite:

```json
{
  "event": "FETCH_REQUEST",
  "signal_id": "sig_20260429_143022_SOLUSDT",
  "fetch": ["btc_1h_candles_6", "sol_ls_ratio", "etf_flow_today"]
}
```

---

### Fase 3 — Motor devuelve datos enriquecidos

```json
{
  "event": "FETCH_RESPONSE",
  "signal_id": "sig_20260429_143022_SOLUSDT",
  "data": {
    "btc_1h_candles_6": [
      { "ts": 1745930400, "o": 76800, "h": 77200, "l": 76500, "c": 77100 },
      { "ts": 1745934000, "o": 77100, "h": 77350, "l": 76900, "c": 77050 }
    ],
    "sol_ls_ratio": { "longAccount": 0.61, "shortAccount": 0.39, "timestamp": 1745934600 },
    "etf_flow_today": 210000000
  }
}
```

---

### Fase 4 — Claude emite decisión

```json
{
  "event": "DECISION",
  "signal_id": "sig_20260429_143022_SOLUSDT",
  "decision": "ENTRAR",
  "confidence": "ALTA",
  "reasoning": "SHORT SOL 84.32. Score 9/15. Estructura 1h BEARISH + CHoCH confirmado. Funding SOL 0.0124% (longs atrapados). OI delta -3.2% (liquidaciones en curso). L/S ratio 61/39 = mayoría long = combustible para short squeeze si baja. BTC dominance 56.8% subiendo = presión sobre altcoins. ETF flow positivo no contradice short local de 4-8h. BTC 4h BULLISH es el único conflicto — mitigado por estructura local muy sólida y funding elevado. Hora 14h UTC válida.",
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

Si la decisión es no entrar:
```json
{
  "event": "DECISION",
  "signal_id": "sig_20260429_143022_SOLUSDT",
  "decision": "SKIP",
  "reasoning": "Funding negativo en BTC — longs no atrapados, no hay squeeze. OI creciendo = acumulación. Esperar."
}
```

---

## Catálogo de keys fetcheables

El motor implementa estas funciones. Claude solo referencia el nombre — el motor sabe el endpoint.

```javascript
const FETCH_CATALOG = {
  // Funding
  "btc_funding":         premiumIndex('BTCUSDT').lastFundingRate,
  "{sym}_funding":       premiumIndex(SYMBOL).lastFundingRate,

  // Open Interest
  "{sym}_oi_current":    openInterest(SYMBOL).openInterest,
  "{sym}_oi_delta_1h":   openInterestHist(SYMBOL, '1h', 2) → (v[-1]-v[-2])/v[-2] * 100,

  // BTC macro velas
  "btc_1h_candles_6":    klines('BTCUSDT', '1h', 6),
  "btc_4h_candle":       klines('BTCUSDT', '4h', 1),
  "btc_1d_candle":       klines('BTCUSDT', '1d', 1),

  // Dominancia BTC (CoinGecko public API — no key requerida)
  "btc_dominance":       get('https://api.coingecko.com/api/v3/global').bitcoin_dominance_percentage,

  // Long/Short ratio de top traders (Binance)
  "{sym}_ls_ratio":      topLongShortPositionRatio(SYMBOL, '1h', 2)[0],

  // Orderbook depth ratio (bid_vol / ask_vol top 20 niveles)
  "{sym}_depth_ratio":   depth(SYMBOL, 20) → bids_vol / asks_vol,

  // ETF flows (Farside scrape o The Block — implementar según disponibilidad)
  "etf_flow_today":      external_etf_flow(),  // parser simple de farside.co.uk/bitcoin-etf-flow-all-data/
}
```

---

## Mecanismo de transporte — Servidor Node.js local

### Por qué un servidor y no archivos JSON en `/tmp/`

Los archivos funcionan para un prototipo rápido, pero tienen una limitación:
Claude Code no tiene un mecanismo nativo de polling de archivos — necesitaría un cron
que lea periódicamente, introduciendo latencia y complejidad. Un servidor HTTP local
es más limpio: Claude hace una llamada HTTP (via `WebFetch` o herramienta MCP futura)
y obtiene la respuesta inmediatamente.

### Arquitectura del servidor

```
[Terminal Windows — separada de VS Code]
  node scripts/motor/server.cjs --port=7331

  Endpoints:
    GET  /status           → motor corriendo, última señal, config de sesión
    POST /session          → cargar nueva session_config.json
    GET  /signal/pending   → señal esperando decisión de Claude (si hay)
    POST /signal/:id/fetch → Claude pide datos adicionales → motor fetcha y responde
    POST /signal/:id/decision → Claude envía DECISION → motor ejecuta si EXECUTE
    GET  /trades/today     → resumen del día
    GET  /monitor/:id      → estado del monitor post-entrada activo

[Claude en VS Code]
  Al recibir [ALERT:SIGNAL] del stdout del servidor:
  → Llama GET /signal/pending → lee snapshot + auto_fetched
  → Si necesita más: POST /signal/:id/fetch
  → Emite: POST /signal/:id/decision
```

### Por qué es viable y rápido de construir

- Es un servidor Express básico (~100 líneas)
- El motor (detector-v2.cjs) ya tiene toda la lógica de detección
- El servidor es solo un wrapper HTTP sobre lo que el detector ya hace
- El stdout sigue siendo el canal de notificación a Claude Code (Monitor tool)
- No requiere WebSockets — HTTP simple es suficiente para el ciclo de señal

### Flujo de notificación a Claude

El servidor sigue emitiendo a stdout:
```
[TICK] 14:25 — SOLUSDT 84.12 — sin señal
[ALERT:SIGNAL] sig_20260429_143022_SOLUSDT — SHORT BB+SMC — score 9 — GET /signal/pending
```

Claude Code Monitor intercepta la línea `[ALERT:SIGNAL]` y activa a Claude.
Claude lee la URL del mensaje, hace la llamada, y el ciclo comienza.

---

## Relación entre monitor.cjs y monitor-v2.cjs

### monitor.cjs (V1)
- Monitor post-entrada **genérico**
- Condiciones de salida: precio vs SL/TP hardcodeados, RSI básico, pérdida/ganancia umbral
- **Rol actual:** modelo base, se instancia en `runs/` por operación
- **Limitación:** no tiene invalidación de estructura SMC (OB/CHoCH)

### monitor-v2.cjs (V2) — el que usar en producción
- Monitor post-entrada **con invalidación de estructura**
- Condiciones adicionales vs V1:
  - `ALERT:STRUCTURE:OB_BROKEN` — precio cerró más allá del Order Block → tesis rota
  - `ALERT:STRUCTURE:RSI_BOUNCE` — RSI rebotó fuerte cerca del SL → comprador fuerte entrando
  - `ALERT:STRUCTURE:CHOCH_FLIP` — nuevo pivot en contra → bias estructural cambió
- **Rol:** monitor de producción para el modelo SMC+BB
- **Backtest confirmó:** las salidas por estructura son más precisas que MAX_TIME
- **Estatus:** implementado, pendiente test en vivo completo

**Regla clara: Ojo de Halcón usa monitor-v2.cjs. monitor.cjs queda como referencia genérica.**

---

## Estado de implementación

| Componente | Estado |
|---|---|
| detector-v2.cjs | ✅ Integrado — POST /signal/register al detectar BB+SMC. Fallback legacy si motor offline |
| monitor-v2.cjs | ✅ Completo — pendiente test en vivo |
| scripts/motor/ (NestJS) | ✅ Corriendo en puerto 7331 |
| session_config.json | ✅ Carga automática al iniciar motor |
| Protocolo JSON bidireccional | ✅ Implementado y validado end-to-end |
| Catálogo de fetchers | ✅ btc_funding, sym_funding, oi_delta_1h, btc_dominance, ls_ratio, depth_ratio, klines |
| Test end-to-end testnet | ⏳ Pendiente — próximo paso |

---

## Próximos pasos

1. **Construir `scripts/motor/server.cjs`** — servidor HTTP local con los endpoints del protocolo
2. **Integrar catálogo de fetchers** — cada key del catálogo como función modular
3. **Adaptar detector-v2.cjs** para emitir al servidor (en vez de solo stdout)
4. **Test en testnet** — ciclo completo: señal → fetch → decisión → ejecución → monitor
5. **Agregar external fetchers** — dominancia (CoinGecko) y ETF flows (Farside)
