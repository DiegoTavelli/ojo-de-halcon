// ── Peak2 Quality Engine — tipos ──────────────────────────────────────────────
// El peak2 es el "lower high" del RSI failure swing — el retest fallido.
// Su calidad determina si el SHORT entra en PEAK2_FOUND o espera CONFIRMED.
//
// Dos mecanismos válidos (espejo de peak1 pero desde la perspectiva del retest):
//
//   A) No Demand — vol bajo en peak2:
//      Nadie quiso comprar en el retest. Sin compradores = sin resistencia.
//      Signal más limpia, no necesita OB. Clásico VSA.
//
//   B) Distribución confirmada — vol alto + OB sellers (o CLV bajo):
//      Sellers distribuyeron activamente en el retest fallido.
//      Requiere OB para confirmación completa; CLV es proxy sin OB.
//
//   Riesgo — Absorción: vol alto + CLV > 0.3 SHORT
//      Compradores absorbieron la venta. Peak2 podría romper peak1.
//      → requireConfirmed = true: esperar que RSI rompa pivot con gap.
//
// requireConfirmed:
//   Análogo a requirePeak2 del engine de peak1.
//   Si true → bloquea entrada en PEAK2_FOUND → solo CONFIRMED con gap.

export interface Peak2Input {
  direction: 'SHORT' | 'LONG';
  peak2VolRatio: number; // vol peak2 / avg20
  peak1VolRatio: number; // vol peak1 / avg20 — para divergencia relativa
  obRatio: number; // bid/ask live (1.0 neutro si no disponible)
  clvPeak2: number; // CLV del candle peak2
  rsiPeak1: number; // RSI en peak1 (extremum1)
  rsiPeak2: number; // RSI en peak2 (extremum2)
  /**
   * Precio high de la vela peak1 — para detección de UTAD:
   * si peak2.high > peak1.high, el retest rompió el techo anterior (false breakout).
   * NaN si no disponible.
   */
  peak1High: number;
  /**
   * Precio high de la vela peak2 — para comparar con peak1.high en UTAD.
   * NaN si no disponible.
   */
  peak2High: number;
  /**
   * Spread ratio de la vela peak2: (high-low) / avgSpread(20).
   * Usado en distribution-confirm para distinguir Wide vs Narrow spread.
   * NaN si no disponible.
   */
  spreadRatioPeak2: number;
}

export interface Peak2ConditionResult {
  score: number; // -2 | -1 | 0 | 1 | 2
  requireConfirmed: boolean;
  reason: string;
}

export interface Peak2Result {
  score: number;
  requireConfirmed: boolean;
  reason: string;
  conditions: {
    noDemand: Peak2ConditionResult;
    distributionConfirm: Peak2ConditionResult;
    rsiDivergenceDepth: Peak2ConditionResult;
    utad: Peak2ConditionResult;
  };
}
