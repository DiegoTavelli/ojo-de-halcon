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
