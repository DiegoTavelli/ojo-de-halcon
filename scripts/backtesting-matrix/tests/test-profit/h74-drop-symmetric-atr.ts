/**
 * h74 — Drop from Extreme: simétrico (SHORT+LONG) + ATR-normalizado
 *
 * h73 mostró consolidado 16 símbolos con Δ=5.8pp entre zona 0-15% y zona 20%+.
 * Preguntas pendientes:
 *
 *   1. ¿La hipótesis es simétrica? (LONG cerca del low = mejor WR?)
 *      SHORT: dropFromHigh = |entry - max30d| / max30d  (ya visto)
 *      LONG:  riseFromLow  = |entry - min30d| / min30d  (inverso)
 *      Si la señal es LONG cuando el precio ya subió 25% del mínimo → ¿degradado?
 *
 *   2. ¿Hay mucha varianza entre símbolos o el patrón es consistente?
 *      Tabla compacta: WR(bucket) × símbolo → ver si hay outliers o ruido.
 *
 *   3. ¿El % raw es mejor o peor que ATR-normalizado?
 *      dropInATRs = drop_abs_precio / ATR_4h_14
 *      Un drop de $50 en SOL ($70) = 71% pero si ATR4h=$3 → 16.7 ATRs
 *      Un drop de $50 en BNB ($550) = 9% pero si ATR4h=$20 → 2.5 ATRs
 *      El % confunde volatilidad con estructura. ATRs puede ser más preciso.
 *
 * Buckets % raw (mismos que h73):
 *   A) 0–5%  B) 5–10%  C) 10–15%  D) 15–20%  E) 20–30%  F) 30%+
 *
 * Buckets ATR-normalizado (dropInATRs):
 *   I)  0–1    II) 1–2   III) 2–4   IV) 4–7   V) 7–12   VI) 12+
 *
 * Símbolos: mismos 16 de h73.
 * Período: OOS 2024-06-01 → 2025-12-31.
 * Mecanismo: CIMA gate≥3 (predominantemente SHORT pero incluye LONG).
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h74-drop-symmetric-atr.ts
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

const OOS_FROM   = new Date('2024-06-01').getTime();
const OOS_TO     = new Date('2025-12-31').getTime();
const CTX        = 90 * 86_400_000;
const FETCH_FROM = OOS_FROM - CTX;

const ATR_PARAMS = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;
const WIN_BARS   = 168;  // 30d en velas 4h

// ─── Buckets % raw ────────────────────────────────────────────────────────────

const PCT_BUCKETS = [
  { label: '0–5%',   min: 0,  max: 5   },
  { label: '5–10%',  min: 5,  max: 10  },
  { label: '10–15%', min: 10, max: 15  },
  { label: '15–20%', min: 15, max: 20  },
  { label: '20–30%', min: 20, max: 30  },
  { label: '30%+',   min: 30, max: 9999},
];
const NP = PCT_BUCKETS.length;

// ─── Buckets ATR-normalizado ──────────────────────────────────────────────────

const ATR_BUCKETS = [
  { label: '0–1 ATR',  min: 0,  max: 1  },
  { label: '1–2 ATR',  min: 1,  max: 2  },
  { label: '2–4 ATR',  min: 2,  max: 4  },
  { label: '4–7 ATR',  min: 4,  max: 7  },
  { label: '7–12 ATR', min: 7,  max: 12 },
  { label: '12+ ATR',  min: 12, max: 9999},
];
const NA = ATR_BUCKETS.length;

// ─── Cell ─────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });

function addCell(c: Cell, r: 'TP' | 'SL') {
  if (r === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
}
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.pnl / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;

function bIdx(val: number, buckets: { min: number; max: number }[]): number {
  for (let i = 0; i < buckets.length; i++) {
    if (val >= buckets[i].min && val < buckets[i].max) return i;
  }
  return buckets.length - 1;
}

// ─── Acumuladores globales ────────────────────────────────────────────────────

// SHORT/LONG × buckets % × buckets ATR
type BucketArr = Cell[][];

function mkBuckets(n: number): Cell[] { return Array.from({ length: n }, mkCell); }

const gPctShort: Cell[] = mkBuckets(NP);
const gPctLong:  Cell[] = mkBuckets(NP);
const gAtrShort: Cell[] = mkBuckets(NA);
const gAtrLong:  Cell[] = mkBuckets(NA);

const gTotalShort = mkCell();
const gTotalLong  = mkCell();

// Para varianza inter-símbolo: guardar WR(bucket) × símbolo
// symPctWR[bi][si] = WR% o NaN
const symPctWR_short: Array<Array<number>> = Array.from({ length: NP }, () => new Array(SYMBOLS.length).fill(NaN));
const symPctWR_long:  Array<Array<number>> = Array.from({ length: NP }, () => new Array(SYMBOLS.length).fill(NaN));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

function windowHighLow(bars4h: Candle[], sigTs: number, nBars: number) {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const startIdx = Math.max(0, endIdx - nBars + 1);
  const slice = bars4h.slice(startIdx, endIdx + 1);
  return {
    high: Math.max(...slice.map(b => b.h)),
    low:  Math.min(...slice.map(b => b.l)),
  };
}

function atr4hAt(bars4h: Candle[], sigTs: number, period = 14): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const start = Math.max(0, endIdx - period * 2);
  const slice = bars4h.slice(start, endIdx + 1);
  const atrArr = calcAtr(slice, period);
  return atrArr[atrArr.length - 1] ?? 0;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

interface SymResult {
  pctShort: Cell[];
  pctLong:  Cell[];
  atrShort: Cell[];
  atrLong:  Cell[];
  totShort: Cell;
  totLong:  Cell;
}

async function runSym(sym: string): Promise<SymResult> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, OOS_TO),
  ]);

  const empty = (): SymResult => ({
    pctShort: mkBuckets(NP), pctLong:  mkBuckets(NP),
    atrShort: mkBuckets(NA), atrLong:  mkBuckets(NA),
    totShort: mkCell(),      totLong:  mkCell(),
  });

  if (b15m.length < 200) return empty();

  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs        = scanSignals(b15m, map4h, map1h, { from: OOS_FROM, to: OOS_TO });

  const res = empty();

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;
    const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
    const ev_c     = evaluateCIMA(sig, prevPeak);
    if (!ev_c.gate) continue;

    const sim = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (sim.result === 'OPEN') continue;
    const result = sim.result as 'TP' | 'SL';
    const entry  = sim.entryPrice;

    const { high, low } = windowHighLow(b4h, sig.ts, WIN_BARS);
    const atr4h         = atr4hAt(b4h, sig.ts);

    const isShort = sig.dir === 'SHORT';

    // Métrica % raw
    let pctDist: number;
    if (isShort) {
      pctDist = high > 0 ? Math.abs((entry - high) / high * 100) : 0;
    } else {
      pctDist = low > 0  ? Math.abs((entry - low)  / low  * 100) : 0;
    }

    // Métrica ATR-normalizada (distancia absoluta / ATR4h)
    const extreme  = isShort ? high : low;
    const atrUnits = atr4h > 0 ? Math.abs(entry - extreme) / atr4h : 0;

    const pBi = bIdx(pctDist, PCT_BUCKETS);
    const aBi = bIdx(atrUnits, ATR_BUCKETS);

    if (isShort) {
      addCell(res.pctShort[pBi], result);
      addCell(res.atrShort[aBi], result);
      addCell(res.totShort, result);
      addCell(gPctShort[pBi], result);
      addCell(gAtrShort[aBi], result);
      addCell(gTotalShort, result);
    } else {
      addCell(res.pctLong[pBi], result);
      addCell(res.atrLong[aBi], result);
      addCell(res.totLong, result);
      addCell(gPctLong[pBi], result);
      addCell(gAtrLong[aBi], result);
      addCell(gTotalLong, result);
    }
  }

  return res;
}

// ─── Formateo ─────────────────────────────────────────────────────────────────

function fRow(label: string, c: Cell, ref: number) {
  const n = nn(c);
  const w = wr(c);
  const e = ev(c);
  const d = !isNaN(w) && n > 0 ? w - ref : NaN;
  const f = n === 0 ? '─' : w >= 72 ? '✅' : w >= 66 ? '⚠️ ' : '🚫';
  return (
    `  ${label.padEnd(11)}` +
    `  ${String(n).padStart(5)}` +
    `  ${isNaN(w) ? '  ──── ' : (w.toFixed(1)+'%').padStart(7)}` +
    `  ${isNaN(e) ? '  ──── ' : e.toFixed(3).padStart(7)}` +
    `  ${isNaN(d) ? '    ── ' : ((d>=0?'+':'')+d.toFixed(1)+'pp').padStart(8)}` +
    `  ${f}`
  );
}

function hdr() {
  return `  ${'Bucket'.padEnd(11)}  ${'n'.padStart(5)}  ${'WR%'.padStart(7)}  ${'EV'.padStart(7)}  ${'Δ WR'.padStart(8)}  Flag`;
}

// ─── Varianza inter-símbolo ───────────────────────────────────────────────────

function printVarianceTable(
  label:   string,
  symWR:   number[][],         // [bi][si]
  buckets: { label: string }[],
  symNames: string[],
) {
  const SEP = '─'.repeat(14 + symNames.length * 8);
  console.log(`\n── Varianza inter-símbolo: ${label} ──`);
  console.log(SEP);

  // Header
  let hLine = `  ${'Bucket'.padEnd(11)} `;
  for (const s of symNames) hLine += s.replace('USDT','').padStart(7) + ' ';
  hLine += '  σ(WR)';
  console.log(hLine);
  console.log(`  ${'─'.repeat(hLine.length - 2)}`);

  for (let bi = 0; bi < buckets.length; bi++) {
    const vals = symWR[bi].filter(v => !isNaN(v) && v > 0);
    const mean = vals.length ? vals.reduce((a,b) => a+b, 0) / vals.length : NaN;
    const std  = vals.length > 1
      ? Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length)
      : NaN;

    let row = `  ${buckets[bi].label.padEnd(11)} `;
    for (let si = 0; si < symNames.length; si++) {
      const v = symWR[bi][si];
      row += isNaN(v) ? '    ─── ' : (v.toFixed(0)+'%').padStart(7) + ' ';
    }
    row += `  ${isNaN(std) ? ' ─' : std.toFixed(1)+'pp'}`;
    console.log(row);
  }
  console.log(SEP);
  console.log(`  σ(WR) = desviación estándar del WR% entre símbolos en ese bucket`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const SEP  = '─'.repeat(72);
  const SEP2 = '═'.repeat(72);

  console.log(`\nh74 — Drop from Extreme: simétrico (SHORT+LONG) + ATR-normalizado`);
  console.log(`  16 símbolos | OOS 2024-H2→2025 | CIMA gate≥3 | ventana 30d`);
  console.log(`  SHORT: dropFromHigh | LONG: riseFromLow | ATR units = drop / ATR4h\n`);

  const allResults: SymResult[] = [];

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}... `);
    const r = await runSym(sym);
    allResults.push(r);

    // Guardar WR por bucket para varianza
    for (let bi = 0; bi < NP; bi++) {
      symPctWR_short[bi][i] = wr(r.pctShort[bi]);
      symPctWR_long[bi][i]  = wr(r.pctLong[bi]);
    }

    const ns = nn(r.totShort);
    const nl = nn(r.totLong);
    console.log(`ok  SHORT n=${ns} WR=${isNaN(wr(r.totShort))?'─':wr(r.totShort).toFixed(1)+'%'}  LONG n=${nl} WR=${isNaN(wr(r.totLong))?'─':wr(r.totLong).toFixed(1)+'%'}`);
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  // ─── CONSOLIDADO SHORT ────────────────────────────────────────────────────
  const refS = wr(gTotalShort);
  const refL = wr(gTotalLong);

  console.log(`\n${SEP2}`);
  console.log(` h74 — CONSOLIDADO 16 SÍMBOLOS | OOS | CIMA gate≥3`);
  console.log(`${SEP2}`);
  console.log(` Total SHORT: n=${nn(gTotalShort)}  WR=${isNaN(refS)?'─':refS.toFixed(1)+'%'}  EV=${isNaN(ev(gTotalShort))?'─':ev(gTotalShort).toFixed(3)}`);
  console.log(` Total LONG:  n=${nn(gTotalLong)}  WR=${isNaN(refL)?'─':refL.toFixed(1)+'%'}  EV=${isNaN(ev(gTotalLong))?'─':ev(gTotalLong).toFixed(3)}`);

  console.log(`\n── SHORT: dropFromHigh % raw (ventana 30d) ──`);
  console.log(SEP);
  console.log(hdr());
  console.log(`  ${'─'.repeat(58)}`);
  for (let bi = 0; bi < NP; bi++) console.log(fRow(PCT_BUCKETS[bi].label, gPctShort[bi], refS));

  console.log(`\n── SHORT: dropFromHigh en ATR units ──`);
  console.log(SEP);
  console.log(hdr());
  console.log(`  ${'─'.repeat(58)}`);
  for (let bi = 0; bi < NA; bi++) console.log(fRow(ATR_BUCKETS[bi].label, gAtrShort[bi], refS));

  console.log(`\n── LONG: riseFromLow % raw (ventana 30d) ──`);
  console.log(SEP);
  console.log(hdr());
  console.log(`  ${'─'.repeat(58)}`);
  if (nn(gTotalLong) === 0) {
    console.log(`  (Sin señales LONG en este período — CIMA es predominantemente SHORT)`);
  } else {
    for (let bi = 0; bi < NP; bi++) console.log(fRow(PCT_BUCKETS[bi].label, gPctLong[bi], refL));
  }

  console.log(`\n── LONG: riseFromLow en ATR units ──`);
  console.log(SEP);
  if (nn(gTotalLong) === 0) {
    console.log(`  (Sin señales LONG)`);
  } else {
    console.log(hdr());
    console.log(`  ${'─'.repeat(58)}`);
    for (let bi = 0; bi < NA; bi++) console.log(fRow(ATR_BUCKETS[bi].label, gAtrLong[bi], refL));
  }

  // ─── VARIANZA INTER-SÍMBOLO ───────────────────────────────────────────────
  const shortAbbr = SYMBOLS.map(s => s.replace('USDT','').slice(0,5));
  printVarianceTable('SHORT % raw', symPctWR_short, PCT_BUCKETS, shortAbbr);
  if (nn(gTotalLong) > 0) {
    printVarianceTable('LONG % raw', symPctWR_long, PCT_BUCKETS, shortAbbr);
  }

  // ─── Comparativa % vs ATR (monotonía y σ) ────────────────────────────────
  console.log(`\n── Comparativa % raw vs ATR-normalizado (SHORT) ──`);
  console.log(SEP);
  console.log(`  Métrica       Monotonía (WR decrece con distancia?)   σ entre buckets`);
  console.log(`  ${'─'.repeat(60)}`);

  // Monotonía % raw (SHORT)
  const pctWRs   = gPctShort.map(c => wr(c)).filter(v => !isNaN(v));
  const atrWRs   = gAtrShort.map(c => wr(c)).filter(v => !isNaN(v));
  const isPctMono = pctWRs.every((v, i) => i === 0 || v <= pctWRs[i-1] + 2);
  const isAtrMono = atrWRs.every((v, i) => i === 0 || v <= atrWRs[i-1] + 2);
  const pctRange  = Math.max(...pctWRs) - Math.min(...pctWRs);
  const atrRange  = Math.max(...atrWRs) - Math.min(...atrWRs);

  console.log(`  % raw         ${isPctMono ? '✅ sí (degradación consistente)' : '⚠️  no perfecta'}         Rango=${pctRange.toFixed(1)}pp`);
  console.log(`  ATR units     ${isAtrMono ? '✅ sí (degradación consistente)' : '⚠️  no perfecta'}         Rango=${atrRange.toFixed(1)}pp`);
  console.log(`\n  Rango mayor → la métrica discrimina más entre señales buenas y malas.`);
  console.log(`  Si ATR tiene mayor rango → normalizar por volatilidad agrega valor.`);
  console.log(`  Si son similares → el % simple es suficiente (más fácil de implementar).`);

  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
