import { BB_PARAMS } from './bb-scanner.config';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface SqueezeDto {
  sqzOn:    boolean;
  sqzDur:   number;
  ci14:     number;
  curOpen:  number;
  curHigh:  number;
  curLow:   number;
  curClose: number;
  bb: {
    upper: number;
    mid:   number;
    lower: number;
  };
}

export interface BbDetectorResult {
  direction: 'SHORT' | 'LONG';
  entry:     number;   // precio de entrada (curClose al momento del trigger)
  bbMid:     number;   // SMA20 — target TP
  tpPct:     number;   // distancia dinámica entry→bbMid en %
  mechaPct:  number;   // % de mecha de rechazo sobre el rango total de la vela
  ci14:      number;
  bbDual:    boolean;  // true si fast 4×4 también roto (señal premium)
  bbZone:    'STRONG' | 'VALID';  // STRONG = CI>62, VALID = CI 50-62
}

// ─── Helpers matemáticos ──────────────────────────────────────────────────────

function sma(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: number[], mean: number): number {
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function bbBands(
  closes: number[],
  period: number,
  mult: number,
): { upper: number; mid: number; lower: number } {
  const slice = closes.slice(-period);
  const mid   = sma(slice);
  const sd    = stdDev(slice, mid);
  return { upper: mid + mult * sd, mid, lower: mid - mult * sd };
}

// ─── Detector ────────────────────────────────────────────────────────────────

/**
 * Evalúa si la vela actual genera una señal BB_DUAL_V2.
 *
 * Gates (todos deben cumplirse):
 *  1. sqzOn = false
 *  2. CI > 50
 *  3. precio toca bbUpper (SHORT) o bbLower (LONG)
 *  4. mecha ≥ 40% del rango total
 *  5. hourUTC < 18
 *
 * El btcBias se evalúa en el scheduler (igual que el ema-scanner).
 * El fast 4×4 se calcula localmente si hay suficientes cierres.
 */
export class BbDualDetector {
  /**
   * @param squeeze   Datos del motor /squeeze/:sym (vela actual en formación)
   * @param closes    Buffer de últimos N cierres 15m (necesita ≥ 20 para BB slow)
   * @param hourUTC   Hora UTC actual
   */
  evaluate(
    squeeze: SqueezeDto,
    closes: number[],
    hourUTC: number,
  ): BbDetectorResult | null {
    const { sqzOn, ci14, curHigh, curLow, curClose, curOpen } = squeeze;

    // Gate 1 — sin squeeze activo
    if (sqzOn) return null;

    // Gate 2 — CI suficientemente lateral
    if (ci14 < BB_PARAMS.CI_MIN) return null;

    // Gate 5 — hora UTC
    if (hourUTC >= BB_PARAMS.HOUR_MAX_UTC) return null;

    // Gate 3 — precio toca banda slow (usamos las bandas del motor directamente)
    const { upper: bbUpper, mid: bbMid, lower: bbLower } = squeeze.bb;
    const touchesUpper = curHigh >= bbUpper;
    const touchesLower = curLow  <= bbLower;
    if (!touchesUpper && !touchesLower) return null;

    const direction: 'SHORT' | 'LONG' = touchesUpper ? 'SHORT' : 'LONG';

    // Gate 4 — mecha de rechazo ≥ 40%
    const candleRange = curHigh - curLow;
    if (candleRange < 0.00001) return null; // vela flat — skip

    let mechaPct: number;
    if (direction === 'SHORT') {
      // mecha superior = high - max(open, close)
      const body = Math.max(curOpen, curClose);
      mechaPct = ((curHigh - body) / candleRange) * 100;
    } else {
      // mecha inferior = min(open, close) - low
      const body = Math.min(curOpen, curClose);
      mechaPct = ((body - curLow) / candleRange) * 100;
    }
    if (mechaPct < BB_PARAMS.MECHA_MIN_PCT) return null;

    // TP dinámico — distancia precio→mid-band
    const entry  = curClose;
    const tpPct  = (Math.abs(entry - bbMid) / entry) * 100;

    // Bonus fast 4×4 — necesita ≥ 4 cierres
    let bbDual = false;
    if (closes.length >= BB_PARAMS.BB_FAST_PERIOD) {
      const fast = bbBands(closes, BB_PARAMS.BB_FAST_PERIOD, BB_PARAMS.BB_FAST_STD);
      bbDual = direction === 'SHORT'
        ? curHigh >= fast.upper
        : curLow  <= fast.lower;
    }

    const bbZone: 'STRONG' | 'VALID' = ci14 >= BB_PARAMS.CI_STRONG ? 'STRONG' : 'VALID';

    return { direction, entry, bbMid, tpPct, mechaPct, ci14, bbDual, bbZone };
  }
}
