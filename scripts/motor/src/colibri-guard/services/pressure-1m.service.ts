import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Kline1m,
  Pressure1mConfig,
  PressureCandle,
  PressureState,
} from './pressure-1m.types';
import { fetchKlines1m, fetchKlines5m } from './pressure-1m.fetcher';
import { evaluateConditionA } from './conditions/condition-a-reversal';
import { evaluateConditionB } from './conditions/condition-b-no-follow';
import { evaluateConditionC } from './conditions/condition-c-three-crows';
import { evaluateConditionD } from './conditions/condition-d-slow-bleed';

// Re-exportar para que colibri-guard.service.ts no cambie sus imports
export type { Pressure1mConfig } from './pressure-1m.types';

const PRESSURE_DIR = path.resolve(
  __dirname,
  '../../../data/live-operations/colibri/pressure-1m',
);

const TICK_MS = 15_000;
const EXIT_SCORE_THRESHOLD_DEFAULT = 5;
const LOSS_ZONE_PCT_DEFAULT = 0.3;

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class Pressure1mService implements OnModuleDestroy {
  private readonly logger = new Logger(Pressure1mService.name);
  private readonly states = new Map<string, PressureState>();
  private timer: NodeJS.Timeout | null = null;

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ─────────────────────────────────────────────────────────────

  async start(cfg: Pressure1mConfig): Promise<void> {
    if (this.states.has(cfg.symbol)) {
      this.logger.warn(`[${cfg.symbol}] Pressure1m ya activo — ignorando`);
      return;
    }

    if (!fs.existsSync(PRESSURE_DIR))
      fs.mkdirSync(PRESSURE_DIR, { recursive: true });

    // ── Baseline 1m (vol + spread) ────────────────────────────────────────────
    let baseline = 0;
    let baselineSpread = 0;
    try {
      const candles = await fetchKlines1m(cfg.symbol, 10);
      const closed = candles.slice(0, -1).slice(-8);
      baseline =
        closed.reduce((s, c) => s + c.volume, 0) / Math.max(closed.length, 1);
      baselineSpread =
        closed.reduce((s, c) => s + (c.high - c.low), 0) /
        Math.max(closed.length, 1);
    } catch (e) {
      this.logger.warn(
        `[${cfg.symbol}] No se pudo calcular baseline 1m: ${(e as Error).message}`,
      );
      baseline = 1;
      baselineSpread = 1;
    }

    // ── Baseline 5m ──────────────────────────────────────────────────────────
    let baseline5m = 0;
    if (cfg.use5mFilter ?? true) {
      try {
        const candles5m = await fetchKlines5m(cfg.symbol, 10);
        const closed5m = candles5m.slice(0, -1).slice(-8);
        baseline5m =
          closed5m.reduce((s, c) => s + c.volume, 0) /
          Math.max(closed5m.length, 1);
      } catch (e) {
        this.logger.warn(
          `[${cfg.symbol}] No se pudo calcular baseline 5m: ${(e as Error).message}`,
        );
        baseline5m = 1;
      }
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
      baselineSpread,
      baseline5m,
      startTime: Date.now(),
      minuteCount: 0,
      filePath,
      lastCandleTime: 0,
      last5mOpenTime: 0,
      last5mCandle: null,
      window: [],
      favorableVols: [],
      cvdRunning: 0,
      peakFavorablePrice: cfg.entryPrice,
      exitFired: false,
    };

    this.appendLine(filePath, {
      type: 'OPEN',
      trade_id: cfg.tradeId ?? null,
      symbol: cfg.symbol,
      direction: cfg.direction,
      entryPrice: cfg.entryPrice,
      baseline: parseFloat(baseline.toFixed(0)),
      baselineSpread: parseFloat(baselineSpread.toFixed(6)),
      baseline5m: parseFloat(baseline5m.toFixed(0)),
      mode: cfg.onExit ? 'ACTIVE' : 'LOG',
    });

    this.states.set(cfg.symbol, state);
    this.logger.log(
      `[${cfg.symbol}] Pressure1m iniciado — baseline1m=${baseline.toFixed(0)} baseline5m=${baseline5m.toFixed(0)} mode=${cfg.onExit ? 'ACTIVE' : 'LOG'}`,
    );

    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), TICK_MS);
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
      cvdFinal: parseFloat(state.cvdRunning.toFixed(3)),
    });

    this.states.delete(symbol);
    this.logger.log(
      `[${symbol}] Pressure1m detenido — ${state.minuteCount} velas | cvd_final=${state.cvdRunning.toFixed(2)}`,
    );

    if (this.states.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isActive(symbol: string): boolean {
    return this.states.has(symbol);
  }

  // ─── Loop principal ───────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    for (const [symbol, state] of this.states) {
      try {
        await this.processSymbol(symbol, state);
      } catch (e) {
        this.logger.warn(
          `[${symbol}] Pressure1m tick error: ${(e as Error).message}`,
        );
      }
    }
  }

  private async processSymbol(
    symbol: string,
    state: PressureState,
  ): Promise<void> {
    const { cfg } = state;

    // ── Vela 1m ──────────────────────────────────────────────────────────────
    const candles = await fetchKlines1m(symbol, 3);
    const raw = candles[candles.length - 2];
    if (!raw || raw.openTime === state.lastCandleTime) return;

    state.lastCandleTime = raw.openTime;
    state.minuteCount++;

    // ── Vela 5m — actualizar solo cuando cierra una nueva ────────────────────
    if (cfg.use5mFilter ?? true) {
      try {
        const candles5m = await fetchKlines5m(symbol, 3);
        const last5mClosed = candles5m[candles5m.length - 2];
        if (last5mClosed && last5mClosed.openTime !== state.last5mOpenTime) {
          state.last5mOpenTime = last5mClosed.openTime;
          state.last5mCandle = last5mClosed;
        }
      } catch {
        // no bloquear el tick si 5m falla
      }
    }

    // ── Construir vela con métricas ───────────────────────────────────────────
    const candle = this.buildCandle(raw, state);

    state.window.push(candle);
    if (state.window.length > 5) state.window.shift();

    // ── Actualizar CVD acumulado ──────────────────────────────────────────────
    state.cvdRunning = parseFloat((state.cvdRunning + candle.net).toFixed(3));

    // ── Actualizar peak favorable ─────────────────────────────────────────────
    if (cfg.direction === 'LONG' && candle.price > state.peakFavorablePrice) {
      state.peakFavorablePrice = candle.price;
    } else if (
      cfg.direction === 'SHORT' &&
      candle.price < state.peakFavorablePrice
    ) {
      state.peakFavorablePrice = candle.price;
    }

    // ── Volúmenes favorables ──────────────────────────────────────────────────
    const isFavorable =
      cfg.direction === 'LONG'
        ? candle.dir === 'bull' || candle.net > 0.1
        : candle.dir === 'bear' || candle.net < -0.1;
    if (isFavorable) {
      state.favorableVols.push(raw.volume);
      if (state.favorableVols.length > 5) state.favorableVols.shift();
    }

    this.appendLine(state.filePath, candle);

    this.logger.debug(
      `[${symbol}] t=${candle.t} ${candle.dir}` +
        ` net=${candle.net.toFixed(2)} clv=${candle.clv.toFixed(2)}` +
        ` spread=${candle.spreadRatio.toFixed(2)}x evr=${candle.evr === 99 ? 'N/A' : candle.evr.toFixed(2)}` +
        ` cvd=${state.cvdRunning.toFixed(2)} vsBase=${candle.vsBase.toFixed(1)}x` +
        ` exitScore=${candle.exitScore.toFixed(2)}` +
        (candle.wouldExit ? ' ← WOULD_EXIT' : ''),
    );

    // ── Evaluar condiciones de salida ─────────────────────────────────────────
    const condA = evaluateConditionA(state, candle.price, cfg);
    const condB = evaluateConditionB(state, cfg);
    const condC = evaluateConditionC(state, cfg);
    const condD = evaluateConditionD(state, cfg);

    const newCondition = condA.fires
      ? condA
      : condB.fires
        ? condB
        : condC.fires
          ? condC
          : condD.fires
            ? condD
            : null;

    const wouldExitClassic = candle.wouldExit;
    const wouldExitNew = newCondition !== null;
    const wouldExit = wouldExitClassic || wouldExitNew;

    if (wouldExit) {
      const reason = wouldExitNew
        ? `${newCondition!.reason ?? newCondition!.tag}`
        : `exitScore=${candle.exitScore.toFixed(1)} net=${candle.net.toFixed(2)} vsBase=${candle.vsBase.toFixed(1)}x price=${candle.price}`;

      const exitTag = wouldExitNew
        ? `[COND-${newCondition!.tag}]`
        : '[CLASSIC]';

      if (cfg.onExit && !state.exitFired) {
        state.exitFired = true;
        const R = '\x1b[0m', B = '\x1b[1m', RED = '\x1b[31m', DIM = '\x1b[2m';
        const dirArrow = cfg.direction === 'SHORT' ? '▼' : '▲';
        const lev = cfg.leverage ?? 1;
        const rawPct = cfg.direction === 'SHORT'
          ? (cfg.entryPrice - candle.price) / cfg.entryPrice * 100
          : (candle.price - cfg.entryPrice) / cfg.entryPrice * 100;
        const pnlTag = `pnl=${rawPct.toFixed(2)}%  pnl_real=${(rawPct * lev).toFixed(2)}% (${lev}x)`;
        process.stdout.write(
          `${RED}┌─ 🔴 PRESSURE EXIT ───────────────────────────────────┐${R}\n` +
          `${RED}|${R}  ${B}${exitTag}${R}  ${B}${symbol}${R}  ${dirArrow} ${cfg.direction}  min=${candle.t}  price=${candle.price}  entry=${cfg.entryPrice}\n` +
          `${RED}|${R}  ${DIM}exitScore=${candle.exitScore.toFixed(1)}  cvd=${state.cvdRunning.toFixed(2)}  ${pnlTag}${R}\n` +
          `${RED}|${R}  ${DIM}${reason}${R}\n` +
          `${RED}└────────────────────────────────────────────────────────┘${R}\n`,
        );
        process.stdout.write(
          `ALERT:PRESSURE:EXIT_ACTIVE sym=${symbol} tag=${exitTag} t=${candle.t} ${reason}\n`,
        );
        cfg.onExit(reason);
      } else if (!cfg.onExit) {
        process.stdout.write(
          `ALERT:PRESSURE:WOULD_EXIT sym=${symbol} tag=${exitTag} t=${candle.t} ${reason}\n`,
        );
      }
    }

    // ── Warning pre-exit: presión acumulándose pero sin disparar aún ─────────
    if (!wouldExit && !state.exitFired) {
      const exitScoreThreshold =
        cfg.exitScoreThreshold ?? EXIT_SCORE_THRESHOLD_DEFAULT;
      const warningScore = exitScoreThreshold * 0.7;
      if (candle.exitScore >= warningScore) {
        process.stdout.write(
          `ALERT:PRESSURE:WARNING sym=${symbol} exitScore=${candle.exitScore.toFixed(1)} cvd=${state.cvdRunning.toFixed(2)}\n`,
        );
      }
    }
  }

  // ─── Cálculo de métricas ──────────────────────────────────────────────────────

  private buildCandle(raw: Kline1m, state: PressureState): PressureCandle {
    const { cfg, baseline, baselineSpread, startTime, window } = state;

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

    // CLV: donde cerró el precio dentro del rango. +1=techo, -1=piso.
    const clv =
      range > 0
        ? parseFloat((((raw.close - raw.low) / range) * 2 - 1).toFixed(3))
        : 0;

    const dir: 'bull' | 'bear' | 'doji' =
      raw.close > raw.open ? 'bull' : raw.close < raw.open ? 'bear' : 'doji';

    const vsBase =
      baseline > 0 ? parseFloat((raw.volume / baseline).toFixed(2)) : 0;

    // ── Spread Ratio — tercer eje VSA ─────────────────────────────────────────
    // ≥1.2 = Wide (convicción real) | ≤0.83 = Narrow (absorción posible)
    const spreadRatio =
      baselineSpread > 0
        ? parseFloat((range / baselineSpread).toFixed(3))
        : 1.0;

    // ── Effort vs Result ──────────────────────────────────────────────────────
    // spreadRatio / |net|: < 0.5 = vol sin movimiento = absorción
    // Solo válido cuando hay NTI significativo (descarta velas casi neutras)
    const absNet = Math.abs(net);
    const evr =
      absNet > 0.05 ? parseFloat((spreadRatio / absNet).toFixed(2)) : 99; // sin NTI significativo → EvR irrelevante

    // ── Exit score con CLV quality ────────────────────────────────────────────
    // VSA: velas que cierran en la dirección adversa CON convicción de CLV
    // pesan más; velas con CLV que indica absorción (buyers recuperaron el close)
    // pesan menos. Multiplicadores conservadores — validar con datos de producción.
    //
    //   CLV confirma presión adversa (≥0.2 SHORT | ≤-0.2 LONG): × 1.15
    //   CLV neutro (zona media):                                  × 1.00
    //   CLV indica absorción (≤-0.2 SHORT | ≥+0.2 LONG):         × 0.85
    //
    // Resultado: exitScore idéntico al anterior cuando CLV es neutro.
    // Cambia ±15% en casos extremos — no rompe el comportamiento existente.
    const clvMultiplier = (c: { net: number; clv?: number }): number => {
      if (c.clv === undefined) return 1.0;
      if (cfg.direction === 'SHORT') {
        // Adverso para SHORT = bulls ganaron → clv alto = absorción de sellers
        return c.clv > 0.2 ? 1.15 : c.clv < -0.2 ? 0.85 : 1.0;
      } else {
        // Adverso para LONG = bears ganaron → clv bajo = absorción de buyers
        return c.clv < -0.2 ? 1.15 : c.clv > 0.2 ? 0.85 : 1.0;
      }
    };

    const recent = [...window.slice(-2), { net, vsBase, dir, clv }];
    const against =
      cfg.direction === 'SHORT'
        ? recent.filter((c) => c.dir === 'bull' || c.net > 0.1)
        : recent.filter((c) => c.dir === 'bear' || c.net < -0.1);

    const exitScore = parseFloat(
      against
        .reduce((s, c) => s + Math.abs(c.net) * c.vsBase * clvMultiplier(c), 0)
        .toFixed(2),
    );

    const lossZoneFactor = 1 - (cfg.lossZonePct ?? LOSS_ZONE_PCT_DEFAULT) / 100;
    const inLossZone =
      cfg.direction === 'LONG'
        ? raw.close < cfg.entryPrice * lossZoneFactor
        : raw.close > cfg.entryPrice * (2 - lossZoneFactor);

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

    // ── Threshold dinámico de 2 niveles (M1_EARLY) ───────────────────────────
    // Nivel 1 — DEFAULT: precio cerca de entry o en ganancia.
    //   No salir en ruido — dejar que el trade haga su trabajo.
    //   threshold 4.0 (SHORT) / 4.5 (LONG — rebote necesita más tiempo)
    //
    // Nivel 2 — ESTRICTO: pérdida ≥ 0.2% desde entry.
    //   Con SL en 0.7%, a -0.2% ya se consumió ~28% del margen disponible.
    //   Si la presión adversa confirma (CLV + CVD), salir antes del SL.
    //   threshold 3.0 (SHORT) / 3.5 (LONG)
    //
    // Por qué ya no 4 tramos: el tramo 1 anterior (threshold 3.5 en +0.001% de ganancia)
    // era demasiado ansioso — una vela adversa de ruido post-entrada sacaba el trade.
    let exitScoreThreshold =
      cfg.exitScoreThreshold ?? EXIT_SCORE_THRESHOLD_DEFAULT;
    let dynamicTramo = '';
    if (cfg.dynamicPressure && cfg.entryPrice > 0) {
      const pnlPct =
        cfg.direction === 'SHORT'
          ? ((cfg.entryPrice - raw.close) / cfg.entryPrice) * 100
          : ((raw.close - cfg.entryPrice) / cfg.entryPrice) * 100;
      const isLong = cfg.direction === 'LONG';
      const STRICT_LOSS_THRESHOLD = -0.2; // pérdida ≥ 0.2% → nivel estricto
      if (pnlPct <= STRICT_LOSS_THRESHOLD) {
        // Nivel 2 — ESTRICTO: perdida significativa, SL ya comprometido
        exitScoreThreshold = isLong ? 3.5 : 3.0;
        dynamicTramo = `nivel=ESTRICTO pnl=${pnlPct.toFixed(2)}% thr=${exitScoreThreshold}`;
      } else {
        // Nivel 1 — DEFAULT: zona neutra o ganancia, dejar respirar
        exitScoreThreshold = isLong ? 4.5 : 4.0;
        dynamicTramo = `nivel=DEFAULT pnl=${pnlPct.toFixed(2)}% thr=${exitScoreThreshold}`;
      }
    }
    const wouldExit =
      inLossZone && (exitScore >= exitScoreThreshold || volDivergence);

    return {
      t: Math.round((raw.openTime - startTime) / 60_000),
      dir,
      net,
      vol: Math.round(raw.volume),
      vsBase,
      body,
      clv,
      spreadRatio,
      evr,
      price: raw.close,
      exitScore,
      cvdRunning: parseFloat((state.cvdRunning + net).toFixed(3)), // snapshot post-vela
      wouldExit,
      ...(dynamicTramo ? { dynamic: dynamicTramo } : {}),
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
}
