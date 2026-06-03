# Plan de Arquitectura — EMA Scanner v2 (feat/new-perspective)
*Fecha: 2026-06-02 | Branch: feat/new-perspective*

---

## Decisiones base (acordadas)

| Decisión | Elección |
|---|---|
| Proceso | **PM2 standalone TypeScript compilado** |
| Canal señales | **HTTP POST al motor** (igual que ahora) |
| MACD 1h data | **MACDContextService propio** |
| Migración | **Reemplaza** colibri-scanner.cjs — rama nueva, sin coexistencia |

---

## Qué reemplaza y qué se mantiene

**Se elimina:**
- `scripts/monitor/colibri-scanner.cjs` — reemplazado por el nuevo scanner TS

**Se mantiene sin tocar:**
- `scripts/motor/src/colibri/colibri.service.ts` — recibe señales igual que hoy
- `scripts/motor/src/colibri/entry-filters/` — RSI engine, forming-candle, filters por símbolo
- Todo el motor NestJS — el scanner es un cliente HTTP del motor, no un módulo interno

---

## Estructura de directorios propuesta

```
scripts/scanner/                          ← nuevo proceso PM2 standalone
├── src/
│   ├── main.ts                           ← entry point, arranca el scanner
│   ├── scanner.config.ts                 ← MODEL_MAP por símbolo, parámetros globales
│   │
│   ├── context/
│   │   ├── macd-context.service.ts       ← ★ MACDContextService — klines 1h por símbolo
│   │   ├── squeeze-context.service.ts    ← estado squeeze activo + duración por símbolo
│   │   └── market-context.service.ts    ← CI, BBW, EMA slope — actualiza cada tick
│   │
│   ├── detectors/
│   │   ├── t1-detector.ts               ← T1 Confirmed: sqz_end + CI + slope + score≥3
│   │   ├── et-detector.ts               ← Early Touch: sqz_on + BB touch + MACD 1h
│   │   └── detector.interface.ts        ← interface IDetector { evaluate(ctx): Signal|null }
│   │
│   ├── signal/
│   │   ├── signal.types.ts              ← types: Signal, SignalSource, Direction
│   │   ├── signal-emitter.ts            ← HTTP POST al motor → /colibri/signal
│   │   └── signal-dedup.ts             ← anti-spam por símbolo+dirección+squeeze
│   │
│   ├── scheduler/
│   │   └── symbol-scheduler.ts         ← loop por símbolo cada 15s (staggered, no simultáneo)
│   │
│   └── logger/
│       └── scanner-logger.ts           ← stdout legible para PM2 logs + ALERT: patterns
│
├── tsconfig.json
├── package.json
└── ecosystem.config.js                 ← PM2 config
```

---

## Flujo de un tick (por símbolo)

```
Cada 15s por símbolo (staggered para no saturar Binance):

1. market-context.service
   → fetch klines 15m (últimas 50 velas)
   → calcular: BB(20,2σ), KC(20,1.5×ATR), CI(14), EMA20 slope, vol ratio
   → actualizar squeeze-context: sqz_on, sqz_dur, sqz_end

2. macd-context.service (cada 60s o cuando cierra vela 1h)
   → fetch klines 1h (últimas 40 velas)
   → calcular MACD(12,26,9)
   → exponer: mh (histogram), mh_prev, m1h_bull, m1h_bear

3. detectors (según MODEL_MAP[symbol])
   → t1-detector.evaluate(ctx)  si modelo es T1 o BOTH
   → et-detector.evaluate(ctx)  si modelo es ET o BOTH
   → retorna Signal | null

4. signal-dedup
   → ¿ya emití señal para este símbolo en este squeeze? → skip
   → ¿hay posición abierta en el motor? → skip (consultar /colibri/state)

5. signal-emitter
   → POST http://localhost:7331/colibri/signal
   → log: ALERT:SCANNER:SIGNAL sym=APTUSDT dir=LONG src=ET score=3
```

---

## MACDContextService — diseño

```typescript
// Responsabilidad: mantener el histograma MACD 1h actualizado por símbolo
// Actualiza: cada vez que cierra una vela 1h (no cada tick)

interface MACD1hState {
  histogram: number;
  prev: number;
  isBull: boolean;  // histogram > 0 && histogram > prev
  isBear: boolean;  // histogram < 0 && histogram < prev
  updatedAt: number;
}

class MACDContextService {
  private state: Map<string, MACD1hState> = new Map();

  async refresh(symbol: string): Promise<void>  // fetch + recalculate
  get(symbol: string): MACD1hState | null
  isStale(symbol: string): boolean  // si última actualización > 65min
}
```

**Importante:** no resampling de 15m. Usa el endpoint `/fapi/v1/klines?interval=1h` directamente — exacto, sin aproximación del backtest.

---

## SqueezeContextService — diseño

```typescript
interface SqueezeState {
  isOn: boolean;        // BB dentro de KC ahora
  duration: number;     // barras consecutivas con squeeze on
  justReleased: boolean; // sqz_end — primera barra fuera del squeeze
  bbUp: number;
  bbDn: number;
  ci14: number;
  slope: number;
}

class SqueezeContextService {
  private state: Map<string, SqueezeState> = new Map();
  update(symbol: string, klines: Kline[]): SqueezeState
}
```

---

## Detector interface — limpio y extensible

```typescript
interface IDetector {
  readonly source: 'T1' | 'ET';
  evaluate(symbol: string, squeeze: SqueezeState, macd: MACD1hState): Signal | null;
}

interface Signal {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  source: 'T1' | 'ET';
  score: number;        // 0-4 para T1, N/A para ET
  ci14: number;
  sqz_dur: number;
  m1h_hist: number;
  price: number;
  ts: number;
}
```

---

## scanner.config.ts — MODEL_MAP y parámetros

```typescript
export const MODEL_MAP: Record<string, 'T1' | 'ET' | 'BOTH' | 'OFF'> = {
  APTUSDT:    'BOTH',
  SUIUSDT:    'BOTH',
  OPUSDT:     'BOTH',
  ATOMUSDT:   'BOTH',
  NEARUSDT:   'BOTH',
  SOLUSDT:    'BOTH',
  LINKUSDT:   'BOTH',
  ARBUSDT:    'BOTH',
  LDOUSDT:    'BOTH',
  PENDLEUSDT: 'BOTH',
  INJUSDT:    'T1',
  WLDUSDT:    'T1',
  DOTUSDT:    'T1',
  SEIUSDT:    'T1',
  AVAXUSDT:   'T1',
  RUNEUSDT:   'ET',
  TIAUSDT:    'ET',
  STXUSDT:    'OFF',   // descartado
};

export const SCANNER_PARAMS = {
  CI_THRESHOLD: 45,
  CI_STRONG: 35,
  SQZ_MIN_T1: 5,       // sqz_dur mínimo para score +1 en T1
  SQZ_MIN_ET: 6,       // sqz_dur mínimo para ET
  VOL_THRESHOLD: 1.2,
  LONG_TOUCH_PCT: 0.030,  // ET LONG: 3% approach a banda inferior
  SCORE_MIN: 3,           // T1: score mínimo para emitir señal
  TICK_INTERVAL_MS: 15000, // 15s por símbolo
  MACD_REFRESH_MS: 65000,  // 65s para MACD 1h
};
```

---

## PM2 ecosystem

```javascript
// ecosystem.config.js
module.exports = {
  apps: [{
    name: 'ema-scanner-v2',
    script: 'dist/main.js',
    cwd: 'scripts/scanner',
    watch: false,
    env: { NODE_ENV: 'production', MOTOR_URL: 'http://localhost:7331' }
  }]
};
```

---

## Lo que NO está en el scanner (vive en el motor como hoy)

- RSI engine (M1/M2/M3/M1_EARLY) — forming-candle.worker.ts sigue igual
- Entry filters por símbolo (apt.filter.ts, etc.) — sin tocar
- SL/TP placement — executor.service.ts sin tocar
- Colibri state management — colibri.service.ts sin tocar

El scanner solo detecta y emite señal. El motor decide si ejecuta.

---

## Orden de desarrollo sugerido

```
Fase 1 — Infraestructura base (sin lógica de trading)
  [ ] tsconfig + package.json + ecosystem.config.js
  [ ] main.ts con loop vacío y logger
  [ ] MACDContextService — fetch 1h + MACD calc + tests
  [ ] SqueezeContextService — BB/KC/CI por símbolo + tests

Fase 2 — Detectors
  [ ] IDetector interface
  [ ] T1Detector — migrar lógica del backtest a TS tipado
  [ ] ETDetector — migrar lógica ET asimétrica
  [ ] SignalDedup — anti-spam por squeeze

Fase 3 — Emisión y coordinación
  [ ] SignalEmitter — HTTP POST al motor
  [ ] SymbolScheduler — staggered loop por símbolo
  [ ] Consulta /colibri/state antes de emitir (no pisar posición abierta)

Fase 4 — Testing y puesta en producción
  [ ] Testnet — validar señales vs PineScript v6
  [ ] Comparar timestamps señal backtest vs scanner real
  [ ] Deploy PM2 + logs → Claude Code Monitor
```

---

## Decisiones resueltas (del scanner actual)

| Pregunta | Respuesta |
|---|---|
| ¿Scanner consulta estado del motor? | No — motor filtra internamente. Scanner stateless puro. |
| ¿SL/TP los calcula scanner o motor? | Scanner propone, motor mantiene control. Sin cambios. |
| ¿Fire-and-forget o await? | Await response + log accepted/rejected + **timeout 3s** explícito |

## Lo que funciona bien en el scanner actual y se conserva

| Patrón | Conservar |
|---|---|
| `Promise.allSettled` — fallos aislados por símbolo | ✅ |
| BTC bias SMC 4h compartido por tick | ✅ |
| `[POST]`/`[TICK]`/`[ERR]` stdout para PM2 + Monitor | ✅ |
| `--mode=once` / `--symbols=` CLI flags | ✅ |
| `score: 0` en señal — motor calcula el score real | ✅ |

## Mejoras concretas sobre el scanner actual

| Problema actual | Mejora v2 |
|---|---|
| BB dual como único trigger | T1 (sqz_end) + ET (sqz_on touch) — modelo validado |
| Sin estado squeeze entre ticks | SqueezeContextService — duración acumulada persiste |
| MACD 1h recalculado cada tick | MACDContextService — cachea, refresca solo cada 65s |
| Todos los símbolos simultáneos | Staggered — distribuidos en el minuto, no burst |
| Sin MODEL_MAP | MODEL_MAP: T1/ET/BOTH/OFF por símbolo en config |
| Sin timeout en POST | Timeout 3s — si motor no responde, ERR y sigue |

## Campos nuevos en la señal (motor no necesita cambios — son adicionales)

```typescript
signal.source   = 'T1' | 'ET'   // qué detector disparó
signal.sqz_dur  = 8              // duración del squeeze al momento
signal.ci14     = 38.2           // CI actual
signal.t1_score = 3              // score T1 (0-4), 0 para ET
// shape ColibriSignal existente no cambia — campos extra ignorados si motor no los usa
```

---

*Plan generado: 2026-06-02 | Branch: feat/new-perspective*
*Backtest de referencia: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ema-bb-integrated-configs-2026-06.cjs`*
