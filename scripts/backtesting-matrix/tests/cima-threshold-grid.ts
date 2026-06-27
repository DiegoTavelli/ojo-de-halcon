/**
 * tests/cima-threshold-grid.ts
 *
 * Valida si CIMA m1Rsi < 52 + BTC RSI > 70 son los umbrales correctos.
 *
 * Método: grid search fino sobre:
 *   - m1Rsi del alt: buckets de 2 puntos (48-50, 50-52, 52-54, 54-56, 56-58, 58-60)
 *   - BTC RSI 15m dir-adjusted: buckets de 3 puntos (60-63, 63-66, 66-69, 69-72, 72-75, >75)
 *
 * Si el umbral 52/70 es real, debe verse:
 *   1. WR cae cuando m1Rsi < 52 (y no cuando es 52-60)
 *   2. WR cae cuando BTC RSI > 70 (y no a 65-70)
 *   3. La degradación es MONOTÓNICA (no un spike aislado)
 *
 * También muestra SL rate absoluto para que no dependa de la escala de WR.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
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

// Buckets finos
const CIMA_EDGES = [48, 50, 52, 54, 56, 58, 60];
const BTC_EDGES  = [0, 50, 60, 63, 66, 69, 72, 75, 100];

type CimaBucket = string;
type BtcBucket  = string;

function cimaBucketLabel(rsi: number): CimaBucket | null {
  for (let i = 0; i < CIMA_EDGES.length - 1; i++) {
    if (rsi >= CIMA_EDGES[i] && rsi < CIMA_EDGES[i+1])
      return `${CIMA_EDGES[i]}-${CIMA_EDGES[i+1]}`;
  }
  return null;
}

function btcBucketLabel(rsi: number): BtcBucket {
  for (let i = 0; i < BTC_EDGES.length - 1; i++) {
    if (rsi >= BTC_EDGES[i] && rsi < BTC_EDGES[i+1]) {
      if (BTC_EDGES[i] === 0) return '<50';
      if (BTC_EDGES[i+1] === 100) return `>${BTC_EDGES[i]}`;
      return `${BTC_EDGES[i]}-${BTC_EDGES[i+1]}`;
    }
  }
  return '>75';
}

interface Cell { tp: number; sl: number; lock: number }
const e  = (): Cell => ({ tp: 0, sl: 0, lock: 0 });
const add = (c: Cell, r: string) => { if (r==='TP') c.tp++; else if (r==='SL') c.sl++; else c.lock++; };
const n  = (c: Cell) => c.tp + c.sl + c.lock;
const wr = (c: Cell) => n(c) ? ((c.tp + c.lock) / n(c) * 100) : NaN;
const sl = (c: Cell) => n(c) ? (c.sl / n(c) * 100) : NaN;

function buildBtcRsiMap(bars: { ts: number; c: number }[]): Map<number, number> {
  const rsi = calcWilderRsi(bars.map(b => b.c));
  const map = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) if (rsi[i] != null) map.set(bars[i].ts, rsi[i]);
  return map;
}

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean) {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars   = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcRsiMap = buildBtcRsiMap(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // Grid: cimaLabel → btcLabel → Cell
  const grid = new Map<string, Map<string, Cell>>();
  // También: solo por cimaLabel (marginal) y solo por btcLabel (marginal)
  const margCima = new Map<string, Cell>();
  const margBtc  = new Map<string, Cell>();

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);
    const { extractFeatures } = await import('../framework/engine/feature-extractor');

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let cnt = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || sig.mechanism !== 'CIMA') continue;

      const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
      const cima = detectCimaProd(sig, drop);
      if (!cima?.fires) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const btcRsiRaw = btcRsiMap.get(sig.ts) ?? 50;
      const btcRsiDir = sig.dir === 'SHORT' ? btcRsiRaw : (100 - btcRsiRaw);

      const ck = cimaBucketLabel(sig.m1Rsi);
      if (!ck) continue;  // fuera del rango CIMA esperado
      const bk = btcBucketLabel(btcRsiDir);

      if (!grid.has(ck)) grid.set(ck, new Map());
      if (!grid.get(ck)!.has(bk)) grid.get(ck)!.set(bk, e());
      add(grid.get(ck)!.get(bk)!, sim.result);

      if (!margCima.has(ck)) margCima.set(ck, e());
      add(margCima.get(ck)!, sim.result);

      if (!margBtc.has(bk)) margBtc.set(bk, e());
      add(margBtc.get(bk)!, sim.result);

      cnt++;
    }
    process.stdout.write(`${cnt}\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const btcCols = ['<50','50-60','60-63','63-66','66-69','69-72','72-75','>75'];
  const cimaCols = ['48-50','50-52','52-54','54-56','56-58','58-60'];

  const LINE = '═'.repeat(92);
  console.log(`\n${LINE}`);
  console.log('  GRID FINO: CIMA m1Rsi bucket × BTC RSI 15m bucket');
  console.log(`  Solo señales CIMA con lupa gate pasado | 16 símbolos | Jun 2024 → hoy`);
  console.log(`${LINE}\n`);

  // Header
  const COL = 13;
  console.log('  WR%'.padEnd(12) + btcCols.map(c => c.padEnd(COL)).join('') + '  │ MARGINAL CIMA');
  console.log('  ' + '─'.repeat(10 + btcCols.length * COL + 18));

  for (const ck of cimaCols) {
    const row = grid.get(ck) ?? new Map<string, Cell>();
    const cells = btcCols.map(bk => {
      const c = row.get(bk);
      if (!c || n(c) < 5) return '—'.padEnd(COL);
      const w = wr(c);
      const flag = w < 92 ? '◄◄' : w < 94 ? '◄ ' : '  ';
      return `${w.toFixed(1)}% n=${n(c)}${flag}`.padEnd(COL);
    });
    const marg = margCima.get(ck);
    const margStr = marg ? `  │ ${wr(marg).toFixed(1)}% n=${n(marg)} sl=${marg.sl}` : '';
    console.log(`  ${ck.padEnd(10)}` + cells.join('') + margStr);
  }

  // Marginal BTC
  console.log('  ' + '─'.repeat(10 + btcCols.length * COL + 18));
  const margRow = '  MARG BTC  ' + btcCols.map(bk => {
    const c = margBtc.get(bk);
    if (!c || n(c) < 5) return '—'.padEnd(COL);
    return `${wr(c).toFixed(1)}% n=${n(c)}`.padEnd(COL);
  }).join('');
  console.log(margRow);

  // SL rate grid (más directo para ver la señal)
  console.log(`\n  SL RATE%`.padEnd(12) + btcCols.map(c => c.padEnd(COL)).join(''));
  console.log('  ' + '─'.repeat(10 + btcCols.length * COL));

  for (const ck of cimaCols) {
    const row = grid.get(ck) ?? new Map<string, Cell>();
    const cells = btcCols.map(bk => {
      const c = row.get(bk);
      if (!c || n(c) < 5) return '—'.padEnd(COL);
      const s = sl(c);
      const flag = s > 8 ? '◄◄' : s > 6 ? '◄ ' : '  ';
      return `${s.toFixed(1)}% n=${n(c)}${flag}`.padEnd(COL);
    });
    console.log(`  ${ck.padEnd(10)}` + cells.join(''));
  }

  // Resumen de monotonía
  console.log(`\n${'─'.repeat(92)}`);
  console.log('  ANÁLISIS DE MONOTONÍA — ¿Los umbrales son un "cliff" o gradual?\n');

  console.log('  WR por m1Rsi bucket (todas las condiciones BTC):');
  for (const ck of cimaCols) {
    const c = margCima.get(ck);
    if (!c) continue;
    const bar = '█'.repeat(Math.round((wr(c) - 88) * 2));
    console.log(`  ${ck.padEnd(8)} WR ${wr(c).toFixed(2)}%  SL_rate ${sl(c).toFixed(2)}%  n=${n(c)}  ${bar}`);
  }

  console.log('\n  WR por BTC RSI bucket (solo CIMAs):');
  for (const bk of btcCols) {
    const c = margBtc.get(bk);
    if (!c) continue;
    const bar = '█'.repeat(Math.round((wr(c) - 88) * 2));
    console.log(`  ${bk.padEnd(8)} WR ${wr(c).toFixed(2)}%  SL_rate ${sl(c).toFixed(2)}%  n=${n(c)}  ${bar}`);
  }

  // Qué nos dice sobre los umbrales
  console.log(`\n${'─'.repeat(92)}`);
  console.log('  INTERPRETACIÓN:\n');

  // Comparar cruce específico
  const cell_48_50_above70 = ['69-72','>75'].reduce((acc, bk) => {
    const c = grid.get('48-50')?.get(bk);
    if (c) { acc.tp += c.tp; acc.sl += c.sl; acc.lock += c.lock; }
    return acc;
  }, e());
  const cell_52_54_above70 = ['69-72','>75'].reduce((acc, bk) => {
    const c = grid.get('52-54')?.get(bk);
    if (c) { acc.tp += c.tp; acc.sl += c.sl; acc.lock += c.lock; }
    return acc;
  }, e());
  const cell_48_50_neutral = ['50-60','60-63'].reduce((acc, bk) => {
    const c = grid.get('48-50')?.get(bk);
    if (c) { acc.tp += c.tp; acc.sl += c.sl; acc.lock += c.lock; }
    return acc;
  }, e());

  console.log(`  CIMA 48-50 + BTC neutral (50-63):  WR ${wr(cell_48_50_neutral).toFixed(1)}%  n=${n(cell_48_50_neutral)}  sl=${cell_48_50_neutral.sl}`);
  console.log(`  CIMA 48-50 + BTC alto (>69):        WR ${wr(cell_48_50_above70).toFixed(1)}%  n=${n(cell_48_50_above70)}  sl=${cell_48_50_above70.sl}  ← caso crítico`);
  console.log(`  CIMA 52-54 + BTC alto (>69):        WR ${wr(cell_52_54_above70).toFixed(1)}%  n=${n(cell_52_54_above70)}  sl=${cell_52_54_above70.sl}  ← ¿también degradado?`);

  console.log(`\n  Si WR cae progresivamente hacia 48-50 + BTC>70 → umbral real.`);
  console.log(`  Si solo hay un spike en un bucket → posible ruido estadístico.\n`);

  console.log(`${LINE}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
