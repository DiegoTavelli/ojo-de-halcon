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

export type IcSignalType = 'TYPE_A' | 'TYPE_B';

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
  /** Capital en USD (Quarter o Half Kelly según ICIR) */
  capital: number;
  /** Mecanismo de entrada preferido para esta señal */
  entryMechanism: 'BB_DUAL' | 'FAILURE_SWING';
  type: IcSignalType;
}

// ─── Señal que emite el IC Matrix Scanner ─────────────────────────────────────

export interface IcSignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  /** Contexto completo de los 3 screens al momento de la señal */
  context: IcContext;
  /** Entrada de la tabla IC que matcheó */
  lookup: IcLookupEntry;
  /** Precio de referencia = cierre de la vela 1h que generó la señal */
  refPrice: number;
  /** Timestamp de generación de la señal */
  generatedAt: number;
  /**
   * Expira al próximo cierre de vela 4h.
   * Si S1 no cambió en ese cierre → el Entry Executor extiende automáticamente.
   */
  expiresAt: number;
}

// ─── Señal de invalidación ────────────────────────────────────────────────────

export type InvalidationReason =
  | 'S1_FLIP'        // MACD 4h cambió de estado
  | 'RSI_ZONE_EXIT'  // RSI salió de la zona extrema (EXTREME_OB/OS rompe hacia arriba sin short)
  | 'OPPOSITE_SIGNAL' // llegó señal en dirección contraria
  | 'EXTENDED'       // S1 igual al próximo 4h → ventana extendida (no es invalidación real)
  | 'TIMEOUT';       // se agotaron todos los cierres 4h sin entrada

// ─── Señal que emite el Entry Executor cuando encontró entrada ────────────────

export interface EntryReadySignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  sl_pct: number;
  tp_pct: number;
  capital: number;
  /** IC de la señal — para trazabilidad en el trade log */
  ic4h: number;
  icir: number;
  n: number;
  signalType: IcSignalType;
  /** Mecanismo que encontró la entrada */
  mechanism: 'BB_DUAL' | 'FAILURE_SWING';
  /** Contexto original de la señal IC */
  icContext: IcContext;
  /** Timestamp de la señal original */
  signalTs: number;
  /** Timestamp de la entrada encontrada */
  entryTs: number;
}
