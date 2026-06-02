// ─── Model assignment per symbol ─────────────────────────────────────────────
export type ModelType = 'T1' | 'ET' | 'BOTH' | 'OFF';

export const MODEL_MAP: Record<string, ModelType> = {
  // BOTH — T1 Confirmed + Early Touch
  APTUSDT:    'BOTH',
  SUIUSDT:    'BOTH',
  OPUSDT:     'BOTH',
  ATOMUSDT:   'BOTH',
  NEARUSDT:   'BOTH',
  SOLUSDT:    'BOTH',
  LINKUSDT:   'BOTH',
  ARBUSDT:    'BOTH',
  LDOUSDT:    'BOTH',
  PENDLEUSDT: 'BOTH',
  // T1 only — Early Touch no tiene edge en estos
  INJUSDT:    'T1',
  WLDUSDT:    'T1',
  DOTUSDT:    'T1',
  SEIUSDT:    'T1',
  AVAXUSDT:   'T1',
  // ET only — T1 confirmed pierde en estos
  RUNEUSDT:   'ET',
  TIAUSDT:    'ET',
  // OFF — descartados, ningún modelo tiene edge
  // STXUSDT:    'OFF',
  // ENAUSDT:    'OFF',
};

export const ACTIVE_SYMBOLS = Object.entries(MODEL_MAP)
  .filter(([, m]) => m !== 'OFF')
  .map(([sym]) => sym);

// ─── Scanner parameters ───────────────────────────────────────────────────────
export const PARAMS = {
  // Regime
  CI_THRESHOLD: 45,    // CI < 45 → trending
  CI_STRONG:    35,    // CI < 35 → trending fuerte (+1 score)

  // T1 Confirmed
  SQZ_MIN_T1:   5,     // sqz_dur mínimo para score +1
  SCORE_MIN:    3,     // score mínimo para emitir señal T1
  VOL_THRESHOLD: 1.2,  // vol ratio mínimo para score +1
  SLOPE_MIN:    0.0001, // EMA20 slope mínimo para dirección definida

  // Early Touch
  SQZ_MIN_ET:   6,     // sqz_dur mínimo para ET
  ET_LONG_PCT:  0.030, // LONG: precio dentro del 3% de la banda inferior
  // SHORT: precio debe CRUZAR la banda superior (no approach)

  // BB / KC
  BB_PERIOD:    20,
  BB_MULT:      2.0,
  KC_ATR_PERIOD: 20,
  KC_MULT:      1.5,
  CI_PERIOD:    14,

  // MACD 1h
  MACD_FAST:    12,
  MACD_SLOW:    26,
  MACD_SIGNAL:  9,
  MACD_REFRESH_MS: 65_000, // refrescar MACD 1h cada 65s

  // Scheduler
  TICK_INTERVAL_MS: 60_000,  // loop completo cada 60s
  POST_TIMEOUT_MS:  3_000,   // timeout HTTP POST al motor

  // TP/SL propuestos en la señal (motor puede override)
  TP_PCT: 1.0,
  SL_PCT: 1.0,
} as const;
