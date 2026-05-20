/**
 * DOTUSDT — Filtro Colibrí calibrado v1
 * 412 trades 365d | WR 60.7% | PnL +$139 con filtro
 * Quasi SHORTS-only en producción (LONGs con horas malas vetadas).
 * BTC bias desactivado (variante C: mejor PnL sin filtro BTC).
 * Veto mecha≥70%. Veto SHORT 18-19h. Veto LONG 0h/9h/22h.
 *
 * Arquitectura separada SHORT/LONG:
 *   filterDOT_short — lógica validada, no tocar
 *   filterDOT_long  — laboratorio, iterar libremente
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterDOT(s: ColibriSignal): FilterResult {
  return s.direction === 'SHORT' ? filterDOT_short(s) : filterDOT_long(s);
}

function filterDOT_short(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC === 18 || hourUTC === 19)
    return veto(`SHORT DOT cierre americano (${hourUTC}h) — WR 25%, -$14/365d`);
  if (mechaPct >= 70) return veto(`DOT mecha≥70% — WR 46%, -$7.20/365d`);
  if (volRatio < 0.5)
    return veto(`DOT vol<0.5x — señal sin convicción, no entrar`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% limpia (WR 66%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% alta — señal débil`,
      ok: false,
    });
    score -= 1;
  }

  if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x elevado`, ok: true });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  if (rsi15m !== undefined) {
    if (rsi15m >= 60) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} sobrecomprado — favorece SHORT`, ok: true });
      score += 2;
    } else if (rsi15m >= 45 && rsi15m <= 55) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona media`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: false });
    }
  }

  // BTC bias — sin impacto en DOT (variante C: filtro BTC no aporta valor estadístico)

  if ([1, 3, 4, 7, 10, 17].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC óptimo SHORT DOT (WR 77-86%)`,
      ok: true,
    });
    score += 1;
  }

  const threshold = 2;
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= threshold) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
    conviction = 'BAJA';
  } else {
    decision = 'SKIP';
    conviction = 'BAJA';
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');
  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m?.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}

// ── LONG — laboratorio (copy de short como base, iterar libremente) ───────────

function filterDOT_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC === 0 || hourUTC === 9 || hourUTC === 22)
    return veto(
      `LONG DOT hora de colapso (${hourUTC}h) — 0h WR 33%, 9h WR 14%, 22h WR 20%`,
    );
  if (mechaPct >= 70) return veto(`DOT mecha≥70% — WR 46%, -$7.20/365d`);
  if (volRatio < 0.5)
    return veto(`DOT vol<0.5x — señal sin convicción, no entrar`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% limpia (WR 66%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% alta — señal débil`,
      ok: false,
    });
    score -= 1;
  }

  if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x elevado`, ok: true });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  if (rsi15m !== undefined) {
    if (rsi15m >= 40 && rsi15m < 50) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} zona óptima LONG DOT (WR 55%)`,
        ok: true,
      });
      score += 2;
    } else if (rsi15m < 30) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} oversold (WR 55%)`,
        ok: true,
      });
      score += 1;
    } else if (rsi15m >= 30 && rsi15m < 40) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} zona de colapso DOT (WR 46%, -$29)`,
        ok: false,
      });
      score -= 2;
    } else {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
    }
  }

  const threshold = 5;
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= threshold) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
    conviction = 'BAJA';
  } else {
    decision = 'SKIP';
    conviction = 'BAJA';
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');
  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m?.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
