// ─── Signal que construye HalconService desde el snapshot de mercado ──────────

export interface HalconSignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';

  // Precio y momentum
  price: number;
  rsi15m: number;
  pump24h: number; // % en 24h
  volRatio: number; // vs promedio 20 velas
  mechaPct: number; // % de mecha en dirección del trade (short=top, long=bot)

  // Contexto macro
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  smcBias1h: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  funding: number; // % actual del par

  // Estructura SMC
  obPresent: boolean;
  obHigh: number | null;
  obLow: number | null;
  choch: number | null; // nivel CHoCH de referencia

  // Tiempo
  hourUTC: number;
}

// ─── Resultado del filtro ─────────────────────────────────────────────────────

export interface HalconFilterResult {
  approved: boolean;
  decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  conviction: 'ALTA' | 'MEDIA' | 'BAJA' | 'VETO';
  score: number;
  reason: string;
}

// ─── Posición abierta (persiste en halcon-state.json) ────────────────────────

export interface HalconPosition {
  side: 'SHORT' | 'LONG';
  entry: number;
  sl: number;
  tp: number;
  qty: number;
  slAlgoId: number;
  tpAlgoId: number;
  obHigh: number | null;
  obLow: number | null;
  choch: number | null;
  rsiEntry: number;
  volEntry?: number;
  score?: number;
  conviction?: string;
  openedAt: string; // ISO timestamp
  beSent?: boolean; // true una vez que el SL fue movido a entry (BE)
}

// ─── Estado por símbolo ───────────────────────────────────────────────────────

export type HalconMode = 'detecting' | 'monitoring';

export interface HalconSymbolState {
  mode: HalconMode;
  position: HalconPosition | null;
}

export type HalconState = Record<string, HalconSymbolState>;

// ─── Config por símbolo (halcon-params.json) ──────────────────────────────────

export interface HalconSymbolParams {
  enabled: boolean;
  capital: number;
  leverage: number;
  tp_pct: number;
  sl_pct: number;
  maxHoldMin: number; // cierre forzado si supera N minutos
}

// ─── Config del registro HALCON_SYMBOLS ──────────────────────────────────────

export interface HalconSymbolConfig {
  filter: (signal: HalconSignal) => HalconFilterResult;
}

// ─── Snapshot raw de mercado (interno al service) ────────────────────────────

export interface HalconSnapshot {
  symbol: string;
  price: number;
  rsi15m: number;
  pump24h: number;
  volRatio: number;
  bbShortSignal: boolean;
  bbLongSignal: boolean;
  wickTopPct: number; // mecha superior como % del rango
  wickBotPct: number; // mecha inferior como % del rango
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  smcBias1h: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  obShort: { high: number; low: number } | null;
  obLong: { high: number; low: number } | null;
  chochShort: number | null;
  chochLong: number | null;
  funding: number;
  ts: number;
}
