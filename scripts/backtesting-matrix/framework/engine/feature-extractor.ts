/**
 * framework/engine/feature-extractor.ts
 *
 * Extrae features LEADING del pico M1 — medibles en la vela M1 o antes de ella.
 * Entry = cierre vela M1. Todo lo que se mide aquí es conocido ANTES del desenlace.
 *
 * Features removidas (concurrent, no leading):
 *   - pullbackRsiDepth / pullbackPricePct: miden lo que pasa DURANTE el trade → spurious correlation
 *
 * Features añadidas:
 *   - failureSwingPhase: fase del Failure Swing de Wilder (del motor productivo)
 *   - bearishDivergence:  precio hizo nuevo máximo pero RSI no → agotamiento confirmado
 *   - distanceToBBPct:   M1.high vs Bollinger Band superior 15m (% por encima)
 *   - priceVsMax20:      M1.high vs máximo de 20 barras previas (¿nuevo máximo estructural?)
 *   - rsi4h:            RSI 4h en el momento de la señal
 *   - macdHistSlope4h:  pendiente del histograma MACD 4h (acelerando bajista o no)
 *   - atrRatio4h:       ATR actual / avg ATR 10 barras → volatilidad relativa
 *   - barsSinceFlip4h:  cuántas barras 4h lleva en el régimen actual (señal fresca vs vieja)
 *   - sessionUTC:       0=Asia 1=Europa 2=EEUU (horario UTC de la vela M1)
 */

import type { Candle } from '../indicators/index';
import { calcBB, calcWilderRsi, detectFailureSwing } from '../indicators/index';
import type { RawSignal } from './signal-scanner';

// ─── Features ─────────────────────────────────────────────────────────────────

export interface SignalFeatures {
  // ── RSI shape en zona de pico (leading) ──
  rsiPeak:       number;   // RSI en la vela M1
  rsiDwellBars:  number;   // velas consecutivas ≥ threshold antes de declinar
  rsiSlope3:     number;   // velocidad subida: (rsi[m1] - rsi[m1-3]) / 3
  rsiSlope5:     number;   // velocidad subida: (rsi[m1] - rsi[m1-5]) / 5

  // ── Failure Swing (Wilder — del motor productivo) ──
  // 0=NONE 1=PEAK1_FOUND 2=PULLBACK_FOUND 3=PEAK2_FOUND 4=CONFIRMED
  failureSwingPhase: number;

  // ── RSI Divergence bajista (leading, Cardwell) ──
  bearishDivergence: boolean;   // precio nuevo máximo pero RSI más bajo que M1 previo
  rsiDivGap:         number;    // diferencia de RSI entre M1 actual y M1 previo (>0 = divergencia)

  // ── Posición en estructura de precio ──
  distanceToBBPct: number;    // (M1.high - BB_upper15m) / BB_upper15m × 100 (>0 = por encima)
  priceVsMax20:    number;    // (M1.high - max20high) / max20high × 100 (>0 = nuevo máximo)

  // ── Contexto 4h (condiciones macro en el momento) ──
  rsi4h:           number;    // RSI 4h (cuán sobrecomprado está el marco mayor)
  macdHist4h:      number;    // valor histograma 4h (negativo = MACD bajo señal = bear estructural)
  macdHistSlope4h: number;    // hist[i] - hist[i-1] en 4h (negativo = acelerando bajista)
  atrRatio4h:      number;    // ATR4h actual / avg ATR 10 barras (>1 = expansión de volatilidad)
  barsSinceFlip4h: number;    // barras 4h desde que S1 cambió a BEAR/BULL

  // ── Estructura de la vela M1 ──
  wickRatio:   number;     // mecha superior / rango total (para SHORT — rechazo)
  bodyBearish: boolean;    // cierra bajista (confirmación SHORT)

  // ── Contexto 1h ──
  rsi1h:            number;     // RSI 1h en la hora de la señal
  macdHist1h:       number;     // MACD hist 1h (valor, no solo dirección)
  macdHistSlope1h:  number;     // hist[i] - hist[i-1] en 1h (negativo = momentum 1h cediendo)

  // ── Volumen ──
  volRatioM1:  number;     // vol M1 / avg vol 20 bars anteriores
  volTrend:    number;     // avg vol 5 bars / avg vol 20 bars (¿vol expandiendo hacia pico?)

  // ── Temporal ──
  sessionUTC:  number;     // 0=Asia(0-8h) 1=Europa(8-16h) 2=EEUU(16-24h)
  peakCount:   number;     // picos RSI ≥55 en últimas 40 velas 15m

  // ── Contexto 4h normalizado por dirección ──
  rsi4hDirectional: number;   // SHORT=rsi4h crudo, LONG=100-rsi4h → >65 siempre favorable

  // ── Interacción combinada (no lineal) ──
  // 2=ambos buenos, 1=uno bueno, 0=ninguno
  wickRsi4hCombo: number;   // wickRatio<0.2 AND rsi4hDirectional≥65

  // ── MACD combos multi-timeframe (para comparación en test) ──
  // A: slope4h<0 AND slope1h<0  (momentum acelerando en ambos TF)
  // B: hist4h<0  AND hist1h<0   (estructural: MACD bajo señal en ambos TF)
  // C: slope4h<0 AND hist1h<0   (slope 4h robusto + valor 1h estable)
  macdComboA: number;   // 0/1
  macdComboB: number;   // 0/1
  macdComboC: number;   // 0/1  ← usado en lupaScoreV3

  // ── Lupa scores ──
  lupaScoreV1: number;   // productivo (0-8): rsiHeight + peakCount + timing
  lupaScoreV2: number;   // propuesto (0-12): v1 + slopeScore + wickScore(0/1/2) + rsi4hScore
  lupaScoreV3: number;   // v3 (0-14): v1 + slopeScore + wickScore(0/1/3) + rsi4hScore + macdComboC - peakFlipPenalty
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const VOL_LOOKBACK   = 20;
const PREV_PEAK_SCAN = 60;   // velas 15m hacia atrás para buscar el M1 previo (divergencia)

function getSession(ts: number): number {
  const hour = new Date(ts).getUTCHours();
  if (hour < 8)  return 0;  // Asia
  if (hour < 16) return 1;  // Europa
  return 2;                  // EEUU
}

// ─── Extractor ────────────────────────────────────────────────────────────────

export function extractFeatures(
  signal:  RawSignal,
  bars15m: Candle[],
  rsi15m:  number[],
  bb15m:   ReturnType<typeof calcBB>,
  atrRatioArr4h: number[],   // precalculado en el contexto 4h
  s1Arr4h: string[],         // array de S1 paralelo a bars4h
  bars4hTs: number[],        // timestamps de bars4h para mapear
): SignalFeatures | null {
  const { m1Idx: i, dir, m1Rsi: rsiPeak, ctx4h, ctx1h, peakCount } = signal;

  if (i < 5) return null;

  // ── RSI slopes ──
  const r3 = rsi15m[i - 3];
  const r5 = rsi15m[i - 5];
  if (isNaN(r3) || isNaN(r5)) return null;
  const rsiSlope3 = (rsiPeak - r3) / 3;
  const rsiSlope5 = (rsiPeak - r5) / 5;

  // ── RSI dwell ──
  const threshold = dir === 'SHORT' ? 60 : 40;
  let dwell = 1;
  for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
    if (isNaN(rsi15m[j])) break;
    const cond = dir === 'SHORT' ? rsi15m[j] >= threshold : rsi15m[j] <= threshold;
    if (cond) dwell++;
    else break;
  }

  // ── Failure Swing phase ──
  const rsiWindow = rsi15m.slice(Math.max(0, i - 30), i + 1);
  const fsResult  = detectFailureSwing(rsiWindow, dir, 20);
  const phaseMap: Record<string, number> = {
    'NONE': 0, 'PEAK1_FOUND': 1, 'PULLBACK_FOUND': 2, 'PEAK2_FOUND': 3, 'CONFIRMED': 4,
  };
  const failureSwingPhase = phaseMap[fsResult.phase] ?? 0;

  // ── Bearish divergence (precio nuevo máximo, RSI más bajo) ──
  let bearishDivergence = false;
  let rsiDivGap = 0;
  {
    const scanStart = Math.max(0, i - PREV_PEAK_SCAN);
    let prevPeakIdx = -1;
    let prevPeakRsi = NaN;
    for (let j = scanStart; j < i - 1; j++) {
      const r = rsi15m[j];
      if (isNaN(r) || isNaN(rsi15m[j-1]) || isNaN(rsi15m[j+1])) continue;
      const isPeak = dir === 'SHORT'
        ? (r >= threshold && r > rsi15m[j-1] && r > rsi15m[j+1])
        : (r <= threshold && r < rsi15m[j-1] && r < rsi15m[j+1]);
      if (isPeak) { prevPeakIdx = j; prevPeakRsi = r; }
    }
    if (prevPeakIdx >= 0) {
      const m1High  = bars15m[i].h;
      const prevHigh = bars15m[prevPeakIdx].h;
      if (dir === 'SHORT') {
        bearishDivergence = m1High > prevHigh && rsiPeak < prevPeakRsi;
        rsiDivGap = bearishDivergence ? prevPeakRsi - rsiPeak : 0;
      } else {
        // Bullish divergence for LONG: price lower low but RSI higher low
        bearishDivergence = bars15m[i].l < bars15m[prevPeakIdx].l && rsiPeak > prevPeakRsi;
        rsiDivGap = bearishDivergence ? rsiPeak - prevPeakRsi : 0;
      }
    }
  }

  // ── Bollinger Band distance (15m) ──
  const bbUpper = bb15m.upper[i];
  const bbLower = bb15m.lower[i];
  if (isNaN(bbUpper)) return null;
  let distanceToBBPct: number;
  if (dir === 'SHORT') {
    distanceToBBPct = (bars15m[i].h - bbUpper) / bbUpper * 100;
  } else {
    distanceToBBPct = (bbLower - bars15m[i].l) / bbLower * 100;  // >0 = por debajo de lower
  }

  // ── Precio vs máximo 20 barras previas ──
  const lookback20 = bars15m.slice(Math.max(0, i - 20), i);
  let priceVsMax20: number;
  if (dir === 'SHORT') {
    const max20high = Math.max(...lookback20.map((b) => b.h));
    priceVsMax20 = (bars15m[i].h - max20high) / max20high * 100;
  } else {
    const min20low = Math.min(...lookback20.map((b) => b.l));
    priceVsMax20 = (min20low - bars15m[i].l) / min20low * 100;
  }

  // ── ATR ratio 4h ──
  // Buscamos el índice 4h más cercano al ts de la señal
  const signalTs = signal.ts;
  const SLOT_4H  = 14_400_000;
  const slot4h   = Math.floor(signalTs / SLOT_4H) * SLOT_4H - SLOT_4H;
  const idx4h    = bars4hTs.findIndex((ts) => ts >= slot4h);
  const atrRatio4h = (idx4h >= 0 && !isNaN(atrRatioArr4h[idx4h])) ? atrRatioArr4h[idx4h] : 1.0;

  // ── Barras desde S1 flip ──
  let barsSinceFlip4h = 0;
  if (idx4h >= 0) {
    const currentS1 = s1Arr4h[idx4h];
    for (let j = idx4h - 1; j >= Math.max(0, idx4h - 50); j--) {
      if (s1Arr4h[j] === currentS1) barsSinceFlip4h++;
      else break;
    }
  }

  // ── Volumen ──
  if (i < VOL_LOOKBACK) return null;
  const volM1    = bars15m[i].v;
  const vol20    = bars15m.slice(i - VOL_LOOKBACK, i).map((b) => b.v);
  const avgVol20 = vol20.reduce((a, b) => a + b, 0) / VOL_LOOKBACK;
  if (avgVol20 === 0) return null;
  const volRatioM1 = volM1 / avgVol20;
  const avgVol5    = vol20.slice(-5).reduce((a, b) => a + b, 0) / 5;
  const volTrend   = avgVol5 / avgVol20;

  // ── Estructura vela M1 ──
  const bar   = bars15m[i];
  const range = bar.h - bar.l;
  if (range === 0) return null;
  const upperWick = bar.h - Math.max(bar.o, bar.c);
  const wickRatio = upperWick / range;
  const bodyBearish = bar.c < bar.o;

  // ── rsi4h normalizado por dirección ──
  // Para SHORT: RSI crudo (>65 = sobrecomprado = favorece el SHORT)
  // Para LONG:  100 - RSI  (>65 = sobrevendido equivalente = favorece el LONG)
  // Resultado: >65 siempre significa "condición extrema favorable" sin importar dirección
  const rsi4hDirectional = dir === 'SHORT' ? ctx4h.rsi : 100 - ctx4h.rsi;

  // ── Contexto 1h slope ──
  const macdHistSlope1h = ctx1h.macdHistSlope;

  // ── Interacción wick × rsi4h (2D, no lineal) ──
  const wickGood  = wickRatio < 0.20;
  const rsi4hGood = rsi4hDirectional >= 65;
  const wickRsi4hCombo = (wickGood && rsi4hGood) ? 2 : (wickGood || rsi4hGood) ? 1 : 0;

  // ── Lupa Score v1 (productivo actual, 0-8) ──
  const lupaScoreV1 = signal.score;

  // ── Lupa Score v2 (0-12) — slope + wick(0/1/2) + rsi4h ──
  const slopeScore   = rsiSlope3 > 4 ? 2 : rsiSlope3 > 2 ? 1 : 0;
  const wickScoreV2  = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;
  const rsi4hScore   = rsi4hGood ? 1 : 0;
  const lupaScoreV2  = lupaScoreV1 + slopeScore + wickScoreV2 + rsi4hScore;

  // ── Lupa Score v3 (0-14) — wick boosted(0/1/3) + macdCombo(C) + peakFlip penalty ──
  // wickScore boost: mecha chica es el predictor más fuerte → peso extra justificado por datos
  const wickScoreV3    = wickRatio < 0.20 ? 3 : wickRatio < 0.35 ? 1 : 0;
  const macdHist4h     = ctx4h.macdHist;

  // Tres variantes de combo MACD multi-timeframe para comparar en el test:
  // A (actual): ambos slopes negativos → momentum acelerando bajista en 4h y 1h
  const macdComboA = (ctx4h.macdHistSlope < 0 && macdHistSlope1h < 0) ? 1 : 0;
  // B (estructural): ambos histogramas negativos → MACD bajo señal en 4h y 1h (más estable)
  const macdComboB = (macdHist4h < 0 && ctx1h.macdHist < 0) ? 1 : 0;
  // C (mixto): slope 4h (robusto en OOS) + value 1h (más estable que slope 1h)
  const macdComboC = (ctx4h.macdHistSlope < 0 && ctx1h.macdHist < 0) ? 1 : 0;

  // peakFlip penalty: muchos picos + señal 4h vieja = distribución extendida, no exhaustion limpio
  const peakFlipPenalty = (peakCount >= 4 && barsSinceFlip4h > 8) ? -1 : 0;

  // v3 usa Combo A: slope4h + slope1h — el más robusto y consistente cross-symbol (0.083 OOS)
  const lupaScoreV3  = lupaScoreV1 + slopeScore + wickScoreV3 + rsi4hScore + macdComboA + peakFlipPenalty;

  return {
    rsiPeak, rsiDwellBars: dwell, rsiSlope3, rsiSlope5,
    failureSwingPhase,
    bearishDivergence, rsiDivGap,
    distanceToBBPct, priceVsMax20,
    rsi4h: ctx4h.rsi,
    macdHist4h,
    macdHistSlope4h: ctx4h.macdHistSlope,
    atrRatio4h,
    barsSinceFlip4h,
    wickRatio, bodyBearish,
    rsi1h: ctx1h.rsi,
    macdHist1h: ctx1h.macdHist,
    macdHistSlope1h,
    volRatioM1, volTrend,
    sessionUTC: getSession(signal.ts),
    peakCount,
    rsi4hDirectional,
    wickRsi4hCombo,
    macdComboA, macdComboB, macdComboC,
    lupaScoreV1,
    lupaScoreV2,
    lupaScoreV3,
  };
}

/** Calcula BB 15m y RSI 15m de una vez — para pasar al extractor. */
export function buildBar15mIndicators(bars15m: Candle[]): { rsi15m: number[]; bb15m: ReturnType<typeof calcBB> } {
  const closes = bars15m.map((b) => b.c);
  return {
    rsi15m: calcWilderRsi(closes),
    bb15m:  calcBB(closes),
  };
}
