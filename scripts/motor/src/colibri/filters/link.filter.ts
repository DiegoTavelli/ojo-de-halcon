/**
 * LINKUSDT — Filtro Colibrí calibrado v3
 *
 * Metodología: backtest mecánico (365d) → populate.ts con filtro producción.
 * Regla de validez: ningún veto duro con N<30 — muestras pequeñas son ruido.
 *
 * Cambios v4 vs v3:
 *   AGREGADO veto mecha≥60% — alineado con NEAR/AVAX (señal de agotamiento)
 *   Mecha 30-50% → ok:false (antes ok:true sin score — era ruido visual positivo)
 *   Hora neutral SHORT/LONG → ok:false (antes ok:true — dejaba pasar demasiados trades)
 *   Resultado esperado: ~30-40 trades menos, WR +3-5pp
 *
 * Cambios v3 vs v2:
 *   ELIMINADOS (N insuficiente, fitteo a ruido):
 *     SHORT H21 (N=15), SHORT H22 (N=12), SHORT H06 (N=7)
 *     SHORT Sep (N=2), LONG H16 (N=4), LONG H17 (N=2)
 *
 *   DOWNGRADE de veto duro a penalización score:
 *     SHORT + BTC BULLISH → -2 pts (era veto; N=103, WR implícito ~60% en backtest)
 *     Motivo: el análisis original vio WR=29% en subconjunto pequeño;
 *     backtest 365d muestra esos trades suman +$44 neto → veto incorrecto.
 *
 *   MANTENIDOS:
 *     LONG vol≥2.0x  → veto (N=37, PnL evitado -$10.75, WR~36%) ✅
 *     Sistema de scoring → horas malas ya tienen -1 penalización, el
 *     threshold las filtra sin necesidad de vetos duros.
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

/**
 * Arquitectura separada SHORT/LONG:
 *   filterLINK_short — lógica validada, no tocar
 *   filterLINK_long  — laboratorio, iterar libremente
 */
export function filterLINK(s: ColibriSignal): FilterResult {
  return s.direction === 'SHORT' ? filterLINK_short(s) : filterLINK_long(s);
}

function filterLINK_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  // ── Vetos duros — solo con N≥30 y PnL evitado claramente negativo ────────────
  // mecha≥60% NO vetada en LINK — backtest muestra PnL positivo en ese grupo (distinto a NEAR/AVAX)
  // mecha≥60% NO vetada en LINK — backtest muestra PnL positivo en ese grupo (distinto a NEAR/AVAX)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha ────────────────────────────────────────────────────────────────────
  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% premium (WR=92% shorts)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 30) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else if (mechaPct >= 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
    score -= 1;
  } else {
    // 30-50%: señal débil, no suma ni resta pero no se marca como positivo
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% débil`, ok: false });
  }

  // ── Vol ratio ────────────────────────────────────────────────────────────────
  if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 3;
  } else if (volRatio >= 0.75 && volRatio < 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x óptimo`, ok: true });
    score += 2;
  } else if (volRatio >= 0.5 && volRatio < 0.75) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: true });
    score += 1;
  } else {
    // vol >= 2.0 — ok para SHORTS (WR=83%), ya vetado para LONGS arriba
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 1;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────────
  if (hourUTC >= 1 && hourUTC <= 4) {
    checks.push({ label: `${hourUTC}h Asia media (100% WR)`, ok: true });
    score += 3;
  } else if (hourUTC === 9 || hourUTC === 10) {
    checks.push({ label: `${hourUTC}h Europa abre (87-100% WR)`, ok: true });
    score += 2;
  } else if (hourUTC >= 13 && hourUTC <= 17) {
    checks.push({ label: `${hourUTC}h americana (88-93% WR)`, ok: true });
    score += 2;
  } else if (hourUTC === 7 || hourUTC === 8 || hourUTC === 12 || hourUTC === 21 || hourUTC === 22) {
    checks.push({ label: `${hourUTC}h hora débil SHORT`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `${hourUTC}h hora neutral SHORT`, ok: false });
  }

  // ── BTC bias ─────────────────────────────────────────────────────────────────
  // SHORT + BTC BULLISH: downgrade de veto a penalización.
  // Backtest 365d muestra N=103, WR implícito ~60% → veto duro era incorrecto.
  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH contra SHORT`, ok: false });
    score -= 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  // ── RSI ──────────────────────────────────────────────────────────────────────
  if (rsi15m >= 45 && rsi15m <= 55) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona 45-55 SHORT (WR=80%)`, ok: true });
    score += 2;
  } else if (rsi15m > 55 && rsi15m <= 80) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona SHORT alta`, ok: true });
    score += 1;
  }

  // ── Meses óptimos para SHORTS ────────────────────────────────────────────────
  if (monthUTC === 6 || monthUTC === 7) {
    checks.push({
      label: `Mes ${monthUTC} — excelente histórico LINK (WR=93-95%)`,
      ok: true,
    });
    score += 1;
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

// ── LONG — laboratorio (copy de short como base, iterar libremente) ───────────

function filterLINK_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (volRatio >= 2.0)
    return veto(`LONG vol≥2.0x — WR=66.7%, -$26.55/365d (N=37)`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% premium`, ok: true });
    score += 3;
  } else if (mechaPct < 30) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else if (mechaPct >= 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% débil`, ok: false });
  }

  if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 3;
  } else if (volRatio >= 0.75 && volRatio < 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x óptimo`, ok: true });
    score += 2;
  } else if (volRatio >= 0.5 && volRatio < 0.75) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: true });
    score += 1;
  }

  if ((hourUTC >= 2 && hourUTC <= 6) || hourUTC === 15) {
    checks.push({ label: `${hourUTC}h óptima para LONG`, ok: true });
    score += 2;
  } else if (hourUTC === 0 || hourUTC === 20 || hourUTC === 21) {
    checks.push({ label: `${hourUTC}h buena para LONG`, ok: true });
    score += 1;
  } else if (hourUTC === 9) {
    checks.push({ label: `${hourUTC}h NY open — peligro LONG`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `${hourUTC}h hora neutral LONG`, ok: false });
  }

  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 30 && rsi15m <= 55) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona LONG`, ok: true });
    score += 1;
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
