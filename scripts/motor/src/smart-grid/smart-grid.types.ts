/**
 * smart-grid.types.ts
 *
 * Tipos del sistema Smart Grid.
 * Contrato entre todos los servicios del módulo.
 */

// ─── Régimen de mercado ───────────────────────────────────────────────────────

export type SgRegime =
  | 'LATERAL'
  | 'GRIS_CLEAN'
  | 'GRIS_NOISY'
  | 'TRENDING'
  | 'NO_GRID';

export type SgTrendDir = 'LONG' | 'SHORT';
export type SgImpulse = 'BULL' | 'BEAR' | 'NEUTRAL';

export interface SgRegimeSnapshot {
  symbol: string;
  regime: SgRegime;
  trendDir: SgTrendDir | null;
  adx: number;
  diP: number;
  diN: number;
  ci: number;
  s1: SgImpulse;
  sma50: number;
  price: number;
  ts: number; // timestamp de la vela que originó la snapshot
}

// ─── Estado de la máquina de estados por símbolo ─────────────────────────────

export type SgGridState =
  | 'IDLE' // sin grid, sin capital asignado
  | 'NEUTRAL_ACTIVE' // grid neutral corriendo, órdenes en Binance
  | 'NEUTRAL_WAITING' // grid cerrado por re-anchor, esperando floor
  | 'TRENDING_ACTIVE' // grid direccional corriendo
  | 'PAUSED'; // NO_GRID detectado, sin órdenes, capital reservado

// ─── Configuración del grid ───────────────────────────────────────────────────

export type SgGridType = 'NEUTRAL' | 'LONG' | 'SHORT';

export interface SgGridConfig {
  type: SgGridType;
  symbol: string;
  centerPrice: number;
  upperLimit: number; // trigger re-anchor hacia arriba
  lowerLimit: number; // trigger re-anchor hacia abajo
  spacingPct: number; // 0.020 = 2%
  levels: number; // niveles a cada lado
  capitalUSD: number; // capital asignado del pool
  leverage: number;
  wel: number; // wallet exposure limit
}

// ─── Nivel de orden en el grid ───────────────────────────────────────────────

export interface SgOrderLevel {
  price: number;
  side: 'BUY' | 'SELL';
  orderId: string | null; // null = orden aún no colocada en Binance
  filled: boolean;
  filledAt: number | null; // timestamp ms
  qty: number; // en USDC (quote quantity)
}

// ─── Estado persistido por símbolo ───────────────────────────────────────────

export interface SgSymbolState {
  symbol: string;
  state: SgGridState;
  config: SgGridConfig | null;
  levels: SgOrderLevel[];
  openedAt: number | null; // timestamp ms apertura del grid actual
  waitingSince: number | null; // timestamp ms inicio de NEUTRAL_WAITING
  reanchors: number; // cuántas veces se re-ancló desde el inicio
  pnlAccumUSD: number; // PnL acumulado realizado (round-trips)
  roundTrips: number; // número de round-trips completados
  lastRegime: SgRegime | null; // último régimen detectado
  updatedAt: number; // timestamp ms última actualización
  // ── Stop dinámico (liqPrice × 1.10) ────────────────────────────────────────
  stopOrderId: string | null; // orderId del stop activo en Binance (null si no hay)
  liqPrice: number | null; // último precio de liquidación calculado
  stopPrice: number | null; // último stop colocado (liqPrice × SG_STOP_BUFFER)
  // ── Cursor de checkFills (evita recount de round-trips) ─────────────────────
  fillsLastTs: number | null; // timestamp ms del último trade procesado + 1
  // ── Fills sin pareja (cross-window pairing) ──────────────────────────────────
  unpairedFills: SgUnpairedFill[];
}

export interface SgUnpairedFill {
  side: 'BUY' | 'SELL';
  price: number;
  qty: number;
  ts: number;
}

// ─── Estado del pool de capital ───────────────────────────────────────────────

export interface SgPoolState {
  totalUSD: number;
  availableUSD: number;
  allocated: Record<string, number>; // symbol → capital asignado
  updatedAt: number;
}

// ─── Entrada del historial (cierre de episodio) ───────────────────────────────

export type SgCloseReason =
  | 'REGIME_CHANGED' // el régimen cambió (neutral→trending, trending→neutral, etc.)
  | 'REANCHOR_DOWN' // precio tocó límite inferior → re-anchor
  | 'REANCHOR_UP' // precio tocó límite superior → re-anchor
  | 'NO_GRID_PAUSE' // NO_GRID detectado
  | 'STOP_LOSS' // stop dinámico (liqPrice × buffer) activado
  | 'MANUAL'; // cierre manual por el operador

export interface SgEpisodeRecord {
  tradeId: string; // SG-{YYYYMMDD}-{SYMBOL}-{TYPE}-{HHmmss}
  symbol: string;
  type: SgGridType;
  openedAt: number;
  closedAt: number;
  daysActive: number;
  capitalUSD: number;
  pnlUSD: number;
  roundTrips: number;
  reanchors: number;
  closeReason: SgCloseReason;
  regimeAtOpen: SgRegime;
  trendDirAtOpen: SgTrendDir | null;
  centerPrice: number;
  closePrice: number;
}

// ─── Parámetros de un símbolo (de smart-grid-params.json) ────────────────────

export interface SgSymbolParams {
  enabled: boolean;
  capitalUSD: number; // capital asignado del pool para este símbolo
  leverage: number;
  spacingPct: number; // 0.020 = 2%
  atrMult: number; // rango = ATR × atrMult × 0.80
  wel: number; // wallet exposure limit
  minAtrPct: number; // ATR mínimo para abrir (filtra vol muy baja)
}

// ─── Eventos del grid (JSONL por día en data/smart-grid/) ────────────────────

export type SgGridEvent =
  | {
      ts: number;
      sym: string;
      event: 'FILL';
      side: 'BUY' | 'SELL';
      price: number;
      qty: number;
    }
  | {
      ts: number;
      sym: string;
      event: 'ROUND_TRIP';
      buyPrice: number;
      sellPrice: number;
      pnlUSD: number;
      roundTripN: number;
    }
  | {
      ts: number;
      sym: string;
      event: 'REPLENISH';
      buyPrice: number;
      sellPrice: number;
      newBuyId: string | null;
      newSellId: string | null;
    }
  | {
      ts: number;
      sym: string;
      event: 'REANCHOR';
      dir: 'UP' | 'DOWN';
      oldCenter: number;
      newCenter: number;
    }
  | { ts: number; sym: string; event: 'STOP_HIT'; stopPrice: number };

// ─── Evento de transición (para logging) ─────────────────────────────────────

export type SgTransitionEvent =
  | {
      type: 'GRID_OPENED';
      symbol: string;
      gridType: SgGridType;
      capital: number;
      center: number;
      levels: number;
    }
  | {
      type: 'GRID_CLOSED';
      symbol: string;
      reason: SgCloseReason;
      pnl: number;
      rts: number;
    }
  | {
      type: 'REANCHOR';
      symbol: string;
      dir: 'UP' | 'DOWN';
      oldCenter: number;
      newCenter: number;
    }
  | {
      type: 'FLOOR_DETECTED';
      symbol: string;
      waitDays: number;
      newCenter: number;
    }
  | { type: 'REGIME_CHANGE'; symbol: string; from: SgRegime; to: SgRegime }
  | {
      type: 'POOL_UPDATE';
      available: number;
      total: number;
      allocated: Record<string, number>;
    }
  | {
      type: 'ROUND_TRIP';
      symbol: string;
      buyPrice: number;
      sellPrice: number;
      profitUSD: number;
    };
