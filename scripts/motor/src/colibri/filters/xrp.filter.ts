/**
 * XRPUSDT — Filtro Colibrí v2
 * Vetos: SHORT+BTC_BEARISH, SHORT h14, SHORT h15
 * Score negativo: SHORT h22-h23 (N bajo, WR pobre)
 *
 * Cambios v2:
 *   SMC 4h BULLISH → -1 (backtest 365d: WR 59.1% vs BEARISH 68.6%, Δ9.5pp, N=44)
 *   Delta conservador: bloquea 6 trades marginales (WR=50%, PnL neto $0) sin costo
 *   BEARISH smc4h sin bonus — los trades desbloqueados por +bear tienen WR=0%
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterXRP(s: ColibriSignal): FilterResult {
  return s.direction === 'SHORT' ? filterXRP_short(s) : filterXRP_long(s);
}

function filterXRP_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, btcBias } = s;
  const volRatio = s.volRatio ?? 1;
  const mechaPct = s.mechaPct ?? 30;
  const rsi15m = s.rsi15m ?? 50;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (btcBias === 'BEARISH')
    return veto(`SHORT XRP BTC_BEARISH — WR 39%, -$24.97/365d (N=118)`);
  if (hourUTC === 14)
    return veto(`SHORT XRP h14 — WR 29%, -$9/365d (N=21)`);
  if (hourUTC === 15)
    return veto(`SHORT XRP h15 — WR 31%, -$5/365d (N=13)`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // Vol ratio
  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x óptimo`, ok: true });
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

  // Mecha
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% limpia`, ok: true });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
  }

  // Hora — bonus buenas, penalidad malas con N bajo
  if (hourUTC >= 9 && hourUTC <= 13) {
    checks.push({ label: `${hourUTC}h zona positiva (WR 67-75%)`, ok: true });
    score += 2;
  } else if (hourUTC === 22 || hourUTC === 23) {
    checks.push({ label: `${hourUTC}h zona débil (WR 0-17%)`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // BTC bias — BULLISH acompaña SHORT en XRP (dato clave)
  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña SHORT XRP (WR 52%, +$5)`, ok: true });
    score += 2;
  } else {
    checks.push({ label: `BTC NEUTRAL`, ok: true });
  }

  // RSI
  if (rsi15m >= 40 && rsi15m <= 70) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} óptimo`, ok: true });
    score += 1;
  } else if (rsi15m < 40) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} débil`, ok: false });
    score -= 1;
  }

  // SMC multi-TF — 4h autoridad macro
  // Backtest 365d: smc4h BULLISH→WR 59.1% vs BEARISH→68.6% (Δ9.5pp, N=44/51)
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH contra SHORT XRP (WR 59.1%)`,
      ok: false,
    });
    score -= 1;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH acompaña SHORT XRP (WR 68.6%)`,
      ok: true,
    });
    score += 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}

function filterXRP_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, btcBias } = s;
  const volRatio = s.volRatio ?? 1;
  const mechaPct = s.mechaPct ?? 30;
  const rsi15m = s.rsi15m ?? 50;

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x óptimo`, ok: true });
    score += 2;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  }

  if (mechaPct >= 20 && mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% óptima LONG`, ok: true });
    score += 2;
  } else if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% baja`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% alta`, ok: true });
    score += 1;
  }

  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 3;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `BTC NEUTRAL`, ok: true });
  }

  if (rsi15m >= 40 && rsi15m <= 60) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona óptima LONG`, ok: true });
    score += 2;
  } else if (rsi15m < 30) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} extremo`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutral`, ok: true });
  }

  // Hora
  if (hourUTC === 3 || hourUTC === 8) {
    checks.push({ label: `${hourUTC}h zona positiva LONG (WR 71-83%)`, ok: true });
    score += 2;
  } else if (hourUTC === 5 || hourUTC === 7 || hourUTC === 17 || hourUTC === 18 || hourUTC === 21) {
    checks.push({ label: `${hourUTC}h zona débil LONG (WR 0%)`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // LONGs: solo ALTA conviction (score ≥6) — MEDIA destruye -$364/365d
  const base = buildResult(
    direction,
    volRatio,
    mechaPct,
    rsi15m,
    hourUTC,
    btcBias,
    checks,
    score,
  );
  if (base.conviction !== 'ALTA') {
    return { ...base, approved: false, decision: 'ESPERAR' };
  }
  return base;
}
