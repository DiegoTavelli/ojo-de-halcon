/**
 * Filtro genérico para símbolos nuevos sin calibración histórica suficiente.
 * Aprueba con score base usando vol y btcBias — sin vetos duros.
 * Pendiente: calibrar con datos reales después de 30+ trades por símbolo.
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterDefault(s: ColibriSignal): FilterResult {
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;
  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // Vol — señal de convicción básica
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

  // BTC Bias alineado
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

  // Mecha alta penaliza
  if (mechaPct >= 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}
