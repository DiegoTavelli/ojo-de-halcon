/**
 * ATOMUSDT — Filtro Colibrí v0 (pendiente calibración T1+ET)
 *
 * Estado: SIN CALIBRACIÓN con datos T1+ET reales.
 * Scoring base: vol + btcBias + mecha — sin vetos duros propios aún.
 *
 * Backtest T1+ET 13.2m (sin filtro): N=51, WR=64.7%, $+34.1/mes
 * WR base alto — ATOM responde bien al modelo sin filtros.
 * BB dual v1: sin vetos propios registrados (PASS puro).
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación → calibrar.
 * ATOM es candidato para BB dual v2 por lateralización histórica (CI alto).
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterATOM(s: ColibriSignal): FilterResult {
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 3;
  } else if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bueno`, ok: true });
    score += 2;
  } else if (volRatio >= 0.8) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: false });
  }

  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: 'BTC BEAR alineado SHORT', ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: 'BTC BULL alineado LONG', ok: true });
    score += 2;
  } else if (btcBias === 'NEUTRAL') {
    checks.push({ label: 'BTC NEUTRAL', ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} contra dirección`, ok: false });
    score -= 1;
  }

  if (mechaPct >= 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}
