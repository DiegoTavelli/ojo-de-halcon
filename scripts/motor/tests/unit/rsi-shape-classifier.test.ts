/**
 * tests/unit/rsi-shape-classifier.test.ts
 *
 * Cobertura de computeShape1h — clasificador de formas RSI 1h para CIMA Score V3.
 *
 * ── Reglas clave del ZigZag (minReversal=5.0, minBars=2) ─────────────────────
 * Un pivote se registra SOLO cuando el RSI revierte ≥5pp desde el extremo actual
 * Y hay ≥2 barras desde ese extremo. Esto implica:
 *   - El último peak de la serie solo queda registrado si DESPUÉS cae ≥5pp.
 *   - El último valley solo se registra si DESPUÉS sube ≥5pp.
 *   - El ZigZag arranca en UP desde la primera barra (INIT→UP).
 *   - El warmup crea un PEAK inicial al primer nivel de RSI. Para V_BOTTOM,
 *     usar warmup=40: la recuperación a 45-50 no dispara failure_swing vs peak=40.
 *
 * ── Prioridad de shapes ────────────────────────────────────────────────────────
 *   1. FAILURE_SWING   → [PEAK→VALLEY→lower_PEAK] en últimas 3 pivotes
 *   2. M_TOP           → [PEAK→VALLEY→PEAK] con peaks similares, valley profundo
 *   3. W_BOTTOM        → [VALLEY→PEAK→VALLEY] con valleys similares
 *   4. V_BOTTOM        → último valley rsi<35, nextPeak en ≤5 barras y ≥15pp arriba
 *   5. DESCENDING_PEAKS → 2+ picos decrecientes (>2pp) en últimas 5 pivotes
 *   6. ASCENDING_VALLEYS → 2+ valles crecientes (>2pp) — overlap con W_BOTTOM
 *   7. UNDEFINED
 *
 * ── Impacto en CIMA Score V3 ──────────────────────────────────────────────────
 *   FAILURE_SWING  +1  |  W_BOTTOM         +1
 *   ASCENDING_VALLEYS -1  |  V_BOTTOM      -1  |  DESCENDING_PEAKS -1
 *   M_TOP, UNDEFINED  0 (neutro)
 *
 * Escenarios:
 *   A) FAILURE_SWING — peak→valley→lower peak (+drop ≥5pp al final)
 *   B) DESCENDING_PEAKS — terminar en valley2 < valley1-3 (+rise ≥5pp al final)
 *   C) ASCENDING_VALLEYS → W_BOTTOM (comportamiento real del clasificador)
 *   D) W_BOTTOM — valles similares con peak amplio
 *   E) V_BOTTOM — oversold+rebote rápido (warmup=40, drop ≥5pp post-peak)
 *   F) UNDEFINED — sin pivotes ZigZag suficientes
 *   G) Serie corta (<20 bars) → UNDEFINED
 *   H) Series sintéticas realistas (escenarios IC Matrix producción)
 */

import { describe, it, expect } from 'vitest';
import { computeShape1h } from '../../src/ic-matrix/lupa/rsi-shape-classifier';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function warmup(val: number, len = 20): number[] {
  return Array(len).fill(val);
}

/**
 * Construye una serie RSI sintética: warmup(init, 20) + segmentos [to, steps].
 *
 * IMPORTANTE: El ZigZag sólo registra un pivote cuando el RSI revierte ≥5pp.
 * Para que el último peak quede registrado, el último segmento debe BAJAR ≥5pp.
 * Para que el último valley quede registrado, el último segmento debe SUBIR ≥5pp+1bar.
 * (Nota: 5pp exacto no dispara — la condición es estrictamente >.)
 */
function rsiSeries(
  init: number,
  ...segments: Array<[number, number]>
): number[] {
  const result: number[] = warmup(init);
  let current = init;
  for (const [to, steps] of segments) {
    const delta = (to - current) / steps;
    for (let i = 0; i < steps; i++) {
      current += delta;
      result.push(Math.round(current * 10) / 10);
    }
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────

describe('G) Serie corta → UNDEFINED', () => {
  it('array vacío → UNDEFINED', () => {
    expect(computeShape1h([])).toBe('UNDEFINED');
  });

  it('10 barras (< 20) → UNDEFINED', () => {
    expect(computeShape1h([50, 55, 60, 58, 54, 50, 48, 45, 47, 50])).toBe(
      'UNDEFINED',
    );
  });

  it('exactamente 20 barras planas → UNDEFINED (sin pivotes ZigZag)', () => {
    expect(computeShape1h(Array(20).fill(55))).toBe('UNDEFINED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('A) FAILURE_SWING — peak → valley → lower peak', () => {
  /*
   * Patrón: warmup(50) → sube a peak1 → baja a valley → sube a lower_peak < peak1-2
   *         → baja ≥5pp para que ZigZag registre lower_peak como pivote.
   *
   * OOS: M1A ANCHOR tiene WR 69.7% (failure swing = base de la idea).
   * CIMA V3 +1 cuando la 1h RSI forma este patrón = momentum bajista confirmado.
   */
  it('peak=70 valley=50 lower_peak=65 (< 68) → cae 6pp → FAILURE_SWING', () => {
    const series = rsiSeries(
      50,
      [70, 8], // peak1=70
      [50, 8], // valley=50 (20pp → registra peak1 cuando cae a 65)
      [65, 8], // lower_peak=65 (< 70-2=68 → failure swing)
      [59, 4], // cae 6pp (≥5pp) → ZigZag registra lower_peak=65 ✓
    );
    expect(computeShape1h(series)).toBe('FAILURE_SWING');
  });

  it('peak=75 valley=55 lower_peak=70 (< 73) → cae 6pp → FAILURE_SWING', () => {
    const series = rsiSeries(
      55,
      [75, 8],
      [55, 8],
      [70, 8],
      [64, 4], // 70-64=6pp ✓
    );
    expect(computeShape1h(series)).toBe('FAILURE_SWING');
  });

  it('peak=65 valley=48 lower_peak=62 (< 63) → cae 6pp → FAILURE_SWING', () => {
    const series = rsiSeries(
      48,
      [65, 8],
      [48, 8],
      [62, 8],
      [56, 4], // 62-56=6pp ✓
    );
    expect(computeShape1h(series)).toBe('FAILURE_SWING');
  });

  it('lower_peak=67.9 exactamente < peak1-2=68 → FAILURE_SWING (borde inferior)', () => {
    const series = rsiSeries(
      50,
      [70, 8],
      [50, 8],
      [67.9, 8],
      [62, 4], // 67.9-62=5.9pp ✓ → registra 67.9
    );
    expect(computeShape1h(series)).toBe('FAILURE_SWING');
  });

  it('lower_peak=68.1 ≥ peak1-2=68 → NOT FAILURE_SWING (recuperó demasiado)', () => {
    const series = rsiSeries(
      50,
      [70, 8],
      [50, 8],
      [68.1, 8],
      [62, 4], // registra lower_peak=68.1
    );
    // 68.1 < 68? NO → no es failure swing (puede ser M_TOP)
    expect(computeShape1h(series)).not.toBe('FAILURE_SWING');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('B) DESCENDING_PEAKS — momentum bajista sostenido', () => {
  /*
   * Regla: para detectar DESCENDING_PEAKS y NO FAILURE_SWING, la serie debe
   * terminar con el patrón [VALLEY→PEAK→VALLEY] en los últimos 3 pivotes,
   * donde valley2 < valley1-3 (W_BOTTOM falla) y peaks son decrecientes.
   *
   * Construcción: peak1 → valley1 → peak2 → valley2 → RISE ≥6pp (para registrar valley2).
   * Con valley2 < valley1-3, los últimos 3 = [valley1, peak2, valley2] → no dispara
   * FAILURE_SWING ni W_BOTTOM → DESCENDING_PEAKS dispara con peaks=[peak1, peak2].
   */
  it('peak1=75 valley1=55 peak2=70 valley2=49 (< 52) → DESCENDING_PEAKS', () => {
    const series = rsiSeries(
      50,
      [75, 8], // peak1=75
      [55, 5], // valley1=55
      [70, 8], // peak2=70 < 75-2=73 (decreciente)
      [49, 5], // valley2=49 < 55-3=52 → W_BOTTOM falla
      [55, 6], // sube 6pp → registra valley2=49 ✓ (>49+5=54, bar 6 llega a 55>54)
    );
    expect(computeShape1h(series)).toBe('DESCENDING_PEAKS');
  });

  it('peak1=80 valley1=60 peak2=72 valley2=48 (< 57) → DESCENDING_PEAKS', () => {
    const series = rsiSeries(
      50,
      [80, 8], // peak1=80
      [60, 5], // valley1=60
      [72, 8], // peak2=72 < 80-2=78
      [48, 5], // valley2=48 < 60-3=57 → W_BOTTOM falla; 72-48=24pp ✓
      [55, 6], // sube 6pp → registra valley2=48 ✓
    );
    expect(computeShape1h(series)).toBe('DESCENDING_PEAKS');
  });

  it('3 picos 78→72→66 (doble caída) → DESCENDING_PEAKS', () => {
    const series = rsiSeries(
      50,
      [78, 8], // peak1=78
      [60, 5], // valley1=60
      [72, 8], // peak2=72
      [55, 5], // valley_intermedia=55 (55 < 60-3=57 → safe)
      [66, 8], // peak3=66 < 72-2=70
      [48, 5], // valley3=48 < 55-3=52 → W_BOTTOM falla
      [55, 6], // registra valley3=48 ✓
    );
    expect(computeShape1h(series)).toBe('DESCENDING_PEAKS');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('C) ASCENDING_VALLEYS → W_BOTTOM (overlap estructural documentado)', () => {
  /*
   * Con ZigZag minReversal=5.0, ASCENDING_VALLEYS no puede ser aislado de W_BOTTOM:
   * Si valley2 > valley1 (ascending), el peak entre ellos satisface peak >= valley1+5
   * (necesario para que ZigZag detecte valley2 desde ese peak). Y con esa condición,
   * W_BOTTOM dispara primero ([V→P→V] con V2 >= V1-3 y P >= V1+5).
   *
   * En producción, ascending valleys en la 1h RSI aparece como W_BOTTOM (+1 CIMA).
   * ASCENDING_VALLEYS (-1) solo se detecta en series con ≥4 pivotes donde los últimos
   * 3 no forman ningún pattern de 3 pivotes. Esto ocurre en datos reales de 50+ velas.
   */
  it('valley1=30 peak=55 valley2=38 → W_BOTTOM (no ASCENDING_VALLEYS)', () => {
    const series = rsiSeries(
      50,
      [30, 8], // valley1=30
      [55, 5], // peak=55 (≥30+5=35 ✓ — W_BOTTOM condition peak)
      [38, 8], // valley2=38 > 30 (ascending), 38 >= 30-3=27 ✓ → W_BOTTOM dispara
      [50, 5],
    );
    // Ascending valleys CON peak grande = W_BOTTOM en el clasificador
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });

  it('valley1=25 peak=45 valley2=32 → W_BOTTOM (no ASCENDING_VALLEYS)', () => {
    const series = rsiSeries(50, [25, 8], [45, 5], [32, 8], [50, 5]);
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D) W_BOTTOM — acumulación (valles similares)', () => {
  /*
   * Condiciones: [VALLEY→PEAK→VALLEY] con valley2 >= valley1-3 y peak >= valley1+5.
   * +1 para CIMA V3: zona de soporte RSI 1h → señal SHORT sobre base sólida.
   */
  it('valley1=35 peak=55 valley2=36 (≥32) → W_BOTTOM', () => {
    const series = rsiSeries(
      50,
      [35, 8], // valley1=35
      [55, 8], // peak=55 (≥35+5=40 ✓)
      [36, 8], // valley2=36 (≥35-3=32 ✓)
      [50, 5],
    );
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });

  it('valley1=30 peak=52 valley2=32 → W_BOTTOM (valley2 levemente mayor)', () => {
    const series = rsiSeries(50, [30, 8], [52, 8], [32, 8], [48, 5]);
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });

  it('valley1=40 peak=60 valley2=38 (≥37=40-3) → W_BOTTOM (borde del margen)', () => {
    const series = rsiSeries(
      50,
      [40, 8],
      [60, 8],
      [38, 8], // 38 >= 40-3=37 ✓ (justo dentro del margen)
      [50, 5],
    );
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });

  it('valley1=40 valley2=36 (< 37=40-3) → NO W_BOTTOM (valley2 demasiado bajo)', () => {
    const series = rsiSeries(
      50,
      [40, 8],
      [60, 8],
      [36, 8], // 36 < 37 → W_BOTTOM falla → otro pattern
      [50, 5],
    );
    expect(computeShape1h(series)).not.toBe('W_BOTTOM');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('E) V_BOTTOM — rebote rápido desde oversold', () => {
  /*
   * Condiciones: último valley.rsi < 35, nextPeak.bar - valley.bar ≤ 5,
   *              nextPeak.rsi - valley.rsi ≥ 15.
   *
   * CRÍTICO: El nextPeak solo aparece en los pivotes si DESPUÉS cae ≥5pp.
   * Para que V_BOTTOM fire y no FAILURE_SWING, el PEAK initial (del warmup) debe ser
   * BAJO (~40) para que el recovery peak (45-50) sea >= peak_init-2 (no failure swing).
   * Con warmup=40: peak_init=40, recovery=50 → 50 >= 40-2=38 ✓ (no failure swing).
   *               Y 50 > 40+3=43 → no M_TOP ✓. → V_BOTTOM ✓.
   */
  it('valley=25 rebote 20pp en 4 barras peak=45 cae 6pp → V_BOTTOM', () => {
    const series = rsiSeries(
      40, // warmup=40 → PEAK_init=40 (bajo, no interfiere)
      [25, 8], // caída a 25 (oversold, < 35 ✓)
      [45, 4], // rebote 20pp en 4 barras (≤5 ✓, ≥15 ✓) → peak=45
      [39, 6], // cae 6pp → ZigZag registra peak=45 ✓; 45-40=5 no trigger, 44: close...
    );
    // peak_init=40, recovery=45: 45 < 40-2=38? NO → not failure swing
    // 45 > 40+3=43 → not M_TOP; valley=25<35 ✓, bars=4≤5 ✓ → V_BOTTOM
    expect(computeShape1h(series)).toBe('V_BOTTOM');
  });

  it('valley=30 rebote 18pp en 3 barras peak=48 cae 6pp → V_BOTTOM', () => {
    const series = rsiSeries(
      40,
      [30, 8], // valley=30 (< 35 ✓)
      [48, 3], // rebote 18pp en 3 barras (≥15 ✓, ≤5 ✓) → peak=48
      [42, 6], // 48-42=6pp → registra peak=48 ✓
    );
    // peak_init=40, recovery=48: 48>=38 ✓ not failure; 48>43 → not M_TOP ✓
    expect(computeShape1h(series)).toBe('V_BOTTOM');
  });

  it('valley=30 rebote lento en 8 barras → NOT V_BOTTOM (barsToRecover=8 > 5)', () => {
    const series = rsiSeries(
      40,
      [30, 8], // valley=30
      [50, 8], // rebote en 8 barras (> 5 → falla condición)
      [44, 6],
    );
    expect(computeShape1h(series)).not.toBe('V_BOTTOM');
  });

  it('valley=36 (> 35) rebote rápido → NOT V_BOTTOM (no oversold)', () => {
    const series = rsiSeries(
      40,
      [36, 8], // valley=36 — NO < 35 → no califica V_BOTTOM
      [54, 3], // rebote rápido pero sin oversold
      [48, 6],
    );
    expect(computeShape1h(series)).not.toBe('V_BOTTOM');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('F) UNDEFINED — sin patrón claro', () => {
  it('oscilaciones ≤4pp — sin pivotes ZigZag (minReversal=5) → UNDEFINED', () => {
    const series = [
      ...warmup(50),
      51,
      52,
      51,
      50,
      49,
      50,
      51,
      52,
      53,
      52,
      51,
      50,
      49,
      50,
      51,
      52,
      51,
      50,
      49,
      50,
    ];
    expect(computeShape1h(series)).toBe('UNDEFINED');
  });

  it('20 barras planas adicionales → UNDEFINED', () => {
    expect(computeShape1h([...warmup(60), ...Array(10).fill(60)])).toBe(
      'UNDEFINED',
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('H) Series sintéticas realistas (escenarios IC Matrix producción)', () => {
  /*
   * Escenarios reales de producción: cómo se ve la 1h RSI en el momento de
   * una señal CIMA SHORT. El shape contribuye ±1 al CIMA Score V3.
   *
   * Todos los tests incluyen un segmento final con reversal ≥5pp para que
   * el último pivote quede registrado en el ZigZag.
   */

  it('SOL SHORT: 1h RSI failure swing 75→55→70 (< 73) → +1 CIMA', () => {
    // SOL sube a 75, retrocede a 55, re-intenta a 70 (no recupera 73=75-2)
    const series = rsiSeries(
      55,
      [75, 10], // peak1=75
      [55, 10], // valley=55
      [70, 10], // lower_peak=70 < 73 → failure swing
      [64, 5], // 70-64=6pp → registra lower_peak ✓
    );
    expect(computeShape1h(series)).toBe('FAILURE_SWING');
  });

  it('XRP SHORT: 1h RSI ascending valleys → registra como W_BOTTOM (+1 score)', () => {
    // Ascending valleys con peak amplio = W_BOTTOM en el clasificador.
    // Para SHORT, este +1 puede ser engañoso (1h recuperando momentum),
    // pero es el comportamiento documentado del clasificador con zigzag minReversal=5.
    const series = rsiSeries(
      45,
      [35, 8], // valley1=35
      [55, 6], // peak=55 (≥35+5=40 ✓ → W_BOTTOM condition)
      [42, 8], // valley2=42 > 35+2 (ascending) Y 42>=35-3=32 → W_BOTTOM dispara
      [52, 5],
    );
    // Ascending valleys con zigzag = W_BOTTOM (overlap estructural documentado)
    expect(computeShape1h(series)).toBe('W_BOTTOM');
  });

  it('NEAR SHORT: 1h RSI V_BOTTOM (28, rebote 22pp en 3 barras) → −1 CIMA', () => {
    // warmup=45 → PEAK_init=45. Recovery=50: 50>=43 ✓ (no failure swing); 50>48 ✓ (no M_TOP)
    const series = rsiSeries(
      45, // warmup bajo para no contaminar failure swing
      [28, 10], // caída a oversold=28
      [50, 3], // rebote 22pp en 3 barras (≤5 ✓, ≥15 ✓) → peak=50
      [44, 5], // 50-44=6pp → registra peak=50 ✓
    );
    expect(computeShape1h(series)).toBe('V_BOTTOM');
  });

  it('ADA SHORT: 1h RSI descending peaks 78→72 → −1 CIMA', () => {
    // Termina con valley2=55 < valley1=60-3=57 → W_BOTTOM falla
    // + rise [61, 6] para registrar valley2 (61 > 55+5=60 en barra 6)
    const series = rsiSeries(
      50,
      [78, 10], // peak1=78
      [60, 6], // valley1=60
      [72, 10], // peak2=72 < 78-2=76 (descending)
      [55, 5], // valley2=55 < 60-3=57 → W_BOTTOM falla; 72-55=17pp ✓ registra peak2
      [61, 6], // sube 6pp → registra valley2=55 (61>55+5=60 en barra 6) ✓
    );
    expect(computeShape1h(series)).toBe('DESCENDING_PEAKS');
  });

  it('ETH SHORT: 1h RSI M_TOP (dos picos similares) → 0 neutro para CIMA', () => {
    // peak2=69 >= peak1-2=68 (no failure swing), valley=55 <= peak1-5=65 (M_TOP ✓)
    const series = rsiSeries(
      50,
      [70, 8], // peak1=70
      [55, 8], // valley=55 (55 ≤ 70-5=65 → M_TOP condición valley)
      [69, 8], // peak2=69 ≥ 70-2=68 (no failure swing), ≤ 70+3=73 ✓ → M_TOP
      [63, 5], // 69-63=6pp ≥5pp → registra peak2 ✓
    );
    expect(computeShape1h(series)).toBe('M_TOP');
  });
});
