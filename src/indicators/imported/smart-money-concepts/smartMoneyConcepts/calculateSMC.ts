import type { Candle, Pivot, OrderBlock } from './types';
import { detectPivots } from './pivots';
import { detectOrderBlocks } from './orderBlocks';

export function calculateSMC(candles: Candle[], pivotSize = 5): { pivots: Pivot[]; orderBlocks: OrderBlock[] } {
  const pivots = detectPivots(candles, pivotSize);
  const orderBlocks = detectOrderBlocks(candles, pivots);
  return { pivots, orderBlocks };
} 