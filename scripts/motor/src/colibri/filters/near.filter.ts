/**
 * NEARUSDT — Filtro Colibrí calibrado v4
 *
 * Metodología: backtest mecánico (365d) → populate.ts con filtro producción.
 * Regla de validez: ningún veto duro con N<30 — muestras pequeñas son ruido.
 *
 * Cambios v4:
 *   SMC 4h BULLISH → +1 (NEAR invertido: WR 83.3% BULLISH vs 65.8% BEARISH, N=48/76)
 *   SMC 4h BEARISH → -1 (bloquea 20 trades WR=55%, bien por debajo del 72.7% medio)
 *   Resultado simulado: N=112, WR=75.0%, PnL=$112 (vs base N=128, WR=72.7%, PnL=$116)
 *   Hipótesis: NEAR tiene dinámicas de mean-reversion fuertes — el filtro base es tan
 *   selectivo que cuando dispara SHORT con 4h BULLISH, es señal de agotamiento genuina.
 *
 * Cambios v3 vs v2:
 *   ELIMINADO bonus meses Feb/Mar/Sep:
 *     N insuficiente por mes individual. Degradación WR 76% → 58% en últimos
 *     47d confirmó over-fit al período de calibración.
 *
 *   VETO vol < 0.2x (v4):
 *     Penalidad -3 descartada (costaba $28 PnL en backtest). Veto duro solo en el
 *     extremo más bajo: señal fantasma sin participación real. Costo $0 en 365d.
 *     Caso disparador: NEAR 2026-05-19 vol=0.18, score=3, SL hit en 8 min.
 *
 *   THRESHOLD bajado de 4 a 3:
 *     Con threshold=4: 137 trades, WR 75.2%, PnL +$160
 *     Con threshold=3: 189 trades, WR 71.4%, PnL +$188 ← mejor PnL absoluto
 *     Score bajo residual (N=100) tiene WR ~59% → correctamente bloqueado.
 *     Revertir a 4 si en producción WR cae sostenidamente por debajo de 65%.
 *
 *   MANTENIDOS (N sólido, señal clara):
 *     mecha≥60%    → veto (N=63, PnL evitado -$43.56, WR 41.6%) ✅
 *     21h-24h      → veto (N=53, PnL evitado -$26.40, WR 39.6%) ✅
 *     BTC bias     → desactivado (variante C: +63 trades, +$12 PnL vs variante A)
 *
 * Resultados v3 (365d):
 *   189 aprobados | WR 71.4% | PnL +$188.80 vs mecánico +$138.04
 *   SHORTS: 126 | WR 73.0% | PnL +$168.98
 *   LONGS:   63 | WR 68.3% | PnL +$19.82
 */
import { veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

/**
 * Arquitectura separada SHORT/LONG:
 *   filterNEAR_short — lógica validada, no tocar
 *   filterNEAR_long  — laboratorio, iterar libremente
 */
export function filterNEAR(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 83% WR, LONG 70% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 NEAR — PASS (SHORT 83% WR, LONG 70% WR)',
    };
  return s.direction === 'SHORT' ? filterNEAR_short(s) : filterNEAR_long(s);
}

function filterNEAR_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros — N≥30 y PnL evitado claramente negativo ─────────────────────
  if (hourUTC >= 21)
    return veto(`NEAR ambas dirs 21h-24h — WR 39.6%, -$26.40/365d (N=53)`);
  if (mechaPct >= 60)
    return veto(`NEAR mecha≥60% — WR 41.6%, -$43.56/365d (N=63)`);
  if (volRatio < 0.2)
    return veto(`NEAR vol<0.2x — señal fantasma sin participación real`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Vol ratio — señal principal de NEAR (invertida vs SOL) ───────────────────
  if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo NEAR (WR 61%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 2.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x impulso (WR 69%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x moderado-alto`,
      ok: true,
    });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x débil NEAR (WR 47.8%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // ── Mecha ────────────────────────────────────────────────────────────────────
  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia (WR 72.6%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% spike 40-60%`,
      ok: false,
    });
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────────
  if (hourUTC >= 15 && hourUTC < 18) {
    checks.push({
      label: `${hourUTC}h mejor sesión NEAR (WR 65.2%)`,
      ok: true,
    });
    score += 2;
  } else if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `${hourUTC}h asiática tardía (WR 67.5%)`, ok: true });
    score += 2;
  } else if (hourUTC >= 6 && hourUTC < 15) {
    checks.push({ label: `${hourUTC}h europea/mañana americana`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `${hourUTC}h horario moderado`, ok: true });
  }

  // ── RSI ──────────────────────────────────────────────────────────────────────
  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte NEAR`,
      ok: true,
    });
    score += 1;
  }

  // ── BTC bias — desactivado (variante C validada) ──────────────────────────────

  // ── SMC multi-TF — NEAR tiene efecto INVERTIDO vs AVAX/LINK ──────────────────
  // Backtest 365d (aprobados): smc4h BULLISH→WR 83.3% vs BEARISH→65.8% (Δ-17.5pp, N=48/76)
  // BULLISH 4h en NEAR = señal de agotamiento genuina (mean-reversion fuerte)
  // BEARISH 4h = peor contexto para SHORTs, penalizar
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH — NEAR mean-reversion (WR 83.3%)`,
      ok: true,
    });
    score += 1;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH contra SHORT NEAR (WR 65.8%)`,
      ok: false,
    });
    score -= 1;
  }

  // ── Threshold asimétrico ──────────────────────────────────────────────────────
  // score ≥ 3 → ENTRAR (vs buildResult estándar que usa 4)
  // Justificación: sin el bonus de meses, trades borderline de score=3 tienen
  // WR ~69% en 365d. PnL sube de +$160 a +$188 vs mecánico +$138.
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
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 3) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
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
    threshold: 3,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}

// ── LONG — laboratorio (copy de short como base, iterar libremente) ───────────

// ── LONG v1 — calibrado con análisis 146 trades reales 365d ──────────────────
// Diferencias vs copy-short:
//   14h veto duro — peor hora (PnL=-$28.50, N=16, WR=50% con avg loss mayor)
//   21h-23h veto heredado del short — aplica también a longs
//   Mecha: 40-60% es la mejor zona (WR 68%, +$28) — opuesto al short
//   RSI: 40-50 premium (+$28), <30 sorpresivamente bueno (WR 73%), 50-60 malo (-$24.50)
//   Vol: 1-2x mejor para longs (WR 66%), >2x WR ok pero PnL negativo
//   BTC bias: no diferencia entre BULLISH/NEUTRAL — no se usa

function filterNEAR_long(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (hourUTC === 14)
    return veto(`NEAR LONG 14h — peor hora, PnL=-$28.50 N=16`);
  if (hourUTC >= 21)
    return veto(`NEAR ambas dirs 21h-24h — WR 39.6%, -$26.40/365d (N=53)`);
  if (mechaPct >= 60)
    return veto(`NEAR mecha≥60% — WR 47%, -$21.25/365d (N=30)`);
  if (volRatio < 0.2)
    return veto(`NEAR vol<0.2x — señal fantasma sin participación real`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Vol — 1-2x es la zona óptima para longs NEAR ─────────────────────────
  if (volRatio >= 1.0 && volRatio < 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo LONG (WR 66%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x alto (WR 82% en longs filtrados)`,
      ok: true,
    });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x débil (WR 48%)`,
      ok: false,
    });
    score -= 2;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // ── Mecha — 40-60% es la mejor zona para longs NEAR ─────────────────────
  if (mechaPct >= 40 && mechaPct < 60) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% óptima LONG NEAR (WR 68%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% baja`, ok: true });
    score += 1;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% extrema`, ok: false });
    score -= 1;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────
  if (hourUTC === 1) {
    checks.push({
      label: `${hourUTC}h excelente LONG NEAR (WR 86%)`,
      ok: true,
    });
    score += 3;
  } else if (hourUTC === 13) {
    checks.push({ label: `${hourUTC}h buena LONG NEAR (WR 75%)`, ok: true });
    score += 2;
  } else if (hourUTC === 22 || hourUTC === 9) {
    checks.push({ label: `${hourUTC}h débil LONG NEAR (WR 33%)`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // ── RSI 15m — zona 40-50 es premium para longs NEAR ──────────────────────
  if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} premium LONG NEAR (WR 61%)`,
      ok: true,
    });
    score += 3;
  } else if (rsi15m < 30) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} oversold — bueno NEAR (WR 73%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 50 && rsi15m <= 60) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} alto — malo para LONG NEAR`,
      ok: false,
    });
    score -= 2;
  } else if (rsi15m > 60) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} sobrecomprado`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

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
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 3) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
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
    threshold: 3,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
