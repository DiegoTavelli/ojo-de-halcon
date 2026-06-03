/**
 * ARBUSDT — Filtro Colibrí v0 (pendiente calibración T1+ET)
 *
 * Estado: SIN CALIBRACIÓN con datos T1+ET reales.
 * Vetos heredados del backtest BB dual v1 (hourUTC/mechaPct, señal universal).
 * Scoring base: vol + btcBias + mecha.
 *
 * Backtest T1+ET 13.2m (sin filtro): N=70, WR=55.7%, $+18.2/mes
 * WR moderado — ARB es candidato prioritario para calibración T1+ET.
 *
 * Vetos conocidos de BB dual v1:
 *   SHORT mecha 10-20%: WR bajo en señales de banda (pendiente revalidar con T1/ET)
 *   LONG h13: WR bajo (pendiente revalidar)
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterARB(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 69% WR, LONG 71% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 ARB — PASS (SHORT 69% WR, LONG 71% WR)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Vetos duros — validados BB dual v1, pendiente revalidar con T1+ET ──────
  if (direction === 'SHORT' && mechaPct >= 10 && mechaPct <= 20)
    return veto(
      `ARB SHORT mecha 10-20% — WR bajo BB dual v1 (pendiente T1+ET)`,
    );
  if (direction === 'LONG' && hourUTC === 13)
    return veto(`ARB LONG h13 — WR bajo BB dual v1 (pendiente T1+ET)`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 3;
  } else if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bueno`, ok: true });
    score += 2;
  } else if (volRatio >= 0.8) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: false });
  }

  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: 'BTC BEAR alineado SHORT', ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: 'BTC BULL alineado LONG', ok: true });
    score += 2;
  } else if (btcBias === 'NEUTRAL') {
    checks.push({ label: 'BTC NEUTRAL', ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} contra dirección`, ok: false });
    score -= 1;
  }

  if (mechaPct >= 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

  // threshold=3: backtest muestra que score bajo (thr=4) bloqueaba ganadores.
  // populate.ts: 16 trades score-bajo con PnL evitado +$20 → threshold demasiado alto.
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
    threshold: 3,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
