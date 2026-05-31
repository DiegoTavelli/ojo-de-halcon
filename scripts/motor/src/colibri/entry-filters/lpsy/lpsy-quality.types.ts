// ─── lpsy-quality.types.ts ───────────────────────────────────────────────────
// Last Point of Supply (Wyckoff Fase D) — detección de LPSY como entrada
// alternativa cuando peak2 formal no se forma pero el declive confirma no demand.
//
// Teoría: Wyckoff Institute + VSA (Tom Williams).
// El LPSY es price/volume puro — el RSI es confirmación secundaria.
// Referencia: docs/arquitectura/colibri/entry-mechanisms/README.md
// ─────────────────────────────────────────────────────────────────────────────

export interface LpsyCandle {
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVol: number;
}

export interface LpsyInput {
  direction: 'SHORT' | 'LONG';
  /** Últimas 2-3 velas cerradas del buffer — el patrón de declive a evaluar */
  recentCandles: LpsyCandle[];
  /** Vol promedio 20 velas — baseline para vol_ratio */
  vol20avg: number;
  /** Spread promedio 20 velas — no usado en la decisión pero disponible para logs */
  avgSpread: number;
  /** RSI drop desde peak1 hasta ahora (extremum1 - currentRsi) */
  rsiDropFromPeak1: number;
  /** OB ratio actual (bid_vol / ask_vol) — Eje 3: contexto externo */
  obRatio: number;
  /**
   * Velas 15m transcurridas desde peak1 hasta la evaluación actual.
   * Calculado como (windowSize - 1) - peak1WinIdx en rsi-pattern.filter.ts.
   * > 8 velas (2h) → patrón "stale" → LPSY exige 3/3 ejes VSA.
   */
  peak1CandlesAgo?: number;
  /**
   * Score de calidad del peak1 (de peak1-quality.evaluator).
   * < 1 → peak débil (vol bajo, OB no confirmó) → LPSY exige 3/3 ejes.
   * ≥ 1 → peak con respaldo → 2/3 ejes son suficientes si no es stale.
   */
  peak1QualityScore?: number;
  /**
   * Cuántos de los últimos 8 ticks (~8 min) tuvieron OB en zona de supply/demand.
   * SHORT: ticks con obRatio < 0.65 | LONG: ticks con obRatio > 1.54
   * ≥ 3 ticks = presión sostenida (señal institucional real).
   * 1 tick = spike momentáneo (posible ruido de HFT/market maker).
   * Literatura: OB tiene señal en 1-5 min, decae >30 min (arxiv 2211.13777).
   */
  obSustained?: number;
  /**
   * Promedio de OB ratio en los últimos 8 ticks — valor suavizado.
   * Más robusto que el snapshot único para decidir si el eje 3 (contexto) es real.
   */
  obAvg?: number;
}

export interface LpsyAxes {
  /** Eje 1 — Volumen: vol < 0.70x baseline + NTI confirma dirección */
  volume: boolean;
  /** Eje 2 — Resultado: CLV promedio confirma dirección (cierre en zona adversa) */
  result: boolean;
  /** Eje 3 — Contexto: OB ratio confirma presión de supply/demand */
  context: boolean;
}

export interface LpsyResult {
  /** true si LPSY confirmado — entrada válida sin peak2 formal */
  confirmed: boolean;
  /** Ejes VSA que confirmaron — 0 a 3 */
  vsaAxesCount: 0 | 1 | 2 | 3;
  /**
   * Mínimo RSI drop requerido según fuerza de la señal:
   *   3/3 ejes → 5pts | 2/3 ejes → 6pts | ≤1/3 → 7pts (no confirma LPSY)
   * Nota: desde PULLBACK_FOUND el drop ya es ≥7pts — el gate siempre se cumple.
   * El campo existe para futura extensión desde PEAK1_FOUND (5-6pts).
   */
  minRsiDrop: 5 | 6 | 7;
  /** Detalle por eje */
  axes: LpsyAxes;
  /** Valores promediados usados en la evaluación */
  metrics: {
    avgVolRatio: number;
    avgNti: number;
    avgClv: number;
  };
  reason: string;
}
