/**
 * framework/model/market-mood.ts
 *
 * Market Mood Gate — detecta si el mercado está en estado NOISY, NEUTRAL o CLEAN
 * al momento exacto de una señal 15m.
 *
 * FUNDAMENTO:
 *   - CI (Choppiness Index, Dreiss 1992): mide nivel de ruido. CI alto = choppy.
 *   - CI delta: la DIRECCIÓN del CI importa tanto como el nivel. CI subiendo rápido
 *     = mercado entrando en ruido. CI bajando = ruido disipándose.
 *   - ADX (Wilder 1978): mide fuerza de tendencia. ADX subiendo = tendencia ganando
 *     fuerza. ADX bajando mientras CI sube = doble confirmación de régimen ruidoso.
 *
 * VALIDACIÓN (h48, SOLUSDT, OOS 2025-06→2026-06):
 *   CI subiendo (+6pp en 1h): WR% 82.6% (101 trades OOS)
 *   CI estable:               WR% 91.4%
 *   CI bajando (-6pp en 1h):  WR% 100.0%
 *   Diferencia BAJANDO vs SUBIENDO: +17.4pp
 *
 *   ADX subiendo (+1.5pp en 1h): WR% 100.0%
 *   ADX estable:                 WR% 93.9%
 *   ADX bajando (-1.5pp en 1h):  WR% 86.2%
 *   Diferencia: -13.8pp (ADX bajando = tendencia perdiendo fuerza = peor outcome)
 *
 * USO:
 *   const mood15m = buildMarketMood15m(bars15m);
 *   const { mood, ciDelta, adxDelta, ciNow, adxNow } = mood15m[i];
 *   if (mood === 'NOISY') continue; // veto
 */

import type { Candle } from '../indicators/index';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type MarketMoodLabel = 'NOISY' | 'NEUTRAL' | 'CLEAN';

export interface MarketMoodBar {
  ciNow:    number;
  ciDelta:  number;  // ci[i] - ci[i - deltaBars]
  adxNow:   number;
  adxDelta: number;  // adx[i] - adx[i - deltaBars]
  er:       number;  // Kaufman Efficiency Ratio [0..1]: 1=tendencia pura, 0=ruido puro
  mood:     MarketMoodLabel;
}

export interface MarketMoodConfig {
  ciPeriod:         number;  // default 14
  adxPeriod:        number;  // default 14
  deltaBars:        number;  // velas de lookback para delta, default 4 (= 1h en 15m)
  noisyCiDelta:     number;  // CI delta mínimo para NOISY, default +6
  noisyAdxDelta:    number;  // ADX delta máximo (negativo) para confirmar NOISY, default -1.5
  cleanCiDelta:     number;  // CI delta máximo (negativo) para CLEAN, default -6
  cleanAdxDelta:    number;  // ADX delta mínimo para confirmar CLEAN, default +1.5
}

export const DEFAULT_MOOD_CONFIG: MarketMoodConfig = {
  ciPeriod:      14,
  adxPeriod:     14,
  deltaBars:     4,
  noisyCiDelta:  +6,
  noisyAdxDelta: -1.5,
  cleanCiDelta:  -6,
  cleanAdxDelta: +1.5,
};

// ─── CI ───────────────────────────────────────────────────────────────────────

function calcCI(bars: Candle[], period: number): number[] {
  const out = new Array<number>(bars.length).fill(50);
  for (let i = period - 1; i < bars.length; i++) {
    let trSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const pv = j === 0 ? bars[j].c : bars[j - 1].c;
      trSum += Math.max(
        bars[j].h - bars[j].l,
        Math.abs(bars[j].h - pv),
        Math.abs(bars[j].l - pv),
      );
    }
    const slice = bars.slice(i - period + 1, i + 1);
    const rng = Math.max(...slice.map(b => b.h)) - Math.min(...slice.map(b => b.l));
    out[i] = rng > 0
      ? Math.max(0, Math.min(100, (100 * Math.log10(trSum / rng)) / Math.log10(period)))
      : 50;
  }
  return out;
}

// ─── ADX ──────────────────────────────────────────────────────────────────────

function calcADX(bars: Candle[], period: number): number[] {
  const n      = bars.length;
  const out    = new Array<number>(n).fill(15);
  if (n < period * 2 + 2) return out;

  const tr  = bars.map((b, i) => i === 0 ? b.h - b.l
    : Math.max(b.h - b.l, Math.abs(b.h - bars[i-1].c), Math.abs(b.l - bars[i-1].c)));
  const dmP = bars.map((b, i) => {
    if (i === 0) return 0;
    const u = b.h - bars[i-1].h, d = bars[i-1].l - b.l;
    return u > d && u > 0 ? u : 0;
  });
  const dmM = bars.map((b, i) => {
    if (i === 0) return 0;
    const u = b.h - bars[i-1].h, d = bars[i-1].l - b.l;
    return d > u && d > 0 ? d : 0;
  });

  let a14 = tr.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let p14 = dmP.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let m14 = dmM.slice(1, period + 1).reduce((s, v) => s + v, 0);
  const dx: number[] = [];

  for (let i = period + 1; i < n; i++) {
    a14 = a14 - a14 / period + tr[i];
    p14 = p14 - p14 / period + dmP[i];
    m14 = m14 - m14 / period + dmM[i];
    const dp = a14 > 0 ? (p14 / a14) * 100 : 0;
    const dm = a14 > 0 ? (m14 / a14) * 100 : 0;
    const s  = dp + dm;
    const d  = s > 0 ? (Math.abs(dp - dm) / s) * 100 : 0;
    dx.push(d);
    if (dx.length < period) {
      // warmup
    } else if (dx.length === period) {
      out[i] = dx.reduce((s, v) => s + v, 0) / period;
    } else {
      out[i] = (out[i - 1] * (period - 1) + d) / period;
    }
  }
  return out;
}

// ─── Efficiency Ratio (Kaufman 1995) ─────────────────────────────────────────
// ER = |Close[i] - Close[i-n]| / Σ|Close[j] - Close[j-1]|
// Rango [0..1]: 1 = tendencia pura, 0 = ruido puro / zigzag
// Umbrales Fibonacci: >0.618 trending | <0.382 choppy

function calcER(bars: Candle[], period: number): number[] {
  const out = new Array<number>(bars.length).fill(0.5);
  for (let i = period; i < bars.length; i++) {
    const netMove = Math.abs(bars[i].c - bars[i - period].c);
    let totalPath = 0;
    for (let j = i - period + 1; j <= i; j++) {
      totalPath += Math.abs(bars[j].c - bars[j - 1].c);
    }
    out[i] = totalPath > 0 ? Math.min(1, netMove / totalPath) : 0.5;
  }
  return out;
}

// ─── Clasificador ─────────────────────────────────────────────────────────────

function classifyMood(
  ciDelta:  number,
  adxDelta: number,
  cfg:      MarketMoodConfig,
): MarketMoodLabel {
  // NOISY: CI subiendo rápido. Si además ADX cae = doble confirmación.
  // Se clasifica NOISY con solo CI subiendo (condición principal).
  // ADX bajando simultáneo lo confirma pero no es requisito.
  if (ciDelta >= cfg.noisyCiDelta) return 'NOISY';

  // CLEAN: CI bajando (ruido disipándose). ADX subiendo lo confirma.
  if (ciDelta <= cfg.cleanCiDelta && adxDelta >= cfg.cleanAdxDelta) return 'CLEAN';
  if (ciDelta <= cfg.cleanCiDelta) return 'CLEAN'; // CI bajando solo también es CLEAN

  return 'NEUTRAL';
}

// ─── API pública ──────────────────────────────────────────────────────────────

// buildMarketMood es genérica — funciona en cualquier timeframe (15m, 1h, 4h).
// buildMarketMood15m es un alias semántico para claridad en los tests.
export function buildMarketMood(
  bars: Candle[],
  cfg: MarketMoodConfig = DEFAULT_MOOD_CONFIG,
): MarketMoodBar[] {
  const ci  = calcCI(bars, cfg.ciPeriod);
  const adx = calcADX(bars, cfg.adxPeriod);
  const er  = calcER(bars, cfg.ciPeriod);
  const warmup = Math.max(cfg.ciPeriod, cfg.adxPeriod) + cfg.deltaBars;

  return bars.map((_, i) => {
    if (i < warmup) {
      return { ciNow: ci[i], ciDelta: 0, adxNow: adx[i], adxDelta: 0, er: er[i], mood: 'NEUTRAL' };
    }
    const ciDelta  = ci[i]  - ci[i  - cfg.deltaBars];
    const adxDelta = adx[i] - adx[i - cfg.deltaBars];
    return {
      ciNow:  ci[i],
      ciDelta,
      adxNow: adx[i],
      adxDelta,
      er:     er[i],
      mood: classifyMood(ciDelta, adxDelta, cfg),
    };
  });
}

export const buildMarketMood15m = buildMarketMood;
