/**
 * LINKUSDT — Filtro Colibrí calibrado v1
 * 459 trades mecánicos 365d | WR 83.9% mecánico | PnL +$117
 * SHORTS: 300 trades WR=86%  PnL=+$105 — edge principal
 * LONGS:  159 trades WR=82%* PnL=+$38* (con veto vol≥2x aplicado)
 *
 * Vetos SHORTS: H06, H22, Septiembre (M09)
 * Vetos LONGS:  vol ≥ 2.0x (N=21, WR=67%, -$26.55 — destructor del edge)
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterLINK(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros ──────────────────────────────────────────────────────────────
  if (direction === 'SHORT' && hourUTC === 6)
    return veto(`SHORT H06 UTC — apertura Europa, fakeouts. WR=62.5%, -$3.26/365d`);
  if (direction === 'SHORT' && hourUTC === 22)
    return veto(`SHORT H22 UTC — WR=58.3%, -$5.69/365d`);
  if (direction === 'SHORT' && monthUTC === 9)
    return veto(`SHORT Septiembre — WR=58.3%, -$5.65/365d`);
  if (direction === 'LONG' && volRatio >= 2.0)
    return veto(`LONG vol≥2.0x — WR=66.7%, -$26.55/365d`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha ────────────────────────────────────────────────────────────────────
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% premium (WR=92% shorts)`, ok: true });
    score += 3;
  } else if (mechaPct < 30) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else if (mechaPct >= 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}%`, ok: true });
  }

  // ── Vol ratio ────────────────────────────────────────────────────────────────
  if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 3;
  } else if (volRatio >= 0.75 && volRatio < 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x óptimo`, ok: true });
    score += 2;
  } else if (volRatio >= 0.5 && volRatio < 0.75) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: true });
    score += 1;
  } else {
    // vol >= 2.0 — ok para SHORTS (WR=83%), ya vetado para LONGS arriba
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 1;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────────
  if (direction === 'SHORT') {
    if (hourUTC >= 1 && hourUTC <= 4) {
      checks.push({ label: `${hourUTC}h Asia media (100% WR)`, ok: true });
      score += 3;
    } else if (hourUTC === 8 || hourUTC === 9 || hourUTC === 10) {
      checks.push({ label: `${hourUTC}h Europa abre (87-100% WR)`, ok: true });
      score += 2;
    } else if (hourUTC >= 13 && hourUTC <= 17) {
      checks.push({ label: `${hourUTC}h americana (88-93% WR)`, ok: true });
      score += 2;
    } else if (hourUTC === 21) {
      checks.push({ label: `${hourUTC}h (93% WR)`, ok: true });
      score += 1;
    } else if (hourUTC === 7) {
      checks.push({ label: `${hourUTC}h Europa pre-open — ruido`, ok: false });
      score -= 1;
    } else if (hourUTC === 12) {
      checks.push({ label: `${hourUTC}h London cierre — fakeout`, ok: false });
      score -= 1;
    } else {
      checks.push({ label: `${hourUTC}h hora neutral`, ok: true });
    }
  } else {
    // LONGS
    if ((hourUTC >= 2 && hourUTC <= 6) || (hourUTC >= 15 && hourUTC <= 18)) {
      checks.push({ label: `${hourUTC}h óptima para LONG`, ok: true });
      score += 2;
    } else if (hourUTC === 0 || hourUTC === 20 || hourUTC === 21) {
      checks.push({ label: `${hourUTC}h buena para LONG`, ok: true });
      score += 1;
    } else if (hourUTC === 9) {
      checks.push({ label: `${hourUTC}h NY open — peligro LONG`, ok: false });
      score -= 2;
    } else {
      checks.push({ label: `${hourUTC}h hora neutral`, ok: true });
    }
  }

  // ── BTC bias ─────────────────────────────────────────────────────────────────
  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  // ── RSI ──────────────────────────────────────────────────────────────────────
  if (direction === 'SHORT' && rsi15m >= 60 && rsi15m <= 80) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona SHORT`, ok: true });
    score += 1;
  } else if (direction === 'LONG' && rsi15m >= 30 && rsi15m <= 55) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona LONG`, ok: true });
    score += 1;
  }

  // ── Meses óptimos para SHORTS ────────────────────────────────────────────────
  if (direction === 'SHORT' && (monthUTC === 6 || monthUTC === 7)) {
    checks.push({ label: `Mes ${monthUTC} — excelente histórico LINK (WR=93-95%)`, ok: true });
    score += 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}
