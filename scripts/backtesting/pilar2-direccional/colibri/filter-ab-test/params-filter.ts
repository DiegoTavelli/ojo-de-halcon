/**
 * params-filter.ts — Motor de scoring basado en params JSON.
 *
 * Módulo compartido entre ab-test.ts y populate.ts.
 * Recibe una señal + un params object → devuelve FilterResult idéntico
 * al que produce el filter de producción (sol.filter.ts, etc.)
 *
 * Para agregar un símbolo nuevo: agregar su params JSON y extender
 * loadParams() con el tipo correspondiente.
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ColibriSignal, FilterResult } from '../../../../motor/src/colibri/colibri.config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Tipos de params por símbolo ─────────────────────────────────────────────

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

// ─── Loaders ─────────────────────────────────────────────────────────────────

export function loadParams(symbol: string): SolParams {
  const slug = symbol.toLowerCase().replace('usdt', '');
  const p    = path.resolve(__dirname, `${slug}-params.json`);
  if (!fs.existsSync(p)) throw new Error(`Params no encontrado: ${p}`);
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as SolParams;
}

// ─── Scoring SOL SHORT ───────────────────────────────────────────────────────

function scoreShort(s: ColibriSignal, cfg: SolShortParams): FilterResult {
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

function scoreLong(s: ColibriSignal, cfg: SolLongParams): FilterResult {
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

// ─── Helper ───────────────────────────────────────────────────────────────────

function buildResult(score: number, thMedia: number, thAlta: number): FilterResult {
  if (score >= thAlta)   return { approved: true,  decision: 'ENTRAR',  conviction: 'ALTA',  score, threshold: thMedia, reason: `score ${score}` };
  if (score >= thMedia)  return { approved: true,  decision: 'ENTRAR',  conviction: 'MEDIA', score, threshold: thMedia, reason: `score ${score}` };
  if (score >= 0)        return { approved: false, decision: 'ESPERAR', conviction: 'BAJA',  score, threshold: thMedia, reason: `score ${score} < ${thMedia}` };
  return                        { approved: false, decision: 'SKIP',    conviction: 'VETO',  score, threshold: thMedia, reason: `score negativo ${score}` };
}

// ─── Entry point público ─────────────────────────────────────────────────────

export function applyParamsFilter(s: ColibriSignal, params: SolParams): FilterResult {
  return s.direction === 'SHORT' ? scoreShort(s, params.short) : scoreLong(s, params.long);
}
