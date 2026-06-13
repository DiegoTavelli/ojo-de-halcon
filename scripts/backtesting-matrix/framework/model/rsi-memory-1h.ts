/**
 * framework/model/rsi-memory-1h.ts
 *
 * Detección y lookup de extremos locales RSI 1h.
 *
 * Para CIMA:
 *   SHORT → findMostRecentPeak1h()   — pico RSI 1h (local máximo) más reciente
 *   LONG  → findMostRecentTrough1h() — trough RSI 1h (local mínimo) más reciente
 *
 * Uso en backtesting:
 *   const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
 *   const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);
 *   // en el loop de señales:
 *   const prev1h = dir === 'SHORT'
 *     ? findMostRecentPeak1h(peaks1h, signal.ts)
 *     : findMostRecentTrough1h(troughs1h, signal.ts);
 *   const result = detectCima(signal, drop, prev1h, ...);
 *
 * Uso en producción (motor):
 *   CimaRsiMemoryService mantiene peaks/troughs en un ring buffer en memoria,
 *   actualizado en cada cierre de vela 1h. Misma interfaz Rsi1hExtreme.
 */

export interface Rsi1hExtreme {
  ts:  number;
  rsi: number;
}

const RSI_PEAK_MIN_1H   = 48;   // RSI mínimo para considerar un local máximo (SHORT)
const RSI_TROUGH_MAX_1H = 52;   // RSI máximo para considerar un local mínimo (LONG)
export const LOOKBACK_1H_MS = 16 * 3_600_000;  // 16h hacia atrás desde la señal

// ─── Builders (backtesting) ───────────────────────────────────────────────────

/**
 * Detecta picos locales RSI 1h (útiles para SHORT — lower high).
 * Un pico es un máximo local con RSI ≥ RSI_PEAK_MIN_1H.
 */
export function build1hRsiPeaks(
  bars1h: Array<{ ts: number }>,
  rsi1h:  number[],
): Rsi1hExtreme[] {
  const out: Rsi1hExtreme[] = [];
  for (let i = 1; i < bars1h.length - 1; i++) {
    if (isNaN(rsi1h[i])) continue;
    if (
      rsi1h[i] > rsi1h[i - 1] &&
      rsi1h[i] > rsi1h[i + 1] &&
      rsi1h[i] >= RSI_PEAK_MIN_1H
    ) {
      out.push({ ts: bars1h[i].ts, rsi: rsi1h[i] });
    }
  }
  return out;
}

/**
 * Detecta troughs locales RSI 1h (útiles para LONG — higher low).
 * Un trough es un mínimo local con RSI ≤ RSI_TROUGH_MAX_1H.
 */
export function build1hRsiTroughs(
  bars1h: Array<{ ts: number }>,
  rsi1h:  number[],
): Rsi1hExtreme[] {
  const out: Rsi1hExtreme[] = [];
  for (let i = 1; i < bars1h.length - 1; i++) {
    if (isNaN(rsi1h[i])) continue;
    if (
      rsi1h[i] < rsi1h[i - 1] &&
      rsi1h[i] < rsi1h[i + 1] &&
      rsi1h[i] <= RSI_TROUGH_MAX_1H
    ) {
      out.push({ ts: bars1h[i].ts, rsi: rsi1h[i] });
    }
  }
  return out;
}

// ─── Lookup helpers ───────────────────────────────────────────────────────────

/**
 * Retorna el pico 1h más reciente antes de signalTs, dentro de la ventana de 16h.
 * Uso: SHORT — buscar el pico RSI 1h previo para calcular lower high.
 */
export function findMostRecentPeak1h(
  peaks:    Rsi1hExtreme[],
  signalTs: number,
  lookbackMs = LOOKBACK_1H_MS,
): Rsi1hExtreme | null {
  return findMostRecent(peaks, signalTs, lookbackMs);
}

/**
 * Retorna el trough 1h más reciente antes de signalTs, dentro de la ventana de 16h.
 * Uso: LONG — buscar el trough RSI 1h previo para calcular higher low.
 */
export function findMostRecentTrough1h(
  troughs:  Rsi1hExtreme[],
  signalTs: number,
  lookbackMs = LOOKBACK_1H_MS,
): Rsi1hExtreme | null {
  return findMostRecent(troughs, signalTs, lookbackMs);
}

function findMostRecent(
  arr:       Rsi1hExtreme[],
  signalTs:  number,
  lookbackMs: number,
): Rsi1hExtreme | null {
  const cutoff = signalTs - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of arr) {
    if (e.ts < signalTs && e.ts >= cutoff) {
      if (!best || e.ts > best.ts) best = e;
    }
  }
  return best;
}
