/**
 * SOLUSDT — Filtro Colibrí calibrado v2
 * 413 trades 365d | WR 68.6% | PnL +$169 con filtro
 * Vol óptimo: 0.5-1x. Veto SHORT 21h+, SHORT+BTC combinado, LONG 6-9h.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSOL(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  if (direction === 'SHORT' && hourUTC >= 21)
    return veto(`SHORT 21h-24h UTC — WR 39.1%, -$4.66/365d`);
  if (direction === 'SHORT' && btcBias === 'BULLISH' && hourUTC >= 18)
    return veto(`SHORT+BTC_BULLISH 18h+ — WR 36%, -$8.66/365d`);
  if (direction === 'SHORT' && btcBias === 'BEARISH' && hourUTC < 6)
    return veto(`SHORT+BTC_BEARISH 0-6h — WR 40%, -$12/365d`);
  // Septiembre SOL — DESACTIVADO (1 sola muestra, no estadísticamente confiable)
  if (direction === 'LONG' && hourUTC >= 6 && hourUTC < 9)
    return veto(`LONG 6-9h UTC — WR 41.7%, -$8/365d`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo (WR 64%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  } else if (volRatio < 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: false });
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 72%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
  }

  if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `${hourUTC}h asiática tardía (WR 70%)`, ok: true });
    score += 2;
  } else if (hourUTC >= 12 && hourUTC < 21) {
    checks.push({ label: `${hourUTC}h europea/americana`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `${hourUTC}h madrugada asiática`, ok: true });
  }

  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 1;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 40 && rsi15m <= 70) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} óptimo`, ok: true });
    score += 1;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} débil`, ok: false });
    score -= 1;
  }

  if (monthUTC === 3 || monthUTC === 6 || monthUTC === 1) {
    checks.push({ label: `Mes bueno histórico`, ok: true });
    score += 1;
  }

  return buildResult(
    direction,
    volRatio,
    mechaPct,
    rsi15m,
    hourUTC,
    btcBias,
    checks,
    score,
  );
}
