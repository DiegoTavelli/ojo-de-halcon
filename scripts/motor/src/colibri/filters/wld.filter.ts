/**
 * WLDUSDT — Filtro Colibrí v0 (pendiente calibración T1)
 *
 * Estado: SIN CALIBRACIÓN con datos T1 reales.
 * Modelo: T1 exclusivo (solo sqzEnd señales).
 * Scoring base: vol + btcBias + mecha — veto LONG vol 2-3x heredado de BB dual v1.
 *
 * Backtest T1 13.2m (sin filtro): N=60, WR=60.0%, $+27.3/mes
 * filterDefault no cambia resultado para WLD (Δ$0) — veto vol 2-3x no aplica frecuentemente.
 *
 * Veto conocido BB dual v1: LONG vol 2-3x WR bajo
 * Nota: WLD tiene squeezes largos (dur=89 activo al 2026-06-02).
 * Cuando dispare T1, validar con populate.ts si el veto vol 2-3x sigue válido.
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterWLD(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 64% WR, LONG 70% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 WLD — PASS (SHORT 64% WR, LONG 70% WR)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Veto BB dual v1 — pendiente revalidar con T1 ──────────────────────────
  if (direction === 'LONG' && volRatio >= 2.0 && volRatio <= 3.0)
    return veto(
      `WLD LONG vol 2-3x — WR bajo BB dual v1 (pendiente T1 revalidar)`,
    );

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
