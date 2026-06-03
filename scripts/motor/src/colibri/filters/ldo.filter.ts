/**
 * LDOUSDT — Filtro Colibrí v0 (pendiente calibración T1+ET)
 *
 * Estado: SIN CALIBRACIÓN con datos T1+ET reales.
 * Vetos heredados del backtest BB dual v1.
 * Scoring base: vol + btcBias + mecha.
 *
 * Backtest T1+ET 13.2m (sin filtro): N=84, WR=54.8%, $+18.2/mes
 * WR bajo para el modelo — LDO es candidato prioritario para calibración.
 *
 * Vetos conocidos de BB dual v1:
 *   h16 ambas dirs: WR bajo (LDO tiene comportamiento anómalo en ese horario)
 *   LONG h22: WR bajo
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación urgente.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterLDO(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 59% WR, LONG 58% WR (Config C 13.2m) — el más débil del portfolio
  // N bajo para veto duro. Monitorear con datos reales antes de calibrar.
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'BAJA',
      score: 3,
      threshold: 3,
      reason:
        'BB_DUAL_V2 LDO — PASS marginal (SHORT 59% WR, LONG 58% WR — monitorear)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Vetos duros — validados BB dual v1 ────────────────────────────────────
  if (hourUTC === 16)
    return veto(`LDO h16 ambas dirs — WR bajo BB dual v1 (pendiente T1+ET)`);
  if (direction === 'LONG' && hourUTC === 22)
    return veto(`LDO LONG h22 — WR bajo BB dual v1 (pendiente T1+ET)`);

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
