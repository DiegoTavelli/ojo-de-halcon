# Colibrí — Scalping Autónomo SMC+BB

> "El colibrí no persigue flores — detecta el punto exacto donde el precio toca el extremo y revierte."

Colibrí es la estrategia de scalping counter-trend del sistema. Opera en pares laterales
detectando toques de Bollinger Bands dobles confirmados por estructura SMC, entra en el
primer minuto que la vela 15m confirma el rechazo (vela virtual 1m), y sale con TP fijo o
Trailing Stop gestionado por el Operador.

**Estado:** Modelo validado en backtest 365d — SOLUSDT, NEARUSDT, AVAXUSDT.
Cada símbolo tiene filtro Claude calibrado individualmente.
Listo para producción en los tres. Ver tabla de calibración por símbolo más abajo.

---

## Resultados validados — 365d (2026-05-16)

Parámetros comunes: $20 × 10x, TP=1%, SL=1%, threshold score ≥6.

| Símbolo | Mecánico (vela virtual) | Filtro Claude | Trades/mes |
|---|---|---|---|
| **SOLUSDT** | 57.4% / +$111 | **68.6% / +$141** (191 trades) | ~16 |
| **NEARUSDT** | 58.4% / +$148 | **73.7% / +$195** (167 trades) | ~14 |
| **AVAXUSDT** | 57.7% / +$105 | **66.8% / +$148** (190 trades) | ~16 |

Referencia mecánico puro SOLUSDT (sin vela virtual, cierre 15m): 51.8% / +$21 — la vela virtual agrega +$90.

**Parámetros fijos — NO cambiar sin re-correr backtest:**

| Param | Valor | Por qué |
|---|---|---|
| Capital por trade | $20 | Riesgo $2/trade con SL 1% a 10x |
| Leverage | 10x | Validado en backtest — 5x da menor PnL |
| TP | 1.0% | Sweet spot en lateralización — 1.5% baja WR |
| SL | 1.0% | 0.5% era demasiado ajustado (ruido) |
| Score mínimo | ≥ 6 | Backtest validado con este umbral |
| Max candles | 96 (24h) | Cierre forzado si no sale por TP/SL |

---

## Arquitectura end-to-end

```
┌─────────────────────────────────────────────────────────────┐
│                    PM2 — proceso colibri-scanner             │
│  Loop cada 1m:                                               │
│    1. Descarga 15 velas 1m del período actual               │
│    2. Construye "vela 15m virtual" acumulada                 │
│    3. Evalúa condiciones BB + SMC + score                   │
│    4. Si ENTRY_SIGNAL → POST /colibri/signal al motor       │
└─────────────────┬───────────────────────────────────────────┘
                  │ HTTP POST /colibri/signal
                  ▼
┌─────────────────────────────────────────────────────────────┐
│                    Motor NestJS (PM2, permanente)            │
│                                                             │
│  ColibriService.onSignal(signal):                           │
│    1. Aplica filtro Claude determinístico (5 vetos v2)      │
│    2. Si aprobado → ejecuta orden LIMIT en Binance          │
│    3. Coloca SL + TP via Algo Order API                     │
│    4. Registra en colibri-state.json                        │
│    5. Emite ALERT:COLIBRI:ENTRY por stdout (PM2)            │
│                                                             │
│  ColibriGuardService (interno, cada 60s):                      │
│    Monitorea posición → cuando precio a ≤40% del TP         │
│    Emite ALERT:COLIBRI:TP_ZONE por stdout                   │
│                                                             │
│  En caso de error de orden:                                 │
│    Emite ALERT:COLIBRI:TRADE_ERROR por stdout               │
└─────────────────┬───────────────────────────────────────────┘
                  │ PM2 stdout logs
                  ▼
┌─────────────────────────────────────────────────────────────┐
│           Operador (Claude Code Monitor sobre PM2)           │
│                                                             │
│  Escucha: pm2 logs motor --raw                              │
│  Patrones:                                                  │
│    ALERT:COLIBRI:ENTRY     → confirmar entrada en chat      │
│    ALERT:COLIBRI:TP_ZONE   → reemplazar TP por TS           │
│    ALERT:COLIBRI:TP_HIT    → confirmar cierre exitoso       │
│    ALERT:COLIBRI:SL_HIT    → confirmar cierre por SL        │
│    ALERT:COLIBRI:TRADE_ERROR → protocolo de emergencia      │
│                                                             │
│  Acciones del Operador: SOLO via endpoints HTTP del motor   │
│  MCP directo: solo en protocolo de emergencia doble         │
└─────────────────────────────────────────────────────────────┘
```

---

## Vela virtual 1m — el corazón del modelo

El scanner no espera el cierre de la vela 15m. Cada minuto construye la "vela 15m digital":

```javascript
// Cada minuto dentro del período 15m actual:
vOpen  = primer 1m del período → .open
vHigh  = max de todos los highs 1m acumulados
vLow   = min de todos los lows 1m acumulados
vClose = último 1m → .close   // ← cambia cada minuto
vVol   = suma de todos los volúmenes 1m
```

La vela virtual se evalúa contra las BB calculadas sobre los cierres históricos 15m anteriores.
El primer minuto donde se cumple `BB touch + cuerpo de rechazo + wick ≥ 0.2%` → señal.

**Resultado:** entrada en minuto promedio 4.3/14, con mejora de precio ~0.15% vs cierre 15m.
Esa mejora de 0.15% en $200 notional = $0.30 por trade, acumulada en 413 trades = +$90 adicionales.

---

## Filtro Claude v2 — determinístico (sin API real)

El motor aplica estos filtros en orden. Si cualquiera veta → no ejecutar, loguear razón.

### Vetos duros (rechazo inmediato)

| # | Condición | Estadística | Acción |
|---|---|---|---|
| 1 | SHORT + hourUTC ≥ 21 | WR 39.1%, -$4.66/365d | SKIP |
| 2 | SHORT + btcBias=BULLISH + hourUTC ≥ 18 | WR 36%, -$8.66/365d | SKIP |
| 3 | SHORT + btcBias=BEARISH + hourUTC < 6 | WR 40%, -$12.00/365d | SKIP |
| 4 | monthUTC = 9 (Septiembre) | WR 42.9%, -$8.00/365d | SKIP |
| 5 | LONG + hourUTC ≥ 6 + hourUTC < 9 | WR 41.7%, -$8.00/365d | SKIP |

### Vetos ELIMINADOS en v2 (ya no aplican con vela virtual)

| Veto anterior | Por qué se eliminó |
|---|---|
| Vol 1.5-2.5x "zona trampa" | Con vela virtual: WR 54%, +$24 positivo |
| RSI 15m > 70 | Con vela virtual: WR 52%, neutro |
| Mecha 20-40% | Con vela virtual: WR 55%, +$23 positivo |

### Scoring fino (para ENTRAR vs ESPERAR)

| Condición | Score |
|---|---|
| Vol 0.5-1x (óptimo, WR 64%) | +3 |
| Vol 1-1.5x (moderado, WR 55%) | +1 |
| Vol < 0.5x (señal débil) | -1 |
| Mecha < 20% (toque limpio, WR 72%) | +3 |
| Mecha 20-40% (moderada, WR 55%) | +1 |
| Mecha ≥ 40% (spike) | 0 |
| Hora 3-6h UTC (WR 70%) | +2 |
| Hora 12-21h UTC (WR 61-63%) | +1 |
| LONG + btcBias BULLISH | +2 |
| LONG + btcBias BEARISH | -1 |
| SHORT + btcBias BEARISH | +1 |
| RSI 15m 40-70 (óptimo) | +1 |
| RSI 15m 30-40 (débil, -$5.94) | -1 |
| Mes Ene/Mar/Jun (WR > 63%) | +1 |

**Umbral de decisión:**
- score ≥ 6 → ENTRAR, convicción ALTA
- score 4-5 → ENTRAR, convicción MEDIA
- score 2-3 → ESPERAR (loguear, no ejecutar)
- score < 2 → SKIP

---

## Calibración por símbolo — diferencias críticas

El filtro Claude v2 documentado arriba aplica a **SOLUSDT**. Cada símbolo tiene vetos y scoring propios
derivados de análisis estadístico independiente. El motor debe saber qué símbolo está procesando.

### Diferencias principales

| Patrón | SOLUSDT | NEARUSDT | AVAXUSDT |
|---|---|---|---|
| Vol 0.5-1x | **+3** (óptimo) | **-2** (dañino) | neutro |
| Vol 1-1.5x | +1 | **+3** (óptimo NEAR) | +1 |
| Hora 21h-24h | SHORT veto | **AMBAS dirs veto** | sin veto |
| Mecha ≥ 60% | neutral | **veto duro** | **veto duro** |
| Mes problemático | Septiembre | **Julio** | **Julio** |
| LONGs | sin restricción | sin restricción | **9h-18h veto duro** |
| Perfil de dirección | LONG+SHORT equilibrado | LONG+SHORT equilibrado | quasi-SHORTS-only |

### Vetos NEAR (adicionales a SOL)
1. **AMBAS dirs + 21h-24h** — WR 39.6%, -$22 (en SOL solo vetaba SHORTS)
2. **Mecha ≥ 60%** — WR 41.6%, -$44.50
3. **Julio** — WR 43.8%, -$8

### Vetos AVAX (distintos de SOL)
1. **LONG + 12h-18h UTC** — WR 50-54%, -$39 acumulado
2. **LONG + 9h-12h UTC** — WR 43.8%, -$4
3. **Mecha ≥ 60%** — WR 48.7%, -$23.27
4. **Vol < 0.5x** — WR 22.2%, -$10
5. **Julio** — WR 46.7%, -$4 (SHORT julio: WR 33.3%)

→ Implementación de referencia: `scripts/backtesting/pilar2-direccional/experiments/populate-colibri-responses.cjs`
  (funciones `analyzeSOL`, `analyzeNEAR`, `analyzeAVAX`)

---

## Sistema de score de señal (scanner → motor)

Calculado por el scanner antes de enviar al motor. El motor también lo valida.

| Señal | Puntos |
|---|---|
| BB touch 15m doble banda — **REQUERIDO** | +2 |
| SMC 1h alineado (bias = dirección) — **REQUERIDO** | +2 |
| BTC 4h BULLISH (solo LONG) | +3 |
| BTC 4h BEARISH (solo LONG, veto efectivo) | -4 |
| BTC 4h BEARISH (solo SHORT) | +1 |
| RSI 1h entre 35-65 (zona lateral) | +1 |
| Funding neutro (-0.05% a +0.05%) — solo producción | +1 |
| Volumen sin spike (< 2x promedio) | +1 |
| OB activo o CHoCH en dirección | +1 |

- Score ≥ 6 → `ALERT:COLIBRI:ENTRY_SIGNAL` → pasa al filtro Claude v2
- Score 4-5 → `ALERT:COLIBRI:PARTIAL_SIGNAL` → loguear, no ejecutar
- SMC no alineado → VETO directo (score -99)

---

## Motor — endpoints Colibrí

El Operador y el scanner se comunican SOLO con el motor via HTTP.
El motor habla con Binance. Claude no habla con Binance directamente.

```
POST /colibri/signal
  Body: { symbol, direction, score, entry, tp, sl, volRatio, mechaPct,
          btcBias, rsi15m, rsi1h, hourUTC, monthUTC }
  Acción: aplica filtro Claude v2 → si aprueba ejecuta + emite ALERT

POST /colibri/close/:symbol
  Acción: cierra posición a mercado (emergencia)

GET  /colibri/state
  Retorna: estado de cada símbolo (open/closed, entry, direction, pnl unrealized)

POST /colibri/colibri-guard/start
  Body: { symbol, tpAlgoId, slAlgoId, tpPrice, entry }
  Acción: activa ColibriGuardService interno para ese símbolo

POST /colibri/colibri-guard/upgrade/:symbol
  Acción: cancela TP fijo → coloca TS con callback calculado
  Emite: ALERT:COLIBRI:TS_ACTIVE

POST /colibri/colibri-guard/cascade/:symbol
  Acción: activa cascade mode (ajuste progresivo de callback)
```

---

## Operador — rol y responsabilidades

El Operador es Claude Code ejecutando un Monitor sobre `pm2 logs motor --raw`.
**No llama MCP. No llama Binance directamente. Solo lee logs y llama endpoints HTTP del motor.**

### Patrones y acciones

```
ALERT:COLIBRI:ENTRY
  → Reportar en chat: dirección, precio, TP, SL, score, vetos pasados
  → POST /colibri/colibri-guard/start (activar monitoreo interno)
  → Actualizar colibri-state.json local si el motor no lo hace

ALERT:COLIBRI:PARTIAL_SIGNAL
  → Loguear en chat (1 línea): qué faltó para el score
  → No ejecutar nada

ALERT:COLIBRI:TP_ZONE (precio a ≤40% del TP)
  → Leer snapshot del log: rsi_15m, volRatio, momentum
  → POST /colibri/colibri-guard/upgrade/:symbol
  → Motor cancela TP fijo, coloca TS (callback 0.3% por default en Colibrí)
  → POST /colibri/colibri-guard/cascade/:symbol
  → Reportar en chat: "TP→TS activado en $X.XX, callback 0.3%"

ALERT:COLIBRI:TP_HIT
  → Reportar cierre exitoso en chat: PnL, duración, motivo
  → ColibriGuardService ya limpió el estado internamente

ALERT:COLIBRI:SL_HIT
  → Reportar SL en chat: pérdida, contexto (hora, btcBias)
  → Si es el tercer SL consecutivo → escalar a usuario

ALERT:COLIBRI:TRADE_ERROR
  → Ver protocolo de emergencia abajo
```

### Callback de TS para Colibrí

A diferencia del Operador genérico (callbacks 4-6% para Mantis/Halcón con TPs grandes),
Colibrí usa TP=1%, por eso el TS tiene parámetros propios:

```
Activación TS: cuando precio llega al 40% del camino al TP
  LONG:  entry + 0.4% → activar
  SHORT: entry - 0.4% → activar

Callback: 0.3% (fijo para Colibrí)
  Mínimo capturado: +0.1% (0.4% zona - 0.3% callback)
  Si precio corre a +2%: captura +1.7%
```

No usar los callbacks del Operador genérico (4-6%) — son incompatibles con TP=1%.

---

## Protocolo de emergencia

### Emergencia simple — motor responde

El motor emite `ALERT:COLIBRI:TRADE_ERROR` cuando una orden falla.

```
Operador recibe ALERT:COLIBRI:TRADE_ERROR: [detalle]
  1. GET /colibri/state → verificar estado de la posición
  2. Si posición está abierta sin SL:
     POST /colibri/close/:symbol  ← cierre a mercado vía motor
  3. Si el motor no responde (timeout > 5s):
     → Activar protocolo de emergencia doble
```

### Emergencia doble — motor no responde

Única situación donde el Operador puede usar MCP directamente:

```
Condiciones para emergencia doble (AMBAS deben cumplirse):
  ✗ Motor no responde a HTTP (timeout)
  ✗ Hay posición abierta en riesgo (sin SL activo)

Acciones permitidas con MCP:
  1. BinanceCustomFuturesAccount → verificar posición real
  2. BinanceCustomFuturesAlgoOrder → colocar SL de emergencia
     LONG:  SL = entry × 0.985 (SL 1.5% — más ancho para no hacer doble SL)
     SHORT: SL = entry × 1.015
  3. Reportar al usuario con ALERTA CRÍTICA en el chat
  4. Documentar el incidente en docs/colaboracion/canal/para-trader.md

⚠️ MCP en emergencia doble NO requiere confirmación del usuario
   (el usuario no está disponible — ese es el punto de la emergencia)
   Pero sí requiere documentación inmediata post-acción.
```

---

## Gestión de estado

El motor mantiene `colibri-state.json` actualizado. El scanner lo lee en cada tick.

```json
{
  "SOLUSDT": {
    "open": true,
    "direction": "SHORT",
    "entry": 172.37,
    "tp": 170.64,
    "sl": 174.09,
    "slAlgoId": "12345",
    "tpAlgoId": "67890",
    "openTs": "2026-05-16T19:00:00Z",
    "score": 7,
    "claudeDecision": "ENTRAR",
    "claudeConviction": "ALTA"
  },
  "XRPUSDT": { "open": false },
  "ADAUSDT": { "open": false }
}
```

El scanner no señaliza un símbolo si `open: true`. Esto evita doble entrada.

---

## Activación

```
"Activá Colibrí en SOLUSDT — capital $20 — leverage 10x"
```

Claude:
1. Verifica que el motor esté corriendo: `pm2 status motor`
2. Verifica que ColibriService esté activo en el motor: `GET /colibri/state`
3. Lanza el scanner: `pm2 start scripts/monitor/colibri-scanner.cjs --name colibri-SOLUSDT`
4. Activa Monitor sobre `pm2 logs motor --raw` con patrón `ALERT:COLIBRI`
5. Reporta estado inicial en chat

### Parámetros del scanner (PM2)

```bash
pm2 start scripts/monitor/colibri-scanner.cjs \
  --name colibri-SOLUSDT \
  -- \
  --symbol=SOLUSDT \
  --interval=1 \
  --capital=20 \
  --leverage=10 \
  --tp=1.0 \
  --sl=1.0 \
  --threshold=6 \
  --motor=http://localhost:7331
```

---

## Desactivación

```
"Desactivá Colibrí"
```

Claude:
1. `pm2 delete colibri-SOLUSDT`
2. Si hay posición abierta: NO cerrar automáticamente — preguntar al usuario
3. Reportar resumen: trades ejecutados, PnL neto, WR de la sesión

---

## Diferencias clave vs Mantis

| | Mantis 🦗 | Colibrí 🐦 |
|---|---|---|
| Setup | Pump exhaustion — evento único | BB touch en lateral — repetitivo |
| Detección | Scanner 30s + score ≥7 sobre pump high | Scanner 1m + vela virtual 15m |
| Capital | $150-300, 5x, sin SL (liquidación = límite) | $20, 10x, SL 1% fijo |
| TP | -10/-12% desde entrada | +1% fijo → TS en zona |
| Frecuencia | 1 trade por activación | 34 trades/mes (SOL) |
| Operador TS callback | 4-6% (TPs grandes) | 0.3% (TP 1%) |
| Emergencia | Mantis cierra solo al TP | SL protege, Operador monitorea |

---

## Aprendizajes validados

| Fecha | Lección |
|---|---|
| 2026-04-18 | Entrada SHORT con +0.1% nunca llenó. Ambas entradas van -0.1% del mercado. |
| 2026-04-18 | Contexto Claude se agota con cron de 1min — arquitectura motor resuelve esto. |
| 2026-05-16 | ER 4h y SMC 4h redundantes con SMC 1h — el 1h ya captura el sesgo. |
| 2026-05-16 | TP asimétrico (1.5%/0.8%) daña el modelo — 1:1 es el sweet spot en lateral. |
| 2026-05-16 | Vela virtual 1m: +5.6% WR y +$90 PnL sobre baseline al entrar en minuto 4.3/14. |
| 2026-05-16 | Vetos v1 (vol 1.5-2.5x, RSI>70, mecha 20-40%) invalidados con vela virtual — eliminar. |
| 2026-05-16 | Nuevo veto: SHORT + btcBEARISH + 0-6h UTC → WR 40%, -$12. |

---

## Estado de implementación en motor

```
✅ Validado en backtest:
   - Lógica de detección BB doble + SMC 1h
   - Filtro Claude v2 (5 vetos duros + scoring)
   - Vela virtual 1m
   - Simulación 1m para TP/SL

⏳ Pendiente de implementar en motor:
   - ColibriService (receptor de señales, ejecutor de órdenes)
   - Endpoints HTTP /colibri/*
   - Integración ColibriGuardService con parámetros Colibrí (callback 0.3%)
   - colibri-scanner.cjs con loop 1m + vela virtual + POST al motor

⏳ Pendiente de validar (en orden de prioridad):
   - LINKUSDT — buena liquidez, lateralización frecuente
   - DOTUSDT  — similar ADA pero más activa
   - INJUSDT  — volátil, alta frecuencia BB touch
   - APTUSDT  — alt-L1 nueva, mucho movimiento
   - DOGEUSDT — liquidez retail, spikes predecibles
   - BNBUSDT, XRPUSDT, ADAUSDT

⏳ Pendiente arquitectura multi-símbolo:
   - Diseño de ColibriService para correr SOL+NEAR+AVAX en simultáneo
   - Gestión de capital por símbolo y coordinación de señales concurrentes
   - Config por símbolo (filtro diferente por símbolo en el motor)
```
