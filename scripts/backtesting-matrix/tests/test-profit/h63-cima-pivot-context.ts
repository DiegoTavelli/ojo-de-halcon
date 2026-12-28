/**
 * h63-cima-pivot-context.ts
 *
 * Contexto del último pivot 15m antes del CIMA.
 *
 * Para SHORT: último máximo local 15m (high > neighbors) antes del signal.
 * Para LONG:  último mínimo local 15m antes del signal.
 *
 * Métricas (todo pasado, sin look-ahead):
 *   pivotAge    — velas 15m desde el pivot hasta el CIMA
 *   pivotDrop   — % caída de precio desde el pivot hasta el cierre del CIMA (SHORT)
 *                  % subida de precio para LONG
 *
 * Hipótesis:
 *   - Si el pivot fue hace poco Y el precio apenas cayó → momentum no terminó (ENA/NEAR hoy)
 *   - Si el pivot fue hace bastante Y cayó bastante → distribución real
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h63-cima-pivot-context.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { evaluateLupaCima } from '../../framework/model/lupa-cima';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const PIVOT_WINDOW = 48; // buscar pivot en las últimas 48 velas 15m = 12h

interface Trade {
  sym:       string;
  ts:        number;
  isOos:     boolean;
  win:       boolean;
  dir:       'SHORT' | 'LONG';
  pivotAge:  number | null;  // velas 15m desde el último pivot
  pivotDrop: number | null;  // % movimiento desde pivot hasta CIMA
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16*3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms; let best: Rsi1hExtreme | null = null;
  for (const e of ex) if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  return best;
}

/**
 * Encuentra el último pivot local 15m antes de idx.
 * SHORT: máximo local (high[j] > high[j-1] && high[j] > high[j+1])
 * LONG:  mínimo local (low[j]  < low[j-1]  && low[j]  < low[j+1])
 * Busca en la ventana [idx - PIVOT_WINDOW, idx - 2] para evitar el propio pico.
 */
function findLastPivot(
  bars: Array<{ h: number; l: number; c: number }>,
  idx: number,
  dir: 'SHORT' | 'LONG',
): { age: number; price: number } | null {
  const start = Math.max(1, idx - PIVOT_WINDOW);
  // Buscar de más reciente a más antiguo
  for (let j = idx - 2; j >= start; j--) {
    if (j - 1 < 0 || j + 1 >= bars.length) continue;
    if (dir === 'SHORT') {
      if (bars[j].h > bars[j - 1].h && bars[j].h > bars[j + 1].h) {
        return { age: idx - j, price: bars[j].h };
      }
    } else {
      if (bars[j].l < bars[j - 1].l && bars[j].l < bars[j + 1].l) {
        return { age: idx - j, price: bars[j].l };
      }
    }
  }
  return null;
}

function wr(arr: Trade[]): string {
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 1 >= rsi15m.length) continue;
      if (isNaN(rsi15m[i + 1])) continue;

      // Gate slope 1h (producción)
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev4h = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow   === -1 && bars1h[j].ts <= signal.ts)             idxNow   = j;
        if (idxNow   !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev4h = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev4h >= 0)
        ? rsi1hArr[idxNow] - rsi1hArr[idxPrev4h] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      const prev1h = dir === 'SHORT'
        ? findPrev1h(peaks1h, signal.ts)
        : findPrev1h(troughs1h, signal.ts);

      const bar = bars15m[i];
      const range = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;

      const lupa = evaluateLupaCima({
        rsiPeak: m1Rsi, direction: dir, prev1hExtreme: prev1h,
        rsi1h: signal.ctx1h.rsi, wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });
      if (!lupa.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // ── Pivot 15m (todo pasado, idx i-2 hacia atrás) ─────────────────────
      const pivot = findLastPivot(bars15m, i, dir);

      let pivotDrop: number | null = null;
      if (pivot) {
        const priceCima = bars15m[i].c;
        pivotDrop = dir === 'SHORT'
          ? (pivot.price - priceCima) / pivot.price * 100
          : (priceCima - pivot.price) / pivot.price * 100;
      }

      out.push({
        sym, ts: signal.ts,
        isOos: signal.ts >= FROM_OOS,
        win: sim.result === 'TP',
        dir,
        pivotAge:  pivot?.age  ?? null,
        pivotDrop: pivotDrop,
      });
    }

    return out;
  } catch { return []; }
}

function printBuckets(
  label: string,
  buckets: { label: string; fn: (t: Trade) => boolean }[],
  all: Trade[],
) {
  console.log(`\n${'═'.repeat(68)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(68));
  console.log(`${'Bucket'.padEnd(26)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log('─'.repeat(56));
  for (const { label: l, fn } of buckets) {
    const g = all.filter(fn);
    console.log(`${l.padEnd(26)} ${String(g.filter(t=>!t.isOos).length).padStart(6)} ${wr(g.filter(t=>!t.isOos)).padStart(7)} ${String(g.filter(t=>t.isOos).length).padStart(6)} ${wr(g.filter(t=>t.isOos)).padStart(7)}`);
  }
}

function printGates(
  label: string,
  gates: { label: string; fn: (t: Trade) => boolean }[],
  all: Trade[],
) {
  const total = all.length;
  console.log(`\n${'═'.repeat(76)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(76));
  console.log(`${'Gate'.padEnd(36)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'veto%'.padStart(7)}`);
  console.log('─'.repeat(76));
  for (const { label: l, fn } of gates) {
    const pass = all.filter(fn);
    const filt = ((1 - pass.length / total) * 100).toFixed(1) + '%';
    console.log(`${l.padEnd(36)} ${String(pass.filter(t=>!t.isOos).length).padStart(6)} ${wr(pass.filter(t=>!t.isOos)).padStart(7)} ${String(pass.filter(t=>t.isOos).length).padStart(6)} ${wr(pass.filter(t=>t.isOos)).padStart(7)} ${filt.padStart(7)}`);
  }
}

async function main() {
  console.log('\nCargando datos...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }

  const is_ = all.filter(t => !t.isOos);
  const oos  = all.filter(t =>  t.isOos);
  console.log(`\n\nTotal CIMAs: ${all.length} | IS: ${is_.length} | OOS: ${oos.length}`);
  console.log(`Baseline — IS ${wr(is_)}  OOS ${wr(oos)}`);

  // ── PIVOT AGE ─────────────────────────────────────────────────────────────

  printBuckets('PIVOT AGE — velas 15m desde el último pivot hasta el CIMA', [
    { label: 'sin pivot (>12h)',    fn: t => t.pivotAge === null },
    { label: '1-3 velas (~45m)',   fn: t => t.pivotAge !== null && t.pivotAge <= 3 },
    { label: '4-6 velas (~1.5h)',  fn: t => t.pivotAge !== null && t.pivotAge >= 4  && t.pivotAge <= 6 },
    { label: '7-12 velas (~3h)',   fn: t => t.pivotAge !== null && t.pivotAge >= 7  && t.pivotAge <= 12 },
    { label: '13-20 velas (~5h)',  fn: t => t.pivotAge !== null && t.pivotAge >= 13 && t.pivotAge <= 20 },
    { label: '21-32 velas (~8h)',  fn: t => t.pivotAge !== null && t.pivotAge >= 21 && t.pivotAge <= 32 },
    { label: '33-48 velas (~12h)', fn: t => t.pivotAge !== null && t.pivotAge >= 33 },
  ], all);

  // ── PIVOT DROP ────────────────────────────────────────────────────────────

  printBuckets('PIVOT DROP — % movimiento precio desde pivot hasta CIMA', [
    { label: 'sin pivot',          fn: t => t.pivotDrop === null },
    { label: 'precio subió (neg)', fn: t => t.pivotDrop !== null && t.pivotDrop < 0 },
    { label: 'drop 0-0.5%',       fn: t => t.pivotDrop !== null && t.pivotDrop >= 0   && t.pivotDrop < 0.5 },
    { label: 'drop 0.5-1%',       fn: t => t.pivotDrop !== null && t.pivotDrop >= 0.5 && t.pivotDrop < 1 },
    { label: 'drop 1-2%',         fn: t => t.pivotDrop !== null && t.pivotDrop >= 1   && t.pivotDrop < 2 },
    { label: 'drop 2-4%',         fn: t => t.pivotDrop !== null && t.pivotDrop >= 2   && t.pivotDrop < 4 },
    { label: 'drop ≥4%',          fn: t => t.pivotDrop !== null && t.pivotDrop >= 4 },
  ], all);

  // ── GATES ─────────────────────────────────────────────────────────────────

  printGates('GATES por pivot age', [
    { label: 'pivotAge ≥4 o sin pivot',   fn: t => t.pivotAge === null || t.pivotAge >= 4 },
    { label: 'pivotAge ≥7 o sin pivot',   fn: t => t.pivotAge === null || t.pivotAge >= 7 },
    { label: 'pivotAge ≥10 o sin pivot',  fn: t => t.pivotAge === null || t.pivotAge >= 10 },
    { label: 'pivotAge ≥16 o sin pivot',  fn: t => t.pivotAge === null || t.pivotAge >= 16 },
  ], all);

  printGates('GATES por pivot drop', [
    { label: 'drop ≥0.5% o sin pivot',   fn: t => t.pivotDrop === null || t.pivotDrop >= 0.5 },
    { label: 'drop ≥1% o sin pivot',     fn: t => t.pivotDrop === null || t.pivotDrop >= 1 },
    { label: 'drop ≥2% o sin pivot',     fn: t => t.pivotDrop === null || t.pivotDrop >= 2 },
    { label: 'drop ≥3% o sin pivot',     fn: t => t.pivotDrop === null || t.pivotDrop >= 3 },
  ], all);

  printGates('GATES combinados age × drop', [
    { label: 'age≥7 AND drop≥1% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 7)  && (t.pivotDrop === null || t.pivotDrop >= 1) },
    { label: 'age≥7 AND drop≥2% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 7)  && (t.pivotDrop === null || t.pivotDrop >= 2) },
    { label: 'age≥10 AND drop≥1% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 10) && (t.pivotDrop === null || t.pivotDrop >= 1) },
    { label: 'age≥10 AND drop≥2% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 10) && (t.pivotDrop === null || t.pivotDrop >= 2) },
    { label: 'age≥16 AND drop≥1% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 16) && (t.pivotDrop === null || t.pivotDrop >= 1) },
    { label: 'age≥4 AND drop≥2% (o sin piv)',
      fn: t => (t.pivotAge === null || t.pivotAge >= 4)  && (t.pivotDrop === null || t.pivotDrop >= 2) },
  ], all);

  console.log('\n' + '═'.repeat(76) + '\n');
}

main().catch(console.error);
