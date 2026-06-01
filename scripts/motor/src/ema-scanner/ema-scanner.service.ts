// ── EMA Scanner Service ───────────────────────────────────────────────────────
// Orquestador del scanner EMA Pullback. Loop cada 60s por símbolo.
//
// Flujo por símbolo (SHORT como ejemplo, LONG simétrico):
//   1. Fetch klines 15m (últimas 50 velas)
//   2. Regime engine: CI < 40 → trending; si lateral → saltar
//   3. Trend state engine: EMA 20 con slope negativo + 5+ velas bajo EMA → DOWN
//   4. Si tendencia confirmada → activate() / renovar activación
//   5. Si activación activa → pullback engine: precio en zona EMA
//   6. Si pullback válido y bb_pct ≥ 0.75 → emitir señal
//   7. Invalidación: si precio cruza EMA en contra o CI sube a lateral → invalidate()
// ─────────────────────────────────────────────────────────────────────────────

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { FetcherService } from '../fetcher/fetcher.service';
import { RsiService } from '../rsi/rsi.service';
import { calcChoppinessIndex } from './engines/regime.engine';
import { evaluateTrendState } from './engines/trend-state.engine';
import {
  evaluatePullback,
  detectRejectionCandle,
} from './engines/pullback.engine';
import type { OhlcBar } from './engines/regime.engine';
import { ActivationState } from './activation/activation-state';
import { ActivationStore } from './activation/activation-store';
import { SignalEmitter } from './signal-emitter';
import { COLIBRI_SYMBOLS } from '../colibri/colibri.config';

// ─── Parámetros del scanner ───────────────────────────────────────────────────

const SCAN_INTERVAL_MS = 60_000; // loop cada 60s
const KLINES_LIMIT = 60; // velas 15m a traer
const CI_TRENDING_THRESHOLD = 40; // CI < 40 → tendencia activa
const BB_PCT_TRIGGER = 0.75; // bb_pct ≥ 0.75 → trigger de señal
const SIGNAL_COOLDOWN_MS = 15 * 60_000; // no re-emitir señal por mismo símbolo en 15min

// ─── Helpers ──────────────────────────────────────────────────────────────────

function calcBbPct(closes: number[], period = 20, stdMult = 2): number {
  if (closes.length < period) return 0;
  const slice = closes.slice(-period);
  const mean = slice.reduce((s, v) => s + v, 0) / period;
  const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  const upper = mean + stdMult * std;
  const price = closes[closes.length - 1];
  if (upper === mean) return 0;
  // Para SHORT: (price - mean) / (upper - mean). Negativo para LONG.
  return (price - mean) / (upper - mean);
}

function calcVol20avg(bars: OhlcBar[]): number {
  const vols = (bars as (OhlcBar & { volume?: number })[])
    .slice(-20)
    .map((b) => b.volume ?? 0);
  return vols.reduce((s, v) => s + v, 0) / vols.length;
}

function toBtcBias(btcRsi1h: number): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  if (btcRsi1h >= 55) return 'BULLISH';
  if (btcRsi1h <= 45) return 'BEARISH';
  return 'NEUTRAL';
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class EmaScannerService implements OnModuleInit {
  private readonly logger = new Logger(EmaScannerService.name);
  private readonly activation = new ActivationState();
  private readonly store = new ActivationStore();
  private readonly signalCooldown = new Map<string, number>(); // symbol → last emit ts
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly fetcher: FetcherService,
    private readonly rsiService: RsiService,
    private readonly emitter: SignalEmitter,
  ) {}

  onModuleInit() {
    // Restaurar activaciones persistidas (sobreviven pm2 restart)
    const saved = this.store.load();
    for (const entry of saved) {
      this.activation.activate(entry);
    }
    this.logger.log(
      `EMA Scanner iniciado. Símbolos: ${Object.keys(COLIBRI_SYMBOLS).join(', ')}. Activaciones restauradas: ${saved.length}`,
    );
    this.startLoop();
  }

  private startLoop() {
    const scan = () => {
      void this.scanAll().catch((err) => {
        this.logger.error('Error en scanAll:', err);
      });
    };
    scan(); // tick inmediato
    this.timer = setInterval(scan, SCAN_INTERVAL_MS);
  }

  private async scanAll() {
    const symbols = Object.keys(COLIBRI_SYMBOLS);
    await Promise.allSettled(symbols.map((s) => this.scanSymbol(s)));
    // Solo persistir si hubo cambios (activate/invalidate/expiración)
    if (this.activation.isDirty()) {
      this.store.save(this.activation.all());
      this.activation.consumeDirty();
    }
  }

  private async scanSymbol(symbol: string) {
    try {
      // 1. Klines 15m
      const raw = await this.fetcher.symKlines(symbol, '15m', KLINES_LIMIT);
      // Excluir la vela en formación (última)
      const closed = raw.slice(0, -1);
      const bars: (OhlcBar & { open: number; volume: number })[] = closed.map(
        (k) => ({
          high: k.h,
          low: k.l,
          close: k.c,
          open: k.o,
          volume: k.vol,
        }),
      );
      if (bars.length < 30) return;

      const closes = bars.map((b) => b.close);
      const lastBar = bars[bars.length - 1];
      const currentPrice = lastBar.close;

      // 2. Regime
      const { ci, regime } = calcChoppinessIndex(bars);

      // 3. Trend state
      const trend = evaluateTrendState(bars);

      // 4. Activación / invalidación
      const existingActivation = this.activation.getActive(symbol);

      if (existingActivation) {
        // Invalidar si el CI subió a lateral o la tendencia se rompió
        const priceCrossedEma =
          existingActivation.direction === 'SHORT'
            ? currentPrice > trend.ema20 * 1.002 // cruzó el EMA con margen
            : currentPrice < trend.ema20 * 0.998;

        const ciWentLateral = ci > 61.8;

        if (priceCrossedEma || ciWentLateral) {
          const reason = ciWentLateral ? 'ci_changed' : 'trend_broken';
          this.activation.invalidate(symbol, reason);
          this.logger.log(
            `[EMA] ${symbol} activación invalidada: ${reason} ci=${ci} price=${currentPrice.toFixed(4)} ema=${trend.ema20.toFixed(4)}`,
          );
          return;
        }
      }

      // Activar si hay tendencia confirmada en CI trending
      if (ci < CI_TRENDING_THRESHOLD && trend.direction !== 'NONE') {
        const dir = trend.direction === 'DOWN' ? 'SHORT' : 'LONG';

        // Renovar solo si la dirección coincide o no hay activación
        const shouldActivate =
          !existingActivation || existingActivation.direction !== dir;

        if (shouldActivate) {
          // RSI 15m para el registro de activación
          const rsiResult = await this.rsiService.getRsiSeries({
            symbol,
            interval: '15m',
            limit: 50,
          });
          const rsi15m = rsiResult.current;

          this.activation.activate({
            symbol,
            direction: dir,
            ema20AtActivation: trend.ema20,
            rsiAtActivation: rsi15m,
            ci14AtActivation: ci,
            candlesInTrend: trend.candlesInTrend,
          });

          this.logger.log(
            `[EMA] ${symbol} activado ${dir} — ci=${ci} ema20=${trend.ema20.toFixed(4)} candles=${trend.candlesInTrend} rsi=${rsi15m.toFixed(1)}`,
          );
        }
      }

      // 5. Si hay activación activa → evaluar pullback y trigger
      const activation = this.activation.getActive(symbol);
      if (!activation) return;

      // RSI 15m y 1h
      const [rsi15mResult, rsi1hResult] = await Promise.all([
        this.rsiService.getRsiSeries({ symbol, interval: '15m', limit: 50 }),
        this.rsiService.getRsiSeries({ symbol, interval: '1h', limit: 30 }),
      ]);
      const rsi15m = rsi15mResult.current;
      const rsi1h = rsi1hResult.current;

      const vol20avg = calcVol20avg(bars);

      const bbPct = calcBbPct(closes);
      const absBbPct = Math.abs(bbPct);

      // 6. Pullback engine
      const pullback = evaluatePullback({
        bars,
        ema20: trend.ema20,
        rsi15m,
        bbPct,
        vol20avg,
        direction: activation.direction,
      });

      if (!pullback.isPullback) {
        // Log silencioso — no spam
        return;
      }

      const hasRejection = detectRejectionCandle(
        lastBar,
        trend.ema20,
        activation.direction,
      );
      const score = pullback.score + (hasRejection ? 1 : 0);

      // 7. Trigger: bb_pct ≥ BB_PCT_TRIGGER (precio en extremo de la BB = pullback agotado)
      const triggerFired =
        activation.direction === 'SHORT'
          ? bbPct >= BB_PCT_TRIGGER
          : bbPct <= -BB_PCT_TRIGGER;

      if (!triggerFired) {
        this.logger.debug(
          `[EMA] ${symbol} ${activation.direction} pullback activo — esperando trigger bb_pct (actual=${bbPct.toFixed(2)} thr=${BB_PCT_TRIGGER})`,
        );
        return;
      }

      // Cooldown anti-spam
      const lastEmit = this.signalCooldown.get(symbol) ?? 0;
      if (Date.now() - lastEmit < SIGNAL_COOLDOWN_MS) return;

      // Obtener funding y BTC bias
      const [funding, btcRsi1h] = await Promise.allSettled([
        this.fetcher.symFunding(symbol),
        this.rsiService
          .getRsiSeries({ symbol: 'BTCUSDT', interval: '1h', limit: 30 })
          .then((r) => r.current),
      ]);

      const fundingVal = funding.status === 'fulfilled' ? funding.value : 0;
      const btcRsiVal = btcRsi1h.status === 'fulfilled' ? btcRsi1h.value : 50;

      this.signalCooldown.set(symbol, Date.now());

      await this.emitter.emit({
        symbol,
        direction: activation.direction,
        entry: currentPrice,
        ema20: trend.ema20,
        rsi15m,
        rsi1h,
        bbPct: absBbPct,
        funding: fundingVal,
        btcBias: toBtcBias(btcRsiVal),
        volRatio:
          vol20avg > 0
            ? bars.slice(-3).reduce((s, b) => s + b.volume, 0) / 3 / vol20avg
            : 1,
        score,
        hourUTC: new Date().getUTCHours(),
        monthUTC: new Date().getUTCMonth() + 1,
      });

      this.logger.log(
        `[EMA] ${symbol} ${activation.direction} SEÑAL EMITIDA score=${score} bb_pct=${bbPct.toFixed(2)} rsi15m=${rsi15m.toFixed(1)} ema20=${trend.ema20.toFixed(4)} rejection=${hasRejection}`,
      );
    } catch (err) {
      this.logger.error(`[EMA] Error escaneando ${symbol}:`, err);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
