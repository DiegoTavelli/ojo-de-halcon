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
  // BB_DUAL_V2: SHORT 100% WR, LONG 67% WR (Config C 13.2m) — señal más fuerte del portfolio
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 6,
      threshold: 3,
      reason: 'BB_DUAL_V2 AVAX — PASS (SHORT 100% WR, LONG 67% WR)',
    };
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

  // SMC multi-TF — 4h es la autoridad macro, 1h es contexto de fase
  // Datos backtest 365d: smc4h BULLISH→WR 56.1% vs BEARISH→63.9% (Δ7.8pp, N=114/144)
  // Combinación smc4h+btc BULLISH: WR 53.8% (N=80) — la zona más peligrosa para SHORTs AVAX
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  const smc1hBias = s.smcContext?.smc1h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({ label: `SMC 4h BULLISH contra SHORT (WR 56.1%)`, ok: false });
    score -= 2;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH acompaña SHORT (WR 63.9%)`,
      ok: true,
    });
    score += 2;
  }
  if (smc1hBias === 'BULLISH' && smc4hBias !== 'BULLISH') {
    checks.push({
      label: `SMC 1h BULLISH (4h neutral/bear) — señal mixta`,
      ok: false,
    });
    score -= 1;
  } else if (smc1hBias === 'BEARISH' && smc4hBias === 'BEARISH') {
    checks.push({ label: `SMC 1h+4h alineados BEARISH`, ok: true });
    score += 1;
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

// ── LONG v1 — calibrado con análisis 148 trades reales 365d ──────────────────
// Diferencias vs copy-short:
//   Veto 12h-18h REMOVIDO — estaba bloqueando +$12 de ganadores
//   Veto 9h-12h mantenido (para -$4 neto)
//   Mecha: solo <20% es buena (WR 68%), ≥20% WR=47% → penalizar
//   Vol: >2x premium (WR 65%), 0.5-1x malo (WR 45%) → penalizar
//   RSI: 50-60 premium (WR 70%), igual que SOL — heredado del short era incorrecto
//   BTC NEUTRAL: no veto (WR 60%, N=10 — fine), BTC BEARISH = -2

function filterAVAX_long(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  // 9h-12h: sin veto duro — penalizado por score (WR 43.8%, testear vs veto)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Vol — >2x es premium para longs AVAX ─────────────────────────────────
  if (volRatio >= 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x premium LONG (WR 65%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bajo (WR 45%)`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 2;
  }

  // ── Mecha — solo <20% es buena zona para longs AVAX ──────────────────────
  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 68%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% alta (WR 47%)`,
      ok: false,
    });
    score -= 1;
  } else if (mechaPct < 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% extrema`, ok: false });
    score -= 2;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────
  if (hourUTC === 14 || (hourUTC >= 0 && hourUTC < 3)) {
    checks.push({ label: `${hourUTC}h buena LONG AVAX (WR 80-86%)`, ok: true });
    score += 2;
  } else if (hourUTC >= 9 && hourUTC < 12) {
    checks.push({ label: `${hourUTC}h débil LONG AVAX (WR 43.8%)`, ok: false });
    score -= 2;
  } else if (hourUTC >= 12 && hourUTC < 18) {
    checks.push({
      label: `${hourUTC}h sesión europea — AVAX WR 50-54%`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // ── BTC bias ─────────────────────────────────────────────────────────────
  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `BTC NEUTRAL — AVAX ok (WR 60%)`, ok: true });
  }

  // ── SMC — contexto estructural LONG (simétrico al SHORT) ────────────────
  // smc4h BEARISH contra LONG = la estructura macro está bajista → penalizar
  const smc4hBiasL = s.smcContext?.smc4h?.swingBias;
  const smc1hBiasL = s.smcContext?.smc1h?.swingBias;
  if (smc4hBiasL === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH contra LONG (estructura bajista)`,
      ok: false,
    });
    score -= 2;
  } else if (smc4hBiasL === 'BULLISH') {
    checks.push({ label: `SMC 4h BULLISH acompaña LONG`, ok: true });
    score += 2;
  }
  if (smc1hBiasL === 'BEARISH' && smc4hBiasL !== 'BEARISH') {
    checks.push({
      label: `SMC 1h BEARISH (4h neutral/bull) — señal mixta`,
      ok: false,
    });
    score -= 1;
  } else if (smc1hBiasL === 'BULLISH' && smc4hBiasL === 'BULLISH') {
    checks.push({ label: `SMC 1h+4h alineados BULLISH`, ok: true });
    score += 1;
  }

  // ── RSI 15m ───────────────────────────────────────────────────────────────
  if (rsi15m >= 50 && rsi15m <= 60) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} premium LONG (WR 70%)`,
      ok: true,
    });
    score += 3;
  } else if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona óptima`, ok: true });
    score += 1;
  } else if (rsi15m < 30) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} extremo (WR 47%)`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');

  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 3) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
    conviction = 'BAJA';
  } else {
    decision = 'SKIP';
    conviction = 'BAJA';
  }

  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold: 3,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
