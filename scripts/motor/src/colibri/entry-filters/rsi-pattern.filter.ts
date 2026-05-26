import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as https from 'https';
import type {
  IEntryFilter,
  EntryFilterResult,
  EntryFilterContext,
} from './entry-filter.interface';
import { COLIBRI_SYMBOLS } from '../colibri.config';
import { RsiService } from '../../rsi/rsi.service';
import type { FailureSwingResult } from '../../rsi/rsi-engine';

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// Velas 15m a mantener en buffer de precio (warm-up ATR + ventana BB)
const CLOSED_SIZE = 20;
// Refrescar buffer de precio cada 60s
const REFRESH_MS = 60_000;
const RSI_PERIOD = 14;

// Stale adverso base (sin confirmación RSI): precio se movió en contra >0.5%×ATR
const STALE_ADVERSE_PCT = 0.005;
// Stale adverso relaxado (PULLBACK_FOUND confirmado): RSI confirma agotamiento → 0.7%×ATR
const STALE_ADVERSE_PCT_RELAXED = 0.007;
// Stale favorable: precio se alejó demasiado a favor — setup caducó
const STALE_FAVORABLE_PCT_SHORT = 0.015;
const STALE_FAVORABLE_PCT_LONG = 0.007;

// Score que suma cuando RSI confirma
const SCORE_ADJ = 2;

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface RsiPatternMeta {
  swing: FailureSwingResult;
  effectiveScore?: number;
  adj: number;
  rsi_phase: string;
}

interface PriceCandle {
  high: number;
  low: number;
  close: number;
  volume: number;
  fresh: boolean;
}

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class RsiPatternFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'RsiPattern15m';
  private readonly logger = new Logger(RsiPatternFilter.name);

  // symbol → series de velas (precio + ATR — RSI viene de RsiService)
  private buffer = new Map<string, PriceCandle[]>();
  // symbol → ATR(14) como % del precio — calibra umbrales por volatilidad del par
  private atrPctBySymbol = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly rsiService: RsiService) {}

  onModuleInit(): void {
    void Promise.allSettled(
      Object.keys(COLIBRI_SYMBOLS).map((s) => this.refreshSymbol(s)),
    );
    this.timer = setInterval(() => void this.refreshAll(), REFRESH_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  async evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    ctx?: EntryFilterContext,
  ): Promise<EntryFilterResult> {
    if (!this.buffer.has(symbol)) {
      await this.refreshSymbol(symbol);
    }

    const series = this.buffer.get(symbol) ?? [];
    const atrFactor = this.getAtrFactor(symbol);

    // Precio actual desde última vela 15m CERRADA (para chequeos de stale)
    const closed = series.filter((c) => !c.fresh);
    const currentClose = closed.at(-1)?.close ?? 0;

    // ── Failure swing via RsiService ────────────────────────────────────────
    let swing: FailureSwingResult;
    try {
      const rsiResult = await this.rsiService.getRsiSeries({
        symbol,
        interval: '15m',
        period: 14,
        limit: 60,
      });
      swing =
        direction === 'SHORT'
          ? rsiResult.failureSwingShort
          : rsiResult.failureSwingLong;
    } catch (e) {
      this.logger.warn(
        `[${symbol}] RsiService error — PASS sin filtro RSI: ${(e as Error).message}`,
      );
      return { pass: true, tag: 'PASS', reason: 'rsiService_unavailable' };
    }

    // PULLBACK_FOUND | PEAK2_FOUND | CONFIRMED = RSI alcanzó zona OB y cedió ≥5pts
    const phaseConfirmed =
      swing.phase === 'PULLBACK_FOUND' ||
      swing.phase === 'PEAK2_FOUND' ||
      swing.phase === 'CONFIRMED';

    const G = '\x1b[32m',
      Y = '\x1b[33m',
      RST = '\x1b[0m',
      B = '\x1b[1m',
      DIM = '\x1b[2m';

    // ── Stale adverso ───────────────────────────────────────────────────────
    // Si RSI confirmó agotamiento (PULLBACK_FOUND+) → margen 0.7%×ATR
    // Si RSI aún no confirmó peak → margen estricto 0.5%×ATR
    const adversePct =
      (phaseConfirmed ? STALE_ADVERSE_PCT_RELAXED : STALE_ADVERSE_PCT) *
      atrFactor;

    if (ctx?.signalPrice && currentClose) {
      const adverseMove =
        direction === 'SHORT'
          ? (currentClose - ctx.signalPrice) / ctx.signalPrice
          : (ctx.signalPrice - currentClose) / ctx.signalPrice;
      if (adverseMove > adversePct) {
        process.stdout.write(
          `${Y}┌─ ⏱ RSI PATTERN STALE ADVERSO ──────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  precio movió ${(adverseMove * 100).toFixed(2)}% en contra — SL comprometido\n` +
            `${Y}|${RST}  ${DIM}signal=${ctx.signalPrice.toFixed(4)}  now=${currentClose.toFixed(4)}  phase=${swing.phase}  margin=${(adversePct * 100).toFixed(1)}%${RST}\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: stale adverso — precio ${(adverseMove * 100).toFixed(2)}% > ${(adversePct * 100).toFixed(1)}% desde señal (SL inviable)`,
          meta: {
            swing: swing as unknown as Record<string, unknown>,
            adverseMove,
          },
        };
      }
    }

    // ── Stale favorable ─────────────────────────────────────────────────────
    if (ctx?.originalSignalPrice && currentClose) {
      const osp = ctx.originalSignalPrice;
      const staleFavorablePct =
        (direction === 'SHORT'
          ? STALE_FAVORABLE_PCT_SHORT
          : STALE_FAVORABLE_PCT_LONG) * atrFactor;
      const favorableMove =
        direction === 'SHORT'
          ? (osp - currentClose) / osp
          : (currentClose - osp) / osp;
      if (favorableMove > staleFavorablePct) {
        process.stdout.write(
          `${Y}┌─ ⏱ RSI PATTERN STALE FAVORABLE ────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  precio derivó ${(favorableMove * 100).toFixed(2)}% desde toque BB — fuera de zona\n` +
            `${Y}|${RST}  ${DIM}origSignal=${osp.toFixed(4)}  now=${currentClose.toFixed(4)}  threshold=${(staleFavorablePct * 100).toFixed(1)}%${RST}\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: stale favorable — precio derivó ${(favorableMove * 100).toFixed(2)}% desde BB original (setup caducado)`,
          meta: {
            swing: swing as unknown as Record<string, unknown>,
            favorableMove,
          },
        };
      }
    }

    // ── Phase → entrada / espera ────────────────────────────────────────────
    const effectiveScore =
      ctx?.score !== undefined ? ctx.score + SCORE_ADJ : undefined;

    if (phaseConfirmed) {
      const pullbackPts = isNaN(swing.pivot)
        ? (swing.extremum1 - swing.currentRsi).toFixed(1)
        : (swing.extremum1 - swing.pivot).toFixed(1);

      // ── OB path check ─────────────────────────────────────────────────────────
      // Veta si hay un OB contrario cuyo LOW (SHORT) o HIGH (LONG) está estrictamente
      // entre el precio de entrada y el TP — precio tendría que atravesar soporte/resistencia.
      // Si el TP cae dentro del rango del OB (price >= OB.low) → OK, el OB es el imán.
      if (ctx?.tpPrice != null && ctx.smcContext?.smc15m) {
        const smc = ctx.smcContext.smc15m;
        const entryPrice = ctx.signalPrice ?? swing.currentRsi; // fallback, pero signalPrice debería estar siempre
        const tpPrice = ctx.tpPrice;

        if (direction === 'SHORT') {
          const ob = smc.nearestBullishOB;
          if (ob != null) {
            // OB.low entre TP y entry → bloqueador (TP no puede cruzar soporte)
            const obLow = ob.low;
            if (obLow > tpPrice && obLow < entryPrice) {
              const R = '\x1b[31m',
                B = '\x1b[1m',
                DIM = '\x1b[2m',
                RST = '\x1b[0m';
              process.stdout.write(
                `${R}┌─ 🚫 OB PATH BLOCK [15m] ────────────────────────────┐${RST}\n` +
                  `${R}|${RST}  ${B}${symbol}${RST}  SHORT  entry=${entryPrice.toFixed(4)}  tp=${tpPrice.toFixed(4)}\n` +
                  `${R}|${RST}  ${DIM}bullishOB.low=${obLow.toFixed(4)} en path → soporte bloquea TP${RST}\n` +
                  `${R}└───────────────────────────────────────────────────────┘${RST}\n`,
              );
              process.stdout.write(
                `ALERT:COLIBRI:OB_PATH_BLOCK sym=${symbol} dir=SHORT entry=${entryPrice.toFixed(4)} tp=${tpPrice.toFixed(4)} ob_low=${obLow.toFixed(4)}\n`,
              );
              return {
                pass: false,
                tag: 'ABORT',
                reason: `OB path block: bullishOB.low=${obLow.toFixed(4)} entre entry y TP`,
              };
            }
          }
        } else {
          const ob = smc.nearestBearishOB;
          if (ob != null) {
            // OB.high entre entry y TP → bloqueador (TP no puede cruzar resistencia)
            const obHigh = ob.high;
            if (obHigh > entryPrice && obHigh < tpPrice) {
              const R = '\x1b[31m',
                B = '\x1b[1m',
                DIM = '\x1b[2m',
                RST = '\x1b[0m';
              process.stdout.write(
                `${R}┌─ 🚫 OB PATH BLOCK [15m] ────────────────────────────┐${RST}\n` +
                  `${R}|${RST}  ${B}${symbol}${RST}  LONG  entry=${entryPrice.toFixed(4)}  tp=${tpPrice.toFixed(4)}\n` +
                  `${R}|${RST}  ${DIM}bearishOB.high=${obHigh.toFixed(4)} en path → resistencia bloquea TP${RST}\n` +
                  `${R}└───────────────────────────────────────────────────────┘${RST}\n`,
              );
              process.stdout.write(
                `ALERT:COLIBRI:OB_PATH_BLOCK sym=${symbol} dir=LONG entry=${entryPrice.toFixed(4)} tp=${tpPrice.toFixed(4)} ob_high=${obHigh.toFixed(4)}\n`,
              );
              return {
                pass: false,
                tag: 'ABORT',
                reason: `OB path block: bearishOB.high=${obHigh.toFixed(4)} entre entry y TP`,
              };
            }
          }
        }
      }
      // ─────────────────────────────────────────────────────────────────────────

      process.stdout.write(
        `${G}┌─ ✅ RSI PATTERN [15m] OK ───────────────────────────┐${RST}\n` +
          `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  failure swing ${swing.phase}\n` +
          `${G}|${RST}  ${DIM}peak1=${swing.extremum1.toFixed(1)}  pullback=${pullbackPts}pts  rsiNow=${swing.currentRsi.toFixed(1)}  adj=+${SCORE_ADJ}${RST}\n` +
          `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: true,
        tag: 'PASS',
        reason: `rsiPattern: ${swing.phase} peak1=${swing.extremum1.toFixed(1)} pullback=${pullbackPts}pts rsi=${swing.currentRsi.toFixed(1)}`,
        meta: {
          swing,
          effectiveScore,
          adj: SCORE_ADJ,
          rsi_phase: swing.phase,
        } satisfies RsiPatternMeta,
      };
    }

    // PEAK1_FOUND o NONE → esperando agotamiento
    const waitDetail =
      swing.phase === 'PEAK1_FOUND'
        ? `peak1=${swing.extremum1.toFixed(1)}  caída=${(swing.extremum1 - swing.currentRsi).toFixed(1)}pts (min 5pts)`
        : `sin peak ≥${direction === 'SHORT' ? 60 : 40}  rsiNow=${swing.currentRsi.toFixed(1)}`;

    process.stdout.write(
      `${Y}┌─ ⏳ RSI PATTERN [15m] PENDING ──────────────────────┐${RST}\n` +
        `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  ${swing.phase} — esperando agotamiento\n` +
        `${Y}|${RST}  ${DIM}${waitDetail}${RST}\n` +
        `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
    );
    return {
      pass: false,
      tag: 'ABORT',
      reason: `rsiPattern: ${swing.phase} — ${waitDetail}`,
      meta: {
        swing: swing as unknown as Record<string, unknown>,
        effectiveScore,
      },
    };
  }

  // ─── Check acelerador 5m ─────────────────────────────────────────────────
  // BYPASSEADO en producción (backtest validó mejor WR sin gate 5m).
  // Se mantiene disponible para reactivación futura.

  async check5mDecline(
    symbol: string,
    direction: 'SHORT' | 'LONG',
  ): Promise<{
    confirmed: boolean;
    path: 'A' | 'B' | null;
    rsi3: number;
    rsi2: number;
    rsi1: number;
    rsiFresh: number;
    freshGap: number;
    volRatio: number;
    bbPct5m: number;
    btcRsi5m: number;
  }> {
    const empty = {
      confirmed: false,
      path: null as null,
      rsi3: 0,
      rsi2: 0,
      rsi1: 0,
      rsiFresh: 0,
      freshGap: 0,
      volRatio: 0,
      bbPct5m: 0,
      btcRsi5m: 0,
    };

    const [klines, btcRsi5m] = await Promise.all([
      this.fetchKlines5m(symbol, 30),
      this.fetchBtcRsi5m(),
    ]);

    if (klines.length < RSI_PERIOD + 4) return empty;

    const closes = klines.map((k) => k.close);
    const rsiSeries = this.computeRsiSeries(closes);

    const fresh = rsiSeries[rsiSeries.length - 1];
    const c1 = rsiSeries[rsiSeries.length - 2];
    const c2 = rsiSeries[rsiSeries.length - 3];
    const c3 = rsiSeries[rsiSeries.length - 4];

    const freshGap = direction === 'SHORT' ? c1 - fresh : fresh - c1;

    const pathA =
      direction === 'SHORT' ? c1 < c2 && c2 < c3 : c1 > c2 && c2 > c3;
    const pathB =
      direction === 'SHORT'
        ? fresh < c1 && c1 < c2 && freshGap > 2
        : fresh > c1 && c1 > c2 && freshGap > 2;

    const n = klines.length;
    const baselineVols = klines.slice(n - 14, n - 4).map((k) => k.volume);
    const avgBaselineVol =
      baselineVols.reduce((a, b) => a + b, 0) / (baselineVols.length || 1);
    const continuationVols = pathA
      ? [klines[n - 3].volume, klines[n - 2].volume]
      : [klines[n - 2].volume, klines[n - 1].volume];
    const avgContinuationVol = continuationVols.reduce((a, b) => a + b, 0) / 2;
    const volRatio =
      avgBaselineVol > 0
        ? +(avgContinuationVol / avgBaselineVol).toFixed(2)
        : 0;

    const bbCloses = closes.slice(-20);
    const bbMid = bbCloses.reduce((a, b) => a + b, 0) / bbCloses.length;
    const bbStd = Math.sqrt(
      bbCloses.reduce((s, v) => s + (v - bbMid) ** 2, 0) / bbCloses.length,
    );
    const bbUpper = bbMid + 2 * bbStd;
    const bbLower = bbMid - 2 * bbStd;
    const lastClose = closes[closes.length - 2];
    const bbPct5m =
      bbStd > 0
        ? +Math.max(
            0,
            Math.min(1, (lastClose - bbLower) / (bbUpper - bbLower)),
          ).toFixed(2)
        : 0.5;

    const volThreshold = pathA ? 0.4 : 0.6;
    const volConfirmed = volRatio >= volThreshold;
    const confirmed = (pathA || pathB) && volConfirmed;

    return {
      confirmed,
      path: pathA ? 'A' : pathB ? 'B' : null,
      rsi3: +c3.toFixed(1),
      rsi2: +c2.toFixed(1),
      rsi1: +c1.toFixed(1),
      rsiFresh: +fresh.toFixed(1),
      freshGap: +freshGap.toFixed(1),
      volRatio,
      bbPct5m,
      btcRsi5m,
    };
  }

  // ─── Precio actual del buffer ────────────────────────────────────────────

  getCurrentClose(symbol: string): number | null {
    const series = this.buffer.get(symbol);
    if (!series || series.length < 2) return null;
    const closed = series.filter((c) => !c.fresh);
    return closed.length > 0 ? closed[closed.length - 1].close : null;
  }

  /** Posición del precio dentro de las BB 20p (0=lower, 1=upper). Usa vela fresca. */
  getCurrentBbPct(symbol: string): number | null {
    const series = this.buffer.get(symbol);
    if (!series || series.length < 20) return null;
    const closes = series.slice(-20).map((c) => c.close);
    const mid = closes.reduce((a, b) => a + b, 0) / closes.length;
    const std = Math.sqrt(
      closes.reduce((s, v) => s + (v - mid) ** 2, 0) / closes.length,
    );
    if (std === 0) return 0.5;
    const upper = mid + 2 * std;
    const lower = mid - 2 * std;
    const lastClose = closes[closes.length - 1];
    return +Math.max(
      0,
      Math.min(1, (lastClose - lower) / (upper - lower)),
    ).toFixed(3);
  }

  // ─── ATR% dinámico por símbolo ────────────────────────────────────────────

  getAtrFactor(symbol: string): number {
    const solAtr = this.atrPctBySymbol.get('SOLUSDT') ?? 0;
    const symAtr = this.atrPctBySymbol.get(symbol) ?? 0;
    if (solAtr <= 0 || symAtr <= 0) return 1.0;
    const factor = symAtr / solAtr;
    return Math.max(0.5, Math.min(2.0, factor));
  }

  private computeAtrPct(
    rows: { high: number; low: number; close: number }[],
  ): number {
    if (rows.length < RSI_PERIOD + 1) return 0;
    const trs: number[] = [];
    for (let i = 1; i < rows.length; i++) {
      const hl = rows[i].high - rows[i].low;
      const hc = Math.abs(rows[i].high - rows[i - 1].close);
      const lc = Math.abs(rows[i].low - rows[i - 1].close);
      trs.push(Math.max(hl, hc, lc));
    }
    let atr = trs.slice(0, RSI_PERIOD).reduce((a, b) => a + b, 0) / RSI_PERIOD;
    for (let i = RSI_PERIOD; i < trs.length; i++) {
      atr = (atr * (RSI_PERIOD - 1) + trs[i]) / RSI_PERIOD;
    }
    const lastClose = rows[rows.length - 1].close;
    return lastClose > 0 ? (atr / lastClose) * 100 : 0;
  }

  // ─── Buffer management ────────────────────────────────────────────────────

  private async refreshAll(): Promise<void> {
    const symbols = Array.from(this.buffer.keys());
    await Promise.allSettled(symbols.map((s) => this.refreshSymbol(s)));
  }

  async refreshSymbol(symbol: string): Promise<void> {
    try {
      const candles = await this.fetchCandles(symbol);
      this.buffer.set(symbol, candles);
    } catch (err) {
      this.logger.warn(
        `[${symbol}] Error refrescando buffer precio 15m: ${(err as Error).message}`,
      );
    }
  }

  private fetchCandles(symbol: string): Promise<PriceCandle[]> {
    const limit = CLOSED_SIZE + 1;
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${limit}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              const ohlc = rows.map((r, i) => ({
                high: parseFloat(r[2] as string),
                low: parseFloat(r[3] as string),
                close: parseFloat(r[4] as string),
                volume: parseFloat(r[5] as string),
                fresh: i === rows.length - 1,
              }));
              this.atrPctBySymbol.set(symbol, this.computeAtrPct(ohlc));
              resolve(ohlc);
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        })
        .on('error', reject);
    });
  }

  // ─── Helpers para check5mDecline ─────────────────────────────────────────

  private fetchKlines5m(
    symbol: string,
    limit: number,
  ): Promise<{ close: number; volume: number }[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=${limit}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              resolve(
                rows.map((r) => ({
                  close: parseFloat(r[4] as string),
                  volume: parseFloat(r[5] as string),
                })),
              );
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        })
        .on('error', reject);
    });
  }

  private fetchBtcRsi5m(): Promise<number> {
    return new Promise((resolve) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=20`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              const closes = rows.map((r) => parseFloat(r[4] as string));
              const rsiSeries = this.computeRsiSeries(closes);
              resolve(+rsiSeries[rsiSeries.length - 2].toFixed(1));
            } catch {
              resolve(50);
            }
          });
        })
        .on('error', () => resolve(50));
    });
  }

  private computeRsiSeries(closes: number[]): number[] {
    const result = new Array<number>(closes.length).fill(50);
    if (closes.length < RSI_PERIOD + 1) return result;
    let ag = 0,
      al = 0;
    for (let i = 1; i <= RSI_PERIOD; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) ag += d;
      else al -= d;
    }
    ag /= RSI_PERIOD;
    al /= RSI_PERIOD;
    result[RSI_PERIOD] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    for (let i = RSI_PERIOD + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (RSI_PERIOD - 1) + Math.max(d, 0)) / RSI_PERIOD;
      al = (al * (RSI_PERIOD - 1) + Math.max(-d, 0)) / RSI_PERIOD;
      result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return result;
  }
}
