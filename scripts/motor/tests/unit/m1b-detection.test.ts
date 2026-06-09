/**
 * tests/unit/m1b-detection.test.ts
 *
 * Cobertura de checkM1B: pico RSI15m [55,60) (SHORT) / (40,45] (LONG)
 * con gate rsi1h y gate S1.
 *
 *   1. Camino feliz SHORT
 *   2. Camino feliz LONG
 *   3. Guards individuales SHORT — cada condición rota por separado
 *   4. Guards individuales LONG
 *   5. Gate S1 exhaustivo — los tres valores posibles para cada dirección
 *   6. Barrido paramétrico — zona B completa, gate rsi1h, drops bajo umbral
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

describe('checkM1B', () => {
  // ── 1. Camino feliz SHORT ────────────────────────────────────────────────

  describe('SHORT — camino feliz', () => {
    it('pico exacto 55 (borde inferior zona B)', () =>
      expect(checkM1B(sB(53, 55, 50, 50, 'BEAR'))).toBe(true));

    it('pico 57 (centro zona B)', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'BEAR'))).toBe(true));

    it('pico 59.9 (borde superior zona B)', () =>
      expect(checkM1B(sB(57, 59.9, 54, 50, 'BEAR'))).toBe(true));

    it('S1=NEUTRAL aceptado (backtest WR 72.2% vs baseline 71.8%)', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'NEUTRAL'))).toBe(true));

    it('rsi1h = 55 exacto pasa gate (≤55)', () =>
      expect(checkM1B(sB(54, 57, 51, 55, 'BEAR'))).toBe(true));

    it('rsi1h muy bajo (35), gate holgado', () =>
      expect(checkM1B(sB(54, 57, 51, 35, 'BEAR'))).toBe(true));

    it('drop grande 9pp, pico 57 (caso real SOLUSDT)', () =>
      expect(checkM1B(sB(48, 55, 46, 50, 'BEAR'))).toBe(true));
  });

  // ── 2. Camino feliz LONG ─────────────────────────────────────────────────

  describe('LONG — camino feliz', () => {
    it('pico exacto 45 (borde superior zona B)', () =>
      expect(checkM1B(lB(47, 45, 50, 50, 'BULL'))).toBe(true));

    it('pico 43 (centro zona B)', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'BULL'))).toBe(true));

    it('pico 40.1 (borde inferior zona B)', () =>
      expect(checkM1B(lB(43, 40.1, 46, 50, 'BULL'))).toBe(true));

    it('S1=NEUTRAL aceptado para LONG (backtest WR 72.8%)', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'NEUTRAL'))).toBe(true));

    it('rsi1h = 45 exacto pasa gate (≥45)', () =>
      expect(checkM1B(lB(46, 43, 49, 45, 'BULL'))).toBe(true));

    it('rsi1h muy alto (65), gate holgado', () =>
      expect(checkM1B(lB(46, 43, 49, 65, 'BULL'))).toBe(true));

    it('rebote grande 11pp, pico 43 (caso real SOLUSDT)', () =>
      expect(checkM1B(lB(46, 43, 54, 50, 'BULL'))).toBe(true));
  });

  // ── 3. Guards individuales SHORT ─────────────────────────────────────────

  describe('SHORT — guards individuales', () => {
    it('falla: pico ≥ 60 — es M1-A, B lo rechaza explícitamente', () =>
      expect(checkM1B(sB(58, 60, 55, 50, 'BEAR'))).toBe(false));

    it('falla: pico = 60 exacto — pertenece a A', () =>
      expect(checkM1B(sB(58, 60, 55, 50, 'BEAR'))).toBe(false));

    it('falla: pico = 60.1 — pertenece a A', () =>
      expect(checkM1B(sB(58, 60.1, 55, 50, 'BEAR'))).toBe(false));

    it('falla: pico < 55 (bajo zona B)', () =>
      expect(checkM1B(sB(52, 54, 49, 50, 'BEAR'))).toBe(false));

    it('falla: pico = 54.9 (borde inferior zona B)', () =>
      expect(checkM1B(sB(52, 54.9, 49, 50, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 55.1 (gate rsi1h falla por 0.1)', () =>
      expect(checkM1B(sB(54, 57, 51, 55.1, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 60', () =>
      expect(checkM1B(sB(54, 57, 51, 60, 'BEAR'))).toBe(false));

    it('falla: rsi1h = 80 (sobrecompra en 1h — momentum alcista fuerte)', () =>
      expect(checkM1B(sB(54, 57, 51, 80, 'BEAR'))).toBe(false));

    it('falla: S1=BULL para SHORT', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'BULL'))).toBe(false));

    it('falla: prevRsi < prevPrevRsi (ya estaba bajando, no es pico)', () =>
      expect(checkM1B(sB(60, 57, 51, 50, 'BEAR'))).toBe(false));

    it('falla: prevRsi == prevPrevRsi (meseta)', () =>
      expect(checkM1B(sB(57, 57, 51, 50, 'BEAR'))).toBe(false));

    it('falla: currentRsi > prevRsi (RSI sigue subiendo, no confirmó)', () =>
      expect(checkM1B(sB(54, 57, 58, 50, 'BEAR'))).toBe(false));

    it('falla: drop = 4.99pp', () =>
      expect(checkM1B(sB(54, 57, 52.01, 50, 'BEAR'))).toBe(false));

    it('pasa: drop = 5.00pp (borde exacto)', () =>
      expect(checkM1B(sB(54, 57, 52, 50, 'BEAR'))).toBe(true));
  });

  // ── 4. Guards individuales LONG ──────────────────────────────────────────

  describe('LONG — guards individuales', () => {
    it('falla: pico ≤ 40 — es M1-A', () =>
      expect(checkM1B(lB(42, 40, 46, 50, 'BULL'))).toBe(false));

    it('falla: pico = 40 exacto — pertenece a A', () =>
      expect(checkM1B(lB(42, 40, 46, 50, 'BULL'))).toBe(false));

    it('falla: pico > 45 (sobre zona B)', () =>
      expect(checkM1B(lB(48, 46, 52, 50, 'BULL'))).toBe(false));

    it('falla: pico = 45.1 (borde superior zona B)', () =>
      expect(checkM1B(lB(48, 45.1, 51, 50, 'BULL'))).toBe(false));

    it('falla: rsi1h = 44.9 (gate rsi1h falla por 0.1)', () =>
      expect(checkM1B(lB(46, 43, 49, 44.9, 'BULL'))).toBe(false));

    it('falla: rsi1h = 40 (sobreventa en 1h — momentum bajista fuerte)', () =>
      expect(checkM1B(lB(46, 43, 49, 40, 'BULL'))).toBe(false));

    it('falla: S1=BEAR para LONG', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'BEAR'))).toBe(false));

    it('falla: prevRsi > prevPrevRsi (venía subiendo, no es mínimo)', () =>
      expect(checkM1B(lB(40, 43, 49, 50, 'BULL'))).toBe(false));

    it('falla: currentRsi < prevRsi (RSI sigue bajando)', () =>
      expect(checkM1B(lB(46, 43, 42, 50, 'BULL'))).toBe(false));

    it('falla: drop = 4.99pp', () =>
      expect(checkM1B(lB(46, 43, 47.99, 50, 'BULL'))).toBe(false));

    it('pasa: drop = 5.00pp (borde exacto)', () =>
      expect(checkM1B(lB(46, 43, 48, 50, 'BULL'))).toBe(true));
  });

  // ── 5. Gate S1 exhaustivo ────────────────────────────────────────────────

  describe('Gate S1 — todos los valores posibles', () => {
    it('SHORT + S1=BEAR → pasa', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'BEAR'))).toBe(true));

    it('SHORT + S1=NEUTRAL → pasa', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'NEUTRAL'))).toBe(true));

    it('SHORT + S1=BULL → rechaza', () =>
      expect(checkM1B(sB(54, 57, 51, 50, 'BULL'))).toBe(false));

    it('LONG + S1=BULL → pasa', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'BULL'))).toBe(true));

    it('LONG + S1=NEUTRAL → pasa', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'NEUTRAL'))).toBe(true));

    it('LONG + S1=BEAR → rechaza', () =>
      expect(checkM1B(lB(46, 43, 49, 50, 'BEAR'))).toBe(false));
  });

  // ── 6. Barrido paramétrico ───────────────────────────────────────────────

  describe('Barrido — zona B SHORT [55, 59.9] con gates OK', () => {
    const peaks = [55, 55.5, 56, 57, 58, 59, 59.5, 59.9];
    it.each(peaks)(
      'prevRsi=%f → true',
      (p) => expect(checkM1B(sB(p - 2, p, p - 6, 50, 'BEAR'))).toBe(true),
    );
  });

  describe('Barrido — zona B LONG (40.1, 45] con gates OK', () => {
    const peaks = [40.1, 40.5, 41, 42, 43, 44, 45];
    it.each(peaks)(
      'prevRsi=%f → true',
      (p) => expect(checkM1B(lB(p + 2, p, p + 6, 50, 'BULL'))).toBe(true),
    );
  });

  describe('Barrido — gate rsi1h SHORT cerrado (> 55)', () => {
    const rsi1hValues = [55.1, 56, 58, 60, 65, 70, 80];
    it.each(rsi1hValues)(
      'rsi1h=%f → false',
      (rsi1h) => expect(checkM1B(sB(54, 57, 51, rsi1h, 'BEAR'))).toBe(false),
    );
  });

  describe('Barrido — gate rsi1h LONG cerrado (< 45)', () => {
    const rsi1hValues = [44.9, 44, 40, 35, 20];
    it.each(rsi1hValues)(
      'rsi1h=%f → false',
      (rsi1h) => expect(checkM1B(lB(46, 43, 49, rsi1h, 'BULL'))).toBe(false),
    );
  });

  describe('Barrido — drops bajo umbral rechazan siempre', () => {
    const drops = [4.99, 4.5, 4.0, 3.0, 1.0];
    it.each(drops)(
      'drop=%f SHORT → false',
      (d) => expect(checkM1B(sB(54, 57, 57 - d, 50, 'BEAR'))).toBe(false),
    );
    it.each(drops)(
      'drop=%f LONG → false',
      (d) => expect(checkM1B(lB(46, 43, 43 + d, 50, 'BULL'))).toBe(false),
    );
  });
});
