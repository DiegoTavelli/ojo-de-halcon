/**
 * AVAXUSDT — Filtro Colibrí calibrado v1
 * 411 trades 365d | WR 66.8% | PnL +$176 con filtro
 * Quasi SHORTS-only: LONGs vetados 9h-18h UTC.
 * Veto mecha≥60%. Veto vol<0.5x. BTC BEARISH suma +2 en SHORT.
 *
 * Arquitectura separada SHORT/LONG:
 *   filterAVAX_short — lógica validada, no tocar
 *   filterAVAX_long  — laboratorio, iterar libremente
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterAVAX(s: ColibriSignal): FilterResult {
  return s.direction === 'SHORT' ? filterAVAX_short(s) : filterAVAX_long(s);
}

function filterAVAX_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (mechaPct >= 60) return veto(`AVAX mecha≥60% — WR 48.7%, -$23.27/365d`);
  // AVAX vol<0.5x — REMOVIDO: N=5, no es estadística confiable.
  // Julio AVAX — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x fuerte AVAX (WR 73%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bueno (WR 58-60%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bajo (WR 51%)`,
      ok: false,
    });
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 64.2%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% spike 40-60%`,
      ok: false,
    });
  }

  if (hourUTC >= 9 && hourUTC < 18) {
    checks.push({
      label: `${hourUTC}h óptimo SHORT AVAX (WR 60-68%)`,
      ok: true,
    });
    score += 2;
  } else {
    checks.push({
      label: `${hourUTC}h SHORT AVAX ok en todas horas`,
      ok: true,
    });
    score += 1;
  }

  if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT AVAX`, ok: true });
    score += 2;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte AVAX`,
      ok: true,
    });
    score += 1;
  }

  // Meses Nov/Oct/Feb — REMOVIDO: N insuficiente por mes, mismo patrón que SOL/NEAR v3.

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

function filterAVAX_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC >= 12 && hourUTC < 18)
    return veto(`AVAX LONG 12h-18h — WR 50-54%, -$39/365d`);
  if (hourUTC >= 9 && hourUTC < 12)
    return veto(`AVAX LONG 9h-12h — WR 43.8%, -$4/365d`);
  if (mechaPct >= 60) return veto(`AVAX mecha≥60% — WR 48.7%, -$23.27/365d`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x fuerte AVAX (WR 73%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bueno (WR 58-60%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bajo (WR 51%)`,
      ok: false,
    });
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 64.2%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% spike 40-60%`,
      ok: false,
    });
  }

  if (hourUTC >= 0 && hourUTC < 3) {
    checks.push({
      label: `${hourUTC}h único slot bueno LONG AVAX (WR 80%)`,
      ok: true,
    });
    score += 3;
  } else {
    checks.push({
      label: `${hourUTC}h LONG AVAX fuera de ventana óptima`,
      ok: false,
    });
  }

  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG AVAX`, ok: true });
    score += 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG AVAX`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte AVAX`,
      ok: true,
    });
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
