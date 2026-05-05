export type Direction = 'SHORT' | 'LONG';
export type DecisionValue = 'ENTRAR' | 'ESPERAR' | 'SKIP';
export type Confidence = 'ALTA' | 'MEDIA' | 'BAJA';

export interface Snapshot {
  price: number;
  bb_touch: string;
  rsi_15m: number;
  wick_pct: number;
  pump_24h: number;
  vol_ratio: number;
  smc_bias_1h: 'BEARISH' | 'BULLISH' | 'NEUTRAL';
  choch: 'BEARISH' | 'BULLISH' | null;
  ob_high: number | null;
  ob_low: number | null;
  ob_present: boolean;
  btc_bias_4h: 'BEARISH' | 'BULLISH' | 'NEUTRAL';
  hour_utc: number;
  score: number;
}

export interface AutoFetched {
  btc_funding?: number;
  sol_funding?: number;
  sol_oi_delta_1h?: number;
  btc_dominance?: number;
  [key: string]: unknown;
}

export interface SignalEvent {
  event: 'SIGNAL';
  id: string;
  symbol: string;
  direction: Direction;
  snapshot: Snapshot;
  auto_fetched: AutoFetched;
  ts: number;
}

export interface FetchRequest {
  event: 'FETCH_REQUEST';
  signal_id: string;
  fetch: string[];
}

export interface FetchResponse {
  event: 'FETCH_RESPONSE';
  signal_id: string;
  data: Record<string, unknown>;
}

export interface ExecuteParams {
  type: 'MARKET' | 'LIMIT';
  side: Direction;
  capital: number;
  leverage: number;
  sl_pct: number;
  tp_pct: number;
  max_time_h?: number;
  monitor_params: {
    ob_high: number | null;
    ob_low: number | null;
    choch_level: number | null;
    rsi_entry: number;
  };
}

export interface DecisionEvent {
  event: 'DECISION';
  signal_id: string;
  decision: DecisionValue;
  confidence?: Confidence;
  reasoning: string;
  execute?: ExecuteParams;
}

export interface SessionConfig {
  date: string;
  symbol: string;
  direction_bias: 'SHORT_PREFERRED' | 'LONG_PREFERRED' | 'BOTH';
  capital_per_trade: number;
  leverage: number;
  max_trades_day: number;
  short_min_score: number;
  long_min_score: number;
  long_extra_condition?: string;
  veto_hours_utc: number[];
  notes: string;
  auto_fetch: string[];
}

export interface TradeRecord {
  signal_id: string;
  symbol: string;
  direction: Direction;
  decision: DecisionValue;
  confidence: Confidence | undefined;
  reasoning: string;
  status: 'OPEN' | 'CLOSED';
  entry_price?: number;
  qty?: number;
  sl_pct?: number;
  tp_pct?: number;
  max_time_at?: number;
  executed_at?: number;
  closed_at?: number;
  exit_price?: number;
  pnl?: number;
  exit_reason?: string;
  sl_algo_id?: number;
  tp_algo_id?: number;
  snapshot_at_entry?: Record<string, unknown>;
  invalidation?: {
    type: string;
    detail: string;
    price: number;
    pnl: number;
    ts: number;
  };
}

// ─── Mantis ───────────────────────────────────────────────────────────────────

export interface MantisConfig {
  symbol: string;
  /** Precio del pico del pump. SL estructural = dynamic_high × 1.025 */
  pump_high: number;
  capital: number;
  leverage: number;
  active: boolean;
  /** % por debajo del entry para SHORT TP. Default: 25 */
  tp_pct?: number;
  /** Funding mínimo % — veto absoluto si funding ≤ este valor. Default: 0.03 */
  funding_min?: number;
  /** % de distancia al TP para emitir ALERT:MANTIS:TP_ZONE. Default: 8 */
  alert_pct?: number;
  // ─── Parámetros del modelo de detección v3 (Capa 1/2 en 1m) ───────────────
  /** Ventana de velas 1m para Capa 1/2. Default: 8 */
  window_1m?: number;
  /** Condiciones mínimas Capa 1 para activar distribución. Default: 2 */
  capa1_min?: number;
  /** Score confirmatorio mínimo en Capa 2 para ENTRY vs ALERT. Default: 1 */
  capa2_conf?: number;
}

export interface MantisPosition {
  symbol: string;
  side: 'SHORT';
  entry_price: number;
  qty: number;
  sl_price: number;
  tp_price: number;
  sl_algo_id: number;
  tp_algo_id: number;
  entry_ts: number;
  /** true cuando ya se emitió ALERT:MANTIS:TP_ZONE para no duplicar */
  tp_alerted: boolean;
  /** Vincula esta posición con la decisión que la originó */
  decision_ts: number;
}

/** Datos de la señal en el momento de detección — persisten para aprendizaje */
export interface MantisSignalSnapshot {
  price: number;
  pump_high: number;
  sl_price: number;
  tp_price: number;
  funding: number;
  capital: number;
  leverage: number;
  tp_pct: number;
  // ─── Campos de detección v3 (Capa 1/2 en 1m) ──────────────────────────────
  /** Patrón Capa 2 que disparó la señal: A=quiebre low, B=wick rechazo, C=vela roja fuerte */
  pattern: 'A' | 'B' | 'C' | null;
  /** Score confirmatorio: martillo +1, MACD_neg +1, funding>0.05% +1 */
  score_conf: number;
  /** Cantidad de condiciones Capa 1 activas (max 4) */
  capa1_count: number;
  /** Condiciones Capa 1 activas */
  capa1_conditions: {
    lower_highs: boolean;
    vol_balance: boolean;
    weak_greens: boolean;
    tight_range: boolean;
  };
  /** Max high de las últimas 4 velas 1m — SL = dynamic_high × 1.025 */
  dynamic_high: number;
  /** Min low de la ventana 1m (excl. vela actual) — Patrón A quiebra este nivel */
  window_low: number;
  // ─── Contexto macro ─────────────────────────────────────────────────────────
  /** Sesgo BTC en 4h: ¿los últimos 2 cierres suben? */
  btc_bias_4h: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  /** Variación % de BTC en la última hora */
  btc_change_1h: number;
  /** RSI 14 del símbolo en 4h */
  rsi_4h: number;
  /** Cambio % de Open Interest en la última hora */
  oi_delta_1h: number;
  /** Últimas 5 velas 15m completas */
  candles_15m_last5: {
    o: number;
    h: number;
    l: number;
    c: number;
    vol: number;
  }[];
  /** bid_vol / ask_vol en orderbook top 20 */
  depth_ratio: number;
}

/**
 * Registro de decisión persistido en data/mantis-decisions.json.
 * Una decisión por señal 4/4 — sea confirm, skip o timeout_skip.
 */
export interface MantisDecision {
  /** Timestamp de la señal — clave primaria, vincula con MantisTradeResult */
  decision_ts: number;
  symbol: string;
  action: 'confirm' | 'confirm_failed' | 'skip' | 'timeout_skip';
  action_ts: number;
  /** Razón declarada por Claude al confirmar o rechazar */
  reason?: string;
  /** Snapshot completo de las condiciones en el momento de la señal */
  snapshot: MantisSignalSnapshot;
  /** Precio real de entrada (solo si action = 'confirm') */
  entry_price?: number;
}

/**
 * Resultado del trade persistido en data/mantis-trade-results.json.
 * Join con MantisDecision via decision_ts + symbol para el loop de aprendizaje.
 */
export interface MantisTradeResult {
  /** Vincula con MantisDecision.decision_ts */
  decision_ts: number;
  symbol: string;
  entry_price: number;
  exit_price: number;
  outcome: 'TP_HIT' | 'SL_HIT' | 'POSITION_CLOSED';
  /** PnL en USDT antes de fees: (entry - exit) × qty */
  pnl_usd: number;
  duration_min: number;
  closed_ts: number;
}
