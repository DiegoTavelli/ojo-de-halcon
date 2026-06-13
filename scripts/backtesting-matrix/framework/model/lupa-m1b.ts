/**
 * framework/model/lupa-m1b.ts
 *
 * Lupa M1B v2 — réplica exacta de ic-matrix-lupa-m1b.service.ts (sin decoradores NestJS).
 *
 * Score v2 (0–10):
 *   rsi1h sub-rango     ≤40→+3 | ≤45→+2 | ≤50→+1   (garantizado por gate)
 *   barsSinceFlip4h     ≤2→+2  | ≤5→+1             (garantizado por gate)
 *   peakZone            SHORT: rsiPeak<55→+1  / LONG: rsiPeak<45→+1
 *   timing              hInWindow≤1→+1
 *   wick                <0.20→+2 | <0.35→+1
 *   macdComboA          slope4h<0 AND slope1h<0→+1
 *
 * Threshold principal:  score ≥ 6 → enterOnM1=true, capitalRatio=0.75
 * Recovery rule:        score = 5 AND macdComboA=1 → enterOnM1=true, capitalRatio=0.50
 *
 * Validado h30-h31 (con drop≥5pp fiel a producción):
 *   score≥6:           N=79,  OOS=95.3% Stab✓
 *   score=5 + macd=1:  N=41,  OOS=95.0% Stab✓
 *   Excluidos: 1000PEPEUSDT, AAVEUSDT, FETUSDT
 *   LONG: validado h31 — OOS=95.3% al score≥6 (simétrico a SHORT).
 */

export interface LupaM1BInput {
  rsiPeak:          number;
  direction:        'SHORT' | 'LONG';
  hInWindow:        number;
  rsi1h:            number;
  barsSinceFlip4h:  number;
  wickRatio?:       number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
}

export interface LupaM1BResult {
  score:        number;
  capitalRatio: 0.75 | 0.50;
  conviction:   'MEDIUM' | 'LOW';
  enterOnM1:    boolean;
  breakdown: {
    rsi1hScore:    number;
    flipScore:     number;
    peakZoneScore: number;
    timingScore:   number;
    wickScore:     number;
    macdScore:     number;
  };
}

export function evaluateLupaM1B(input: LupaM1BInput): LupaM1BResult {
  const { rsiPeak, direction, hInWindow, rsi1h, barsSinceFlip4h,
          wickRatio, macdHistSlope4h, macdHistSlope1h } = input;

  const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : 1;

  const flipScore = barsSinceFlip4h <= 2 ? 2 : 1;

  const peakZone = direction === 'SHORT' ? rsiPeak < 55 : rsiPeak < 45;
  const peakZoneScore = peakZone ? 1 : 0;

  const timingScore = hInWindow <= 1 ? 1 : 0;

  let wickScore = 0;
  if (wickRatio !== undefined) {
    if      (wickRatio < 0.20) wickScore = 2;
    else if (wickRatio < 0.35) wickScore = 1;
  }

  const macdScore = (macdHistSlope4h !== undefined && macdHistSlope4h < 0 &&
                     macdHistSlope1h !== undefined && macdHistSlope1h < 0) ? 1 : 0;

  const score = rsi1hScore + flipScore + peakZoneScore + timingScore + wickScore + macdScore;

  const isRecovery = score === 5 && macdScore === 1;
  const enterOnM1  = score >= 6 || isRecovery;
  const capitalRatio: 0.75 | 0.50 = score >= 6 ? 0.75 : 0.50;
  const conviction:   'MEDIUM' | 'LOW' = score >= 6 ? 'MEDIUM' : 'LOW';

  return {
    score, capitalRatio, conviction, enterOnM1,
    breakdown: { rsi1hScore, flipScore, peakZoneScore, timingScore, wickScore, macdScore },
  };
}
