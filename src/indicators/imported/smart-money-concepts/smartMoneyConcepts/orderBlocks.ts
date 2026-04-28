import type { Candle, OrderBlock, Pivot } from './types';
import { Bias } from './types';

export function detectOrderBlocks(candles: Candle[], pivots: Pivot[]): OrderBlock[] {
  const orderBlocks: OrderBlock[] = [];
  if (pivots.length < 2) return orderBlocks;

  for (let i = 1; i < pivots.length; i++) {
    const prev = pivots[i - 1];
    const curr = pivots[i];
    // Detectar cambio de estructura
    if (prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      // Cambio alcista: buscar última vela bajista antes del movimiento
      const idx = curr.barIndex;
      for (let j = idx - 1; j >= 0; j--) {
        if (candles[j].close < candles[j].open) { // Vela bajista
          orderBlocks.push({
            barHigh: candles[j].high,
            barLow: candles[j].low,
            barTime: candles[j].time!,
            bias: Bias.BULLISH,
          });
          break;
        }
      }
    }
    if (prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      // Cambio bajista: buscar última vela alcista antes del movimiento
      const idx = curr.barIndex;
      for (let j = idx - 1; j >= 0; j--) {
        if (candles[j].close > candles[j].open) { // Vela alcista
          orderBlocks.push({
            barHigh: candles[j].high,
            barLow: candles[j].low,
            barTime: candles[j].time!,
            bias: Bias.BEARISH,
          });
          break;
        }
      }
    }
  }
  return orderBlocks;
} 