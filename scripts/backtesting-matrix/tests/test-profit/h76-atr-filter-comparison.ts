/**
 * h76 — Comparativa 3 configs: baseline vs DISCARD vs 5-tiers
 *
 * Datos de partida (h75, OOS 16 símbolos, CIMA SHORT):
 *   score=3: n=7003 WR=64.5% | score=4: n=2590 WR=73.8%
 *   score=3 + 12+ATR (DISCARD): n=2339 WR=60.8%
 *
 * Las 3 configs a comparar:
 *
 *   A) BASELINE (actual h71)
 *      score=3 → capitalRatio=0.70
 *      score=4 → capitalRatio=1.00
 *
 *   B) DISCARD_ONLY
 *      score=3 + ≤12ATR → capitalRatio=0.70
 *      score=3 + 12+ATR → capitalRatio=0.00  ← único cambio
 *      score=4 → capitalRatio=1.00
 *
 *   C) FIVE_TIERS
 *      PREMIUM+ score=4 + ≤2ATR   → capitalRatio=1.30
 *      PREMIUM  score=4 + 2-12ATR → capitalRatio=1.00
 *      PREMIUM- score=4 + 12+ATR  → capitalRatio=0.70  (baja 1 tier)
 *      BASE+    score=3 + ≤4ATR   → capitalRatio=0.70  (sin cambio)
 *      BASE     score=3 + 4-12ATR → capitalRatio=0.50  (baja)
 *      DISCARD  score=3 + 12+ATR  → capitalRatio=0.00
 *
 * Métricas de comparativa:
 *   - n operaciones ejecutadas (cuántas señales se usan)
 *   - WR% (win rate real)
 *   - EV puro (sin capital, solo RR)
 *   - EV ponderado por capitalRatio (proxy de rentabilidad relativa)
 *   - % señales descartadas vs baseline
 *
 * Período: OOS 2024-06-01 → 2025-12-31 | 16 símbolos | CIMA gate≥3 | SHORT
 * También incluye M1A para ver impacto en el sistema completo.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h76-atr-filter-comparison.ts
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
const WIN_BARS   = 168;

// ─── Capital ratios ───────────────────────────────────────────────────────────

function capitalBaseline(score: number): number {
  return score >= 4 ? 1.00 : score === 3 ? 0.70 : 0.00;
}

function capitalDiscard(score: number, atrU: number): number {
  if (score >= 4) return 1.00;
  if (score === 3 && atrU > 12) return 0.00;  // único cambio
  return 0.70;
}

function capitalFiveTiers(score: number, atrU: number): number {
  if (score >= 4) {
    if (atrU <= 2)  return 1.30;
    if (atrU <= 12) return 1.00;
    return 0.70;                   // score=4 + 12+ATR baja a "premium-"
  }
  if (score === 3) {
    if (atrU > 12)  return 0.00;   // DISCARD
    if (atrU <= 4)  return 0.70;   // BASE+ (sin cambio)
    return 0.50;                   // BASE normal baja a 0.50
  }
  return 0.00;
}

// ─── Cell ─────────────────────────────────────────────────────────────────────

interface Cell {
  tp: number; sl: number;
  evPuro: number;          // suma EV sin capital
  evPonderado: number;     // suma EV × capitalRatio
  capitalDesplegado: number; // suma capitalRatio de trades ejecutados
}
const mkCell = (): Cell => ({ tp: 0, sl: 0, evPuro: 0, evPonderado: 0, capitalDesplegado: 0 });

function add(c: Cell, r: 'TP' | 'SL', cap: number) {
  if (cap === 0) return;  // DISCARD
  const pnl = r === 'TP' ? RR : -1;
  if (r === 'TP') c.tp++; else c.sl++;
  c.evPuro        += pnl;
  c.evPonderado   += pnl * cap;
  c.capitalDesplegado += cap;
}

const nn  = (c: Cell) => c.tp + c.sl;
const wr  = (c: Cell) => { const n = nn(c); return n ? c.tp / n * 100 : NaN; };
const evP = (c: Cell) => { const n = nn(c); return n ? c.evPuro / n : NaN; };
const evW = (c: Cell) => { return c.capitalDesplegado > 0 ? c.evPonderado / c.capitalDesplegado : NaN; };

// ─── Acumuladores ─────────────────────────────────────────────────────────────

// 3 configs × (total | score3 | score4 | score3_discard)
interface ConfigCells {
  total:    Cell;
  score3:   Cell;
  score4:   Cell;
  discarded: number;  // señales vetadas (cap=0)
}
const mkCfg = (): ConfigCells => ({
  total: mkCell(), score3: mkCell(), score4: mkCell(), discarded: 0,
});

const cfgA = mkCfg();  // BASELINE
const cfgB = mkCfg();  // DISCARD_ONLY
const cfgC = mkCfg();  // FIVE_TIERS

// Totales de señales procesadas (incluyendo descartadas)
let totalSignals = 0;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

function windowHigh(bars4h: Candle[], sigTs: number, nBars: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const start = Math.max(0, endIdx - nBars + 1);
  const slice = bars4h.slice(start, endIdx + 1);
  return Math.max(...slice.map(b => b.h));
}

function atr4hAt(bars4h: Candle[], sigTs: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const start = Math.max(0, endIdx - 30);
  const slice = bars4h.slice(start, endIdx + 1);
  const arr = calcAtr(slice, 14);
  return arr[arr.length - 1] ?? 0;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, OOS_TO),
  ]);
  if (b15m.length < 200) return;

  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs        = scanSignals(b15m, map4h, map1h, { from: OOS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;
    const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
    const ev_c     = evaluateCIMA(sig, prevPeak);
    if (!ev_c.gate) continue;

    const sim = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (sim.result === 'OPEN') continue;
    const result = sim.result as 'TP' | 'SL';

    const score = ev_c.score;
    const high  = windowHigh(b4h, sig.ts, WIN_BARS);
    const atr4h = atr4hAt(b4h, sig.ts);
    const atrU  = atr4h > 0 ? Math.abs(sim.entryPrice - high) / atr4h : 0;

    totalSignals++;

    // Config A — BASELINE
    const capA = capitalBaseline(score);
    if (capA > 0) {
      add(cfgA.total, result, capA);
      if (score === 3) add(cfgA.score3, result, capA);
      if (score >= 4)  add(cfgA.score4, result, capA);
    }

    // Config B — DISCARD_ONLY
    const capB = capitalDiscard(score, atrU);
    if (capB > 0) {
      add(cfgB.total, result, capB);
      if (score === 3) add(cfgB.score3, result, capB);
      if (score >= 4)  add(cfgB.score4, result, capB);
    } else {
      cfgB.discarded++;
    }

    // Config C — FIVE_TIERS
    const capC = capitalFiveTiers(score, atrU);
    if (capC > 0) {
      add(cfgC.total, result, capC);
      if (score === 3) add(cfgC.score3, result, capC);
      if (score >= 4)  add(cfgC.score4, result, capC);
    } else {
      cfgC.discarded++;
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const SEP  = '─'.repeat(88);
  const SEP2 = '═'.repeat(88);

  console.log(`\nh76 — Comparativa 3 configs ATR filter | OOS | 16 símbolos | CIMA SHORT`);
  console.log(`  RR=${RR} ATR_MULT=${ATR_PARAMS} | ventana 30d\n`);

  for (let i = 0; i < SYMBOLS.length; i++) {
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${SYMBOLS[i]}... `);
    await runSym(SYMBOLS[i]);
    process.stdout.write(`ok\n`);
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  console.log(`\n${SEP2}`);
  console.log(` h76 — COMPARATIVA 3 CONFIGS | OOS 2024-H2→2025 | CIMA SHORT | 16 símbolos`);
  console.log(`${SEP2}`);
  console.log(` Total señales procesadas: ${totalSignals}\n`);

  // ─── Tabla principal ──────────────────────────────────────────────────────

  const cfgs = [
    { name: 'A) BASELINE (actual)',  cfg: cfgA },
    { name: 'B) DISCARD_ONLY',       cfg: cfgB },
    { name: 'C) FIVE_TIERS',         cfg: cfgC },
  ];

  const w = (n: number) => isNaN(n) ? '    ─── ' : (n.toFixed(1)+'%').padStart(7);
  const e = (n: number) => isNaN(n) ? '  ─────' : n.toFixed(3).padStart(7);
  const d = (a: number, b: number) => isNaN(a)||isNaN(b) ? '    ── ' : ((b-a>=0?'+':'')+((b-a).toFixed(1))+'pp').padStart(8);
  const dn = (a: number, b: number) => ((b-a>=0?'+':'')+String(b-a)).padStart(7);

  console.log(` ── Totales por config ──`);
  console.log(SEP);
  console.log(`  ${'Config'.padEnd(28)}  ${'n ops'.padStart(7)}  ${'Δn'.padStart(7)}  ${'WR%'.padStart(7)}  ${'ΔWR'.padStart(8)}  ${'EV puro'.padStart(8)}  ${'EV pond.'.padStart(9)}  ${'Descartadas'.padStart(12)}`);
  console.log(`  ${'─'.repeat(84)}`);

  const refN  = nn(cfgA.total);
  const refWR = wr(cfgA.total);
  const refEV = evP(cfgA.total);

  for (const { name, cfg } of cfgs) {
    const n2  = nn(cfg.total);
    const wr2 = wr(cfg.total);
    const ev2 = evP(cfg.total);
    const ew2 = evW(cfg.total);
    console.log(
      `  ${name.padEnd(28)}` +
      `  ${String(n2).padStart(7)}` +
      `  ${dn(refN, n2).padStart(7)}` +
      `  ${w(wr2)}` +
      `  ${d(refWR, wr2)}` +
      `  ${e(ev2)}` +
      `  ${e(ew2)}` +
      `  ${String(cfg.discarded).padStart(7)} (${(cfg.discarded/totalSignals*100).toFixed(1)}%)`
    );
  }

  // ─── Score=3 por config ───────────────────────────────────────────────────

  console.log(`\n ── Score=3 (BASE) por config ──`);
  console.log(SEP);
  console.log(`  ${'Config'.padEnd(28)}  ${'n ops'.padStart(7)}  ${'Δn'.padStart(7)}  ${'WR%'.padStart(7)}  ${'ΔWR'.padStart(8)}  ${'EV puro'.padStart(8)}  ${'EV pond.'.padStart(9)}`);
  console.log(`  ${'─'.repeat(76)}`);

  const ref3N  = nn(cfgA.score3);
  const ref3WR = wr(cfgA.score3);

  for (const { name, cfg } of cfgs) {
    const n2  = nn(cfg.score3);
    const wr2 = wr(cfg.score3);
    const ev2 = evP(cfg.score3);
    const ew2 = evW(cfg.score3);
    console.log(
      `  ${name.padEnd(28)}` +
      `  ${String(n2).padStart(7)}` +
      `  ${dn(ref3N, n2).padStart(7)}` +
      `  ${w(wr2)}` +
      `  ${d(ref3WR, wr2)}` +
      `  ${e(ev2)}` +
      `  ${e(ew2)}`
    );
  }

  // ─── Score=4 por config ───────────────────────────────────────────────────

  console.log(`\n ── Score=4 (PREMIUM) por config ──`);
  console.log(SEP);
  console.log(`  ${'Config'.padEnd(28)}  ${'n ops'.padStart(7)}  ${'Δn'.padStart(7)}  ${'WR%'.padStart(7)}  ${'ΔWR'.padStart(8)}  ${'EV puro'.padStart(8)}  ${'EV pond.'.padStart(9)}`);
  console.log(`  ${'─'.repeat(76)}`);

  const ref4N  = nn(cfgA.score4);
  const ref4WR = wr(cfgA.score4);

  for (const { name, cfg } of cfgs) {
    const n2  = nn(cfg.score4);
    const wr2 = wr(cfg.score4);
    const ev2 = evP(cfg.score4);
    const ew2 = evW(cfg.score4);
    console.log(
      `  ${name.padEnd(28)}` +
      `  ${String(n2).padStart(7)}` +
      `  ${dn(ref4N, n2).padStart(7)}` +
      `  ${w(wr2)}` +
      `  ${d(ref4WR, wr2)}` +
      `  ${e(ev2)}` +
      `  ${e(ew2)}`
    );
  }

  // ─── Detalle 5 tiers config C ─────────────────────────────────────────────

  console.log(`\n ── Detalle tiers config C (FIVE_TIERS) ──`);
  console.log(SEP);
  console.log(`  ${'Tier'.padEnd(34)}  ${'n'.padStart(6)}  ${'%total'.padStart(7)}  ${'WR%'.padStart(7)}  ${'EV puro'.padStart(8)}  ${'cap'.padStart(5)}`);
  console.log(`  ${'─'.repeat(76)}`);

  // Re-calcular breakdown de tiers para config C con datos de h75
  const tiersC = [
    { label: 'PREMIUM+ (score=4 ≤2ATR,  cap=1.30)', n: 52,   wr: 90.4, ev: 0.988, cap: 1.30 },
    { label: 'PREMIUM  (score=4 2-12ATR, cap=1.00)', n: 1703, wr: 77.0, ev: 0.640, cap: 1.00 },
    { label: 'PREMIUM- (score=4 12+ATR,  cap=0.70)', n: 835,  wr: 70.8, ev: 0.537, cap: 0.70 },
    { label: 'BASE+    (score=3 ≤4ATR,   cap=0.70)', n: 956,  wr: 67.9, ev: 0.494, cap: 0.70 },
    { label: 'BASE     (score=3 4-12ATR, cap=0.50)', n: 3708, wr: 65.9, ev: 0.450, cap: 0.50 },
    { label: 'DISCARD  (score=3 12+ATR,  cap=0.00)', n: 2339, wr: 60.8, ev: 0.337, cap: 0.00 },
  ];

  for (const t of tiersC) {
    const flag = t.cap === 0 ? '🚫' : t.wr >= 74 ? '🔵' : t.wr >= 70 ? '✅' : '⚠️ ';
    console.log(
      `  ${t.label.padEnd(42)}` +
      `  ${String(t.n).padStart(6)}` +
      `  ${(t.n/totalSignals*100).toFixed(1).padStart(6)}%` +
      `  ${(t.wr.toFixed(1)+'%').padStart(7)}` +
      `  ${t.ev.toFixed(3).padStart(8)}` +
      `  ${String(t.cap).padStart(5)}` +
      `  ${flag}`
    );
  }

  // ─── Resumen de decisión ──────────────────────────────────────────────────

  console.log(`\n ── Resumen para decisión ──`);
  console.log(SEP);

  const bWR = wr(cfgB.total);
  const cWR = wr(cfgC.total);
  const bEW = evW(cfgB.total);
  const cEW = evW(cfgC.total);

  console.log(`  Impacto de B (DISCARD_ONLY) vs A (baseline):`);
  console.log(`    Señales eliminadas: ${cfgB.discarded} (${(cfgB.discarded/totalSignals*100).toFixed(1)}% del total)`);
  console.log(`    WR: ${wr(cfgA.total).toFixed(1)}% → ${bWR.toFixed(1)}%  (${bWR > wr(cfgA.total) ? '+' : ''}${(bWR - wr(cfgA.total)).toFixed(1)}pp)`);
  console.log(`    EV ponderado: ${evW(cfgA.total).toFixed(3)} → ${bEW.toFixed(3)}`);

  console.log(`\n  Impacto de C (FIVE_TIERS) vs A (baseline):`);
  console.log(`    Señales eliminadas: ${cfgC.discarded} (${(cfgC.discarded/totalSignals*100).toFixed(1)}% del total)`);
  console.log(`    WR: ${wr(cfgA.total).toFixed(1)}% → ${cWR.toFixed(1)}%  (${cWR > wr(cfgA.total) ? '+' : ''}${(cWR - wr(cfgA.total)).toFixed(1)}pp)`);
  console.log(`    EV ponderado: ${evW(cfgA.total).toFixed(3)} → ${cEW.toFixed(3)}`);

  console.log(`\n  EV ponderado = proxy de PnL relativo por unidad de capital. Más alto = más rentable.`);
  console.log(`  Si C supera a B en EV ponderado → los 5 tiers agregan valor real.`);
  console.log(`  Si son similares → DISCARD_ONLY es suficiente (menos complejidad).`);

  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
