/**
 * tests/unit/trigger-cima-gate.test.ts
 *
 * Tests unitarios del CIMA Gate — gate de pivot RSI introducido junto
 * al cancelTolerance=2.5pp y entryBuffer=0.5pp validados en backtesting.
 *
 * La función checkCimaGate es pura y toma:
 *   direction, freshRsi, pivotRsi, cancelTolerance=2.5, entryBuffer=0.5
 *
 * Retorna: 'CANCELLED' | 'WAIT' | 'ENTER'
 *
 *   CANCELLED: freshRsi > pivot + 2.5 (SHORT) — RSI recuperó, señal inválida
 *   WAIT:      freshRsi en zona neutra [pivot - 0.5, pivot + 2.5] — esperar
 *   ENTER:     freshRsi ≤ pivot - 0.5 (SHORT) — RSI confirmó decline adicional
 *
 * Para LONG: lógica espejo.
 *   CANCELLED: freshRsi < pivot - 2.5
 *   WAIT:      freshRsi en zona neutra [pivot - 2.5, pivot + 0.5]
 *   ENTER:     freshRsi ≥ pivot + 0.5
 *
 * Zona activa CIMA SHORT:
 *
 *   pivot - 0.5  <-- entryLevel (ENTER si freshRsi ≤ esto)
 *   pivot        <-- donde llegó el RSI al confirmar el drop en 15m
 *   pivot + 2.5  <-- cancelLevel (CANCELLED si freshRsi > esto)
 *
 */

import { describe, it, expect } from 'vitest';
import { checkCimaGate } from '../../src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── SHORT — lógica principal ─────────────────────────────────────────────────

describe('checkCimaGate SHORT', () => {
  const DIR = 'SHORT' as const;
  const PIVOT = 50;    // RSI al cierre de la vela de drop
  const CTOL  = 2.5;  // cancelTolerance
  const EBUF  = 0.5;  // entryBuffer

  // ── Zona CANCELLED (RSI fresco subió sobre pivot + 2.5) ──────────────────

  describe('CANCELLED — RSI fresco recuperó sobre cancelLevel', () => {
    it('freshRsi exactamente en cancelLevel (pivot+2.5=52.5) → WAIT (borde exclusivo)', () => {
      expect(checkCimaGate(DIR, 52.5, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = cancelLevel + 0.001 → CANCELLED', () => {
      expect(checkCimaGate(DIR, 52.501, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });

    it('freshRsi claramente sobre cancelLevel (55) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 55, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });

    it('freshRsi = pivot + 3.0 (bien encima) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 53, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });

    it('freshRsi extremo alto (70) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 70, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });
  });

  // ── Zona WAIT (pivot - 0.5 < freshRsi ≤ pivot + 2.5) ────────────────────

  describe('WAIT — RSI en zona neutra, esperar', () => {
    it('freshRsi exactamente en pivot → WAIT', () => {
      expect(checkCimaGate(DIR, 50, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = pivot - 0.499 (justo sobre entryLevel) → WAIT', () => {
      expect(checkCimaGate(DIR, 49.501, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = pivot + 1.0 (zona media) → WAIT', () => {
      expect(checkCimaGate(DIR, 51, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = pivot + 2.5 (borde de cancel, inclusive) → WAIT', () => {
      expect(checkCimaGate(DIR, 52.5, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });
  });

  // ── Zona ENTER (freshRsi ≤ pivot - 0.5) ──────────────────────────────────

  describe('ENTER — RSI confirmó decline adicional bajo el pivot', () => {
    it('freshRsi exactamente en entryLevel (pivot - 0.5 = 49.5) → ENTER', () => {
      expect(checkCimaGate(DIR, 49.5, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });

    it('freshRsi = entryLevel - 0.001 → ENTER', () => {
      expect(checkCimaGate(DIR, 49.499, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });

    it('freshRsi = pivot - 1.0 → ENTER', () => {
      expect(checkCimaGate(DIR, 49, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });

    it('freshRsi muy bajo (30) → ENTER (RSI colapsó)', () => {
      expect(checkCimaGate(DIR, 30, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });
  });

  // ── Bordes críticos ───────────────────────────────────────────────────────

  describe('bordes entre zonas', () => {
    it('borde WAIT/ENTER: 49.5 → ENTER, 49.501 → WAIT', () => {
      expect(checkCimaGate(DIR, 49.5,   PIVOT, CTOL, EBUF)).toBe('ENTER');
      expect(checkCimaGate(DIR, 49.501, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('borde WAIT/CANCELLED: 52.5 → WAIT, 52.501 → CANCELLED', () => {
      expect(checkCimaGate(DIR, 52.5,   PIVOT, CTOL, EBUF)).toBe('WAIT');
      expect(checkCimaGate(DIR, 52.501, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });
  });
});

// ─── LONG — lógica espejo ─────────────────────────────────────────────────────

describe('checkCimaGate LONG', () => {
  const DIR = 'LONG' as const;
  const PIVOT = 45;   // RSI al cierre de la vela de rise
  const CTOL  = 2.5;
  const EBUF  = 0.5;

  // ── CANCELLED: freshRsi cayó bajo pivot - 2.5 ────────────────────────────

  describe('CANCELLED — RSI fresco cayó bajo el nivel de cancelación', () => {
    it('freshRsi exactamente en cancelLevel (pivot - 2.5 = 42.5) → WAIT', () => {
      expect(checkCimaGate(DIR, 42.5, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = cancelLevel - 0.001 → CANCELLED', () => {
      expect(checkCimaGate(DIR, 42.499, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });

    it('freshRsi claramente bajo cancelLevel (40) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 40, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });

    it('freshRsi extremo bajo (20) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 20, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });
  });

  // ── WAIT ──────────────────────────────────────────────────────────────────

  describe('WAIT — RSI en zona neutra', () => {
    it('freshRsi exactamente en pivot → WAIT', () => {
      expect(checkCimaGate(DIR, 45, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = pivot + 0.499 (justo bajo entryLevel) → WAIT', () => {
      expect(checkCimaGate(DIR, 45.499, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('freshRsi = pivot - 1.0 (zona media) → WAIT', () => {
      expect(checkCimaGate(DIR, 44, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });
  });

  // ── ENTER: freshRsi ≥ pivot + 0.5 ────────────────────────────────────────

  describe('ENTER — RSI confirmó rise adicional sobre el pivot', () => {
    it('freshRsi exactamente en entryLevel (pivot + 0.5 = 45.5) → ENTER', () => {
      expect(checkCimaGate(DIR, 45.5, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });

    it('freshRsi = pivot + 1.0 → ENTER', () => {
      expect(checkCimaGate(DIR, 46, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });

    it('freshRsi muy alto (65) → ENTER (RSI siguió subiendo)', () => {
      expect(checkCimaGate(DIR, 65, PIVOT, CTOL, EBUF)).toBe('ENTER');
    });
  });

  // ── Bordes ────────────────────────────────────────────────────────────────

  describe('bordes entre zonas', () => {
    it('borde WAIT/ENTER LONG: 45.5 → ENTER, 45.499 → WAIT', () => {
      expect(checkCimaGate(DIR, 45.5,   PIVOT, CTOL, EBUF)).toBe('ENTER');
      expect(checkCimaGate(DIR, 45.499, PIVOT, CTOL, EBUF)).toBe('WAIT');
    });

    it('borde WAIT/CANCELLED LONG: 42.5 → WAIT, 42.499 → CANCELLED', () => {
      expect(checkCimaGate(DIR, 42.5,   PIVOT, CTOL, EBUF)).toBe('WAIT');
      expect(checkCimaGate(DIR, 42.499, PIVOT, CTOL, EBUF)).toBe('CANCELLED');
    });
  });
});

// ─── Parámetros configurables ─────────────────────────────────────────────────

describe('checkCimaGate — parámetros configurables', () => {
  it('cancelTolerance custom (1.0): cancela más temprano', () => {
    // pivot=50, cancelTol=1.0 → cancelLevel=51
    expect(checkCimaGate('SHORT', 51.001, 50, 1.0, 0.5)).toBe('CANCELLED');
    expect(checkCimaGate('SHORT', 51.0,   50, 1.0, 0.5)).toBe('WAIT');
  });

  it('entryBuffer custom (0.0): entra al tocar exactamente el pivot', () => {
    // entryBuffer=0 → entryLevel = pivot → entra en 50.0
    expect(checkCimaGate('SHORT', 50.0, 50, 2.5, 0)).toBe('ENTER');
    expect(checkCimaGate('SHORT', 50.001, 50, 2.5, 0)).toBe('WAIT');
  });

  it('entryBuffer custom (1.5): exige 1.5pp de caída bajo pivot', () => {
    // entryLevel = 50 - 1.5 = 48.5
    expect(checkCimaGate('SHORT', 48.5,   50, 2.5, 1.5)).toBe('ENTER');
    expect(checkCimaGate('SHORT', 48.501, 50, 2.5, 1.5)).toBe('WAIT');
  });

  it('defaults: sin pasar cancelTol ni entryBuffer usa 2.5/0.5', () => {
    // SHORT pivot=50: cancelLevel=52.5, entryLevel=49.5
    expect(checkCimaGate('SHORT', 52.501, 50)).toBe('CANCELLED');
    expect(checkCimaGate('SHORT', 52.5,   50)).toBe('WAIT');
    expect(checkCimaGate('SHORT', 50.0,   50)).toBe('WAIT');
    expect(checkCimaGate('SHORT', 49.5,   50)).toBe('ENTER');
  });
});

// ─── Casos realistas con RSI de mercado ──────────────────────────────────────

describe('checkCimaGate — casos realistas', () => {
  describe('SOLUSDT SHORT — pivot CIMA típico ~55pp', () => {
    const PIVOT = 55.4; // RSI cierre del drop
    const DIR = 'SHORT' as const;

    it('RSI fresco =55.2 (bajo el pivot, no llega al entryLevel 54.9) → WAIT', () => {
      expect(checkCimaGate(DIR, 55.2, PIVOT)).toBe('WAIT');
    });

    it('RSI fresco =54.9 (exactamente en entryLevel) → ENTER', () => {
      expect(checkCimaGate(DIR, 54.9, PIVOT)).toBe('ENTER');
    });

    it('RSI fresco =57.9 (pivot + 2.5 exacto) → WAIT', () => {
      expect(checkCimaGate(DIR, 57.9, PIVOT)).toBe('WAIT');
    });

    it('RSI fresco =57.95 (0.05pp sobre cancelLevel) → CANCELLED (caso 1000PEPE junio-2026)', () => {
      expect(checkCimaGate(DIR, 57.95, PIVOT)).toBe('CANCELLED');
    });

    it('RSI fresco =52.0 (RSI cayó 3.4pp desde el pivot) → ENTER', () => {
      expect(checkCimaGate(DIR, 52, PIVOT)).toBe('ENTER');
    });
  });

  describe('XRPUSDT LONG — pivot CIMA zona baja ~42pp', () => {
    const PIVOT = 42.3;
    const DIR = 'LONG' as const;

    it('RSI fresco =42.7 (bajo entryLevel 42.8) → WAIT', () => {
      expect(checkCimaGate(DIR, 42.7, PIVOT)).toBe('WAIT');
    });

    it('RSI fresco =42.8 (entryLevel exacto) → ENTER', () => {
      expect(checkCimaGate(DIR, 42.8, PIVOT)).toBe('ENTER');
    });

    it('RSI fresco =39.8 (bajo cancelLevel 39.8 exacto) → WAIT', () => {
      expect(checkCimaGate(DIR, 39.8, PIVOT)).toBe('WAIT');
    });

    it('RSI fresco =39.79 (1 tick bajo cancelLevel) → CANCELLED', () => {
      expect(checkCimaGate(DIR, 39.79, PIVOT)).toBe('CANCELLED');
    });
  });

  describe('interacción con la secuencia completa de gates', () => {
    it('CIMA: secuencia WAIT → ENTER en ticks sucesivos', () => {
      // pivot=51.8 → entryLevel=51.3 (pivot-0.5), cancelLevel=54.3 (pivot+2.5)
      const pivot = 51.8;
      // tick 1: RSI baja a 51.5 (> entryLevel 51.3) → WAIT
      expect(checkCimaGate('SHORT', 51.5, pivot)).toBe('WAIT');
      // tick 2: RSI baja a 51.4 → sigue WAIT
      expect(checkCimaGate('SHORT', 51.4, pivot)).toBe('WAIT');
      // tick 3: RSI llega exactamente al entryLevel 51.3 → ENTER
      expect(checkCimaGate('SHORT', 51.3, pivot)).toBe('ENTER');
      // tick 4: RSI sigue bajando a 51.0 → ENTER
      expect(checkCimaGate('SHORT', 51.0, pivot)).toBe('ENTER');
    });

    it('CIMA: secuencia WAIT → CANCELLED (RSI recuperó antes de confirmar)', () => {
      const pivot = 51.8;
      // tick 1-2: oscila bajo pivot → WAIT
      expect(checkCimaGate('SHORT', 51.5, pivot)).toBe('WAIT');
      expect(checkCimaGate('SHORT', 51.6, pivot)).toBe('WAIT');
      // tick 3: RSI sube a 54.4 (> 51.8 + 2.5 = 54.3) → CANCELLED
      expect(checkCimaGate('SHORT', 54.4, pivot)).toBe('CANCELLED');
    });

    it('CIMA no aplica a M1A (lupaMechanism distinto): la función no se llama — test documenta invariante', () => {
      // checkCimaGate solo se llama cuando lupaMechanism === 'CIMA'
      // Para M1A (invalidationLevel presente) se usa checkFreshRecovered
      // Aquí no hay lógica que testear, solo documentación del flujo
      expect(true).toBe(true);
    });
  });
});
