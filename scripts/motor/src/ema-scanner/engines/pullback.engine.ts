// ── Pullback Engine ───────────────────────────────────────────────────────────
// Detecta si el precio está haciendo un pullback válido al EMA 20 en tendencia.
//
// Condiciones para pullback SHORT (simétrico para LONG):
//   1. Precio dentro de EMA_TOLERANCE% del EMA 20 desde abajo
//   2. Precio NO cruzó el EMA hacia arriba en las últimas 2 velas (no es ruptura)
//   3. RSI 15m en zona [RSI_MIN, RSI_MAX] — pullback sin reversión confirmada
//   4. Volumen de las últimas 3 velas < VOL_RATIO × baseline (compradores débiles)
//
// Retorna la evaluación del pullback + bb_pct para que el activator
// use ese dato para el trigger de disparo de señal.
// ─────────────────────────────────────────────────────────────────────────────

import type { OhlcBar } from './regime.engine';

export interface PullbackInput {
  bars: OhlcBar[]; // últimas 30+ velas 15m
  ema20: number; // del TrendStateEngine
  rsi15m: number; // calculado por el servicio
  bbPct: number; // (price - bbMid) / (bbUpper - bbMid)
  vol20avg: number; // promedio de vol de las últimas 20 velas
  direction: 'SHORT' | 'LONG'; // del TrendStateEngine
}

export interface PullbackResult {
  isPullback: boolean;
  priceDistPct: number; // distancia % al EMA
  rsiInZone: boolean;
  volDeclining: boolean;
  notCrossed: boolean;
  score: number; // 0-4 (base) para uso en el score de la señal
  reason: string;
}

const EMA_TOLERANCE_PCT = 0.005; // 0.5% — zona de acercamiento al EMA
const RSI_MIN_SHORT = 50;
const RSI_MAX_SHORT = 62;
const RSI_MIN_LONG = 38;
const RSI_MAX_LONG = 50;
const VOL_PULLBACK_CANDLES = 3;
const VOL_RATIO_MAX = 0.85; // vol pullback debe ser < 85% del baseline

export function evaluatePullback(input: PullbackInput): PullbackResult {
  const { bars, ema20, rsi15m, direction, vol20avg } = input;
  const lastBar = bars[bars.length - 1];
  const currentPrice = lastBar.close;

  // 1. Distancia al EMA
  const distPct = Math.abs(currentPrice - ema20) / ema20;
  const priceInZone = distPct <= EMA_TOLERANCE_PCT;

  // 2. No cruzó el EMA en las últimas 2 velas
  let notCrossed = true;
  for (let i = Math.max(0, bars.length - 2); i < bars.length; i++) {
    const b = bars[i];
    if (direction === 'SHORT' && b.close > ema20) {
      notCrossed = false;
      break;
    }
    if (direction === 'LONG' && b.close < ema20) {
      notCrossed = false;
      break;
    }
  }

  // 3. RSI en zona de pullback
  const rsiInZone =
    direction === 'SHORT'
      ? rsi15m >= RSI_MIN_SHORT && rsi15m <= RSI_MAX_SHORT
      : rsi15m >= RSI_MIN_LONG && rsi15m <= RSI_MAX_LONG;

  // 4. Volumen declinante durante el pullback
  let volDeclining = false;
  if (vol20avg > 0 && bars.length >= VOL_PULLBACK_CANDLES) {
    const pullbackVols = bars
      .slice(-VOL_PULLBACK_CANDLES)
      .map((b: OhlcBar & { volume?: number }) => b.volume ?? 0);
    const avgPullbackVol =
      pullbackVols.reduce((s, v) => s + v, 0) / pullbackVols.length;
    volDeclining = avgPullbackVol < vol20avg * VOL_RATIO_MAX;
  }

  const isPullback = priceInZone && notCrossed && rsiInZone;

  // Score base (0-4): cada condición suma 1
  let score = 0;
  if (priceInZone) score++;
  if (notCrossed) score++;
  if (rsiInZone) score++;
  if (volDeclining) score++;

  const reason =
    `dist=${(distPct * 100).toFixed(2)}% ema=${ema20.toFixed(4)} rsi=${rsi15m.toFixed(1)}` +
    ` notCrossed=${notCrossed} volDeclining=${volDeclining}`;

  return {
    isPullback,
    priceDistPct: distPct,
    rsiInZone,
    volDeclining,
    notCrossed,
    score,
    reason,
  };
}

/**
 * Detecta vela de rechazo del EMA (condición bonus +1 score).
 * SHORT: última vela tiene mecha superior visible + cierra bajo el EMA
 * LONG:  última vela tiene mecha inferior visible + cierra sobre el EMA
 */
export function detectRejectionCandle(
  lastBar: OhlcBar & { open: number },
  ema20: number,
  direction: 'SHORT' | 'LONG',
): boolean {
  const range = lastBar.high - lastBar.low;
  if (range === 0) return false;

  if (direction === 'SHORT') {
    const upperWick = lastBar.high - Math.max(lastBar.open, lastBar.close);
    const wickRatio = upperWick / range;
    const clv = ((lastBar.close - lastBar.low) / range) * 2 - 1;
    return lastBar.close < ema20 && wickRatio > 0.3 && clv < 0;
  } else {
    const lowerWick = Math.min(lastBar.open, lastBar.close) - lastBar.low;
    const wickRatio = lowerWick / range;
    const clv = ((lastBar.close - lastBar.low) / range) * 2 - 1;
    return lastBar.close > ema20 && wickRatio > 0.3 && clv > 0;
  }
}
