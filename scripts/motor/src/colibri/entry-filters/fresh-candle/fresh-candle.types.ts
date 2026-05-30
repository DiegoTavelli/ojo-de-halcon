// ── Entry Candle Evaluator — tipos ───────────────────────────────────────────
// Evalúa la vela 15m cerrada que disparó PULLBACK_FOUND (la "trigger candle").
//
// Filosofía: el trader mira esa vela cerrada y extrae señales de momentum.
// No usamos sub-velas 5m (demasiado ruido sin validación propia).
// No usamos CLV solo (backtest propio mostró que es inconcluente sin OB).
//
// Condiciones activas (con respaldo empírico o deductivo sólido):
//   1. pullback-magnitude  → RSI pts caídos desde peak1 (backtest: ≥15pts = mejor WR)
//   2. trigger-vol         → vol de la vela trigger vs avg (backtest: <0.8x peor WR)
//   3. trigger-clv-relational → CLV solo cuando vol también confirma (deductivo)
//
// requirePeak2Override: DESACTIVADO hasta acumular 30+ trades con datos reales.
// El sistema loguea scores para futura validación antes de darle poder de override.

export interface FreshCandleInput {
  direction: 'SHORT' | 'LONG';
  /** Vela 15m cerrada que disparó PULLBACK_FOUND */
  triggerCandle: { high: number; low: number; close: number; volume: number };
  /** RSI pts caídos desde peak1 hasta current (extremum1 - currentRsi) */
  pullbackPts: number;
  /** Promedio vol de las últimas 20 velas 15m — baseline */
  vol20avg: number;
}

export interface FreshCandleConditionResult {
  score: number; // -1 | 0 | +1
  reason: string;
}

export interface FreshCandleResult {
  score: number; // -2 a +3
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  requirePeak2Override: boolean; // siempre false hasta validación con datos propios
  reason: string;
  conditions: {
    pullbackMagnitude: FreshCandleConditionResult;
    triggerVol: FreshCandleConditionResult;
    triggerClvRelational: FreshCandleConditionResult;
  };
}
