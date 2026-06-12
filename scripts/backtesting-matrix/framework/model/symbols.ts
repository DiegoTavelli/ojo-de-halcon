/**
 * framework/model/symbols.ts
 *
 * Universo de símbolos del IC Matrix y exclusiones por mecanismo.
 * Fuente de verdad única — sincronizado con ic-matrix.config.ts del motor.
 */

export const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT', 'PENDLEUSDT',
  'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT', 'OPUSDT', 'ARBUSDT',
  'LDOUSDT', 'WLDUSDT', 'SEIUSDT', 'RUNEUSDT', 'TIAUSDT', 'ENAUSDT',
  'JUPUSDT', 'WIFUSDT', 'BNBUSDT', '1000PEPEUSDT', 'RENDERUSDT', 'STRKUSDT',
  'XRPUSDT', 'ETHUSDT', 'FETUSDT', 'AAVEUSDT', 'CRVUSDT',
];

/**
 * Símbolos excluidos del mecanismo M1B (validado h28-h31).
 * Siguen operando con M1A sin restricción.
 *   1000PEPEUSDT — OOS=60% (h28-h29)
 *   AAVEUSDT     — OOS=44% (h30)
 *   FETUSDT      — OOS=60% (h30)
 */
export const M1B_EXCLUDED = new Set<string>([
  '1000PEPEUSDT',
  'AAVEUSDT',
  'FETUSDT',
]);

/** Sin exclusiones conocidas para M1A. */
export const M1A_EXCLUDED = new Set<string>();
