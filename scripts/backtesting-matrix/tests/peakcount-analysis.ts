/**
 * tests/peakcount-analysis.ts
 *
 * ¿El número de picos RSI previos (peakCount) diferencia calidad de señal?
 *
 * Hipótesis: más picos = más exhaustion confirmada = mejor WR.
 * Validamos por mecanismo (M1A / CIMA) y por bucket de RSI peak.
 *
 * peakCount = # picos RSI ≥55 (SHORT) o ≤45 (LONG) en las últimas 20 velas 15m
 * antes del M1 actual. Valor en el campo signal.peakCount (disponible en framework).
 *
 * El lupa score usa Math.min(peakCount, 2) para scoring, pero aquí miramos el valor raw.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const n     = (b: Bucket) => b.tp + b.sl + b.lock;
const wr    = (b: Bucket) => n(b) ? ((b.tp+b.lock)/n(b)*100) : NaN;
const slr   = (b: Bucket) => n(b) ? (b.sl/n(b)*100) : NaN;
const fmt   = (b: Bucket, minN=15) => n(b) >= minN
  ? `${wr(b).toFixed(1)}%  sl=${slr(b).toFixed(1)}%  n=${n(b)}`
  : `(n=${n(b)} insuf)`;

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// Buckets RSI del peak
const M1A_RSIBKTS  = [
  { label: '60-65', min: 60, max: 65 },
  { label: '65-70', min: 65, max: 70 },
  { label: '70-75', min: 70, max: 75 },
  { label: '75-80', min: 75, max: 80 },
  { label: '>80',   min: 80, max: 999 },
] as const;

const CIMA_RSIBKTS = [
  { label: '48-52', min: 48, max: 52 },
  { label: '52-56', min: 52, max: 56 },
  { label: '56-60', min: 56, max: 60 },
] as const;

// peakCount buckets (raw)
const PC_LABELS = ['0','1','2','3','4+'] as const;
function pcBkt(pc: number): string { return pc >= 4 ? '4+' : String(pc); }

type Grid = Record<string, Record<string, Bucket>>; // rsiLabel → pcLabel → Bucket

function makeGrid(rsiBkts: readonly {label:string}[]): Grid {
  const g: Grid = {};
  for (const r of rsiBkts) {
    g[r.label] = {};
    for (const pc of PC_LABELS) g[r.label][pc] = empty();
  }
  return g;
}

async function main() {
  const m1aGrid  = makeGrid(M1A_RSIBKTS);
  const cimaGrid = makeGrid(CIMA_RSIBKTS);

  // También: totales por peakCount independiente de RSI
  const m1aByPc:  Record<string, Bucket> = {};
  const cimaByPc: Record<string, Bucket> = {};
  for (const pc of PC_LABELS) { m1aByPc[pc] = empty(); cimaByPc[pc] = empty(); }

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h);
    const closes    = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes);
    const bb15m     = calcBB(closes);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h= calcAtrRatio(atr4hArr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let cnt = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      let passes = false;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx+1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima?.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const pc  = pcBkt(sig.peakCount);
      const rsi = sig.m1Rsi;

      if (sig.mechanism === 'M1A') {
        add(m1aByPc[pc], sim.result);
        const bkt = M1A_RSIBKTS.find(b => rsi >= b.min && rsi < b.max);
        if (bkt) add(m1aGrid[bkt.label][pc], sim.result);
      } else {
        add(cimaByPc[pc], sim.result);
        const bkt = CIMA_RSIBKTS.find(b => rsi >= b.min && rsi < b.max);
        if (bkt) add(cimaGrid[bkt.label][pc], sim.result);
      }
      cnt++;
    }
    process.stdout.write(`${cnt}\n`);
  }

  const L = '═'.repeat(90);
  const l = '─'.repeat(90);
  const COL = 28;

  // ─── M1A ──────────────────────────────────────────────────────────────────

  console.log(`\n${L}`);
  console.log(`  PEAKCOUNT × RSI PEAK — M1A`);
  console.log(`${L}\n`);

  console.log(`  peakCount marginal (todos los RSI M1A):`);
  for (const pc of PC_LABELS) {
    const b = m1aByPc[pc];
    if (!n(b)) continue;
    const bar = wr(b) < 90 ? ' ◄◄' : wr(b) < 93 ? ' ◄ ' : '';
    console.log(`    peakCount=${pc.padEnd(3)} ${fmt(b)}${bar}`);
  }

  console.log(`\n  Grid M1A — RSI bucket × peakCount (WR%):`);
  console.log('  ' + 'RSI'.padEnd(10) + PC_LABELS.map(pc => `pc=${pc}`.padEnd(COL)).join(''));
  console.log('  ' + l.slice(0, 10 + PC_LABELS.length * COL));

  for (const bkt of M1A_RSIBKTS) {
    const row = m1aGrid[bkt.label];
    const cells = PC_LABELS.map(pc => {
      const b = row[pc];
      if (!b || n(b) < 10) return `(n=${n(b)})`.padEnd(COL);
      const flag = wr(b) < 90 ? ' ◄◄' : wr(b) < 93 ? ' ◄ ' : '';
      return `${wr(b).toFixed(1)}% sl=${slr(b).toFixed(1)}% n=${n(b)}${flag}`.padEnd(COL);
    });
    console.log(`  ${bkt.label.padEnd(10)}` + cells.join(''));
  }

  // ─── CIMA ─────────────────────────────────────────────────────────────────

  console.log(`\n${L}`);
  console.log(`  PEAKCOUNT × RSI PEAK — CIMA`);
  console.log(`${L}\n`);

  console.log(`  peakCount marginal (todas las CIMAs):`);
  for (const pc of PC_LABELS) {
    const b = cimaByPc[pc];
    if (!n(b)) continue;
    console.log(`    peakCount=${pc.padEnd(3)} ${fmt(b)}`);
  }

  console.log(`\n  Grid CIMA — RSI bucket × peakCount (WR%):`);
  console.log('  ' + 'RSI'.padEnd(10) + PC_LABELS.map(pc => `pc=${pc}`.padEnd(COL)).join(''));
  console.log('  ' + l.slice(0, 10 + PC_LABELS.length * COL));

  for (const bkt of CIMA_RSIBKTS) {
    const row = cimaGrid[bkt.label];
    const cells = PC_LABELS.map(pc => {
      const b = row[pc];
      if (!b || n(b) < 10) return `(n=${n(b)})`.padEnd(COL);
      const flag = wr(b) < 92 ? ' ◄◄' : wr(b) < 95 ? ' ◄ ' : '';
      return `${wr(b).toFixed(1)}% sl=${slr(b).toFixed(1)}% n=${n(b)}${flag}`.padEnd(COL);
    });
    console.log(`  ${bkt.label.padEnd(10)}` + cells.join(''));
  }

  // ─── Resumen ──────────────────────────────────────────────────────────────

  console.log(`\n${l}`);
  console.log(`  RESUMEN — ¿peakCount añade información más allá del RSI peak?\n`);

  // Para M1A: ¿el peakCount mejora WR en el bucket problemático >75?
  console.log(`  M1A >75 (el bucket más débil):`);
  const m1a75 = m1aGrid['>80'] ?? m1aGrid['75-80'];
  for (const bkt of [{ label: '75-80' }, { label: '>80' }]) {
    const row = m1aGrid[bkt.label];
    console.log(`  RSI ${bkt.label}:`);
    for (const pc of PC_LABELS) {
      const b = row[pc];
      if (n(b) < 5) continue;
      const flag = wr(b) < 88 ? ' ◄◄' : wr(b) < 92 ? ' ◄ ' : ' ✓';
      console.log(`    pc=${pc.padEnd(3)} WR=${n(b)>=10?wr(b).toFixed(1)+'%':'n<10'}  sl=${slr(b).toFixed(1)}%  n=${n(b)}${flag}`);
    }
  }

  // Para CIMA 56-60
  console.log(`\n  CIMA 56-60 (el bucket más débil):`);
  const row56 = cimaGrid['56-60'];
  for (const pc of PC_LABELS) {
    const b = row56[pc];
    if (n(b) < 5) continue;
    const flag = wr(b) < 93 ? ' ◄ ' : ' ✓';
    console.log(`    pc=${pc.padEnd(3)} WR=${n(b)>=10?wr(b).toFixed(1)+'%':'n<10'}  sl=${slr(b).toFixed(1)}%  n=${n(b)}${flag}`);
  }

  // ¿Tiene sentido guardarlo en producción?
  const m1aHighRsi = m1aGrid['75-80'];
  const pcSpreads = PC_LABELS.map(pc => ({ pc, b: m1aHighRsi[pc] })).filter(x => n(x.b) >= 10);
  const wrSpread = pcSpreads.length >= 2
    ? Math.max(...pcSpreads.map(x => wr(x.b))) - Math.min(...pcSpreads.map(x => wr(x.b)))
    : 0;

  console.log(`\n  ¿Vale la pena guardar peakCount en producción?`);
  console.log(`  Spread WR en M1A 75-80 entre peakCounts: ${wrSpread.toFixed(1)}pts`);
  if (wrSpread > 5) {
    console.log(`  → SÍ: diferencia >5pts, predictivo real.`);
  } else {
    console.log(`  → MARGINAL: diferencia pequeña, el lupa_score ya lo captura implícitamente.`);
  }
  console.log(`\n${L}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
