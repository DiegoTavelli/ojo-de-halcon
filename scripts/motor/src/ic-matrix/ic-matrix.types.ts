/**
 * ic-matrix.types.ts
 *
 * Tipos del IC Matrix Scanner y el Entry Executor.
 * El IcSignal es el contrato entre el scanner (1h) y el entry executor (15m).
 * El EntryReadySignal es el contrato entre el entry executor y ColibriService.
 */

// ─── Screen 1 — MACD 4h Impulse ──────────────────────────────────────────────

export type IcImpulse = 'BULL' | 'BEAR' | 'NEUTRAL';

// ─── Screen 2 — CI + ADX Regime (1h) ─────────────────────────────────────────

export type IcRegime = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING';

// ─── Screen 3 — RSI 1h Zone ───────────────────────────────────────────────────

export type IcRsiZone =
  | 'PLATEAU_OB'
  | 'PLATEAU_OS'
  | 'OB_APPROACH'
  | 'OS_APPROACH'
  | 'EXTREME_OB'
  | 'EXTREME_OS'
  | 'NEUTRAL';

// ─── Contexto completo al momento de la señal ─────────────────────────────────

export interface IcContext {
  /** Screen 1: MACD 4h del símbolo propio */
  s1: IcImpulse;
  /** Screen 1 BTC: MACD 4h de BTC (contexto macro global) */
  s1Btc: IcImpulse;
  /** Screen 2: régimen CI+ADX en 1h */
  s2: IcRegime;
  /** Screen 3: zona RSI 1h */
  rsiZone: IcRsiZone;
  /** Valor crudo del RSI 1h al momento de la señal */
  rsi1h: number;
  /** Valor crudo del CI14 1h */
  ci14: number;
  /** Valor crudo del ADX14 1h */
  adx14: number;
  /** Precio de cierre de la vela 1h que disparó la señal */
  price: number;
  /** Timestamp Unix ms del cierre de la vela 1h */
  ts: number;
}

// ─── Entrada en la tabla IC por símbolo ───────────────────────────────────────

/** Mecanismo de entrada que se usará en 15m para esta señal */
export type IcSignalType = 'LPSY' | 'FAILURE_SWING';

/** Mecanismo que encontró el punto exacto de entrada */
export type IcEntryMechanism =
  | 'LPSY'
  | 'FAILURE_SWING'
  | 'TRIGGER_1M'
  | 'WEAK_RECOVERY'
  | 'PPCO_RESCUE';

export interface IcLookupEntry {
  /** Clave: "S1+S2+RSI" — e.g. "BEAR+GRIS_CLEAN+NEUTRAL" */
  key: string;
  direction: 'SHORT' | 'LONG';
  ic4h: number;
  icir: number;
  n: number;
  /** Movimiento promedio favorable (mag_win del backtest) */
  magWin: number;
  /** Movimiento promedio adverso en absoluto (mag_loss del backtest) */
  magLoss: number;
  /** SL sugerido = magLoss × 1.2 */
  sl_pct: number;
  /** TP sugerido = magWin × 0.8 */
  tp_pct: number;
  /**
   * Fracción Kelly del capital máximo por símbolo.
   * capital_actual = max_capital_usd (de colibri-params) × kelly_fraction
   * Ejemplo: kelly_fraction=0.60, max=100 → $60 de margen
   */
  kelly_fraction: number;
  /** Leverage — definido por símbolo en la tabla IC */
  leverage: number;
  /** Mecanismo de entrada en 15m — LPSY para continuación, FAILURE_SWING para reversión */
  entryMechanism: IcSignalType;
}

// ─── Señal que emite el IC Matrix Scanner ─────────────────────────────────────

export interface IcSignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  /** Contexto completo de los 3 screens al momento de la señal */
  context: IcContext;
  /** Entrada de la tabla IC que matcheó */
  lookup: IcLookupEntry;
  /**
   * Capital efectivo resuelto por el scanner = max_capital_usd × kelly_fraction.
   * Pre-calculado una vez en IcMatrixService para que los entry services lo usen directo.
   */
  resolvedCapital: number;
  /** Precio de referencia = cierre de la vela 1h que generó la señal */
  refPrice: number;
  /** Timestamp de generación de la señal */
  generatedAt: number;
  /**
   * Expira al próximo cierre de vela 4h.
   * Si S1 no cambió en ese cierre → el Entry Executor extiende automáticamente.
   */
  expiresAt: number;
  /**
   * Fuente del scanner que abrió esta ventana.
   * 'A' = scanner 1h + tabla IC (cierre de vela 4h).
   * 'B' = scanner 15m, pico simultáneo live RSI 1h + RSI 15m.
   * undefined = señal legacy sin campo.
   */
  scannerSource?: 'A' | 'B';
}

// ─── Señal de invalidación ────────────────────────────────────────────────────

export type InvalidationReason =
  | 'S1_FLIP' // MACD 4h cambió de estado
  | 'RSI_ZONE_EXIT' // RSI salió de la zona extrema (EXTREME_OB/OS rompe hacia arriba sin short)
  | 'OPPOSITE_SIGNAL' // llegó señal en dirección contraria
  | 'EXTENDED' // S1 igual al próximo 4h → ventana extendida (no es invalidación real)
  | 'TIMEOUT' // se agotaron todos los cierres 4h sin entrada
  | 'H3_EXPIRED' // la vela 4h entró en H3 — ventana consumida, esperar próxima
  | 'FRESH_GATE'; // 2+ velas 1h consecutivas con S1 opuesto — transición estructural detectada post-apertura

// ─── Señal que emite el Entry Executor cuando encontró entrada ────────────────

export interface EntryReadySignal {
  /** ID único de la operación — formato MTX-{YYYYMMDD}-{SYMBOL}-{DIR}-{HHmmss}-{4rand} */
  tradeId: string;
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  /**
   * Distancia absoluta SL en unidades de precio: |m1High - refPrice| + ATR_4h × atr_mult.
   * El IcMatrixExecutorService la convierte a % usando el fill price real y aplica rr_ratio.
   * Si está presente (>0), sl_pct y tp_pct son ignorados por el executor.
   */
  slDistAbs?: number;
  /** SL como % de distancia desde entryPrice — calculado por el executor desde slDistAbs */
  sl_pct: number;
  /** TP como % de distancia desde entryPrice — calculado por el executor desde slDistAbs × rr_ratio */
  tp_pct: number;
  /**
   * Ratio Lupa del capital: 0.5 / 0.75 / 1.0.
   * El executor lee max_capital_usd de matrix-params y calcula:
   *   capital = capitalRatio × max_capital_usd
   * No hay fallback — si falta en matrix-params, la orden no se ejecuta.
   */
  capitalRatio: number;
  /** Lupa score para trazabilidad en logs */
  lupaScore: number;
  /** IC de la señal — para trazabilidad */
  ic4h: number;
  icir: number;
  n: number;
  signalType: IcSignalType;
  /** Leverage — viene de matrix-params global (o override de símbolo en el futuro) */
  leverage: number;
  /** Mecanismo que encontró la entrada (puede ser distinto al signalType original) */
  mechanism: IcEntryMechanism;
  /** Scores del Trigger 1m (solo presentes si mechanism=TRIGGER_1M) */
  triggerScore?: number;
  triggerScoreA?: number;
  triggerScoreB?: number;
  /** Multiplicador de capital aplicado por el Trigger (1.0 si score≥7, 0.75 si 5-6) */
  triggerCapitalMultiplier?: number;
  /** Mecanismo Lupa que clasificó el M1: 'A' = M1A (≥60), 'CIMA' = zona media */
  lupaMechanism?: 'A' | 'CIMA';
  /** Capital ratio pre-trigger (solo lupa, antes del multiplicador del trigger) */
  lupaCapitalRatio?: number;
  /** RSI del pico M1 que activó el Trigger */
  m1Rsi?: number;
  /** Timestamp de la vela M1 (ms) */
  m1Ts?: number;
  /** true = pico detectado via dropAnchor acumulado, no drop directo */
  anchorFired?: boolean;
  /** # picos RSI previos en las últimas 20 velas al momento del M1 */
  m1PeakCount?: number;
  /** Contexto original de la señal IC */
  icContext: IcContext;
  /** Timestamp de la señal original */
  signalTs: number;
  /** Timestamp de la entrada encontrada */
  entryTs: number;
}
