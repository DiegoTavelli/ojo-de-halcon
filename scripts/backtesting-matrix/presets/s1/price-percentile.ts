/**
 * presets/s1/price-percentile.ts
 *
 * Price Percentile Position (PPP) — posición del precio en el rango histórico.
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Fundamento teórico:
 *   Williams %R generalizado: ¿dónde está el cierre actual respecto al rango
 *   de N barras anteriores? A diferencia de Williams %R clásico (solo una ventana),
 *   aquí usamos múltiples ventanas simultáneamente para capturar contexto
 *   a distintas escalas.
 *
 *   Referencia práctica: dual-timeframe Williams %R (largo para sesgo, corto para timing).
 *   Extensión: tres ventanas (10, 20, 50 barras) para captura multi-escala.
 *
 * Qué mide:
 *   0   → precio en el MÍNIMO exacto de las últimas N barras (extremo bajista)
 *   50  → precio en la MITAD del rango
 *   100 → precio en el MÁXIMO exacto de las últimas N barras (extremo alcista)
 *
 * Por qué es ortogonal a MACD/EMA:
 *   Usa HIGH y LOW de las velas — información que MACD y EMA nunca tocan.
 *   Dos activos con idéntico MACD pueden estar en percentiles completamente distintos.
 *   Captura estructura de rango, no tendencia suavizada.
 *
 * Campos requeridos de BarContext4h:
 *   ctx.ts — timestamp
 *   ctx.c  — precio de cierre (para posicionar en el rango)
 *   barras anteriores: ctx.h (high), ctx.l (low) para construir el rango
 */

import type { BarContext4h } from '../../framework/data/context-builder';

const SLOT_4H = 4 * 60 * 60 * 1000;

export interface PppResult {
  perc10: number | null;  // percentil en rango de últimas 10 barras (0-100)
  perc20: number | null;  // percentil en rango de últimas 20 barras
  perc50: number | null;  // percentil en rango de últimas 50 barras
  valid:  boolean;        // true si al menos perc20 está disponible
}

/**
 * Percentil del cierre actual en el rango HIGH-LOW de las últimas N barras.
 * Incluye la barra actual en el cálculo del rango.
 * @returns 0-100, o null si no hay historia suficiente.
 */
function calcPercentile(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
  barsBack: number,
): number | null {
  let rangeHigh = ctx.h;
  let rangeLow  = ctx.l;
  let found = 0;

  for (let i = 1; i <= barsBack; i++) {
    const prev = map4h.get(ctx.ts - i * SLOT_4H);
    if (!prev) break;
    rangeHigh = Math.max(rangeHigh, prev.h);
    rangeLow  = Math.min(rangeLow,  prev.l);
    found++;
  }

  // Necesitamos al menos 80% de las barras pedidas para un percentil válido
  if (found < Math.floor(barsBack * 0.8)) return null;
  if (rangeHigh === rangeLow) return 50; // rango plano → precio en medio

  return ((ctx.c - rangeLow) / (rangeHigh - rangeLow)) * 100;
}

/**
 * Calcula el Price Percentile Position en tres ventanas (10, 20, 50 barras 4h).
 *
 * @param map4h - mapa de contextos 4h (framework)
 * @param ctx   - BarContext4h de la vela CERRADA anterior a la señal
 */
export function calcPpp(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
): PppResult {
  const perc10 = calcPercentile(map4h, ctx, 10);
  const perc20 = calcPercentile(map4h, ctx, 20);
  const perc50 = calcPercentile(map4h, ctx, 50);

  return {
    perc10,
    perc20,
    perc50,
    valid: perc20 !== null,
  };
}

/**
 * Bucket de percentil para uso en tablas de backtesting.
 * Divide el rango 0-100 en 5 zonas:
 *   BOTTOM   (0-20):  precio en base del rango → potential SHORT agotado / LONG setup
 *   LOW      (20-40): precio en zona baja
 *   MID      (40-60): precio en zona media → sin señal clara
 *   HIGH     (60-80): precio en zona alta
 *   TOP      (80-100): precio en techo del rango → potential SHORT setup / LONG agotado
 */
export type PercBucket = 'BOTTOM' | 'LOW' | 'MID' | 'HIGH' | 'TOP';

export function percBucket(val: number | null): PercBucket | null {
  if (val === null) return null;
  if (val < 20) return 'BOTTOM';
  if (val < 40) return 'LOW';
  if (val < 60) return 'MID';
  if (val < 80) return 'HIGH';
  return 'TOP';
}

/**
 * Voto de dirección basado en percentil.
 * SHORT favorable: precio cerca del techo (sobreextendido alcista → caída probable)
 * LONG favorable:  precio cerca de la base (sobreextendido bajista → rebote probable)
 *
 * Nota: esto es contrarian por naturaleza — SHORT cuando el precio está ALTO
 * en su rango histórico. Complementa (no duplica) el MRM que es trend-following.
 */
export function pppVote(perc: number | null, dir: 'SHORT' | 'LONG'): boolean | null {
  if (perc === null) return null;
  if (dir === 'SHORT') return perc > 60;  // precio en zona alta → SHORT favorable
  return perc < 40;                        // precio en zona baja → LONG favorable
}

/**
 * Consenso multi-escala de percentil (10, 20, 50 barras).
 * Devuelve cuántas escalas confirman la dirección.
 */
export function pppMultiVote(
  ppp: PppResult,
  dir: 'SHORT' | 'LONG',
): number {
  return [ppp.perc10, ppp.perc20, ppp.perc50]
    .filter(p => pppVote(p, dir) === true)
    .length;
}
