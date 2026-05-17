import type { HalconFilterResult } from './halcon.types';

export function buildHalconResult(
  direction: string,
  volRatio: number,
  rsi15m: number,
  hourUTC: number,
  checks: { label: string; ok: boolean }[],
  score: number,
): HalconFilterResult {
  // Umbrales distintos por dirección (backtest: SHORT WR 64% vs LONG WR 46%)
  const isShort = direction === 'SHORT';
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';

  if (isShort) {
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
  } else {
    // LONGs necesitan barra más alta (WR mecánica 18pp menor)
    if (score >= 7) {
      decision = 'ENTRAR';
      conviction = 'ALTA';
    } else if (score >= 5) {
      decision = 'ENTRAR';
      conviction = 'MEDIA';
    } else if (score >= 3) {
      decision = 'ESPERAR';
      conviction = 'BAJA';
    } else {
      decision = 'SKIP';
      conviction = 'BAJA';
    }
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');
  const reason = `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x RSI ${rsi15m.toFixed(1)} ${hourUTC}h`;

  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    reason,
  };
}

export function halconVeto(reason: string): HalconFilterResult {
  return {
    approved: false,
    decision: 'SKIP',
    conviction: 'VETO',
    score: -99,
    reason: `🚫 SKIP — ${reason}`,
  };
}
