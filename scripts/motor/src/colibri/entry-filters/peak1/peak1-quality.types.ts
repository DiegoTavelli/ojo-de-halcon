// ── Peak1 Quality — tipos compartidos ────────────────────────────────────────
// Cada condición recibe Peak1Input y retorna Peak1ConditionResult.
// El evaluador agrega todos los resultados y retorna Peak1Result.

export interface Peak1Input {
  /** Ratio vol de la vela peak1 vs promedio 20 velas */
  volRatio: number;
  /** bid_vol / ask_vol del orderbook al momento de la señal (<1 = más vendedores) */
  obRatio: number;
  /** CLV de la vela peak1: (close-low)/(high-low)×2-1 → [-1,+1] */
  clvPeak1: number;
  direction: 'SHORT' | 'LONG';
  /**
   * Spread ratio de la vela peak1: (high-low) / avgSpread(20).
   * ≥ 1.2 = Wide (señal de convicción) | ≤ 0.83 = Narrow.
   * NaN si no disponible — condiciones degradan a lógica sin spread.
   */
  spreadRatioPeak1: number;
}

export interface Peak1ConditionResult {
  /** Puntos que suma (positivo) o resta (negativo) al score global */
  score: number;
  /** Si true, fuerza requirePeak2 independientemente del score */
  requirePeak2: boolean;
  /** Razón legible para logs y trade log */
  reason: string;
}

export interface Peak1Result {
  /** Score combinado de todas las condiciones */
  score: number;
  /** true si alguna condición forzó requirePeak2 */
  requirePeak2: boolean;
  /** Razón consolidada */
  reason: string;
  /** Resultados individuales por condición (para debug/trade log) */
  conditions: {
    volObAggressive: Peak1ConditionResult;
    bidWithdrawal: Peak1ConditionResult;
    clvConfirm: Peak1ConditionResult;
  };
}
