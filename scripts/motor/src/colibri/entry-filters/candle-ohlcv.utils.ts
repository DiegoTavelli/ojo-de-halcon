// ── candle-ohlcv.utils.ts — utilidades OHLCV compartidas ─────────────────────
// Cálculos de VSA/Wyckoff derivados de OHLCV puro (sin open requerido).
// Usados por todas las condiciones de peak1, peak2 y fresh-candle.
//
// Nota sobre open: nuestro buffer de precio solo almacena high/low/close/volume.
// Para wick ratios usamos close como proxy del body extremo:
//   SHORT: upper shadow proxy = (high - close) / range  → cuánto cayó desde el high
//   LONG:  lower shadow proxy = (close - low) / range   → cuánto rebotó desde el low
// Esto equivale a (1 - close_position) para SHORT y close_position para LONG.
// Es válido porque en velas de rechazo bajista el close ≈ mínimo del body.

/** Estructura mínima de vela — solo lo que tenemos en el buffer */
export interface OhlcvCandle {
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ─── VSA Axis 1: Close Position (dirección del resultado) ─────────────────────

/**
 * Close Position: dónde cerró la vela dentro de su rango. Rango [0, 1].
 * 1.0 = cerró en el high exacto | 0.0 = cerró en el low exacto.
 * Equivalente: CLV = closePosition × 2 - 1  (nuestro formato interno [-1,+1]).
 */
export function closePosition(c: OhlcvCandle): number {
  const range = c.high - c.low;
  return range > 0 ? (c.close - c.low) / range : 0.5;
}

/**
 * CLV (Close Location Value): [-1, +1].
 * > +0.5 = cierra en mitad superior | < -0.5 = cierra en mitad inferior.
 * Equivalente a close_position × 2 - 1.
 */
export function calcClv(c: OhlcvCandle): number {
  return closePosition(c) * 2 - 1;
}

// ─── VSA Axis 2: Spread Ratio (magnitud del resultado) ────────────────────────

/**
 * Spread Ratio: rango de la vela vs. spread promedio del buffer.
 * ≥ 1.2 = Wide (señal de convicción) | ≤ 0.83 = Narrow (sin convicción)
 *
 * @param c    Vela a evaluar
 * @param buf  Buffer de referencia (últimas N velas para calcular promedio)
 */
export function spreadRatio(c: OhlcvCandle, buf: OhlcvCandle[]): number {
  if (buf.length === 0) return 1.0;
  const avgSpread = buf.reduce((s, b) => s + (b.high - b.low), 0) / buf.length;
  return avgSpread > 0 ? (c.high - c.low) / avgSpread : 1.0;
}

// ─── VSA Axis 3: Shadow Proxies (sin open) ───────────────────────────────────

/**
 * Upper shadow proxy para SHORT (rechazo bajista): fracción del rango
 * desde el close hasta el high. Sin open, asume close ≈ extremo inferior del body.
 * Rango [0, 1]. 0.7 = close está en el 30% inferior → wick largo hacia arriba.
 */
export function upperShadowProxy(c: OhlcvCandle): number {
  const range = c.high - c.low;
  return range > 0 ? (c.high - c.close) / range : 0;
}

/**
 * Lower shadow proxy para LONG (rechazo alcista): fracción del rango
 * desde el low hasta el close. Sin open, asume close ≈ extremo superior del body.
 * Rango [0, 1]. 0.7 = close está en el 70% superior → wick largo hacia abajo.
 */
export function lowerShadowProxy(c: OhlcvCandle): number {
  const range = c.high - c.low;
  return range > 0 ? (c.close - c.low) / range : 0;
}

// ─── VSA Ley: Effort vs Result ────────────────────────────────────────────────

/**
 * Effort vs Result ratio: spread_ratio / vol_ratio.
 *
 * < 0.5 = mucho vol (esfuerzo), poco movimiento (resultado)
 *         → profesionales absorbiendo la dirección = divergencia bearish en upbar
 * > 2.0 = poco vol, gran movimiento = momentum real sin resistencia
 *
 * Interpretar siempre en contexto de dirección de la vela.
 */
export function effortVsResult(
  c: OhlcvCandle,
  buf: OhlcvCandle[],
  vol20avg: number,
): number {
  const sr = spreadRatio(c, buf);
  const vr = vol20avg > 0 ? c.volume / vol20avg : 1.0;
  return vr > 0 ? sr / vr : sr;
}

// ─── Umbrales VSA (literatura: PyQuantLab, ATAS, Wyckoff Analytics) ───────────

export const VSA = {
  // Volumen
  VOL_CLIMAX: 2.0, // ≥ 2x = Climax (BC, SC, UTAD)
  VOL_HIGH: 1.2, // ≥ 1.2x = High (Weakness, Upthrust)
  VOL_LOW: 0.5, // ≤ 0.5x = Low (No Demand, No Supply)

  // Spread
  SPREAD_WIDE: 1.2, // ≥ 1.2x = Wide spread (convicción)
  SPREAD_NARROW: 0.83, // ≤ 0.83x = Narrow (sin convicción)

  // Close position (close_position = CLV normalizado a [0,1])
  CLOSE_HIGH: 0.7, // ≥ 0.70 = cierra en tercio superior
  CLOSE_MID_HI: 0.5, // umbral medio-alto
  CLOSE_MID_LO: 0.3, // umbral medio-bajo
  CLOSE_LOW: 0.3, // ≤ 0.30 = cierra en tercio inferior

  // Shadow proxy (para detección de Upthrust / Shooting Star sin open)
  // SHORT: upperShadowProxy ≥ 0.60 = close en 40% inferior = mecha larga arriba
  SHADOW_UPTHRUST_WEAK: 0.55, // CLV ≤ -0.10 → Upthrust débil
  SHADOW_UPTHRUST_MED: 0.65, // CLV ≤ -0.30 → Upthrust medio
  SHADOW_UPTHRUST_STRONG: 0.7, // CLV ≤ -0.40 → Upthrust fuerte

  // EvR
  EVR_ABSORPTION: 0.5, // < 0.5 = absorción activa
  EVR_MOMENTUM: 2.0, // > 2.0 = momentum real
} as const;
