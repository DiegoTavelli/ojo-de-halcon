/**
 * APTUSDT — Filtro Colibrí calibrado v1
 *
 * Metodología: backtest mecánico 365d → segmentación profunda → matriz 16 configs → config 11.
 *
 * Config 11 seleccionada: full combo thr8
 *   N=217/365d (18.1/mes) | WR=75.6% | PnL=$3,309 | SHORT 77.4% | LONG 72.5%
 *   Parámetros: $300 × 10x | TP=1.0% | SL=1.0%
 *
 * Diferencias clave vs SUI:
 *   SMC 4h INVERTIDO (como NEAR): BULLISH favorece SHORT, BEARISH penaliza
 *   Backtest SHORT smc4h: BULLISH WR=65.9% (n=88) vs BEARISH WR=57.7% (n=182)
 *   APT tiene mean-reversion fuerte — 4h BULLISH + SHORT = agotamiento genuino
 *
 *   RSI 1h SHORT: bucket premium en 35-42 (WR=80%, n=30)
 *   RSI 1h LONG:  42-58 óptimo (WR=71-78%) | <35 veto efectivo (WR=40.6%)
 *
 *   Mecha SHORT: 10-30% zona óptima (WR=77-78%) — diferente a SUI (<10%)
 *   ER 4h: trending beneficia SHORT (WR=81.4%) pero no se usa en scoring (ruido en thr8)
 *
 * Config alternativa — config 14 (quality thr8, sin ER):
 *   N=171/año (14.3/mes) | WR=81.3% | PnL=$3,189 | SHORT 84.5% | LONG 76.5%
 *   → activar cambiando threshold de 4 a 5 y ajustando score
 *   → requiere más evidencia en producción antes de subir selectividad
 */
import { veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterAPT(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 65% WR, LONG 86% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 APT — PASS (SHORT 65% WR, LONG 86% WR)',
    };
  return s.direction === 'SHORT' ? filterAPT_short(s) : filterAPT_long(s);
}

// ── SHORT — calibrado v1 ──────────────────────────────────────────────────────
function filterAPT_short(s: ColibriSignal): FilterResult {
  const { hourUTC, monthUTC, volRatio, mechaPct, rsi15m, rsi1h } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (hourUTC === 17)
    return veto(`APT SHORT h17 — WR 12.5% (n=8), peor hora del sistema`);
  if ([9, 23].includes(hourUTC))
    return veto(`APT SHORT h${hourUTC}h — WR 37.5% (n=8)`);
  if (mechaPct >= 50)
    return veto(`APT SHORT mecha≥50% — WR 43.7% (n=103), bajo break-even`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha — zona óptima APT SHORT es 10-30% (diferente a SUI) ─────────────
  // Backtest: 10-20% WR=77.8%, 20-30% WR=76.2%, <10% WR=71.4%, 30-50% WR=60.7%
  if (mechaPct >= 10 && mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% zona óptima APT (WR 77-78%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 10) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia (WR 71.4%)`,
      ok: true,
    });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% 30-50% neutral-débil`,
      ok: true,
    });
  }

  // ── RSI 15m ──────────────────────────────────────────────────────────────
  // Backtest: 40-50 WR=79.2% (mejor), 50-70 WR=58-63% (neutro-positivo), ≥70 WR=38.1%
  if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({
      label: `RSI15m ${rsi15m.toFixed(1)} zona premium (WR 79.2%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 50 && rsi15m < 70) {
    checks.push({
      label: `RSI15m ${rsi15m.toFixed(1)} zona válida (WR 58-63%)`,
      ok: true,
    });
    score += 1;
  } else if (rsi15m >= 70) {
    checks.push({
      label: `RSI15m ${rsi15m.toFixed(1)} sobrecomprado (WR 38.1%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `RSI15m ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  // ── RSI 1h — bucket premium muy específico en APT ────────────────────────
  // Backtest: 35-42 WR=80% (n=30), 50-58 WR=64.1%, 42-50 WR=59.6%, >58 WR=53.5%
  if (rsi1h >= 35 && rsi1h < 42) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} bucket premium (WR 80%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi1h >= 50 && rsi1h < 58) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} zona buena (WR 64.1%)`,
      ok: true,
    });
    score += 1;
  } else if (rsi1h >= 58) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} elevado (WR 53.5%)`,
      ok: false,
    });
    score -= 1;
  } else if (rsi1h < 35) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} muy bajo (WR 53.8%)`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `RSI1h ${rsi1h.toFixed(1)} neutro`, ok: true });
  }

  // ── SMC 4h — INVERTIDO (como NEAR, diferente a SUI) ─────────────────────
  // Backtest: BULLISH WR=65.9% (n=88) vs BEARISH WR=57.7% (n=182)
  // APT mean-reversion: 4h BULLISH + SHORT = agotamiento en zona de resistencia
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH — APT mean-rev SHORT (WR 65.9%)`,
      ok: true,
    });
    score += 1;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH — contra SHORT APT (WR 57.7%)`,
      ok: false,
    });
    score -= 1;
  }

  // ── Vol ──────────────────────────────────────────────────────────────────
  // Backtest: 1-1.5x WR=63.7% mejor zona | bajo 0.5x débil
  if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo APT (WR 63.7%)`,
      ok: true,
    });
    score += 1;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // ── Mes penalidad ─────────────────────────────────────────────────────────
  if (monthUTC === 4 || monthUTC === 10) {
    checks.push({
      label: `${monthUTC === 4 ? 'Apr' : 'Oct'} SHORT débil (WR 42-44%)`,
      ok: false,
    });
    score -= 1;
  }

  // ── Hora bonus ────────────────────────────────────────────────────────────
  // h11 WR=92.3% (n=13), h16 WR=90.0% (n=10)
  if (hourUTC === 11 || hourUTC === 16) {
    checks.push({
      label: `${hourUTC}h UTC excepcional SHORT APT (WR 90-92%)`,
      ok: true,
    });
    score += 2;
  } else if ([3, 4, 21].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC buena hora SHORT (WR 72-78%)`,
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
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI15m ${rsi15m.toFixed(1)} RSI1h ${rsi1h.toFixed(1)} ${hourUTC}h`,
  };
}

// ── LONG — calibrado v1 ───────────────────────────────────────────────────────
function filterAPT_long(s: ColibriSignal): FilterResult {
  const { hourUTC, monthUTC, volRatio, mechaPct, rsi15m, rsi1h } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (hourUTC === 4) return veto(`APT LONG h04 — WR 0% (n=3)`);
  if (hourUTC === 1) return veto(`APT LONG h01 — WR 40% (n=10)`);
  // RSI 1h muy bajo = downtrend confirmado para LONG
  if (rsi1h < 35)
    return veto(
      `APT LONG RSI1h=${rsi1h.toFixed(1)}<35 — WR 40.6% (n=32), downtrend activo`,
    );

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha LONG ────────────────────────────────────────────────────────────
  // Backtest: 10-20% WR=80% (n=15), <10% WR=64.3%, 50-100% WR=55%
  if (mechaPct >= 10 && mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% óptima LONG APT (WR 80%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 10) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia (WR 64.3%)`,
      ok: true,
    });
    score += 1;
  } else if (mechaPct >= 50) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% spike (WR 55%)`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% neutral`, ok: true });
  }

  // ── RSI 15m LONG ─────────────────────────────────────────────────────────
  // Backtest: 40-60 WR=62-75%, <30 WR=70%, 30-40 WR=53.5%
  if (rsi15m >= 40 && rsi15m < 60) {
    checks.push({
      label: `RSI15m ${rsi15m.toFixed(1)} zona óptima LONG (WR 62-75%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m < 30) {
    checks.push({
      label: `RSI15m ${rsi15m.toFixed(1)} oversold LONG (WR 70%)`,
      ok: true,
    });
    score += 1;
  } else {
    checks.push({ label: `RSI15m ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  // ── RSI 1h LONG — clave para APT ─────────────────────────────────────────
  // Backtest: 42-50 WR=71.4% (n=28), 50-58 WR=78.3% (n=23) ← mejor zona
  // RSI1h<35 ya vetado arriba
  if (rsi1h >= 50 && rsi1h < 58) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} zona premium LONG APT (WR 78.3%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi1h >= 42 && rsi1h < 50) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} zona buena LONG (WR 71.4%)`,
      ok: true,
    });
    score += 1;
  } else if (rsi1h >= 35 && rsi1h < 42) {
    checks.push({
      label: `RSI1h ${rsi1h.toFixed(1)} zona baja (WR 56.3%)`,
      ok: true,
    });
  }

  // ── SMC 4h LONG ──────────────────────────────────────────────────────────
  // Backtest: BEARISH WR=63.0% (n=54) vs BULLISH WR=58.5% (n=53) — invertido suave
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BEARISH') {
    checks.push({ label: `SMC 4h BEARISH — APT LONG (WR 63%)`, ok: true });
    score += 1;
  }

  // ── Vol LONG ─────────────────────────────────────────────────────────────
  // Backtest: 1-2x WR=65-67% óptimo
  if (volRatio >= 1.0 && volRatio < 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo LONG (WR 65-67%)`,
      ok: true,
    });
    score += 1;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // ── Mes penalidad LONG ────────────────────────────────────────────────────
  if (monthUTC === 8) {
    checks.push({ label: `Ago LONG débil APT (WR 36.4%)`, ok: false });
    score -= 1;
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
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI15m ${rsi15m.toFixed(1)} RSI1h ${rsi1h.toFixed(1)} ${hourUTC}h`,
  };
}
