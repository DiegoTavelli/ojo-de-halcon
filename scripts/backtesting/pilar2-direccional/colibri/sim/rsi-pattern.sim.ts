/**
 * rsi-pattern.sim.ts — RsiPatternFilter en modo batch histórico.
 *
 * Porta EXACTAMENTE la lógica de producción de RsiPatternFilter:
 *   - detectPattern(): peaked+declining (SHORT) / troughed+rising (LONG)
 *   - stale adverso: precio cerrado 15m movió >0.5% en contra
 *   - stale favorable: precio cerrado 15m movió >1.5%/0.7% a favor
 *   - LOOKBACK = 4 velas cerradas de historia
 *   - minRsiDecline = 5pts × atrFactor del símbolo
 *
 * Recibe klines históricos pre-cargados. Sin llamadas a la API.
 */

import { computeRsiSeries, computeAtrPct } from './rsi-wilder.ts';
import type { Kline } from './klines-cache.ts';

// ─── Constantes idénticas a producción ────────────────────────────────────────

const CLOSED_SIZE   = 20;
const LOOKBACK      = 4;
const MIN_RSI_DECLINE = 5;
const STALE_ADVERSE_PCT           = 0.005;
const STALE_FAVORABLE_PCT_SHORT   = 0.015;
const STALE_FAVORABLE_PCT_LONG    = 0.007;

// ─── Parámetros experimentales — todos numéricos, sin booleans ───────────────
//
// Patrón: el valor DEFAULT replica producción exacta.
// Para "desactivar" un check → poner un número que nunca se cumpla (ej: staleAdversoPct=999).
// Para "ablandar" un umbral  → bajar el número (ej: minRsiDeclineLong=2).
// Para "ampliar" un threshold → subir el número (ej: troughOffset=+10).

export interface SimParams {
  // ── RSI Pattern 15m ────────────────────────────────────────────────────────
  troughOffset:      number;  // delta sobre base 35/37/40 — +10 → 45/47/50 (más LONGs)
  minRsiDeclineLong: number;  // mínimo rise RSI desde trough para LONG (prod=5, menos=más fácil)
  staleAdversoPct:   number;  // umbral stale adverso ambas dirs (prod=0.005; 999=desactivado)
  staleAtrWeight:    number;  // cuánto pesa atrFactor en stale (prod=1.0; 0=ignorar atrFactor)

  // ── 5m decline ─────────────────────────────────────────────────────────────
  bypass5m:          boolean; // true → cuando 15m confirma entra directo, sin evaluar 5m
  minFreshGap:       number;  // gap RSI fresca vs c1 para Path B (prod=2; menos=más fácil)
  volRatioA:         number;  // volRatio mínimo Path A (prod=0.7; menos=más fácil)
  volRatioB:         number;  // volRatio mínimo Path B (prod=1.0; menos=más fácil)
}

export const DEFAULT_SIM_PARAMS: SimParams = {
  troughOffset:      0,
  minRsiDeclineLong: MIN_RSI_DECLINE,   // 5
  staleAdversoPct:   STALE_ADVERSE_PCT, // 0.005
  staleAtrWeight:    1.0,               // producción: atrFactor completo

  bypass5m:          false,
  minFreshGap:       2,
  volRatioA:         0.7,
  volRatioB:         1.0,
};

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type RsiPatternSignal = 'confirms' | 'contradicts' | 'neutral';

export type RsiPatternDecision =
  | { tag: 'PASS';  signal: RsiPatternSignal; currentRsi: number; peakRsi: number; troughRsi: number }
  | { tag: 'ABORT'; reason: 'stale_adverso' | 'stale_favorable' | 'contradicts' | 'neutral'; currentRsi: number; peakRsi: number; troughRsi: number };

// ─── ATR factor por símbolo (relativo a SOL, igual que producción) ─────────────

export function computeAtrFactor(
  symbolKlines15m: Kline[],
  solKlines15m: Kline[],
  nowMs: number,
): number {
  const slice = (k: Kline[]) =>
    k.filter((c) => c.closeTime <= nowMs).slice(-30);

  const toOhlc = (k: Kline[]) => k.map((c) => ({ high: c.high, low: c.low, close: c.close }));

  const solAtr = computeAtrPct(toOhlc(slice(solKlines15m)));
  const symAtr = computeAtrPct(toOhlc(slice(symbolKlines15m)));

  if (solAtr <= 0 || symAtr <= 0) return 1.0;
  return Math.max(0.5, Math.min(2.0, symAtr / solAtr));
}

// ─── Evaluación en un tick ─────────────────────────────────────────────────────

/**
 * Evalúa el RsiPattern como lo haría producción en el tick del minuto `nowMs`.
 *
 * @param symbol         Símbolo del trade
 * @param direction      SHORT | LONG
 * @param klines15m      Todos los klines 15m pre-cargados para el símbolo
 * @param nowMs          Timestamp del tick actual (en ms)
 * @param signalPrice    Precio al momento del BB touch original
 * @param originalSignalPrice  Precio del PRIMER toque BB (para stale favorable)
 * @param filterScore    Score del filtro per-símbolo (para threshold LONG)
 * @param atrFactor      Factor ATR relativo a SOL (precomputado por símbolo)
 */
export function evaluateRsiPattern(
  direction: 'SHORT' | 'LONG',
  klines15m: Kline[],
  nowMs: number,
  signalPrice: number,
  originalSignalPrice: number,
  filterScore: number,
  atrFactor: number,
  sim: SimParams = DEFAULT_SIM_PARAMS,
): RsiPatternDecision {
  // Velas 15m CERRADAS disponibles hasta este tick
  const closed = klines15m.filter((k) => k.closeTime <= nowMs);
  if (closed.length < CLOSED_SIZE) {
    // Buffer insuficiente → PASS sin filtro (igual que producción)
    return { tag: 'PASS', signal: 'neutral', currentRsi: 50, peakRsi: 50, troughRsi: 50 };
  }

  // Últimas CLOSED_SIZE velas para warm-up RSI + análisis
  const window = closed.slice(-CLOSED_SIZE);
  const closes = window.map((k) => k.close);
  const rsiSeries = computeRsiSeries(closes);

  // Construir serie de RsiCandle equivalente (sin fresh — en backtest no hay intra-vela)
  // prevClosed = la última vela cerrada
  const prevClosedRsi   = rsiSeries[rsiSeries.length - 1];
  const prevClosedClose = closes[closes.length - 1];

  // Ventana LOOKBACK: las 4 velas cerradas anteriores a prevClosed
  const lookbackRsi   = rsiSeries.slice(-(LOOKBACK + 1), -1);
  const lookbackClose = closes.slice(-(LOOKBACK + 1), -1);

  let peakRsi   = -Infinity, peakClose   = prevClosedClose;
  let troughRsi =  Infinity, troughClose = prevClosedClose;

  for (let i = 0; i < lookbackRsi.length; i++) {
    if (lookbackRsi[i] > peakRsi)   { peakRsi   = lookbackRsi[i];   peakClose   = lookbackClose[i]; }
    if (lookbackRsi[i] < troughRsi) { troughRsi  = lookbackRsi[i];  troughClose = lookbackClose[i]; }
  }

  const prevInWindow    = lookbackRsi[lookbackRsi.length - 1];
  const currentRsi      = prevClosedRsi;
  const currentClose    = prevClosedClose;

  // ── Stale adverso ──────────────────────────────────────────────────────────
  const effectiveAtr = 1 + (atrFactor - 1) * sim.staleAtrWeight;
  const adversePct   = sim.staleAdversoPct * effectiveAtr;
  const adverseMove = direction === 'SHORT'
    ? (currentClose - signalPrice) / signalPrice
    : (signalPrice  - currentClose) / signalPrice;
  if (adverseMove > adversePct) {
    return { tag: 'ABORT', reason: 'stale_adverso', currentRsi, peakRsi, troughRsi };
  }

  // ── Stale favorable ────────────────────────────────────────────────────────
  const stalePct = (direction === 'SHORT' ? STALE_FAVORABLE_PCT_SHORT : STALE_FAVORABLE_PCT_LONG) * atrFactor;
  const favorableMove = direction === 'SHORT'
    ? (originalSignalPrice - currentClose) / originalSignalPrice
    : (currentClose - originalSignalPrice) / originalSignalPrice;

  if (favorableMove > stalePct) {
    return { tag: 'ABORT', reason: 'stale_favorable', currentRsi, peakRsi, troughRsi };
  }

  // ── Detección de patrón ────────────────────────────────────────────────────
  const minDecline = MIN_RSI_DECLINE * atrFactor;
  let signal: RsiPatternSignal = 'neutral';

  if (direction === 'SHORT') {
    const peaked   = peakRsi >= 65;
    const declining =
      prevInWindow !== undefined &&
      currentRsi < prevInWindow &&
      peakRsi - currentRsi >= minDecline;

    if (peaked && declining) {
      signal = 'confirms';
    } else if (
      currentRsi > peakRsi ||
      (prevInWindow !== undefined && currentRsi >= prevInWindow && currentRsi > 65)
    ) {
      signal = 'contradicts';
    }
  }

  if (direction === 'LONG') {
    const base = filterScore >= 8 ? 40 : filterScore >= 5 ? 37 : 35;
    const troughThreshold = base + sim.troughOffset;
    const longDecline = sim.minRsiDeclineLong * atrFactor;
    const troughed = troughRsi <= troughThreshold;
    const rising =
      prevInWindow !== undefined &&
      currentRsi > prevInWindow &&
      currentRsi - troughRsi >= longDecline;

    if (troughed && rising) {
      signal = 'confirms';
    } else if (
      currentRsi < troughRsi ||
      (prevInWindow !== undefined && currentRsi <= prevInWindow && currentRsi < 35)
    ) {
      signal = 'contradicts';
    }
  }

  if (signal === 'confirms') {
    return { tag: 'PASS', signal, currentRsi, peakRsi, troughRsi };
  }

  // contradicts o neutral → ABORT (igual que producción: ambos van a pending)
  return {
    tag: 'ABORT',
    reason: signal === 'contradicts' ? 'contradicts' : 'neutral',
    currentRsi,
    peakRsi,
    troughRsi,
  };
}
