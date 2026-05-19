import type { FilterResult } from './colibri.config';

export function buildResult(
  direction: string,
  volRatio: number,
  mechaPct: number,
  rsi15m: number,
  hourUTC: number,
  btcBias: string,
  checks: { label: string; ok: boolean }[],
  score: number,
): FilterResult {
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 2) {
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
  const reason = `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`;

  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold: 4, // threshold estándar buildResult
    reason,
  };
}

export function veto(reason: string): FilterResult {
  return {
    approved: false,
    decision: 'SKIP',
    conviction: 'VETO',
    score: -99,
    threshold: 4,
    reason: `VETO — ${reason}`,
  };
}
