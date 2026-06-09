/**
 * ic-matrix.service.ts
 *
 * Scanner IC Matrix — corre al cierre de cada vela 1h.
 * Para cada símbolo activo: calcula S1 (MACD 4h) + S2 (CI+ADX 1h) + RSI zone 1h.
 * Si la combinación matchea una entrada de la tabla IC con ic4h > umbral:
 *   → emite IcSignal al EntryExecutorService.
 *
 * La validación estadística está en la tabla (ic-matrix.config.ts).
 * Este servicio solo calcula indicadores y hace lookup. No decide nada.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { FetcherService } from '../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor/entry-executor.service';
import { IC_TABLES, IC_THRESHOLDS } from './ic-matrix.config';
import { logSignalDetected } from './ic-matrix.logger';
import {
  logFreshGateBlocked,
  logScanMatrix,
  type ScanSymbolResult,
} from './ic-matrix-user-logger';
import type {
  IcContext,
  IcImpulse,
  IcLookupEntry,
  IcRegime,
  IcRsiZone,
  IcSignal,
} from './ic-matrix.types';

// ─── Tipo de vela del fetcher ─────────────────────────────────────────────────

interface Candle {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcRsi(closes: number[], period = 14): number[] {
  const result = new Array(closes.length).fill(50);
  if (closes.length <= period) {
    return result;
  }
  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  result[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

function calcCI(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): number[] {
  const ci = new Array(closes.length).fill(55);
  for (let i = period; i < closes.length; i++) {
    let atr = 0,
      maxH = -Infinity,
      minL = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const prev = j === 0 ? closes[j] : closes[j - 1];
      atr += Math.max(
        highs[j] - lows[j],
        Math.abs(highs[j] - prev),
        Math.abs(lows[j] - prev),
      );
      if (highs[j] > maxH) maxH = highs[j];
      if (lows[j] < minL) minL = lows[j];
    }
    const range = maxH - minL;
    ci[i] =
      range > 0
        ? Math.max(
            0,
            Math.min(100, (100 * Math.log10(atr / range)) / Math.log10(period)),
          )
        : 55;
  }
  return ci;
}

function calcADX(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): number[] {
  const adx = new Array(closes.length).fill(15);
  if (closes.length < period * 2 + 2) return adx;
  const tr = closes.map((_, i) =>
    i === 0
      ? highs[i] - lows[i]
      : Math.max(
          highs[i] - lows[i],
          Math.abs(highs[i] - closes[i - 1]),
          Math.abs(lows[i] - closes[i - 1]),
        ),
  );
  const dmP = highs.map((v, i) => {
    if (i === 0) return 0;
    const u = v - highs[i - 1],
      d = lows[i - 1] - lows[i];
    return u > d && u > 0 ? u : 0;
  });
  const dmM = lows.map((v, i) => {
    if (i === 0) return 0;
    const u = highs[i] - highs[i - 1],
      d = lows[i - 1] - v;
    return d > u && d > 0 ? d : 0;
  });
  let a14 = tr.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let p14 = dmP.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let m14 = dmM.slice(1, period + 1).reduce((s, v) => s + v, 0);
  const dx: number[] = [];
  let adxSum = 0;
  for (let i = period + 1; i < closes.length; i++) {
    a14 = a14 - a14 / period + tr[i];
    p14 = p14 - p14 / period + dmP[i];
    m14 = m14 - m14 / period + dmM[i];
    const dp = a14 > 0 ? (p14 / a14) * 100 : 0;
    const dm = a14 > 0 ? (m14 / a14) * 100 : 0;
    const s = dp + dm;
    const d = s > 0 ? (Math.abs(dp - dm) / s) * 100 : 0;
    dx.push(d);
    if (dx.length < period) adxSum += d;
    else if (dx.length === period) {
      adxSum += d;
      adx[i] = adxSum / period;
    } else adx[i] = (adx[i - 1] * (period - 1) + d) / period;
  }
  return adx;
}

function calcImpulse(candles: Candle[]): IcImpulse {
  if (candles.length < 35) return 'NEUTRAL';
  const closes = candles.map((c) => c.c);
  const e13 = ema(closes, 13);
  const macd12 = ema(closes, 12);
  const macd26 = ema(closes, 26);
  const ml = macd12.map((v, i) => v - macd26[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v, i) => v - sig[i]);
  const last = candles.length - 1;
  const bullE = e13[last] > e13[last - 1];
  const bullH = hist[last] > hist[last - 1];
  if (bullE && bullH) return 'BULL';
  if (!bullE && !bullH) return 'BEAR';
  return 'NEUTRAL';
}

function getCiRegime(ci: number, adx: number): IcRegime | null {
  if (ci > 62 && adx < 25) return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20) return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

function getRsiZone(rsiHistory: number[], idx: number): IcRsiZone {
  const r = rsiHistory[idx];
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';
  let obStreak = 0,
    osStreak = 0;
  for (let j = idx; j >= 0 && rsiHistory[j] >= 58 && rsiHistory[j] <= 72; j--)
    obStreak++;
  for (let j = idx; j >= 0 && rsiHistory[j] >= 28 && rsiHistory[j] <= 42; j--)
    osStreak++;
  if (obStreak >= 3) return 'PLATEAU_OB';
  if (osStreak >= 3) return 'PLATEAU_OS';
  if (r > 60 && r <= 72) return 'OB_APPROACH';
  if (r >= 28 && r < 40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

/** Próximo cierre de vela 4h desde un timestamp dado */
function nextFourHourClose(fromTs: number): number {
  const slot = Math.floor(fromTs / (4 * 3600 * 1000)) * (4 * 3600 * 1000);
  return slot + 4 * 3600 * 1000;
}

// ─── Mecanismo B — Live RSI 1h ────────────────────────────────────────────────

interface WilderState {
  avgGain: number;
  avgLoss: number;
  prevClose: number;
}

function wilderStep(s: WilderState, close: number, p = 14): WilderState {
  const d = close - s.prevClose;
  const g = d > 0 ? d : 0;
  const l = d < 0 ? -d : 0;
  return {
    avgGain: (s.avgGain * (p - 1) + g) / p,
    avgLoss: (s.avgLoss * (p - 1) + l) / p,
    prevClose: close,
  };
}

function wilderToRsi(s: WilderState): number {
  return s.avgLoss === 0 ? 100 : 100 - 100 / (1 + s.avgGain / s.avgLoss);
}

/**
 * Para cada barra 15m[i], devuelve el RSI 1h "live":
 * lo que marcaría el RSI 1h si la hora cerrara ahora al precio closes15m[i].
 * Barras i%4===3 (cierre real 1h): RSI 1h exacto.
 * Barras intra-hora: estado del último cierre 1h + 1 paso con closes15m[i].
 * Validado en backtest: diff vs Binance 1h = 0.0000.
 */
function calcLiveRsi1h(closes15m: number[], period = 14): number[] {
  const n = closes15m.length;
  const out = new Array<number>(n).fill(NaN);

  const c1h: number[] = [];
  const idx1h: number[] = [];
  for (let i = 3; i < n; i += 4) {
    c1h.push(closes15m[i]);
    idx1h.push(i);
  }
  if (c1h.length <= period) return out;

  let sg = 0,
    sl = 0;
  for (let k = 1; k <= period; k++) {
    const d = c1h[k] - c1h[k - 1];
    if (d > 0) sg += d;
    else sl += -d;
  }

  const states: (WilderState | null)[] = new Array(c1h.length).fill(null);
  states[period] = {
    avgGain: sg / period,
    avgLoss: sl / period,
    prevClose: c1h[period],
  };
  out[idx1h[period]] = wilderToRsi(states[period]!);

  for (let k = period + 1; k < c1h.length; k++) {
    states[k] = wilderStep(states[k - 1]!, c1h[k]);
    out[idx1h[k]] = wilderToRsi(states[k]!);
  }

  let lastState: WilderState | null = null;
  for (let i = 0; i < n; i++) {
    if (i % 4 === 3) {
      const k = Math.floor(i / 4);
      if (states[k]) lastState = states[k];
    } else if (lastState) {
      out[i] = wilderToRsi(wilderStep(lastState, closes15m[i]));
    }
  }
  return out;
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class IcMatrixService implements OnModuleInit {
  private readonly logger = new Logger(IcMatrixService.name);

  /** Símbolos activos — solo los que tienen tabla IC validada */
  private readonly symbols = Object.keys(IC_TABLES);

  /** Cron interno: cada cierre de vela 1h (Mecanismo A) */
  private cronHandle: ReturnType<typeof setInterval> | null = null;

  /** Cron interno: cada cierre de vela 15m (Mecanismo B) */
  private cronHandle15m: ReturnType<typeof setTimeout> | null = null;

  private readonly paramsPath = resolve(
    __dirname,
    '../../../../scripts/motor/data/matrix-params.json',
  );

  /** Lee max_capital_usd del símbolo desde colibri-params.json. Default: 100. */
  private getMaxCapital(symbol: string): number {
    try {
      const raw = readFileSync(this.paramsPath, 'utf-8');
      const params = JSON.parse(raw) as {
        symbols?: Record<string, { max_capital_usd?: number }>;
      };
      return params.symbols?.[symbol]?.max_capital_usd ?? 100;
    } catch {
      return 100;
    }
  }

  constructor(
    private readonly fetcher: FetcherService,
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  onModuleInit() {
    this.logger.log(
      `IcMatrixService iniciado — símbolos: ${this.symbols.join(', ')}`,
    );
    // Scan inmediato al arrancar con la última vela cerrada disponible
    void this.runScan();
    // Ciclo regular en cada cierre de vela 1h (Mecanismo A)
    this.scheduleNextScan();
    // Ciclo regular en cada cierre de vela 15m (Mecanismo B)
    this.scheduleNextScan15m();
  }

  /**
   * Programa el próximo scan al cierre de la siguiente vela 1h.
   * Siempre espera al cierre exacto de la vela — no corre cada 60 minutos desde boot.
   */
  private scheduleNextScan() {
    const now = Date.now();
    const nextHour = Math.ceil(now / 3_600_000) * 3_600_000;
    const delay = nextHour - now + 30_000; // +30s de margen — garantiza que Binance publicó la vela cerrada
    this.logger.log(
      `Próximo scan en ${Math.round(delay / 1000)}s (${new Date(nextHour + 30000).toISOString()})`,
    );
    this.cronHandle = setTimeout(() => {
      this.runScan()
        .then(() => this.scheduleNextScan())
        .catch((e: Error) => this.logger.error(`Scan error: ${e.message}`));
    }, delay);
  }

  /**
   * Programa el próximo scan B al cierre de la siguiente vela 15m.
   * Espera al cierre exacto de la vela — no corre cada 15 minutos desde boot.
   */
  private scheduleNextScan15m(): void {
    const now = Date.now();
    const next15 = Math.ceil(now / 900_000) * 900_000;
    const delay = next15 - now + 15_000; // +15s de margen
    this.logger.log(
      `[B] Próximo scan en ${Math.round(delay / 1000)}s (${new Date(next15 + 15000).toISOString()})`,
    );
    this.cronHandle15m = setTimeout(() => {
      void this.runScan15m().then(() => this.scheduleNextScan15m());
    }, delay);
  }

  /** Corre el scan Mecanismo B para todos los símbolos activos */
  private async runScan15m(): Promise<void> {
    // BTC 4h se comparte entre todos los símbolos — un solo fetch por ciclo
    let barsBtc4h: Candle[] = [];
    try {
      barsBtc4h = (await this.fetcher.symKlines(
        'BTCUSDT',
        '4h',
        40,
      )) as unknown as Candle[];
    } catch (err) {
      this.logger.error(`[B] Error fetching BTC 4h: ${(err as Error).message}`);
      return;
    }

    for (const symbol of this.symbols) {
      try {
        await this.scanSymbolB(symbol, barsBtc4h);
      } catch (err) {
        this.logger.error(`[B] Error ${symbol}: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Mecanismo B — detección intra-hora.
   * Condición: pico simultáneo en live RSI 1h (≥60 SHORT / ≤40 LONG)
   * y en RSI 15m (≥45 SHORT / ≤55 LONG) en la última vela cerrada.
   * Abre ventana en EntryExecutor → FailureSwing → Trigger 1m (flujo normal).
   */
  private async scanSymbolB(
    symbol: string,
    barsBtc4h: Candle[],
  ): Promise<void> {
    const table = IC_TABLES[symbol];
    if (!table || table.length === 0) return;

    // Si ya hay ventana activa (de A o de B), no abrir otra
    if (this.entryExecutor.hasActiveWindow(symbol)) return;

    const [bars15m, bars4h, bars1h] = await Promise.all([
      this.fetcher.symKlines(symbol, '15m', 120),
      this.fetcher.symKlines(symbol, '4h', 40),
      this.fetcher.symKlines(symbol, '1h', 60),
    ]);
    if (bars15m.length < 60 || bars4h.length < 35 || bars1h.length < 20) return;

    const closes15m = bars15m.map((b) => b.c);
    const liveRsi1h = calcLiveRsi1h(closes15m);
    const rsi15mArr = calcRsi(closes15m);

    const n = closes15m.length;
    const i = n - 2; // última barra cerrada
    if (i < 2) return;

    const rL = liveRsi1h[i],
      rLp = liveRsi1h[i - 1],
      rLn = liveRsi1h[i + 1];
    const r = rsi15mArr[i],
      rp = rsi15mArr[i - 1],
      rn = rsi15mArr[i + 1];

    if (isNaN(rL) || isNaN(rLp) || isNaN(rLn)) return;
    if (isNaN(r) || isNaN(rp) || isNaN(rn)) return;

    // Pico simultáneo: live RSI 1h y RSI 15m ambos en máximo local en la misma barra
    const peakS =
      rL >= 60 && rL > rLp && rL > rLn && r >= 45 && r > rp && r > rn;
    const peakL =
      rL <= 40 && rL < rLp && rL < rLn && r <= 55 && r < rp && r < rn;
    if (!peakS && !peakL) return;

    const dir: 'SHORT' | 'LONG' = peakS ? 'SHORT' : 'LONG';

    // C0: S1 4h compatible con dirección — acepta NEUTRAL.
    // Backtest (2024-06→present): NEUTRAL supera baseline A en ambas direcciones
    // (SHORT NEUTRAL 72.2%, LONG NEUTRAL 72.8% vs A 71.8%) con 7x más volumen.
    const s1: IcImpulse = calcImpulse(
      bars4h.slice(0, -1) as unknown as Candle[],
    );
    const c0Ok =
      dir === 'SHORT'
        ? s1 === 'BEAR' || s1 === 'NEUTRAL'
        : s1 === 'BULL' || s1 === 'NEUTRAL';
    if (!c0Ok) return;

    // Fresh Gate: 2+ velas 1h consecutivas con S1 opuesto = transición estructural
    const s1_1h_last: IcImpulse = calcImpulse(
      bars1h.slice(0, -1) as unknown as Candle[],
    );
    const s1_1h_prev: IcImpulse = calcImpulse(
      bars1h.slice(0, -2) as unknown as Candle[],
    );
    const flipTarget: IcImpulse = dir === 'SHORT' ? 'BULL' : 'BEAR';
    if (s1_1h_last === flipTarget && s1_1h_prev === flipTarget) return;

    // S1 BTC macro (barsBtc4h ya es Candle[] — compartido desde runScan15m)
    const s1Btc: IcImpulse = calcImpulse(barsBtc4h.slice(0, -1));

    // Contexto 1h para IcContext
    const closes1h = bars1h.map((b) => b.c);
    const highs1h = bars1h.map((b) => b.h);
    const lows1h = bars1h.map((b) => b.l);
    const rsi1hArr = calcRsi(closes1h);
    const ci1hArr = calcCI(highs1h, lows1h, closes1h);
    const adx1hArr = calcADX(highs1h, lows1h, closes1h);
    const last1h = bars1h.length - 2;
    const rsi1h = rsi1hArr[last1h];
    const ci14 = ci1hArr[last1h];
    const adx14 = adx1hArr[last1h];
    const s2 = getCiRegime(ci14, adx14) ?? 'TRENDING';
    const rsiZone = getRsiZone(rsi1hArr, last1h);
    const price = bars15m[i].c;
    const ts = (bars15m[i].ts as number) * 1000;

    // Lookup: buscar entrada con dirección + FAILURE_SWING para heredar sl/tp/kelly/leverage
    const templateEntry =
      table.find(
        (e) => e.direction === dir && e.entryMechanism === 'FAILURE_SWING',
      ) ??
      table.find((e) => e.direction === dir) ??
      table[0];

    const lookup: IcLookupEntry = {
      ...templateEntry,
      key: `MECHANISM_B+${dir}`,
      direction: dir,
      entryMechanism: 'FAILURE_SWING',
    };

    const maxCapital = this.getMaxCapital(symbol);
    const resolvedCapital =
      Math.round(maxCapital * lookup.kelly_fraction * 100) / 100;

    const signal: IcSignal = {
      symbol,
      direction: dir,
      context: { s1, s1Btc, s2, rsiZone, rsi1h, ci14, adx14, price, ts },
      lookup,
      resolvedCapital,
      refPrice: price,
      generatedAt: Date.now(),
      expiresAt: nextFourHourClose(Date.now()),
      scannerSource: 'B',
    };

    this.logger.log(
      `[B] ${symbol} ${dir} — liveRsi1h=${rL.toFixed(1)} rsi15m=${r.toFixed(1)} → ventana abierta`,
    );
    this.entryExecutor.onIcSignal(signal);
  }

  /** Estado actual de un símbolo: S1, S2, RSI zone y si está en tabla */
  async getSymbolState(symbol: string): Promise<{
    symbol: string;
    price: number;
    s1: IcImpulse;
    s1Btc: IcImpulse;
    s2: string | null;
    rsiZone: IcRsiZone | null;
    rsi1h: number;
    ci14: number;
    adx14: number;
    matchKey: string | null;
    inTable: boolean;
  } | null> {
    const sym = symbol.toUpperCase();
    const [candles1h, candles4h, candlesBtc4h] = await Promise.all([
      this.fetcher.symKlines(sym, '1h', 60),
      this.fetcher.symKlines(sym, '4h', 40),
      this.fetcher.symKlines('BTCUSDT', '4h', 40),
    ]);
    if (candles1h.length < 50 || candles4h.length < 35) return null;

    const closes1h = candles1h.map((c) => c.c);
    const highs1h = candles1h.map((c) => c.h);
    const lows1h = candles1h.map((c) => c.l);
    const rsi1hArr = calcRsi(closes1h);
    const ci1hArr = calcCI(highs1h, lows1h, closes1h);
    const adx1hArr = calcADX(highs1h, lows1h, closes1h);
    const last = candles1h.length - 2;
    const rsi1h = rsi1hArr[last];
    const ci14 = ci1hArr[last];
    const adx14 = adx1hArr[last];
    const price = candles1h[last].c;
    const s1: IcImpulse = calcImpulse(
      candles4h.slice(0, -1) as unknown as Candle[],
    );
    const s1Btc: IcImpulse = calcImpulse(
      candlesBtc4h.slice(0, -1) as unknown as Candle[],
    );
    const s2 = getCiRegime(ci14, adx14);
    const rsiZone = s2 ? getRsiZone(rsi1hArr, last) : null;

    const table = IC_TABLES[sym] ?? [];
    let matchKey: string | null = null;
    if (s2 && rsiZone) {
      const candidates = [
        `${s1}+${s2}+${rsiZone}`,
        `${s1}+${rsiZone}`,
        `${s2}+${rsiZone}`,
      ];
      for (const k of candidates) {
        if (table.find((e) => e.key === k)) {
          matchKey = k;
          break;
        }
      }
    }

    return {
      symbol: sym,
      price,
      s1,
      s1Btc,
      s2,
      rsiZone,
      rsi1h,
      ci14,
      adx14,
      matchKey,
      inTable: table.length > 0,
    };
  }

  /** Corre el scan IC para todos los símbolos activos */
  async runScan(): Promise<void> {
    this.logger.log('IC Matrix scan — inicio');
    const scanResults: ScanSymbolResult[] = [];
    for (const symbol of this.symbols) {
      try {
        const result = await this.scanSymbol(symbol);
        if (result) scanResults.push(result);
      } catch (err) {
        this.logger.error(
          `Error escaneando ${symbol}: ${(err as Error).message}`,
        );
      }
    }
    this.logger.log('IC Matrix scan — completado');
    const now = new Date(Date.now() - 3 * 3600000);
    const scanHour = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')} ART`;
    logScanMatrix(scanResults, scanHour);
  }

  private async scanSymbol(symbol: string): Promise<ScanSymbolResult | null> {
    const table = IC_TABLES[symbol];
    if (!table || table.length === 0) return null;

    // ── Fetch klines ─────────────────────────────────────────────────────────
    const [candles1h, candles4h, candlesBtc4h] = await Promise.all([
      this.fetcher.symKlines(symbol, '1h', 60),
      this.fetcher.symKlines(symbol, '4h', 40),
      this.fetcher.symKlines('BTCUSDT', '4h', 40),
    ]);

    if (candles1h.length < 50 || candles4h.length < 35) {
      this.logger.warn(`${symbol}: datos insuficientes`);
      return null;
    }

    // ── Calcular indicadores en la última vela 1h cerrada ────────────────────
    const closes1h = candles1h.map((c) => c.c);
    const highs1h = candles1h.map((c) => c.h);
    const lows1h = candles1h.map((c) => c.l);

    const rsi1hArr = calcRsi(closes1h);
    const ci1hArr = calcCI(highs1h, lows1h, closes1h);
    const adx1hArr = calcADX(highs1h, lows1h, closes1h);

    const last = candles1h.length - 2; // -2 = última vela CERRADA (la última puede estar formando)
    const rsi1h = rsi1hArr[last];
    const ci14 = ci1hArr[last];
    const adx14 = adx1hArr[last];
    const price = candles1h[last].c;
    const ts = candles1h[last].ts * 1000;

    // ── S1 del símbolo y de BTC ───────────────────────────────────────────────
    const s1: IcImpulse = calcImpulse(
      candles4h.slice(0, -1) as unknown as Candle[],
    );
    const s1Btc: IcImpulse = calcImpulse(
      candlesBtc4h.slice(0, -1) as unknown as Candle[],
    );

    // ── P0: Invalidación por S1 flip — SIEMPRE antes de evaluar nueva señal ──
    // checkEntry() detecta si S1 cambió desde que la ventana abrió y la invalida.
    // Sin esta llamada, ventanas activas sobreviven aunque el régimen 4h se revierta.
    // Causa directa del incidente 2026-06-04: 6 SHORTs durante reversión BTC.
    await this.entryExecutor.checkEntry(symbol, s1, rsi1h, price);

    // H3 veto removido — OOS backtest (2024-06 → 2026-06) confirmó que las señales
    // en H3 con Lupa v3 ≥7 tienen WR 72-77%, igual o mejor que el universo general.
    // El filtro eliminaba 166 operaciones válidas por símbolo sin mejorar el WR neto.
    const floor4h = Math.floor(ts / 14_400_000) * 14_400_000;
    const hInWindow = Math.floor((ts - floor4h) / 3_600_000);

    // ── P2: Fresh Gate — detectar transición estructural via 1h ──────────────
    // 2+ velas 1h consecutivas con S1 opuesto = flip en curso, no pullback.
    // calcImpulse ya existe en este archivo — reutilizar sin nuevo fetch.
    // 1 sola vela opuesta = pullback normal (Elder) → no bloquear.
    const s1_1h_last: IcImpulse = calcImpulse(
      candles1h.slice(0, -1) as unknown as Candle[], // última cerrada
    );
    const s1_1h_prev: IcImpulse = calcImpulse(
      candles1h.slice(0, -2) as unknown as Candle[], // penúltima cerrada
    );

    // ── S2 régimen ────────────────────────────────────────────────────────────
    const s2 = getCiRegime(ci14, adx14);
    if (!s2) return { symbol, s1, s2: null, signalEmitted: false }; // zona ambigua — aparece en tabla pero no emite señal

    // ── RSI zone ─────────────────────────────────────────────────────────────
    const rsiZone = getRsiZone(rsi1hArr, last);

    // ── Construir claves de lookup ────────────────────────────────────────────
    // Orden: de más específico a menos específico
    const keyCandidates = [
      `${s1}+${s2}+${rsiZone}`, // S1+S2+RSI — triple screen
      `${s1}+${rsiZone}`, // S1+RSI — sin régimen
      `${s2}+${rsiZone}`, // S2+RSI — sin macro
    ];

    const context: IcContext = {
      s1,
      s1Btc,
      s2,
      rsiZone,
      rsi1h,
      ci14,
      adx14,
      price,
      ts,
    };

    let signalEmitted = false;
    let signalDirection: 'SHORT' | 'LONG' | undefined;

    for (const key of keyCandidates) {
      const entry = table.find((e) => e.key === key);
      if (!entry) continue;

      // Chequear umbrales mínimos
      if (
        Math.abs(entry.ic4h) < IC_THRESHOLDS.minIc4h ||
        (entry.icir < IC_THRESHOLDS.minIcir &&
          entry.entryMechanism !== 'FAILURE_SWING') // FAILURE_SWING puede tener ICIR=0 con IC=1.000
      )
        continue;

      // Fresh Gate: si 2+ velas 1h consecutivas tienen S1 opuesto → transición estructural
      // SHORT bloqueado si 2+ BULL seguidas. LONG bloqueado si 2+ BEAR seguidas.
      // +3.5pp WR global validado en 24 símbolos. 1 sola vela opuesta = pullback Elder → OK.
      const flipTarget: IcImpulse =
        entry.direction === 'SHORT' ? 'BULL' : 'BEAR';
      if (s1_1h_last === flipTarget && s1_1h_prev === flipTarget) {
        logFreshGateBlocked({
          symbol,
          direction: entry.direction,
          s1Last: s1_1h_last,
          s1Prev: s1_1h_prev,
        });
        continue;
      }

      const maxCapital = this.getMaxCapital(symbol);
      const resolvedCapital =
        Math.round(maxCapital * entry.kelly_fraction * 100) / 100;

      const signal: IcSignal = {
        symbol,
        direction: entry.direction,
        context,
        lookup: entry,
        resolvedCapital,
        refPrice: price,
        generatedAt: Date.now(),
        expiresAt: nextFourHourClose(Date.now()),
      };

      logSignalDetected(signal);
      this.entryExecutor.onIcSignal(signal);
      signalEmitted = true;
      signalDirection = entry.direction;
      break; // una señal por símbolo por hora — la más específica que matcheó
    }

    return { symbol, s1, s2, signalEmitted, direction: signalDirection };
  }

  /**
   * Estado en tiempo real para el endpoint GET /ic-matrix/status.
   * Combina símbolos activos (ventanas abiertas con swing state) + capital state.
   */
  getLiveStatus() {
    const now = Date.now();

    // Capas de datos
    const activeWindows = this.entryExecutor.getActiveWindows();
    const signalData = this.entryExecutor.getActiveWindowSignals();
    const swingStates = this.entryExecutor.getFailureSwingStates();
    const triggerStates = this.entryExecutor.getTriggerStates();
    const invalidated = this.entryExecutor.getRecentlyInvalidated();

    const symbolList = Object.keys(activeWindows).map((symbol) => {
      const w = activeWindows[symbol];
      const sig = signalData.get(symbol);
      const swing = swingStates.get(symbol);
      const trigger = triggerStates.get(symbol);
      return {
        symbol,
        phase: swing?.phase ?? 'WAITING_M1',
        direction: w.direction,
        // Capa 1 — señal IC
        signal: sig
          ? {
              key: sig.key,
              generatedAt: sig.generatedAt,
              startedAt: sig.startedAt,
              ic4h: sig.ic4h,
              icir: sig.icir,
              n: sig.n,
              s1: sig.s1,
              rsi1h: sig.rsi1h,
              scannerSource: sig.scannerSource,
            }
          : undefined,
        // Capa 2 — Lupa + Failure Swing
        swing: swing
          ? {
              phase: swing.phase,
              m1Rsi: swing.m1Rsi,
              lupaScore: swing.lupaScore,
              lupaCapitalRatio: swing.lupaCapitalRatio,
              mechanism: swing.mechanism,
              currentRsi: swing.currentRsi,
              prevRsi: swing.prevRsi,
            }
          : undefined,
        // Capa 3 — Trigger 1m (solo cuando activo)
        trigger: trigger ?? undefined,
        position: undefined as
          | {
              entry_price: number;
              sl_price: number;
              tp_price: number;
              capital_usd: number;
              pnl_usd: number | null;
              pnl_updated_at: string | null;
            }
          | undefined,
        updatedAt: now,
      };
    });

    // Posiciones abiertas desde positions/active.json (fuente de verdad del motor)
    let openPositions = 0;
    let inUseUsd = 0;
    const icPositions: Record<
      string,
      {
        direction: string;
        entry_price: number;
        sl_price: number;
        tp_price: number;
        capital_usd: number;
        pnl_usd?: number;
        pnl_updated_at?: string;
      }
    > = {};
    try {
      const posPath = resolve(
        __dirname,
        '../../../../scripts/motor/data/live-operations/matrix/positions/active.json',
      );
      const posRaw = readFileSync(posPath, 'utf-8');
      const posData = JSON.parse(posRaw) as typeof icPositions;
      Object.assign(icPositions, posData);
      openPositions = Object.keys(posData).length;
      inUseUsd = Object.values(posData).reduce(
        (s, p) => s + (p.capital_usd ?? 0),
        0,
      );
    } catch {
      /* sin posiciones abiertas */
    }

    // Símbolos con posición abierta → POSITION_OPEN (no tienen ventana activa)
    for (const [symbol, pos] of Object.entries(icPositions)) {
      if (!activeWindows[symbol]) {
        symbolList.push({
          symbol,
          phase: 'POSITION_OPEN',
          direction: pos.direction as 'SHORT' | 'LONG',
          signal: undefined,
          swing: undefined,
          trigger: undefined,
          position: {
            entry_price: pos.entry_price,
            sl_price: pos.sl_price,
            tp_price: pos.tp_price,
            capital_usd: pos.capital_usd,
            pnl_usd: pos.pnl_usd ?? null,
            pnl_updated_at: pos.pnl_updated_at ?? null,
          },
          updatedAt: now,
        });
      }
    }

    // Símbolos del universo que NO tienen ventana activa ni posición → fase WAITING_S1
    for (const symbol of this.symbols) {
      if (!activeWindows[symbol] && !icPositions[symbol]) {
        symbolList.push({
          symbol,
          phase: 'WAITING_S1',
          direction: '',
          signal: undefined,
          swing: undefined,
          trigger: undefined,
          position: undefined,
          updatedAt: now,
        });
      }
    }

    // Tombstones de invalidaciones recientes
    const recentlyInvalidated: Record<string, unknown> = {};
    for (const [symbol, v] of invalidated) {
      recentlyInvalidated[symbol] = v;
    }

    // Capital desde capital-state.json
    let capital = {
      totalUsd: 0,
      availableUsd: 0,
      inUseUsd,
      openPositions,
      maxConcurrent: 5,
      dailyBudgetUsd: 50,
      dailyUsedUsd: 0,
      updatedAt: Date.now(),
    };
    try {
      const capitalPath = resolve(
        __dirname,
        '../../../../scripts/motor/data/capital-state.json',
      );
      const raw = readFileSync(capitalPath, 'utf-8');
      const cs = JSON.parse(raw) as {
        strategies?: {
          ic_matrix?: {
            capital_usd?: number;
            available_usd?: number;
            daily_risk_budget_usd?: number;
            daily_risk_used_usd?: number;
          };
        };
      };
      const ic = cs.strategies?.ic_matrix;
      if (ic) {
        // maxConcurrent desde matrix-params.json
        let maxConcurrent = 5;
        try {
          const paramsRaw = readFileSync(this.paramsPath, 'utf-8');
          const params = JSON.parse(paramsRaw) as {
            global?: { max_concurrent?: number };
          };
          maxConcurrent = params.global?.max_concurrent ?? 5;
        } catch {
          /* usa default */
        }

        capital = {
          totalUsd: ic.capital_usd ?? 0,
          availableUsd: ic.available_usd ?? 0,
          inUseUsd,
          openPositions,
          maxConcurrent,
          dailyBudgetUsd: ic.daily_risk_budget_usd ?? 50,
          dailyUsedUsd: ic.daily_risk_used_usd ?? 0,
          updatedAt: Date.now(),
        };
      }
    } catch {
      /* usa defaults */
    }

    return { symbols: symbolList, capital, recentlyInvalidated };
  }
}
