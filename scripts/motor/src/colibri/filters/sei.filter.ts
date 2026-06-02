/**
 * SEIUSDT — Filtro Colibrí v0 (LONG vetado, SHORT base)
 *
 * Estado: LONG con datos suficientes de BB dual v1 — VETO TOTAL validado.
 *         SHORT pendiente calibración T1 con datos reales.
 * Modelo: T1 exclusivo.
 *
 * Backtest T1 13.2m (sin filtro): N=42, WR=57.1%, $+13.6/mes
 * SEI LONG (BB dual v1): WR sistemáticamente bajo — VETO TOTAL heredado.
 * SEI SHORT: solo modelo T1, pocos datos aún para calibración propia.
 *
 * Próximos pasos: populate.ts SHORT con 30+ trades reales → calibrar.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSEI(s: ColibriSignal): FilterResult {
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Veto duro LONG — estadísticamente inviable en BB dual v1 ─────────────
  // Pendiente revalidar específicamente con T1, pero mantener hasta N≥30 reales.
  if (direction === 'LONG')
    return veto(`SEI LONG veto total — WR bajo sistemático en BB dual v1 (pendiente T1 revalidar con 30+ trades)`);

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

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}
