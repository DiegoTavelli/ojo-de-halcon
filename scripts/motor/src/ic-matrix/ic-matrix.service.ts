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
import { NotifyService } from '../notify/notify.service';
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

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class IcMatrixService implements OnModuleInit {
  private readonly logger = new Logger(IcMatrixService.name);

  /** Símbolos activos — solo los que tienen tabla IC validada */
  private readonly symbols = Object.keys(IC_TABLES);

  /** Cron interno: cada cierre de vela 1h (Scanner A) */
  private cronHandle: ReturnType<typeof setInterval> | null = null;

  /** S1 4h por símbolo — actualizado en cada scan horario, usado por pre-alertas */
  private readonly lastS1 = new Map<string, IcImpulse>();

  /** Cooldown pre-alertas: no re-alertar el mismo símbolo en 3h */
  private readonly preAlertCooldown = new Map<string, number>();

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
    private readonly notify: NotifyService,
  ) {}

  onModuleInit() {
    this.logger.log(
      `IcMatrixService iniciado — símbolos: ${this.symbols.join(', ')}`,
    );
    // Scan inmediato al arrancar con la última vela cerrada disponible
    void this.runScan();
    // Ciclo regular en cada cierre de vela 1h (Scanner A)
    this.scheduleNextScan();
    // Pre-alertas cada cierre de vela 15m (solo notificación, no entrada)
    this.schedulePreAlertScan();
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
   * Programa el próximo scan de pre-alertas al cierre de la siguiente vela 15m.
   */
  private schedulePreAlertScan() {
    const now = Date.now();
    const next15m = Math.ceil(now / 900_000) * 900_000;
    const delay = next15m - now + 15_000; // +15s margen
    setTimeout(() => {
      this.runPreAlertScan().catch((e: Error) =>
        this.logger.error(`PreAlert error: ${e.message}`),
      );
      this.schedulePreAlertScan();
    }, delay);
  }

  /**
   * Scan de pre-alertas — corre en cada cierre de vela 15m.
   * Fetchea 1h y 4h frescos por símbolo, usando la vela 1h EN FORMACIÓN (length-1)
   * para detectar condiciones madurando antes de que cierre la vela horaria.
   * Emite alerta Telegram con cooldown 3h por símbolo. No entra en ninguna operación.
   */
  private async runPreAlertScan(): Promise<void> {
    const COOLDOWN_MS = 3_600_000; // 1h — alineado con ciclo de scan horario
    const now = Date.now();

    for (const symbol of this.symbols) {
      try {
        // Cooldown rápido antes de cualquier fetch
        const lastAlert = this.preAlertCooldown.get(symbol) ?? 0;
        if (now - lastAlert < COOLDOWN_MS) continue;

        // No alertar si ya hay ventana activa
        const activeWindows = this.entryExecutor.getActiveWindows();
        if (activeWindows[symbol]) continue;

        // S1 4h del último scan horario — solo cambia en cierre de vela 4h
        const s1 = this.lastS1.get(symbol);
        if (!s1) continue;

        // Fetch fresco 1h — incluye vela en formación
        const candles1h = await this.fetcher.symKlines(symbol, '1h', 60);
        if (candles1h.length < 20) continue;

        // RSI 1h sobre la vela EN FORMACIÓN (length-1) — dato fresco intrahora
        const closes1h = candles1h.map((c) => c.c);
        const rsi1hArr = calcRsi(closes1h);
        const forming = candles1h.length - 1; // vela 1h actual, aún no cerrada
        const rsi1h = rsi1hArr[forming];
        const price = candles1h[forming].c;

        const isShortSetup = s1 === 'BEAR' && rsi1h >= 55 && rsi1h <= 78;
        const isLongSetup = s1 === 'BULL' && rsi1h >= 22 && rsi1h <= 45;
        if (!isShortSetup && !isLongSetup) continue;

        // Dirección y progreso dentro de la hora (cuántos minutos lleva la vela 1h)
        const velaMs = now - candles1h[forming].ts * 1000;
        const velaMinutes = Math.round(velaMs / 60_000);

        const dir: 'SHORT' | 'LONG' = isShortSetup ? 'SHORT' : 'LONG';
        const arrow = isShortSetup ? '▲' : '▼';

        const msg =
          `⚠️ PRE-ALERTA IC Matrix\n` +
          `${symbol} — ${dir} madurando\n` +
          `RSI 1h: ${rsi1h.toFixed(1)} ${arrow} (vela ${velaMinutes}m en curso)\n` +
          `4h: ${s1}\n` +
          `Precio: $${price}`;

        await this.notify.send(msg);
        this.preAlertCooldown.set(symbol, now);
        this.logger.log(
          `PreAlert enviada — ${symbol} ${dir} RSI1h=${rsi1h.toFixed(1)}`,
        );
      } catch {
        // silencio — no interrumpir otros símbolos
      }
    }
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

    // S1_1h para Fresh Gate retroactivo (misma lógica que P2 más abajo, calculada aquí
    // para que checkEntry() pueda invalidar ventanas activas antes de evaluar nueva señal)
    const s1_1h_last: IcImpulse = calcImpulse(
      candles1h.slice(0, -1) as unknown as Candle[],
    );
    const s1_1h_prev: IcImpulse = calcImpulse(
      candles1h.slice(0, -2) as unknown as Candle[],
    );

    // ── P0: Invalidación por S1 flip / Fresh Gate — SIEMPRE antes de evaluar nueva señal ──
    // checkEntry() detecta si S1 4h cambió (S1_FLIP) o si Fresh Gate se activó post-apertura.
    // Sin esta llamada, ventanas activas sobreviven aunque el régimen se revierta.
    // Causa directa del incidente 2026-06-04: 6 SHORTs durante reversión BTC.
    await this.entryExecutor.checkEntry(
      symbol,
      s1,
      rsi1h,
      price,
      s1_1h_last,
      s1_1h_prev,
    );

    // H3 veto removido — OOS backtest (2024-06 → 2026-06) confirmó que las señales
    // en H3 con Lupa v3 ≥7 tienen WR 72-77%, igual o mejor que el universo general.
    // El filtro eliminaba 166 operaciones válidas por símbolo sin mejorar el WR neto.
    const floor4h = Math.floor(ts / 14_400_000) * 14_400_000;
    const hInWindow = Math.floor((ts - floor4h) / 3_600_000);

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

    this.lastS1.set(symbol, s1);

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
              lastEvaluatedPeakRsi: swing.lastEvaluatedPeakRsi,
              rsi1hAtSignal: swing.rsi1hAtSignal,
              s1AtSignal: swing.s1AtSignal,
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

    // Símbolos con posición abierta → POSITION_OPEN
    // La posición siempre tiene precedencia sobre el swing state activo:
    // si el símbolo ya fue agregado desde activeWindows, se reemplaza.
    for (const [symbol, pos] of Object.entries(icPositions)) {
      const existingIdx = symbolList.findIndex((s) => s.symbol === symbol);
      if (existingIdx !== -1) symbolList.splice(existingIdx, 1);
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
      dailyBudgetUsd: 60,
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
        wallet_balance_usd?: number;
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
        // totalUsd = min(capital configurado, balance real Binance)
        // Si el usuario configura $1000 pero en Binance hay $999, mostramos $999.
        const configuredCapital = ic.capital_usd ?? 0;
        const walletBalance = cs.wallet_balance_usd ?? configuredCapital;
        const totalUsd = Math.min(configuredCapital, walletBalance);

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
          totalUsd,
          availableUsd: ic.available_usd ?? 0,
          inUseUsd,
          openPositions,
          maxConcurrent,
          dailyBudgetUsd: ic.daily_risk_budget_usd ?? 60,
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
