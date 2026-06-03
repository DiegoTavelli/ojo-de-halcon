/**
 * TIAUSDT — Filtro Colibrí v0 (pendiente calibración ET)
 *
 * Estado: SIN CALIBRACIÓN — N extremadamente bajo.
 * Modelo: ET exclusivo.
 *
 * Backtest ET 13.2m (sin filtro): N=6, WR=83.3%, $+9.1/mes
 * N=6 es ruido estadístico puro — cualquier veto o scoring es sobre-ajuste garantizado.
 * WR 83% con N=6 no tiene significancia estadística.
 *
 * Decisión: PASS total hasta acumular N≥30 trades reales.
 * No aplicar ningún veto ni scoring basado en estos datos.
 *
 * BB dual v1: sin vetos propios registrados.
 *
 * Próximos pasos: populate.ts con trades reales → esperar hasta N≥30 antes de calibrar.
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterTIA(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 71% WR, LONG 64% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 TIA — PASS (SHORT 71% WR, LONG 64% WR)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Sin vetos — N=6 no tiene validez estadística ──────────────────────────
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
