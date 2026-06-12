/**
 * tests/test-profit/h10b-ppco-thresholds.ts
 *
 * PPCO — Búsqueda exhaustiva de umbrales óptimos.
 *
 * H10 demostró correlación real:
 *   - RSI drop >3pp post-2 velas: +11.5pp WR  (n=8731)
 *   - avgCLV < -0.3:               +7.8pp WR  (n=6438)
 *   - Combo ambos:                 +11.1pp WR  (n=6723)
 *
 * Este test explora:
 *   A. Grid de umbrales RSI drop (1pp a 6pp) × CLV (-0.5 a 0.0)
 *      → tabla WR/N/EV para cada combinación
 *
 *   B. Costo del filtro: ¿cuántas señales descartamos y cuál es su WR?
 *      → "¿estamos filtrando señales malas o también buenas?"
 *
 *   C. Análisis por vela: ¿es mejor usar vela M1+1 sola o M1+1 Y M1+2?
 *      → comparar: solo post1, solo post2, promedio post2, máx post2
 *
 *   D. Desglose por mecanismo (A vs B) y dirección (SHORT vs LONG)
 *      → el filtro puede ser más potente en algunos sub-grupos
 *
 *   E. Estabilidad temporal: IS (2024-06 → 2025-06) vs OOS (2025-06 → hoy)
 *      → validar que el edge no es overfitting al período
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h10b-ppco-thresholds.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import {
  build4hContextMap, build1hContextMap,
} from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, calcAtrRatio,
} from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

function clv(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  return range === 0 ? 0 : (2 * bar.c - bar.l - bar.h) / range;
}

// ─── Trade record con todas las métricas ──────────────────────────────────────

interface TradeRec {
  win: boolean; sl: number;
  ts: number; dir: 'SHORT' | 'LONG'; mec: 'A' | 'B';
  // post-peak metrics
  clv1: number; clv2: number; clv3: number; clv4: number;
  avgClv2: number; avgClv4: number;
  maxClv2: number;  // peor (más positivo) de las 2 primeras
  rsiDrop1: number; rsiDrop2: number; rsiDrop3: number;
  rvol1: number; rvol2: number; rvolDecay: number;
  clvNeg4: number;  // count CLV < -0.3 en 4 velas
}

// ─── Extractor post-peak ──────────────────────────────────────────────────────

function extractPP(
  m1Idx: number,
  m1Rsi: number,
  bars: { h: number; l: number; c: number; v: number }[],
  rsi: number[],
): Omit<TradeRec, 'win'|'sl'|'ts'|'dir'|'mec'> | null {
  if (m1Idx + 4 >= bars.length) return null;
  if (m1Idx < 20) return null;
  const vol20 = bars.slice(m1Idx - 20, m1Idx).map(b => b.v);
  const avg20 = vol20.reduce((a, b) => a + b, 0) / 20;
  if (avg20 === 0) return null;

  const b = [1,2,3,4].map(k => bars[m1Idx + k]);
  const r = [1,2,3,4].map(k => rsi[m1Idx + k]);
  if (b.some(x => !x) || r.some(x => isNaN(x))) return null;

  const c = b.map(clv);
  const rv = b.map(x => x.v / avg20);

  return {
    clv1: c[0], clv2: c[1], clv3: c[2], clv4: c[3],
    avgClv2: (c[0] + c[1]) / 2,
    avgClv4: (c[0] + c[1] + c[2] + c[3]) / 4,
    maxClv2: Math.max(c[0], c[1]),
    rsiDrop1: m1Rsi - r[0],
    rsiDrop2: m1Rsi - r[1],
    rsiDrop3: m1Rsi - r[2],
    rvol1: rv[0], rvol2: rv[1],
    rvolDecay: rv[0] > 0 ? rv[1] / rv[0] : 1,
    clvNeg4: c.filter(x => x < -0.3).length,
  };
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(76));
  console.log(' H10b — PPCO: Búsqueda exhaustiva de umbrales');
  console.log(' Período IS: 2024-06-01 → 2025-06-01');
  console.log(' Período OOS: 2025-06-01 → hoy');
  console.log('═'.repeat(76) + '\n');

  const all: TradeRec[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? r1h <= 55 : r1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    let n = 0;
    for (const [mec, sigs] of [['A', sigA], ['B', sigB]] as ['A'|'B', typeof sigA][]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
        const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (sim.result === 'OPEN') continue;
        const pp = extractPP(sig.m1Idx, sig.m1Rsi, bars15m, rsi15m);
        if (!pp) continue;
        all.push({
          win: sim.result === 'TP',
          sl: Math.max(sim.slDistPct, SL_FLOOR),
          ts: sig.ts, dir: sig.dir, mec,
          ...pp,
        });
        n++;
      }
    }
    console.log(`n=${n}`);
  }

  const base = mk();
  for (const t of all) add(base, t.sl, t.win);

  const baseWr = wrN(base);
  console.log(`\n  Total: ${all.length} trades | WR base: ${wr(base)} | EV: ${ev(base)}\n`);

  // ─── A. Grid RSI drop × CLV ───────────────────────────────────────────────

  const RSI_THRESHOLDS = [1, 2, 3, 4, 5, 6];
  const CLV_THRESHOLDS = [-0.5, -0.4, -0.3, -0.2, -0.1, 0.0];

  console.log('═'.repeat(76));
  console.log(' A. GRID: RSI drop (post-2 velas) × avgCLV (post-2 velas)');
  console.log(' Celda: WR% [n]\n');

  // Header
  process.stdout.write('  rsiDrop\\CLV  ');
  for (const c of CLV_THRESHOLDS) process.stdout.write(` CLV<${c.toFixed(1).padStart(4)}  `);
  console.log();
  console.log('  ' + '─'.repeat(74));

  // Grid: para cada combinación, trades que cumplen AMBAS condiciones
  const gridBest: { rsiThr: number; clvThr: number; wr: number; n: number; ev: number } = {
    rsiThr: 0, clvThr: 0, wr: 0, n: 0, ev: 0,
  };

  for (const rsiThr of RSI_THRESHOLDS) {
    process.stdout.write(`  rsi>${rsiThr}pp      `);
    for (const clvThr of CLV_THRESHOLDS) {
      const b = mk();
      for (const t of all) {
        if (t.rsiDrop2 > rsiThr && t.avgClv2 < clvThr) add(b, t.sl, t.win);
      }
      const w = wrN(b);
      const cell = b.n > 0 ? `${w.toFixed(1)}[${b.n}]` : '  -    ';
      process.stdout.write(` ${cell.padEnd(10)}`);
      if (b.n >= 200 && w > gridBest.wr) {
        const evVal = b.n > 0 ? (b.wins / b.n * 2 - 1) * (b.sumSl / b.n) : 0;
        gridBest.rsiThr = rsiThr; gridBest.clvThr = clvThr;
        gridBest.wr = w; gridBest.n = b.n; gridBest.ev = evVal;
      }
    }
    console.log();
  }

  console.log(`\n  → Mejor combinación (n≥200): RSI>${gridBest.rsiThr}pp AND CLV<${gridBest.clvThr.toFixed(1)}`);
  console.log(`    WR=${gridBest.wr.toFixed(1)}% | n=${gridBest.n} | EV=${gridBest.ev >= 0 ? '+' : ''}${gridBest.ev.toFixed(4)}%`);

  // ─── B. Costo del filtro ──────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(76));
  console.log(' B. COSTO DEL FILTRO: señales descartadas vs conservadas\n');
  console.log('  Filtro                          Pasa               Descarta');
  console.log('  ' + '─'.repeat(70));
  console.log('                              N      WR      EV    N      WR');

  const filterCombos = [
    { label: 'rsiDrop2>2',           fn: (t: TradeRec) => t.rsiDrop2 > 2 },
    { label: 'rsiDrop2>3',           fn: (t: TradeRec) => t.rsiDrop2 > 3 },
    { label: 'rsiDrop2>4',           fn: (t: TradeRec) => t.rsiDrop2 > 4 },
    { label: 'avgCLV2<-0.2',         fn: (t: TradeRec) => t.avgClv2 < -0.2 },
    { label: 'avgCLV2<-0.3',         fn: (t: TradeRec) => t.avgClv2 < -0.3 },
    { label: 'maxCLV2<0.0',          fn: (t: TradeRec) => t.maxClv2 < 0.0 },
    { label: 'maxCLV2<+0.1',         fn: (t: TradeRec) => t.maxClv2 < 0.1 },
    { label: 'rsi>2 AND clv<-0.2',   fn: (t: TradeRec) => t.rsiDrop2 > 2 && t.avgClv2 < -0.2 },
    { label: 'rsi>3 AND clv<-0.2',   fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.2 },
    { label: 'rsi>3 AND clv<-0.3',   fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.3 },
    { label: 'rsi>4 AND clv<-0.2',   fn: (t: TradeRec) => t.rsiDrop2 > 4 && t.avgClv2 < -0.2 },
    { label: 'rsi>2 AND maxClv<0',   fn: (t: TradeRec) => t.rsiDrop2 > 2 && t.maxClv2 < 0.0 },
    { label: 'rsi>3 AND maxClv<0',   fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.maxClv2 < 0.0 },
    { label: 'clvNeg4>=2',           fn: (t: TradeRec) => t.clvNeg4 >= 2 },
    { label: 'clvNeg4>=3',           fn: (t: TradeRec) => t.clvNeg4 >= 3 },
  ];

  for (const { label, fn } of filterCombos) {
    const pass = mk(), disc = mk();
    for (const t of all) { fn(t) ? add(pass, t.sl, t.win) : add(disc, t.sl, t.win); }
    const dWr = wrN(pass) - baseWr;
    const dDisc = wrN(disc);
    console.log(
      `  ${label.padEnd(22)}` +
      `   ${String(pass.n).padStart(5)}  ${wr(pass).padStart(6)}  ${ev(pass).padStart(10)}` +
      `   ${String(disc.n).padStart(5)}  ${wr(disc).padStart(6)}` +
      `  (${dWr >= 0 ? '+' : ''}${dWr.toFixed(1)}pp)`
    );
  }

  // ─── C. Comparar variantes de agregación ─────────────────────────────────

  console.log('\n' + '═'.repeat(76));
  console.log(' C. VARIANTES DE AGREGACIÓN: ¿qué ventana es más predictiva?\n');
  console.log('  Variante                      N      WR      EV       Delta');
  console.log('  ' + '─'.repeat(66));

  const variants: { label: string; fn: (t: TradeRec) => boolean }[] = [
    { label: 'solo CLV1 < -0.3',       fn: t => t.clv1 < -0.3 },
    { label: 'solo CLV2 < -0.3',       fn: t => t.clv2 < -0.3 },
    { label: 'CLV1 AND CLV2 < -0.3',   fn: t => t.clv1 < -0.3 && t.clv2 < -0.3 },
    { label: 'avgCLV2 < -0.3',         fn: t => t.avgClv2 < -0.3 },
    { label: 'avgCLV4 < -0.3',         fn: t => t.avgClv4 < -0.3 },
    { label: 'maxCLV2 < -0.1',         fn: t => t.maxClv2 < -0.1 },
    { label: 'solo rsiDrop1 > 3',      fn: t => t.rsiDrop1 > 3 },
    { label: 'solo rsiDrop2 > 3',      fn: t => t.rsiDrop2 > 3 },
    { label: 'rsiDrop2 > 3 (amplio)',  fn: t => t.rsiDrop2 > 3 },
    { label: 'rsiDrop3 > 4',           fn: t => t.rsiDrop3 > 4 },
    { label: 'rsiDrop2>3 AND clv1<-0.3', fn: t => t.rsiDrop2 > 3 && t.clv1 < -0.3 },
    { label: 'rsiDrop1>2 AND clv1<-0.2', fn: t => t.rsiDrop1 > 2 && t.clv1 < -0.2 },
  ];

  for (const { label, fn } of variants) {
    const b = mk();
    for (const t of all) { if (fn(t)) add(b, t.sl, t.win); }
    const d = wrN(b) - baseWr;
    console.log(
      `  ${label.padEnd(28)}` +
      ` ${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}` +
      `  ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp`
    );
  }

  // ─── D. Desglose por mecanismo y dirección ────────────────────────────────

  console.log('\n' + '═'.repeat(76));
  console.log(' D. DESGLOSE: Mec A vs B y SHORT vs LONG\n');

  const BEST_FILTER = (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.2;

  const groups = [
    { label: 'Mec A — total',    filter: (t: TradeRec) => t.mec === 'A' },
    { label: 'Mec A — con PPCO', filter: (t: TradeRec) => t.mec === 'A' && BEST_FILTER(t) },
    { label: 'Mec B — total',    filter: (t: TradeRec) => t.mec === 'B' },
    { label: 'Mec B — con PPCO', filter: (t: TradeRec) => t.mec === 'B' && BEST_FILTER(t) },
    { label: 'SHORT — total',    filter: (t: TradeRec) => t.dir === 'SHORT' },
    { label: 'SHORT — con PPCO', filter: (t: TradeRec) => t.dir === 'SHORT' && BEST_FILTER(t) },
    { label: 'LONG — total',     filter: (t: TradeRec) => t.dir === 'LONG' },
    { label: 'LONG — con PPCO',  filter: (t: TradeRec) => t.dir === 'LONG' && BEST_FILTER(t) },
  ];

  console.log('  Grupo                        N       WR       EV');
  console.log('  ' + '─'.repeat(55));
  for (const { label, filter } of groups) {
    const b = mk();
    for (const t of all) { if (filter(t)) add(b, t.sl, t.win); }
    const d = wrN(b) - baseWr;
    console.log(
      `  ${label.padEnd(26)} ${String(b.n).padStart(6)}   ${wr(b).padStart(6)}  ${ev(b).padStart(10)}`
      + `  (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp)`
    );
  }

  // ─── E. Estabilidad temporal IS vs OOS ───────────────────────────────────

  console.log('\n' + '═'.repeat(76));
  console.log(' E. ESTABILIDAD TEMPORAL: IS (2024-06→2025-06) vs OOS (2025-06→hoy)\n');

  const IS_THRESHOLDS = [
    { label: 'rsiDrop2>2',          fn: (t: TradeRec) => t.rsiDrop2 > 2 },
    { label: 'rsiDrop2>3',          fn: (t: TradeRec) => t.rsiDrop2 > 3 },
    { label: 'avgCLV2<-0.2',        fn: (t: TradeRec) => t.avgClv2 < -0.2 },
    { label: 'avgCLV2<-0.3',        fn: (t: TradeRec) => t.avgClv2 < -0.3 },
    { label: 'rsi>3 AND clv<-0.2',  fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.2 },
    { label: 'rsi>3 AND clv<-0.3',  fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.3 },
    { label: 'rsi>2 AND maxClv<0',  fn: (t: TradeRec) => t.rsiDrop2 > 2 && t.maxClv2 < 0.0 },
    { label: 'COMPLETO base',       fn: (_: TradeRec) => true },
  ];

  console.log('  Filtro                    IS_WR  IS_n   OOS_WR OOS_n  estable?');
  console.log('  ' + '─'.repeat(68));

  for (const { label, fn } of IS_THRESHOLDS) {
    const is  = mk();
    const oos = mk();
    for (const t of all) {
      const period = t.ts < FROM_OOS ? 'IS' : 'OOS';
      if (!fn(t)) continue;
      if (period === 'IS')  add(is,  t.sl, t.win);
      else                  add(oos, t.sl, t.win);
    }
    const isWr  = wrN(is);
    const oosWr = wrN(oos);
    const diff  = isWr - oosWr;
    const stable = Math.abs(diff) < 5 ? '✓' : Math.abs(diff) < 10 ? '~' : '✗';
    console.log(
      `  ${label.padEnd(24)}  ${wr(is).padStart(6)} ${String(is.n).padStart(5)}   ${wr(oos).padStart(6)} ${String(oos.n).padStart(5)}` +
      `  ${stable} (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp IS-OOS)`
    );
  }

  // ─── Resumen final ────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(76));
  console.log(' RESUMEN FINAL — RECOMENDACIÓN DE IMPLEMENTACIÓN\n');

  // Recalcular el mejor filtro para el resumen
  const FILTERS_RANKED = [
    { label: 'rsiDrop2>3 AND avgCLV2<-0.2', fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.2 },
    { label: 'rsiDrop2>3 AND avgCLV2<-0.3', fn: (t: TradeRec) => t.rsiDrop2 > 3 && t.avgClv2 < -0.3 },
    { label: 'rsiDrop2>4 AND avgCLV2<-0.2', fn: (t: TradeRec) => t.rsiDrop2 > 4 && t.avgClv2 < -0.2 },
    { label: 'rsiDrop2>2 AND avgCLV2<-0.2', fn: (t: TradeRec) => t.rsiDrop2 > 2 && t.avgClv2 < -0.2 },
    { label: 'rsiDrop2>3',                  fn: (t: TradeRec) => t.rsiDrop2 > 3 },
    { label: 'avgCLV2<-0.3',                fn: (t: TradeRec) => t.avgClv2 < -0.3 },
  ];

  let bestLabel = '', bestWrN = 0, bestN = 0, bestEv = 0;
  let bestDiscN = 0, bestDiscWr = 0;

  for (const { label, fn } of FILTERS_RANKED) {
    const pass = mk(), disc = mk();
    const is_p = mk(), oos_p = mk();
    for (const t of all) {
      if (fn(t)) {
        add(pass, t.sl, t.win);
        t.ts < FROM_OOS ? add(is_p, t.sl, t.win) : add(oos_p, t.sl, t.win);
      } else {
        add(disc, t.sl, t.win);
      }
    }
    const passWr = wrN(pass);
    const isOosDiff = Math.abs(wrN(is_p) - wrN(oos_p));
    const evVal = pass.n > 0 ? (pass.wins / pass.n * 2 - 1) * (pass.sumSl / pass.n) : 0;
    if (passWr > bestWrN && pass.n >= 300 && isOosDiff < 8) {
      bestLabel = label; bestWrN = passWr; bestN = pass.n; bestEv = evVal;
      bestDiscN = disc.n; bestDiscWr = wrN(disc);
    }
  }

  if (bestLabel) {
    const retainPct = (bestN / all.length * 100).toFixed(1);
    console.log(`  Filtro recomendado: ${bestLabel}`);
    console.log(`  Señales que pasan:  ${bestN} (${retainPct}% del universo)`);
    console.log(`  WR con filtro:      ${bestWrN.toFixed(1)}%  (+${(bestWrN - baseWr).toFixed(1)}pp vs base)`);
    console.log(`  EV con filtro:      ${bestEv >= 0 ? '+' : ''}${bestEv.toFixed(4)}%`);
    console.log(`  Señales descartadas: ${bestDiscN}  WR descartadas: ${bestDiscWr.toFixed(1)}%`);
    console.log(`  (descartamos señales con WR ${bestDiscWr.toFixed(1)}% — ${(baseWr - bestDiscWr).toFixed(1)}pp por debajo del base)`);
    console.log();
    if (bestWrN - baseWr > 5 && bestDiscWr < baseWr - 3) {
      console.log('  ✅ IMPLEMENTAR como filtro en producción:');
      console.log('     En FailureSwingEntryService, tras detectar M1, esperar');
      console.log('     cierre de vela M1+1. Si rsiDrop y CLV no cumplen → delay');
      console.log('     hasta M1+2. Si tampoco cumple → no activar Trigger.');
    } else {
      console.log('  ⚠️  Edge moderado — implementar como OBSERVADOR primero.');
      console.log('     Activar como filtro duro solo cuando tengamos 50+ trades reales.');
    }
  }

  console.log('\n' + '═'.repeat(76) + '\n');
}

run().catch(console.error);
