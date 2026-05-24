/**
 * decline-5m.sim.ts — check5mDecline en modo batch histórico.
 *
 * Porta EXACTAMENTE la lógica de producción de RsiPatternFilter.check5mDecline():
 *   - Path A: 3 velas 5m CERRADAS consecutivas declinando (c3 > c2 > c1 para SHORT)
 *   - Path B: 2 cerradas + vela fresca con freshGap > 2pts RSI
 *   - volRatio: continuación vs baseline (10 velas previas) — umbral A=0.7, B=1.0
 *   - bbPct5m: posición del último cierre en BB 20p
 *   - btcRsi5m: RSI 5m de BTC última vela cerrada
 *
 * Diferencia con producción: en backtest no hay "vela fresca formando" real.
 * Se simula la fresca con la SIGUIENTE vela 5m (la que está abriendo en nowMs).
 * Si no hay siguiente vela → solo Path A aplica.
 */

import { computeRsiSeries } from './rsi-wilder.ts';
import type { Kline } from './klines-cache.ts';
import { DEFAULT_SIM_PARAMS } from './rsi-pattern.sim.ts';
import type { SimParams } from './rsi-pattern.sim.ts';

export interface Decline5mResult {
  confirmed:    boolean;
  path:         'A' | 'B' | null;
  rsi3:         number;
  rsi2:         number;
  rsi1:         number;
  rsiFresh:     number;
  freshGap:     number;
  volRatio:     number;
  bbPct5m:      number;
  btcRsi5m:     number;
}

const RSI_PERIOD = 14;

/**
 * Evalúa el decline 5m como lo haría producción en el tick del minuto `nowMs`.
 *
 * @param klines5m    Klines 5m del símbolo (pre-cargados)
 * @param klines5mBtc Klines 5m de BTCUSDT (pre-cargados)
 * @param nowMs       Timestamp del tick actual (ms)
 * @param direction   SHORT | LONG
 */
export function evaluateDecline5m(
  klines5m: Kline[],
  klines5mBtc: Kline[],
  nowMs: number,
  direction: 'SHORT' | 'LONG',
  sim: SimParams = DEFAULT_SIM_PARAMS,
): Decline5mResult {
  const empty: Decline5mResult = {
    confirmed: false, path: null,
    rsi3: 0, rsi2: 0, rsi1: 0, rsiFresh: 0,
    freshGap: 0, volRatio: 0, bbPct5m: 0, btcRsi5m: 0,
  };

  // Velas 5m cerradas hasta nowMs + la siguiente como "fresca"
  const allClosed = klines5m.filter((k) => k.closeTime <= nowMs);
  if (allClosed.length < RSI_PERIOD + 4) return empty;

  // Tomar las últimas 30 cerradas para cómputo (igual que producción: limit=30)
  const window = allClosed.slice(-30);

  // "Vela fresca": la primera 5m cuyo openTime > nowMs (aún no cerrada)
  const freshKline = klines5m.find((k) => k.openTime > nowMs && k.closeTime > nowMs);

  const closes = window.map((k) => k.close);
  // Si hay fresca, agregar su close (precio intra-vela simulado con su close histórico)
  const closesWithFresh = freshKline ? [...closes, freshKline.close] : closes;

  const rsiSeries = computeRsiSeries(closesWithFresh);
  const n = rsiSeries.length;

  // Índices: n-1=fresca (si existe), n-2=c1(última cerrada), n-3=c2, n-4=c3
  const fresh = freshKline ? rsiSeries[n - 1] : null;
  const c1    = rsiSeries[n - (freshKline ? 2 : 1)];
  const c2    = rsiSeries[n - (freshKline ? 3 : 2)];
  const c3    = rsiSeries[n - (freshKline ? 4 : 3)];

  const freshGap = fresh !== null
    ? (direction === 'SHORT' ? c1 - fresh : fresh - c1)
    : 0;

  const pathA = direction === 'SHORT' ? c1 < c2 && c2 < c3 : c1 > c2 && c2 > c3;
  const pathB = fresh !== null && (
    direction === 'SHORT'
      ? fresh < c1 && c1 < c2 && freshGap > sim.minFreshGap
      : fresh > c1 && c1 > c2 && freshGap > sim.minFreshGap
  );

  // volRatio: idéntico a producción
  const klinesWindow = freshKline ? [...window, freshKline] : window;
  const wn = klinesWindow.length;
  const baselineVols = klinesWindow.slice(wn - 14, wn - 4).map((k) => k.volume);
  const avgBaselineVol = baselineVols.reduce((a, b) => a + b, 0) / (baselineVols.length || 1);

  const continuationVols = pathA
    ? [klinesWindow[wn - (freshKline ? 4 : 3)].volume, klinesWindow[wn - (freshKline ? 3 : 2)].volume]  // c2 + c1
    : [klinesWindow[wn - (freshKline ? 3 : 2)].volume, klinesWindow[wn - 1].volume];                     // c1 + fresh
  const avgContinuationVol = continuationVols.reduce((a, b) => a + b, 0) / 2;
  const volRatio = avgBaselineVol > 0 ? +(avgContinuationVol / avgBaselineVol).toFixed(2) : 0;

  // bbPct5m: último close cerrado dentro de BB 20p
  const bbCloses = klinesWindow.slice(-20).map((k) => k.close);
  const bbMid = bbCloses.reduce((a, b) => a + b, 0) / bbCloses.length;
  const bbStd = Math.sqrt(bbCloses.reduce((s, v) => s + (v - bbMid) ** 2, 0) / bbCloses.length);
  const bbUpper = bbMid + 2 * bbStd;
  const bbLower = bbMid - 2 * bbStd;
  const lastClose = window[window.length - 1].close;
  const bbPct5m = bbStd > 0
    ? +Math.max(0, Math.min(1, (lastClose - bbLower) / (bbUpper - bbLower))).toFixed(2)
    : 0.5;

  // btcRsi5m: RSI 5m de BTC, última vela cerrada
  let btcRsi5m = 50;
  const btcClosed = klines5mBtc.filter((k) => k.closeTime <= nowMs);
  if (btcClosed.length >= RSI_PERIOD + 1) {
    const btcCloses = btcClosed.slice(-20).map((k) => k.close);
    const btcRsiSeries = computeRsiSeries(btcCloses);
    btcRsi5m = +btcRsiSeries[btcRsiSeries.length - 1].toFixed(1);
  }

  const volThreshold = pathA ? sim.volRatioA : sim.volRatioB;
  const volConfirmed = volRatio >= volThreshold;
  const confirmed = (pathA || pathB) && volConfirmed;

  return {
    confirmed,
    path:     pathA ? 'A' : (pathB ? 'B' : null),
    rsi3:     +c3.toFixed(1),
    rsi2:     +c2.toFixed(1),
    rsi1:     +c1.toFixed(1),
    rsiFresh: fresh !== null ? +fresh.toFixed(1) : 0,
    freshGap: +freshGap.toFixed(1),
    volRatio,
    bbPct5m,
    btcRsi5m,
  };
}
