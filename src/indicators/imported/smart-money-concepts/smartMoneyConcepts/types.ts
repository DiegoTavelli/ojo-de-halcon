// Types for Smart Money Concepts indicator

export type Candle = {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  time?: number;
};

export enum Bias {
  BULLISH = 'BULLISH',
  BEARISH = 'BEARISH',
}

export enum StructureType {
  BOS = 'BOS',
  CHOCH = 'CHoCH',
}

// Trend context used internally to distinguish BOS vs CHoCH
export enum TrendContext {
  BULLISH = 'BULLISH',
  BEARISH = 'BEARISH',
  NEUTRAL = 'NEUTRAL',
}

export type Pivot = {
  currentLevel: number;
  lastLevel: number;
  crossed: boolean;
  barTime?: number;
  barIndex: number;
  type: 'high' | 'low';
  label?: 'HH' | 'LH' | 'LL' | 'HL';
  trendContext?: TrendContext; // trend at the moment this pivot was formed
};

export type OrderBlock = {
  barHigh: number;
  barLow: number;
  barTime: number;
  bias: Bias;
};

export type FairValueGap = {
  top: number;
  bottom: number;
  bias: Bias;
}; 