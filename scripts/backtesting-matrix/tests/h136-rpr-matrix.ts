/**
 * h136 — RPR Matrix: análisis 1D / 2D / 3D de RSI Percentile Rank
 *
 * Lookbacks fundamentados en la estructura temporal del sistema:
 *   RPR(24)  = 1 día   = 1 rotación completa del contexto 4h (6 velas × 4h)
 *   RPR(120) = 5 días  = 1 semana de trading
 *   RPR(500) = ~3 sem  = régimen de swing (Constance Brown)
 *
 * Estructura de análisis en capas:
 *   Capa 1 — 1D: cada lookback por separado, bins 10pp, granularidad fina
 *   Capa 2 — 2D: pares de lookbacks, tercios (LOW<33 / MID 33-66 / HIGH>66)
 *   Capa 3 — 3D: los tres juntos, tercios, solo celdas N≥5
 *
 * No se asumen condiciones "buenas" a priori — el dato define el semáforo.
 *
 * 3 símbolos: SOL, ETH, AVAX
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';

const SYMBOLS   = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM      = Date.UTC(2024, 5, 1);
const TO        = Date.now();
const OOS_FROM  = Date.UTC(2024, 11, 1);

// Lookbacks fundamentados en estructura temporal del sistema
const LB_DAY  = 24;   // 1 día — 1 rotación del contexto 4h
const LB_WEEK = 120;  // 1 semana de trading
const LB_SWING = 500; // régimen de swing (~3 semanas)

const H4 = 14_400_000;
const H1 =  3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}
function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2; if (distPct < -1) return +1;
    if (distPct <  0) return  0; return -1;
  } else {
    if (distPct >  3) return +2; if (distPct >  1) return +1;
    if (distPct > -1) return  0; if (distPct > -3) return -1; return -2;
  }
}

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
const nb = (): Bucket => ({ n:0, tp:0, sl:0, lock:0, oosN:0, oosTP:0, oosSL:0, oosLOCK:0 });
function add(b: Bucket, outcome: string, oos: boolean) {
  b.n++; if (oos) b.oosN++;
  if (outcome==='TP')   { b.tp++;   if (oos) b.oosTP++;   }
  if (outcome==='SL')   { b.sl++;   if (oos) b.oosSL++;   }
  if (outcome==='LOCK') { b.lock++; if (oos) b.oosLOCK++; }
}
const oosWr = (b: Bucket) => b.oosN ? (b.oosTP + b.oosLOCK) / b.oosN * 100 : NaN;
const isWr  = (b: Bucket) => b.n    ? (b.tp    + b.lock)    / b.n    * 100 : NaN;

// Bin 10pp: 0→"0-10", 10→"10-20", ...
function bin10(pr: number): number { return Math.floor(pr / 10) * 10; }

// Tercio: 0=LOW(<33), 1=MID(33-66), 2=HIGH(≥66)
function tercio(pr: number): 0|1|2 {
  if (pr < 33) return 0;
  if (pr < 66) return 1;
  return 2;
}
const TERCIO_LABEL = ['LOW(<33)', 'MID(33-66)', 'HIGH(≥66)'];
const TERCIO_SHORT = ['L', 'M', 'H'];

// ─── Estructuras de acumulación ───────────────────────────────────────────────

// 1D: [bin10] → {short, long}
type Dim1Map = Record<number, { short: Bucket; long: Bucket }>;

// 2D: pares de lookbacks → [tA][tB][dir]  (tA, tB = tercio 0/1/2)
type Dim2Map = Record<number, Record<number, { short: Bucket; long: Bucket }>>;

// 3D: [tDay][tWeek][tSwing][dir]
type Dim3Map = Record<string, { short: Bucket; long: Bucket }>;

function dim3Key(td: number, tw: number, ts_: number): string {
  return `${td}${tw}${ts_}`;
}

// ─── Resultados por símbolo ────────────────────────────────────────────────────
interface TradeRecord {
  dir: 'SHORT'|'LONG';
  outcome: string;
  oos: boolean;
  rprDay: number;
  rprWeek: number;
  rprSwing: number;
}

interface SymResult {
  symbol: string;
  refShort: number;
  refLong: number;
  trades: TradeRecord[];
  d1: { day: Dim1Map; week: Dim1Map; swing: Dim1Map };
  d2: { dw: Dim2Map; ds: Dim2Map; ws: Dim2Map };
  d3: Dim3Map;
}

async function runSymbol(symbol: string): Promise<SymResult> {
  console.log(`\n${'═'.repeat(72)}\n ${symbol}\n${'═'.repeat(72)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const closes1h = c1h.map(c => c.c);
  const rsi1h    = calcWilderRsi(closes1h);
  const rprDay   = calcRsiPercentileRank(rsi1h, LB_DAY);
  const rprWeek  = calcRsiPercentileRank(rsi1h, LB_WEEK);
  const rprSwing = calcRsiPercentileRank(rsi1h, LB_SWING);

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // Baseline separado por dir
  const baseShort = nb(), baseLong = nb();
  let busyBase = 0;

  // 1D — para cada lookback, bins de 10pp (inicialización lazy en getD1)
  const d1: SymResult['d1'] = {
    day:   {} as Dim1Map,
    week:  {} as Dim1Map,
    swing: {} as Dim1Map,
  };
  const getD1 = (map: Dim1Map, bin: number) => {
    if (!map[bin]) map[bin] = { short: nb(), long: nb() };
    return map[bin];
  };
  let busyD1day = 0, busyD1week = 0, busyD1swing = 0;

  // 2D — pares, tercios
  const newD2 = (): Dim2Map => {
    const m: Dim2Map = {};
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      m[a * 3 + b] = { short: nb(), long: nb() };
    }
    return m;
  };
  const d2 = { dw: newD2(), ds: newD2(), ws: newD2() };
  let busyDW = 0, busyDS = 0, busyWS = 0;

  // 3D
  const d3: Dim3Map = {};
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
    d3[dim3Key(a, b, c)] = { short: nb(), long: nb() };
  }
  let busyD3 = 0;

  const trades: TradeRecord[] = [];

  for (const sig of signals) {
    if (!sig.anchorFired) continue;
    if (sig.mechanism==='CIMA' && (sig.effectiveDrop??0)<5) continue;
    if (sig.mechanism==='M1A'  && sig.obDistPct!==undefined && sig.obDistPct<0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const dir = sig.dir as 'SHORT'|'LONG';
    const oos = sig.ts >= OOS_FROM;
    const s1 = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir)
              + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1 < 2) continue;

    const ts1h  = alignTo1h(sig.ts - H1);
    const idx1h = ts1hToIdx.get(ts1h);
    if (idx1h === undefined) continue;

    const rd = rprDay[idx1h], rw = rprWeek[idx1h], rs = rprSwing[idx1h];
    if (isNaN(rd) || isNaN(rw) || isNaN(rs)) continue;

    const td = tercio(rd), tw = tercio(rw), ts_ = tercio(rs);
    const bd = bin10(rd), bw = bin10(rw), bs_ = bin10(rs);

    // cachear simulación
    let simResult: { outcome: string; exitTs: number } | null | undefined = undefined;
    const simulate = async () => {
      if (simResult !== undefined) return simResult;
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result!=='ENTERED') { simResult = null; return null; }
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome==='OPEN') { simResult = null; return null; }
      simResult = { outcome: wf.outcome, exitTs: wf.exitTs??0 };
      return simResult;
    };

    // baseline
    if (sig.ts >= busyBase) {
      const r = await simulate();
      if (r) {
        busyBase = r.exitTs;
        add(dir==='SHORT' ? baseShort : baseLong, r.outcome, oos);
        trades.push({ dir, outcome: r.outcome, oos, rprDay: rd, rprWeek: rw, rprSwing: rs });
      }
    }

    // 1D day
    if (sig.ts >= busyD1day) {
      const r = await simulate();
      if (r) { busyD1day = r.exitTs; add(getD1(d1.day, bd)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }
    // 1D week
    if (sig.ts >= busyD1week) {
      const r = await simulate();
      if (r) { busyD1week = r.exitTs; add(getD1(d1.week, bw)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }
    // 1D swing
    if (sig.ts >= busyD1swing) {
      const r = await simulate();
      if (r) { busyD1swing = r.exitTs; add(getD1(d1.swing, bs_)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }

    // 2D DW
    if (sig.ts >= busyDW) {
      const r = await simulate();
      if (r) { busyDW = r.exitTs; add(d2.dw[td*3+tw][dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }
    // 2D DS
    if (sig.ts >= busyDS) {
      const r = await simulate();
      if (r) { busyDS = r.exitTs; add(d2.ds[td*3+ts_][dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }
    // 2D WS
    if (sig.ts >= busyWS) {
      const r = await simulate();
      if (r) { busyWS = r.exitTs; add(d2.ws[tw*3+ts_][dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }

    // 3D
    if (sig.ts >= busyD3) {
      const r = await simulate();
      if (r) { busyD3 = r.exitTs; add(d3[dim3Key(td, tw, ts_)][dir==='SHORT'?'short':'long'], r.outcome, oos); }
    }
  }

  const refS = oosWr(baseShort), refL = oosWr(baseLong);
  console.log(`  BASELINE  SHORT: OOS N=${baseShort.oosN} WR=${isNaN(refS)?'N/A':refS.toFixed(1)+'%'}   LONG: OOS N=${baseLong.oosN} WR=${isNaN(refL)?'N/A':refL.toFixed(1)+'%'}`);

  const fmtCell = (b: Bucket, ref: number, minN = 3) => {
    if (b.oosN < minN) return '   --';
    const w = oosWr(b);
    if (isNaN(w)) return '   --';
    const d = w - ref;
    return `${w.toFixed(0)}%(${d>=0?'+':''}${d.toFixed(0)})`;
  };

  // ── CAPA 1 — 1D ────────────────────────────────────────────────────────────
  const print1D = (label: string, map: Dim1Map, ref_s: number, ref_l: number) => {
    console.log(`\n  ── 1D ${label} ──`);
    console.log(`  ${'Bin'.padEnd(7)} │ ${'SHORT OOS'.padStart(14)} ${'N'.padStart(4)} │ ${'LONG OOS'.padStart(14)} ${'N'.padStart(4)}`);
    console.log(`  ${'─'.repeat(7)}─┼─${'─'.repeat(19)}─┼─${'─'.repeat(19)}`);
    const bins = Object.keys(map).map(Number).sort((a,b) => a-b);
    for (const b of bins) {
      const { short: s, long: l } = map[b];
      if (s.oosN + l.oosN < 3) continue;
      const sw = oosWr(s), lw = oosWr(l);
      const sd = !isNaN(sw) ? ((sw-ref_s>=0?'+':'')+(sw-ref_s).toFixed(1)+'pp') : '    ---';
      const ld = !isNaN(lw) ? ((lw-ref_l>=0?'+':'')+(lw-ref_l).toFixed(1)+'pp') : '    ---';
      const ss = (isNaN(sw)?'  N/A':sw.toFixed(1)+'%').padStart(6);
      const ls = (isNaN(lw)?'  N/A':lw.toFixed(1)+'%').padStart(6);
      const starS = !isNaN(sw) && sw > ref_s + 5 ? '◀' : ' ';
      const starL = !isNaN(lw) && lw > ref_l + 5 ? '◀' : ' ';
      console.log(`  p${String(b).padStart(2)}-${String(b+10).padStart(3)}  │ ${ss} ${sd.padStart(8)} ${String(s.oosN).padStart(4)} ${starS} │ ${ls} ${ld.padStart(8)} ${String(l.oosN).padStart(4)} ${starL}`);
    }
  };
  print1D(`RPR(${LB_DAY}b=1d)`, d1.day, refS, refL);
  print1D(`RPR(${LB_WEEK}b=1w)`, d1.week, refS, refL);
  print1D(`RPR(${LB_SWING}b=~3w)`, d1.swing, refS, refL);

  // ── CAPA 2 — 2D ────────────────────────────────────────────────────────────
  const print2D = (label: string, map: Dim2Map, rowLabel: string, colLabel: string, ref_s: number, ref_l: number) => {
    console.log(`\n  ── 2D ${label} ── SHORT (ref ${ref_s.toFixed(1)}%) / LONG (ref ${ref_l.toFixed(1)}%)`);
    console.log(`  ${rowLabel.padEnd(12)} │ ${TERCIO_LABEL.map(l => l.padEnd(14)).join(' │ ')}`);
    console.log(`  ${'─'.repeat(12)}─┼─${'─'.repeat(14)}─┼─${'─'.repeat(14)}─┼─${'─'.repeat(14)}`);
    for (let a = 0; a < 3; a++) {
      const rowS = TERCIO_LABEL[a].padEnd(12);
      const cells = [0,1,2].map(b => {
        const cell = map[a*3+b];
        const s = fmtCell(cell.short, ref_s), l = fmtCell(cell.long, ref_l);
        const n = cell.short.oosN + cell.long.oosN;
        return `S:${s} L:${l} N=${n}`.padEnd(14);
      });
      console.log(`  ${rowS} │ ${cells.join(' │ ')}`);
    }
    console.log(`  (filas=${rowLabel}, columnas=${colLabel})`);
  };
  print2D(`Day×Week`, d2.dw, `RPR_day`, `RPR_week`, refS, refL);
  print2D(`Day×Swing`, d2.ds, `RPR_day`, `RPR_swing`, refS, refL);
  print2D(`Week×Swing`, d2.ws, `RPR_week`, `RPR_swing`, refS, refL);

  // ── CAPA 3 — 3D ────────────────────────────────────────────────────────────
  console.log(`\n  ── 3D Day×Week×Swing (L=<33 M=33-66 H=≥66) — solo N≥5 ──`);
  console.log(`  ${'D-W-S'.padEnd(9)} │ ${'SHORT OOS WR'.padStart(13)} ${'N'.padStart(4)} │ ${'LONG OOS WR'.padStart(13)} ${'N'.padStart(4)}`);
  console.log(`  ${'─'.repeat(9)}─┼─${'─'.repeat(18)}─┼─${'─'.repeat(18)}`);

  const rows3D: Array<{ key: string; sw: number; lw: number; sn: number; ln: number; sd: number; ld: number }> = [];
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
    const key = dim3Key(a, b, c);
    const cell = d3[key];
    const sw = oosWr(cell.short), lw = oosWr(cell.long);
    if (cell.short.oosN < 5 && cell.long.oosN < 5) continue;
    rows3D.push({ key: `${TERCIO_SHORT[a]}-${TERCIO_SHORT[b]}-${TERCIO_SHORT[c]}`, sw, lw, sn: cell.short.oosN, ln: cell.long.oosN, sd: sw - refS, ld: lw - refL });
  }
  // ordenar por SHORT WR desc
  rows3D.sort((a, b) => (isNaN(a.sw) ? -999 : a.sw) < (isNaN(b.sw) ? -999 : b.sw) ? 1 : -1);
  for (const r of rows3D) {
    const ss = isNaN(r.sw) ? '       N/A' : `${r.sw.toFixed(1)}%(${r.sd>=0?'+':''}${r.sd.toFixed(1)}pp)`;
    const ls = isNaN(r.lw) ? '       N/A' : `${r.lw.toFixed(1)}%(${r.ld>=0?'+':''}${r.ld.toFixed(1)}pp)`;
    const starS = !isNaN(r.sw) && r.sd > 5 ? ' ◀' : '';
    const starL = !isNaN(r.lw) && r.ld > 5 ? ' ◀' : '';
    console.log(`  ${r.key.padEnd(9)} │ ${ss.padStart(13)} ${String(r.sn).padStart(4)}${starS.padEnd(3)} │ ${ls.padStart(13)} ${String(r.ln).padStart(4)}${starL}`);
  }

  return { symbol, refShort: refS, refLong: refL, trades, d1, d2, d3 };
}

// ─── COMPARATIVA FINAL ─────────────────────────────────────────────────────────

function printCrossSymbol(results: SymResult[]) {
  console.log('\n\n' + '═'.repeat(80));
  console.log(' TABLA CROSS-SÍMBOLO — Combinaciones 3D SHORT con ◀ en ≥2 símbolos');
  console.log('═'.repeat(80));

  // Recolectar todas las celdas 3D con Δ>5pp por símbolo
  const hotCells = new Map<string, Record<string, number>>(); // key → {symbol: wr_delta}
  for (const res of results) {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
      const key = dim3Key(a, b, c);
      const label = `${TERCIO_SHORT[a]}-${TERCIO_SHORT[b]}-${TERCIO_SHORT[c]}`;
      const cell = res.d3[key];
      const sw = oosWr(cell.short);
      const delta = sw - res.refShort;
      if (!isNaN(sw) && delta > 5 && cell.short.oosN >= 5) {
        if (!hotCells.has(label)) hotCells.set(label, {});
        hotCells.get(label)![res.symbol] = delta;
      }
    }
  }

  // Filtrar los que aparecen en ≥2 símbolos
  const universal: string[] = [];
  hotCells.forEach((syms, label) => {
    if (Object.keys(syms).length >= 2) universal.push(label);
  });

  if (universal.length === 0) {
    console.log('  Ninguna combinación 3D SHORT con +5pp en ≥2 símbolos simultáneamente.');
  } else {
    console.log(`  ${'D-W-S'.padEnd(9)} │ ${results.map(r => r.symbol.padStart(16)).join(' │ ')}`);
    for (const label of universal) {
      const syms = hotCells.get(label)!;
      const cols = results.map(r => {
        const d = syms[r.symbol];
        return d !== undefined ? `+${d.toFixed(1)}pp`.padStart(16) : '        ---'.padStart(16);
      });
      console.log(`  ${label.padEnd(9)} │ ${cols.join(' │ ')}`);
    }
  }

  // Top 3 celdas 3D por símbolo (SHORT, N≥5)
  console.log('\n' + '─'.repeat(80));
  console.log(' TOP 3 combinaciones SHORT por símbolo (OOS WR, N≥5)');
  console.log('─'.repeat(80));
  for (const res of results) {
    const tops: Array<{ label: string; wr: number; n: number; delta: number }> = [];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
      const key = dim3Key(a, b, c);
      const cell = res.d3[key];
      const sw = oosWr(cell.short);
      if (!isNaN(sw) && cell.short.oosN >= 5) {
        tops.push({ label: `${TERCIO_SHORT[a]}-${TERCIO_SHORT[b]}-${TERCIO_SHORT[c]}`, wr: sw, n: cell.short.oosN, delta: sw - res.refShort });
      }
    }
    tops.sort((a, b) => b.wr - a.wr);
    const t3 = tops.slice(0, 3);
    console.log(`  ${res.symbol} (baseline ${res.refShort.toFixed(1)}%): ${t3.map(t => `${t.label}=${t.wr.toFixed(1)}%(${t.delta>=0?'+':''}${t.delta.toFixed(1)}pp,N=${t.n})`).join('  |  ')}`);
  }
}

(async () => {
  console.log('h136 — RPR Matrix: análisis 1D / 2D / 3D');
  console.log(`Lookbacks: DAY=${LB_DAY}b | WEEK=${LB_WEEK}b | SWING=${LB_SWING}b`);
  console.log('Tercios: LOW<33 / MID 33-66 / HIGH≥66');
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const results: SymResult[] = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  printCrossSymbol(results);
  console.log('\nFIN h136');
})();
