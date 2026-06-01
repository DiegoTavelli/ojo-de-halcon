// ─── pressure-1m.types.ts ─────────────────────────────────────────────────────
// Tipos compartidos entre el servicio pressure-1m y sus condiciones de salida.
// ─────────────────────────────────────────────────────────────────────────────

export interface Kline1m {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVol: number;
}

export interface Kline5m {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Pressure1mConfig {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  tradeId?: string;
  /** Leverage de la posición — para calcular PnL real en logs de salida */
  leverage?: number;

  // ── Mecanismo clásico (loss zone) ──────────────────────────────────────────
  /** Score mínimo de velas adversas para disparar cierre. Default: 5 */
  exitScoreThreshold?: number;
  /** % bajo entry que define zona de pérdida. Default: 0.3% */
  lossZonePct?: number;

  // ── Condición A: reversal 5m + CVD ────────────────────────────────────────
  /** Activar filtro 5m estructural en condición A. Default: true */
  use5mFilter?: boolean;
  /** Umbral CVD acumulado adverso (Σnet desde entry). Default: -0.8 */
  cvdAdverseThreshold?: number;
  /**
   * CLV mínimo de la vela 5m adversa para contar como presión real (Condición A).
   * Filtra absorción: vela alcista grande que cierra cerca del mid (CLV < threshold)
   * = sellers absorbieron → no salir. Cierre en parte alta (CLV ≥ threshold) = presión real.
   * Literatura VSA (Tom Williams): CLV ≈ 0 = absorción, CLV ≥ 0.3 = bulls ganaron la vela.
   * Default: 0.25 | M1_EARLY/M3: 0.20 (salida rápida) | M2: 0.30 (más confirmado)
   */
  clvAdverseThreshold?: number;

  // ── Condición B: no follow-through / time stop ────────────────────────────
  /** Minutos sin avance favorable para disparar time stop. Default: 15 */
  noProgressMinutes?: number;
  /** % mínimo de movimiento favorable para considerar "hubo progreso". Default: 0.20 */
  noProgressMinMovePct?: number;

  // ── Condición C: three crows / consecutive pressure ───────────────────────
  /** Velas adversas consecutivas requeridas (con vol+CLV). Default: 3 */
  consecutiveExitCandles?: number;

  /**
   * Activa threshold dinámico por tramo de profit para M1_EARLY.
   * Tramo 0 (<0%): threshold 3.0, consecutive 2
   * Tramo 1 (0-0.3%): threshold 3.5, consecutive 2
   * Tramo 2 (0.3-0.6%): threshold 4.5, consecutive 2
   * Tramo 3 (>0.6%): threshold 5.5, consecutive 3 — deja correr
   */
  dynamicPressure?: boolean;

  onExit?: (reason: string) => void;
}

export interface PressureCandle {
  t: number;
  dir: 'bull' | 'bear' | 'doji';
  /** Net Taker Imbalance: (takerBuy - takerSell) / vol. Rango [-1, +1] */
  net: number;
  vol: number;
  vsBase: number;
  body: number;
  /** Close Location Value: (close-low)/(high-low)*2-1. Rango [-1,+1] */
  clv: number;
  /**
   * Spread Ratio: (high-low) / avgSpread de las 8 velas pre-entry.
   * ≥ 1.2 = Wide (convicción) | ≤ 0.83 = Narrow (sin convicción / absorción posible).
   * Tercer eje VSA — junto con vol (vsBase) y dirección (net/clv) forma el triplete completo.
   */
  spreadRatio: number;
  /**
   * Effort vs Result: spreadRatio / |net|.
   * < 0.5 = mucho esfuerzo (vol alto), poco resultado (rango pequeño) → absorción activa.
   * > 2.0 = poco esfuerzo, gran resultado → momentum real sin resistencia.
   * Solo válido cuando |net| > 0.05 (descarta ruido en velas casi neutras).
   */
  evr: number;
  price: number;
  exitScore: number;
  /** CVD acumulado en este momento (snapshot desde entry) */
  cvdRunning: number;
  wouldExit: boolean;
}

export interface PressureState {
  cfg: Pressure1mConfig;
  /** Promedio de volumen 1m de las últimas 8 velas al inicio */
  baseline: number;
  /** Promedio de spread (high-low) 1m de las últimas 8 velas al inicio — baseline para spreadRatio */
  baselineSpread: number;
  /** Promedio de volumen 5m de las últimas 8 velas al inicio */
  baseline5m: number;
  startTime: number;
  minuteCount: number;
  filePath: string;
  lastCandleTime: number;
  last5mOpenTime: number;
  last5mCandle: Kline5m | null;
  /** Ventana deslizante de las últimas 5 velas procesadas */
  window: PressureCandle[];
  /** Volúmenes de velas favorables recientes (para volDivergence) */
  favorableVols: number[];
  /** Σ(net) desde entry — Cumulative Volume Delta de la operación */
  cvdRunning: number;
  /** Mejor precio alcanzado en dirección favorable desde entry */
  peakFavorablePrice: number;
  exitFired: boolean;
}

export interface ConditionResult {
  fires: boolean;
  /** A=Reversal 5m|CVD  B=NoFollowThrough  C=ThreeCrows  D=SlowBleed */
  tag: 'A' | 'B' | 'C' | 'D';
  reason?: string;
}
