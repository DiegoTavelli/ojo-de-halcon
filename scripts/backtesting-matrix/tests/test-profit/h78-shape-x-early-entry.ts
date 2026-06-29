/**
 * h78 — Matriz: Shape 15m × Early Entry (2pp desde peak)
 *
 * Extensión de h77 Track C.
 *
 * h77 mostró: entrar con 2pp desde el peak ANTERIOR (lower high confirmado) da
 * WR=78.5% OOS (+11.5pp vs CIMA actual). Pero cubre solo 7.4% de señales.
 *
 * Hipótesis aquí:
 *   Si aplicamos el mecanismo C (entrar con 2pp desde el peak ACTUAL, no esperar 5pp)
 *   a TODOS los peaks CIMA y registramos qué shape 15m estaba activo en cada entrada,
 *   obtenemos una matriz Shape × WR que nos dice:
 *     - En qué shapes es bueno entrar arriba (2pp) → candidatos para producción
 *     - En qué shapes es malo → mantener el mecanismo actual o directamente descartar
 *
 * La diferencia con h77 Track C:
 *   h77-C: solo entra si había un prevPeak válido (lower high confirmado) → 7.4% cobertura
 *   h78:   entra en TODOS los peaks CIMA con 2pp, clasifica por shape → 100% cobertura
 *          Entry point: la misma vela de detección CIMA (peakBarIdx) con solo 2pp de caída
 *          es decir: la primera vela DESPUÉS del peak donde RSI cayó ≥2pp
 *
 * Matriz de salida:
 *   Rows: shape 15m al momento del peak (DESCENDING_PEAKS, FAILURE_SWING, W_BOTTOM, etc.)
 *   Cols: WR, EV, n — IS y OOS separados
 *   Referencia: Track A (CIMA actual 5pp entry) para comparar Δ
 *
 * 16 símbolos | IS 2023-01→2024-06 | OOS 2024-06→2025-12 | CIMA SHORT gate≥3
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h78-shape-x-early-entry.ts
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
const EARLY_DROP = 2;  // pp desde el peak para disparar entrada

const SHAPES = [
  'DESCENDING_PEAKS',
  'FAILURE_SWING',
  'M_TOP',
  'W_BOTTOM',
  'ASCENDING_VALLEYS',
  'V_BOTTOM',
  'UNDEFINED',
] as const;
type Shape = typeof SHAPES[number];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev  = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp * RR - c.sl) / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;
function addCell(c: Cell, r: 'TP' | 'SL') { if (r === 'TP') c.tp++; else c.sl++; }

// ─── Acumuladores ─────────────────────────────────────────────────────────────

type PeriodKey = 'IS' | 'OOS';

// Baseline Track A (CIMA actual, entry 5pp)
const baseA: Record<PeriodKey, Cell> = { IS: mkCell(), OOS: mkCell() };

// Matriz early entry × shape
const matrix: Record<PeriodKey, Record<Shape, Cell>> = {
  IS:  Object.fromEntries(SHAPES.map(s => [s, mkCell()])) as Record<Shape, Cell>,
  OOS: Object.fromEntries(SHAPES.map(s => [s, mkCell()])) as Record<Shape, Cell>,
};

// Stats de cobertura del early entry
let totalCIMA = 0;
let earlyFound = 0;
let earlyNotFound = 0;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function atr4hAt(bars4h: Candle[], sigTs: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const slice = bars4h.slice(Math.max(0, endIdx - 30), endIdx + 1);
  const arr = calcAtr(slice, 14);
  return arr[arr.length - 1] ?? 0;
}

function getPrevPeak1h(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

// Simula trade desde un bar concreto con SL basado en ATR 4h
// Bias conocido: TP evaluado antes que SL en same-candle (consistente con framework)
function simFromBar(
  b15m:        Candle[],
  b4h:         Candle[],
  entryBarIdx: number,
  dir:         'SHORT' | 'LONG',
): 'TP' | 'SL' | 'OPEN' {
  if (entryBarIdx < 0 || entryBarIdx >= b15m.length - 1) return 'OPEN';
  const entryTs   = b15m[entryBarIdx].ts;
  const entryPrice = b15m[entryBarIdx].c;
  const atr4h     = atr4hAt(b4h, entryTs);
  const slDist    = atr4h * ATR_PARAMS;
  const tpDist    = slDist * RR;

  if (slDist <= 0) return 'OPEN';

  const sl = dir === 'SHORT' ? entryPrice + slDist : entryPrice - slDist;
  const tp = dir === 'SHORT' ? entryPrice - tpDist : entryPrice + tpDist;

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

  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;

    const period: PeriodKey = sig.ts >= OOS_FROM ? 'OOS' : 'IS';

    // Gate CIMA ≥3
    const prevPeak1h = getPrevPeak1h(b1h, rsi1hSeries, sig.ts);
    const ev_c = evaluateCIMA(sig, prevPeak1h);
    if (!ev_c.gate) continue;

    totalCIMA++;

    // Track A baseline
    const simA = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (simA.result !== 'OPEN') {
      addCell(baseA[period], simA.result as 'TP' | 'SL');
    }

    // ── Encontrar bar del peak 15m ────────────────────────────────────────────
    let sigBarIdx = -1;
    for (let i = 0; i < b15m.length; i++) {
      if (b15m[i].ts <= sig.ts) sigBarIdx = i; else break;
    }
    if (sigBarIdx < 2) continue;

    const peakBarIdx = sigBarIdx - 1;  // vela del peak (prevRsi en producción)

    // ── Shape 15m en el peak ──────────────────────────────────────────────────
    const shapeCtx = computeRsiShapeContext(rsi15mSeries, peakBarIdx, {
      zigzagMinReversal: 4.0,
      zigzagMinBars:     3,
    });
    const shape = shapeCtx.shape as Shape;

    // ── Early entry: primera vela DESPUÉS del peak con ≥2pp de caída ─────────
    // Nota: peakBarIdx es el peak, peakBarIdx+1 en adelante es la caída.
    // Buscamos dentro de las siguientes 8 velas (2h) — si no cayó 2pp, no entramos.
    let entryBarIdx = -1;
    const peakRsi = rsi15mSeries[peakBarIdx];
    for (let i = peakBarIdx + 1; i <= Math.min(peakBarIdx + 8, b15m.length - 1); i++) {
      if (peakRsi - rsi15mSeries[i] >= EARLY_DROP) {
        entryBarIdx = i;
        break;
      }
    }

    if (entryBarIdx < 0) {
      earlyNotFound++;
      continue;
    }
    earlyFound++;

    // ── Simular early entry ───────────────────────────────────────────────────
    const resultE = simFromBar(b15m, b4h, entryBarIdx, 'SHORT');
    if (resultE === 'OPEN') continue;

    addCell(matrix[period][shape], resultE);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  h78 — Matriz Shape 15m × Early Entry (2pp desde peak CIMA)');
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log(`  Símbolos: ${SYMBOLS.length} | IS: 2023-01→2024-06 | OOS: 2024-06→2025-12`);
  console.log(`  Baseline A: CIMA actual (5pp drop, gate≥3)`);
  console.log(`  Early entry: 2pp desde el peak, shape medido en el peak`);
  console.log(`  RR=${RR} | ATR_PARAMS=${ATR_PARAMS} | maxBars=${MAX_BARS}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...\r`);
    try { await runSym(sym); } catch (e) { console.error(`  ✗ ${sym}: ${(e as Error).message}`); }
  }
  console.log('  Listo.                              \n');

  const fWR = (c: Cell) => isNaN(wr(c)) ? '   ─── ' : `${wr(c).toFixed(1)}%`.padStart(7);
  const fEV = (c: Cell) => isNaN(ev(c)) ? '  ─────' : ev(c).toFixed(3).padStart(7);
  const fN  = (c: Cell) => String(nn(c)).padStart(6);
  const fD  = (c: Cell, ref: Cell) => {
    const d = wr(c) - wr(ref);
    if (isNaN(d) || nn(c) === 0) return '      ';
    return (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
  };

  for (const period of ['IS', 'OOS'] as PeriodKey[]) {
    const ref = baseA[period];
    console.log(`─── ${period} — Baseline A (CIMA 5pp): n=${nn(ref)} WR=${wr(ref).toFixed(1)}% EV=${ev(ref).toFixed(3)} ─────────────`);
    console.log(`${'Shape'.padEnd(22)} ${'n'.padStart(6)}  ${'WR'.padStart(7)}  ${'EV'.padStart(7)}  ${'Δ vs A'.padStart(8)}  TP/SL`);
    console.log(`─────────────────────────────────────────────────────────────────`);

    // Ordenar por WR desc
    const sorted = [...SHAPES].sort((a, b) => {
      const wa = wr(matrix[period][a]);
      const wb = wr(matrix[period][b]);
      if (isNaN(wa)) return 1;
      if (isNaN(wb)) return -1;
      return wb - wa;
    });

    for (const shape of sorted) {
      const c = matrix[period][shape];
      if (nn(c) === 0) continue;
      const flag = shape === 'DESCENDING_PEAKS' || shape === 'FAILURE_SWING' ? ' ✦' : '';
      console.log(
        `${(shape + flag).padEnd(24)} ${fN(c)}  ${fWR(c)}  ${fEV(c)}  ${fD(c, ref).padStart(8)}  ${c.tp}/${c.sl}`
      );
    }
    console.log();

    // Totales early entry
    const allEarly: Cell = { tp: 0, sl: 0 };
    for (const s of SHAPES) { allEarly.tp += matrix[period][s].tp; allEarly.sl += matrix[period][s].sl; }
    console.log(`  TOTAL early entry:  n=${nn(allEarly)}  WR=${wr(allEarly).toFixed(1)}%  EV=${ev(allEarly).toFixed(3)}  Δ=${fD(allEarly, ref)}`);
    console.log();
  }

  console.log(`─── Cobertura early entry ──────────────────────────────────────────`);
  console.log(`  Señales CIMA gate≥3 evaluadas: ${totalCIMA}`);
  console.log(`  Early entry encontrada (2pp en ≤8 velas): ${earlyFound}  (${(earlyFound/totalCIMA*100).toFixed(1)}%)`);
  console.log(`  Sin 2pp drop en ventana:       ${earlyNotFound}  (${(earlyNotFound/totalCIMA*100).toFixed(1)}%)`);

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  Interpretación:');
  console.log('  ✦ DESCENDING_PEAKS / FAILURE_SWING → shapes objetivo para early entry');
  console.log('  WR > 74% → candidato fuerte para producción con early entry');
  console.log('  WR < 65% → early entry perjudica vs CIMA actual en ese shape');
  console.log('  Cobertura: qué % del total CIMA captura la early entry');
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
