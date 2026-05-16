/**
 * NEARUSDT — Filtro Colibrí calibrado v2
 * 405 trades 365d | WR 76.2% | PnL +$179 con filtro
 * Vol óptimo: 1-1.5x (invertido vs SOL). Veto 21h+. Veto mecha≥60%.
 * BTC bias desactivado (variante C: +63 trades, +$12 PnL vs variante A).
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterNEAR(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  if (hourUTC >= 21)
    return veto(`NEAR ambas dirs 21h-24h — WR 39.6%, -$22/365d`);
  if (mechaPct >= 60) return veto(`NEAR mecha≥60% — WR 41.6%, -$44.50/365d`);
  // Julio NEAR — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo NEAR (WR 61%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 2.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x impulso (WR 69%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x moderado-alto`,
      ok: true,
    });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x débil NEAR (WR 47.8%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 72.6%)`,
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

  if (hourUTC >= 15 && hourUTC < 18) {
    checks.push({
      label: `${hourUTC}h mejor sesión NEAR (WR 65.2%)`,
      ok: true,
    });
    score += 2;
  } else if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `${hourUTC}h asiática tardía (WR 67.5%)`, ok: true });
    score += 2;
  } else if (hourUTC >= 6 && hourUTC < 15) {
    checks.push({ label: `${hourUTC}h europea/mañana americana`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `${hourUTC}h horario moderado`, ok: true });
  }

  // BTC bias — sin impacto en NEAR (variante C: quitar BTC mejora PnL con 63 trades extra)

  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte NEAR`,
      ok: true,
    });
    score += 1;
  }

  if (monthUTC === 3 || monthUTC === 9 || monthUTC === 2) {
    checks.push({ label: `Mes top NEAR (Mar/Sep/Feb)`, ok: true });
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
