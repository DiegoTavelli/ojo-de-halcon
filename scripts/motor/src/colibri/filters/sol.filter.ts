/**
 * SOLUSDT — Filtro Colibrí calibrado v2
 * 413 trades 365d | WR 68.6% | PnL +$169 con filtro
 * Vol óptimo: 0.5-1x. Veto SHORT 21h+, SHORT+BTC combinado, LONG 6-9h.
 *
 * Arquitectura separada SHORT/LONG:
 *   filterSOL_short — lógica validada, no tocar
 *   filterSOL_long  — laboratorio, iterar libremente
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSOL(s: ColibriSignal): FilterResult {
  return s.direction === 'SHORT' ? filterSOL_short(s) : filterSOL_long(s);
}

function filterSOL_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC >= 21) return veto(`SHORT 21h-24h UTC — WR 39.1%, -$4.66/365d`);
  // SHORT+BTC_BULLISH 18h+ — REMOVIDO: N=12, PnL evitado $0.00 — sin beneficio estadístico.
  if (btcBias === 'BEARISH' && hourUTC < 6)
    return veto(`SHORT+BTC_BEARISH 0-6h — WR 40%, -$12/365d`);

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

  if (btcBias === 'BEARISH') {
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

// ── LONG — laboratorio (copy de short como base, iterar libremente) ───────────

function filterSOL_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // Septiembre SOL — DESACTIVADO (1 sola muestra)
  if (hourUTC >= 6 && hourUTC < 9)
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

  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 1;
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
