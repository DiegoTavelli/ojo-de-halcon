/**
 * DOTUSDT — Filtro Colibrí calibrado v1
 * 412 trades 365d | WR 60.7% | PnL +$139 con filtro
 * Quasi SHORTS-only en producción (LONGs con horas malas vetadas).
 * BTC bias desactivado (variante C: mejor PnL sin filtro BTC).
 * Veto mecha≥70%. Veto SHORT 18-19h. Veto LONG 0h/9h/22h.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterDOT(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (
    direction === 'LONG' &&
    (hourUTC === 0 || hourUTC === 9 || hourUTC === 22)
  )
    return veto(
      `LONG DOT hora de colapso (${hourUTC}h) — 0h WR 33%, 9h WR 14%, 22h WR 20%`,
    );
  if (direction === 'SHORT' && (hourUTC === 18 || hourUTC === 19))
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
    if (direction === 'SHORT' && rsi15m >= 60) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} sobrecomprado — favorece SHORT`,
        ok: true,
      });
      score += 2;
    } else if (direction === 'LONG' && rsi15m <= 40) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} sobrevendido — favorece LONG`,
        ok: true,
      });
      score += 2;
    } else if (rsi15m >= 45 && rsi15m <= 55) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona media`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: false });
    }
  }

  // BTC bias — sin impacto en DOT (variante C: filtro BTC no aporta valor estadístico)

  if (direction === 'SHORT' && [1, 3, 4, 7, 10, 17].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC óptimo SHORT DOT (WR 77-86%)`,
      ok: true,
    });
    score += 1;
  }

  // SHORTs: threshold 2 (amplio histórico positivo, WR 62%)
  // LONGs: threshold 4 — subido de 3 (entrada a score 3 con BTC sin filtro = señal débil en contexto bajista)
  const threshold = direction === 'SHORT' ? 2 : 4;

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
  const reason = `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m?.toFixed(1)} ${hourUTC}h ${btcBias}`;

  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold,
    reason,
  };
}
