// ─── sc-bc.detector.ts ────────────────────────────────────────────────────────
// Detección de velas de Selling Climax (SC) y Buying Climax (BC) en 15m.
//
// SC (Selling Climax) → contexto para LONG:
//   Precio spike abajo → compradores absorben → cierra en la mitad superior
//   CLV > +0.5 + vol > 3x baseline + range > 1.5x ATR
//
// BC (Buying Climax) → contexto para SHORT:
//   Precio spike arriba → vendedores absorben → cierra en la mitad inferior
//   CLV < -0.5 + vol > 3x baseline + range > 1.5x ATR
//
// Ventana de detección: últimas 2 velas (vela actual + 1 anterior = ≤30min).
// Más allá de 30min la señal pierde fuerza:
//   BC t=0: 62-64% | BC t=1: 54% | BC t=2: 46-48% (backtest NEAR+SUI 365d)
//
// Docs: docs/arquitectura/colibri/sc-bc-detection/README.md
// Backtest: scripts/backtesting/pilar2-direccional/colibri/sc-bc-recovery-v1-2026-05.cjs
// ─────────────────────────────────────────────────────────────────────────────

// Interface mínima — compatible con closedBuf de rsi-pattern.filter.ts
export interface ClimaxCandle {
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ScBcResult {
  detected: boolean;
  type: 'SC' | 'BC' | null;
  clv: number | null;
  volRatio: number | null;
  rangeVsAtr: number | null;
  /** 0 = vela actual, 1 = vela anterior (15min atrás) */
  candlesAgo: number | null;
}

const EMPTY_RESULT: ScBcResult = {
  detected: false,
  type: null,
  clv: null,
  volRatio: null,
  rangeVsAtr: null,
  candlesAgo: null,
};

// ── Parámetros de detección ───────────────────────────────────────────────────
// Calibrados con backtest NEAR+SUI 365d (2026-05-29)
const CLV_SC_MIN = 0.5; // SC: cierra en mitad superior
const CLV_BC_MAX = -0.5; // BC: cierra en mitad inferior
const VOL_MIN = 3.0; // ≥3× vol promedio 20 velas
const RANGE_MIN = 1.5; // ≥1.5× ATR

function calcClv(c: ClimaxCandle): number {
  const range = c.high - c.low;
  return range > 0 ? ((c.close - c.low) / range) * 2 - 1 : 0;
}

/**
 * Detecta SC o BC en las últimas 2 velas 15m (≤30min).
 *
 * @param window    closedBuf.slice(-2) — [vela anterior, vela actual]
 * @param atrPct    ATR(14) como % del precio (atrPctBySymbol del filtro)
 * @param baseline  Vol promedio de últimas 20 velas (calcular desde closedBuf)
 * @param direction Dirección del trade en evaluación
 */
export function detectScBc(
  window: ClimaxCandle[],
  atrPct: number,
  baseline: number,
  direction: 'LONG' | 'SHORT',
): ScBcResult {
  if (!window.length || baseline <= 0 || atrPct <= 0) return EMPTY_RESULT;

  // Iterar de más reciente a más antigua
  for (let i = window.length - 1; i >= 0; i--) {
    const c = window[i];
    const clv = calcClv(c);
    const volRatio = c.volume / baseline;
    const rangePct = (c.high - c.low) / c.close;
    const atrDecimal = atrPct / 100;
    const rangeVsAtr = atrDecimal > 0 ? rangePct / atrDecimal : 0;
    const candlesAgo = window.length - 1 - i; // 0 = más reciente

    if (volRatio < VOL_MIN || rangeVsAtr < RANGE_MIN) continue;

    if (direction === 'LONG' && clv >= CLV_SC_MIN) {
      return {
        detected: true,
        type: 'SC',
        clv,
        volRatio,
        rangeVsAtr,
        candlesAgo,
      };
    }
    if (direction === 'SHORT' && clv <= CLV_BC_MAX) {
      return {
        detected: true,
        type: 'BC',
        clv,
        volRatio,
        rangeVsAtr,
        candlesAgo,
      };
    }
  }

  return EMPTY_RESULT;
}
