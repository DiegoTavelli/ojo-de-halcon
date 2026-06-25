/**
 * framework/engine/drop-anchor.ts
 *
 * Función pura del accumulated drop anchor — COPIA EXACTA de producción.
 * Fuente: scripts/motor/src/ic-matrix/entry-executor/failure-swing-entry.service.ts
 *
 * Cuando el RSI cae < 5pp en la vela confirmatoria del pico (VAV no detecta M1
 * directamente), el anchor guarda el pico y espera hasta CAP=2 velas más.
 * Si el drop acumulado desde el peak ≥ 5pp con RSI en descenso → FIRED.
 *
 * El scanner de backtesting llama esta función en el mismo orden que producción:
 *   1. Si VAV detectó M1 directamente → limpiar anchor, emitir señal normal.
 *   2. Si VAV no detectó → llamar evalDropAnchor con el anchor activo.
 *   3. Si effect=FIRED → señal con anchorFired=true, usando el peakRsi del anchor.
 */

// ─── Tipos (idénticos a producción) ──────────────────────────────────────────

export interface DropAnchorState {
  peakRsi:      number;
  peakBarIndex: number;    // índice en bars15m de la vela del pico anclado
  zone:         'M1A' | 'CIMA';
  ticksActive:  number;
}

export type DropAnchorEffect =
  | { type: 'NONE' }
  | { type: 'CREATED'; zone: 'M1A' | 'CIMA'; peakRsi: number; drop1: number }
  | { type: 'INCREMENTED' }
  | { type: 'FIRED'; zone: 'M1A' | 'CIMA'; effectivePeakRsi: number; effectiveDrop: number }
  | { type: 'INVALIDATED'; reason: 'RSI_EXCEEDED' | 'EXPIRED' | 'S1_FAILED' };

// ─── Función pura ─────────────────────────────────────────────────────────────

/**
 * Evalúa el estado del anchor para un tick de vela 15m.
 *
 * Precondición: llamar solo cuando VAV no detectó M1 directamente (isM1A=false y isCima=false).
 * Cuando VAV detecta → el caller limpia el anchor antes de llamar esta función.
 *
 * @param prevPrevRsi  RSI de la vela i-2
 * @param prevRsi      RSI de la vela i-1 (candidato a pico)
 * @param currentRsi   RSI de la vela i (confirmatoria actual)
 * @param direction    Dirección de la señal
 * @param cimaS1Gate   true si S1 4h alineado para CIMA al momento del firing
 * @param anchor       Estado actual (undefined = sin anchor activo)
 * @param cap          Ticks máximos de espera (default 2 = 30 min en 15m)
 */
export function evalDropAnchor(
  prevPrevRsi: number,
  prevRsi:     number,
  currentRsi:  number,
  direction:   'SHORT' | 'LONG',
  cimaS1Gate:  boolean,
  anchor:      DropAnchorState | undefined,
  cap = 2,
): { nextAnchor: DropAnchorState | undefined; effect: DropAnchorEffect } {
  const DROP_THRESHOLD = 5;

  // ── Anchor activo: procesar primero ──────────────────────────────────────────
  if (anchor) {
    // RSI superó el peak → mercado siguió en la dirección contraria, anchor muerto
    const rsiExceeded =
      direction === 'SHORT'
        ? currentRsi > anchor.peakRsi
        : currentRsi < anchor.peakRsi;
    if (rsiExceeded) {
      return { nextAnchor: undefined, effect: { type: 'INVALIDATED', reason: 'RSI_EXCEEDED' } };
    }

    // Cap expirado — demasiadas velas sin alcanzar el threshold
    if (anchor.ticksActive > cap) {
      return { nextAnchor: undefined, effect: { type: 'INVALIDATED', reason: 'EXPIRED' } };
    }

    // Drop acumulado desde el pico anclado
    const accDrop =
      direction === 'SHORT'
        ? anchor.peakRsi - currentRsi
        : currentRsi - anchor.peakRsi;
    const rsiDeclining =
      direction === 'SHORT' ? currentRsi < prevRsi : currentRsi > prevRsi;

    if (accDrop >= DROP_THRESHOLD && rsiDeclining) {
      if (anchor.zone === 'CIMA' && !cimaS1Gate) {
        return { nextAnchor: undefined, effect: { type: 'INVALIDATED', reason: 'S1_FAILED' } };
      }
      return {
        nextAnchor: undefined,
        effect: { type: 'FIRED', zone: anchor.zone, effectivePeakRsi: anchor.peakRsi, effectiveDrop: accDrop },
      };
    }

    // Todavía no llega — incrementar y esperar
    return {
      nextAnchor: { ...anchor, ticksActive: anchor.ticksActive + 1 },
      effect: { type: 'INCREMENTED' },
    };
  }

  // ── Sin anchor: detectar si hay pico válido para crear uno ───────────────────
  const isLocalPeakM1A =
    direction === 'SHORT'
      ? prevRsi >= 60 && prevRsi > prevPrevRsi && prevRsi > currentRsi
      : prevRsi <= 40 && prevRsi < prevPrevRsi && prevRsi < currentRsi;

  const isLocalPeakCima =
    direction === 'SHORT'
      ? prevRsi > prevPrevRsi && prevRsi > currentRsi && prevRsi >= 48 && prevRsi < 62
      : prevRsi < prevPrevRsi && prevRsi < currentRsi && prevRsi >  38 && prevRsi <= 52;

  const inCimaForAnchor = isLocalPeakCima && cimaS1Gate;

  if (isLocalPeakM1A || inCimaForAnchor) {
    const zone: 'M1A' | 'CIMA' = isLocalPeakM1A ? 'M1A' : 'CIMA';
    const drop1 =
      direction === 'SHORT' ? prevRsi - currentRsi : currentRsi - prevRsi;
    if (drop1 < DROP_THRESHOLD) {
      return {
        nextAnchor: { peakRsi: prevRsi, peakBarIndex: -1, zone, ticksActive: 1 },
        effect: { type: 'CREATED', zone, peakRsi: prevRsi, drop1 },
      };
    }
  }

  return { nextAnchor: undefined, effect: { type: 'NONE' } };
}
