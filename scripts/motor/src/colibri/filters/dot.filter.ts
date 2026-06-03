/**
 * DOTUSDT — Filtro Colibrí v2 (analyzer 2026-05-25)
 * SHORTs: veto mecha≥60% (era 70%; N=37 WR 40.5% confirma).
 * LONGs: threshold bajado 5→3, btcBias BULLISH +2, RSI 45-55 corregido,
 *        volRatio>1.5 +2 (era penalizado sin razón; N=37 WR 67.6%).
 *        Veto BULLISH+US (N=21 WR 33.3%) y veto RSI<30 (N=18 WR 33.3%).
 */
import { buildResult, veto } from '../colibri.helpers';
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterDOT(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2: SHORT 78% WR, LONG 74% WR (Config C 13.2m)
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 DOT — PASS (SHORT 78% WR, LONG 74% WR)',
    };
  return s.direction === 'SHORT' ? filterDOT_short(s) : filterDOT_long(s);
}

function filterDOT_short(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (hourUTC === 18 || hourUTC === 19)
    return veto(`SHORT DOT cierre americano (${hourUTC}h) — WR 25%, -$14/365d`);
  if (mechaPct >= 60) return veto(`SHORT DOT mecha≥60% — WR 40.5%, N=37`);
  if (volRatio < 0.5)
    return veto(`DOT vol<0.5x — señal sin convicción, no entrar`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (mechaPct < 30) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% limpia (WR 66%)`,
      ok: true,
    });
    score += 2;
  } else if (mechaPct < 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(0)}% alta — señal débil`,
      ok: false,
    });
    score -= 1;
  }

  if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x elevado`, ok: true });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  if (rsi15m !== undefined) {
    if (rsi15m >= 60) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} sobrecomprado — favorece SHORT`,
        ok: true,
      });
      score += 2;
    } else if (rsi15m >= 45 && rsi15m <= 55) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona media`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: false });
    }
  }

  // BTC bias — sin impacto en DOT (variante C: filtro BTC no aporta valor estadístico)

  // SMC multi-TF — prior razonable sin backtest propio, calibrado como LINK (Δ5pp)
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  const smc1hBias = s.smcContext?.smc1h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH contra SHORT`,
      ok: false,
    });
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

  if ([1, 3, 4, 7, 10, 17].includes(hourUTC)) {
    checks.push({
      label: `${hourUTC}h UTC óptimo SHORT DOT (WR 77-86%)`,
      ok: true,
    });
    score += 1;
  }

  const threshold = 2;
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= threshold) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
    conviction = 'BAJA';
  } else {
    decision = 'SKIP';
    conviction = 'BAJA';
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');
  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m?.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}

// ── LONG v2 — umbral bajado, btcBias BULLISH activado, RSI y vol corregidos ───

function filterDOT_long(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // Vetos duros (N suficiente para confiar)
  if (hourUTC === 0 || hourUTC === 9 || hourUTC === 22)
    return veto(`LONG DOT hora colapso (${hourUTC}h) — WR 33/14/20%`);
  if (mechaPct >= 60) return veto(`LONG DOT mecha≥60% — señal débil`);
  if (volRatio < 0.5) return veto(`DOT vol<0.5x — sin convicción`);
  if (rsi15m < 30) return veto(`LONG DOT RSI<30 — WR 33.3%, N=18`);
  // BULLISH + US = trampa (N=21 WR 33.3%)
  if (btcBias === 'BULLISH' && hourUTC >= 16)
    return veto(`LONG DOT BULLISH+US session — WR 33.3%, N=21`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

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

  // BTC bias — BULLISH es señal real para LONGs (N=81 WR 53.1%, grupos altos >65%)
  if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG DOT`, ok: true });
    score += 2;
  } else if (btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG DOT`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `BTC NEUTRAL`, ok: true });
  }

  // volRatio — >1.5 es zona RELAX (WR 67.6%, N=37 train)
  if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x elevado — LONG fuerte`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: true });
  }

  // mechaPct
  if (mechaPct < 30) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% limpia`, ok: true });
    score += 2;
  } else if (mechaPct < 45) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

  // RSI — zona real confirmada por analyzer (45-55 WR 62.9%, no 40-50)
  if (rsi15m >= 45 && rsi15m < 55) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona óptima LONG (WR 62.9%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 30 && rsi15m < 45) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona baja`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: true });
  }

  const threshold = 3;
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 5) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= threshold) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 0) {
    decision = 'ESPERAR';
    conviction = 'BAJA';
  } else {
    decision = 'SKIP';
    conviction = 'BAJA';
  }

  const ok = checks
    .filter((c) => c.ok)
    .map((c) => `✓ ${c.label}`)
    .join(' | ');
  const fail = checks
    .filter((c) => !c.ok)
    .map((c) => `✗ ${c.label}`)
    .join(' | ');
  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    threshold,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m?.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
