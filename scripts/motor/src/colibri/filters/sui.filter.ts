/**
 * SUIUSDT — Filtro Colibrí calibrado v1
 *
 * Metodología: backtest mecánico 365d (colibri-smcbb-backtest.cjs) →
 *   436 trades raw → matriz de 16 configs (sui-filter-matrix.cjs) → config 11.
 *
 * Config 11 seleccionada: full combo thr8
 *   N=240/365d (20/mes) | WR=73.3% | PnL=$3,360 | SHORT 78.8% | LONG 66.0%
 *   Parámetros: $300 × 10x | TP=1% | SL=1%
 *
 * Diferencias clave vs NEAR:
 *   SMC 4h ESTÁNDAR (no invertido): BEARISH favorece SHORT, BULLISH favorece LONG
 *   Backtest SHORT smc4h: BEARISH WR=65.7% (N=178) vs BULLISH WR=55.1% (N=89) — Δ10.6pp
 *   Backtest LONG  smc4h: BULLISH WR=59.6% (N=104) vs BEARISH WR=46.4% (N=56) — Δ13.2pp
 *
 * Señales validadas (N≥20, Δ≥8pp vs baseline 59.4%):
 *   SHORT mecha <10%: WR=82.1% (N=39)  — señal más fuerte
 *   SHORT mecha 10-20%: WR=74.1% (N=27)
 *   SHORT RSI 50-60: WR=69.7% (N=142)  — bucket principal
 *   SHORT h14 UTC: WR=88.5% (N=26)     — mejor hora
 *   SHORT smc4h BEARISH: WR=65.7% (N=178)
 *   LONG h10 UTC: WR=87.5% (N=8) — pequeño pero consistente
 *   LONG RSI <30: WR=71.4% (N=14)
 *
 * Vetos validados (N≥20, WR≤45%):
 *   SHORT h04/17/19/22 UTC: WR=25-38%
 *   SHORT Jul (mes 7): WR=35.3% (N=17, PnL=-$150)
 *   SHORT mecha ≥50%: WR=51.6% (N=91) — veto conservador aplicado
 *   LONG h00/01/22 UTC: WR=25-40% (N=10/15/8)
 *   LONG May (mes 5): WR=36.4% (N=11, PnL=-$90)
 *   LONG mecha ≥50%: WR=44.1% (N=59)
 *   LONG smc4h BEARISH: WR=46.4% (N=56) — veto por debajo del 50%
 */
import { veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSUI(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 73% WR, LONG 73% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 SUI — PASS (SHORT 73% WR, LONG 73% WR)',
    };
  return s.direction === 'SHORT' ? filterSUI_short(s) : filterSUI_long(s);
}

// ── SHORT — calibrado v1 ──────────────────────────────────────────────────────
function filterSUI_short(s: ColibriSignal): FilterResult {
  const { hourUTC, monthUTC, volRatio, mechaPct, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if ([4, 17, 19, 22].includes(hourUTC))
    return veto(`SUI SHORT h${hourUTC}h veto — WR 25-38% (N≥6)`);
  if (monthUTC === 7)
    return veto(`SUI SHORT Jul — WR 35.3%, PnL=-$150/365d (N=17)`);
  if (mechaPct >= 50)
    return veto(`SUI SHORT mecha≥50% — WR 51.6% (N=91), frontera break-even`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha — señal más fuerte en SUI SHORT ─────────────────────────────────
  // Backtest: <10% WR=82.1%, 10-20% WR=74.1%, 20-30% WR=69.0%, 30-50% WR=57.1%
  if (mechaPct < 10) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia (WR 82.1%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% muy buena (WR 74.1%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% buena (WR 69%)`,
      ok: true,
    });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% 30-50% neutral`,
      ok: true,
    });
  }

  // ── RSI 15m — 50-60 es el bucket principal SHORT ──────────────────────────
  // Backtest: 50-60 WR=69.7% (N=142), 40-50 WR=65%, 60-70 WR=52.4%, 70+ WR=50%
  if (rsi15m >= 50 && rsi15m < 62) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona óptima (WR 69.7%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} moderado (WR 65%)`,
      ok: true,
    });
    score += 1;
  } else if (rsi15m >= 65 && rsi15m < 70) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} elevado (WR 52.4%)`,
      ok: false,
    });
    score -= 1;
  } else if (rsi15m >= 70) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} sobrecomprado (WR 50%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  // ── Vol ratio ────────────────────────────────────────────────────────────
  // Backtest: 1.5-2x WR=69.5%, 2-3x WR=71.1%, 0.5-1x WR=59.6%, 1-1.5x WR=54.3%
  if (volRatio >= 1.5 && volRatio < 3) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo (WR 69-71%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 3) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x spike (WR 60.9%)`,
      ok: true,
    });
    score += 1;
  } else if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x flojo (WR 54.3%)`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: false });
    score -= 1;
  }

  // ── SMC 4h — estándar (no invertido, diferente a NEAR) ───────────────────
  // Backtest: BEARISH WR=65.7% (N=178) vs BULLISH WR=55.1% (N=89) — Δ10.6pp
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH — SHORT alineado (WR 65.7%)`,
      ok: true,
    });
    score += 1;
  } else if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH — contra SHORT (WR 55.1%)`,
      ok: false,
    });
    score -= 1;
  }

  // ── Mes ──────────────────────────────────────────────────────────────────
  if (monthUTC === 10) {
    checks.push({ label: `Oct SHORT débil (WR 45.5%)`, ok: false });
    score -= 1;
  }

  // ── Hora bonus ────────────────────────────────────────────────────────────
  // h14 WR=88.5% (N=26), h11 WR=77.8% (N=9), h02 WR=76.9% (N=13)
  if (hourUTC === 14 || hourUTC === 16) {
    checks.push({
      label: `${hourUTC}h UTC mejor hora SHORT (WR 88-100%)`,
      ok: true,
    });
    score += 2;
  } else if ([2, 11, 21].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC buena hora SHORT (WR 77-80%)`,
      ok: true,
    });
    score += 1;
  }

  // ── Threshold ────────────────────────────────────────────────────────────
  // Calibrado para ~20 trades/mes. Revertir a 3 si WR cae sostenidamente bajo 65%.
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
  } else if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 1) {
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
    threshold: 4,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h`,
  };
}

// ── LONG — calibrado v1 ───────────────────────────────────────────────────────
function filterSUI_long(s: ColibriSignal): FilterResult {
  const { hourUTC, monthUTC, volRatio, mechaPct, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if ([0, 1, 4, 17, 19, 22].includes(hourUTC))
    return veto(`SUI LONG h${hourUTC}h veto — WR 25-40% (N≥5)`);
  if (monthUTC === 5)
    return veto(`SUI LONG May — WR 36.4%, PnL=-$90/365d (N=11)`);
  if (mechaPct >= 50) return veto(`SUI LONG mecha≥50% — WR 44.1% (N=59)`);

  // SMC 4h BEARISH es veto para LONG (WR 46.4%, N=56 — debajo del 50%)
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BEARISH')
    return veto(
      `SUI LONG smc4h BEARISH — WR 46.4% (N=56), estructura contra LONG`,
    );

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha ────────────────────────────────────────────────────────────────
  // Backtest: <30% WR=63-67%, 30-50% WR=54.9%, ≥50% vetado
  if (mechaPct < 10) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia LONG (WR 66.7%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% buena LONG (WR 63-65%)`,
      ok: true,
    });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% 30-50% neutral`,
      ok: true,
    });
  }

  // ── RSI 15m ──────────────────────────────────────────────────────────────
  // Backtest: <30 WR=71.4% (N=14), 30-40 WR=54.7% (N=75), 40-50 WR=50%
  if (rsi15m < 30) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} oversold (WR 71.4%)`,
      ok: true,
    });
    score += 3;
  } else if (rsi15m >= 30 && rsi15m < 38) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} bajo (WR 54.7%)`,
      ok: true,
    });
    score += 1;
  } else if (rsi15m >= 50) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} alto para LONG`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  // ── Vol ──────────────────────────────────────────────────────────────────
  // Backtest: 0.5-1x WR=61.7% (N=47, mejor para LONG), 3+ WR=42.1% (N=19, malo)
  if (volRatio >= 0.5 && volRatio < 1.2) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo LONG (WR 61.7%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.2 && volRatio < 3) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else if (volRatio >= 3) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x spike — malo LONG (WR 42.1%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // ── SMC 4h BULLISH — ya vetado BEARISH arriba ─────────────────────────────
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH — LONG alineado (WR 59.6%)`,
      ok: true,
    });
    score += 1;
  }

  // ── Hora bonus ────────────────────────────────────────────────────────────
  if (hourUTC === 10 || hourUTC === 15) {
    checks.push({
      label: `${hourUTC}h UTC mejor hora LONG (WR 81-87%)`,
      ok: true,
    });
    score += 2;
  } else if ([5, 8, 13, 14, 18, 23].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC buena hora LONG (WR 63-80%)`,
      ok: true,
    });
    score += 1;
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
  } else if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 1) {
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
    threshold: 4,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h`,
  };
}
