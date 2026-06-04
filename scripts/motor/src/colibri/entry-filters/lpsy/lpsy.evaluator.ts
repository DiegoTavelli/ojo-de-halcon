// ─── lpsy.evaluator.ts ───────────────────────────────────────────────────────
// Detecta LPSY (Last Point of Supply) sobre las últimas velas cerradas.
// Wyckoff Fase D: rally fallido en bajo volumen = sin compradores para defender.
//
// Los 3 ejes VSA deben confirmarse juntos:
//   Eje 1 — Volumen:   vol < 0.70x baseline + NTI < -0.15 (SHORT) o > +0.15 (LONG)
//   Eje 2 — Resultado: CLV promedio < -0.20 (SHORT) o > +0.20 (LONG)
//   Eje 3 — Contexto:  OB ratio < 0.65 (SHORT) o > 1.54 (LONG)
//
// Referencia: docs/arquitectura/colibri/entry-mechanisms/README.md
//             docs/arquitectura/colibri/vsa-wyckoff-library.md
// ─────────────────────────────────────────────────────────────────────────────

import type { LpsyInput, LpsyResult } from './lpsy-quality.types';

// ─── Thresholds ───────────────────────────────────────────────────────────────

/** Vol bajo: < 70% del baseline = no demand / no supply */
const VOL_LOW = 0.7;
/** NTI mínimo para confirmar dirección del flujo taker */
const NTI_CONFIRM = 0.15;
/** CLV mínimo para confirmar dirección del cierre */
const CLV_CONFIRM = 0.2;
/** OB bearish para SHORT: más asks que bids */
const OB_SHORT_MAX = 0.65;
/** OB bullish para LONG: inverso de 0.65 */
const OB_LONG_MIN = 1.54; // 1 / 0.65

/**
 * Límite superior de RSI drop para LPSY válido.
 * Si peak1 - currentRsi > 15pts → corrección estructural completa, no LPSY.
 * LPSY Wyckoff = rally fallido en bajo volumen (drop pequeño desde peak1).
 * Drop > 15pts indica que el mercado ya se resetó — las velas recientes
 * muestran lateralización post-corrección, no "no demand" de distribución.
 */
const LPSY_MAX_RSI_DROP = 15;

/**
 * Staleness threshold: si peak1 ocurrió hace más de N velas, el patrón es
 * "viejo" — las velas VSA recientes pueden no relacionarse con la distribución.
 * > 8 velas (2 horas en 15m) → exigir 3/3 ejes en lugar de 2/3.
 */
const LPSY_STALE_CANDLES = 8;

// ─── Evaluador ────────────────────────────────────────────────────────────────

export function evaluateLpsy(input: LpsyInput): LpsyResult {
  const {
    direction,
    recentCandles,
    vol20avg,
    rsiDropFromPeak1,
    obRatio,
    peak1CandlesAgo,
    peak1QualityScore,
    obSustained,
    obAvg,
  } = input;

  if (recentCandles.length === 0 || vol20avg <= 0) {
    return noLpsy('sin velas o baseline insuficiente');
  }

  // ── Gate B: RSI drop demasiado profundo → corrección completa, no LPSY ───
  // LPSY ocurre cuando el precio intenta rebotar pero falla en bajo volumen.
  // Si el RSI ya cayó > 15pts desde peak1, el mercado se reseteó — las velas
  // recientes son lateralización post-corrección, no distribución activa.
  if (rsiDropFromPeak1 > LPSY_MAX_RSI_DROP) {
    return noLpsy(
      `rsi_drop=${rsiDropFromPeak1.toFixed(1)}pts > ${LPSY_MAX_RSI_DROP}pts — corrección completa, no LPSY`,
    );
  }

  // Promedio de las últimas 2-3 velas — suaviza ruido de vela única
  const candles = recentCandles.slice(-3);

  // ── Métricas promediadas ────────────────────────────────────────────────────
  let sumVol = 0,
    sumNti = 0,
    sumClv = 0;
  for (const c of candles) {
    sumVol += c.volume;
    const nti = c.volume > 0 ? (2 * c.takerBuyVol - c.volume) / c.volume : 0;
    sumNti += nti;
    const range = c.high - c.low;
    const clv = range > 0 ? ((c.close - c.low) / range) * 2 - 1 : 0;
    sumClv += clv;
  }
  const n = candles.length;
  const avgVolRatio = sumVol / n / vol20avg;
  const avgNti = sumNti / n;
  const avgClv = sumClv / n;

  // ── Eje 1 — Volumen ─────────────────────────────────────────────────────────
  // Vol bajo = no demand/no supply. Sin NTI — volumen es condición independiente.
  // Wyckoff: el volumen bajo en el rebote es la señal primaria de LPSY.
  const volumeAxis = avgVolRatio < VOL_LOW;

  // ── Eje 2 — Resultado ────────────────────────────────────────────────────────
  // Cierre en zona adversa = sellers/buyers ganaron las velas
  const resultAxis =
    direction === 'SHORT' ? avgClv < -CLV_CONFIRM : avgClv > CLV_CONFIRM;

  // ── Eje 3 — Flujo (NTI OR OB) ───────────────────────────────────────────────
  // NTI confirma agresión de takers en la dirección correcta.
  // OB confirma presión de libro. Cualquiera de los dos es suficiente.
  // En IC Matrix no tenemos OB en tiempo real → OB hardcodeado neutro (0.70).
  // Si NTI confirma → eje activo. Si solo OB → eje activo.
  const obEval = obAvg !== undefined ? obAvg : obRatio;
  const ntiAxis =
    direction === 'SHORT' ? avgNti < -NTI_CONFIRM : avgNti > NTI_CONFIRM;
  const obAxis =
    direction === 'SHORT' ? obEval < OB_SHORT_MAX : obEval > OB_LONG_MIN;
  const contextAxis = ntiAxis || obAxis;

  const vsaAxesCount = [volumeAxis, resultAxis, contextAxis].filter(Boolean)
    .length as 0 | 1 | 2 | 3;

  // ── Gate RSI dinámico ────────────────────────────────────────────────────────
  // Desde PULLBACK_FOUND (rsiDrop ≥ 7) siempre se cumple.
  // Diseñado para extensión futura desde PEAK1_FOUND (5-6pts).
  const minRsiDrop: 5 | 6 | 7 =
    vsaAxesCount >= 3 ? 5 : vsaAxesCount >= 2 ? 6 : 7;

  // ── Gates D + quality: determinan el mínimo de ejes VSA requeridos ──────────
  //
  // Gate D (tiempo): peak1 > 8 velas → patrón stale → las velas recientes pueden
  // ser lateralización de sesión, no distribución. Exige 3/3.
  //   → NO tiene override: staleness es una preocupación temporal válida siempre.
  //
  // Gate quality: peak1QualityScore < 1 → peak débil. Exige 3/3.
  //   → TIENE override: si OB en tiempo real es extremo (sellers/buyers ≥ 2.5×),
  //     la señal de libro actual compensa el peak débil. Se reduce a 2/3.
  //     Lección AVAXUSDT 2026-05-31: OB=0.29 (sellers 3.4×) + 2/3 → SHORT correcto.
  //
  // OB extremo: SHORT ob<0.40 | LONG ob>2.50 (= 1/0.40)
  const OB_EXTREME_SHORT = 0.4;
  const OB_EXTREME_LONG = 2.5;
  const isStale =
    peak1CandlesAgo !== undefined && peak1CandlesAgo > LPSY_STALE_CANDLES;
  const isWeakPeak1 =
    peak1QualityScore !== undefined && peak1QualityScore < 1;
  const obExtreme =
    direction === 'SHORT' ? obRatio < OB_EXTREME_SHORT : obRatio > OB_EXTREME_LONG;
  // Gate Q se relaja si OB es extremo; Gate D es inamovible
  const qualityGateActive = isWeakPeak1 && !obExtreme;
  const minAxes = isStale || qualityGateActive ? 3 : 2;

  // Confirmado si ejes suficientes + RSI drop suficiente
  const confirmed = vsaAxesCount >= minAxes && rsiDropFromPeak1 >= minRsiDrop;

  const dir = direction === 'SHORT' ? '↓' : '↑';
  const axTag = `vol=${avgVolRatio.toFixed(2)}x nti=${avgNti.toFixed(2)} clv=${avgClv.toFixed(2)} ob=${obRatio.toFixed(2)}`;

  const staleTag = isStale
    ? ` [stale=${peak1CandlesAgo}v>8→3/3]`
    : qualityGateActive
      ? ` [weak_p1q=${peak1QualityScore}→3/3]`
      : obExtreme && isWeakPeak1
        ? ` [ob_extreme_override p1q=${peak1QualityScore}→2/3]`
        : peak1CandlesAgo !== undefined
          ? ` [fresh=${peak1CandlesAgo}v p1q=${peak1QualityScore ?? '?'}]`
          : '';
  const obTag =
    obAvg !== undefined
      ? ` ob_avg=${obAvg.toFixed(2)} ob_snap=${obRatio.toFixed(2)} ob_sus=${obSustained ?? '?'}`
      : ` ob=${obRatio.toFixed(2)}`;
  const reason = confirmed
    ? `LPSY ${vsaAxesCount}/3 ejes ${dir}: vol=${avgVolRatio.toFixed(2)}x nti=${avgNti.toFixed(2)} clv=${avgClv.toFixed(2)}${obTag} rsi_drop=${rsiDropFromPeak1.toFixed(1)}pts≥${minRsiDrop}${staleTag}`
    : `no-LPSY ${vsaAxesCount}/${minAxes} ejes ${dir}: vol=${avgVolRatio.toFixed(2)}x nti=${avgNti.toFixed(2)} clv=${avgClv.toFixed(2)}${obTag}` +
      `${!volumeAxis ? ' [vol_fail]' : ''}` +
      `${!resultAxis ? ' [clv_fail]' : ''}` +
      `${!contextAxis ? ` [nti_fail nti=${avgNti.toFixed(2)}][ob_fail ob=${obEval.toFixed(2)}]` : ''}` +
      ` rsi_drop=${rsiDropFromPeak1.toFixed(1)}pts (min=${minRsiDrop})${staleTag}`;

  return {
    confirmed,
    vsaAxesCount,
    minRsiDrop,
    axes: { volume: volumeAxis, result: resultAxis, context: contextAxis },
    metrics: { avgVolRatio, avgNti, avgClv },
    reason,
  };
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function noLpsy(reason: string): LpsyResult {
  return {
    confirmed: false,
    vsaAxesCount: 0,
    minRsiDrop: 7,
    axes: { volume: false, result: false, context: false },
    metrics: { avgVolRatio: 1, avgNti: 0, avgClv: 0 },
    reason,
  };
}
