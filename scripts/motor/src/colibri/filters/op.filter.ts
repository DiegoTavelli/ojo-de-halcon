/**
 * OPUSDT — Filtro Colibrí v0 (pendiente calibración T1+ET)
 *
 * Estado: SIN CALIBRACIÓN con datos T1+ET reales.
 * Vetos heredados del backtest BB dual v1 (hourUTC/mechaPct, señal universal).
 * Scoring base: vol + btcBias + mecha — misma lógica que filterDefault.
 *
 * Backtest T1+ET 13.2m (sin filtro): N=65, WR=61.5%, $+34.1/mes
 * Veto conocido de BB dual v1: LONG h12 (WR bajo, N suficiente)
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación → calibrar
 * hourUTC, volRatio, mechaPct específicos para T1/ET.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterOP(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 87% WR, LONG 69% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 OP — PASS (SHORT 87% WR, LONG 69% WR)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Vetos duros — validados en BB dual v1, aplicables a cualquier modelo ────
  if (direction === 'LONG' && hourUTC === 12)
    return veto(
      `OP LONG h12 — WR bajo BB dual v1 (pendiente revalidar con T1+ET)`,
    );

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Vol ────────────────────────────────────────────────────────────────────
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

  // ── BTC Bias ───────────────────────────────────────────────────────────────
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

  // ── Mecha ──────────────────────────────────────────────────────────────────
  if (mechaPct >= 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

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
