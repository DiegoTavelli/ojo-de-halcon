// ── failure-swing-evidence.ts ─────────────────────────────────────────────────
// Construye el bundle de evidencia acumulada del failure swing y calcula el
// score de confianza que ajusta los umbrales de M2 (worker) y M3 (LPSY).
//
// Filosofía: la evidencia del peak1 no se descarta cuando M1 no entra.
// Viaja a los mecanismos siguientes y reduce (o eleva) su bar de confirmación.
//
// Nota sobre obDelta: la arquitectura actual re-evalúa en cada tick sin
// persistir el OB del momento exacto del peak1. El obAtPeak1 es el OB que
// peak1Quality usó en su evaluación — exacto en el tick del peak1, aproximado
// en ticks posteriores. Para uso en logs y score es suficientemente preciso.
// ──────────────────────────────────────────────────────────────────────────────

import type {
  FailureSwingConfidence,
  FailureSwingEvidenceBundle,
  Peak1Snapshot,
  Peak2Snapshot,
  PivotSnapshot,
} from './failure-swing-evidence.types';

// ─── Builder del bundle ───────────────────────────────────────────────────────

export interface BuildBundleInput {
  direction: 'SHORT' | 'LONG';

  // Peak1
  rsiPeak1: number;
  peak1QualityScore: number;
  peak1RequirePeak2Reason: string | null;
  peak1VolRatio: number;
  peak1ObRatio: number; // OB al momento de evaluar peak1 (ctx.obRatio en ese tick)
  peak1Clv: number;
  peak1PriceHigh: number;
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi1h: number;

  // Pivot
  pivotRsi: number; // swing.pivot

  // Peak2 — null si aún no se formó (path M3)
  peak2: {
    rsi: number;
    volRatio: number;
    obRatio: number; // OB actual al momento de peak2
    clv: number;
    priceHigh: number;
  } | null;
}

export function buildEvidenceBundle(
  input: BuildBundleInput,
): FailureSwingEvidenceBundle {
  const peak1: Peak1Snapshot = {
    rsi: input.rsiPeak1,
    qualityScore: input.peak1QualityScore,
    requirePeak2Reason: input.peak1RequirePeak2Reason,
    volRatio: input.peak1VolRatio,
    obRatio: input.peak1ObRatio,
    clv: input.peak1Clv,
    priceHigh: input.peak1PriceHigh,
    htf4hBias: input.htf4hBias,
    rsi1h: input.rsi1h,
  };

  const pivotDepth = isNaN(input.pivotRsi)
    ? 0
    : input.rsiPeak1 - input.pivotRsi;

  const pivot: PivotSnapshot = {
    rsi: input.pivotRsi,
    depth: pivotDepth,
    crossedBelow50:
      !isNaN(input.pivotRsi) &&
      (input.direction === 'SHORT' ? input.pivotRsi < 50 : input.pivotRsi > 50),
  };

  let peak2: Peak2Snapshot | null = null;
  if (input.peak2 !== null) {
    const p2 = input.peak2;
    const rsiMarginBelowPeak1 =
      input.direction === 'SHORT'
        ? input.rsiPeak1 - p2.rsi
        : p2.rsi - input.rsiPeak1;
    const obDelta =
      input.direction === 'SHORT'
        ? input.peak1ObRatio - p2.obRatio // positivo = OB se hizo más bajista
        : p2.obRatio - input.peak1ObRatio; // positivo = OB se hizo más alcista
    const volDivergence = input.peak1VolRatio - p2.volRatio; // positivo = vol cayó en retest

    peak2 = {
      rsi: p2.rsi,
      volRatio: p2.volRatio,
      obRatio: p2.obRatio,
      clv: p2.clv,
      priceHigh: p2.priceHigh,
      rsiMarginBelowPeak1,
      obDelta,
      volDivergence,
    };
  }

  return { direction: input.direction, peak1, pivot, peak2 };
}

// ─── Calculadora de confianza ─────────────────────────────────────────────────

export function calculateConfidence(
  bundle: FailureSwingEvidenceBundle,
): FailureSwingConfidence {
  const { peak1, pivot, peak2 } = bundle;

  // ── Componente 1: calidad del peak1 (0–3) ────────────────────────────────
  // Mapeo directo del score del peak1-quality.evaluator
  const p1Quality = Math.max(0, Math.min(3, peak1.qualityScore));

  // ── Componente 2: profundidad y posición del pivot (0–2) ─────────────────
  // +1 si el pullback fue real (≥7pts), +1 si cruzó bajo 50 (territorio bajista)
  const pivotDepthScore =
    (pivot.depth >= 7 ? 1 : 0) + (pivot.crossedBelow50 ? 1 : 0);

  // ── Componentes 3–5: requieren peak2 ─────────────────────────────────────
  let lowerHighMargin = 0;
  let obFlip = 0;
  let volumeDivergence = 0;

  if (peak2 !== null) {
    // Lower high margin (0–2): cuánto más bajo quedó el segundo pico
    lowerHighMargin =
      peak2.rsiMarginBelowPeak1 >= 6
        ? 2
        : peak2.rsiMarginBelowPeak1 >= 3
          ? 1
          : 0;

    // OB flip (0–2): compradores salieron entre peak1 y peak2
    obFlip = peak2.obDelta > 1.5 ? 2 : peak2.obDelta > 0.5 ? 1 : 0;

    // Vol divergence (0–1): vol cayó en el retest = no demand clásico
    volumeDivergence = peak2.volDivergence > 0.3 ? 1 : 0;
  }

  const score =
    p1Quality + pivotDepthScore + lowerHighMargin + obFlip + volumeDivergence;

  // ── Umbrales dinámicos para M2 y M3 ──────────────────────────────────────
  const workerMinConfirmations: 1 | 2 | 3 = score >= 7 ? 1 : score >= 4 ? 2 : 3;

  const lpsyMinAxes: 2 | 3 = score >= 7 ? 2 : 3;

  return {
    score,
    breakdown: {
      peak1Quality: p1Quality,
      pivotDepth: pivotDepthScore,
      lowerHighMargin,
      obFlip,
      volumeDivergence,
    },
    thresholds: {
      workerMinConfirmations,
      lpsyMinAxes,
    },
  };
}

// ─── Helpers para logs ────────────────────────────────────────────────────────

/** Línea compacta para incluir en el log de PEAK2_FOUND / CONFIRMED */
export function evidenceLogLine(
  bundle: FailureSwingEvidenceBundle,
  confidence: FailureSwingConfidence,
): string {
  const { peak1, pivot, peak2 } = bundle;
  const p2 = peak2;
  const pivotTag = pivot.crossedBelow50 ? '↓50' : '';
  const obDeltaTag =
    p2 !== null
      ? ` ob_delta=${p2.obDelta >= 0 ? '+' : ''}${p2.obDelta.toFixed(2)}`
      : '';
  const volDivTag =
    p2 !== null ? ` vol_div=${p2.volDivergence.toFixed(2)}` : '';
  const marginTag =
    p2 !== null ? ` margin=${p2.rsiMarginBelowPeak1.toFixed(1)}pts` : '';

  return (
    `evidence p1q=${peak1.qualityScore} pivot_depth=${pivot.depth.toFixed(1)}${pivotTag}` +
    `${marginTag}${obDeltaTag}${volDivTag}` +
    `  → conf=${confidence.score}/10 [worker≥${confidence.thresholds.workerMinConfirmations} lpsy≥${confidence.thresholds.lpsyMinAxes}]`
  );
}
