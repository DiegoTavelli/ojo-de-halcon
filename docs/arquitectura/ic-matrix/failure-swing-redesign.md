# Failure Swing — Rediseño Arquitectónico
**Fecha:** 2026-06-08  
**Estado:** Mesa de trabajo — diseño previo a implementación  
**Fuentes:** Wilder 1978, QuantConnect LEAN, TradingView community, Binance Developers docs

---

## Hallazgo crítico — Bug de detección M1

El Pendiente 2 documentado en `docs/auditoria/pendientes-backtest-produccion.md` **no es un design limitation** — es un bug de interpretación del algoritmo de Wilder.

### El error

El threshold de zona debe verificarse sobre la vela que fue el pico (prevRsi), no sobre la vela de confirmación (currentRsi):

```typescript
// ACTUAL — incorrecto: verifica currentRsi (ya bajó de zona)
const isM1 = currentRsi >= 60 && currentRsi < prevRsi;
// ETH 2026-06-08: 58.8 >= 60 → false → M1 no detectado

// CORRECTO: verifica prevRsi (la vela que fue el pico)
const isM1 = prevRsi >= 60 && currentRsi < prevRsi;
// ETH 2026-06-08: 69.2 >= 60 → true AND 58.8 < 69.2 → true → M1 detectado
```

### Por qué es correcto según Wilder

La definición de bearish Failure Swing (RSI, 1978):
1. RSI **sube por encima de** 70 (o 60 en nuestra adaptación Cardwell)
2. RSI retrocede (forma un trough)
3. RSI intenta rebotar pero **no supera el pico anterior**
4. RSI rompe debajo del trough anterior → señal

La condición de entrada al patrón es que RSI **haya alcanzado** la zona, no que **esté** en ella al momento de confirmación. El threshold guarda el pico (M1), no la confirmación (M2). Una caída de 10pp en una sola vela es un Failure Swing de alta energía — es exactamente lo que Wilder describe como "momentum exhaustion".

### Impacto real
- El backtest ya captura estos casos (usa lookahead `rNow > rNext` en la vela del pico)
- Producción los perdía sistemáticamente en caídas bruscas
- El fix es una línea en `failure-swing-entry.service.ts`
- **Requiere backtest de validación** antes de producción para medir impacto en WR

---

## Diagnóstico completo del sistema actual

### Lo que funciona bien
- Triple Screen (S1 4h → Fresh Gate 1h → Failure Swing 15m) — arquitectura correcta
- Lupa v3 scoring (0-13) — alineado con producción, validado OOS
- Ajuste 1A (Boost+2 cuando RSI 1h en zona media) — correcto
- Fresh Gate — equivalente a producción
- State machine phases — lógica sólida

### Lo que está roto o subóptimo

| Problema | Causa raíz | Severidad |
|----------|-----------|-----------|
| M1 no detectado en caída brusca | `currentRsi >= 60` debería ser `prevRsi >= 60` | **Alta — bug** |
| 26 REST calls/min solo para RSI | No hay WebSocket; cada tick refetcha 60 velas | Media — ineficiencia |
| UI frozen entre ticks | Sin push desde backend; polling HTTP cada 5s | Media — UX |
| Sin historial RSI para visualización | Solo se guardan 2 valores: current + prev | Media — UX |
| Estado Wilder no persiste | Re-seed completo desde cero en cada tick y en cada restart | Baja — eficiencia |

---

## Nueva arquitectura propuesta

### Pieza central: BinanceKlineWsService

Reemplaza el `setInterval` de 60s por un WebSocket stream a Binance Futures:

```
wss://fstream.binance.com/stream?streams=
  ethusdt@kline_15m/solusdt@kline_15m/.../adausdt@kline_15m
```

**Evento de vela cerrada (`k.x === true`):**
```json
{
  "e": "kline",
  "s": "ETHUSDT",
  "k": {
    "t": 1717833600000,
    "c": "1695.40",
    "h": "1702.00",
    "l": "1688.50",
    "v": "62000",
    "x": true
  }
}
```

**Evento de vela formándose (`k.x === false`, cada 250ms):**
```json
{ "s": "ETHUSDT", "k": { "c": "1695.20", "x": false, ... } }
```

La lógica de detección M1 solo se ejecuta con `k.x === true` (vela cerrada).  
Para UI en vivo se pueden usar los `k.x === false` — resuelve el frozen card sin cambiar la lógica.

**Límites técnicos:**
- Máximo 1024 streams por conexión (26 símbos × 3 timeframes = 78 — dentro del límite)
- 10 conexiones máximo por IP
- Reconexión obligatoria cada 24h (servidor cierra la conexión)
- Delay de cierre de vela: hasta 3 segundos — irrelevante para 15m

**Ciclo de vida de la conexión:**
```
startup:
  1. Conectar WebSocket
  2. Bootstrap REST: fetch 60 velas cerradas por símbolo (seed estado Wilder)
  3. ready = true → comenzar a procesar eventos WS
  
operación normal:
  - k.x === true → procesar vela cerrada → actualizar RSI → checkSwing()
  - k.x === false → emitir rsi_live al frontend
  
reconnect (en caso de desconexión o a las T+23h50m):
  1. Reconectar WS
  2. Bootstrap REST nuevamente (re-seed Wilder)
  3. Retomar procesamiento
```

---

## Diseño del pipeline de datos

```
Binance WS Stream
    │
    ▼
BinanceKlineWsService
    ├── filtra k.x === true → emite CandleClosedEvent
    └── filtra k.x === false → emite CandleLiveEvent
         │
         ▼
    RsiBufferService (por símbolo × timeframe)
         ├── update(close) → calcula RSI incremental (Wilder)
         ├── pushHistory(ts, rsi) → ring buffer 100 entradas
         ├── getHistory(n) → array para sparkline
         └── persiste wilderAg, wilderAl en archivo JSONL
              │
              ▼
    FailureSwingDetectorService
         ├── recibe CandleClosedEvent de 15m
         ├── lee rsiBuffer.update(close) → { rsi, prevRsi }
         ├── detecta M1: prevRsi >= 60 && rsi < prevRsi (FIX aplicado)
         ├── actualiza SwingState + peakRsi incondicional
         └── emite SwingStateChangedEvent
              │
              ▼
    WsGateway (NestJS @WebSocketGateway)
         ├── on CandleClosedEvent → emite rsi_update al frontend
         └── on CandleLiveEvent → emite rsi_live al frontend
```

---

## Persistencia: en memoria + JSONL → Mongoose

### En memoria por ventana activa

```typescript
interface WindowRsiState {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  windowOpenedAt: number;

  // Wilder incremental (elimina 60-candle refetch)
  wilderAg: number;
  wilderAl: number;
  isReady: boolean;

  // Ring buffer RSI para sparkline
  rsiHistory: Array<{ ts: number; rsi: number }>;  // 100 entradas max
  rsiHistoryHead: number;

  // Peak tracking — actualizado en CADA tick sin excepción
  peakRsi: number;      // max RSI visto (SHORT) / min RSI visto (LONG)
  peakRsiAt: number;

  // State machine (ya existente)
  phase: string;
  currentRsi: number;
  prevRsi: number;
  m1Rsi: number;
  lupaScore: number;
}
```

### Serialización en pending.json (compatible Mongoose)

```json
{
  "ETHUSDT": {
    "_schema": "matrix_window_v2",
    "wilderAg": 1.24,
    "wilderAl": 0.88,
    "peakRsi": 69.2,
    "peakRsiAt": 1780951800000,
    "rsiHistory": "62.1,65.3,67.8,69.2,58.8",
    "rsiHistoryStartAt": 1780948800000,
    "swingState": { ... }
  }
}
```

`rsiHistory` como CSV string: compacto en JSON, `split(',').map(Number)` al leer, `$push` a array en Mongoose.

### Persistencia JSONL por símbolo (opcional, para restart sin REST bootstrap)

```
scripts/motor/data/rsi-cache/{SYMBOL}_{TF}.jsonl
```

Cada línea: `{"ts":1717833600000,"close":1695.4,"rsi":67.4,"wilderAg":1.24,"wilderAl":0.88}`  
Último registro = estado Wilder actual. Al restart: leer última línea → seed estado → sin REST calls.

### MongoDB Time Series (migración futura)

```javascript
// Colección principal: velas + RSI
db.createCollection("rsi_candles", {
  timeseries: { timeField: "ts", metaField: "meta", granularity: "minutes" }
})
// Documento: { ts, meta: { symbol, tf }, close, rsi, phase, peakRsi }

// Colección separada: outcomes (time-series es inmutable, no permite updates)
db.createCollection("window_outcomes")
// Documento: { windowId, symbol, direction, status, closedAt, pnl }
```

---

## Mini-chart RSI en UI — diseño

**Qué muestra la tarjeta de ETH debajo de la barra de progreso:**

```
┌─────────────────────────────────────────┐
│ ETHUSDT ▼ SHORT   WAITING M1            │
│                                         │
│  58.8 ▼ 10.2pp                         │
│  [████████████████░░░░] Faltan 1.2pp    │
│                                         │
│  RSI desde apertura ventana:            │
│  ┄───────────────────────────────────   │
│   69.2 ●                                │
│          \                              │
│    60 ─── ─────────────────────────    │
│             58.8                        │
└─────────────────────────────────────────┘
```

**Datos que necesita el frontend:**
- `rsiHistory`: array de `{ ts, rsi }` desde que abrió la ventana
- `peakRsi`: para marcar el punto con un dot
- `threshold`: 60 (SHORT) o 40 (LONG) — línea horizontal de referencia

**Implementación:** `recharts LineChart` 120×50px sin ejes, referencia horizontal en threshold, dot en peakRsi.

**Live update:** evento WebSocket `rsi_live` cada 250ms actualiza el valor en pantalla sin esperar el cierre de vela.

---

## Orden de implementación

| Paso | Qué | Archivos | Riesgo | Requiere backtest |
|------|-----|----------|--------|-------------------|
| **1** | Fix bug M1: `prevRsi >= 60` | `failure-swing-entry.service.ts:352` | Bajo | **Sí — antes de deploy** |
| **2** | `peakRsi` incondicional | `failure-swing-entry.service.ts` | Bajo | No |
| **3** | WebSocket BinanceKlineWsService | nuevo servicio | Medio | No |
| **4** | RsiBufferService + ring buffer | nuevo servicio | Bajo | No |
| **5** | WebSocket Gateway → frontend | gateway + React | Medio | No |
| **6** | Mini-chart RSI en tarjeta UI | HistoryCard component | Bajo | No |
| **7** | Mongoose migration | nuevo módulo | Alto | No |

**Paso 1 solo después de:**
- Correr test de backtesting con `prevRsi >= 60` en los 15 símbolos
- Confirmar que WR no baja (esperamos que suba — captura más Failure Swings válidos)
- Revisar si el Pendiente 2 en `docs/auditoria/pendientes-backtest-produccion.md` puede cerrarse

---

## Relación con el backtesting existente

El backtest usa lookahead (`rNow > rNext`) que es equivalente a `prevRsi > currentRsi` con conocimiento del futuro. El fix de producción a `prevRsi >= 60` alinea ambos sistemas — el backtest YA capturaba estos casos y la divergencia documentada como "pendiente" era en realidad el bug.

La corrección cierra la brecha más crítica de `docs/auditoria/backtest-vs-produccion-2026-06-08.md`.

---

*Siguiente acción: backtestear el fix del Paso 1 antes de tocar producción.*
