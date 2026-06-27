/**
 * framework/engine/new-mechanism-scanners.ts
 *
 * Scanners para los tres nuevos mecanismos del IC Matrix V2:
 *
 *   APEX_DOUBLE — Wilder failure swing real: dos picos + neckline V1 break
 *   CASCADE     — shape1h DESCENDING_PEAKS activo + pico 15m con drop ≥5pp
 *   CARDWELL    — divergencia precio/RSI: precio new high + RSI lower high
 *
 * Cada scanner retorna señales compatibles con simulateTrade() del framework.
 * m1Idx apunta siempre al bar del PICO (extremo para SL), no al trigger.
 * simulateTrade internamente usa triggerIdx = m1Idx + 1 como entry bar.
 *
 * NO modifica signal-scanner.ts ni trade-simulator.ts.
 */

import type { Candle } from '../indicators/index';
import type { BarContext4h, BarContext1h } from '../data/context-builder';
import { lookup4h, lookup1h } from '../data/context-builder';
import type { RawSignal } from './signal-scanner';
import type { ShapeAtBar } from '../indicators/rsi-shape/precompute';

// ─── Tipos internos ──────────────────────────────────────────────────────────

/** Señal de los nuevos mecanismos — compatible con RawSignal para simulateTrade */
export interface NewMechanismSignal extends Omit<RawSignal, 'mechanism' | 'score' | 'peakCount' | 'anchorFired' | 'h3Ok' | 'rsiStrong' | 'fgOk' | 'hInWindow'> {
  mechanism:        'APEX_DOUBLE' | 'CASCADE' | 'CARDWELL';

  // Campos específicos de cada mecanismo
  neckline?:        number;    // APEX_DOUBLE: V1 entre los dos picos
  prevPeakRsi?:     number;    // APEX_DOUBLE: RSI del primer pico (P1)
  prevPeakBarsAgo?: number;    // APEX_DOUBLE / CARDWELL: distancia al pico previo
  rsiDivGap?:       number;    // CARDWELL: cuántos pp más bajo está el RSI vs pico previo
  priceGapPct?:     number;    // CARDWELL: cuánto % más alto está el precio vs pico previo

  // Compat con simulateTrade (que lee estas)
  score:            number;
  peakCount:        number;
  anchorFired:      boolean;
  h3Ok:             boolean;
  rsiStrong:        boolean;
  fgOk:             boolean;
  hInWindow:        number;
}

export interface ScanOptions {
  from:    number;   // timestamp ms — inicio OOS
  to:      number;   // timestamp ms — fin
}

// ─── Helpers compartidos ─────────────────────────────────────────────────────

/** Detecta picos locales en rsi con separación mínima minDist barras */
function findLocalPeaks(
  rsi: number[],
  minDist = 3,
  minRsi  = 55,
  dir: 'SHORT' | 'LONG' = 'SHORT',
): Array<{ idx: number; rsi: number }> {
  const peaks: Array<{ idx: number; rsi: number }> = [];
  for (let i = minDist; i < rsi.length - minDist; i++) {
    if (isNaN(rsi[i])) continue;
    const val = rsi[i];
    let ok = true;
    for (let d = 1; d <= minDist; d++) {
      if (dir === 'SHORT' && (rsi[i - d] >= val || rsi[i + d] >= val)) { ok = false; break; }
      if (dir === 'LONG'  && (rsi[i - d] <= val || rsi[i + d] <= val)) { ok = false; break; }
    }
    if (!ok) continue;
    if (dir === 'SHORT' && val < minRsi) continue;
    if (dir === 'LONG'  && val > (100 - minRsi)) continue;
    peaks.push({ idx: i, rsi: val });
  }
  return peaks;
}

/** Construye una señal base con los campos requeridos por simulateTrade */
function buildSignal(
  dir:     'SHORT' | 'LONG',
  m1Idx:   number,
  candles: Candle[],
  rsi15m:  number[],
  map4h:   Map<number, BarContext4h>,
  map1h:   Map<number, BarContext1h>,
  extra:   Partial<NewMechanismSignal>,
): NewMechanismSignal | null {
  const bar  = candles[m1Idx];
  const ctx4h = lookup4h(bar.ts, map4h);
  const ctx1h = lookup1h(bar.ts, map1h);
  if (!ctx4h || !ctx1h) return null;

  return {
    ts:          bar.ts,
    dir,
    m1Idx,
    m1Bar:       bar,
    m1Rsi:       rsi15m[m1Idx],
    ctx4h,
    ctx1h,
    c0Ok:        (dir === 'SHORT' && ctx4h.s1 === 'BEAR') || (dir === 'LONG' && ctx4h.s1 === 'BULL'),
    score:       0,
    peakCount:   0,
    anchorFired: false,
    h3Ok:        true,
    rsiStrong:   false,
    fgOk:        true,
    hInWindow:   0,
    effectiveDrop: extra.effectiveDrop,
    mechanism:   'APEX_DOUBLE',  // sobreescrito por extra
    ...extra,
  } as NewMechanismSignal;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. APEX-DOUBLE
// ─────────────────────────────────────────────────────────────────────────────

export interface ApexDoubleOptions extends ScanOptions {
  /** Barras máximas entre P1 y P2 (candidatos: 20, 30, 40, 60) */
  windowBars:  number;
  /** RSI mínimo para P1 (el pico original, más extremo) */
  minP1Rsi:    number;
  /** RSI mínimo para P2 (el segundo pico, lower high) */
  minP2Rsi:    number;
  /** Cuántas barras máximas buscar el break de V1 tras P2 */
  breakLookforward: number;
}

/**
 * APEX-DOUBLE — Wilder failure swing clásico.
 *
 * Patrón SHORT:
 *   P1 (RSI ≥ minP1Rsi) → valle → P2 (RSI < P1, ≥ minP2Rsi, a ≤ windowBars de P1)
 *   → primer bar donde RSI cae bajo V1 (min RSI entre P1 y P2) = ENTRY bar
 *
 * m1Idx = barra de P2 (pico para SL).
 * triggerIdx = bar donde RSI cruza V1 (el "trigger" real).
 * simulateTrade usa m1Idx para SL extreme, m1Idx+1 para entry price.
 *
 * NOTA: para alinear con simulateTrade, seteamos m1Idx = triggerIdx-1
 * (la barra del break) de modo que entry = cierre del break bar y
 * SL extreme = high del break bar. Esto es conservador pero correcto.
 */
export function scanApexDouble(
  candles15m: Candle[],
  rsi15m:     number[],
  map4h:      Map<number, BarContext4h>,
  map1h:      Map<number, BarContext1h>,
  opts:       ApexDoubleOptions,
): NewMechanismSignal[] {
  const signals: NewMechanismSignal[] = [];
  const seenBars = new Set<number>(); // evitar señales duplicadas en el mismo bar

  // Encontrar todos los picos SHORT ≥ minP2Rsi (incluye candidatos para P1 y P2)
  const peaks = findLocalPeaks(rsi15m, 3, opts.minP2Rsi, 'SHORT');

  for (let pi = 1; pi < peaks.length; pi++) {
    const p2 = peaks[pi];

    // Buscar P1: el pico inmediatamente anterior a P2 dentro de windowBars
    // que cumpla ≥ minP1Rsi y sea MORE extremo que P2
    let p1: { idx: number; rsi: number } | null = null;
    for (let pj = pi - 1; pj >= 0; pj--) {
      const candidate = peaks[pj];
      if (p2.idx - candidate.idx > opts.windowBars) break;
      if (candidate.rsi < opts.minP1Rsi) continue;
      if (candidate.rsi <= p2.rsi) continue; // P1 debe ser más alto que P2
      p1 = candidate;
      break; // tomamos el más cercano que califica
    }
    if (!p1) continue;

    // V1 = mínimo RSI entre P1 y P2 (el valle entre los dos picos)
    let v1 = Infinity;
    for (let k = p1.idx + 1; k < p2.idx; k++) {
      if (!isNaN(rsi15m[k]) && rsi15m[k] < v1) v1 = rsi15m[k];
    }
    if (!isFinite(v1)) continue;

    // Buscar el primer bar TRAS P2 donde RSI cae bajo V1
    const searchEnd = Math.min(p2.idx + opts.breakLookforward, rsi15m.length - 2);
    for (let j = p2.idx + 1; j <= searchEnd; j++) {
      if (isNaN(rsi15m[j])) continue;
      if (rsi15m[j] >= v1) continue; // todavía no rompió

      // j = bar donde RSI cruza bajo V1
      // Para simulateTrade: m1Idx = j (pico del break bar para SL), entry = j+1
      // Preferible: m1Idx = j-1 (último bar antes del break = más cerca de P2),
      // entry = j (el bar del break). Así el SL usa el high de la vela pre-break.
      // PERO simulateTrade usa triggerIdx = m1Idx+1 como entry bar.
      // Usamos m1Idx = j-1 para que entry bar = bar j (el break).
      const m1Idx = j - 1;
      if (seenBars.has(m1Idx)) break;
      seenBars.add(m1Idx);

      const ts = candles15m[m1Idx].ts;
      if (ts < opts.from || ts > opts.to) break;

      const drop = p2.rsi - rsi15m[j];

      const sig = buildSignal('SHORT', m1Idx, candles15m, rsi15m, map4h, map1h, {
        mechanism:        'APEX_DOUBLE',
        neckline:         v1,
        prevPeakRsi:      p1.rsi,
        prevPeakBarsAgo:  p2.idx - p1.idx,
        effectiveDrop:    drop,
      });
      if (sig) signals.push(sig);
      break; // solo el primer break por par P1/P2
    }
  }

  return signals;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. CASCADE
// ─────────────────────────────────────────────────────────────────────────────

export interface CascadeOptions extends ScanOptions {
  /** RSI 15m mínimo para calificar como pico CASCADE (más permisivo que APEX) */
  minPeakRsi:     number;
  /** Drop RSI mínimo desde el pico para confirmar señal */
  minDrop:        number;
  /** Función de lookup shape 1h (retorna ShapeAtBar) */
  shapeIdx1h:     (barIdx: number) => ShapeAtBar;
  /** Map ts → índice en candles1h para alinear 15m con 1h */
  ts1hToIdx:      Map<number, number>;
}

const SLOT_1H = 3_600_000;

/**
 * CASCADE — Aprovecha el estado DESCENDING_PEAKS del RSI 1h.
 *
 * Lógica: cuando la 1h muestra distribución activa (picos RSI decrecientes),
 * cada pico 15m con drop ≥5pp es una entrada válida aunque no llegue a ≥60.
 *
 * m1Idx = bar del pico 15m (para SL).
 * La señal se emite cuando se detecta el drop TRAS el pico.
 */
export function scanCascade(
  candles15m: Candle[],
  rsi15m:     number[],
  map4h:      Map<number, BarContext4h>,
  map1h:      Map<number, BarContext1h>,
  opts:       CascadeOptions,
): NewMechanismSignal[] {
  const signals: NewMechanismSignal[] = [];

  // Detectar picos 15m en zona permisiva (≥ minPeakRsi)
  const peaks = findLocalPeaks(rsi15m, 3, opts.minPeakRsi, 'SHORT');

  for (const peak of peaks) {
    const { idx: m1Idx } = peak;

    // Necesitamos al menos una barra posterior para medir el drop
    if (m1Idx + 1 >= rsi15m.length) continue;

    // Drop desde el pico hasta la siguiente vela
    const drop = rsi15m[m1Idx] - rsi15m[m1Idx + 1];
    if (drop < opts.minDrop) continue;

    // Verificar shape 1h en el momento del pico
    const ts15m  = candles15m[m1Idx].ts;
    const slot1h = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
    const idx1h  = opts.ts1hToIdx.get(slot1h) ?? -1;
    if (idx1h < 20) continue;

    const s1h = opts.shapeIdx1h(idx1h);
    // Solo entrar si 1h está en distribución activa
    if (s1h.shape !== 'DESCENDING_PEAKS') continue;

    const ts = candles15m[m1Idx].ts;
    if (ts < opts.from || ts > opts.to) continue;

    const sig = buildSignal('SHORT', m1Idx, candles15m, rsi15m, map4h, map1h, {
      mechanism:     'CASCADE',
      effectiveDrop: drop,
    });
    if (sig) signals.push(sig);
  }

  return signals;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. CARDWELL
// ─────────────────────────────────────────────────────────────────────────────

export interface CardwellOptions extends ScanOptions {
  /** Barras hacia atrás para buscar el pico previo de precio */
  windowBars:      number;
  /** RSI mínimo en ambos picos para ser considerados */
  minPeakRsi:      number;
  /** Gap mínimo en pp entre RSI actual y RSI del pico previo */
  minRsiDivGap:    number;
  /** Gap mínimo en % entre precio actual (HIGH) y precio del pico previo */
  minPriceGapPct:  number;
}

/**
 * CARDWELL Negative Reversal — SHORT.
 *
 * Patrón: precio 15m alcanza new HIGH ≥ prevHigh (mismo nivel o más)
 * pero el RSI en ese HIGH es menor que el RSI en prevHigh por ≥ minRsiDivGap.
 *
 * Señal: se emite en el bar donde se detecta la divergencia precio/RSI.
 * m1Idx = bar de la divergencia (HIGH actual > prevHigh, RSI < prevRSI).
 * Entry = bar siguiente (m1Idx + 1).
 *
 * Nota: busca picos en HIGH de precio + picos en RSI simultáneos,
 * no solo picos en RSI. Esto lo distingue de APEX-DOUBLE.
 */
export function scanCardwell(
  candles15m: Candle[],
  rsi15m:     number[],
  map4h:      Map<number, BarContext4h>,
  map1h:      Map<number, BarContext1h>,
  opts:       CardwellOptions,
): NewMechanismSignal[] {
  const signals: NewMechanismSignal[] = [];
  const seenBars = new Set<number>();

  // Encontrar picos de precio (HIGH) acompañados de pico RSI
  // Un "precio peak" = HIGH local ≥ minPeakRsi en RSI
  const pricePeaks: Array<{ idx: number; high: number; rsi: number }> = [];
  const minD = 3;

  for (let i = minD; i < candles15m.length - minD; i++) {
    if (isNaN(rsi15m[i])) continue;
    const h = candles15m[i].h;
    const r = rsi15m[i];
    if (r < opts.minPeakRsi) continue;

    // Local max en precio
    let priceOk = true;
    for (let d = 1; d <= minD; d++) {
      if (candles15m[i - d].h >= h || candles15m[i + d].h >= h) { priceOk = false; break; }
    }
    // Local max en RSI (relajado: ≥ vecinos)
    let rsiOk = r >= rsi15m[i - 1] && r >= rsi15m[i + 1];
    if (!priceOk && !rsiOk) continue;
    // Al menos uno de los dos debe ser pico local
    if (!priceOk && !rsiOk) continue;

    pricePeaks.push({ idx: i, high: h, rsi: r });
  }

  // Para cada pico, buscar divergencia con cualquier pico previo en ventana
  for (let pi = 1; pi < pricePeaks.length; pi++) {
    const cur = pricePeaks[pi];

    for (let pj = pi - 1; pj >= 0; pj--) {
      const prev = pricePeaks[pj];
      if (cur.idx - prev.idx > opts.windowBars) break;

      // Condición CARDWELL SHORT:
      //   precio actual ≥ precio previo (new high o igual)
      //   RSI actual < RSI previo - minRsiDivGap (divergencia negativa)
      const priceGapPct = (cur.high - prev.high) / prev.high * 100;
      const rsiDivGap   = prev.rsi - cur.rsi;

      if (priceGapPct < opts.minPriceGapPct) continue;  // precio no fue más arriba
      if (rsiDivGap   < opts.minRsiDivGap)   continue;  // RSI no fue suficientemente más bajo

      // Señal en el bar del pico actual (m1Idx = cur.idx)
      if (seenBars.has(cur.idx)) break;
      seenBars.add(cur.idx);

      const ts = candles15m[cur.idx].ts;
      if (ts < opts.from || ts > opts.to) break;

      const sig = buildSignal('SHORT', cur.idx, candles15m, rsi15m, map4h, map1h, {
        mechanism:        'CARDWELL',
        prevPeakRsi:      prev.rsi,
        prevPeakBarsAgo:  cur.idx - prev.idx,
        rsiDivGap,
        priceGapPct,
      });
      if (sig) signals.push(sig);
      break; // una señal por pico actual
    }
  }

  return signals;
}
