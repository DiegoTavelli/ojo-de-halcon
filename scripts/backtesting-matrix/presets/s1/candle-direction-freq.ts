/**
 * presets/s1/candle-direction-freq.ts
 *
 * Candle Direction Frequency (CDF) — frecuencia de velas en cada dirección.
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Qué mide:
 *   En las últimas N barras 4h, ¿qué proporción cerró en dirección alcista (close > open)?
 *   < 30% → mercado bajista dominante (7+ de 10 velas fueron bearish)
 *   > 70% → mercado alcista dominante
 *   30-70% → mixto, sin señal clara
 *
 * Por qué es ortogonal a MRM y PPP:
 *   MRM mide RETORNO de nivel a nivel (punto A al punto B).
 *   PPP mide POSICIÓN en el rango HIGH-LOW.
 *   CDF mide FRECUENCIA de velas — cada vela pesa igual sin importar magnitud.
 *   Un activo puede tener muchas velas verdes pequeñas (bullFreq alto) con retorno
 *   total modesto, o pocas velas enormes (MRM alto) con bullFreq bajo.
 *   Las tres dimensiones son genuinamente independientes.
 *
 * Adicionalmente: body ratio y shadow analysis para capturar convicción por vela.
 *
 * Campos requeridos de BarContext4h:
 *   ctx.ts, ctx.o, ctx.c, ctx.h, ctx.l
 */

import type { BarContext4h } from '../../framework/data/context-builder';

const SLOT_4H = 4 * 60 * 60 * 1000;

export interface CdfResult {
  bullFreq10: number | null;  // % velas alcistas en últimas 10 barras (0-100)
  bullFreq20: number | null;  // % velas alcistas en últimas 20 barras
  avgBodyRatio: number | null; // tamaño promedio del cuerpo / rango total (convicción)
  bearBodyDom:  number | null; // % de velas bajistas cuyo cuerpo > 50% del rango (convicción bajista)
  valid: boolean;
}

function isBullish(bar: BarContext4h): boolean {
  return bar.c >= bar.o;
}

function bodyRatio(bar: BarContext4h): number {
  const range = bar.h - bar.l;
  if (range === 0) return 0;
  return Math.abs(bar.c - bar.o) / range;
}

/**
 * Calcula CDF para un contexto 4h dado.
 *
 * @param map4h - mapa de contextos 4h (framework)
 * @param ctx   - BarContext4h de la vela CERRADA anterior a la señal
 */
export function calcCdf(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
): CdfResult {
  const bars20: BarContext4h[] = [];

  // Recolectar las últimas 20 barras (sin incluir la barra actual)
  for (let i = 1; i <= 20; i++) {
    const prev = map4h.get(ctx.ts - i * SLOT_4H);
    if (!prev) break;
    bars20.push(prev);
  }

  if (bars20.length < 8) {
    return { bullFreq10: null, bullFreq20: null, avgBodyRatio: null, bearBodyDom: null, valid: false };
  }

  const bars10 = bars20.slice(0, Math.min(10, bars20.length));

  const bullCount10 = bars10.filter(isBullish).length;
  const bullCount20 = bars20.filter(isBullish).length;

  const bullFreq10 = bars10.length >= 8 ? (bullCount10 / bars10.length) * 100 : null;
  const bullFreq20 = bars20.length >= 15 ? (bullCount20 / bars20.length) * 100 : null;

  // Promedio del body ratio — mide si las velas tienen convicción (cuerpo grande) o no
  const avgBodyRatio = bars10.reduce((sum, b) => sum + bodyRatio(b), 0) / bars10.length;

  // % de velas bajistas con cuerpo dominante (> 50% del rango)
  const bearBars = bars10.filter(b => !isBullish(b));
  const bearBodyDom = bearBars.length === 0
    ? 0
    : (bearBars.filter(b => bodyRatio(b) > 0.5).length / bearBars.length) * 100;

  return {
    bullFreq10,
    bullFreq20,
    avgBodyRatio,
    bearBodyDom,
    valid: bullFreq10 !== null,
  };
}

/**
 * Bucket de frecuencia para tablas de backtesting.
 */
export type FreqBucket = 'BEAR_DOM' | 'BEAR_LEAN' | 'MIXED' | 'BULL_LEAN' | 'BULL_DOM';

export function freqBucket(bullFreq: number | null): FreqBucket | null {
  if (bullFreq === null) return null;
  if (bullFreq < 30) return 'BEAR_DOM';
  if (bullFreq < 45) return 'BEAR_LEAN';
  if (bullFreq < 55) return 'MIXED';
  if (bullFreq < 70) return 'BULL_LEAN';
  return 'BULL_DOM';
}

/**
 * Voto de dirección basado en frecuencia.
 * SHORT favorable: bullFreq < 40 (mayoría de velas fueron bajistas)
 * LONG favorable:  bullFreq > 60 (mayoría de velas fueron alcistas)
 */
export function cdfVote(cdf: CdfResult, dir: 'SHORT' | 'LONG'): boolean | null {
  if (!cdf.valid || cdf.bullFreq10 === null) return null;
  if (dir === 'SHORT') return cdf.bullFreq10 < 40;
  return cdf.bullFreq10 > 60;
}
