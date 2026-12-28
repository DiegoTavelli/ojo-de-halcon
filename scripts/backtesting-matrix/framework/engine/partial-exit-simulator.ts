/**
 * framework/engine/partial-exit-simulator.ts
 *
 * Máquina de estados para simular salida parcial con BE stop automático.
 *
 * ─── Flujo productivo que replica ──────────────────────────────────────────
 *
 *  Estado 0 — Posición completa abierta
 *    Trigger SL         → FULL_LOSS       (-1.0R)
 *    Precio ≥ beTrigger → Estado 1        (mueve SL a breakeven)
 *
 *  Estado 1 — BE activado, SL = entry, primera mitad sigue corriendo
 *    Precio revierte al entry (BE hit) → BE_REVERSED  (0.0R)
 *    Precio toca TP1              → Estado 2  (cierra 50%, deja correr 50%)
 *
 *  Estado 2 — Primera mitad cerrada en TP1 (+1R)
 *    Precio revierte al entry (BE hit) → HALF_WIN     (+0.5R neto)
 *    Precio toca TP2              → FULL_WIN    (+1.5R neto: 0.5×1R + 0.5×tp2Mult×R)
 *    Ventana vence sin resolver   → HALF_OPEN   (+0.5R conservador)
 *
 * ─── Parámetros ─────────────────────────────────────────────────────────────
 *
 *  beTriggerPct : fracción del camino TP1 para activar BE  (ej: 0.90 = 90%)
 *  tp2Mult      : TP2 como múltiplo del SL original         (ej: 2.0 = 2×SL)
 *  atrMult      : multiplicador ATR para SL base            (ej: 0.20)
 *  slFloorPct   : floor mínimo de SL en %                   (ej: 0.5)
 *
 * ─── Notas de diseño ────────────────────────────────────────────────────────
 *
 *  - La función es pura: no tiene efectos secundarios, solo consume barras.
 *  - "beTrigger" es el nivel de precio al que se activa el BE, NO una barra fija.
 *  - Los niveles se calculan en precios absolutos para eliminar errores de redondeo.
 *  - rMultiple es el R neto considerando la posición completa (no por mitad):
 *      FULL_WIN = 0.5 × 1.0R + 0.5 × tp2Mult × 1.0R
 *              = (1 + tp2Mult) / 2  (ej: tp2Mult=2.0 → 1.5R)
 */

import type { Candle } from '../indicators/index';
import type { RawSignal } from './signal-scanner';

// ─── Tipos exportados ─────────────────────────────────────────────────────────

export type PartialExitOutcome =
  | 'FULL_LOSS'    // SL tocado antes del trigger BE  → -1.0R
  | 'BE_REVERSED'  // precio revirtió a entry tras BE, antes de TP1 → 0.0R
  | 'HALF_WIN'     // TP1 tocado + precio revirtió al BE (entry) → 0.5R
  | 'FULL_WIN'     // TP1 + TP2 tocados → (1+tp2Mult)/2 R
  | 'HALF_OPEN';   // TP1 tocado, segunda mitad sin resolver en ventana → 0.5R conservador

export interface PartialExitResult {
  outcome:    PartialExitOutcome;
  rMultiple:  number;   // R neto sobre la posición completa
  slDistPct:  number;   // SL en % del precio de entrada (post floor)
  barsToTp1:  number;   // barras hasta TP1 (0 si no llegó)
  barsToTp2:  number;   // barras hasta TP2 (0 si no llegó)
  barsTotal:  number;   // barras hasta resolución final
  beTriggered: boolean; // si el BE llegó a activarse
  entryPrice: number;
  slPrice:    number;
  tp1Price:   number;
  tp2Price:   number;
  beTriggerPrice: number;
}

export interface PartialExitConfig {
  atrMult?:      number;  // default 0.20
  slFloorPct?:   number;  // default 0.5  (%)
  beTriggerPct?: number;  // default 0.90 (fracción del camino a TP1)
  tp2Mult?:      number;  // default 2.0  (múltiplo del SL)
  maxBars?:      number;  // default 192  (48h en 15m)
}

// ─── Simulador ───────────────────────────────────────────────────────────────

export function simulatePartialExit(
  signal:  RawSignal,
  bars15m: Candle[],
  config:  PartialExitConfig = {},
): PartialExitResult {
  const {
    atrMult      = 0.20,
    slFloorPct   = 0.5,
    beTriggerPct = 0.90,
    tp2Mult      = 2.0,
    maxBars      = 192,
  } = config;

  const { m1Idx, dir, ctx4h } = signal;
  const bar    = bars15m[m1Idx];
  const entry  = bar.c;
  const m1Ext  = dir === 'SHORT' ? bar.h : bar.l;

  // ── Calcular SL / TP1 / TP2 / beTrigger en precios absolutos ─────────────
  const slDistRaw = Math.abs(m1Ext - entry) + ctx4h.atr * atrMult;
  const slDistPct = Math.max(slDistRaw / entry * 100, slFloorPct);
  const slDist    = entry * slDistPct / 100;

  const slPrice       = dir === 'SHORT' ? entry + slDist      : entry - slDist;
  const tp1Price      = dir === 'SHORT' ? entry - slDist      : entry + slDist;
  const tp2Price      = dir === 'SHORT' ? entry - slDist * tp2Mult : entry + slDist * tp2Mult;
  const beTriggerPrice = dir === 'SHORT'
    ? entry - slDist * beTriggerPct
    : entry + slDist * beTriggerPct;

  // ── R neto por outcome ────────────────────────────────────────────────────
  const rFull = (1 + tp2Mult) / 2;   // 0.5×1R + 0.5×tp2Mult×R

  // ── Máquina de estados ───────────────────────────────────────────────────
  type State = 'OPEN' | 'BE_ACTIVE' | 'TP1_HIT';
  let state: State     = 'OPEN';
  let beTriggered      = false;
  let barsToTp1        = 0;
  let barsToTp2        = 0;

  for (let k = 1; k <= maxBars && m1Idx + k < bars15m.length; k++) {
    const b = bars15m[m1Idx + k];

    if (state === 'OPEN') {
      // ── Estado 0: posición completa, SL original activo ──────────────────
      if (dir === 'SHORT') {
        if (b.h >= slPrice) {
          // SL tocado antes del trigger → pérdida completa
          return make('FULL_LOSS', -1.0, k, 0, k);
        }
        if (b.l <= beTriggerPrice) {
          // Precio llegó al 90% del TP1 → activar BE
          state = 'BE_ACTIVE';
          beTriggered = true;
          // No return: la misma barra puede seguir tocando TP1
        }
      } else {
        if (b.l <= slPrice) {
          return make('FULL_LOSS', -1.0, k, 0, k);
        }
        if (b.h >= beTriggerPrice) {
          state = 'BE_ACTIVE';
          beTriggered = true;
        }
      }
    }

    if (state === 'BE_ACTIVE') {
      // ── Estado 1: BE activo, SL = entry ──────────────────────────────────
      if (dir === 'SHORT') {
        if (b.h >= entry) {
          // Precio revirtió al entry → BE hit, cierra toda la posición en 0
          return make('BE_REVERSED', 0.0, k, 0, k);
        }
        if (b.l <= tp1Price) {
          // TP1 tocado → cerrar primera mitad
          state = 'TP1_HIT';
          barsToTp1 = k;
        }
      } else {
        if (b.l <= entry) {
          return make('BE_REVERSED', 0.0, k, 0, k);
        }
        if (b.h >= tp1Price) {
          state = 'TP1_HIT';
          barsToTp1 = k;
        }
      }
    }

    if (state === 'TP1_HIT') {
      // ── Estado 2: primera mitad cerrada (+1R), segunda mitad corriendo ───
      // SL = entry (BE), buscando TP2
      if (dir === 'SHORT') {
        if (b.h >= entry) {
          // BE hit en segunda mitad → HALF_WIN
          return make('HALF_WIN', 0.5, barsToTp1, k, k);
        }
        if (b.l <= tp2Price) {
          barsToTp2 = k;
          return make('FULL_WIN', rFull, barsToTp1, barsToTp2, k);
        }
      } else {
        if (b.l <= entry) {
          return make('HALF_WIN', 0.5, barsToTp1, k, k);
        }
        if (b.h >= tp2Price) {
          barsToTp2 = k;
          return make('FULL_WIN', rFull, barsToTp1, barsToTp2, k);
        }
      }
    }
  }

  // Ventana vencida
  if (state === 'TP1_HIT') {
    return make('HALF_OPEN', 0.5, barsToTp1, 0, maxBars);
  }
  // Sin resolver (OPEN puro o BE_ACTIVE sin confirmar)
  return make('FULL_LOSS', -1.0, 0, 0, maxBars);

  // ── Helper interno ────────────────────────────────────────────────────────
  function make(
    outcome: PartialExitOutcome,
    rMult: number,
    tp1Bars: number,
    tp2Bars: number,
    total: number,
  ): PartialExitResult {
    return {
      outcome,
      rMultiple:       rMult,
      slDistPct,
      barsToTp1:       tp1Bars,
      barsToTp2:       tp2Bars,
      barsTotal:       total,
      beTriggered,
      entryPrice:      entry,
      slPrice,
      tp1Price,
      tp2Price,
      beTriggerPrice,
    };
  }
}
