// ─── Símbolos activos para BB_DUAL_V2 ────────────────────────────────────────
// Todos los 17 del backtest. Piloto: habilitar ATOM primero en colibri-params.json.
export const BB_SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT',
  'APTUSDT', 'SUIUSDT', 'OPUSDT', 'ATOMUSDT', 'ARBUSDT',
  'LDOUSDT', 'PENDLEUSDT', 'INJUSDT', 'WLDUSDT', 'SEIUSDT',
  'RUNEUSDT', 'TIAUSDT',
];

// ─── Parámetros del modelo BB_DUAL_V2 ────────────────────────────────────────
export const BB_PARAMS = {
  // Gates de régimen
  CI_MIN: 50,           // CI > 50 → lateral suficiente para BB_DUAL_V2
  CI_STRONG: 62,        // CI > 62 → BBDUAL_ONLY (señal de máxima calidad)

  // Bollinger Bands slow — señal primaria
  BB_PERIOD: 20,
  BB_STD: 2.0,

  // Bollinger Bands fast — capital premium (bonus "dual")
  BB_FAST_PERIOD: 4,
  BB_FAST_STD: 4.0,

  // Gate de mecha — rechazo intra-vela
  MECHA_MIN_PCT: 40,    // mecha ≥ 40% del rango total de la vela

  // Gate de hora UTC
  HOUR_MAX_UTC: 18,     // excluir sesión US tardía (18-23h UTC)

  // Stale check en el motor
  STALE_THRESHOLD_PCT: 0.35,

  // Cooldown de dedup por symbol+direction
  DEDUP_COOLDOWN_MS: 90 * 60 * 1000,  // 90 min

  // Scheduler
  TICK_INTERVAL_MS: 60_000,
  POST_TIMEOUT_MS: 3_000,
} as const;
