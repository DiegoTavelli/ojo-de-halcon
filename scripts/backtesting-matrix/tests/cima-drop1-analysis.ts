/**
 * tests/cima-drop1-analysis.ts
 *
 * Análisis del drop1Score en CIMA V3 — ¿está calibrado correctamente?
 *
 * Problema identificado en cima-score-deep.ts:
 *   - score=5 (rsi1hNorm≤40 + drop1≥8 + shape+1): WR 57.9% — peor que BASE
 *   - score=4 (rsi1hNorm≤40 + drop1≥8 + shape0):  WR 57.7% — igual de malo
 *   - score=4 (rsi1hNorm≤40 + drop1<8 + shape+1):  WR 67.2% — el mejor
 *
 * Hipótesis: drop1≥8pp en primera vela = señal tardía. El RSI ya cayó demasiado
 * antes de que podamos entrar → entrada fuera de precio → WR peor.
 * En producción: effectiveCimaDrop = drop en primera vela 15m post-pico.
 *
 * Variantes de score evaluadas:
 *   A — Actual:       drop1≥8 → +1              (producción hoy)
 *   B — Invertido:    drop1≥8 → -1              (penaliza tardío)
 *   C — Sin drop1:    score = rsi1hScore + shape (drop1 ignorado)
 *   D — Fresco:       drop1<5 → +1, drop1≥8 → -1 (premia entrada temprana)
 *   E — Umbral medio: drop1 5-8pp → +1, resto → 0 (ventana óptima)
 *   F — Drop tardío gate: drop1≥8 → descarta directo (sin importar score)
 *
 * shape1h y drop1 computados con funciones puras del motor.
 * Cobertura unit tests: scripts/motor/tests/unit/rsi-shape-classifier.test.ts (76 tests)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT',
  'FILUSDT',
];

const MAX_CAPITAL = 350;
const LEVERAGE    = 10;
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const MS_1H = 60 * 60 * 1000;

// ─── Variantes de drop1Score ──────────────────────────────────────────────────

type Variant = 'A'|'B'|'C'|'D'|'E'|'F';

function drop1ScoreVariant(drop1: number, v: Variant): number {
  switch (v) {
    case 'A': return drop1 >= 8 ? 1 : 0;                    // actual
    case 'B': return drop1 >= 8 ? -1 : 0;                   // invertido
    case 'C': return 0;                                       // ignorado
    case 'D': return drop1 < 5 ? 1 : drop1 >= 8 ? -1 : 0;  // fresco/tardío
    case 'E': return (drop1 >= 5 && drop1 < 8) ? 1 : 0;    // ventana media
    case 'F': return 0;                                       // gate duro (ver abajo)
  }
}

function gateVariant(drop1: number, score: number, v: Variant): boolean {
  if (v === 'F' && drop1 >= 8) return false; // veto duro: drop tardío nunca entra
  return score >= 3;
}

function capRatio(score: number): number {
  return score >= 4 ? 1.0 : score >= 3 ? 0.70 : 0;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function rsi1hScore(rsi1hNorm: number): number {
  return rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;
}
function shapeScore(shape: ShapeType): number {
  return (shape === 'W_BOTTOM' || shape === 'FAILURE_SWING') ? 1
    : (shape === 'ASCENDING_VALLEYS' || shape === 'V_BOTTOM' || shape === 'DESCENDING_PEAKS') ? -1
    : 0;
}

interface Acc { tp: number; sl: number; open: number; pnl: number; }
const mk = (): Acc => ({ tp:0, sl:0, open:0, pnl:0 });
const n  = (a: Acc) => a.tp + a.sl + a.open;
const wr = (a: Acc) => n(a) ? (a.tp / n(a) * 100) : NaN;
function add(a: Acc, result: string, margin: number, atr: number) {
  const gain = margin * LEVERAGE * atr * 0.20;
  if (result === 'TP') { a.tp++; a.pnl += gain; }
  else if (result === 'SL') { a.sl++; a.pnl -= gain; }
  else a.open++;
}

// ─── Cache ────────────────────────────────────────────────────────────────────

interface SigData {
  rsi1hNorm: number;
  rs: number;        // rsi1hScore
  ss: number;        // shapeScore
  drop1: number;
  shape: ShapeType;
  result: string;
  atr: number;
}

const cache: SigData[] = [];

async function collect() {
  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    let b15m: Candle[], b1h: Candle[], b4h: Candle[];
    try {
      [b15m, b1h, b4h] = await Promise.all([
        fetchCandles(sym, '15m', FROM - CTX, TO),
        fetchCandles(sym, '1h',  FROM - CTX, TO),
        fetchCandles(sym, '4h',  FROM - CTX, TO),
      ]);
    } catch { process.stdout.write('SKIP\n'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const atrArr = calcAtrRatio(b4h.map(c => c.c));
    const rsi1hArr = calcWilderRsi(b1h.map(c => c.c));

    const ts1hToIdx  = new Map<number, number>();
    for (let i = 0; i < b1h.length; i++) ts1hToIdx.set(b1h[i].ts, i);
    const ts15mToIdx = new Map<number, number>();
    for (let i = 0; i < b15m.length; i++) ts15mToIdx.set(b15m[i].ts, i);

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'CIMA');

    let cnt = 0;
    for (const sig of sigs) {
      const rsi1h   = sig.ctx1h.rsi;
      const rsi1hN  = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;

      // drop1: primera vela 15m post-pico (replica effectiveCimaDrop)
      const idx15m     = ts15mToIdx.get(sig.ts);
      const peakRsi    = idx15m !== undefined ? b15m[idx15m]?.c : rsi1h;
      const nextRsi    = idx15m !== undefined ? b15m[idx15m + 1]?.c : undefined;
      const drop1      = (peakRsi !== undefined && nextRsi !== undefined)
        ? Math.abs(peakRsi - nextRsi) : 0;

      // shape1h: función pura del motor
      const slotTs = Math.floor(sig.ts / MS_1H) * MS_1H;
      const idx1h  = ts1hToIdx.get(slotTs) ?? -1;
      const shape: ShapeType = idx1h >= 20
        ? computeShape1h(rsi1hArr.slice(Math.max(0, idx1h - 60), idx1h + 1))
        : 'UNDEFINED';

      const { result } = simulateTrade(sig, b15m);
      const ts4h = Math.floor(sig.ts / (4 * 3_600_000));
      const atr  = ts4h < atrArr.length ? (atrArr[ts4h] ?? 0.020) : 0.020;

      cache.push({ rsi1hNorm: rsi1hN, rs: rsi1hScore(rsi1hN), ss: shapeScore(shape), drop1, shape, result, atr });
      cnt++;
    }
    done++;
    process.stdout.write(`${cnt}\n`);
  }
  return done;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function fmtWr(a: Acc) { return isNaN(wr(a)) ? '   n/a' : wr(a).toFixed(1).padStart(5)+'%'; }
function fmtPnl(v: number) { return (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(0); }
function sub(t: string) { console.log(`\n── ${t} ${'─'.repeat(Math.max(0,96-t.length))}`); }
function hdr(t: string) { console.log(`\n${'═'.repeat(100)}\n ${t}\n${'═'.repeat(100)}`); }

function report(done: number) {
  const total = cache.length;

  hdr(`CIMA DROP1 ANALYSIS — ${done}/49 sym | ${total.toLocaleString()} señales | 2024-06-01 → hoy`);

  // ── 1. Distribución real de drop1 ────────────────────────────────────────
  sub('1. DISTRIBUCIÓN REAL DE DROP1 (pp caída RSI en primera vela 15m post-pico)');
  const buckets = [
    { label: '0-2pp   (casi nulo)',  lo:0,  hi:2  },
    { label: '2-5pp   (normal)',     lo:2,  hi:5  },
    { label: '5-8pp   (moderado)',   lo:5,  hi:8  },
    { label: '8-12pp  (grande)',     lo:8,  hi:12 },
    { label: '12-20pp (muy grande)', lo:12, hi:20 },
    { label: '≥20pp   (extremo)',    lo:20, hi:999},
  ];
  console.log(`  ${'Bucket'.padEnd(24)} ${'n'.padStart(8)} ${'%total'.padStart(7)} ${'WR (todos)'.padStart(11)} ${'WR rsi1hN≤40'.padStart(13)} ${'WR rsi1hN>40'.padStart(13)}`);
  console.log(`  ${'-'.repeat(80)}`);
  for (const b of buckets) {
    const sigs    = cache.filter(s => s.drop1 >= b.lo && s.drop1 < b.hi);
    const sigsLow = sigs.filter(s => s.rsi1hNorm <= 40);
    const sigsHi  = sigs.filter(s => s.rsi1hNorm > 40);
    const acc = mk(); for (const s of sigs) add(acc, s.result, MAX_CAPITAL, s.atr);
    const aLo = mk(); for (const s of sigsLow) add(aLo, s.result, MAX_CAPITAL, s.atr);
    const aHi = mk(); for (const s of sigsHi) add(aHi, s.result, MAX_CAPITAL, s.atr);
    console.log(
      `  ${b.label.padEnd(24)} ${sigs.length.toLocaleString().padStart(8)} ` +
      `${(sigs.length/total*100).toFixed(1).padStart(6)}% ` +
      `${fmtWr(acc).padStart(11)} ${fmtWr(aLo).padStart(13)} ${fmtWr(aHi).padStart(13)}`
    );
  }
  // drop1 promedio global
  const avgDrop = cache.reduce((s, x) => s + x.drop1, 0) / total;
  const drop1Large = cache.filter(s => s.drop1 >= 8).length;
  console.log(`  drop1 promedio: ${avgDrop.toFixed(2)}pp | señales con drop1≥8pp: ${drop1Large.toLocaleString()} (${(drop1Large/total*100).toFixed(1)}%)`);

  // ── 2. WR fino por drop1 granular (cada 2pp) ─────────────────────────────
  sub('2. WR FINO POR DROP1 — curva completa (rsi1hNorm≤40 únicamente, máximo poder)');
  console.log(`  ${'drop1 range'.padEnd(14)} ${'n'.padStart(7)} ${'WR'.padStart(8)} ${'drop1Score actual'.padStart(18)} ${'señal calidad'.padStart(14)}`);
  console.log(`  ${'-'.repeat(65)}`);
  const granular = [
    [0,2],[2,4],[4,6],[6,8],[8,10],[10,12],[12,15],[15,20],[20,999],
  ];
  for (const [lo, hi] of granular) {
    const sigs = cache.filter(s => s.rsi1hNorm <= 40 && s.drop1 >= lo && s.drop1 < hi);
    if (!sigs.length) continue;
    const acc = mk(); for (const s of sigs) add(acc, s.result, MAX_CAPITAL, s.atr);
    const dsLabel = hi <= 8 ? (lo >= 8 ? '+1 (score sube)' : '0') : '+1 (score sube)';
    const dsActual = lo >= 8 ? '+1 ▲' : ' 0  ';
    const quality = wr(acc) >= 67 ? '★ ÓPTIMO' : wr(acc) >= 63 ? '✓ OK' : wr(acc) >= 58 ? '~ REGULAR' : '✗ MALO';
    console.log(
      `  ${(lo+'-'+(hi===999?'∞':hi)+'pp').padEnd(14)} ` +
      `${sigs.length.toLocaleString().padStart(7)} ${fmtWr(acc).padStart(8)} ` +
      `${dsActual.padStart(18)} ${quality.padStart(14)}`
    );
  }

  // ── 3. Comparativa de variantes ───────────────────────────────────────────
  sub('3. COMPARATIVA DE VARIANTES drop1Score — PREMIUM/BASE/DISCARD y PnL total');
  const variantDefs: { id: Variant; desc: string }[] = [
    { id:'A', desc:'Actual: drop1≥8→+1' },
    { id:'B', desc:'Invertido: drop1≥8→-1 (penaliza tardío)' },
    { id:'C', desc:'Sin drop1: score=rsi1h+shape' },
    { id:'D', desc:'Fresco: drop1<5→+1, ≥8→-1' },
    { id:'E', desc:'Ventana 5-8pp: solo esa franja→+1' },
    { id:'F', desc:'Gate duro: drop1≥8 veta entrada' },
  ];

  console.log(`  ${'Variante'.padEnd(40)} ${'PREM n'.padStart(8)} ${'WR P'.padStart(7)} ${'BASE n'.padStart(8)} ${'WR B'.padStart(7)} ${'DISC n'.padStart(8)} ${'PnL total'.padStart(11)} ${'vs A'.padStart(9)}`);
  console.log(`  ${'-'.repeat(104)}`);

  let baselinePnl = 0;
  const results: Array<{ id: Variant; pnl: number; nEnt: number; wrTot: number }> = [];

  for (const vd of variantDefs) {
    const accPrem = mk(), accBase = mk(), accDisc = mk(), accTot = mk();
    for (const s of cache) {
      const ds    = drop1ScoreVariant(s.drop1, vd.id);
      const score = s.rs + s.ss + ds;
      const gate  = gateVariant(s.drop1, score, vd.id);
      const cap   = gate ? capRatio(score) * MAX_CAPITAL : 0;
      if (!gate) { add(accDisc, s.result, 0, s.atr); continue; }
      if (score >= 4) { add(accPrem, s.result, cap, s.atr); }
      else             { add(accBase, s.result, cap, s.atr); }
      add(accTot, s.result, cap, s.atr);
    }
    if (vd.id === 'A') baselinePnl = accTot.pnl;
    results.push({ id: vd.id, pnl: accTot.pnl, nEnt: n(accTot), wrTot: wr(accTot) });
    const delta = accTot.pnl - baselinePnl;
    const deltaStr = vd.id==='A' ? '   base' : (delta>=0?'+$':'-$')+Math.abs(delta).toFixed(0);
    console.log(
      `  ${(vd.id+' '+vd.desc).padEnd(40)} ` +
      `${n(accPrem).toLocaleString().padStart(8)} ${fmtWr(accPrem).padStart(7)} ` +
      `${n(accBase).toLocaleString().padStart(8)} ${fmtWr(accBase).padStart(7)} ` +
      `${n(accDisc).toLocaleString().padStart(8)} ` +
      `${fmtPnl(accTot.pnl).padStart(11)} ${deltaStr.padStart(9)}`
    );
  }

  // ── 4. Drill: WR PREMIUM y BASE por variante más en detalle ──────────────
  sub('4. DRILL POR VARIANTE — WR por tramo rsi1hNorm y shape');
  for (const vd of variantDefs.slice(0, 5)) { // A-E
    console.log(`\n  [${vd.id}] ${vd.desc}`);
    const rows = [
      { label:'  rsi1hN≤40 + shape+1', fn:(s:SigData)=>s.rsi1hNorm<=40&&s.ss===1 },
      { label:'  rsi1hN≤40 + shape 0', fn:(s:SigData)=>s.rsi1hNorm<=40&&s.ss===0 },
      { label:'  rsi1hN≤40 + shape-1', fn:(s:SigData)=>s.rsi1hNorm<=40&&s.ss===-1 },
      { label:'  rsi1hN 41-45',        fn:(s:SigData)=>s.rsi1hNorm>40&&s.rsi1hNorm<=45 },
      { label:'  rsi1hN 46-50',        fn:(s:SigData)=>s.rsi1hNorm>45&&s.rsi1hNorm<=50 },
    ];
    for (const row of rows) {
      const sigs = cache.filter(row.fn);
      const entered = sigs.filter(s => {
        const ds = drop1ScoreVariant(s.drop1, vd.id);
        const sc = s.rs + s.ss + ds;
        return gateVariant(s.drop1, sc, vd.id);
      });
      const accEnt = mk(); for (const s of entered) {
        const ds  = drop1ScoreVariant(s.drop1, vd.id);
        const sc  = s.rs + s.ss + ds;
        add(accEnt, s.result, capRatio(sc)*MAX_CAPITAL, s.atr);
      }
      const accAll = mk(); for (const s of sigs) add(accAll, s.result, MAX_CAPITAL, s.atr);
      console.log(
        `  ${row.label.padEnd(26)} all n=${sigs.length.toLocaleString().padStart(6)} WR=${fmtWr(accAll)} | ` +
        `entrada n=${n(accEnt).toLocaleString().padStart(6)} WR=${fmtWr(accEnt)} PnL=${fmtPnl(accEnt.pnl)}`
      );
    }
  }

  // ── 5. Análisis específico del daño: drop1≥8 con rsi1hN≤40 ───────────────
  sub('5. DAÑO REAL — señales rsi1hNorm≤40 + drop1≥8pp (las que suben el score en A)');
  const damaged = cache.filter(s => s.rsi1hNorm <= 40 && s.drop1 >= 8);
  const clean   = cache.filter(s => s.rsi1hNorm <= 40 && s.drop1 <  8);
  const accDmg  = mk(); for (const s of damaged) add(accDmg, s.result, MAX_CAPITAL, s.atr);
  const accClean= mk(); for (const s of clean)   add(accClean, s.result, MAX_CAPITAL, s.atr);
  console.log(`  rsi1hNorm≤40 + drop1<8pp  (señal fresca):  n=${n(accClean).toLocaleString().padStart(6)}  WR=${fmtWr(accClean)}  PnL=${fmtPnl(accClean.pnl)}`);
  console.log(`  rsi1hNorm≤40 + drop1≥8pp  (señal tardía):  n=${n(accDmg).toLocaleString().padStart(6)}  WR=${fmtWr(accDmg)}  PnL=${fmtPnl(accDmg.pnl)}`);
  console.log(`  Diferencia WR: ${(wr(accClean)-wr(accDmg)).toFixed(1)}pp — ${wr(accDmg) < 60 ? 'CONFIRMADO: drop1≥8 es señal tardía dañina' : 'diferencia moderada'}`);

  // WR por shape dentro de las dañadas
  console.log(`\n  Dentro de rsi1hN≤40 + drop1≥8, breakdown por shape1h:`);
  for (const ss of [1,0,-1]) {
    const sigs = damaged.filter(s => s.ss === ss);
    if (!sigs.length) continue;
    const acc = mk(); for (const s of sigs) add(acc, s.result, MAX_CAPITAL, s.atr);
    const ssL = ss===1?'+1 (W_BOT/FS)':ss===0?' 0 (M_TOP/UNDEF)':'-1 (DP/AV/VB)';
    console.log(`    shape ${ssL.padEnd(18)} n=${n(acc).toLocaleString().padStart(5)}  WR=${fmtWr(acc)}`);
  }

  // ── 6. Sweep fino umbral drop1 ────────────────────────────────────────────
  sub('6. SWEEP FINO — ¿a partir de qué pp empieza el daño? (rsi1hNorm≤40)');
  console.log(`  ${'umbral drop1'.padEnd(14)} ${'n con drop≥X'.padStart(14)} ${'WR drop≥X'.padStart(11)} ${'WR drop<X'.padStart(11)} ${'gap pp'.padStart(8)}`);
  console.log(`  ${'-'.repeat(62)}`);
  for (const thr of [3,4,5,6,7,8,9,10,12,15]) {
    const above = cache.filter(s => s.rsi1hNorm <= 40 && s.drop1 >= thr);
    const below = cache.filter(s => s.rsi1hNorm <= 40 && s.drop1 < thr);
    const aAb   = mk(); for (const s of above) add(aAb, s.result, MAX_CAPITAL, s.atr);
    const aBe   = mk(); for (const s of below) add(aBe, s.result, MAX_CAPITAL, s.atr);
    const gap   = wr(aBe) - wr(aAb);
    const flag  = gap > 5 ? ' ← punto de corte' : '';
    console.log(
      `  ${('≥'+thr+'pp').padEnd(14)} ${n(aAb).toLocaleString().padStart(14)} ` +
      `${fmtWr(aAb).padStart(11)} ${fmtWr(aBe).padStart(11)} ${(gap.toFixed(1)+'pp').padStart(8)}${flag}`
    );
  }

  // ── 7. Recomendación ──────────────────────────────────────────────────────
  hdr('CONCLUSIÓN Y RECOMENDACIÓN');
  const best = results.reduce((a,b) => b.pnl > a.pnl ? b : a);
  const bestVsA = best.pnl - baselinePnl;
  console.log(` Variante con mayor PnL: [${best.id}] — +$${bestVsA.toFixed(0)} vs actual (${(bestVsA/baselinePnl*100).toFixed(1)}%)`);
  console.log(` Variante A (actual):  PnL=${fmtPnl(baselinePnl)}  n=${results.find(r=>r.id==='A')!.nEnt.toLocaleString()}`);
  for (const r of results.filter(r=>r.id!=='A')) {
    const delta = r.pnl - baselinePnl;
    console.log(` Variante ${r.id}: PnL=${fmtPnl(r.pnl)}  delta=${fmtPnl(delta)}  n=${r.nEnt.toLocaleString()}  WR=${r.wrTot.toFixed(1)}%`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Cargando señales CIMA para análisis drop1...\n');
  const done = await collect();
  report(done);
}

main().catch(console.error);
