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

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// Velas 15m CERRADAS a mantener (14 warm-up RSI + LOOKBACK velas de análisis)
const CLOSED_SIZE = 20;
// Cuántas velas cerradas pasadas examinar para encontrar el peak/trough
const LOOKBACK = 4;
// Refrescar buffer cada 60s (las velas 15m cambian lento)
const REFRESH_MS = 60_000;
const RSI_PERIOD = 14;

// Stale adverso: si el precio se movió >1% EN CONTRA de la dirección desde signalPrice
// (SHORT: precio subió >1% desde señal → SL ya comprometido)
// (LONG:  precio bajó  >1% desde señal → SL ya comprometido)
const STALE_ADVERSE_PCT = 0.005; // 0.5% — precio rompió el nivel BB original → tesis inválida
// Stale favorable: si el precio se movió demasiado A FAVOR desde el PRIMER toque BB
// → ya no estamos en la zona de la banda, el setup original caducó
// SHORT: margen amplio (precio baja gradual, TP tiene recorrido)
// LONG:  margen estricto (rebote del piso es rápido, TP es chico ~1%)
const STALE_FAVORABLE_PCT_SHORT = 0.015; // 1.5%
const STALE_FAVORABLE_PCT_LONG = 0.007; // 0.7%

// Caída mínima desde el peak para confirmar agotamiento real (3pts = ruido, 5pts = giro real)
const MIN_RSI_DECLINE = 5;

// Score que suma/resta al score del filtro per-símbolo
const SCORE_ADJ = 2;

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface RsiCandle {
  close: number; // precio de cierre de esta vela 15m
  rsi: number; // RSI(14) Wilder computado hasta esta vela
  fresh: boolean; // true = vela aún formando (no cerrada)
}

interface PatternResult {
  signal: 'confirms' | 'contradicts' | 'neutral';
  peakRsi: number;
  peakClose: number; // precio cuando RSI fue máximo
  troughRsi: number;
  troughClose: number; // precio cuando RSI fue mínimo
  currentRsi: number;
  currentClose: number;
  priceMoveFromRef: number; // % movido desde peak (SHORT) o trough (LONG)
}

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class RsiPatternFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'RsiPattern15m';
  private readonly logger = new Logger(RsiPatternFilter.name);

  // symbol → series de velas con RSI (cerradas + 1 fresca al final)
  private buffer = new Map<string, RsiCandle[]>();
  // symbol → ATR(14) como % del precio — calibra umbrales por volatilidad del par
  private atrPctBySymbol = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    // Pre-warm buffer para todos los símbolos configurados — evita latencia en la primera señal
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

    // Necesitamos al menos LOOKBACK+2 velas computadas (peak + prev + current)
    if (series.length < LOOKBACK + 2) {
      this.logger.warn(
        `[${symbol}] Buffer insuficiente (${series.length} velas) — PASS sin filtro`,
      );
      return { pass: true, tag: 'PASS', reason: 'buffer_insuficiente' };
    }

    const atrFactor = this.getAtrFactor(symbol);
    const minRsiDecline = MIN_RSI_DECLINE * atrFactor;
    const pattern = this.detectPattern(
      direction,
      series,
      ctx?.score,
      minRsiDecline,
    );
    return this.buildResult(symbol, direction, pattern, ctx, atrFactor);
  }

  // ─── Detección de patrón peaked+declining / troughed+rising ─────────────

  private detectPattern(
    direction: 'SHORT' | 'LONG',
    series: RsiCandle[],
    score?: number,
    minRsiDeclineOverride?: number,
  ): PatternResult {
    const minDecline = minRsiDeclineOverride ?? MIN_RSI_DECLINE;
    // La serie tiene velas cerradas + 1 fresca al final
    // Para el peak solo usamos las velas CERRADAS dentro de la ventana lookback
    const closed = series.filter((c) => !c.fresh);
    const fresh = series[series.length - 1]; // la vela fresca (o la última cerrada)

    // Ventana de análisis: últimas LOOKBACK velas cerradas (excluye la más reciente cerrada)
    const prevClosed = closed[closed.length - 1]; // última vela cerrada = referencia "actual"
    const window = closed.slice(-(LOOKBACK + 1), -1); // LOOKBACK velas de historia

    // Usamos solo velas CERRADAS para current — la fresca es ruidosa (RSI oscila intra-vela)
    const currentRsi = prevClosed.rsi;
    const currentClose = prevClosed.close;
    void fresh; // retenida en buffer para stale adverso pero no usada en detección

    // Peak/trough en la ventana histórica de cerradas
    let peakRsi = -Infinity;
    let peakClose = currentClose;
    let troughRsi = Infinity;
    let troughClose = currentClose;

    for (const c of window) {
      if (c.rsi > peakRsi) {
        peakRsi = c.rsi;
        peakClose = c.close;
      }
      if (c.rsi < troughRsi) {
        troughRsi = c.rsi;
        troughClose = c.close;
      }
    }
    // priceMoveFromRef: solo informativo — desde peak para SHORT, desde trough para LONG
    const priceMoveFromRef =
      direction === 'SHORT'
        ? (peakClose - currentClose) / peakClose
        : (currentClose - troughClose) / troughClose;

    let signal: PatternResult['signal'] = 'neutral';

    // prevInWindow: la vela justo antes del current (último del window)
    const prevInWindow = window[window.length - 1];

    if (direction === 'SHORT') {
      const peaked = peakRsi >= 65;
      // declining: última cerrada bajó respecto a la anterior Y está bajo el peak
      const declining =
        prevInWindow !== undefined &&
        currentRsi < prevInWindow.rsi &&
        peakRsi - currentRsi >= minDecline;

      if (peaked && declining) {
        signal = 'confirms';
      } else if (
        currentRsi > peakRsi ||
        (prevInWindow !== undefined &&
          currentRsi >= prevInWindow.rsi &&
          currentRsi > 65)
      ) {
        signal = 'contradicts';
      }
    }

    if (direction === 'LONG') {
      const troughThreshold =
        (score ?? 0) >= 8 ? 50 : (score ?? 0) >= 5 ? 47 : 45;
      const troughed = troughRsi <= troughThreshold;
      const rising =
        prevInWindow !== undefined &&
        currentRsi > prevInWindow.rsi &&
        currentRsi - troughRsi >= minDecline;

      if (troughed && rising) {
        signal = 'confirms';
      } else if (
        currentRsi < troughRsi ||
        (prevInWindow !== undefined &&
          currentRsi <= prevInWindow.rsi &&
          currentRsi < 35)
      ) {
        signal = 'contradicts';
      }
    }

    return {
      signal,
      peakRsi,
      peakClose,
      troughRsi,
      troughClose,
      currentRsi,
      currentClose,
      priceMoveFromRef,
    };
  }

  // ─── Construcción del resultado con log visual ────────────────────────────

  private buildResult(
    symbol: string,
    direction: string,
    p: PatternResult,
    ctx?: EntryFilterContext,
    atrFactor = 1.0,
  ): EntryFilterResult {
    // Umbrales dinámicos calibrados por volatilidad del par (ATR% relativo a SOL)
    const adversePct = STALE_ADVERSE_PCT * atrFactor;
    const staleFavorablePct =
      (direction === 'SHORT'
        ? STALE_FAVORABLE_PCT_SHORT
        : STALE_FAVORABLE_PCT_LONG) * atrFactor;
    const G = '\x1b[32m',
      Y = '\x1b[33m',
      R = '\x1b[31m',
      B = '\x1b[1m',
      DIM = '\x1b[2m',
      RST = '\x1b[0m';

    const refLabel =
      direction === 'SHORT'
        ? `peak=${p.peakRsi.toFixed(1)}@${p.peakClose.toFixed(4)}`
        : `trough=${p.troughRsi.toFixed(1)}@${p.troughClose.toFixed(4)}`;
    const movePct = (p.priceMoveFromRef * 100).toFixed(2);

    // Para LONG: mostrar cuánto cayó el RSI desde el pico y qué threshold necesita
    const troughThresholdVal =
      direction === 'LONG'
        ? (ctx?.score ?? 0) >= 8
          ? 50
          : (ctx?.score ?? 0) >= 5
            ? 47
            : 45
        : null;
    const declineFromPeak = +(p.peakRsi - p.troughRsi).toFixed(1);
    const longExtra =
      direction === 'LONG'
        ? `  peak=${p.peakRsi.toFixed(1)}  decline=${declineFromPeak}pts  needsTrough≤${troughThresholdVal}`
        : '';
    const adj =
      p.signal === 'confirms'
        ? +SCORE_ADJ
        : p.signal === 'contradicts'
          ? -SCORE_ADJ
          : 0;

    // Veto adverso: precio se movió >1% EN CONTRA desde la señal BB+SMC → SL comprometido
    if (ctx?.signalPrice) {
      const sp = ctx.signalPrice as number;
      const adverseMove =
        direction === 'SHORT'
          ? (p.currentClose - sp) / sp
          : (sp - p.currentClose) / sp;
      if (adverseMove > adversePct) {
        const adverseMovePct = (adverseMove * 100).toFixed(2);
        process.stdout.write(
          `${Y}┌─ ⏱ RSI PATTERN STALE ADVERSO ──────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  precio movió ${adverseMovePct}% en contra — SL comprometido\n` +
            `${Y}|${RST}  ${DIM}signalPrice=${ctx.signalPrice.toFixed(4)}  now=${p.currentClose.toFixed(4)}  rsiNow=${p.currentRsi.toFixed(1)}  threshold=${(adversePct * 100).toFixed(1)}%${RST}\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: stale adverso — precio subió ${adverseMovePct}% > ${(adversePct * 100).toFixed(1)}% desde señal (SL inviable)`,
          meta: { ...p, adverseMove, adj },
        };
      }
    }

    // Veto favorable: precio se movió >1.5% A FAVOR desde el PRIMER toque de BB
    // → ya no estamos en la zona de la banda, el setup original caducó
    if (ctx?.originalSignalPrice) {
      const osp = ctx.originalSignalPrice as number;
      const favorableMove =
        direction === 'SHORT'
          ? (osp - p.currentClose) / osp
          : (p.currentClose - osp) / osp;
      if (favorableMove > staleFavorablePct) {
        const favorableMovePct = (favorableMove * 100).toFixed(2);
        process.stdout.write(
          `${Y}┌─ ⏱ RSI PATTERN STALE FAVORABLE ────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  precio derivó ${favorableMovePct}% desde toque BB — fuera de zona\n` +
            `${Y}|${RST}  ${DIM}originalSignal=${osp.toFixed(4)}  now=${p.currentClose.toFixed(4)}  rsiNow=${p.currentRsi.toFixed(1)}  threshold=${(staleFavorablePct * 100).toFixed(1)}%${RST}\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: stale favorable — precio derivó ${favorableMovePct}% > ${(staleFavorablePct * 100).toFixed(1)}% desde BB original (setup caducado)`,
          meta: { ...p, favorableMove, adj },
        };
      }
    }

    // Modo SCORE: ajustar score per-símbolo y verificar threshold
    if (ctx?.score !== undefined && ctx.threshold !== undefined) {
      const effectiveScore = ctx.score + adj;

      // contradicts → SIEMPRE pending — RSI acelerando nunca entra sin importar el score
      if (p.signal === 'contradicts') {
        process.stdout.write(
          `${R}┌─ ⚡ RSI PATTERN [15m] ABORT ────────────────────────┐${RST}\n` +
            `${R}|${RST}  ${B}${symbol}${RST}  ${direction}  ${direction === 'SHORT' ? 'RSI aún acelerando — no agotado' : 'RSI aún cayendo — no hizo piso'}\n` +
            `${R}|${RST}  ${DIM}rsiNow=${p.currentRsi.toFixed(1)}  ${refLabel}  move=${movePct}%${longExtra}${RST}\n` +
            `${R}|${RST}  ${DIM}score efectivo ${effectiveScore} — esperando giro${RST}\n` +
            `${R}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern[15m]: acelerando — esperando giro (rsi=${p.currentRsi.toFixed(1)} ${refLabel}${longExtra})`,
          meta: { ...p, effectiveScore },
        };
      }

      // neutral → pending: no entra hasta que RSI tome rumbo claro
      if (p.signal === 'neutral') {
        process.stdout.write(
          `${Y}┌─ ⏳ RSI PATTERN [15m] PENDING ──────────────────────┐${RST}\n` +
            `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  ${direction === 'SHORT' ? 'sin peak claro — esperando agotamiento' : 'sin trough claro — esperando piso'}\n` +
            `${Y}|${RST}  ${DIM}rsiNow=${p.currentRsi.toFixed(1)}  ${refLabel}  move=${movePct}%${longExtra}${RST}\n` +
            `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern[15m]: neutral — sin ${direction === 'SHORT' ? 'peak' : 'trough'} claro (rsi=${p.currentRsi.toFixed(1)}${longExtra})`,
          meta: { ...p, effectiveScore, adj },
        };
      }

      const signalColor = p.signal === 'confirms' ? G : R;
      const signalLabel =
        p.signal === 'confirms'
          ? direction === 'SHORT'
            ? 'agotado ✓'
            : 'piso confirmado ✓'
          : 'acelerando';
      process.stdout.write(
        `${G}┌─ ✅ RSI PATTERN [15m] OK ───────────────────────────┐${RST}\n` +
          `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  ${signalColor}${signalLabel}${RST}\n` +
          `${G}|${RST}  ${DIM}rsiNow=${p.currentRsi.toFixed(1)}  ${refLabel}  adj=${adj >= 0 ? '+' : ''}${adj}  move=${movePct}%${longExtra}${RST}\n` +
          `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: true,
        tag: 'PASS',
        reason: `rsiPattern[15m]: ${p.signal} efectivo=${effectiveScore} (rsi=${p.currentRsi.toFixed(1)} ${refLabel} move=${movePct}%${longExtra})`,
        meta: { ...p, effectiveScore, adj },
      };
    }

    // Sin contexto de score — neutral también queda en pending
    if (p.signal === 'neutral') {
      process.stdout.write(
        `${Y}┌─ ⏳ RSI PATTERN [15m] PENDING ──────────────────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  ${direction === 'SHORT' ? 'sin peak claro — esperando agotamiento' : 'sin trough claro — esperando piso'}\n` +
          `${Y}|${RST}  ${DIM}rsiNow=${p.currentRsi.toFixed(1)}  ${refLabel}  move=${movePct}%${longExtra}${RST}\n` +
          `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: false,
        tag: 'ABORT',
        reason: `rsiPattern[15m]: neutral — sin ${direction === 'SHORT' ? 'peak' : 'trough'} claro (rsi=${p.currentRsi.toFixed(1)}${longExtra})`,
        meta: { ...p, adj },
      };
    }

    const signalColor = p.signal === 'confirms' ? G : R;
    const signalLabel =
      p.signal === 'confirms'
        ? direction === 'SHORT'
          ? 'agotado ✓'
          : 'piso confirmado ✓'
        : 'acelerando';
    process.stdout.write(
      `${G}┌─ 🔍 RSI PATTERN ────────────────────────────────────┐${RST}\n` +
        `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  ${signalColor}${signalLabel}${RST}\n` +
        `${G}|${RST}  ${DIM}rsiNow=${p.currentRsi.toFixed(1)}  ${refLabel}  move=${movePct}%${RST}\n` +
        `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
    );
    return {
      pass: true,
      tag: 'PASS',
      reason: `rsiPattern: ${p.signal} (rsi=${p.currentRsi.toFixed(1)} ${refLabel} move=${movePct}%)`,
      meta: { ...p, adj },
    };
  }

  // ─── Check acelerador 5m ─────────────────────────────────────────────────
  // Camino A: 3 velas CERRADAS consecutivas bajando (c1 < c2 < c3)
  // Camino B: 2 velas CERRADAS + vela FRESCA >2pts abajo de la última cerrada
  //           → entrada anticipada antes del cierre de la vela actual
  // Requiere que el 15m peak ≥65 ya esté confirmado (lo valida el caller).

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

    // índices: length-1 = fresca, length-2 = última cerrada, etc.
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

    // continuationVolRatio: mide si las velas de CONTINUACIÓN tienen participación real
    // Excluye c3 (vela de giro/capitulación) que siempre tiene volumen alto y distorsiona
    // Solo c2 + c1 para Path A | c1 + fresh para Path B
    // Baseline: 10 velas cerradas anteriores a la secuencia completa
    const n = klines.length;
    const baselineVols = klines.slice(n - 14, n - 4).map((k) => k.volume);
    const avgBaselineVol =
      baselineVols.reduce((a, b) => a + b, 0) / (baselineVols.length || 1);
    const continuationVols = pathA
      ? [klines[n - 3].volume, klines[n - 2].volume] // c2 + c1
      : [klines[n - 2].volume, klines[n - 1].volume]; // c1 + fresh
    const avgContinuationVol = continuationVols.reduce((a, b) => a + b, 0) / 2;
    const volRatio =
      avgBaselineVol > 0
        ? +(avgContinuationVol / avgBaselineVol).toFixed(2)
        : 0;

    // bbPct5m: posición del último cierre cerrado dentro de la BB de 20 períodos
    // 0 = banda inferior, 1 = banda superior — LONG quiere cercano a 0, SHORT cercano a 1
    const bbCloses = closes.slice(-20);
    const bbMid = bbCloses.reduce((a, b) => a + b, 0) / bbCloses.length;
    const bbStd = Math.sqrt(
      bbCloses.reduce((s, v) => s + (v - bbMid) ** 2, 0) / bbCloses.length,
    );
    const bbUpper = bbMid + 2 * bbStd;
    const bbLower = bbMid - 2 * bbStd;
    const lastClose = closes[closes.length - 2]; // última cerrada (no la fresca)
    const bbPct5m =
      bbStd > 0
        ? +Math.max(
            0,
            Math.min(1, (lastClose - bbLower) / (bbUpper - bbLower)),
          ).toFixed(2)
        : 0.5;

    // Umbral de volumen: la secuencia de reversión debe tener participación real
    // Path A (3 cerradas): > 0.4 — señal ya confirmada, barra más baja
    // Path B (fresca):     > 0.6 — señal menos confirmada, exige más volumen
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
              resolve(+rsiSeries[rsiSeries.length - 2].toFixed(1)); // última cerrada
            } catch {
              resolve(50); // fallback neutral si falla
            }
          });
        })
        .on('error', () => resolve(50));
    });
  }

  // ─── Precio actual del buffer ────────────────────────────────────────────
  // Retorna el último close CERRADO del buffer 15m — usado por evalPending
  // para actualizar runningExtreme (HH/LL dinámico para stale adverso).
  getCurrentClose(symbol: string): number | null {
    const series = this.buffer.get(symbol);
    if (!series || series.length < 2) return null;
    // La última vela es fresca (formando) — tomamos la penúltima (última cerrada)
    const closed = series.filter((c) => !c.fresh);
    return closed.length > 0 ? closed[closed.length - 1].close : null;
  }

  /** Posición del precio actual dentro de las BB de 20 períodos (0=lower, 1=upper).
   *  Usa la vela fresca (en formación) — refleja el precio actual en tiempo real. */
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
    const lastClose = closes[closes.length - 1]; // vela fresca — precio actual
    return +Math.max(
      0,
      Math.min(1, (lastClose - lower) / (upper - lower)),
    ).toFixed(3);
  }

  // ─── ATR% dinámico por símbolo ────────────────────────────────────────────

  /**
   * Factor de escala relativo a SOL (referencia base).
   * NEAR ~doble de volátil que SOL → factor ≈ 1.8 → umbrales más amplios.
   * Clampeado a [0.5, 2.0] para evitar extremos en símbolos exóticos.
   */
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
    // Seed: SMA de los primeros RSI_PERIOD TRs
    let atr = trs.slice(0, RSI_PERIOD).reduce((a, b) => a + b, 0) / RSI_PERIOD;
    // Wilder smoothing para el resto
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
        `[${symbol}] Error refrescando buffer RSI 15m: ${(err as Error).message}`,
      );
    }
  }

  // ─── Fetch + cómputo RSI integrado ───────────────────────────────────────

  /**
   * Fetea CLOSED_SIZE+1 velas 15m.
   * Las primeras CLOSED_SIZE-LOOKBACK son warm-up puro (no se exponen).
   * Las últimas LOOKBACK+1 cerradas + 1 fresca forman la serie útil.
   * El RSI de cada vela se computa con Wilder usando todas las anteriores como base.
   */
  private fetchCandles(symbol: string): Promise<RsiCandle[]> {
    // Pedimos CLOSED_SIZE+1: los primeros son warm-up, el último es la vela fresca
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
              const ohlc = rows.map((r) => ({
                high: parseFloat(r[2] as string),
                low: parseFloat(r[3] as string),
                close: parseFloat(r[4] as string),
              }));
              const closes = ohlc.map((r) => r.close);

              // ATR% — calibra umbrales dinámicos por símbolo
              this.atrPctBySymbol.set(symbol, this.computeAtrPct(ohlc));

              // Computar RSI Wilder rolling para todas las posiciones
              const rsiValues = this.computeRsiSeries(closes);

              // Construir serie de RsiCandle — guardamos solo las últimas LOOKBACK+2
              // (LOOKBACK de historia + prevClosed + fresca)
              const keepFrom = Math.max(0, rows.length - (LOOKBACK + 2));
              const result: RsiCandle[] = [];
              for (let i = keepFrom; i < rows.length; i++) {
                result.push({
                  close: closes[i],
                  rsi: rsiValues[i] ?? 50,
                  fresh: i === rows.length - 1, // la última es la vela formando
                });
              }
              resolve(result);
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        })
        .on('error', reject);
    });
  }

  /**
   * RSI Wilder rolling sobre el array completo de closes.
   * Retorna un array de igual longitud donde rsiValues[i] es el RSI usando
   * todos los closes hasta el índice i (inclusive).
   * Los primeros RSI_PERIOD valores retornan 50 (warm-up insuficiente).
   */
  private computeRsiSeries(closes: number[]): number[] {
    const result = new Array<number>(closes.length).fill(50);
    if (closes.length < RSI_PERIOD + 1) return result;

    // Seed inicial (SMA de los primeros RSI_PERIOD cambios)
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

    // Wilder rolling desde RSI_PERIOD+1 en adelante
    for (let i = RSI_PERIOD + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (RSI_PERIOD - 1) + Math.max(d, 0)) / RSI_PERIOD;
      al = (al * (RSI_PERIOD - 1) + Math.max(-d, 0)) / RSI_PERIOD;
      result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }

    return result;
  }
}
