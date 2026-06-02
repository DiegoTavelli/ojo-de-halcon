/**
 * INJUSDT — Filtro Colibrí v0 (pendiente calibración T1)
 *
 * Estado: SIN CALIBRACIÓN con datos T1 reales.
 * Modelo: T1 exclusivo (solo sqzEnd señales).
 * Scoring base: vol + btcBias + mecha — sin vetos duros propios aún.
 *
 * Backtest T1 13.2m (sin filtro): N=43, WR=65.1%, $+29.5/mes
 * WR alto — INJ responde bien al modelo T1. Baja prioridad de calibración urgente.
 * BB dual v1: sin vetos propios registrados (PASS puro).
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación.
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterINJ(s: ColibriSignal): FilterResult {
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
