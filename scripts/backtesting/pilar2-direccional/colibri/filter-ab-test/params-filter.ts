/**
 * params-filter.ts — Motor de scoring basado en params JSON.
 *
 * Módulo compartido entre ab-test.ts y populate.ts.
 * Recibe una señal + un params object → devuelve FilterResult idéntico
 * al que produce el filter de producción (sol.filter.ts, avax.filter.ts, etc.)
 *
 * Para agregar un símbolo nuevo: agregar su params JSON, definir sus tipos
 * y agregar su scoreShort/scoreLong + case en applyParamsFilter().
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ColibriSignal, FilterResult } from '../../../../motor/src/colibri/colibri.config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Tipos SOL ────────────────────────────────────────────────────────────────

export interface VolParams {
  optimal_min: number; optimal_max: number; optimal_score: number;
  low_max: number;     low_score: number;
  moderate_max: number; moderate_score: number;
  high_score: number;
}

export interface SolShortParams {
  vetos: { hour_gte_21: boolean; btc_bearish_hour_lt_6: boolean };
  vol: VolParams;
  mecha: { clean_max: number; clean_score: number; moderate_max: number; moderate_score: number; spike_score: number };
  hour: { asian_late_min: number; asian_late_max: number; asian_late_score: number; eu_us_min: number; eu_us_max: number; eu_us_score: number; other_score: number };
  btc_bias: { bearish_score: number; neutral_score: number };
  rsi: { optimal_min: number; optimal_max: number; optimal_score: number; weak_min: number; weak_max: number; weak_score: number };
  threshold_media: number; threshold_alta: number;
}

export interface SolLongParams {
  vetos: { hours_7_8: boolean; btc_neutral: boolean; btc_bearish?: boolean };
  vol: VolParams;
  mecha: { optimal_min: number; optimal_max: number; optimal_score: number; low_max: number; low_score: number; high_max: number; high_score: number; extreme_score: number };
  hour: { excellent: number[]; excellent_score: number; good: number[]; good_score: number; weak: number[]; weak_score: number; other_score: number };
  btc_bias: { bullish_score: number; bearish_score: number };
  rsi: { momentum_min: number; momentum_max: number; momentum_score: number; optimal_min: number; optimal_max: number; optimal_score: number; oversold_min: number; oversold_max: number; oversold_score: number; extreme_score: number };
  threshold_media: number; threshold_alta: number;
}

export interface SolParams {
  short: SolShortParams;
  long:  SolLongParams;
}

// ─── Tipos AVAX ───────────────────────────────────────────────────────────────

export interface AvaxShortParams {
  vetos: { mecha_gte_60: boolean };
  vol: { strong_min: number; strong_score: number; good_min: number; good_score: number; moderate_min: number; moderate_score: number; low_score: number };
  mecha: { clean_max: number; clean_score: number; moderate_max: number; moderate_score: number; spike_score: number };
  hour: { optimal_min: number; optimal_max: number; optimal_score: number; other_score: number };
  btc_bias: { bearish_score: number; other_score: number };
  rsi: { zone_min: number; zone_max: number; zone_score: number; other_score: number };
  threshold_media: number; threshold_alta: number;
}

export interface AvaxLongParams {
  vetos: { btc_bearish?: boolean; btc_neutral?: boolean };
  vol: { premium_min: number; premium_score: number; moderate_min: number; moderate_score: number; low_min: number; low_score: number; very_low_score: number };
  mecha: { clean_max: number; clean_score: number; moderate_max: number; moderate_score: number; spike_max: number; spike_score: number; extreme_score: number };
  hour: { excellent: number[]; excellent_score: number; weak_min: number; weak_max: number; weak_score: number; eu_min: number; eu_max: number; eu_score: number; other_score: number };
  btc_bias: { bullish_score: number; bearish_score: number; neutral_score: number };
  rsi: { premium_min: number; premium_max: number; premium_score: number; optimal_min: number; optimal_max: number; optimal_score: number; extreme_max: number; extreme_score: number; other_score: number };
  threshold_media: number; threshold_alta: number;
}

export interface AvaxParams {
  short: AvaxShortParams;
  long:  AvaxLongParams;
}

// ─── Tipo unión ───────────────────────────────────────────────────────────────

export type SymbolParams = SolParams | AvaxParams;

// ─── Loaders ─────────────────────────────────────────────────────────────────

export function loadParams(symbol: string): SymbolParams {
  const slug = symbol.toLowerCase().replace('usdt', '');
  const p    = path.resolve(__dirname, `${slug}-params.json`);
  if (!fs.existsSync(p)) throw new Error(`Params no encontrado: ${p}`);
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as SymbolParams;
}

// ─── Scoring SOL SHORT ───────────────────────────────────────────────────────

function scoreSolShort(s: ColibriSignal, cfg: SolShortParams): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (cfg.vetos.hour_gte_21 && hourUTC >= 21)
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO SHORT 21h-24h UTC' };
  if (cfg.vetos.btc_bearish_hour_lt_6 && btcBias === 'BEARISH' && hourUTC < 6)
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO SHORT+BTC_BEARISH 0-6h' };

  let score = 0;

  if      (volRatio >= cfg.vol.optimal_min && volRatio < cfg.vol.optimal_max) score += cfg.vol.optimal_score;
  else if (volRatio < cfg.vol.low_max)                                         score += cfg.vol.low_score;
  else if (volRatio < cfg.vol.moderate_max)                                    score += cfg.vol.moderate_score;
  else                                                                         score += cfg.vol.high_score;

  if      (mechaPct < cfg.mecha.clean_max)    score += cfg.mecha.clean_score;
  else if (mechaPct < cfg.mecha.moderate_max) score += cfg.mecha.moderate_score;
  else                                        score += cfg.mecha.spike_score;

  if      (hourUTC >= cfg.hour.asian_late_min && hourUTC < cfg.hour.asian_late_max) score += cfg.hour.asian_late_score;
  else if (hourUTC >= cfg.hour.eu_us_min      && hourUTC < cfg.hour.eu_us_max)      score += cfg.hour.eu_us_score;
  else                                                                               score += cfg.hour.other_score;

  score += btcBias === 'BEARISH' ? cfg.btc_bias.bearish_score : cfg.btc_bias.neutral_score;

  if      (rsi15m >= cfg.rsi.optimal_min && rsi15m <= cfg.rsi.optimal_max) score += cfg.rsi.optimal_score;
  else if (rsi15m >= cfg.rsi.weak_min    && rsi15m < cfg.rsi.weak_max)     score += cfg.rsi.weak_score;

  return buildResult(score, cfg.threshold_media, cfg.threshold_alta);
}

// ─── Scoring SOL LONG ────────────────────────────────────────────────────────

function scoreSolLong(s: ColibriSignal, cfg: SolLongParams): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (cfg.vetos.hours_7_8 && (hourUTC === 7 || hourUTC === 8))
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO LONG 07-08h UTC' };
  if (cfg.vetos.btc_neutral && btcBias === 'NEUTRAL')
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO LONG BTC NEUTRAL' };
  if (cfg.vetos.btc_bearish && btcBias === 'BEARISH')
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO LONG BTC BEARISH' };

  let score = 0;

  if      (volRatio >= cfg.vol.optimal_min && volRatio < cfg.vol.optimal_max) score += cfg.vol.optimal_score;
  else if (volRatio < cfg.vol.low_max)                                         score += cfg.vol.low_score;
  else if (volRatio < cfg.vol.moderate_max)                                    score += cfg.vol.moderate_score;
  else                                                                         score += cfg.vol.high_score;

  if      (mechaPct >= cfg.mecha.optimal_min && mechaPct < cfg.mecha.optimal_max) score += cfg.mecha.optimal_score;
  else if (mechaPct < cfg.mecha.low_max)                                          score += cfg.mecha.low_score;
  else if (mechaPct < cfg.mecha.high_max)                                         score += cfg.mecha.high_score;
  else                                                                            score += cfg.mecha.extreme_score;

  if      (cfg.hour.excellent.includes(hourUTC)) score += cfg.hour.excellent_score;
  else if (cfg.hour.good.includes(hourUTC))      score += cfg.hour.good_score;
  else if (cfg.hour.weak.includes(hourUTC))      score += cfg.hour.weak_score;
  else                                           score += cfg.hour.other_score;

  score += btcBias === 'BULLISH' ? cfg.btc_bias.bullish_score : cfg.btc_bias.bearish_score;

  if      (rsi15m >= cfg.rsi.momentum_min && rsi15m <= cfg.rsi.momentum_max) score += cfg.rsi.momentum_score;
  else if (rsi15m >= cfg.rsi.optimal_min  && rsi15m < cfg.rsi.optimal_max)   score += cfg.rsi.optimal_score;
  else if (rsi15m >= cfg.rsi.oversold_min && rsi15m < cfg.rsi.oversold_max)  score += cfg.rsi.oversold_score;
  else                                                                        score += cfg.rsi.extreme_score;

  return buildResult(score, cfg.threshold_media, cfg.threshold_alta);
}

// ─── Scoring AVAX SHORT ──────────────────────────────────────────────────────

function scoreAvaxShort(s: ColibriSignal, cfg: AvaxShortParams): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (cfg.vetos.mecha_gte_60 && mechaPct >= 60)
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO AVAX mecha≥60%' };

  let score = 0;

  if      (volRatio >= cfg.vol.strong_min)   score += cfg.vol.strong_score;
  else if (volRatio >= cfg.vol.good_min)     score += cfg.vol.good_score;
  else if (volRatio >= cfg.vol.moderate_min) score += cfg.vol.moderate_score;
  else                                       score += cfg.vol.low_score;

  if      (mechaPct < cfg.mecha.clean_max)    score += cfg.mecha.clean_score;
  else if (mechaPct < cfg.mecha.moderate_max) score += cfg.mecha.moderate_score;
  else                                        score += cfg.mecha.spike_score;

  if (hourUTC >= cfg.hour.optimal_min && hourUTC < cfg.hour.optimal_max)
    score += cfg.hour.optimal_score;
  else
    score += cfg.hour.other_score;

  score += btcBias === 'BEARISH' ? cfg.btc_bias.bearish_score : cfg.btc_bias.other_score;

  if (rsi15m >= cfg.rsi.zone_min && rsi15m <= cfg.rsi.zone_max)
    score += cfg.rsi.zone_score;
  else
    score += cfg.rsi.other_score;

  return buildResult(score, cfg.threshold_media, cfg.threshold_alta);
}

// ─── Scoring AVAX LONG ───────────────────────────────────────────────────────

function scoreAvaxLong(s: ColibriSignal, cfg: AvaxLongParams): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (cfg.vetos.btc_bearish && btcBias === 'BEARISH')
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO LONG AVAX BTC BEARISH' };
  if (cfg.vetos.btc_neutral && btcBias === 'NEUTRAL')
    return { approved: false, decision: 'SKIP', conviction: 'VETO', score: 0, threshold: cfg.threshold_media, reason: 'VETO LONG AVAX BTC NEUTRAL' };

  let score = 0;

  if      (volRatio >= cfg.vol.premium_min)  score += cfg.vol.premium_score;
  else if (volRatio >= cfg.vol.moderate_min) score += cfg.vol.moderate_score;
  else if (volRatio >= cfg.vol.low_min)      score += cfg.vol.low_score;
  else                                       score += cfg.vol.very_low_score;

  if      (mechaPct < cfg.mecha.clean_max)    score += cfg.mecha.clean_score;
  else if (mechaPct < cfg.mecha.moderate_max) score += cfg.mecha.moderate_score;
  else if (mechaPct < cfg.mecha.spike_max)    score += cfg.mecha.spike_score;
  else                                        score += cfg.mecha.extreme_score;

  if      (cfg.hour.excellent.includes(hourUTC))                              score += cfg.hour.excellent_score;
  else if (hourUTC >= cfg.hour.weak_min && hourUTC < cfg.hour.weak_max)       score += cfg.hour.weak_score;
  else if (hourUTC >= cfg.hour.eu_min   && hourUTC < cfg.hour.eu_max)         score += cfg.hour.eu_score;
  else                                                                        score += cfg.hour.other_score;

  if      (btcBias === 'BULLISH') score += cfg.btc_bias.bullish_score;
  else if (btcBias === 'BEARISH') score += cfg.btc_bias.bearish_score;
  else                            score += cfg.btc_bias.neutral_score;

  if      (rsi15m >= cfg.rsi.premium_min && rsi15m <= cfg.rsi.premium_max) score += cfg.rsi.premium_score;
  else if (rsi15m >= cfg.rsi.optimal_min && rsi15m <  cfg.rsi.optimal_max) score += cfg.rsi.optimal_score;
  else if (rsi15m <  cfg.rsi.extreme_max)                                   score += cfg.rsi.extreme_score;
  else                                                                       score += cfg.rsi.other_score;

  return buildResult(score, cfg.threshold_media, cfg.threshold_alta);
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function buildResult(score: number, thMedia: number, thAlta: number): FilterResult {
  if (score >= thAlta)   return { approved: true,  decision: 'ENTRAR',  conviction: 'ALTA',  score, threshold: thMedia, reason: `score ${score}` };
  if (score >= thMedia)  return { approved: true,  decision: 'ENTRAR',  conviction: 'MEDIA', score, threshold: thMedia, reason: `score ${score}` };
  if (score >= 0)        return { approved: false, decision: 'ESPERAR', conviction: 'BAJA',  score, threshold: thMedia, reason: `score ${score} < ${thMedia}` };
  return                        { approved: false, decision: 'SKIP',    conviction: 'VETO',  score, threshold: thMedia, reason: `score negativo ${score}` };
}

// ─── Entry point público ─────────────────────────────────────────────────────

function isSolParams(p: SymbolParams): p is SolParams {
  return 'vetos' in (p as SolParams).short && 'hour_gte_21' in (p as SolParams).short.vetos;
}

export function applyParamsFilter(s: ColibriSignal, params: SymbolParams): FilterResult {
  if (isSolParams(params)) {
    return s.direction === 'SHORT'
      ? scoreSolShort(s, params.short)
      : scoreSolLong(s, params.long);
  }
  // AVAX
  return s.direction === 'SHORT'
    ? scoreAvaxShort(s, (params as AvaxParams).short)
    : scoreAvaxLong(s, (params as AvaxParams).long);
}
