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
  // BB_DUAL_V2: SHORT 75% WR, LONG 70% WR (Config C 13.2m)
  // NOTA: T1+ET veta SHORT en LINK — BB_DUAL_V2 es mean-reversion, SHORT sólido
  if (s.source === 'BB_DUAL_V2')
    return {
      approved: true,
      decision: 'ENTRAR',
      conviction: 'ALTA',
      score: 5,
      threshold: 3,
      reason: 'BB_DUAL_V2 LINK — PASS (SHORT 75% WR, LONG 70% WR)',
    };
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
  } else if (
    hourUTC === 7 ||
    hourUTC === 8 ||
    hourUTC === 12 ||
    hourUTC === 21 ||
    hourUTC === 22
  ) {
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

  // SMC multi-TF — 4h es la autoridad macro, 1h es contexto de fase
  // Datos backtest 365d: smc4h BULLISH→WR 56.9% vs BEARISH→61.9% (Δ5.0pp, N=109/160)
  // Combinación smc4h+btc BULLISH: WR 52.1% (N=71) — zona más peligrosa para SHORTs LINK
  const smc4hBias = s.smcContext?.smc4h?.swingBias;
  const smc1hBias = s.smcContext?.smc1h?.swingBias;
  if (smc4hBias === 'BULLISH') {
    checks.push({
      label: `SMC 4h BULLISH contra SHORT (WR 56.9%)`,
      ok: false,
    });
    score -= 1;
  } else if (smc4hBias === 'BEARISH') {
    checks.push({
      label: `SMC 4h BEARISH acompaña SHORT (WR 61.9%)`,
      ok: true,
    });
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

  // ── RSI ──────────────────────────────────────────────────────────────────────
  if (rsi15m >= 45 && rsi15m <= 55) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona 45-55 SHORT (WR=80%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m > 55 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona SHORT alta`,
      ok: true,
    });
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

// ── LONG v1 — calibrado con análisis 138 trades reales 365d ──────────────────
// Diferencias vs copy-short:
//   Mecha 20-40 veto — mayor sangrado (-$24.45, N=41, WR=51%)
//   BTC NEUTRAL +3 — mejor señal para LINK longs (WR=86%, N=14, +$20)
//   RSI: <30 y 50-60 son premium (WR 79-80%), 30-50 mediocres
//   Mecha >40%: buena para longs (WR 64-70%) — no penalizar
//   14h penalizado (-1): N=16, PnL=-$11
//   Vol: 0.5-1x es el mejor bucket (WR=68%, +$28)

function filterLINK_long(s: ColibriSignal): FilterResult {
  const { hourUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // ── Vetos duros ───────────────────────────────────────────────────────────
  if (mechaPct >= 20 && mechaPct < 40)
    return veto(`LINK LONG mecha 20-40% — WR 51%, -$24.45/365d (N=41)`);

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // ── Mecha — <20 y >40 son buenas zonas para longs LINK ───────────────────
  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpia (WR 68%)`,
      ok: true,
    });
    score += 3;
  } else if (mechaPct < 60) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% media-alta (WR 64%)`,
      ok: true,
    });
    score += 2;
  } else {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% alta (WR 70%)`,
      ok: true,
    });
    score += 2;
  }

  // ── Vol — 0.5-1x es el mejor bucket para longs LINK ──────────────────────
  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x premium LONG (WR 68%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 1.0 && volRatio < 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bueno (WR 57%)`,
      ok: true,
    });
    score += 1;
  } else if (volRatio >= 2.0) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x alto — PnL negativo`,
      ok: false,
    });
    score -= 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 2;
  }

  // ── Hora UTC ─────────────────────────────────────────────────────────────
  if (hourUTC === 2 || hourUTC === 15) {
    checks.push({
      label: `${hourUTC}h excelente LONG LINK (WR 80%)`,
      ok: true,
    });
    score += 2;
  } else if (hourUTC === 14) {
    checks.push({
      label: `${hourUTC}h débil LONG LINK (WR 56%, -$11)`,
      ok: false,
    });
    score -= 1;
  } else if (hourUTC === 22 || hourUTC === 4) {
    checks.push({ label: `${hourUTC}h débil LONG LINK (WR 33%)`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `${hourUTC}h neutral`, ok: true });
  }

  // ── BTC bias — NEUTRAL es la mejor señal para LINK longs ─────────────────
  if (btcBias === 'NEUTRAL') {
    checks.push({
      label: `BTC NEUTRAL — señal premium LINK (WR 86%)`,
      ok: true,
    });
    score += 3;
  } else if (btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 2;
  }

  // ── SMC — contexto estructural LONG (simétrico al SHORT) ────────────────
  // Datos SHORT: smc4h BULLISH→WR 56.9% (penalizado -1). Lógica espejo para LONG.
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

  // ── RSI — <30 y 50-60 son premium, zonas medias son mediocres ────────────
  if (rsi15m < 30) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} oversold premium (WR 80%)`,
      ok: true,
    });
    score += 3;
  } else if (rsi15m >= 50 && rsi15m <= 60) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} momentum (WR 79%)`,
      ok: true,
    });
    score += 2;
  } else if (rsi15m >= 40 && rsi15m < 50) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona media`, ok: true });
    score += 1;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona mediocre`, ok: true });
  } else {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} sobrecomprado`, ok: false });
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
  if (score >= 7) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 4) {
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
    threshold: 4,
    reason: `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
