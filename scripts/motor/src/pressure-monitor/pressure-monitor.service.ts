import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

const PRESSURE_DIR = path.resolve(
  __dirname,
  '../../data/live-operations/colibri/pressure',
);

const TICK_MS = 60_000;

// ─── Tipos públicos ───────────────────────────────────────────────────────────

export interface PressureConfig {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  tradeId?: string;
  /** Si se provee, se llama cuando el exitScore supera el umbral activo. */
  onExit?: (reason: string) => void;
  /** Si se provee, se llama una vez cuando el precio alcanza triggerPct% de ganancia. floorPrice = precio al que mover el SL. */
  onProfitLock?: (floorPrice: number) => void;
  /** Step 1 — % de ganancia que activa el primer lock (ej. 0.4). */
  profitLockTriggerPct?: number;
  /** Step 1 — % de ganancia al que se mueve el SL en el primer lock (ej. 0.1). */
  profitLockFloorPct?: number;
  /** Step 2 — % de ganancia que activa el segundo lock (ej. 0.8). */
  profitLockTriggerPct2?: number;
  /** Step 2 — % de ganancia al que se mueve el SL en el segundo lock (ej. 0.7). */
  profitLockFloorPct2?: number;
}

interface Kline1m {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVol: number;
}

interface PressureCandle {
  t: number; // minutos desde entrada
  dir: 'bull' | 'bear' | 'doji';
  net: number; // netPressure: (buyVol - sellVol) / vol, -1 a +1
  vol: number; // volumen total de la vela
  vsBase: number; // vol / baseline
  body: number; // bodyRatio: |close-open| / (high-low), 0–1
  price: number; // close de la vela
  // campos de análisis — siempre calculados, útiles en modo LOG
  exitScore: number; // presión acumulada contra posición (últimas 3 velas)
  wouldExit: boolean; // si exitScore supera umbral activo
}

interface PressureState {
  cfg: PressureConfig;
  baseline: number; // avg vol de las primeras 8 velas 1m al abrir
  startTime: number;
  minuteCount: number;
  filePath: string;
  lastCandleTime: number; // evita procesar la misma vela dos veces
  window: PressureCandle[]; // últimas 5 velas para cálculo de exitScore
  favorableVols: number[]; // últimas 5 velas favorables — para vol divergencia
  exitFired: boolean; // guard: evita disparar onExit más de una vez por trade
  profitLockFired: boolean;  // guard step 1
  profitLockFired2: boolean; // guard step 2
}

// ─── Umbral de salida activa ──────────────────────────────────────────────────
// Muy alto para que en modo LOG nunca dispare.
// Bajar a ~15 cuando los datos de producción lo validen.
const EXIT_SCORE_THRESHOLD = 5;

@Injectable()
export class PressureMonitorService implements OnModuleDestroy {
  private readonly logger = new Logger(PressureMonitorService.name);
  private readonly states = new Map<string, PressureState>();
  private timer: NodeJS.Timeout | null = null;

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ─────────────────────────────────────────────────────────────

  async start(cfg: PressureConfig): Promise<void> {
    if (this.states.has(cfg.symbol)) {
      this.logger.warn(`[${cfg.symbol}] PressureMonitor ya activo — ignorando`);
      return;
    }

    if (!fs.existsSync(PRESSURE_DIR))
      fs.mkdirSync(PRESSURE_DIR, { recursive: true });

    let baseline = 0;
    try {
      const candles = await this.fetchKlines(cfg.symbol, 10);
      // tomar las primeras 8 velas cerradas (excluir la última que puede estar formando)
      const closed = candles.slice(0, -1).slice(-8);
      baseline =
        closed.reduce((s, c) => s + c.volume, 0) / Math.max(closed.length, 1);
    } catch (e) {
      this.logger.warn(
        `[${cfg.symbol}] No se pudo calcular baseline: ${(e as Error).message}`,
      );
      baseline = 1; // fallback para evitar división por cero
    }

    const date = new Date().toISOString().slice(0, 10);
    const dayDir = path.join(PRESSURE_DIR, date);
    if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });
    const fileName = cfg.tradeId
      ? `${cfg.tradeId}.jsonl`
      : `${date}-${cfg.symbol}-${cfg.direction}-${cfg.entryPrice}.jsonl`;
    const filePath = path.join(dayDir, fileName);

    const state: PressureState = {
      cfg,
      baseline,
      startTime: Date.now(),
      minuteCount: 0,
      filePath,
      lastCandleTime: 0,
      window: [],
      favorableVols: [],
      exitFired: false,
      profitLockFired: false,
      profitLockFired2: false,
    };

    // Escribir cabecera del archivo
    this.appendLine(filePath, {
      type: 'OPEN',
      symbol: cfg.symbol,
      direction: cfg.direction,
      entryPrice: cfg.entryPrice,
      baseline: parseFloat(baseline.toFixed(0)),
      mode: cfg.onExit ? 'ACTIVE' : 'LOG',
    });

    this.states.set(cfg.symbol, state);
    this.logger.log(
      `[${cfg.symbol}] PressureMonitor iniciado — baseline=${baseline.toFixed(0)} mode=${cfg.onExit ? 'ACTIVE' : 'LOG'}`,
    );

    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
    }
  }

  stop(symbol: string, outcome?: string): void {
    const state = this.states.get(symbol);
    if (!state) return;

    this.appendLine(state.filePath, {
      type: 'CLOSE',
      outcome: outcome ?? 'UNKNOWN',
      candles: state.minuteCount,
      durationMin: Math.round((Date.now() - state.startTime) / 60_000),
    });

    this.states.delete(symbol);
    this.logger.log(
      `[${symbol}] PressureMonitor detenido — ${state.minuteCount} velas registradas`,
    );

    if (this.states.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ─── Loop principal ───────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    for (const [symbol, state] of this.states) {
      try {
        await this.processSymbol(symbol, state);
      } catch (e) {
        this.logger.warn(
          `[${symbol}] PressureMonitor tick error: ${(e as Error).message}`,
        );
      }
    }
  }

  private async processSymbol(
    symbol: string,
    state: PressureState,
  ): Promise<void> {
    const candles = await this.fetchKlines(symbol, 3);
    // penúltima = última vela completamente cerrada
    const raw = candles[candles.length - 2];
    if (!raw || raw.openTime === state.lastCandleTime) return;

    state.lastCandleTime = raw.openTime;
    state.minuteCount++;

    const candle = this.buildCandle(raw, state);

    // Actualizar ventana rolling (últimas 5)
    state.window.push(candle);
    if (state.window.length > 5) state.window.shift();

    // Actualizar ventana de volúmenes favorables (últimas 5 velas a favor)
    const isFavorable =
      state.cfg.direction === 'LONG'
        ? candle.dir === 'bull' || candle.net > 0.1
        : candle.dir === 'bear' || candle.net < -0.1;
    if (isFavorable) {
      state.favorableVols.push(raw.volume);
      if (state.favorableVols.length > 5) state.favorableVols.shift();
    }

    this.appendLine(state.filePath, candle);

    this.logger.debug(
      `[${symbol}] t=${candle.t} ${candle.dir} net=${candle.net.toFixed(2)} ` +
        `vsBase=${candle.vsBase.toFixed(1)}x exitScore=${candle.exitScore.toFixed(1)}` +
        (candle.wouldExit ? ' ← WOULD_EXIT' : ''),
    );

    if (candle.wouldExit) {
      const reason = `exitScore=${candle.exitScore.toFixed(1)} net=${candle.net.toFixed(2)} vsBase=${candle.vsBase.toFixed(1)}x price=${candle.price}`;
      if (state.cfg.onExit && !state.exitFired) {
        // Modo ACTIVE — disparar salida
        state.exitFired = true;
        this.logger.warn(`[${symbol}] EXIT ACTIVO — ${reason}`);
        process.stdout.write(
          `ALERT:PRESSURE:EXIT_ACTIVE sym=${symbol} t=${candle.t} ${reason}\n`,
        );
        state.cfg.onExit(reason);
      } else if (!state.cfg.onExit) {
        // Modo LOG — registrar que habría salido (trazabilidad)
        process.stdout.write(
          `ALERT:PRESSURE:WOULD_EXIT sym=${symbol} t=${candle.t} ${reason}\n`,
        );
      }
    }

    // Profit lock: dos steps — step 1 (ej. 0.4%→0.1%) y step 2 (ej. 0.8%→0.7%)
    if (state.cfg.onProfitLock) {
      const { entryPrice, direction } = state.cfg;

      // Step 1
      if (
        !state.profitLockFired &&
        state.cfg.profitLockTriggerPct !== undefined &&
        state.cfg.profitLockFloorPct !== undefined
      ) {
        const triggerMult = state.cfg.profitLockTriggerPct / 100;
        const floorMult = state.cfg.profitLockFloorPct / 100;
        const hitTrigger =
          direction === 'LONG'
            ? raw.close >= entryPrice * (1 + triggerMult)
            : raw.close <= entryPrice * (1 - triggerMult);

        if (hitTrigger) {
          state.profitLockFired = true;
          const floorPrice =
            direction === 'LONG'
              ? parseFloat((entryPrice * (1 + floorMult)).toFixed(4))
              : parseFloat((entryPrice * (1 - floorMult)).toFixed(4));
          const G = '\x1b[32m', B = '\x1b[1m', R = '\x1b[0m', DIM = '\x1b[2m';
          process.stdout.write(
            `${G}┌─ 🔒 PROFIT LOCK step 1 ────────────────────────────┐${R}\n` +
            `${G}|${R}  ${B}${symbol}${R}  ${direction}  price=${G}${B}${raw.close}${R}  trigger=${state.cfg.profitLockTriggerPct}%\n` +
            `${G}|${R}  ${DIM}SL movido a ${floorPrice} (+${state.cfg.profitLockFloorPct}% favor)${R}\n` +
            `${G}└───────────────────────────────────────────────────┘${R}\n` +
            `${DIM}  ALERT:PRESSURE:PROFIT_LOCK sym=${symbol} step=1 t=${candle.t} price=${raw.close} floorSL=${floorPrice}${R}\n`,
          );
          state.cfg.onProfitLock(floorPrice);
        }
      }

      // Step 2
      if (
        !state.profitLockFired2 &&
        state.cfg.profitLockTriggerPct2 !== undefined &&
        state.cfg.profitLockFloorPct2 !== undefined
      ) {
        const triggerMult2 = state.cfg.profitLockTriggerPct2 / 100;
        const floorMult2 = state.cfg.profitLockFloorPct2 / 100;
        const hitTrigger2 =
          direction === 'LONG'
            ? raw.close >= entryPrice * (1 + triggerMult2)
            : raw.close <= entryPrice * (1 - triggerMult2);

        if (hitTrigger2) {
          state.profitLockFired2 = true;
          const floorPrice2 =
            direction === 'LONG'
              ? parseFloat((entryPrice * (1 + floorMult2)).toFixed(4))
              : parseFloat((entryPrice * (1 - floorMult2)).toFixed(4));
          const G = '\x1b[32m', B = '\x1b[1m', R = '\x1b[0m', DIM = '\x1b[2m';
          process.stdout.write(
            `${G}┌─ 🔒 PROFIT LOCK step 2 ────────────────────────────┐${R}\n` +
            `${G}|${R}  ${B}${symbol}${R}  ${direction}  price=${G}${B}${floorPrice2}${R}  trigger=${state.cfg.profitLockTriggerPct2}%\n` +
            `${G}|${R}  ${DIM}SL movido a ${floorPrice2} (+${state.cfg.profitLockFloorPct2}% favor)${R}\n` +
            `${G}└───────────────────────────────────────────────────┘${R}\n` +
            `${DIM}  ALERT:PRESSURE:PROFIT_LOCK sym=${symbol} step=2 t=${candle.t} price=${raw.close} floorSL=${floorPrice2}${R}\n`,
          );
          process.stdout.write(
            `ALERT:PRESSURE:PROFIT_LOCK sym=${symbol} step=2 t=${candle.t} price=${raw.close} floorSL=${floorPrice2}\n`,
          );
          state.cfg.onProfitLock(floorPrice2);
        }
      }
    }
  }

  // ─── Cálculo de métricas ──────────────────────────────────────────────────────

  private buildCandle(raw: Kline1m, state: PressureState): PressureCandle {
    const { cfg, baseline, startTime, window } = state;

    const sellVol = raw.volume - raw.takerBuyVol;
    const net =
      raw.volume > 0
        ? parseFloat(((raw.takerBuyVol - sellVol) / raw.volume).toFixed(3))
        : 0;

    const range = raw.high - raw.low;
    const body =
      range > 0
        ? parseFloat((Math.abs(raw.close - raw.open) / range).toFixed(3))
        : 0;

    const dir: 'bull' | 'bear' | 'doji' =
      raw.close > raw.open ? 'bull' : raw.close < raw.open ? 'bear' : 'doji';

    const vsBase =
      baseline > 0 ? parseFloat((raw.volume / baseline).toFixed(2)) : 0;

    // Presión acumulada contra la posición en las últimas 3 velas + la actual
    const recent = [...window.slice(-2), { net, vsBase, dir }];
    const against =
      cfg.direction === 'SHORT'
        ? recent.filter((c) => c.dir === 'bull' || c.net > 0.1)
        : recent.filter((c) => c.dir === 'bear' || c.net < -0.1);

    const exitScore = parseFloat(
      against.reduce((s, c) => s + Math.abs(c.net) * c.vsBase, 0).toFixed(2),
    );

    // Solo activa si el precio ya está ≥0.3% en contra — calibrado vs 0.5% y 0.1% en backtest SOL
    const inLossZone =
      cfg.direction === 'LONG'
        ? raw.close < cfg.entryPrice * 0.997
        : raw.close > cfg.entryPrice * 1.003;

    // Vol divergencia: vela adversa con volumen ≥3× promedio de últimas 5 velas favorables
    const isAdverse =
      cfg.direction === 'LONG'
        ? dir === 'bear' || net < -0.1
        : dir === 'bull' || net > 0.1;
    const { favorableVols } = state;
    let volDivergence = false;
    if (inLossZone && isAdverse && favorableVols.length >= 2) {
      const avgFav =
        favorableVols.reduce((s, v) => s + v, 0) / favorableVols.length;
      volDivergence = raw.volume >= avgFav * 3;
    }

    const wouldExit =
      inLossZone && (exitScore >= EXIT_SCORE_THRESHOLD || volDivergence);

    return {
      t: Math.round((raw.openTime - startTime) / 60_000),
      dir,
      net,
      vol: Math.round(raw.volume),
      vsBase,
      body,
      price: raw.close,
      exitScore,
      wouldExit,
    };
  }

  // ─── I/O ──────────────────────────────────────────────────────────────────────

  private appendLine(filePath: string, data: object): void {
    try {
      fs.appendFileSync(filePath, JSON.stringify(data) + '\n', 'utf8');
    } catch (e) {
      this.logger.warn(`appendLine error: ${(e as Error).message}`);
    }
  }

  // ─── Binance public klines ────────────────────────────────────────────────────

  private fetchKlines(symbol: string, limit: number): Promise<Kline1m[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=${limit}`;
      https
        .get(url, (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              const raw: (string | number)[][] = JSON.parse(data);
              resolve(
                raw.map((k) => ({
                  openTime: k[0] as number,
                  open: parseFloat(k[1] as string),
                  high: parseFloat(k[2] as string),
                  low: parseFloat(k[3] as string),
                  close: parseFloat(k[4] as string),
                  volume: parseFloat(k[5] as string),
                  takerBuyVol: parseFloat(k[9] as string),
                })),
              );
            } catch {
              reject(new Error(`klines parse error: ${data.slice(0, 100)}`));
            }
          });
        })
        .on('error', reject);
    });
  }
}
