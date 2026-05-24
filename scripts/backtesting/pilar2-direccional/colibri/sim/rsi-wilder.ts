/**
 * rsi-wilder.ts — RSI Wilder puro, sin dependencias.
 * Idéntico al computeRsiSeries de RsiPatternFilter en producción.
 */

export const RSI_PERIOD = 14;

/**
 * Calcula RSI Wilder rolling sobre el array completo de closes.
 * rsiValues[i] = RSI usando todos los closes hasta el índice i (inclusive).
 * Los primeros RSI_PERIOD valores retornan 50 (warm-up insuficiente).
 */
export function computeRsiSeries(closes: number[], period = RSI_PERIOD): number[] {
  const result = new Array<number>(closes.length).fill(50);
  if (closes.length < period + 1) return result;

  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  result[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

/**
 * Calcula ATR Wilder(14) como % del precio.
 * Usado para calibrar umbrales por símbolo (factor de escala relativo a SOL).
 */
export function computeAtrPct(rows: { high: number; low: number; close: number }[], period = RSI_PERIOD): number {
  if (rows.length < period + 1) return 0;
  const trs: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    trs.push(Math.max(
      rows[i].high - rows[i].low,
      Math.abs(rows[i].high - rows[i - 1].close),
      Math.abs(rows[i].low  - rows[i - 1].close),
    ));
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  const lastClose = rows[rows.length - 1].close;
  return lastClose > 0 ? (atr / lastClose) * 100 : 0;
}
