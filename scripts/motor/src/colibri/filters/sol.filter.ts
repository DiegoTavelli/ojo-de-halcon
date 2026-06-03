/**
 * SOLUSDT — Filtro Colibrí calibrado v3
 * Veto SHORT 21h+, SHORT+BTC_BEARISH 0-6h, LONG 07-08h, LONG BTC NEUTRAL, LONG BTC BEARISH (WR 33%, N=24).
 *
 * Arquitectura separada SHORT/LONG:
 *   filterSOL_short — lógica validada, no tocar
 *   filterSOL_long  — laboratorio, iterar libremente
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterSOL(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 67% WR, LONG 78% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'MEDIA',
      score: 4,
      threshold: 3,
      reason: 'BB_DUAL_V2 SOL — PASS (SHORT 67% WR, LONG 78% WR)',
    };
  return s.direction === 'SHORT' ? filterSOL_short(s) : filterSOL_long(s);
}

function filterSOL_short(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC >= 21) return veto(`SHORT 21h-24h UTC — WR 39.1%, -$4.66/365d`);
  // SHORT+BTC_BULLISH 18h+ — REMOVIDO: N=12, PnL evitado $0.00 — sin beneficio estadístico.
  if (btcBias === 'BEARISH' && hourUTC < 6)
    return veto(`SHORT+BTC_BEARISH 0-6h — WR 40%, -$12/365d`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo (WR 64%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  } else if (volRatio < 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: false });
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 72%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% spike`, ok: false });
  }

  if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `${hourUTC}h asiática tardía (WR 70%)`, ok: true });
    score += 2;
  } else if (hourUTC >= 12 && hourUTC < 21) {
    checks.push({ label: `${hourUTC}h europea/americana`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `${hourUTC}h madrugada asiática`, ok: true });
  }

  if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  // SMC multi-TF — prior razonable sin backtest propio, calibrado como LINK (Δ5pp)
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  const smc1hBias = s.smcContext?.smc1h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({ label: `SMC 4h BULLISH contra SHORT`, ok: false });
    score -= 1;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({ label: `SMC 4h BEARISH acompaña SHORT`, ok: true });
    score += 1;
  }
  if (smc1hBias === 'BULLISH' && smc4hBias !== 'BULLISH') {
    checks.push({
      label: `SMC 1h BULLISH (4h neutral/bear) — señal mixta`,
      ok: false,
    });
    score -= 1;
  } else if (smc1hBias === 'BEARISH' && smc4hBias === 'BEARISH') {
    checks.push({ label: `SMC 1h+4h alineados BEARISH`, ok: true });
    score += 1;
  }

  if (rsi15m >= 40 && rsi15m <= 70) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} óptimo`, ok: true });
    score += 1;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} débil`, ok: false });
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

// ── LONG v1 — calibrado con análisis 161 trades reales 365d ──────────────────
// Cambios vs copy-short:
//   BTC NEUTRAL vetado (WR 38%, -$8 N=16)
//   BTC BULLISH +3 (era +2) — señal dominante, +$51 de 142 trades
//   Horas 07h-08h vetadas (WR 42-45%, N=42)
//   Hora 06h liberada (WR 70%, N=20) — era veto heredado del short
//   RSI 50-60 +3 (WR 80%), 40-50 +2, 30-40 +0 (ya no penaliza)
//   Mecha: 20-40% +2 (WR 59% > mecha <20% WR 56%), <20% +1

function filterSOL_long(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (hourUTC === 7 || hourUTC === 8)
    return veto(`LONG SOL 07-08h UTC — WR 42-45%, N=42`);
  if (btcBias === 'NEUTRAL')
    return veto(`LONG SOL BTC NEUTRAL — WR 38%, -$8/365d (N=16)`);
  if (btcBias === 'BEARISH')
    return veto(`LONG SOL BTC BEARISH — WR 33%, -$16/365d (N=24)`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Vol ratio — sin diferencia clara entre buckets, mantener referencia ───
  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x óptimo (WR 62%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  } else if (volRatio < 2.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 1;
  }

  // ── Mecha — 20-40% es la mejor zona para longs ────────────────────────────
  if (mechaPct >= 20 && mechaPct < 40) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% óptima LONG (WR 59%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% baja`, ok: true });
    score += 1;
  } else if (mechaPct < 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% alta`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% extrema`, ok: true });
    score += 1;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────
  if (hourUTC === 10 || hourUTC === 6) {
    checks.push({
      label: `${hourUTC}h excelente LONG SOL (WR 70-71%)`,
      ok: true,
    });
    score += 3;
  } else if (hourUTC === 12 || hourUTC === 13) {
    checks.push({ label: `${hourUTC}h buena LONG SOL (WR 68-69%)`, ok: true });
    score += 2;
  } else if (hourUTC === 5 || hourUTC === 11 || hourUTC === 14) {
    checks.push({ label: `${hourUTC}h débil LONG SOL (WR 40-50%)`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // ── BTC bias — señal dominante para longs ────────────────────────────────
  if (btcBias === 'BULLISH') {
    checks.push({
      label: `BTC BULLISH acompaña LONG (WR 61%, +$51)`,
      ok: true,
    });
    score += 3;
  } else {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  }

  // SMC multi-TF — prior razonable sin backtest propio, calibrado como LINK (Δ5pp)
  const smc4hBiasL = s.smcContext?.smc4h?.swingBias;
  const smc1hBiasL = s.smcContext?.smc1h?.swingBias;
  if (smc4hBiasL === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH contra LONG (estructura bajista)`,
      ok: false,
    });
    score -= 1;
  } else if (smc4hBiasL === 'BULLISH') {
    checks.push({ label: `SMC 4h BULLISH acompaña LONG`, ok: true });
    score += 1;
  }
  if (smc1hBiasL === 'BEARISH' && smc4hBiasL !== 'BEARISH') {
    checks.push({
      label: `SMC 1h BEARISH (4h neutral/bull) — señal mixta`,
      ok: false,
    });
    score -= 1;
  } else if (smc1hBiasL === 'BULLISH' && smc4hBiasL === 'BULLISH') {
    checks.push({ label: `SMC 1h+4h alineados BULLISH`, ok: true });
    score += 1;
  }

  // ── RSI 15m — zona 40-60 es la más rentable para longs ───────────────────
  if (rsi15m >= 50 && rsi15m <= 60) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} momentum alcista (WR 80%)`,
      ok: true,
    });
    score += 3;
  } else if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona óptima LONG`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} oversold — neutro`,
      ok: true,
    });
  } else if (rsi15m < 30) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} extremo`, ok: false });
    score -= 1;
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
