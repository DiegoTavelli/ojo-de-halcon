/**
 * SEIUSDT — Filtro Colibrí v0 (LONG vetado, SHORT base)
 *
 * Estado: LONG VETO TOTAL confirmado en T1+ET. SHORT calibrado v1.
 * Modelo: T1 exclusivo.
 *
 * Backtest T1+ET 13.2m populate.ts:
 *   LONG (30 trades): PnL -$40 → veto total CONFIRMADO en T1+ET
 *   SHORT (17 trades): WR=70.6%, $+5.3/mes — sin filtros adicionales necesarios aún
 *
 * Veto LONG también en filter.types.ts (step 3.6, pre-SMC) para evitar API calls.
 * Próximos pasos: acumular 30+ trades SHORT reales → segmentar hourUTC/vol.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSEI(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 71% WR, LONG 77% WR (Config C 13.2m)
  // NOTA: T1+ET veta LONG en SEI — BB_DUAL_V2 es mean-reversion, LONG es sólido
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 SEI — PASS (SHORT 71% WR, LONG 77% WR)',
    };
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Veto duro LONG — estadísticamente inviable en BB dual v1 ─────────────
  // Confirmado: populate T1+ET 13.2m → 30 trades LONG, PnL -$40.
  // Consistente con BB dual v1. SEI no tiene edge LONG en ningún modelo.
  if (direction === 'LONG')
    return veto(
      `SEI LONG veto total — WR bajo confirmado T1+ET y BB dual v1. SHORT-only.`,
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

  if (btcBias === 'BEARISH') {
    checks.push({ label: 'BTC BEAR alineado SHORT', ok: true });
    score += 2;
  } else if (btcBias === 'NEUTRAL') {
    checks.push({ label: 'BTC NEUTRAL', ok: true });
    score += 1;
  } else {
    checks.push({ label: 'BTC BULL contra SHORT', ok: false });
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
