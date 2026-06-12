/**
 * tests/unit/m1b-detection.test.ts
 *
 * Cobertura de checkM1B (versión h24–h29):
 *   RSI pico [52,60) SHORT / (40,48] LONG
 *   rsi1h ≤ 50 (SHORT) / ≥ 50 (LONG)
 *   S1 = BEAR (SHORT) / BULL (LONG) — NEUTRAL ya no aceptado
 *   drop ≥ 5pp
 *
 * Cambios vs versión anterior:
 *   - Floor bajado 55 → 52
 *   - rsi1h gate: ≤55 → ≤50
 *   - S1 gate: BEAR|NEUTRAL → solo BEAR
 */

import { describe, it, expect } from 'vitest';
import {
  checkM1B,
  type M1BInput,
} from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

const sB = (
  pp: number,
  p: number,
  c: number,
  rsi1h: number,
  s1: M1BInput['s1AtSignal'],
): M1BInput => ({
  prevPrevRsi: pp,
  prevRsi: p,
  currentRsi: c,
  direction: 'SHORT',
  rsi1hAtSignal: rsi1h,
  s1AtSignal: s1,
});

const lB = (
  pp: number,
  p: number,
  c: number,
  rsi1h: number,
  s1: M1BInput['s1AtSignal'],
): M1BInput => ({
  prevPrevRsi: pp,
  prevRsi: p,
  currentRsi: c,
  direction: 'LONG',
  rsi1hAtSignal: rsi1h,
  s1AtSignal: s1,
});

// ─────────────────────────────────────────────────────────────────────────────

describe('checkM1B (v2 — floor 52, rsi1h≤50, BEAR only)', () => {

  // ── 1. Camino feliz SHORT ────────────────────────────────────────────────

  describe('SHORT — camino feliz', () => {
    it('pico 52 exacto (nuevo borde inferior)', () =>
      expect(checkM1B(sB(49, 52, 46, 48, 'BEAR'))).toBe(true));

    it('pico 55 (interior zona B)', () =>
      expect(checkM1B(sB(52, 55, 49, 48, 'BEAR'))).toBe(true));

    it('pico 57 (centro zona B)', () =>
      expect(checkM1B(sB(54, 57, 51, 45, 'BEAR'))).toBe(true));

    it('pico 59.9 (borde superior zona B)', () =>
      expect(checkM1B(sB(57, 59.9, 54, 42, 'BEAR'))).toBe(true));

    it('rsi1h = 50 exacto pasa gate (≤50)', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'BEAR'))).toBe(true));

    it('rsi1h = 40 (muy bajista en 1h)', () =>
      expect(checkM1B(sB(54, 57, 51, 40, 'BEAR'))).toBe(true));

    it('drop exacto 5pp (borde)', () =>
      expect(checkM1B(sB(49, 52, 47, 48, 'BEAR'))).toBe(true));
  });

  // ── 2. Camino feliz LONG ─────────────────────────────────────────────────

  describe('LONG — camino feliz', () => {
    it('pico 48 exacto (nuevo borde superior)', () =>
      expect(checkM1B(lB(51, 48, 54, 52, 'BULL'))).toBe(true));

    it('pico 43 (centro zona B)', () =>
      expect(checkM1B(lB(46, 43, 49, 55, 'BULL'))).toBe(true));

    it('pico 40.1 (borde inferior zona B)', () =>
      expect(checkM1B(lB(43, 40.1, 46, 52, 'BULL'))).toBe(true));

    it('rsi1h = 50 exacto pasa gate (≥50)', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'BULL'))).toBe(true));

    it('drop exacto 5pp (borde)', () =>
      expect(checkM1B(lB(51, 48, 53, 52, 'BULL'))).toBe(true));
  });

  // ── 3. Guards individuales SHORT ─────────────────────────────────────────

  describe('SHORT — guards individuales', () => {
    it('falla: pico ≥ 60 — es M1-A', () =>
      expect(checkM1B(sB(58, 60, 54, 48, 'BEAR'))).toBe(false));

    it('falla: pico 60.1 — es M1-A', () =>
      expect(checkM1B(sB(58, 60.1, 54, 48, 'BEAR'))).toBe(false));

    it('falla: pico 51.9 (borde inferior zona B — no llega a 52)', () =>
      expect(checkM1B(sB(49, 51.9, 46, 48, 'BEAR'))).toBe(false));

    it('falla: pico 50 (bajo zona B)', () =>
      expect(checkM1B(sB(47, 50, 44, 48, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 50.1 (gate rsi1h falla por 0.1)', () =>
      expect(checkM1B(sB(54, 57, 51, 50.1, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 55 (antes pasaba, ahora no)', () =>
      expect(checkM1B(sB(54, 57, 51, 55, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 60', () =>
      expect(checkM1B(sB(54, 57, 51, 60, 'BEAR'))).toBe(false));

    it('falla: S1=NEUTRAL para SHORT (antes aceptado, ahora no)', () =>
      expect(checkM1B(sB(54, 57, 51, 48, 'NEUTRAL'))).toBe(false));

    it('falla: S1=BULL para SHORT', () =>
      expect(checkM1B(sB(54, 57, 51, 48, 'BULL'))).toBe(false));

    it('falla: prevRsi < prevPrevRsi (ya bajando — no es pico)', () =>
      expect(checkM1B(sB(60, 57, 51, 48, 'BEAR'))).toBe(false));

    it('falla: prevRsi == prevPrevRsi (meseta)', () =>
      expect(checkM1B(sB(57, 57, 51, 48, 'BEAR'))).toBe(false));

    it('falla: currentRsi >= prevRsi (RSI sigue subiendo)', () =>
      expect(checkM1B(sB(54, 57, 57, 48, 'BEAR'))).toBe(false));

    it('falla: drop = 4.99pp', () =>
      expect(checkM1B(sB(49, 52, 47.01, 48, 'BEAR'))).toBe(false));
  });

  // ── 4. Guards individuales LONG ──────────────────────────────────────────

  describe('LONG — guards individuales', () => {
    it('falla: pico ≤ 40 — es M1-A', () =>
      expect(checkM1B(lB(42, 40, 46, 52, 'BULL'))).toBe(false));

    it('falla: pico 48.1 (sobre zona B)', () =>
      expect(checkM1B(lB(51, 48.1, 54, 52, 'BULL'))).toBe(false));

    it('falla: pico 49 (sobre zona B)', () =>
      expect(checkM1B(lB(52, 49, 55, 52, 'BULL'))).toBe(false));

    it('falla: rsi1h = 49.9 (gate rsi1h falla por 0.1)', () =>
      expect(checkM1B(lB(46, 43, 49, 49.9, 'BULL'))).toBe(false));

    it('falla: rsi1h = 45 (antes pasaba, ahora no)', () =>
      expect(checkM1B(lB(46, 43, 49, 45, 'BULL'))).toBe(false));

    it('falla: S1=NEUTRAL para LONG (antes aceptado, ahora no)', () =>
      expect(checkM1B(lB(46, 43, 49, 52, 'NEUTRAL'))).toBe(false));

    it('falla: S1=BEAR para LONG', () =>
      expect(checkM1B(lB(46, 43, 49, 52, 'BEAR'))).toBe(false));

    it('falla: prevRsi > prevPrevRsi (venía subiendo)', () =>
      expect(checkM1B(lB(40, 43, 49, 52, 'BULL'))).toBe(false));

    it('falla: drop = 4.99pp', () =>
      expect(checkM1B(lB(51, 48, 52.99, 52, 'BULL'))).toBe(false));
  });

  // ── 5. Gate S1 exhaustivo ────────────────────────────────────────────────

  describe('Gate S1 — todos los valores posibles', () => {
    it('SHORT + S1=BEAR → pasa', () =>
      expect(checkM1B(sB(54, 57, 51, 48, 'BEAR'))).toBe(true));

    it('SHORT + S1=NEUTRAL → rechaza (cambio vs versión anterior)', () =>
      expect(checkM1B(sB(54, 57, 51, 48, 'NEUTRAL'))).toBe(false));

    it('SHORT + S1=BULL → rechaza', () =>
      expect(checkM1B(sB(54, 57, 51, 48, 'BULL'))).toBe(false));

    it('LONG + S1=BULL → pasa', () =>
      expect(checkM1B(lB(46, 43, 49, 52, 'BULL'))).toBe(true));

    it('LONG + S1=NEUTRAL → rechaza (cambio vs versión anterior)', () =>
      expect(checkM1B(lB(46, 43, 49, 52, 'NEUTRAL'))).toBe(false));

    it('LONG + S1=BEAR → rechaza', () =>
      expect(checkM1B(lB(46, 43, 49, 52, 'BEAR'))).toBe(false));
  });

  // ── 6. Barrido paramétrico ───────────────────────────────────────────────

  describe('Barrido — zona B SHORT [52, 59.9] con gates OK', () => {
    const peaks = [52, 53, 54, 55, 56, 57, 58, 59, 59.9];
    it.each(peaks)(
      'prevRsi=%f → true',
      (p) => expect(checkM1B(sB(p - 2, p, p - 6, 48, 'BEAR'))).toBe(true),
    );
  });

  describe('Barrido — zona B LONG (40.1, 48] con gates OK', () => {
    const peaks = [40.1, 41, 42, 43, 44, 45, 46, 47, 48];
    it.each(peaks)(
      'prevRsi=%f → true',
      (p) => expect(checkM1B(lB(p + 2, p, p + 6, 52, 'BULL'))).toBe(true),
    );
  });

  describe('Barrido — gate rsi1h SHORT cerrado (> 50)', () => {
    const rsi1hValues = [50.1, 51, 55, 60, 70, 80];
    it.each(rsi1hValues)(
      'rsi1h=%f → false',
      (rsi1h) => expect(checkM1B(sB(54, 57, 51, rsi1h, 'BEAR'))).toBe(false),
    );
  });

  describe('Barrido — gate rsi1h LONG cerrado (< 50)', () => {
    const rsi1hValues = [49.9, 49, 45, 40, 30];
    it.each(rsi1hValues)(
      'rsi1h=%f → false',
      (rsi1h) => expect(checkM1B(lB(46, 43, 49, rsi1h, 'BULL'))).toBe(false),
    );
  });

  describe('Barrido — drops bajo umbral rechazan siempre', () => {
    const drops = [4.99, 4.5, 4.0, 3.0, 1.0, 0.1];
    it.each(drops)(
      'drop=%f SHORT → false',
      (d) => expect(checkM1B(sB(49, 52, 52 - d, 48, 'BEAR'))).toBe(false),
    );
    it.each(drops)(
      'drop=%f LONG → false',
      (d) => expect(checkM1B(lB(51, 48, 48 + d, 52, 'BULL'))).toBe(false),
    );
  });
});
