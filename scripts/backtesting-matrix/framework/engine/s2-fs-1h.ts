/**
 * framework/engine/s2-fs-1h.ts
 *
 * Sistema ONDA — S2: La Ola (1h)
 *
 * Detecta ventanas de Failure Swing en 1h que abren una "ventana S2" para que
 * el trigger S3 (15m) opere con contexto de momentum confirmado.
 *
 * No es un gate binario. Es un estado con calidad medida:
 *   { dir, breachTs, invalidTs, m1Rsi1h, dropPp, frescura, régimen al breach }
 *
 * Reutiliza:
 *   - build1hRsiPeaks / build1hRsiTroughs de rsi-memory-1h.ts
 *   - BarContext1h de context-builder.ts (ci, adx, tsiAboveSignal, tsiSlope)
 *
 * Para RSI Shape (h112):
 *   - Llamar buildShapeIndex(rsi1hArr, {1h params}) desde indicators/rsi-shape/precompute.ts
 *
 * Diseño: docs/backtesting-matrix/MESA-S2-FS1H.md secciones 41-42, 47-50
 */

import type { BarContext1h } from '../data/context-builder';
import { build1hRsiPeaks, build1hRsiTroughs } from '../model/rsi-memory-1h';
import { buildShapeIndex } from '../indicators/rsi-shape/precompute';
import type { ShapeType }  from '../indicators/rsi-shape/shape-classifier';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type ShapeQuality = 'HIGH' | 'MEDIUM' | 'LOW';

export interface S2Window {
  // Identidad
  dir:         'SHORT' | 'LONG';

  // Evento del breach
  breachTs:    number;   // timestamp ms del bar 1h donde ocurrió el breach
  invalidTs:   number;   // timestamp ms de invalidación (siguiente pico opuesto o MAX_VALID_MS)

  // Calidad del FS 1h
  m1Rsi1h:     number;   // RSI del pico 1h (más alto → más fuerte la ola que se agotó)
  dropPp:      number;   // caída RSI pico→trough (profundidad del agotamiento)

  // Forma RSI al momento del breach (h112)
  shape:        ShapeType;   // patrón detectado en los pivotes RSI 1h previos al breach
  shapeQuality: ShapeQuality; // HIGH/MEDIUM/LOW según alineación con la dirección de la ventana

  // h113 — estado presente al momento del breach (no retrospectivo)
  rsiSlope:       number;  // rsi[breach] - rsi[breach-3] (negativo = RSI cayendo activamente)
  rsiVsLastPeak:  number;  // rsi[breach] - peak.rsi (siempre negativo; más negativo = caída profunda)
  barsFromPeak:   number;  // breach_idx - peak_idx (frescura: pocas barras = ventana reciente)
  priceDivergence: number; // (precio_breach - precio_peak) / precio_peak × 100
                           // negativo = precio también cayó (sin divergencia)
                           // cercano a 0 = precio sigue alto pero RSI cayó (divergencia real)

  // Contexto al momento del breach (de BarContext1h)
  ciRegime:    string;   // 'TRENDING'|'GRIS_CLEAN'|'GRIS_NOISY'|'CHOPPY'|'N/A'
  ciDelta:     number;   // ci[breach] - ci[breach-3] (negativo = ganando dirección)
  ciDirection: 'GAINING_TREND' | 'LOSING_TREND' | 'STABLE';
  tsiAbove:    boolean;  // TSI > signal al breach (false = momentum ya bajista)
  tsiSlope:    number;   // pendiente TSI en las últimas 3 barras
}

// ─── Configuración ────────────────────────────────────────────────────────────

const MIN_PEAK_RSI_SHORT = 55;   // pico 1h debe ser ≥55 para SHORT (ola con algo de fuerza)
const MIN_TROUGH_RSI_LONG = 45;  // trough 1h debe ser ≤45 para LONG
const MIN_DROP_PP       = 5;     // caída mínima pico→trough para que sea FS válido
const MAX_VALID_MS      = 8 * 3_600_000;  // ventana expira en 8h si no hay invalidación
const CI_DELTA_BARS     = 3;     // barras hacia atrás para calcular trayectoria CI

// ─── Builder principal ────────────────────────────────────────────────────────

/**
 * Construye todas las ventanas S2 para la serie 1h completa.
 *
 * @param bars1h    Velas 1h ordenadas por ts ascendente
 * @param rsi1hArr  RSI Wilder 14 paralelo a bars1h
 * @param ctx1hMap  Map de BarContext1h por ts (de build1hContextMap)
 */
export function buildS2Windows(
  bars1h:    Array<{ ts: number; o: number; h: number; l: number; c: number }>,
  rsi1hArr:  number[],
  ctx1hMap:  Map<number, BarContext1h>,
): S2Window[] {

  const windows: S2Window[] = [];

  // ── Shape index — una sola vez sobre toda la serie 1h ────────────────────
  const getShape = buildShapeIndex(rsi1hArr, {
    zigzagMinReversal:  5.0,
    overboughtThresh:   60,
    oversoldThresh:     40,
    trajectoryLookback: 20,
  });

  // ── SHORT: buscar picos y detectar FS bajista ─────────────────────────────
  const peaks = build1hRsiPeaks(bars1h, rsi1hArr);

  for (let pi = 0; pi < peaks.length; pi++) {
    const peak = peaks[pi];
    if (peak.rsi < MIN_PEAK_RSI_SHORT) continue;

    const peakIdx = bars1h.findIndex(b => b.ts === peak.ts);
    if (peakIdx < 0) continue;

    // Buscar trough después del pico (mínimo local después del pico)
    let troughRsi = Infinity;
    let troughIdx = -1;
    for (let i = peakIdx + 1; i < Math.min(peakIdx + 24, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      // Un trough es un punto donde el RSI empieza a subir de nuevo o es el mínimo antes de un pico siguiente
      if (rsi1hArr[i] < troughRsi) {
        troughRsi = rsi1hArr[i];
        troughIdx = i;
      } else if (rsi1hArr[i] > troughRsi + 3 && troughIdx >= 0) {
        break; // RSI empezó a subir 3pp desde el mínimo → el trough está confirmado
      }
    }
    if (troughIdx < 0) continue;

    const drop = peak.rsi - troughRsi;
    if (drop < MIN_DROP_PP) continue;

    // Buscar breach: RSI cae por debajo del trough en algún bar posterior
    let breachIdx = -1;
    for (let i = troughIdx + 1; i < Math.min(troughIdx + 24, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      if (rsi1hArr[i] < troughRsi) {
        breachIdx = i;
        break;
      }
    }
    if (breachIdx < 0) continue;

    const breachTs = bars1h[breachIdx].ts;

    // Invalidación: el RSI vuelve a hacer un nuevo pico ≥ al pico original
    // o expira por tiempo máximo
    let invalidTs = breachTs + MAX_VALID_MS;
    for (let i = breachIdx + 1; i < Math.min(breachIdx + 16, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      if (rsi1hArr[i] >= peak.rsi - 2) {
        // RSI recuperó hasta casi el nivel del pico original → ola no agotada
        invalidTs = bars1h[i].ts;
        break;
      }
    }

    // Contexto al momento del breach
    const ctx = ctx1hMap.get(breachTs);
    const ciNow  = ctx?.ci ?? NaN;
    const ci3ago = ctx1hMap.get(bars1h[Math.max(0, breachIdx - CI_DELTA_BARS)]?.ts ?? 0)?.ci ?? NaN;
    const ciDelta = isNaN(ciNow) || isNaN(ci3ago) ? 0 : ciNow - ci3ago;

    // h113 — estado presente
    const rsiSlope3ago = rsi1hArr[Math.max(0, breachIdx - 3)];
    const rsiSlope     = isNaN(rsiSlope3ago) ? 0 : rsi1hArr[breachIdx] - rsiSlope3ago;
    const rsiVsLastPeak = rsi1hArr[breachIdx] - peak.rsi;  // siempre negativo
    const barsFromPeak  = breachIdx - peakIdx;
    const priceAtPeak   = bars1h[peakIdx].c ?? NaN;
    const priceAtBreach = bars1h[breachIdx].c ?? NaN;
    const priceDivergence = (!isNaN(priceAtPeak) && priceAtPeak > 0)
      ? (priceAtBreach - priceAtPeak) / priceAtPeak * 100
      : 0;

    const shapeAtBreach  = getShape(breachIdx);
    const shapeQualityS  = classifyShapeQuality('SHORT', shapeAtBreach.shape, drop);
    windows.push({
      dir:         'SHORT',
      breachTs,
      invalidTs,
      m1Rsi1h:     peak.rsi,
      dropPp:      drop,
      shape:        shapeAtBreach.shape,
      shapeQuality: shapeQualityS,
      rsiSlope,
      rsiVsLastPeak,
      barsFromPeak,
      priceDivergence,
      ciRegime:    ctx?.ciRegime ?? 'N/A',
      ciDelta,
      ciDirection: classifyCiDirection(ciDelta),
      tsiAbove:    ctx?.tsiAboveSignal ?? false,
      tsiSlope:    ctx?.tsiSlope ?? 0,
    });
  }

  // ── LONG: buscar troughs y detectar FS alcista ────────────────────────────
  const troughs = build1hRsiTroughs(bars1h, rsi1hArr);

  for (let ti = 0; ti < troughs.length; ti++) {
    const trough = troughs[ti];
    if (trough.rsi > MIN_TROUGH_RSI_LONG) continue;

    const troughIdx = bars1h.findIndex(b => b.ts === trough.ts);
    if (troughIdx < 0) continue;

    // Buscar peak después del trough
    let peakRsi = -Infinity;
    let peakIdx = -1;
    for (let i = troughIdx + 1; i < Math.min(troughIdx + 24, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      if (rsi1hArr[i] > peakRsi) {
        peakRsi = rsi1hArr[i];
        peakIdx = i;
      } else if (rsi1hArr[i] < peakRsi - 3 && peakIdx >= 0) {
        break;
      }
    }
    if (peakIdx < 0) continue;

    const rise = peakRsi - trough.rsi;
    if (rise < MIN_DROP_PP) continue;

    // Breach LONG: RSI sube por encima del peak
    let breachIdx = -1;
    for (let i = peakIdx + 1; i < Math.min(peakIdx + 24, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      if (rsi1hArr[i] > peakRsi) {
        breachIdx = i;
        break;
      }
    }
    if (breachIdx < 0) continue;

    const breachTs = bars1h[breachIdx].ts;

    let invalidTs = breachTs + MAX_VALID_MS;
    for (let i = breachIdx + 1; i < Math.min(breachIdx + 16, bars1h.length); i++) {
      if (isNaN(rsi1hArr[i])) continue;
      if (rsi1hArr[i] <= trough.rsi + 2) {
        invalidTs = bars1h[i].ts;
        break;
      }
    }

    const ctx = ctx1hMap.get(breachTs);
    const ciNow  = ctx?.ci ?? NaN;
    const ci3ago = ctx1hMap.get(bars1h[Math.max(0, breachIdx - CI_DELTA_BARS)]?.ts ?? 0)?.ci ?? NaN;
    const ciDelta = isNaN(ciNow) || isNaN(ci3ago) ? 0 : ciNow - ci3ago;

    // h113 — estado presente (LONG: pendiente positiva es buena señal)
    const rsiSlopeL3ago  = rsi1hArr[Math.max(0, breachIdx - 3)];
    const rsiSlopeL      = isNaN(rsiSlopeL3ago) ? 0 : rsi1hArr[breachIdx] - rsiSlopeL3ago;
    const rsiVsLastPeakL = rsi1hArr[breachIdx] - trough.rsi;  // positivo para LONG
    const barsFromPeakL  = breachIdx - troughIdx;
    const priceAtTrough  = bars1h[troughIdx].c ?? NaN;
    const priceAtBreachL = bars1h[breachIdx].c ?? NaN;
    const priceDivergenceL = (!isNaN(priceAtTrough) && priceAtTrough > 0)
      ? (priceAtBreachL - priceAtTrough) / priceAtTrough * 100
      : 0;

    const shapeAtBreachL = getShape(breachIdx);
    const shapeQualityL  = classifyShapeQuality('LONG', shapeAtBreachL.shape, rise);
    windows.push({
      dir:         'LONG',
      breachTs,
      invalidTs,
      m1Rsi1h:     trough.rsi,
      dropPp:      rise,
      shape:        shapeAtBreachL.shape,
      shapeQuality: shapeQualityL,
      rsiSlope:       rsiSlopeL,
      rsiVsLastPeak:  rsiVsLastPeakL,
      barsFromPeak:   barsFromPeakL,
      priceDivergence: priceDivergenceL,
      ciRegime:    ctx?.ciRegime ?? 'N/A',
      ciDelta,
      ciDirection: classifyCiDirection(ciDelta),
      tsiAbove:    ctx?.tsiAboveSignal ?? false,
      tsiSlope:    ctx?.tsiSlope ?? 0,
    });
  }

  // Ordenar por breachTs
  windows.sort((a, b) => a.breachTs - b.breachTs);
  return windows;
}

// ─── Lookup ───────────────────────────────────────────────────────────────────

/**
 * Retorna la ventana S2 activa para un timestamp de señal S3 dado.
 * null = no hay ventana activa en esa dirección para ese momento.
 */
export function findActiveS2Window(
  windows:  S2Window[],
  signalTs: number,
  dir:      'SHORT' | 'LONG',
): S2Window | null {
  for (const w of windows) {
    if (w.dir !== dir) continue;
    if (signalTs >= w.breachTs && signalTs < w.invalidTs) return w;
  }
  return null;
}

// ─── Helpers internos ─────────────────────────────────────────────────────────

function classifyCiDirection(ciDelta: number): 'GAINING_TREND' | 'LOSING_TREND' | 'STABLE' {
  if (ciDelta < -5) return 'GAINING_TREND';
  if (ciDelta > 5)  return 'LOSING_TREND';
  return 'STABLE';
}

/**
 * Calidad de la ventana S2 según la forma RSI detectada al breach.
 *
 * SHORT:
 *   HIGH   — FAILURE_SWING | DESCENDING_PEAKS | M_TOP  (agotamiento confirmado)
 *   MEDIUM — UNDEFINED con drop ≥ 15pp (estructura presente pero sin forma clara)
 *   LOW    — W_BOTTOM | ASCENDING_VALLEYS | V_BOTTOM (formas contrarias al SHORT)
 *
 * LONG:
 *   HIGH   — W_BOTTOM | ASCENDING_VALLEYS (acumulación confirmada)
 *   MEDIUM — UNDEFINED con rise ≥ 15pp | V_BOTTOM (rebote válido pero sin doble piso)
 *   LOW    — M_TOP | DESCENDING_PEAKS | FAILURE_SWING (formas contrarias al LONG)
 */
function classifyShapeQuality(dir: 'SHORT' | 'LONG', shape: ShapeType, movePp: number): ShapeQuality {
  if (dir === 'SHORT') {
    if (shape === 'FAILURE_SWING' || shape === 'DESCENDING_PEAKS' || shape === 'M_TOP') return 'HIGH';
    if (shape === 'W_BOTTOM' || shape === 'ASCENDING_VALLEYS' || shape === 'V_BOTTOM') return 'LOW';
    return movePp >= 15 ? 'MEDIUM' : 'LOW';
  } else {
    if (shape === 'W_BOTTOM' || shape === 'ASCENDING_VALLEYS') return 'HIGH';
    if (shape === 'V_BOTTOM' || (shape === 'UNDEFINED' && movePp >= 15)) return 'MEDIUM';
    if (shape === 'M_TOP' || shape === 'DESCENDING_PEAKS' || shape === 'FAILURE_SWING') return 'LOW';
    return 'LOW';
  }
}
