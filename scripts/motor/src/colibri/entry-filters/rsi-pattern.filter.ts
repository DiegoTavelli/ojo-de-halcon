import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import type {
  IEntryFilter,
  EntryFilterResult,
  EntryFilterContext,
} from './entry-filter.interface';
import { COLIBRI_SYMBOLS } from '../colibri.config';
import { RsiService } from '../../rsi/rsi.service';
import type { FailureSwingResult } from '../../rsi/rsi-engine';
import { detectScBc } from './climax/sc-bc.detector';
import { getScBcRsiOverride } from './climax/sc-bc.overrides';
import { evaluatePeak1Quality } from './peak1/peak1-quality.evaluator';
import { evaluatePeak2Quality } from './peak2/peak2-quality.evaluator';
import { evaluateFreshCandle } from './fresh-candle/fresh-candle.evaluator';
import type { FreshCandleInput } from './fresh-candle/fresh-candle.types';
import { evaluateLpsy } from './lpsy/lpsy.evaluator';
import type { LpsyResult } from './lpsy/lpsy-quality.types';
import {
  buildEvidenceBundle,
  calculateConfidence,
  evidenceLogLine,
} from './failure-swing-evidence';
import type {
  FailureSwingEvidenceBundle,
  FailureSwingConfidence,
} from './failure-swing-evidence.types';

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// Un JSONL por símbolo por día — mismo patrón que pressure-1m
const PEAK2_LOG_DIR = path.resolve(
  __dirname,
  '../../../data/live-operations/colibri/peak2-quality',
);

// Persiste el snapshot del peak1 (OB, vol, CLV) al momento de su primera detección.
// Resuelve el problema de que ctx.obRatio en ticks posteriores ya no es el OB del peak1.
// Clave: `${symbol}-${direction}` → se actualiza solo cuando el rsiPeak1 cambia.
const PEAK1_CONTEXT_DIR = path.resolve(
  __dirname,
  '../../../data/live-operations/colibri/peak1-context',
);

interface Peak1Snapshot {
  rsiPeak1: number;
  obRatio: number;
  volRatio: number;
  clv: number;
  priceHigh: number;
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi1h: number;
  ts: string;
  replacedBy?: 'higher_peak' | 'reset'; // por qué dejó de ser current
}

interface Peak1ContextCache {
  current: Peak1Snapshot;
  history: Peak1Snapshot[]; // últimos 5 peaks anteriores
}

// Velas 15m a mantener en buffer de precio (warm-up ATR + ventana BB)
const CLOSED_SIZE = 40; // ampliado de 20: peak1 puede ser hasta 40 velas atrás (10h en 15m)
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

// ── CLV (Close Location Value) — SC detection en PEAK1 ────────────────────────
// CLV = (close - low) / (high - low) × 2 - 1  →  rango [-1, +1]
// CLV > +0.5: vela cierra en la mitad superior después de wick largo abajo
//   = Selling Climax (compradores absorbieron) → SHORT en esa vela = counter-trend
//   → forzar requirePeak2 aunque oversoldPlateau/choch no lo detectaron
const CLV_SC_THRESHOLD = 0.5;

// ── Failure swing quality guards ──────────────────────────────────────────────
// Confirmation gap: el RSI debe romper el pivot con N pts de margen, no solo tocarlo.
// Evita confirmaciones de 1 vela por ruido (ATR del RSI en 15m = 1.5–3.5pts).
const CONFIRM_GAP = 2.0; // pts por encima del pivot (LONG) / debajo (SHORT)

// RSI 1h gate: no entrar si el TF mayor contradice la dirección.
// LONG: veto si RSI 1h > 60 (momentum 1h extendido, rebote 15m contra corriente alcista).
//       veto si RSI 1h < 40 (tendencia 1h bajista, LONG counter-trend peligroso).
// SHORT: veto si RSI 1h < 40 (momentum 1h ya bajista, SHORT tardío en el ciclo).
//        veto si RSI 1h > 60 (tendencia 1h alcista, SHORT counter-trend peligroso).
// Zona permitida para ambas direcciones: RSI 1h 40–60 (neutro, sin tendencia dominante 1h).
const RSI_1H_LONG_MAX = 60; // por encima = veto LONG (extendido)
const RSI_1H_LONG_MIN = 40; // por debajo = veto LONG (counter-trend bajista)
const RSI_1H_SHORT_MIN = 40; // por debajo = veto SHORT (oversold tardío)
const RSI_1H_SHORT_MAX = 60; // por encima = veto SHORT (uptrend 1h, counter-trend)

// Extremum floor/ceiling: filtra capitulación (LONG) y pumps coordinados (SHORT).
// LONG: trough1 < 20 = capitulación, no scalping.
// SHORT: peak1 > 85 = pump extremo, RSI aplastado en techo, failure swing en zona de ruido.
const TROUGH1_FLOOR_LONG = 20; // trough1 < 20 → ABORT
const PEAK1_CEIL_SHORT = 85; // peak1 > 85 → ABORT

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Mapea un índice dentro del window RSI (0=oldest, windowSize-1=newest)
 * al candle correspondiente en el buffer de precio cerrado.
 *
 * El buffer tiene CLOSED_SIZE=20 velas cerradas; el window RSI tiene windowSize
 * velas (normalmente 12). Los últimos `windowSize` candles del buffer coinciden
 * 1:1 con el window — misma fuente de datos, misma dirección temporal.
 */
function peakBufCandle(
  closedBuf: { high: number; low: number; close: number; volume: number }[],
  winIdx: number,
  windowSize: number,
): { high: number; low: number; close: number; volume: number } | null {
  if (isNaN(winIdx) || windowSize <= 0 || closedBuf.length < windowSize)
    return null;
  const bufIdx = closedBuf.length - windowSize + winIdx;
  return bufIdx >= 0 && bufIdx < closedBuf.length ? closedBuf[bufIdx] : null;
}

/** CLV (Close Location Value): [-1, +1]. >+0.5 = cierra en mitad superior tras wick. */
function clv(c: { high: number; low: number; close: number }): number {
  const range = c.high - c.low;
  return range > 0 ? ((c.close - c.low) / range) * 2 - 1 : 0;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface RsiPatternMeta {
  swing: FailureSwingResult;
  effectiveScore?: number;
  adj: number;
  rsi_phase: string;
  vol20avg?: number;
  entryCandleScore?: number;
  entryCandleConfidence?: string;
  /** Mecanismo de entrada — fluye a buildPressureConfig() en colibri.service.ts */
  mechanismTag?: import('./entry-filter.interface').MechanismTag;
  /** Vol de la vela de entrada / vol20avg — contexto de volatilidad para presión */
  entryCandleVolRatio?: number;
  /** Score de confianza acumulado del failure swing (0–10) — ajusta umbral del worker */
  swingConfidenceScore?: number;
  /** Umbral de confirmaciones que debe alcanzar el FormingCandleWorker (1–3) */
  workerMinConfirmations?: 1 | 2 | 3;
  /** Score mínimo por snapshot en el worker — M1_EARLY usa 3, normal usa 2 */
  snapshotConfirmScore?: number;
  // Datos de trigger M1_EARLY — para trazabilidad en ENTRY_EXECUTED event
  m1EarlyLiveDrop?: number;
  m1EarlyDeltaRsi?: number;
  m1EarlyLiveRsi?: number;
  m1EarlyPeak1Rsi?: number;
  /** RSI del peak2 (swing.extremum2) — watchdog de M2: si RSI sube por encima → DEFER */
  peak2Rsi?: number;
}

interface PriceCandle {
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Volumen de compra taker — para NTI en evaluateLpsy */
  takerBuyVol: number;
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
  // symbol → última hora UTC vista — detecta cruce de vela 1h para invalidar cache RSI
  private lastHourBySymbol = new Map<string, number>();
  // symbol → último slot 15m visto (Math.floor(ms/900_000)) — detecta cierre de vela 15m
  private last15mSlotBySymbol = new Map<string, number>();
  // `${symbol}-${direction}` → snapshot del peak1 en el momento de su primera detección
  // Persiste en disco para sobrevivir reinicios del motor entre peak1 y peak2/M3
  private peak1ContextCache = new Map<string, Peak1ContextCache>();
  // symbol → últimas 8 lecturas de OB ratio (refresh ~60s → ~8 minutos de historia)
  // Permite calcular obSustained (ticks consecutivos bajo threshold) y obAvg
  private obHistory = new Map<string, number[]>();

  constructor(private readonly rsiService: RsiService) {}

  onModuleInit(): void {
    this.loadPeak1ContextCache();
    void Promise.allSettled(
      Object.keys(COLIBRI_SYMBOLS).map((s) => this.refreshSymbol(s)),
    );
    this.timer = setInterval(() => void this.refreshAll(), REFRESH_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── Peak1 context cache — persiste OB/vol/CLV del momento exacto del peak1 ──

  private loadPeak1ContextCache(): void {
    try {
      if (!fs.existsSync(PEAK1_CONTEXT_DIR)) return;
      for (const file of fs.readdirSync(PEAK1_CONTEXT_DIR)) {
        if (!file.endsWith('.json')) continue;
        const key = file.replace('.json', '');
        const raw = fs.readFileSync(path.join(PEAK1_CONTEXT_DIR, file), 'utf8');
        const parsed = JSON.parse(raw) as Peak1ContextCache | Peak1Snapshot;
        // Compatibilidad con formato viejo (sin current/history)
        if ('current' in parsed) {
          this.peak1ContextCache.set(key, parsed as Peak1ContextCache);
        } else {
          this.peak1ContextCache.set(key, {
            current: parsed as Peak1Snapshot,
            history: [],
          });
        }
      }
    } catch {
      // non-fatal — cache starts empty, se reconstruye en el primer tick
    }
  }

  private savePeak1Context(
    symbol: string,
    direction: string,
    ctx: Peak1ContextCache,
  ): void {
    try {
      if (!fs.existsSync(PEAK1_CONTEXT_DIR))
        fs.mkdirSync(PEAK1_CONTEXT_DIR, { recursive: true });
      const key = `${symbol}-${direction}`;
      fs.writeFileSync(
        path.join(PEAK1_CONTEXT_DIR, `${key}.json`),
        JSON.stringify(ctx, null, 2),
      );
    } catch {
      // non-fatal
    }
  }

  private clearPeak1Context(symbol: string, direction: string): void {
    const key = `${symbol}-${direction}`;
    this.peak1ContextCache.delete(key);
    try {
      const file = path.join(PEAK1_CONTEXT_DIR, `${key}.json`);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // non-fatal
    }
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  /**
   * Llama desde evalPending antes de evaluate().
   * Si la hora UTC cambió desde la última llamada → invalida el cache RSI del símbolo
   * para que el siguiente getRsiSeries() re-fetche la vela 1h recién cerrada.
   */
  invalidateRsi1hIfNewCandle(symbol: string): void {
    const hourNow = new Date().getUTCHours();
    const last = this.lastHourBySymbol.get(symbol);
    if (last !== undefined && last !== hourNow) {
      this.rsiService.invalidate(symbol);
      this.logger.log(
        `[${symbol}] Nueva vela 1h detectada (${last}h→${hourNow}h UTC) — cache RSI invalidado`,
      );
    }
    this.lastHourBySymbol.set(symbol, hourNow);
  }

  /**
   * Llama desde evalPending antes de evaluate().
   * Detecta cierre de vela 15m (slots cada 900s) e invalida el cache RSI 15m.
   * Evita que evalPending use series cacheadas que no incluyen el último candle cerrado
   * cuando el ciclo de 60s coincide con el TTL del cache.
   */
  invalidateRsi15mIfNewCandle(symbol: string): void {
    const slotNow = Math.floor(Date.now() / 900_000);
    const last = this.last15mSlotBySymbol.get(symbol);
    if (last !== undefined && last !== slotNow) {
      this.rsiService.invalidate(symbol);
      this.logger.log(
        `[${symbol}] Nueva vela 15m (slot ${last}→${slotNow}) — cache RSI 15m invalidado`,
      );
    }
    this.last15mSlotBySymbol.set(symbol, slotNow);
  }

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
    // T1 dispara en precio medio-banda (sqzEnd) — el precio puede moverse 1-3%
    // en la dirección correcta antes de que el RSI forme el setup. Vetar ese
    // movimiento como "caducado" eliminaría exactamente los T1 válidos.
    // ET y BB dual sí anclan el precio en la banda → stale favorable aplica normal.
    if (
      ctx?.signalSource !== 'T1' &&
      ctx?.originalSignalPrice &&
      currentClose
    ) {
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

    // ── Extremum quality guard ───────────────────────────────────────────────
    // LONG: trough1 < 20 = capitulación/crash, no scalping
    // SHORT: peak1 > 85 = pump extremo, RSI aplastado en techo (ruido, no estructura)
    if (swing.phase !== 'NONE' && !isNaN(swing.extremum1)) {
      if (direction === 'LONG' && swing.extremum1 < TROUGH1_FLOOR_LONG) {
        process.stdout.write(
          `${Y}┌─ 🚫 RSI EXTREMUM FLOOR ─────────────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  LONG  trough1=${swing.extremum1.toFixed(1)} < ${TROUGH1_FLOOR_LONG} — capitulación, no scalping\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: trough1=${swing.extremum1.toFixed(1)} < ${TROUGH1_FLOOR_LONG} — capitulación`,
        };
      }
      if (direction === 'SHORT' && swing.extremum1 > PEAK1_CEIL_SHORT) {
        process.stdout.write(
          `${Y}┌─ 🚫 RSI EXTREMUM CEILING ───────────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  SHORT  peak1=${swing.extremum1.toFixed(1)} > ${PEAK1_CEIL_SHORT} — pump extremo, zona de ruido\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: peak1=${swing.extremum1.toFixed(1)} > ${PEAK1_CEIL_SHORT} — pump extremo, sin estructura`,
        };
      }
    }

    // ── RSI 1h — fetch temprano para mostrar en logs PENDING ────────────────
    // Usa solo velas cerradas (liveCandle=false por defecto).
    // La cache TTL de 10min garantiza que se re-fetcha en cada ciclo de pending.
    let rsiNow1hEarly: number | null = null;
    let rsiSma4hEarly: number | null = null;
    try {
      const rsi1hEarly = await this.rsiService.getRsiSeries({
        symbol,
        interval: '1h',
        period: 14,
        limit: 60,
      });
      rsiNow1hEarly = rsi1hEarly.current;
      const s4 = rsi1hEarly.series.slice(-4).filter((v) => !isNaN(v));
      rsiSma4hEarly =
        s4.length >= 3
          ? s4.reduce((a, b) => a + b, 0) / s4.length
          : rsiNow1hEarly;
    } catch {
      // Si falla, los logs PENDING muestran N/A — el gate definitivo corre luego
    }

    // Threshold dinámico para el preview SHORT (mismo criterio que el gate definitivo)
    const dynamicShortMaxEarly =
      rsiSma4hEarly !== null && rsiSma4hEarly < 52 ? 65 : RSI_1H_SHORT_MAX;

    // Calcula si el RSI 1h actual vetaría la entrada (para preview en PENDING)
    const rsi1hWouldVeto =
      rsiNow1hEarly !== null &&
      ((direction === 'LONG' &&
        (rsiNow1hEarly > RSI_1H_LONG_MAX || rsiNow1hEarly < RSI_1H_LONG_MIN)) ||
        (direction === 'SHORT' &&
          (rsiNow1hEarly < RSI_1H_SHORT_MIN ||
            rsiNow1hEarly > dynamicShortMaxEarly)));
    const rsi1hLabel =
      rsiNow1hEarly !== null
        ? `rsi1h=${rsiNow1hEarly.toFixed(1)} gate_max=${dynamicShortMaxEarly} ${rsi1hWouldVeto ? '🚫 veto_previo' : '✅ ok'}`
        : 'rsi1h=N/A';

    // ── Phase → entrada / espera ────────────────────────────────────────────
    const effectiveScore =
      ctx?.score !== undefined ? ctx.score + SCORE_ADJ : undefined;

    // Confirmation gap: el breakout del pivot debe tener mínimo CONFIRM_GAP pts de margen.
    // Evita confirmaciones por 1 vela de ruido (ATR RSI 15m = 1.5–3.5pts).
    const hasConfirmGap =
      swing.phase === 'CONFIRMED'
        ? direction === 'SHORT'
          ? swing.currentRsi <= swing.pivot - CONFIRM_GAP
          : swing.currentRsi >= swing.pivot + CONFIRM_GAP
        : true; // PULLBACK_FOUND / PEAK2_FOUND no necesitan el gap aún

    // ── CLV en PEAK1 + Vol en PEAK2 — mapeo window RSI → buffer de precio ──────
    // El buffer tiene CLOSED_SIZE=20 velas cerradas; el window RSI tiene windowSize
    // velas (lookback=12). Los últimos windowSize candles del buffer coinciden 1:1.
    const closedBuf = series.filter((c) => !c.fresh);
    const vol20avg =
      closedBuf.length > 0
        ? closedBuf.slice(-20).reduce((s, c) => s + c.volume, 0) /
          Math.min(closedBuf.length, 20)
        : 0;

    // ── Spread ratio promedio — base para VSA axis 2 ──────────────────────
    const buf20 = closedBuf.slice(-20);
    const avgSpread =
      buf20.length > 0
        ? buf20.reduce((s, c) => s + (c.high - c.low), 0) / buf20.length
        : 0;

    const p1Candle = peakBufCandle(
      closedBuf,
      swing.peak1WinIdx,
      swing.windowSize,
    );
    const peak1Clv = p1Candle !== null ? clv(p1Candle) : NaN;
    const spreadRatioPeak1 =
      p1Candle !== null && avgSpread > 0
        ? (p1Candle.high - p1Candle.low) / avgSpread
        : NaN;

    const p2Candle = peakBufCandle(
      closedBuf,
      swing.peak2WinIdx,
      swing.windowSize,
    );
    const peak2VolRatio =
      p2Candle !== null && vol20avg > 0 ? p2Candle.volume / vol20avg : NaN;
    const spreadRatioPeak2 =
      p2Candle !== null && avgSpread > 0
        ? (p2Candle.high - p2Candle.low) / avgSpread
        : NaN;

    // SHORT: CLV > +0.5 en peak1 = vela SC (compradores absorbieron) → no es distribución → requirePeak2
    const scDetectedFromClv =
      direction === 'SHORT' && !isNaN(peak1Clv) && peak1Clv > CLV_SC_THRESHOLD;

    // LONG: CLV < -0.5 en trough1 = vela BC (vendedores aún en control, cierre en el piso)
    // → no hay absorción confirmada → forzar trough2 antes de entrar
    const bcDetectedFromClv =
      direction === 'LONG' && !isNaN(peak1Clv) && peak1Clv < -CLV_SC_THRESHOLD;

    // ── OB history — buffer de últimas 8 lecturas (~8 min @ refresh 60s) ────────
    // Calculado ANTES de todos los evaluadores para que obAvg esté disponible
    // en peak1Quality, peak2Quality, LPSY y freshCandle.
    // Literatura: OB tiene señal sostenida en 1-5 min, decae a los 30 min.
    // obSustained distingue presión institucional real de spikes de 1 tick.
    const obNow = ctx?.obRatio ?? 1.0;
    const obBuf = this.obHistory.get(symbol) ?? [];
    obBuf.push(obNow);
    if (obBuf.length > 8) obBuf.shift();
    this.obHistory.set(symbol, obBuf);
    const OB_SUSTAINED_THRESHOLD_SHORT = 0.65;
    const OB_SUSTAINED_THRESHOLD_LONG = 1 / OB_SUSTAINED_THRESHOLD_SHORT;
    const obSustained =
      direction === 'SHORT'
        ? obBuf.filter((v) => v < OB_SUSTAINED_THRESHOLD_SHORT).length
        : obBuf.filter((v) => v > OB_SUSTAINED_THRESHOLD_LONG).length;
    const obAvg =
      obBuf.length > 0 ? obBuf.reduce((a, b) => a + b, 0) / obBuf.length : 1.0;

    // ── Peak1 Quality Engine — socket ────────────────────────────────────────
    // Evalúa mecanismo de caída: Agresivo (vol+OB) o Bid Withdrawal (vacío de bids).
    // Lógica completa en entry-filters/peak1/ — aquí solo se llama y se usa el resultado.
    const peak1VolRatio =
      p1Candle !== null && vol20avg > 0 ? p1Candle.volume / vol20avg : NaN;
    const peak1Quality = evaluatePeak1Quality({
      volRatio: isNaN(peak1VolRatio) ? 1.0 : peak1VolRatio,
      obRatio: obAvg,
      clvPeak1: peak1Clv,
      spreadRatioPeak1,
      direction,
    });

    // Si el contexto indica recovery post-dump (oversoldPlateau o CHoCH alcista 1h),
    // PULLBACK_FOUND no es suficiente — exigir PEAK2_FOUND para reducir entradas tardías.
    // scDetectedFromClv / bcDetectedFromClv / peak1Quality agregan triggers independientes.
    const requirePeak2 = ctx?.requirePeak2 ?? false;
    const effectiveRequirePeak2 =
      requirePeak2 ||
      scDetectedFromClv ||
      bcDetectedFromClv ||
      peak1Quality.requirePeak2;
    // ── Peak2 Quality Engine — socket ────────────────────────────────────────
    // Evalúa calidad del lower high: No Demand (vol bajo), distribución (vol+OB/CLV),
    // divergencia RSI (gap peak1-peak2). Solo corre cuando hay peak2 presente.
    // requireConfirmed: si absorción detectada → esperar CONFIRMED en vez de PEAK2_FOUND.
    const hasPeak2 =
      (swing.phase === 'PEAK2_FOUND' || swing.phase === 'CONFIRMED') &&
      p2Candle !== null &&
      !isNaN(swing.extremum2);
    const peak2Quality = hasPeak2
      ? evaluatePeak2Quality({
          direction,
          peak2VolRatio: isNaN(peak2VolRatio) ? 1.0 : peak2VolRatio,
          peak1VolRatio: isNaN(peak1VolRatio) ? 1.0 : peak1VolRatio,
          obRatio: obAvg,
          clvPeak2: p2Candle ? clv(p2Candle) : NaN,
          rsiPeak1: swing.extremum1,
          rsiPeak2: swing.extremum2,
          peak1High: p1Candle?.high ?? NaN,
          peak2High: p2Candle?.high ?? NaN,
          spreadRatioPeak2,
        })
      : null;
    // ── Peak1 context cache — guarda OB/vol/CLV del momento exacto del peak1 ──
    // El OB al momento del peak1 es el dato más valioso para calcular obDelta.
    // Si el sistema re-evalúa en ticks posteriores, ctx.obRatio ya no es el peak1 OB.
    // Solución: guardar en JSON cuando peak1 se detecta por primera vez, leer después.
    const htf4hBiasRaw = ctx?.smcContext?.smc4h?.swingBias;
    const htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      htf4hBiasRaw === 'BULLISH' || htf4hBiasRaw === 'BEARISH'
        ? htf4hBiasRaw
        : 'NEUTRAL';

    const cacheKey = `${symbol}-${direction}`;
    if (swing.phase === 'NONE') {
      // Peak reseteó — limpiar contexto guardado
      if (this.peak1ContextCache.has(cacheKey)) {
        this.clearPeak1Context(symbol, direction);
      }
    } else if (!isNaN(swing.extremum1)) {
      const cached = this.peak1ContextCache.get(cacheKey);
      // Guardar si: no hay cache, o el peak1 cambió (nuevo pico detectado, diferencia >0.5pts)
      if (
        !cached ||
        Math.abs(cached.current.rsiPeak1 - swing.extremum1) > 0.5
      ) {
        const isUpgrade =
          cached !== undefined && swing.extremum1 > cached.current.rsiPeak1;
        const newSnap: Peak1Snapshot = {
          rsiPeak1: swing.extremum1,
          obRatio: obAvg,
          volRatio: isNaN(peak1VolRatio) ? 1.0 : peak1VolRatio,
          clv: peak1Clv,
          priceHigh: p1Candle?.high ?? NaN,
          htf4hBias,
          rsi1h: rsiNow1hEarly ?? NaN,
          ts: new Date().toISOString(),
        };
        // Archivar el peak anterior en history antes de pisarlo
        const prevHistory = cached?.history ?? [];
        if (cached) {
          const oldSnap = {
            ...cached.current,
            replacedBy: isUpgrade
              ? ('higher_peak' as const)
              : ('reset' as const),
          };
          prevHistory.unshift(oldSnap);
          if (prevHistory.length > 5) prevHistory.length = 5; // máx 5 en historial
        }
        const newCache: Peak1ContextCache = {
          current: newSnap,
          history: prevHistory,
        };
        this.peak1ContextCache.set(cacheKey, newCache);
        this.savePeak1Context(symbol, direction, newCache);

        // Log explícito cuando el peak sube a un máximo más alto
        if (isUpgrade) {
          const UP = '\x1b[35m',
            RST = '\x1b[0m';
          process.stdout.write(
            `${UP}🔼 PEAK1 UPGRADE ${symbol} ${direction}: ` +
              `${cached!.current.rsiPeak1.toFixed(1)} → ${swing.extremum1.toFixed(1)} ` +
              `RSI superó peak anterior — reiniciando análisis M1${RST}\n`,
          );
        }
      }
    }
    const peak1Cached = this.peak1ContextCache.get(cacheKey);

    // ── Evidence bundle — acumula contexto desde peak1 hacia M2/M3 ───────────
    // peak1ObRatio usa el OB persistido (momento exacto del peak1), no el OB actual.
    // Esto hace que obDelta sea el delta real entre peaks, no siempre 0.
    const evidenceBundle: FailureSwingEvidenceBundle = buildEvidenceBundle({
      direction,
      rsiPeak1: swing.extremum1,
      peak1QualityScore: peak1Quality.score,
      peak1RequirePeak2Reason: peak1Quality.requirePeak2
        ? peak1Quality.reason
        : null,
      peak1VolRatio:
        peak1Cached?.current.volRatio ??
        (isNaN(peak1VolRatio) ? 1.0 : peak1VolRatio),
      peak1ObRatio: peak1Cached?.current.obRatio ?? ctx?.obRatio ?? 1.0,
      peak1Clv: peak1Cached?.current.clv ?? peak1Clv,
      peak1PriceHigh: peak1Cached?.current.priceHigh ?? p1Candle?.high ?? NaN,
      htf4hBias: peak1Cached?.current.htf4hBias ?? htf4hBias,
      rsi1h: peak1Cached?.current.rsi1h ?? rsiNow1hEarly ?? NaN,
      pivotRsi: swing.pivot,
      peak2:
        hasPeak2 && p2Candle !== null
          ? {
              rsi: swing.extremum2,
              volRatio: isNaN(peak2VolRatio) ? 1.0 : peak2VolRatio,
              obRatio: obAvg,
              clv: p2Candle ? clv(p2Candle) : NaN,
              priceHigh: p2Candle?.high ?? NaN,
            }
          : null,
    });
    const swingConfidence: FailureSwingConfidence =
      calculateConfidence(evidenceBundle);

    // ── Profundidad del pullback RSI — distingue distribución de corrección completa ──
    // peak1 - pivot: cuánto cayó el RSI entre peak1 y el mínimo antes de peak2.
    // < 12pts: distribución normal → PEAK2_FOUND suficiente
    // 12-18pts: zona ambigua (posible corrección profunda) → exigir CONFIRMED
    // > 18pts: corrección completa, nuevo ciclo empezando → invalidar setup
    const pullbackDepth =
      !isNaN(swing.extremum1) && !isNaN(swing.pivot)
        ? swing.extremum1 - swing.pivot
        : 0;
    const PULLBACK_ABORT_THRESHOLD = 18; // > 18pts → corrección completa
    const PULLBACK_CONFIRMED_THRESHOLD = 12; // 12-18pts → exigir CONFIRMED

    const deepPullbackAbort =
      pullbackDepth > PULLBACK_ABORT_THRESHOLD &&
      (swing.phase === 'PEAK2_FOUND' || swing.phase === 'CONFIRMED');

    const deepPullbackRequireConfirmed =
      pullbackDepth >= PULLBACK_CONFIRMED_THRESHOLD &&
      pullbackDepth <= PULLBACK_ABORT_THRESHOLD &&
      swing.phase === 'PEAK2_FOUND';

    // ── 4h BULLISH → exigir CONFIRMED (evidencia: -19% WR contra tendencia HTF) ──
    // No es un veto duro — es requerir confirmación más sólida del failure swing.
    // Con 4h alcista, el price action puede confundir correcciones con reversiones.
    const htf4hBullishRequireConfirmed =
      ctx?.smcContext?.smc4h?.swingBias === 'BULLISH' &&
      swing.phase === 'PEAK2_FOUND' &&
      direction === 'SHORT';

    const effectiveRequireConfirmed =
      (peak2Quality?.requireConfirmed === true &&
        swing.phase === 'PEAK2_FOUND') ||
      deepPullbackRequireConfirmed ||
      htf4hBullishRequireConfirmed;

    // ── RSI drop desde peak1 — disponible en LPSY y en logs PENDING ─────────────
    const rsiDropFromPeak1 =
      !isNaN(swing.extremum1) && !isNaN(swing.currentRsi)
        ? swing.extremum1 - swing.currentRsi
        : 0;

    // ── Abort por pullback demasiado profundo ────────────────────────────────────
    if (deepPullbackAbort) {
      process.stdout.write(
        `${Y}┌─ 🚫 PULLBACK PROFUNDO — CORRECCIÓN COMPLETA ─────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  pullback=${pullbackDepth.toFixed(1)}pts > ${PULLBACK_ABORT_THRESHOLD}pts\n` +
          `${Y}|${RST}  ${DIM}peak1_rsi=${swing.extremum1.toFixed(1)}  pivot=${swing.pivot.toFixed(1)} — nuevo ciclo, no reversión${RST}\n` +
          `${Y}└────────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: false,
        tag: 'ABORT',
        reason: `rsiPattern: pullback ${pullbackDepth.toFixed(1)}pts > ${PULLBACK_ABORT_THRESHOLD}pts — corrección completa, no distribución`,
      };
    }

    // ── LPSY — Mecanismo 3 (Wyckoff Fase D) ─────────────────────────────────────
    // Evalúa cuando effectiveRequirePeak2=true y aún no hay peak2 formal.
    // Si los 3 ejes VSA confirman "no demand" → entrada sin esperar peak2.
    let lpsyResult: LpsyResult | null = null;
    // ── Peak1 staleness — cuántas velas cerradas desde peak1 hasta ahora ────────
    // peak1WinIdx es la posición de peak1 dentro del window RSI (0=oldest, windowSize-1=newest).
    // Velas transcurridas = (windowSize - 1) - peak1WinIdx.
    const peak1CandlesAgo =
      !isNaN(swing.peak1WinIdx ?? NaN) && swing.windowSize > 0
        ? swing.windowSize - 1 - (swing.peak1WinIdx ?? 0)
        : undefined;

    if (effectiveRequirePeak2 && swing.phase === 'PULLBACK_FOUND') {
      lpsyResult = evaluateLpsy({
        direction,
        recentCandles: closedBuf.slice(-3),
        vol20avg,
        avgSpread,
        rsiDropFromPeak1,
        obRatio: ctx?.obRatio ?? 1.0,
        peak1CandlesAgo,
        peak1QualityScore: peak1Quality.score,
        obSustained,
        obAvg,
      });
      this.appendLpsyLog(
        symbol,
        direction,
        rsiDropFromPeak1,
        swing.extremum1,
        lpsyResult,
        ctx?.tradeId,
      );
    }

    const phaseConfirmedWithGap =
      (swing.phase === 'PULLBACK_FOUND' && !effectiveRequirePeak2) ||
      (swing.phase === 'PULLBACK_FOUND' && lpsyResult?.confirmed === true) ||
      (swing.phase === 'PEAK2_FOUND' && !effectiveRequireConfirmed) ||
      (swing.phase === 'CONFIRMED' && hasConfirmGap);

    // Nota: el log de "peak2 requerido + LPSY intento" se muestra en el bloque
    // PENDING unificado al final del filtro — no se duplica aquí.

    if (phaseConfirmedWithGap) {
      const pullbackPts = isNaN(swing.pivot)
        ? (swing.extremum1 - swing.currentRsi).toFixed(1)
        : direction === 'SHORT'
          ? (swing.extremum1 - swing.pivot).toFixed(1)
          : (swing.pivot - swing.extremum1).toFixed(1);

      // ── Peak2 Quality — reemplaza vol gate duro ──────────────────────────
      // El gate anterior (vol ≥ 1.5x) bloqueaba No Demand (vol bajo = señal fuerte).
      // El nuevo evaluador distingue: No Demand / Distribución / Absorción.
      if (peak2Quality !== null) {
        const p2label = direction === 'SHORT' ? 'PEAK2' : 'TROUGH2';
        if (peak2Quality.score >= 1) {
          process.stdout.write(
            `\x1b[32m[${symbol}] ${p2label} quality score=${peak2Quality.score} → ${peak2Quality.reason}\x1b[0m\n`,
          );
        } else if (peak2Quality.requireConfirmed) {
          process.stdout.write(
            `${Y}┌─ ⏳ ${p2label} ABSORCIÓN — esperando CONFIRMED ──────────────┐${RST}\n` +
              `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  ${peak2Quality.reason}\n` +
              `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
          );
        } else if (peak2Quality.score < 0) {
          process.stdout.write(
            `\x1b[2m[${symbol}] ${p2label} quality score=${peak2Quality.score} — ${peak2Quality.reason}\x1b[0m\n`,
          );
        }
        // Persistir para análisis posterior
        this.appendPeak2Log(symbol, direction, swing.phase, peak2Quality, ctx?.tradeId);

        // ── Gate F — M2 SUI gate: CONFIRMED + 4h BULLISH → peak2 debe ser sólido ──
        // Lección SUI 2026-05-31: el engine encontró M2 correcto (peak1→pivot→peak2)
        // pero el contexto era un upwave nuevo, no distribución real.
        // Con 4h BULLISH, permitir CONFIRMED solo si peak2Quality.score ≥ 1:
        // esto exige que el lower high muestre No Demand o Distribución confirmada.
        // Si peak2 fue débil (score ≤ 0) contra 4h alcista → la estructura puede
        // ser una corrección temporal dentro del uptrend, no un failure swing real.
        if (
          swing.phase === 'CONFIRMED' &&
          direction === 'SHORT' &&
          htf4hBias === 'BULLISH' &&
          peak2Quality.score < 1
        ) {
          process.stdout.write(
            `${Y}┌─ ⚠️  M2 SUI GATE ───────────────────────────────────────┐${RST}\n` +
              `${Y}|${RST}  ${B}${symbol}${RST}  SHORT  CONFIRMED + 4h BULLISH + peak2_score=${peak2Quality.score}\n` +
              `${Y}|${RST}  ${DIM}peak2 débil contra tendencia HTF — posible upwave, no distribución${RST}\n` +
              `${Y}└────────────────────────────────────────────────────────┘${RST}\n`,
          );
          return {
            pass: false,
            tag: 'ABORT',
            reason: `M2 SUI gate: CONFIRMED + 4h BULLISH + peak2_score=${peak2Quality.score} < 1 — peak2 no confirmó distribución`,
          };
        }
      }

      // ── RSI 1h gate ───────────────────────────────────────────────────────
      // Veta si el TF mayor contradice la dirección del trade.
      // LONG: RSI 1h > 60 = momentum 1h extendido, rebote 15m contra corriente.
      // SHORT: RSI 1h < 40 = momentum 1h ya bajista, entrada SHORT tardía en el ciclo.
      try {
        const rsi1h = await this.rsiService.getRsiSeries({
          symbol,
          interval: '1h',
          period: 14,
          limit: 60,
        });
        const rsiNow1h = rsi1h.current;
        const R1H = '\x1b[31m',
          RST1H = '\x1b[0m',
          B1H = '\x1b[1m',
          DIM1H = '\x1b[2m';

        if (direction === 'LONG' && rsiNow1h > RSI_1H_LONG_MAX) {
          process.stdout.write(
            `${R1H}┌─ 🚫 RSI 1H GATE [LONG] ─────────────────────────────┐${RST1H}\n` +
              `${R1H}|${RST1H}  ${B1H}${symbol}${RST1H}  LONG  rsi1h=${rsiNow1h.toFixed(1)} > ${RSI_1H_LONG_MAX} — momentum 1h extendido\n` +
              `${R1H}|${RST1H}  ${DIM1H}pattern 15m ok pero TF mayor contradice${RST1H}\n` +
              `${R1H}└───────────────────────────────────────────────────────┘${RST1H}\n`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:RSI1H_GATE sym=${symbol} dir=LONG rsi1h=${rsiNow1h.toFixed(1)} reason=extended_up\n`,
          );
          return {
            pass: false,
            tag: 'ABORT',
            reason: `rsi1h gate: rsi1h=${rsiNow1h.toFixed(1)} > ${RSI_1H_LONG_MAX} — momentum 1h extendido, no favorece LONG`,
          };
        }

        // ── SC/BC override — socket de capitalización ────────────────────────────
        // Detecta Selling Climax (SC) o Buying Climax (BC) en las últimas 2 velas 15m.
        // Si hay evento + RSI 1h < 30, el RSI bajo es consecuencia de la capitalización,
        // no de un downtrend estructural → relajar el gate mínimo a 25.
        // Lógica de negocio en climax/sc-bc.overrides.ts — aquí solo se llama.
        const closedBufLocal = this.buffer.get(symbol) ?? [];
        const baselineVol =
          closedBufLocal.length > 0
            ? closedBufLocal.slice(-20).reduce((s, c) => s + c.volume, 0) /
              Math.min(closedBufLocal.length, 20)
            : 0;
        const scBcResult = detectScBc(
          closedBufLocal.slice(-2),
          this.atrPctBySymbol.get(symbol) ?? 0,
          baselineVol,
          direction,
        );
        const scBcOverride = getScBcRsiOverride(
          symbol,
          direction,
          scBcResult,
          rsiNow1h,
        );
        if (scBcOverride) {
          process.stdout.write(
            `\x1b[36m[SC/BC OVERRIDE] ${symbol} ${direction} — ${scBcOverride.reason}\x1b[0m\n` +
              `\x1b[36m  rsi1h=${rsiNow1h.toFixed(1)} → gate mínimo relajado a ${scBcOverride.newMin} (${scBcResult.type} clv=${scBcResult.clv?.toFixed(2)} vol=${scBcResult.volRatio?.toFixed(1)}x hace ${scBcResult.candlesAgo}v)\x1b[0m\n`,
          );
        }

        // Threshold dinámico LONG MIN — si RSI 1h venía de zona bullish (sma_4h > 50),
        // una caída al rango 35-39 es un pullback válido en uptrend, no un downtrend.
        // Evidencia: "In strong uptrends RSI pulls back to 40-45 in healthy corrections"
        // (HighStrike, MindMathMoney 2025). Threshold estricto 40 solo si RSI lleva
        // varias horas bajo 50 (downtrend real confirmado).
        //
        // PENDIENTE — MAX dinámico (no implementado, evidencia moderada):
        //   Si sma_4h > 55 → RSI lleva horas en zona alta = uptrend sostenido
        //   → comprar dip 15m válido incluso con rsi1h hasta 65 (vs limite actual 60)
        //   → no implementado: riesgo mayor de comprar extendido, requiere validación
        //   → en producción con 30+ trades LONG validar si rsi1h 60-65 con sma>55 tiene WR aceptable
        const series4hLong = rsi1h.series.slice(-4).filter((v) => !isNaN(v));
        const rsi1hSma4Long =
          series4hLong.length >= 3
            ? series4hLong.reduce((a, b) => a + b, 0) / series4hLong.length
            : rsiNow1h;
        // SC/BC override toma prioridad sobre el threshold dinámico
        const dynamicLongMin =
          scBcOverride?.newMin ?? (rsi1hSma4Long > 50 ? 35 : RSI_1H_LONG_MIN);
        const longMinContextTag =
          dynamicLongMin < RSI_1H_LONG_MIN
            ? ` (dinámico: sma4h=${rsi1hSma4Long.toFixed(1)}>50 → thr=${dynamicLongMin})`
            : '';

        if (direction === 'LONG' && rsiNow1h < dynamicLongMin) {
          process.stdout.write(
            `${R1H}┌─ 🚫 RSI 1H GATE [LONG] ─────────────────────────────┐${RST1H}\n` +
              `${R1H}|${RST1H}  ${B1H}${symbol}${RST1H}  LONG  rsi1h=${rsiNow1h.toFixed(1)} < ${dynamicLongMin}${longMinContextTag} — tendencia 1h bajista\n` +
              `${R1H}|${RST1H}  ${DIM1H}no comprar en tendencia bajista 1h${RST1H}\n` +
              `${R1H}└───────────────────────────────────────────────────────┘${RST1H}\n`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:RSI1H_GATE sym=${symbol} dir=LONG rsi1h=${rsiNow1h.toFixed(1)} sma4h=${rsi1hSma4Long.toFixed(1)} thr=${dynamicLongMin} reason=downtrend\n`,
          );
          return {
            pass: false,
            tag: 'ABORT',
            reason: `rsi1h gate: rsi1h=${rsiNow1h.toFixed(1)} < ${dynamicLongMin}${longMinContextTag} — tendencia 1h bajista, LONG peligroso`,
          };
        }

        // ── RSI 1h dirección — LONG solo si RSI 1h está subiendo (por encima de su SMA) ──
        // RSI 1h < SMA(14) significa RSI declinando (bajando desde zona alta).
        // Un LONG en ese contexto va contra el momentum del TF mayor.
        // Caso exacto: LINK 2026-05-27, rsi1h=41.84 bajando desde 65, sma~44.8 → LONG inválido.
        if (direction === 'LONG') {
          const series14 = rsi1h.series.slice(-14).filter((v) => !isNaN(v));
          if (series14.length >= 10) {
            const rsi1hSma =
              series14.reduce((a, b) => a + b, 0) / series14.length;
            if (rsiNow1h < rsi1hSma) {
              process.stdout.write(
                `${R1H}┌─ 🚫 RSI 1H DIRECTION [LONG] ────────────────────────┐${RST1H}\n` +
                  `${R1H}|${RST1H}  ${B1H}${symbol}${RST1H}  LONG  rsi1h=${rsiNow1h.toFixed(1)} < sma1h=${rsi1hSma.toFixed(1)} — RSI declinando\n` +
                  `${R1H}|${RST1H}  ${DIM1H}LONG contra momentum bajista 1h — señal inválida${RST1H}\n` +
                  `${R1H}└───────────────────────────────────────────────────────┘${RST1H}\n`,
              );
              process.stdout.write(
                `ALERT:COLIBRI:RSI1H_GATE sym=${symbol} dir=LONG rsi1h=${rsiNow1h.toFixed(1)} sma1h=${rsi1hSma.toFixed(1)} reason=declining\n`,
              );
              return {
                pass: false,
                tag: 'ABORT',
                reason: `rsi1h gate: rsi1h=${rsiNow1h.toFixed(1)} < sma1h=${rsi1hSma.toFixed(1)} — RSI 1h declinando, LONG contra momentum`,
              };
            }
          }
        }

        // SC/BC override toma prioridad: BC + RSI1h<30 → SHORT permitido hasta min=25
        const effectiveShortMin = scBcOverride?.newMin ?? RSI_1H_SHORT_MIN;

        if (direction === 'SHORT' && rsiNow1h < effectiveShortMin) {
          process.stdout.write(
            `${R1H}┌─ 🚫 RSI 1H GATE [SHORT] ────────────────────────────┐${RST1H}\n` +
              `${R1H}|${RST1H}  ${B1H}${symbol}${RST1H}  SHORT  rsi1h=${rsiNow1h.toFixed(1)} < ${effectiveShortMin} — momentum 1h ya bajista, SHORT tardío\n` +
              `${R1H}|${RST1H}  ${DIM1H}riesgo de rebote 1h${RST1H}\n` +
              `${R1H}└───────────────────────────────────────────────────────┘${RST1H}\n`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:RSI1H_GATE sym=${symbol} dir=SHORT rsi1h=${rsiNow1h.toFixed(1)} gate_min=${effectiveShortMin} reason=oversold\n`,
          );
          return {
            pass: false,
            tag: 'ABORT',
            reason: `rsi1h gate: rsi1h=${rsiNow1h.toFixed(1)} < ${effectiveShortMin} — momentum 1h ya agotado para SHORT`,
          };
        }

        // Threshold dinámico SHORT — si RSI 1h viene de zona baja (SMA < 52),
        // es momentum temprano ascendiendo desde neutral: permitir hasta 65.
        // Si SMA >= 52, el RSI lleva tiempo elevado = uptrend real = threshold estricto 60.
        const series4h = rsi1h.series.slice(-4).filter((v) => !isNaN(v));
        const rsi1hSma4 =
          series4h.length >= 3
            ? series4h.reduce((a, b) => a + b, 0) / series4h.length
            : rsiNow1h;
        const dynamicShortMax = rsi1hSma4 < 52 ? 65 : RSI_1H_SHORT_MAX;
        const contextTag =
          dynamicShortMax > RSI_1H_SHORT_MAX
            ? ` (dinámico: sma4h=${rsi1hSma4.toFixed(1)}<52 → thr=${dynamicShortMax})`
            : '';

        if (direction === 'SHORT' && rsiNow1h > dynamicShortMax) {
          process.stdout.write(
            `${R1H}┌─ 🚫 RSI 1H GATE [SHORT] ────────────────────────────┐${RST1H}\n` +
              `${R1H}|${RST1H}  ${B1H}${symbol}${RST1H}  SHORT  rsi1h=${rsiNow1h.toFixed(1)} > ${dynamicShortMax}${contextTag} — tendencia 1h alcista\n` +
              `${R1H}|${RST1H}  ${DIM1H}no shortear contra uptrend 1h${RST1H}\n` +
              `${R1H}└───────────────────────────────────────────────────────┘${RST1H}\n`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:RSI1H_GATE sym=${symbol} dir=SHORT rsi1h=${rsiNow1h.toFixed(1)} sma4h=${rsi1hSma4.toFixed(1)} gate_max=${dynamicShortMax} reason=uptrend\n`,
          );
          return {
            pass: false,
            tag: 'ABORT',
            reason: `rsi1h gate: rsi1h=${rsiNow1h.toFixed(1)} > ${dynamicShortMax}${contextTag} — tendencia 1h alcista, SHORT peligroso`,
          };
        }

        // ── Tags para OK log ─────────────────────────────────────────────────
        // LPSY tag — si la entrada viene por Mecanismo 3
        const lpsyTag =
          lpsyResult?.confirmed === true
            ? `  peak2_type=LPSY(${lpsyResult.vsaAxesCount}/3)`
            : '';

        // Peak1: CLV + SC/BC flag
        const clvTag = !isNaN(peak1Clv)
          ? direction === 'SHORT'
            ? peak1Clv > CLV_SC_THRESHOLD
              ? `  peak1_clv=${peak1Clv.toFixed(2)} ⚠️SC_absorcion`
              : `  peak1_clv=${peak1Clv.toFixed(2)}`
            : peak1Clv < -CLV_SC_THRESHOLD
              ? `  peak1_clv=${peak1Clv.toFixed(2)} ⚠️BC_sin_absorcion`
              : `  peak1_clv=${peak1Clv.toFixed(2)}`
          : '';
        // Peak1 quality summary (score + razón breve)
        const p1qTag = `  p1_score=${peak1Quality.score}${peak1Quality.requirePeak2 ? ' ⚠️req_peak2' : ''}`;
        // Peak2 vol ratio (informativo)
        const volTag = !isNaN(peak2VolRatio)
          ? `  peak2_vol=${peak2VolRatio.toFixed(2)}x`
          : '';

        // ── Entry candle — análisis de la vela trigger (15m cerrada) ────────────
        // Lee la vela que disparó PULLBACK_FOUND: pullback magnitude, vol, CLV relacional.
        // Puramente informacional — no bloquea ni modifica la decisión.
        // requirePeak2Override desactivado hasta validar con 30+ trades reales.
        let freshTag = '';
        let freshResult: ReturnType<typeof evaluateFreshCandle> | null = null;
        try {
          const triggerCandle = closedBuf.at(-1);
          const prevCandleRaw =
            closedBuf.length >= 2 ? closedBuf.at(-2) : undefined;
          const pullbackMagnitude =
            !isNaN(swing.extremum1) && !isNaN(swing.currentRsi)
              ? swing.extremum1 - swing.currentRsi
              : NaN;
          if (triggerCandle && !isNaN(pullbackMagnitude)) {
            const triggerSpreadRatio =
              triggerCandle && avgSpread > 0
                ? (triggerCandle.high - triggerCandle.low) / avgSpread
                : NaN;
            const freshInput: FreshCandleInput = {
              direction,
              triggerCandle: {
                high: triggerCandle.high,
                low: triggerCandle.low,
                close: triggerCandle.close,
                volume: triggerCandle.volume,
              },
              prevCandle: prevCandleRaw
                ? {
                    high: prevCandleRaw.high,
                    low: prevCandleRaw.low,
                    close: prevCandleRaw.close,
                    volume: prevCandleRaw.volume,
                  }
                : undefined,
              pullbackPts: pullbackMagnitude,
              vol20avg,
              triggerSpreadRatio,
            };
            freshResult = evaluateFreshCandle(freshInput);
            freshTag = `  candle_quality=${freshResult.confidence}(${freshResult.score})`;
            if (freshResult.score !== 0) {
              process.stdout.write(
                `\x1b[2m[${symbol}] entry_candle: ${freshResult.reason}\x1b[0m\n`,
              );
            }
          }
        } catch {
          // no bloquear si falla
        }

        // Log del peak1 quality (dim — detalle interno)
        process.stdout.write(
          `\x1b[2m[${symbol}] peak1_quality: score=${peak1Quality.score} — ${peak1Quality.reason}\x1b[0m\n`,
        );

        // ── OK box — diferenciado por mecanismo ──────────────────────────────────
        const dirArrow = direction === 'SHORT' ? '▼' : '▲';
        const isMech3 = lpsyResult?.confirmed === true;
        const isMech2 =
          !isMech3 &&
          (swing.phase === 'PEAK2_FOUND' || swing.phase === 'CONFIRMED');
        const isMech1 = !isMech3 && !isMech2;

        // ── Gate C — RSI zone exit para M1 ──────────────────────────────────────
        // M1 entra sin peak2. El mínimo de 7pts de caída no garantiza que el RSI
        // haya salido de la zona extendida. Exigir que el RSI haya cruzado el umbral
        // de zona antes de comprometer capital (SHORT < 62 | LONG > 38).
        // Zona 60-62 = límite entre "momentum alcista" y "zona neutral" (literatura RSI).
        // Si peak1=65 → 7pt drop → RSI=58 ✓. Si peak1=72 → 7pt drop → RSI=65 → ABORT.
        const RSI_ZONE_EXIT_SHORT = 62;
        const RSI_ZONE_EXIT_LONG = 38;
        if (isMech1) {
          const rsiZoneVeto =
            direction === 'SHORT'
              ? swing.currentRsi >= RSI_ZONE_EXIT_SHORT
              : swing.currentRsi <= RSI_ZONE_EXIT_LONG;
          if (rsiZoneVeto) {
            const zoneThreshold =
              direction === 'SHORT' ? RSI_ZONE_EXIT_SHORT : RSI_ZONE_EXIT_LONG;
            const zoneOp = direction === 'SHORT' ? '<' : '>';
            process.stdout.write(
              `${Y}┌─ 🚫 M1 ZONE EXIT [${direction}] ─────────────────────────┐${RST}\n` +
                `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  rsi=${swing.currentRsi.toFixed(1)} no salió zona (${zoneOp}${zoneThreshold} requerido)\n` +
                `${Y}|${RST}  ${DIM}peak1=${swing.extremum1.toFixed(1)} drop=${rsiDropFromPeak1.toFixed(1)}pts — precio puede re-extenderse${RST}\n` +
                `${Y}└────────────────────────────────────────────────────────┘${RST}\n`,
            );
            return {
              pass: false,
              tag: 'ABORT',
              reason: `M1 zone exit: rsi=${swing.currentRsi.toFixed(1)} no cruzó ${zoneOp}${zoneThreshold} — RSI en zona alta, re-extensión posible`,
            };
          }
        }

        // ── Gate A — 4h BULLISH context para M1 SHORT ────────────────────────────
        // M1 entra rápido (sin worker) — si la estructura 4h es BULLISH, el mercado
        // puede absorber distribución puntual y continuar subiendo.
        // Evidencia: -19% WR contra tendencia HTF (misma que justificó el gate en M2).
        // Solución: exigir fresh candle quality score ≥ 3 (HIGH) antes de M1 SHORT
        // cuando el 4h apunta arriba. No es veto duro — es bar más alto de confirmación.
        if (
          isMech1 &&
          direction === 'SHORT' &&
          ctx?.smcContext?.smc4h?.swingBias === 'BULLISH'
        ) {
          const minFreshScore = 3;
          const currentFreshScore = freshResult?.score ?? 0;
          if (currentFreshScore < minFreshScore) {
            process.stdout.write(
              `${Y}┌─ 🚫 M1 4H CONTEXT [SHORT] ──────────────────────────────┐${RST}\n` +
                `${Y}|${RST}  ${B}${symbol}${RST}  SHORT  4h=BULLISH → exige fresh_score≥${minFreshScore} (tiene ${currentFreshScore})\n` +
                `${Y}|${RST}  ${DIM}estructura 4h alcista absorbe distribución 15m — -19% WR sin confirmación${RST}\n` +
                `${Y}└────────────────────────────────────────────────────────┘${RST}\n`,
            );
            return {
              pass: false,
              tag: 'ABORT',
              reason: `M1 4h context: 4h BULLISH + fresh_score=${currentFreshScore} < ${minFreshScore} — bar insuficiente contra tendencia HTF`,
            };
          }
        }
        const mechLabel = isMech3
          ? 'M3 LPSY  '
          : isMech2
            ? 'M2 SWING '
            : 'M1 DIRECT';

        // Línea 2: datos específicos del mecanismo
        let okLine2: string;
        if (isMech3 && lpsyResult) {
          const m = lpsyResult.metrics;
          const obR = (ctx?.obRatio ?? 0).toFixed(2);
          okLine2 =
            `ejes ${lpsyResult.vsaAxesCount}/3:` +
            `  vol=${m.avgVolRatio.toFixed(2)}x ${lpsyResult.axes.volume ? '✓' : '✗'}` +
            `  nti=${m.avgNti.toFixed(2)} ${lpsyResult.axes.volume ? '✓' : '✗'}` +
            `  clv=${m.avgClv.toFixed(2)} ${lpsyResult.axes.result ? '✓' : '✗'}` +
            `  ob=${obR} ${lpsyResult.axes.context ? '✓' : '✗'}`;
        } else if (isMech2) {
          okLine2 = `${clvTag.trim()}${p1qTag}${volTag}${freshTag}`;
        } else {
          okLine2 = `${clvTag.trim()}${p1qTag}${freshTag}`;
        }

        // Línea 1: M2 muestra failure swing (peak1→pivot→now), M1/M3 muestran drop total
        const okLine1Rsi = isMech2
          ? `peak1=${swing.extremum1.toFixed(1)}  pivot=${swing.pivot.toFixed(1)}  rsi=${swing.currentRsi.toFixed(1)}  rsi1h=${rsiNow1h.toFixed(1)}`
          : `peak1=${swing.extremum1.toFixed(1)}  drop=${pullbackPts}pts  rsi=${swing.currentRsi.toFixed(1)}  rsi1h=${rsiNow1h.toFixed(1)}`;

        const evidenceLine = evidenceLogLine(evidenceBundle, swingConfidence);
        process.stdout.write(
          `${G}┌─ ✅ RSI ─────────────────────────────────────────────┐${RST}\n` +
            `${G}|${RST}  ${B}${mechLabel}${RST}  ${B}${symbol}${RST}  ${dirArrow} ${direction}  ${okLine1Rsi}\n` +
            `${G}|${RST}  ${DIM}${okLine2}${RST}\n` +
            `${G}|${RST}  ${DIM}${evidenceLine}${RST}\n` +
            `${G}└────────────────────────────────────────────────────────┘${RST}\n`,
        );
        const mechanismTag = isMech3 ? 'M3' : isMech2 ? 'M2' : 'M1';
        const entryCandleVolRatio =
          closedBuf.at(-1) && vol20avg > 0
            ? closedBuf.at(-1)!.volume / vol20avg
            : 1.0;

        return {
          pass: true,
          tag: 'PASS',
          reason: `rsiPattern: ${swing.phase} peak1_rsi=${swing.extremum1.toFixed(1)} pullback=${pullbackPts}pts rsi_now=${swing.currentRsi.toFixed(1)} rsi_1h=${rsiNow1h.toFixed(1)}${clvTag}${p1qTag}${volTag}${freshTag}${lpsyTag}`,
          meta: {
            swing,
            effectiveScore,
            adj: SCORE_ADJ,
            rsi_phase: swing.phase,
            vol20avg,
            entryCandleScore: freshResult?.score,
            entryCandleConfidence: freshResult?.confidence,
            mechanismTag,
            entryCandleVolRatio,
            swingConfidenceScore: swingConfidence.score,
            workerMinConfirmations:
              swingConfidence.thresholds.workerMinConfirmations,
            // M2 watchdog: RSI del lower high — si RSI sube por encima → rebote no falló
            peak2Rsi:
              isMech2 && !isNaN(swing.extremum2) ? swing.extremum2 : undefined,
          } satisfies RsiPatternMeta,
        };
      } catch (e) {
        this.logger.warn(
          `[${symbol}] RSI 1h gate error — PASS sin gate 1h: ${(e as Error).message}`,
        );
        // Si falla el fetch 1h, no bloqueamos — el pattern 15m ya validó
        process.stdout.write(
          `${G}┌─ ✅ RSI PATTERN [15m] OK (1h unavailable) ─────────┐${RST}\n` +
            `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  failure swing ${swing.phase}\n` +
            `${G}|${RST}  ${DIM}peak1=${swing.extremum1.toFixed(1)}  pullback=${pullbackPts}pts  rsiNow=${swing.currentRsi.toFixed(1)}  rsi1h=N/A${RST}\n` +
            `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: true,
          tag: 'PASS',
          reason: `rsiPattern: ${swing.phase} (rsi1h unavailable)`,
          meta: {
            swing,
            effectiveScore,
            adj: SCORE_ADJ,
            rsi_phase: swing.phase,
          } satisfies RsiPatternMeta,
        };
      }
    }

    // CONFIRMED sin gap suficiente → tratar como PEAK2_FOUND (pendiente, no abort)
    if (swing.phase === 'CONFIRMED' && !hasConfirmGap) {
      const dirArrow = direction === 'SHORT' ? '▼' : '▲';
      process.stdout.write(
        `${Y}┌─ ⏳ RSI ─────────────────────────────────────────────┐${RST}\n` +
          `${Y}|${RST}  ○ WAIT  ${B}${symbol}${RST}  ${dirArrow} ${direction}  GAP_INSUF  gap=${Math.abs(swing.currentRsi - swing.pivot).toFixed(1)}pts (min ${CONFIRM_GAP})\n` +
          `${Y}|${RST}  ${DIM}pivot=${swing.pivot.toFixed(1)}  rsi_now=${swing.currentRsi.toFixed(1)}  ${rsi1hLabel}${RST}\n` +
          `${Y}└────────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: false,
        tag: 'ABORT',
        reason: `rsiPattern: CONFIRMED sin gap — ${Math.abs(swing.currentRsi - swing.pivot).toFixed(1)}pts < ${CONFIRM_GAP}pts (posible tap de 1 vela)`,
        meta: {
          swing: swing as unknown as Record<string, unknown>,
          effectiveScore,
        },
      };
    }

    // ── M1_EARLY — entrada anticipada por Delta-RSI ──────────────────────────────
    // Condiciones: PEAK1_FOUND + live RSI drop ≥ 5pts desde peak1 + Delta-RSI < -1.0
    // RSI engine usa solo velas cerradas — aquí añadimos check con dato live.
    // Si pasa → PASS con mechanismTag M1_EARLY, TP 0.6% SL 0.7%, pressure dinámico.
    // pendingSignal sigue vivo para M2/M3 estructural posterior.
    if (swing.phase === 'PEAK1_FOUND' && !isNaN(swing.extremum1)) {
      // SHORT: 5pts suficiente (momentum ya activo al entrar)
      // LONG: 7pts requeridos cuando trough ≤ 35 — rebote más amplio = convicción real
      const EARLY_DELTA_RSI_MAX = -1.0;
      // LONG: trough < 35 permitido pero requiere 7pts de rebote (no 5)
      // Así trough=34 + 7pts rebote = RSI 41 — señal sólida
      // Trough ≥ 35 = zona neutral, no M1_EARLY — esperar M1/M2 normal
      const EARLY_LONG_TROUGH_MAX = 35;
      const EARLY_LIVE_DROP_MIN = direction === 'LONG' ? 7.0 : 5.0;
      if (direction === 'LONG' && swing.extremum1 > EARLY_LONG_TROUGH_MAX) {
        // trough demasiado alto para M1_EARLY — caer al path normal
      } else {
        try {
          const liveRsi = await this.getCurrentRsiValue(symbol);
          if (liveRsi !== null) {
            const liveDrop =
              direction === 'SHORT'
                ? swing.extremum1 - liveRsi
                : liveRsi - swing.extremum1;
            // Delta-RSI: diferencia entre RSI live actual y RSI de última vela cerrada
            const deltaRsi = liveRsi - swing.currentRsi;
            const deltaRsiDirectional =
              direction === 'SHORT' ? deltaRsi : -deltaRsi;

            if (
              liveDrop >= EARLY_LIVE_DROP_MIN &&
              deltaRsiDirectional <= EARLY_DELTA_RSI_MAX
            ) {
              const M = '\x1b[35m',
                B = '\x1b[1m',
                DIM = '\x1b[2m',
                RST = '\x1b[0m';
              process.stdout.write(
                `${M}┌─ ⚡ M1_EARLY — ENTRADA ANTICIPADA ─────────────────────────────────┐${RST}\n` +
                  `${M}|${RST}  ${B}${symbol}${RST}  ${direction === 'SHORT' ? '▼' : '▲'} ${direction}  peak1=${swing.extremum1.toFixed(1)}  live_drop=${liveDrop.toFixed(1)}pts  delta_rsi=${deltaRsiDirectional.toFixed(2)}\n` +
                  `${M}|${RST}  ${DIM}p1_score=${peak1Quality.score}  ob=${(ctx?.obRatio ?? 1).toFixed(2)}  rsi1h=${rsiNow1hEarly?.toFixed(1) ?? '?'}  TP=0.6% SL=0.7% pressure=DYNAMIC${RST}\n` +
                  `${M}└─────────────────────────────────────────────────────────────────────┘${RST}\n`,
              );
              process.stdout.write(
                `ALERT:COLIBRI:M1_EARLY sym=${symbol} dir=${direction} ` +
                  `peak1=${swing.extremum1.toFixed(1)} live_drop=${liveDrop.toFixed(1)} delta_rsi=${deltaRsiDirectional.toFixed(2)}\n`,
              );
              return {
                pass: true,
                tag: 'PASS',
                reason: `rsiPattern: M1_EARLY live_drop=${liveDrop.toFixed(1)}pts delta_rsi=${deltaRsiDirectional.toFixed(2)}`,
                meta: {
                  swing,
                  effectiveScore,
                  adj: SCORE_ADJ,
                  mechanismTag: 'M1_EARLY',
                  workerMinConfirmations: 2,
                  snapshotConfirmScore: 3,
                  entryCandleVolRatio: isNaN(peak1VolRatio)
                    ? 1.0
                    : peak1VolRatio,
                  rsi_phase: 'M1_EARLY',
                  // Datos de trigger M1_EARLY — fluyen al ENTRY_EXECUTED event
                  m1EarlyLiveDrop: parseFloat(liveDrop.toFixed(2)),
                  m1EarlyDeltaRsi: parseFloat(deltaRsiDirectional.toFixed(2)),
                  m1EarlyLiveRsi: parseFloat(liveRsi.toFixed(2)),
                  m1EarlyPeak1Rsi: parseFloat(swing.extremum1.toFixed(2)),
                } satisfies RsiPatternMeta,
              };
            }
          }
        } catch {
          // No bloquear si falla el fetch live — seguir al WAIT normal
        }
      } // cierre del else (trough check LONG)
    }

    // ── PENDING unificado — 3 sub-casos según la fase ────────────────────────────
    const dirArrow = direction === 'SHORT' ? '▼' : '▲';
    let pendingLine1: string;
    let pendingLine2: string;
    let pendingAlertDetail: string;

    if (swing.phase === 'PEAK1_FOUND') {
      const missingPts = Math.max(0, 7 - rsiDropFromPeak1);
      const dropDone = missingPts === 0;
      const freshCandle = series.find((c) => c.fresh);
      const formingClv = freshCandle ? clv(freshCandle) : null;
      const obVal = ctx?.obRatio;
      const peak1ScoreLabel = `p1_score=${peak1Quality.score}${peak1Quality.requirePeak2 ? '→req_peak2' : ''}`;
      const dropIcon = dropDone ? '✅' : '⏳';

      // Cuando el drop ya se completó: mostrar qué falta para M1/M2/M3
      const waitReason = dropDone
        ? peak1Quality.requirePeak2
          ? `drop ✅ — requiere peak2 (${peak1Quality.reason ?? 'p1_score bajo'}) → esperando M2/M3`
          : `drop ✅ — esperando pivot/bounce → M2, o LPSY → M3`
        : `drop incompleto — faltan ${missingPts.toFixed(1)}pts`;

      pendingLine1 =
        `○ WAIT  ${B}${symbol}${RST}  ${dirArrow} ${direction}  PEAK1_FOUND` +
        `  peak1=${swing.extremum1.toFixed(1)}  rsi_now=${swing.currentRsi.toFixed(1)}` +
        `  drop=${rsiDropFromPeak1.toFixed(1)}pts ${dropIcon}  ${peak1ScoreLabel}`;
      pendingLine2 = `${waitReason}    ob=${obVal?.toFixed(2) ?? '?'}  clv=${formingClv?.toFixed(2) ?? '?'}    ${rsi1hLabel}`;
      pendingAlertDetail = ` ob=${obVal?.toFixed(2) ?? 'N/A'} forming_clv=${formingClv?.toFixed(2) ?? 'N/A'} p1_score=${peak1Quality.score}${dropDone ? ' drop_done=true' : ''}`;
    } else if (
      swing.phase === 'PULLBACK_FOUND' &&
      effectiveRequirePeak2 &&
      lpsyResult !== null
    ) {
      // Sub-caso 2: M3 LPSY — entra sin peak2 si 3/3 ejes VSA confirman
      const pivotStr = !isNaN(swing.pivot) ? swing.pivot.toFixed(1) : '—';
      const p1AgeStr =
        peak1CandlesAgo !== undefined
          ? `hace ${peak1CandlesAgo}v/${((peak1CandlesAgo * 15) / 60).toFixed(1)}h`
          : '';
      pendingLine1 =
        `○ WAIT  ${B}${symbol}${RST}  ${dirArrow} ${direction}  M3_LPSY` +
        `  peak1=${swing.extremum1.toFixed(1)} (${p1AgeStr})` +
        `  pivot=${pivotStr}` +
        `  rsi_now=${swing.currentRsi.toFixed(1)}`;
      const m = lpsyResult.metrics;
      pendingLine2 =
        `lpsy ${lpsyResult.vsaAxesCount}/3 — entrada si 3/3:` +
        `  vol=${m.avgVolRatio.toFixed(2)}x ${lpsyResult.axes.volume ? '✓' : '✗'}` +
        `  nti=${m.avgNti.toFixed(2)} [eje vol]` +
        `  clv=${m.avgClv.toFixed(2)} ${lpsyResult.axes.result ? '✓' : '✗'}` +
        `  ob_avg=${obAvg.toFixed(2)} ob_sus=${obSustained}/8 ${lpsyResult.axes.context ? '✓' : '✗'}` +
        `    ${rsi1hLabel}`;
      pendingAlertDetail = ` lpsy=${lpsyResult.vsaAxesCount}/3 ${lpsyResult.reason}`;
    } else if (
      (swing.phase === 'PEAK2_FOUND' || swing.phase === 'CONFIRMED') &&
      effectiveRequireConfirmed
    ) {
      // Sub-caso 3: M2 esperando CONFIRMED — RSI debe romper pivot con ≥2pts
      const pivotStr = !isNaN(swing.pivot) ? swing.pivot.toFixed(1) : '—';
      const peak2Str = !isNaN(swing.extremum2)
        ? swing.extremum2.toFixed(1)
        : '—';
      const targetRsi = !isNaN(swing.pivot) ? swing.pivot - CONFIRM_GAP : NaN;
      const targetStr = !isNaN(targetRsi)
        ? direction === 'SHORT'
          ? `≤${targetRsi.toFixed(1)}`
          : `≥${targetRsi.toFixed(1)}`
        : '—';
      const ptsNeeded = !isNaN(targetRsi)
        ? direction === 'SHORT'
          ? Math.max(0, swing.currentRsi - targetRsi)
          : Math.max(0, targetRsi - swing.currentRsi)
        : NaN;
      const ptsStr = !isNaN(ptsNeeded)
        ? `faltan ${ptsNeeded.toFixed(1)}pts`
        : '';
      const reqReason = htf4hBullishRequireConfirmed
        ? '4h_bullish'
        : deepPullbackRequireConfirmed
          ? `pullback_profundo(${pullbackDepth.toFixed(1)}pts)`
          : peak2Quality?.requireConfirmed === true
            ? 'peak2_absorcion'
            : '?';
      pendingLine1 =
        `○ WAIT  ${B}${symbol}${RST}  ${dirArrow} ${direction}  M2_WAIT_CONFIRMED` +
        `  peak1=${swing.extremum1.toFixed(1)} → pivot=${pivotStr} → peak2=${peak2Str}` +
        `  rsi_now=${swing.currentRsi.toFixed(1)}`;
      pendingLine2 =
        `entrada en RSI ${targetStr}  ${ptsStr}` +
        `  req_confirmed: ${reqReason}` +
        `  peak2_score=${peak2Quality?.score ?? '?'}` +
        `    ${rsi1hLabel}`;
      pendingAlertDetail = ` M2_WAIT_CONFIRMED peak2=${peak2Str} pivot=${pivotStr} target=${targetStr} ${ptsStr}`;
    } else {
      // Sub-caso 4: NONE / PULLBACK sin LPSY / casos residuales
      const noPeakThr = direction === 'SHORT' ? 60 : 40;
      pendingLine1 = `○ WAIT  ${B}${symbol}${RST}  ${dirArrow} ${direction}  ${swing.phase}`;
      if (swing.phase === 'PULLBACK_FOUND') {
        const pivotStr = !isNaN(swing.pivot) ? swing.pivot.toFixed(1) : '—';
        pendingLine2 = `peak1=${swing.extremum1.toFixed(1)}  pivot=${pivotStr}  rsi_now=${swing.currentRsi.toFixed(1)}  esperando rebote → peak2    ${rsi1hLabel}`;
      } else if (swing.phase === 'PEAK2_FOUND') {
        const pivotStr = !isNaN(swing.pivot) ? swing.pivot.toFixed(1) : '—';
        const peak2Str = !isNaN(swing.extremum2)
          ? swing.extremum2.toFixed(1)
          : '—';
        pendingLine2 = `peak1=${swing.extremum1.toFixed(1)}  pivot=${pivotStr}  peak2=${peak2Str}  rsi_now=${swing.currentRsi.toFixed(1)}  esperando CONFIRMED    ${rsi1hLabel}`;
      } else {
        pendingLine2 = `sin peak ≥${noPeakThr}  rsi_now=${swing.currentRsi.toFixed(1)}    ${rsi1hLabel}`;
      }
      pendingAlertDetail = ` phase=${swing.phase} rsi_now=${swing.currentRsi.toFixed(1)}`;
    }

    process.stdout.write(
      `${Y}┌─ ⏳ RSI PATTERN ────────────────────────────────────────────────────┐${RST}\n` +
        `${Y}|${RST}  ${pendingLine1}\n` +
        `${Y}|${RST}  ${DIM}${pendingLine2}${RST}\n` +
        `${Y}└─────────────────────────────────────────────────────────────────────┘${RST}\n`,
    );
    return {
      pass: false,
      tag: 'ABORT',
      reason: `rsiPattern: ${swing.phase}${pendingAlertDetail}`,
      meta: {
        swing: swing as unknown as Record<string, unknown>,
        effectiveScore,
      },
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
                takerBuyVol: parseFloat(r[9] as string),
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

  // ─── Helpers públicos para FormingCandleWorker ────────────────────────────

  /** Vol promedio de las últimas 20 velas 15m cerradas del símbolo. */
  getVol20avg(symbol: string): number {
    const closed = (this.buffer.get(symbol) ?? []).filter((c) => !c.fresh);
    if (closed.length === 0) return 0;
    return (
      closed.slice(-20).reduce((s, c) => s + c.volume, 0) /
      Math.min(closed.length, 20)
    );
  }

  /** Persiste intento LPSY en JSONL diario — para análisis post-op de M3. */
  appendLpsyLog(
    symbol: string,
    direction: string,
    rsiDrop: number,
    peak1Rsi: number,
    result: LpsyResult,
    tradeId?: string,
  ): void {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const dayDir = path.join(PEAK2_LOG_DIR, '..', 'lpsy', date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });
      const line = {
        ts: new Date().toISOString(),
        trade_id: tradeId ?? null,
        symbol,
        direction,
        peak1_rsi: peak1Rsi,
        rsi_drop: rsiDrop,
        confirmed: result.confirmed,
        axes_count: result.vsaAxesCount,
        vol: result.metrics.avgVolRatio,
        nti: result.metrics.avgNti,
        clv: result.metrics.avgClv,
        ax_vol: result.axes.volume,
        ax_result: result.axes.result,
        ax_ctx: result.axes.context,
        reason: result.reason,
      };
      fs.appendFileSync(
        path.join(dayDir, `${symbol}.jsonl`),
        JSON.stringify(line) + '\n',
        'utf8',
      );
    } catch {
      // no bloquear el flujo de trading
    }
  }

  /** Persiste resultado de peak2 quality en JSONL diario por símbolo. */
  private appendPeak2Log(
    symbol: string,
    direction: string,
    phase: string,
    result: import('./peak2/peak2-quality.types').Peak2Result,
    tradeId?: string,
  ): void {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const dayDir = path.join(PEAK2_LOG_DIR, date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });
      const line = {
        ts: new Date().toISOString(),
        trade_id: tradeId ?? null,
        symbol,
        direction,
        phase,
        score: result.score,
        requireConfirmed: result.requireConfirmed,
        noDemand: result.conditions.noDemand.score,
        distribution: result.conditions.distributionConfirm.score,
        rsiDiv: result.conditions.rsiDivergenceDepth.score,
        reason: result.reason,
      };
      fs.appendFileSync(
        path.join(dayDir, `${symbol}.jsonl`),
        JSON.stringify(line) + '\n',
        'utf8',
      );
    } catch {
      // no bloquear el flujo de trading
    }
  }

  /**
   * Datos OHLCV de la vela 15m actualmente en formación.
   * Incluye minutesElapsed desde el inicio del slot 15m actual.
   * Fetch directo a Binance para asegurar datos frescos (no depende del buffer de 60s).
   */
  async getFreshCandleOhlcv(symbol: string): Promise<{
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    minutesElapsed: number;
  } | null> {
    return new Promise((resolve) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=2`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              const fresh = rows[rows.length - 1];
              const openTime = parseInt(fresh[0] as string);
              const minutesElapsed = (Date.now() - openTime) / 60_000;
              resolve({
                open: parseFloat(fresh[1] as string),
                high: parseFloat(fresh[2] as string),
                low: parseFloat(fresh[3] as string),
                close: parseFloat(fresh[4] as string),
                volume: parseFloat(fresh[5] as string),
                minutesElapsed,
              });
            } catch {
              resolve(null);
            }
          });
        })
        .on('error', () => resolve(null));
    });
  }

  /**
   * Últimas N velas 5m CERRADAS para el worker de ejecución.
   * Devuelve las barras [-limit-1 .. -2] de la respuesta (excluye la formándose).
   * Uso típico: limit=3 → 3 velas cerradas para CLV, volRate y patrón dry-up.
   */
  async getLastClosed5mCandles(
    symbol: string,
    limit = 3,
  ): Promise<
    { open: number; high: number; low: number; close: number; volume: number }[]
  > {
    return new Promise((resolve) => {
      // limit+1 para tener la formándose al final y descartar solo esa
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=${limit + 1}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              // Descartar la última fila (vela 5m en formación)
              const closed = rows.slice(0, -1);
              resolve(
                closed.map((r) => ({
                  open: parseFloat(r[1] as string),
                  high: parseFloat(r[2] as string),
                  low: parseFloat(r[3] as string),
                  close: parseFloat(r[4] as string),
                  volume: parseFloat(r[5] as string),
                })),
              );
            } catch {
              resolve([]);
            }
          });
        })
        .on('error', () => resolve([]));
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * OB ratio fresco — bid_vol / ask_vol del depth actual.
   * Llamado desde colibri.service.ts en evalPending para reemplazar el
   * obRatio congelado del signal original.
   * Endpoint público — no requiere API key.
   */
  /**
   * RSI 15m actual para el símbolo — usado por FormingCandleWorker para
   * calcular rsiVelocity (slope entre sus propios snapshots).
   * Usa la cache del RsiService — no genera un call extra si ya está en cache.
   */
  /**
   * RSI 15m para velocity en FormingCandleWorker.
   * Usa liveCandle=true para incluir la vela en formación — sin esto, el RSI
   * no cambia entre snapshots del worker (todos dentro de la misma vela 15m cerrada)
   * y la velocity sería siempre 0.
   * NOTA: NO usar para swing detection — la vela forming es ruidosa para el engine.
   */
  async getCurrentRsiValue(symbol: string): Promise<number | null> {
    try {
      const result = await this.rsiService.getRsiSeries({
        symbol,
        interval: '15m',
        period: RSI_PERIOD,
        limit: 20,
        liveCandle: true,
      });
      return result?.current ?? null;
    } catch {
      return null;
    }
  }

  /**
   * RSI 1h actual para el símbolo — usado por FormingCandleWorker para
   * verificar que el gate 1h no cambió durante la ventana del worker.
   * Usa velas cerradas (sin liveCandle) — el gate 1h se evalúa sobre cerradas.
   * El RsiService cachea 10min — no genera calls extra en ticks frecuentes.
   */
  async getRsi1hCurrentValue(symbol: string): Promise<number | null> {
    try {
      const result = await this.rsiService.getRsiSeries({
        symbol,
        interval: '1h',
        period: RSI_PERIOD,
        limit: 60,
      });
      return result?.current ?? null;
    } catch {
      return null;
    }
  }

  async fetchObRatio(symbol: string): Promise<number> {
    return new Promise((resolve) => {
      const url = `${BASE_FAPI}/fapi/v1/depth?symbol=${symbol}&limit=20`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const book = JSON.parse(raw) as {
                bids: [string, string][];
                asks: [string, string][];
              };
              const bidVol = book.bids.reduce(
                (s, [, q]) => s + parseFloat(q),
                0,
              );
              const askVol = book.asks.reduce(
                (s, [, q]) => s + parseFloat(q),
                0,
              );
              resolve(askVol > 0 ? bidVol / askVol : 1.0);
            } catch {
              resolve(1.0); // neutral si falla
            }
          });
        })
        .on('error', () => resolve(1.0));
    });
  }
}
