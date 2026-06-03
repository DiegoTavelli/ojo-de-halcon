/**
 * PENDLEUSDT — Filtro Colibrí v1 (SHORT vetado, LONG base)
 *
 * Estado: SHORT con calibración suficiente — VETO TOTAL validado.
 *         LONG pendiente calibración T1+ET con datos reales.
 *
 * Backtest T1+ET 13.2m (sin filtro): N=51, WR=56.9%, $+15.9/mes
 * PENDLE SHORT: WR 41% (N=17) — sistémicamente perdedor. VETO TOTAL.
 * PENDLE LONG: datos insuficientes para vetos específicos aún.
 *
 * El VETO SHORT también está en bb-ema-filters/filter.types.ts como
 * primera línea de defensa antes del filtro per-símbolo.
 * Ambas capas son necesarias por redundancia — este archivo es la fuente
 * de verdad para el scoring y los logs del motor.
 *
 * Vetos conocidos de BB dual v1 (LONG):
 *   LONG h14: WR bajo
 *
 * Próximos pasos: populate.ts LONG con 30+ trades reales → calibrar.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterPENDLE(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 78% WR, LONG 60% WR (Config C 13.2m)
  // NOTA: T1+ET veta SHORT — BB_DUAL_V2 invierte: SHORT sólido, LONG marginal
  if (s.source === 'BB_DUAL_V2') {
    if (s.direction === 'LONG')
      return {
        approved: false,
        decision: 'SKIP',
        conviction: 'VETO',
        score: -1,
        threshold: 3,
        reason: 'BB_DUAL_V2 PENDLE LONG — VETO (60% WR, marginal)',
      };
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 PENDLE SHORT — PASS (78% WR)',
    };
  }
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Veto duro SHORT — estadísticamente inviable ───────────────────────────
  if (direction === 'SHORT')
    return veto(
      `PENDLE SHORT veto total — WR 41% (N=17), sistémicamente perdedor`,
    );

  // ── Veto duro LONG h14 ────────────────────────────────────────────────────
  if (hourUTC === 14)
    return veto(`PENDLE LONG h14 — WR 33% (N=6) BB dual v1 (pendiente T1+ET)`);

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

  if (btcBias === 'BULLISH') {
    checks.push({ label: 'BTC BULL alineado LONG', ok: true });
    score += 2;
  } else if (btcBias === 'NEUTRAL') {
    checks.push({ label: 'BTC NEUTRAL', ok: true });
    score += 1;
  } else {
    checks.push({ label: 'BTC BEAR contra LONG', ok: false });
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
