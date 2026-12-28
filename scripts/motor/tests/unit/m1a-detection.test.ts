/**
 * tests/unit/m1a-detection.test.ts
 *
 * Cobertura de checkM1A: pico RSI15m ≥60 (SHORT) / ≤40 (LONG) con drop ≥5pp.
 *
 *   1. Camino feliz SHORT
 *   2. Camino feliz LONG
 *   3. Guards individuales SHORT — cada condición rota por separado
 *   4. Guards individuales LONG
 *   5. Barrido paramétrico — zona activa, zona inactiva, drops bajo umbral
 */

import { describe, it, expect } from 'vitest';
import {
  checkM1A,
  type M1Input,
} from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

const sA = (pp: number, p: number, c: number): M1Input => ({
  prevPrevRsi: pp,
  prevRsi: p,
  currentRsi: c,
  direction: 'SHORT',
});

const lA = (pp: number, p: number, c: number): M1Input => ({
  prevPrevRsi: pp,
  prevRsi: p,
  currentRsi: c,
  direction: 'LONG',
});

// ─────────────────────────────────────────────────────────────────────────────

describe('checkM1A', () => {
  // ── 1. Camino feliz SHORT ────────────────────────────────────────────────

  describe('SHORT — camino feliz', () => {
    it('pico exacto 60, drop exacto 5pp', () =>
      expect(checkM1A(sA(58, 60, 55))).toBe(true));

    it('pico holgado 72, drop 8pp (caso típico de mercado)', () =>
      expect(checkM1A(sA(68, 72, 64))).toBe(true));

    it('pico extremo 80, drop 20pp', () =>
      expect(checkM1A(sA(75, 80, 60))).toBe(true));

    it('pico 60.1 (justo sobre el umbral)', () =>
      expect(checkM1A(sA(58, 60.1, 55))).toBe(true));

    it('pico RSI 95 en asset muy volátil, drop 10pp', () =>
      expect(checkM1A(sA(88, 95, 85))).toBe(true));
  });

  // ── 2. Camino feliz LONG ─────────────────────────────────────────────────

  describe('LONG — camino feliz', () => {
    it('pico exacto 40, rebote exacto 5pp', () =>
      expect(checkM1A(lA(42, 40, 45))).toBe(true));

    it('pico 28, rebote 8pp (caso típico de mercado)', () =>
      expect(checkM1A(lA(33, 28, 36))).toBe(true));

    it('pico oversold extremo 15, rebote 10pp', () =>
      expect(checkM1A(lA(20, 15, 25))).toBe(true));

    it('pico 39.9 (justo bajo el umbral)', () =>
      expect(checkM1A(lA(42, 39.9, 45))).toBe(true));

    it('pico 12 (capitulación), rebote 15pp', () =>
      expect(checkM1A(lA(15, 12, 27))).toBe(true));
  });

  // ── 3. Guards individuales SHORT ─────────────────────────────────────────

  describe('SHORT — guards individuales', () => {
    it('falla: prevRsi < 60 (zona B, no A)', () =>
      expect(checkM1A(sA(54, 58, 52))).toBe(false));

    it('falla: prevRsi = 59.9 (borde inferior zona B)', () =>
      expect(checkM1A(sA(57, 59.9, 54))).toBe(false));

    it('falla: prevRsi < prevPrevRsi (ya estaba bajando, pico fue antes de ventana)', () =>
      expect(checkM1A(sA(72, 62, 56))).toBe(false));

    it('falla: prevRsi == prevPrevRsi (meseta, no hay pico)', () =>
      expect(checkM1A(sA(62, 62, 56))).toBe(false));

    it('falla: currentRsi > prevRsi (RSI sigue subiendo, no confirmó caída)', () =>
      expect(checkM1A(sA(58, 62, 63))).toBe(false));

    it('falla: currentRsi == prevRsi (plano, sin drop)', () =>
      expect(checkM1A(sA(58, 62, 62))).toBe(false));

    it('falla: drop = 4.99pp (justo bajo el mínimo)', () =>
      expect(checkM1A(sA(58, 62, 57.01))).toBe(false));

    it('pasa: drop = 5.00pp (borde exacto)', () =>
      expect(checkM1A(sA(58, 62, 57))).toBe(true));

    it('pasa: drop = 5.01pp (sobre el borde)', () =>
      expect(checkM1A(sA(58, 62, 56.99))).toBe(true));
  });

  // ── 4. Guards individuales LONG ──────────────────────────────────────────

  describe('LONG — guards individuales', () => {
    it('falla: prevRsi > 40 (zona B, no A)', () =>
      expect(checkM1A(lA(45, 43, 49))).toBe(false));

    it('falla: prevRsi = 40.1 (borde superior zona B)', () =>
      expect(checkM1A(lA(43, 40.1, 46))).toBe(false));

    it('falla: prevRsi > prevPrevRsi (venía subiendo, no es mínimo)', () =>
      expect(checkM1A(lA(28, 35, 41))).toBe(false));

    it('falla: prevRsi == prevPrevRsi (meseta)', () =>
      expect(checkM1A(lA(38, 38, 44))).toBe(false));

    it('falla: currentRsi < prevRsi (RSI sigue bajando, no confirmó rebote)', () =>
      expect(checkM1A(lA(42, 38, 37))).toBe(false));

    it('falla: currentRsi == prevRsi (plano)', () =>
      expect(checkM1A(lA(42, 38, 38))).toBe(false));

    it('falla: drop = 4.99pp', () =>
      expect(checkM1A(lA(42, 38, 42.99))).toBe(false));

    it('pasa: drop = 5.00pp', () =>
      expect(checkM1A(lA(42, 38, 43))).toBe(true));
  });

  // ── 5. Barrido paramétrico ───────────────────────────────────────────────

  describe('Barrido — zona activa SHORT [60, 90]', () => {
    const peaks = [60, 62, 65, 70, 75, 80, 85, 90];
    it.each(peaks)('prevRsi=%f → siempre true', (p) =>
      expect(checkM1A(sA(p - 2, p, p - 6))).toBe(true),
    );
  });

  describe('Barrido — zona inactiva SHORT (< 60)', () => {
    const peaks = [30, 40, 50, 54, 59, 59.9];
    it.each(peaks)('prevRsi=%f → siempre false', (p) =>
      expect(checkM1A(sA(p - 2, p, p - 6))).toBe(false),
    );
  });

  describe('Barrido — zona activa LONG [10, 40]', () => {
    const peaks = [10, 15, 20, 28, 35, 40];
    it.each(peaks)('prevRsi=%f → siempre true', (p) =>
      expect(checkM1A(lA(p + 2, p, p + 6))).toBe(true),
    );
  });

  describe('Barrido — drops bajo umbral (< 5pp) rechazan siempre', () => {
    const drops = [4.99, 4.5, 4.0, 3.0, 1.0];
    it.each(drops)('drop=%f → SHORT false', (d) =>
      expect(checkM1A(sA(60, 65, 65 - d))).toBe(false),
    );
    it.each(drops)('drop=%f → LONG false', (d) =>
      expect(checkM1A(lA(40, 35, 35 + d))).toBe(false),
    );
  });
});
