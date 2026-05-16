/**
 * colibri.config.ts — Configuración y filtros per-símbolo de Colibrí.
 *
 * Para agregar un nuevo símbolo:
 *   1. Correr backtest 365d + analyze-colibri-losses.cjs --symbol=XXXUSDT
 *   2. Escribir filterXXX() con los vetos y scoring calibrados
 *   3. Agregar una entrada en COLIBRI_SYMBOLS
 *   Cero cambios en colibri.service.ts ni en el controller.
 */

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface ColibriSignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  score: number;
  entry: number;
  tp: number;
  sl: number;
  volRatio: number;
  mechaPct: number;
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi15m: number;
  rsi1h: number;
  hourUTC: number;
  monthUTC: number;
}

export interface FilterResult {
  approved: boolean;
  decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  conviction: 'ALTA' | 'MEDIA' | 'BAJA' | 'VETO';
  score: number;
  reason: string;
}

/** Parámetros operativos leídos de colibri-params.json en cada señal. */
export interface ColibriSymbolParams {
  enabled: boolean;
  capital: number;
  leverage: number;
  tp_pct: number;
  sl_pct: number;
  ts_callback: number;
  ts_activation_pct: number;
}

/** Registro estático: solo el filtro calibrado por backtest. Params en colibri-params.json. */
export interface SymbolConfig {
  filter: (signal: ColibriSignal) => FilterResult;
}

// ─── Helpers de scoring ───────────────────────────────────────────────────────

function buildResult(
  direction: string,
  volRatio: number,
  mechaPct: number,
  rsi15m: number,
  hourUTC: number,
  btcBias: string,
  checks: { label: string; ok: boolean }[],
  score: number,
): FilterResult {
  let decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  let conviction: 'ALTA' | 'MEDIA' | 'BAJA';
  if (score >= 6) {
    decision = 'ENTRAR';
    conviction = 'ALTA';
  } else if (score >= 4) {
    decision = 'ENTRAR';
    conviction = 'MEDIA';
  } else if (score >= 2) {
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
  const reason = `${decision} ${conviction} (score ${score}) — ${ok}${fail ? ' — ' + fail : ''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`;

  return {
    approved: decision === 'ENTRAR',
    decision,
    conviction,
    score,
    reason,
  };
}

function veto(reason: string): FilterResult {
  return {
    approved: false,
    decision: 'SKIP',
    conviction: 'VETO',
    score: -99,
    reason: `VETO — ${reason}`,
  };
}

// ─── Filtros per-símbolo ──────────────────────────────────────────────────────

/**
 * SOLUSDT — Calibrado v2 con 413 trades 365d (vela virtual 1m).
 * Vol óptimo: 0.5-1x (+3). Veto SHORT 21h+. Veto Sep.
 */
function filterSOL(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  if (direction === 'SHORT' && hourUTC >= 21)
    return veto(`SHORT 21h-24h UTC — WR 39.1%, -$4.66/365d`);
  if (direction === 'SHORT' && btcBias === 'BULLISH' && hourUTC >= 18)
    return veto(`SHORT+BTC_BULLISH 18h+ — WR 36%, -$8.66/365d`);
  if (direction === 'SHORT' && btcBias === 'BEARISH' && hourUTC < 6)
    return veto(`SHORT+BTC_BEARISH 0-6h — WR 40%, -$12/365d`);
  // Septiembre SOL — DESACTIVADO (1 sola muestra, no estadísticamente confiable)
  if (direction === 'LONG' && hourUTC >= 6 && hourUTC < 9)
    return veto(`LONG 6-9h UTC — WR 41.7%, -$8/365d`);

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

  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 1;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 40 && rsi15m <= 70) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} óptimo`, ok: true });
    score += 1;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({ label: `RSI ${rsi15m.toFixed(1)} débil`, ok: false });
    score -= 1;
  }

  if (monthUTC === 3 || monthUTC === 6 || monthUTC === 1) {
    checks.push({ label: `Mes bueno histórico`, ok: true });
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

/**
 * NEARUSDT — Calibrado v1 con 406 trades 365d.
 * Vol óptimo: 1-1.5x (+3) — INVERTIDO vs SOL (0.5-1x daña).
 * Veto AMBAS dirs 21h+. Veto mecha≥60%. Veto Julio.
 */
function filterNEAR(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  if (hourUTC >= 21)
    return veto(`NEAR ambas dirs 21h-24h — WR 39.6%, -$22/365d`);
  if (mechaPct >= 60) return veto(`NEAR mecha≥60% — WR 41.6%, -$44.50/365d`);
  // Julio NEAR — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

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

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 72.6%)`,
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

  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 1;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral NEAR`, ok: true });
  }

  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte NEAR`,
      ok: true,
    });
    score += 1;
  }

  if (monthUTC === 3 || monthUTC === 9 || monthUTC === 2) {
    checks.push({ label: `Mes top NEAR (Mar/Sep/Feb)`, ok: true });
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

/**
 * AVAXUSDT — Calibrado v1 con 411 trades 365d.
 * Quasi SHORTS-only: LONGs vetados 9h-18h UTC.
 * Veto mecha≥60%. Veto vol<0.5x. Veto Julio.
 */
function filterAVAX(s: ColibriSignal): FilterResult {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } =
    s;

  if (direction === 'LONG' && hourUTC >= 12 && hourUTC < 18)
    return veto(`AVAX LONG 12h-18h — WR 50-54%, -$39/365d`);
  if (direction === 'LONG' && hourUTC >= 9 && hourUTC < 12)
    return veto(`AVAX LONG 9h-12h — WR 43.8%, -$4/365d`);
  if (mechaPct >= 60) return veto(`AVAX mecha≥60% — WR 48.7%, -$23.27/365d`);
  if (volRatio < 0.5) return veto(`AVAX vol<0.5x — WR 22.2%, -$10/365d`);
  // Julio AVAX — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x fuerte AVAX (WR 73%)`,
      ok: true,
    });
    score += 3;
  } else if (volRatio >= 1.5) {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bueno (WR 58-60%)`,
      ok: true,
    });
    score += 2;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
    score += 1;
  } else {
    checks.push({
      label: `Vol ${volRatio.toFixed(2)}x bajo (WR 51%)`,
      ok: false,
    });
  }

  if (mechaPct < 20) {
    checks.push({
      label: `Mecha ${mechaPct.toFixed(1)}% limpio (WR 64.2%)`,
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

  if (direction === 'LONG' && hourUTC >= 0 && hourUTC < 3) {
    checks.push({
      label: `${hourUTC}h único slot bueno LONG AVAX (WR 80%)`,
      ok: true,
    });
    score += 3;
  } else if (direction === 'SHORT' && hourUTC >= 9 && hourUTC < 18) {
    checks.push({
      label: `${hourUTC}h óptimo SHORT AVAX (WR 60-68%)`,
      ok: true,
    });
    score += 2;
  } else if (direction === 'SHORT') {
    checks.push({
      label: `${hourUTC}h SHORT AVAX ok en todas horas`,
      ok: true,
    });
    score += 1;
  } else {
    checks.push({
      label: `${hourUTC}h LONG AVAX fuera de ventana óptima`,
      ok: false,
    });
  }

  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT AVAX`, ok: true });
    score += 2;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({
      label: `RSI ${rsi15m.toFixed(1)} zona fuerte AVAX`,
      ok: true,
    });
    score += 1;
  }

  if (monthUTC === 11 || monthUTC === 10 || monthUTC === 2) {
    checks.push({ label: `Mes top AVAX (Nov/Oct/Feb)`, ok: true });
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

// ─── Registro de símbolos ─────────────────────────────────────────────────────

export const COLIBRI_SYMBOLS: Record<string, SymbolConfig> = {
  SOLUSDT: { filter: filterSOL },
  NEARUSDT: { filter: filterNEAR },
  AVAXUSDT: { filter: filterAVAX },
};
