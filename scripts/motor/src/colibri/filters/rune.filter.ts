/**
 * RUNEUSDT — Filtro Colibrí v0 (pendiente calibración ET)
 *
 * Estado: SIN CALIBRACIÓN con datos ET reales.
 * Modelo: ET exclusivo (solo señales en squeeze activo con toque de banda).
 *
 * Backtest ET 13.2m (sin filtro): N=19, WR=73.7%, $+20.5/mes
 * N muy bajo — solo 19 señales en 13 meses. Alta varianza estadística.
 *
 * ALERTA CRÍTICA confirmada en populate T1+ET 13.2m:
 *   Mecánico: N=76, WR=53.9%, $+4.5/mes
 *   Con filtro (threshold=4): N=58, WR=51.7%, $+1.5/mes → PEOR
 *   Score bajo elimina 18 trades con PnL evitado +$40 → filtro daña
 *   MicroMomentum sobre aprobados: WR cae a 46.2%, PnL -$40/mes → muy dañino
 *
 * Causa: RUNE tiene WR base bajo (53.9%) — el scoring vol+btcBias con threshold alto
 * corta trades de vol moderado que son los que tiene RUNE (no tiene vol extremo).
 *
 * Decisión: threshold=1 (casi PASS total) hasta acumular 30+ trades reales.
 * El scoring es informativo pero no veta — solo los extremos negativos (score<0) skip.
 * MicroMomentum desactivado en populate para RUNE (daña más que ayuda con N bajo).
 *
 * Próximos pasos: acumular trades reales → segmentar por dir/hora/vol cuando N≥30.
 */
import { buildResult } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterRUNE(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 60% WR, LONG 73% WR (Config C 13.2m) — N bajo para veto SHORT
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason:
        'BB_DUAL_V2 RUNE — PASS (SHORT 60% WR, LONG 73% WR — monitorear SHORT)',
    };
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

  // threshold=1: con N=76 y WR base 53.9%, filtros estrictos destruyen el edge.
  // Score informativo — solo score<0 (vol bajo + btcBias contra) hace SKIP.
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
  if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 1) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ENTRAR';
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
    threshold: 1,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
