/**
 * post-peak-gate.ts
 *
 * PPCO (Post-Peak Candle Observer) — funciones puras del gate.
 *
 * Criterio validado en backtest H10/H11 (2024-06 → hoy, 26 símbolos):
 *   rsiDrop2 > 3  AND  avgCLV2 < -0.2
 *
 * SHORT únicamente. En LONG el CLV bajista indica comprador ausente cuando
 * necesitamos que esté presente — efecto inverso confirmado en H10 (-57pp WR).
 *
 * Resultados:
 *   Lupa aprobado + PPCO (SHORT):      WR 87.7%  (+14.9pp vs base 74.7%)
 *   BELOW_THRESHOLD + PPCO (SHORT):    WR 83.2%  (+16.6pp vs base 66.6%)
 *   IS-OOS delta:                      < 2pp en ambos casos
 */

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface PpcoMetrics {
  /** CLV de la vela M1+1: (2×c - l - h) / (h - l), rango [-1, +1] */
  clv1: number;
  /** CLV de la vela M1+2 */
  clv2: number;
  /** Promedio CLV velas M1+1 y M1+2 */
  avgClv2: number;
  /** RSI[M1] - RSI[M1+2]: cuánto bajó el RSI en 2 velas */
  rsiDrop2: number;
}

export interface PpcoCandle {
  h: number;
  l: number;
  c: number;
  ts: number; // segundos (igual que el fetcher)
}

// ─── Funciones puras exportadas ───────────────────────────────────────────────

/**
 * Close Location Value de una vela.
 * +1 = cierre en el high (comprador total)
 * -1 = cierre en el low (vendedor total)
 *  0 = cierre en el mid
 */
export function calcClvBar(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  if (range === 0) return 0;
  return (2 * bar.c - bar.l - bar.h) / range;
}

/**
 * Evalúa si el gate PPCO se cumple.
 * Umbral validado en H10b: rsiDrop2 > 3 AND avgClv2 < -0.2
 * Solo para SHORT — no llamar en dirección LONG.
 */
export function checkPpcoGate(avgClv2: number, rsiDrop2: number): boolean {
  return rsiDrop2 > 3 && avgClv2 < -0.2;
}

/**
 * Extrae métricas post-pico dado el timestamp de la vela M1 y el estado
 * actual del array de velas cerradas + RSI precalculado.
 *
 * Retorna null si:
 *   - La vela M1 no se encuentra en el array (muy antigua)
 *   - No hay ≥ 2 velas cerradas después de M1
 *   - Los RSI post-pico son NaN
 */
export function extractPpcoMetrics(
  m1CandleTs: number,     // timestamp en SEGUNDOS de la vela del pico M1
  closedCandles: PpcoCandle[],
  rsiArr: number[],
  m1Rsi: number,          // RSI del pico M1 (ya conocido, para calcular drop)
): PpcoMetrics | null {
  const m1Idx = closedCandles.findIndex((c) => c.ts === m1CandleTs);
  if (m1Idx < 0) return null;
  if (m1Idx + 2 >= closedCandles.length) return null;

  const r1 = rsiArr[m1Idx + 1];
  const r2 = rsiArr[m1Idx + 2];
  if (isNaN(r1) || isNaN(r2)) return null;

  const clv1 = calcClvBar(closedCandles[m1Idx + 1]);
  const clv2 = calcClvBar(closedCandles[m1Idx + 2]);

  return {
    clv1,
    clv2,
    avgClv2: (clv1 + clv2) / 2,
    rsiDrop2: m1Rsi - r2,
  };
}

/**
 * Dado el array de velas cerradas y el timestamp M1, indica cuántas
 * velas cerradas hay después de M1. Útil para el log de progreso.
 */
export function countClosedAfterM1(
  m1CandleTs: number,
  closedCandles: PpcoCandle[],
): number {
  const m1Idx = closedCandles.findIndex((c) => c.ts === m1CandleTs);
  if (m1Idx < 0) return -1;
  return closedCandles.length - m1Idx - 1;
}
