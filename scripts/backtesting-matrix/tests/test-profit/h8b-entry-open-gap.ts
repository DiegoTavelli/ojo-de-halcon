/**
 * tests/test-profit/h8b-entry-open-gap.ts
 *
 * Variante de H8: ¿qué pasa si Mec C activa Trigger 1m al OPEN del bar+1?
 *
 * El open del bar+1 ≈ close del peak2 (gaps intercandela 15m son <0.1% en crypto).
 * Si el Trigger 1m entra en los primeros minutos del bar+1, el precio está cerca del open.
 *
 *   Config A — cierre peak2     (backtest H6/H7, referencia)
 *   Config B — open  bar+1      (Trigger 1m activado al inicio del bar+1)
 *   Config C — cierre bar+1     (producción actual sin Trigger 1m, para comparar)
 *
 * Si A ≈ B → el backtest H6/H7 es representativo de producción con Trigger 1m.
 * Si B >> C → el Trigger 1m cierra el gap casi completamente.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h8b-entry-open-gap.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import {
  build4hContextMap, build1hContextMap,
  lookup4h, lookup1h,
} from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, calcAtrRatio, freshGateOk,
} from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import type { Candle, ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const FROM_RECENT = new Date('2026-03-01T00:00:00Z').getTime();

const DROP = 48; const WIN_H = 4; const WEAK_MIN = 52;
const SIM_ATR_MULT = 0.20; const SL_FLOOR = 0.5;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

interface PeakMemory { rsi: number; ts: number; idx: number; dropMin: number }
interface ActiveWindow { entryIdx: number; exitIdx: number }
interface Bucket { n: number; wins: number; open: number; sumSl: number; sumGapPct: number }
const mk = (): Bucket => ({ n: 0, wins: 0, open: 0, sumSl: 0, sumGapPct: 0 });

function add(b: Bucket, sl: number, result: 'TP'|'SL'|'OPEN', gapPct = 0) {
  if (result === 'OPEN') { b.open++; return; }
  b.n++; b.sumSl += sl; b.sumGapPct += gapPct;
  if (result === 'TP') b.wins++;
}

const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins/b.n*100).toFixed(1)}%` : '  -  ';
const ev  = (b: Bucket) => {
  if (b.n === 0) return '       -      ';
  const v = (b.wins/b.n*2-1)*(b.sumSl/b.n);
  return `${v>=0?'+':''}${v.toFixed(4)}%`;
};
const gap = (b: Bucket) => b.n > 0
  ? `${(b.sumGapPct/b.n>=0?'+':'')}${(b.sumGapPct/b.n).toFixed(4)}%`
  : '  -  ';

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT'|'LONG') {
  return score >= (dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45) ? 5 : 7;
}
function isLocalMax(rsi: number[], i: number) {
  return i > 0 && i < rsi.length-1 && rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1];
}
function isLocalMin(rsi: number[], i: number) {
  return i > 0 && i < rsi.length-1 && rsi[i] < rsi[i-1] && rsi[i] < rsi[i+1];
}

function simEntry(
  entryBar: Candle, entryPrice: number, dir: 'SHORT'|'LONG',
  atr4h: number, bars15m: Candle[], entryIdx: number,
): { result: 'TP'|'SL'|'OPEN'; slPct: number } {
  // SL estructural siempre desde el extremo del bar de entrada
  const extreme = dir === 'SHORT' ? entryBar.h : entryBar.l;
  const slDist  = Math.abs(extreme - entryPrice) + atr4h * SIM_ATR_MULT;
  if (slDist <= 0) return { result: 'OPEN', slPct: 0 };
  const slPct = Math.max(slDist / entryPrice * 100, SL_FLOOR);
  const tp = dir === 'SHORT' ? entryPrice*(1-slPct/100) : entryPrice*(1+slPct/100);
  const sl = dir === 'SHORT' ? entryPrice*(1+slPct/100) : entryPrice*(1-slPct/100);
  for (let j = entryIdx+1; j < Math.min(entryIdx+192, bars15m.length); j++) {
    const b = bars15m[j];
    if (dir === 'SHORT') {
      if (b.l <= tp) return { result: 'TP', slPct };
      if (b.h >= sl) return { result: 'SL', slPct };
    } else {
      if (b.h >= tp) return { result: 'TP', slPct };
      if (b.l <= sl) return { result: 'SL', slPct };
    }
  }
  return { result: 'OPEN', slPct };
}

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H8b — Mec C: entry price gap con open bar+1');
  console.log('   Config A: close peak2     (backtest H6/H7, referencia)');
  console.log('   Config B: open  bar+1     (≈ Trigger 1m activado al inicio)');
  console.log('   Config C: close bar+1     (producción actual, sin Trigger 1m)');
  console.log(' Período: 2024-06-01 → hoy | Excl. overlap Mec A+lupa');
  console.log('═'.repeat(72) + '\n');

  const cfgA = mk(); const cfgB = mk(); const cfgC = mk();
  const cfgAr = mk(); const cfgBr = mk(); const cfgCr = mk();
  const cfgAs = mk(); const cfgBs = mk();
  const cfgAl = mk(); const cfgBl = mk();

  // Gap A→B y A→C para análisis
  const gapsAtoB: number[] = [];
  const gapsAtoC: number[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM-CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM-CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM-8*3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const closes = bars15m.map(b => b.c);
    const rsi    = calcWilderRsi(closes);
    const bb     = calcBB(closes);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Ventanas activas Mec A+lupa
    const activeWindows: ActiveWindow[] = [];
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);
    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? r1h <= 55 : r1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });
    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi, bb, atrRatioArr, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const sim = simulateTrade(sig, bars15m, {
        atrMult: SIM_ATR_MULT,
        rrRatio: Math.max(probe.slDistPct, SL_FLOOR) / probe.slDistPct,
      });
      if (sim.result === 'OPEN') continue;
      activeWindows.push({ entryIdx: sig.m1Idx, exitIdx: sig.m1Idx + sim.bars });
    }

    // Mec C
    const BARS_PER_H = 4;
    const lastM1: Record<'SHORT'|'LONG', PeakMemory|null> = { SHORT: null, LONG: null };

    for (let i = 1; i < bars15m.length - 2; i++) {
      const bar = bars15m[i];
      const rsiVal = rsi[i];
      if (isNaN(rsiVal)) continue;
      const ctx4h = lookup4h(bar.ts, map4h);
      const ctx1h = lookup1h(bar.ts, map1h);
      if (!ctx4h || !ctx1h) continue;

      for (const dir of ['SHORT','LONG'] as const) {
        const mem = lastM1[dir];
        if (mem) {
          if (dir === 'SHORT' && rsiVal < mem.dropMin) mem.dropMin = rsiVal;
          if (dir === 'LONG'  && rsiVal > mem.dropMin) mem.dropMin = rsiVal;
        }
      }

      const prevRsi = rsi[i-1];
      if (!isNaN(prevRsi)) {
        if (isLocalMax(rsi, i-1) && prevRsi >= 60)
          lastM1['SHORT'] = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsi };
        if (isLocalMin(rsi, i-1) && prevRsi <= 40)
          lastM1['LONG']  = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsi };
      }

      if (!isLocalMax(rsi, i-1) && !isLocalMin(rsi, i-1)) continue;
      if (bar.ts < FROM) continue;

      for (const dir of ['SHORT','LONG'] as const) {
        const mem = lastM1[dir];
        if (!mem) continue;

        const peak2Rsi = rsi[i-1];
        if (isNaN(peak2Rsi)) continue;

        const isWeakPeak = dir === 'SHORT'
          ? isLocalMax(rsi, i-1) && peak2Rsi < 60 && peak2Rsi < mem.rsi
          : isLocalMin(rsi, i-1) && peak2Rsi > 40 && peak2Rsi > mem.rsi;
        if (!isWeakPeak) continue;

        const peak2InRange = dir === 'SHORT' ? peak2Rsi >= WEAK_MIN : peak2Rsi <= (100-WEAK_MIN);
        if (!peak2InRange) continue;
        const dropOk = dir === 'SHORT' ? mem.dropMin <= DROP : mem.dropMin >= (100-DROP);
        if (!dropOk) continue;
        if ((i-1) - mem.idx > WIN_H*BARS_PER_H) continue;

        if (!freshGateOk(bars15m[i-1].ts, map1h, dir)) continue;
        const s1 = ctx4h.s1;
        if (dir === 'SHORT' && s1 !== 'BEAR' && s1 !== 'NEUTRAL') continue;
        if (dir === 'LONG'  && s1 !== 'BULL' && s1 !== 'NEUTRAL') continue;

        const peak2Idx = i-1;
        const isOverlap = activeWindows.some(w => peak2Idx >= w.entryIdx && peak2Idx <= w.exitIdx);
        if (isOverlap) continue;

        lastM1[dir] = null;

        const peak2Bar = bars15m[i-1];   // bar del pico
        const bar1     = bars15m[i];     // bar confirmatoria

        // A: entry = close del peak2
        const rA = simEntry(peak2Bar, peak2Bar.c, dir, ctx4h.atr, bars15m, i-1);
        // B: entry = open del bar+1 (≈ Trigger 1m activado al inicio de la vela)
        const rB = simEntry(bar1, bar1.o, dir, ctx4h.atr, bars15m, i);
        // C: entry = close del bar+1 (producción actual)
        const rC = simEntry(bar1, bar1.c, dir, ctx4h.atr, bars15m, i);

        // Gap desde peak2.c, ajustado por dirección (positivo = peor para trader)
        const gapAtB = dir === 'SHORT'
          ? (bar1.o - peak2Bar.c) / peak2Bar.c * 100
          : (peak2Bar.c - bar1.o) / peak2Bar.c * 100;
        const gapAtC = dir === 'SHORT'
          ? (bar1.c - peak2Bar.c) / peak2Bar.c * 100
          : (peak2Bar.c - bar1.c) / peak2Bar.c * 100;

        gapsAtoB.push(gapAtB);
        gapsAtoC.push(gapAtC);

        if (rA.result !== 'OPEN') {
          add(cfgA, rA.slPct, rA.result, 0);
          if (dir === 'SHORT') add(cfgAs, rA.slPct, rA.result);
          else                 add(cfgAl, rA.slPct, rA.result);
          if (bar.ts >= FROM_RECENT) add(cfgAr, rA.slPct, rA.result);
        }
        if (rB.result !== 'OPEN') {
          add(cfgB, rB.slPct, rB.result, gapAtB);
          if (dir === 'SHORT') add(cfgBs, rB.slPct, rB.result);
          else                 add(cfgBl, rB.slPct, rB.result);
          if (bar.ts >= FROM_RECENT) add(cfgBr, rB.slPct, rB.result);
        }
        if (rC.result !== 'OPEN') {
          add(cfgC, rC.slPct, rC.result, gapAtC);
          if (bar.ts >= FROM_RECENT) add(cfgCr, rC.slPct, rC.result);
        }
      }
    }

    console.log(`A=${cfgA.n}(${wr(cfgA)}) B=${cfgB.n}(${wr(cfgB)}) C=${cfgC.n}(${wr(cfgC)})`);
  }

  // ─── Tabla ────────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' TABLA — 2024-06-01 → hoy\n');
  console.log('  Config                N      WR       EV/trade    Gap entrada');
  console.log('  ' + '─'.repeat(62));

  function row(label: string, b: Bucket, showGap = true) {
    const gapStr = showGap ? gap(b) : '      -     ';
    console.log(
      `  ${label.padEnd(21)} ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}   ${ev(b).padStart(13)}   ${gapStr}`
    );
  }

  row('A — close peak2',    cfgA,  false);
  row('  SHORT',            cfgAs, false);
  row('  LONG',             cfgAl, false);
  row('B — open  bar+1',    cfgB);
  row('  SHORT',            cfgBs, false);
  row('  LONG',             cfgBl, false);
  row('C — close bar+1',    cfgC);

  console.log('\n' + '─'.repeat(72));
  console.log(' PERÍODO RECIENTE — 2026-03-01 → hoy\n');
  row('A — close peak2', cfgAr, false);
  row('B — open  bar+1', cfgBr);
  row('C — close bar+1', cfgCr);

  // ─── Distribución gaps ────────────────────────────────────────────────────

  function stats(arr: number[]) {
    const s = [...arr].sort((a,b) => a-b);
    const avg = arr.reduce((a,b) => a+b, 0) / arr.length;
    const p10 = s[Math.floor(s.length*0.10)];
    const p50 = s[Math.floor(s.length*0.50)];
    const p90 = s[Math.floor(s.length*0.90)];
    const pctPositive = arr.filter(x => x > 0).length / arr.length * 100;
    return { avg, p10, p50, p90, pctPositive };
  }

  const sB = stats(gapsAtoB);
  const sC = stats(gapsAtoC);

  console.log('\n' + '─'.repeat(72));
  console.log(' GAP DE PRECIO (positivo = entrada peor que peak2 close)\n');
  console.log(`  A→B (open bar+1):  avg=${sB.avg>=0?'+':''}${sB.avg.toFixed(4)}%  p10=${sB.p10.toFixed(4)}%  p50=${sB.p50.toFixed(4)}%  p90=${sB.p90.toFixed(4)}%`);
  console.log(`  A→C (close bar+1): avg=${sC.avg>=0?'+':''}${sC.avg.toFixed(4)}%  p10=${sC.p10.toFixed(4)}%  p50=${sC.p50.toFixed(4)}%  p90=${sC.p90.toFixed(4)}%`);
  console.log(`  Trades con gap B positivo: ${sB.pctPositive.toFixed(1)}%  |  gap C positivo: ${sC.pctPositive.toFixed(1)}%`);

  // ─── Veredicto ────────────────────────────────────────────────────────────

  const wrA = cfgA.n > 0 ? cfgA.wins/cfgA.n*100 : 0;
  const wrB = cfgB.n > 0 ? cfgB.wins/cfgB.n*100 : 0;
  const wrC = cfgC.n > 0 ? cfgC.wins/cfgC.n*100 : 0;

  console.log('\n' + '─'.repeat(72));
  console.log(' VEREDICTO\n');
  console.log(`  A (backtest):   WR=${wrA.toFixed(1)}%`);
  console.log(`  B (open bar+1): WR=${wrB.toFixed(1)}%  Δ vs A = ${(wrB-wrA>=0?'+':'')}${(wrB-wrA).toFixed(1)}pp`);
  console.log(`  C (close bar+1): WR=${wrC.toFixed(1)}%  Δ vs A = ${(wrC-wrA>=0?'+':'')}${(wrC-wrA).toFixed(1)}pp`);

  console.log('');
  const gapBvsA = Math.abs(wrB - wrA);
  if (gapBvsA < 2) {
    console.log('  → Open bar+1 ≈ peak2 close. Backtest H6/H7 es representativo de producción con Trigger 1m.');
    console.log('    Implementar Trigger 1m en Mec C cierra el gap casi completamente.');
  } else if (gapBvsA < 5) {
    console.log('  → Gap moderado (2-5pp). El Trigger 1m mejora significativamente pero no es perfecto.');
    console.log('    Evaluar si los primeros minutos del bar+1 tienen drift adicional.');
  } else {
    console.log('  → Gap mayor al esperado. El open del bar+1 ya diverge bastante del peak2.');
    console.log('    Investigar estructura de velas en peak2 (mechas largas = gaps grandes).');
  }

  console.log('\n' + '═'.repeat(72));
}

run().catch(console.error);
