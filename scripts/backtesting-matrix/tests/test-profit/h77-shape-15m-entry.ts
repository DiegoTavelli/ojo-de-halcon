/**
 * h77 — Shape 15m: entrar arriba (lower peak confirmado) vs abajo (drop 5pp actual)
 *
 * Problema identificado (jun-2026):
 *   El mecanismo CIMA espera el peak [48,62) + drop ≥5pp + score gate.
 *   Cuando score ≥ gate, el RSI 1h ya llegó a ≤45 (oversold) → entramos en el fondo.
 *   El mercado rebota y nos toca SL.
 *   En el chart 15m se ven 2-3 peaks anteriores donde era mejor entrar.
 *
 * Hipótesis:
 *   Si el RSI 15m ya muestra DESCENDING_PEAKS o FAILURE_SWING cuando el CIMA
 *   actual dispara, hubo UN PEAK ANTERIOR válido para entrar con solo 2pp de drop.
 *   Entrar ahí (arriba, RSI 1h todavía en zona de distribución) da mejor WR/EV.
 *
 * Tres tracks:
 *   A — CIMA actual (baseline):
 *       Entry sig.ts, score gate ≥3, simulateTrade() estándar.
 *
 *   B — Shape-filter sobre CIMA actual (misma entry, más discriminación):
 *       Solo entrar cuando shape 15m = DESCENDING_PEAKS o FAILURE_SWING.
 *       Responde: ¿el shape ya discrimina sin cambiar el timing?
 *
 *   C — Earlier peak entry (nueva propuesta):
 *       Entrar con 2pp desde el PREVIOUS peak (ya confirmó lower high).
 *       RSI 1h NO requerido ≤45. Gate: shape DESCENDING_PEAKS + prevPeak en [48,62).
 *       SL: mismo % que ic4h.sl_pct de la señal. TP: SL_dist × 1.2.
 *       Responde: ¿entrar arriba en la estructura da mejor resultado?
 *
 * Bias conocido: same-candle SL/TP → TP evaluado primero. Consistente con framework
 * existente. Necesita validación posterior con Trigger 1m para casos críticos.
 *
 * 16 símbolos | IS 2023-01 → 2024-06 | OOS 2024-06 → 2025-12 | CIMA SHORT
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h77-shape-15m-entry.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi, calcAtr }               from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT',
  'LINKUSDT', 'AVAXUSDT', 'DOTUSDT', 'NEARUSDT', 'INJUSDT',
  'ARBUSDT', 'OPUSDT', 'LDOUSDT', 'WLDUSDT', 'RUNEUSDT', 'TIAUSDT',
];

const IS_FROM  = new Date('2023-01-01').getTime();
const IS_TO    = new Date('2024-06-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;

const ATR_PARAMS = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;

// Track C: parámetros de detección del peak anterior
const CIMA_ZONE_LOW  = 48;
const CIMA_ZONE_HIGH = 62;
const EARLY_DROP_PP  = 2;    // pp desde el peak anterior para disparar entrada
const MAX_PREV_BARS  = 30;   // prevPeak no más de 30 velas 15m atrás (7.5h)

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev  = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp * RR - c.sl) / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;
function addCell(c: Cell, r: 'TP' | 'SL') { if (r === 'TP') c.tp++; else c.sl++; }

// ─── Acumuladores ─────────────────────────────────────────────────────────────

const results = {
  IS:  { A: mkCell(), B: mkCell(), C: mkCell() },
  OOS: { A: mkCell(), B: mkCell(), C: mkCell() },
};

// Desglose de shape encontrada en las señales CIMA del Track A
const shapeDist: Record<string, number> = {};

// Por símbolo: cuántas señales Track C encontraron el previous peak
let totalSigsA = 0;
let totalSigsWithPrevPeak = 0;
let totalSigsC = 0;

// ─── Helper: ATR 4h en el momento de la señal ────────────────────────────────

function atr4hAt(bars4h: Candle[], sigTs: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const slice = bars4h.slice(Math.max(0, endIdx - 30), endIdx + 1);
  const arr = calcAtr(slice, 14);
  return arr[arr.length - 1] ?? 0;
}

// ─── Helper: prev peak RSI 1h para evaluateCIMA ──────────────────────────────

function getPrevPeak1h(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

// ─── Helper: simulación de trade desde un bar arbitrario (Track C) ───────────
// Bias conocido: TP evaluado antes que SL en same-candle (consistente con framework).

function simFromBar(
  b15m:         Candle[],
  entryBarIdx:  number,
  dir:          'SHORT' | 'LONG',
  slPct:        number,
): 'TP' | 'SL' | 'OPEN' {
  if (entryBarIdx < 0 || entryBarIdx >= b15m.length - 1) return 'OPEN';
  const entry  = b15m[entryBarIdx].c;
  const slDist = entry * slPct;
  const tpDist = slDist * RR;
  const sl = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tp = dir === 'SHORT' ? entry - tpDist : entry + tpDist;

  for (let i = entryBarIdx + 1; i < Math.min(b15m.length, entryBarIdx + 1 + MAX_BARS); i++) {
    const bar = b15m[i];
    if (dir === 'SHORT') {
      if (bar.l <= tp) return 'TP';
      if (bar.h >= sl) return 'SL';
    } else {
      if (bar.h >= tp) return 'TP';
      if (bar.l <= sl) return 'SL';
    }
  }
  return 'OPEN';
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const FETCH_FROM = Math.min(IS_FROM, OOS_FROM) - CTX;
  const FETCH_TO   = Math.max(IS_TO, OOS_TO);

  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, FETCH_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, FETCH_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, FETCH_TO),
  ]);
  if (b15m.length < 300 || b1h.length < 100) return;

  const map4h        = build4hContextMap(b4h);
  const map1h        = build1hContextMap(b1h);
  const rsi15mSeries = calcWilderRsi(b15m.map(c => c.c), 14);
  const rsi1hSeries  = calcWilderRsi(b1h.map(c => c.c), 14);

  // Señales de ambos períodos
  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;

    const period = sig.ts >= OOS_FROM ? 'OOS' : 'IS';

    // ── Track A — CIMA baseline ───────────────────────────────────────────────
    const prevPeak1h = getPrevPeak1h(b1h, rsi1hSeries, sig.ts);
    const ev_c = evaluateCIMA(sig, prevPeak1h);
    if (!ev_c.gate) continue;  // gate CIMA ≥3

    const simA = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (simA.result === 'OPEN') continue;
    addCell(results[period].A, simA.result as 'TP' | 'SL');
    totalSigsA++;

    // ── Encontrar bar del peak 15m correspondiente a esta señal ──────────────
    // sig.ts es la vela de detección (drop visible), peak es la vela ANTERIOR.
    // Usamos el sigBarIdx en 15m como punto de análisis del shape.
    let sigBarIdx = -1;
    for (let i = 0; i < b15m.length; i++) {
      if (b15m[i].ts <= sig.ts) sigBarIdx = i; else break;
    }
    if (sigBarIdx < 2) continue;

    // El pico M1 en 15m es la vela anterior a la detección
    const peakBarIdx = sigBarIdx - 1;

    // ── Calcular shape 15m en el momento del peak ─────────────────────────────
    const shapeCtx = computeRsiShapeContext(rsi15mSeries, peakBarIdx, {
      zigzagMinReversal: 4.0,
      zigzagMinBars:     3,
    });

    // Registrar distribución de shapes (Track A completo)
    const shapeKey = shapeCtx.shape;
    shapeDist[shapeKey] = (shapeDist[shapeKey] ?? 0) + 1;

    // ── Track B — Shape filter sobre CIMA actual ──────────────────────────────
    const isGoodShape = shapeCtx.shape === 'DESCENDING_PEAKS' || shapeCtx.shape === 'FAILURE_SWING';
    if (isGoodShape) {
      addCell(results[period].B, simA.result as 'TP' | 'SL');
    }

    // ── Track C — Earlier peak entry ──────────────────────────────────────────
    // Condiciones:
    //   1. Shape DESCENDING_PEAKS o FAILURE_SWING en 15m
    //   2. prevPeakRsi existe y está en CIMA zone [48,62)
    //   3. prevPeakRsi > rsi15m[peakBarIdx] + 2pp (lower high confirmado)
    //   4. prevPeakBarsAgo ≤ MAX_PREV_BARS (peak reciente, no demasiado viejo)

    const prevPeakRsi15m   = shapeCtx.prevPeakRsi;
    const prevPeakBarsAgo  = shapeCtx.prevPeakBarsAgo;
    const currentPeakRsi   = rsi15mSeries[peakBarIdx];

    if (
      isGoodShape &&
      prevPeakRsi15m != null &&
      prevPeakBarsAgo != null &&
      prevPeakBarsAgo <= MAX_PREV_BARS &&
      prevPeakRsi15m >= CIMA_ZONE_LOW &&
      prevPeakRsi15m < CIMA_ZONE_HIGH &&
      prevPeakRsi15m > currentPeakRsi + 2
    ) {
      totalSigsWithPrevPeak++;

      // Bar del previous peak
      const prevPeakBarIdx = peakBarIdx - prevPeakBarsAgo;
      if (prevPeakBarIdx < 0) continue;

      // Buscar la primera vela después del prevPeak donde RSI cayó ≥EARLY_DROP_PP
      let entryBarIdx = -1;
      for (let i = prevPeakBarIdx + 1; i <= sigBarIdx && i < b15m.length; i++) {
        if (prevPeakRsi15m - rsi15mSeries[i] >= EARLY_DROP_PP) {
          entryBarIdx = i;
          break;
        }
      }
      if (entryBarIdx < 0) continue;  // nunca cayó 2pp antes del sig actual

      // SL: ATR 4h × ATR_PARAMS en el momento de la entrada (mismo criterio que Track A)
      const atrAtEntry = atr4hAt(b4h, b15m[entryBarIdx].ts);
      const entryPrice = b15m[entryBarIdx].c;
      const slPct = entryPrice > 0 ? (atrAtEntry * ATR_PARAMS) / entryPrice : 0.027;

      const resultC = simFromBar(b15m, entryBarIdx, 'SHORT', slPct);
      if (resultC === 'OPEN') continue;

      addCell(results[period].C, resultC);
      totalSigsC++;
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('  h77 — Shape 15m: entrar arriba (lower peak) vs abajo (drop 5pp)');
  console.log('═══════════════════════════════════════════════════════════════\n');
  console.log(`  Símbolos: ${SYMBOLS.length} | IS: 2023-01→2024-06 | OOS: 2024-06→2025-12`);
  console.log(`  Track A: CIMA actual (gate≥3, entry 5pp drop)`);
  console.log(`  Track B: Shape filter encima de A (DESCENDING_PEAKS/FAILURE_SWING)`);
  console.log(`  Track C: Earlier peak entry (2pp drop desde prevPeak en zona [48,62))`);
  console.log(`  RR=1.2 | ATR_PARAMS=${ATR_PARAMS} | maxBars=${MAX_BARS}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  Procesando ${sym}...\r`);
    try { await runSym(sym); } catch (e) { console.error(`  ✗ ${sym}: ${(e as Error).message}`); }
  }
  console.log('  Procesamiento completo.                    \n');

  // ── Resultados ────────────────────────────────────────────────────────────

  const hdr = (t: string) => t.padEnd(12);
  const fN  = (n: number) => String(n).padStart(6);
  const fWR = (n: number) => isNaN(n) ? '  ─── ' : `${n.toFixed(1)}%`.padStart(6);
  const fEV = (n: number) => isNaN(n) ? '  ─── ' : n.toFixed(3).padStart(7);

  for (const period of ['IS', 'OOS'] as const) {
    const A = results[period].A;
    const B = results[period].B;
    const C = results[period].C;

    console.log(`─── ${period} ─────────────────────────────────────────────────────`);
    console.log(`${'Track'.padEnd(12)} ${'n'.padStart(6)}  ${'WR'.padStart(6)}  ${'EV'.padStart(7)}  ${'TP'.padStart(5)}  ${'SL'.padStart(5)}`);
    console.log(`─────────────────────────────────────────────────────────────`);
    console.log(`${hdr('A (baseline)')} ${fN(nn(A))}  ${fWR(wr(A))}  ${fEV(ev(A))}  ${fN(A.tp)}  ${fN(A.sl)}`);
    console.log(`${hdr('B (shape flt)')}${fN(nn(B))}  ${fWR(wr(B))}  ${fEV(ev(B))}  ${fN(B.tp)}  ${fN(B.sl)}`);
    console.log(`${hdr('C (early)')}   ${fN(nn(C))}  ${fWR(wr(C))}  ${fEV(ev(C))}  ${fN(C.tp)}  ${fN(C.sl)}`);
    console.log();

    const covB = nn(B) > 0 ? (nn(B) / nn(A) * 100).toFixed(1) : '─';
    const covC = nn(A) > 0 ? (nn(C) / nn(A) * 100).toFixed(1) : '─';
    console.log(`  Cobertura B/A: ${covB}%  (% señales A que pasan shape filter)`);
    console.log(`  Cobertura C/A: ${covC}%  (% señales A con prevPeak disponible)`);
    if (nn(A) > 0 && !isNaN(wr(C))) {
      console.log(`  Δ WR (C−A):    ${(wr(C) - wr(A) >= 0 ? '+' : '')}${(wr(C) - wr(A)).toFixed(1)}pp`);
      console.log(`  Δ EV (C−A):    ${(ev(C) - ev(A) >= 0 ? '+' : '')}${(ev(C) - ev(A)).toFixed(3)}`);
    }
    console.log();
  }

  // ── Distribución de shapes en señales CIMA ───────────────────────────────
  console.log('─── Distribución de shapes 15m en señales CIMA (Track A) ───────');
  const totalShapes = Object.values(shapeDist).reduce((a, b) => a + b, 0);
  for (const [shape, count] of Object.entries(shapeDist).sort((a, b) => b[1] - a[1])) {
    const pct = totalShapes > 0 ? (count / totalShapes * 100).toFixed(1) : '─';
    const flag = (shape === 'DESCENDING_PEAKS' || shape === 'FAILURE_SWING') ? ' ← TARGET' : '';
    console.log(`  ${shape.padEnd(22)}: n=${String(count).padStart(5)}  ${pct}%${flag}`);
  }
  console.log();

  // ── Resumen de cobertura ─────────────────────────────────────────────────
  console.log('─── Cobertura Track C ────────────────────────────────────────────');
  console.log(`  Señales CIMA evaluadas (Track A total):   ${totalSigsA}`);
  console.log(`  Con prevPeak en zona válida ([48,62)):     ${totalSigsWithPrevPeak}`);
  console.log(`  Con entry encontrada (2pp drop prevPeak): ${totalSigsC}`);
  if (totalSigsA > 0) {
    console.log(`  Conversión A → C: ${(totalSigsC / totalSigsA * 100).toFixed(1)}%`);
  }

  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('  Interpretación guía:');
  console.log('  B > A en WR → el shape ya discrimina sin cambiar timing');
  console.log('  C > A en WR → entrar arriba (prevPeak) bate al fondo (5pp drop)');
  console.log('  C > B en WR → el timing temprano suma sobre el shape filter solo');
  console.log('  Si C cobertura < 20% → señal rara, investigar por símbolo');
  console.log('═══════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
