/**
 * RUNEUSDT — Filtro Colibrí v0 (pendiente calibración ET)
 *
 * Estado: SIN CALIBRACIÓN con datos ET reales.
 * Modelo: ET exclusivo (solo señales en squeeze activo con toque de banda).
 *
 * Backtest ET 13.2m (sin filtro): N=19, WR=73.7%, $+20.5/mes
 * N muy bajo — solo 19 señales en 13 meses. Alta varianza estadística.
 *
 * ALERTA CRÍTICA — filterDefault DAÑA a RUNE:
 * El filtro default veta señales de vol alto (vol≥1.2 pasa, pero el threshold
 * estricto sin btcBias corta trades de vol≥2-3x que son los mejores de RUNE).
 * Backtest: sin filtro $+20.5/mes | filterDefault $+4.5/mes (Δ -$15.9/mes).
 * Causa: N bajo + vol alto en ET de RUNE → filtro blunt destruye edge.
 *
 * Decisión: SIN veto de vol. Dejar pasar todas las señales ET hasta N≥30.
 * BB dual v1: sin vetos propios registrados (PASS puro).
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación.
 * Prioridad: ALTA (filterDefault actualmente dañaba este símbolo).
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterRUNE(s: ColibriSignal): FilterResult {
  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  // ── Sin vetos duros — N insuficiente para calibrar ────────────────────────
  // El filterDefault dañaba RUNE al cortar señales de vol alto que son las mejores.
  // Con N=19 en 13 meses, cualquier veto tiene alta probabilidad de ser ruido.
  // Scoring informativo sin threshold operativo estricto.

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // Vol sin penalización — en RUNE el vol alto correlaciona con mejor outcome
  if (volRatio >= 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto ET`, ok: true });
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

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}
