/**
 * h51-mood-matrix-full.ts
 *
 * Matriz Market Mood sobre el sistema IC Matrix COMPLETO — todos los símbolos productivos.
 * M1A (RSI ≥ 60) + CIMA (RSI 48–62). SHORT y LONG.
 *
 * INDICADORES (basados en investigación):
 *   15m: ΔCI_15m (dirección CI en 1h), BBW_15m (Bollinger Band Width — literatura: squeeze filter)
 *   1h:  ΔCI_1h (dirección CI en 4h), ER_1h (Efficiency Ratio Kaufman — literatura: mejor en 1h+), CI_1h nivel
 *
 *   ER_15m DESCARTADO: 87% de trades tienen ER < 0.382 en 15m por la naturaleza de CIMA/M1A
 *   (entran en mercados que ya frenaron su impulso → ER estructuralmente bajo, no discriminante).
 *
 * OBJETIVO: encontrar qué combinación de indicadores concentra las pérdidas
 *   para diseñar el Market Mood Gate con N estadísticamente sólido.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h51-mood-matrix-full.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';
import { buildMarketMood, DEFAULT_MOOD_CONFIG } from '../../framework/model/market-mood';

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
const SLOT_1H  = 3_600_000;

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Mechanism = 'M1A' | 'CIMA';

interface Trade {
  sym:        string;
  ts:         number;
  dir:        'SHORT' | 'LONG';
  isOos:      boolean;
  win:        boolean;
  mechanism:  Mechanism;
  ciDelta15m: number;
  bbw15m:     number;  // Bollinger Band Width % en 15m
  ciDelta1h:  number;
  er1h:       number;
  ciNow1h:    number;
  adxNow1h:   number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], ts: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = ts - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < ts && e.ts >= cutoff && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wrOf(arr: Trade[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}

function ic(w: number, n: number): string {
  if (isNaN(w) || n < 10) return ' — ';
  return w >= 88 ? '✅' : w >= 82 ? '⚠️' : '❌';
}

function cell(arr: Trade[]): string {
  const w = wrOf(arr), n = arr.length;
  if (n < 10) return '     —     '.padEnd(15);
  return `${ic(w,n)} ${w.toFixed(1)}% N=${n}`.padEnd(15);
}

function lookup1hIdx(signalTs: number, bars1h: any[]): number {
  const slot = Math.floor(signalTs / SLOT_1H) * SLOT_1H;
  for (let j = bars1h.length - 1; j >= 0; j--) {
    if (bars1h[j].ts <= slot) return j;
  }
  return -1;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const bb15m    = calcBB(bars15m.map(b => b.c));

    const mood15m  = buildMarketMood(bars15m, DEFAULT_MOOD_CONFIG);
    const mood1h   = buildMarketMood(bars1h, { ...DEFAULT_MOOD_CONFIG, deltaBars: 4 });

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 1 >= bars15m.length) continue;

      const isM1A  = m1Rsi >= 60;
      const isCima = m1Rsi >= 48 && m1Rsi < 62;
      if (!isM1A && !isCima) continue;
      const mechanism: Mechanism = isM1A ? 'M1A' : 'CIMA';

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      const prev1h = dir === 'SHORT'
        ? findPeak(peaks1h, signal.ts) : findPeak(troughs1h, signal.ts);

      if (mechanism === 'CIMA') {
        const result = detectCima(
          signal, drop, prev1h, undefined,
          signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope,
        );
        if (!result?.fires) continue;
      } else {
        if (drop < 3) continue;
        if (!prev1h || prev1h.rsi < 60) continue;
      }

      // Gate B: slope RSI 1h últimas 4h
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope >= 0 : slope <= 0) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const m15   = mood15m[i];
      const idx1h = lookup1hIdx(signal.ts, bars1h);
      const m1h   = idx1h >= 0 ? mood1h[idx1h] : null;

      trades.push({
        sym, ts: signal.ts, dir: dir as 'SHORT' | 'LONG',
        isOos: signal.ts >= FROM_OOS, win: sim.result === 'TP',
        mechanism,
        ciDelta15m: m15.ciDelta,
        bbw15m:     bb15m.bw[i] * 100,   // en %
        ciDelta1h:  m1h?.ciDelta ?? 0,
        er1h:       m1h?.er      ?? 0.5,
        ciNow1h:    m1h?.ciNow   ?? 50,
        adxNow1h:   m1h?.adxNow  ?? 15,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Tabla 1D ─────────────────────────────────────────────────────────────────

function print1D(
  title: string,
  oos: Trade[],
  buckets: [string, (t: Trade) => boolean][],
) {
  console.log('\n' + '═'.repeat(76));
  console.log(' ' + title);
  console.log('─'.repeat(76));
  console.log(` ${'Bucket'.padEnd(24)}  ${'TOTAL'.padEnd(15)}  ${'M1A'.padEnd(15)}  ${'CIMA'.padEnd(15)}`);
  console.log('─'.repeat(76));
  for (const [label, fn] of buckets) {
    const sub  = oos.filter(fn);
    const m1a  = sub.filter(t => t.mechanism === 'M1A');
    const cima = sub.filter(t => t.mechanism === 'CIMA');
    console.log(` ${label.padEnd(24)}  ${cell(sub)}  ${cell(m1a)}  ${cell(cima)}`);
  }
}

// ─── Matriz 2D ────────────────────────────────────────────────────────────────

function print2D(
  title: string,
  oos: Trade[],
  rows: [string, (t: Trade) => boolean][],
  cols: [string, (t: Trade) => boolean][],
) {
  const colW = 17;
  console.log('\n' + '═'.repeat(76));
  console.log(' ' + title);
  console.log('─'.repeat(76));
  console.log(' ' + ' '.repeat(16) + cols.map(([l]) => l.padEnd(colW)).join(''));
  console.log('─'.repeat(76));
  for (const [rl, rfn] of rows) {
    const rowData = oos.filter(rfn);
    let line = ` ${rl.padEnd(14)}  `;
    for (const [, cfn] of cols) {
      const sub = rowData.filter(cfn);
      const w = wrOf(sub), n = sub.length;
      if (n < 10) { line += '    —        '.padEnd(colW); continue; }
      line += `${ic(w,n)} ${w.toFixed(1)}% N=${n}`.padEnd(colW);
    }
    console.log(line);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(76));
  console.log(' H51 — Market Mood Matrix COMPLETA — todos los símbolos productivos');
  console.log(` Símbolos: ${SYMBOLS.length} | IS: 2024-06→2025-06 | OOS: 2025-06→hoy`);
  console.log(' Indicadores: ΔCI_15m | BBW_15m | ΔCI_1h | ER_1h | CI_1h nivel');
  console.log('═'.repeat(76) + '\n');

  const all: Trade[] = [];
  let ok = 0, fail = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)}`);
    const t = await processSym(sym);
    if (!t.length) { fail++; console.log('sin datos'); continue; }
    all.push(...t);
    ok++;
    const oos = t.filter(x => x.isOos);
    console.log(`OOS: M1A=${oos.filter(x=>x.mechanism==='M1A').length} CIMA=${oos.filter(x=>x.mechanism==='CIMA').length}`);
  }

  const oos = all.filter(t => t.isOos);
  const is  = all.filter(t => !t.isOos);
  const m1a  = oos.filter(t => t.mechanism === 'M1A');
  const cima = oos.filter(t => t.mechanism === 'CIMA');

  console.log('\n' + '═'.repeat(76));
  console.log(` Símbolos procesados: ${ok}/${SYMBOLS.length}`);
  console.log(` IS: ${is.length} | OOS: ${oos.length}`);
  console.log(` M1A: ${m1a.length} WR%=${wrOf(m1a).toFixed(1)}%  |  CIMA: ${cima.length} WR%=${wrOf(cima).toFixed(1)}%`);
  console.log(` SHORT: ${oos.filter(t=>t.dir==='SHORT').length} WR%=${wrOf(oos.filter(t=>t.dir==='SHORT')).toFixed(1)}%  |  LONG: ${oos.filter(t=>t.dir==='LONG').length} WR%=${wrOf(oos.filter(t=>t.dir==='LONG')).toFixed(1)}%`);

  // ── [1] ΔCI 15m ───────────────────────────────────────────────────────────
  print1D('[1] ΔCI 15m — dirección CI en última hora (4 velas × 15m)', oos, [
    ['ΔCI > +12  (fuerte↑)',   t => t.ciDelta15m > 12],
    ['ΔCI +6 a +12',           t => t.ciDelta15m > 6 && t.ciDelta15m <= 12],
    ['ΔCI -6 a +6  (estable)', t => t.ciDelta15m >= -6 && t.ciDelta15m <= 6],
    ['ΔCI -12 a -6',           t => t.ciDelta15m < -6 && t.ciDelta15m >= -12],
    ['ΔCI < -12  (fuerte↓)',  t => t.ciDelta15m < -12],
  ]);

  // ── [2] BBW 15m ───────────────────────────────────────────────────────────
  print1D('[2] BBW 15m — Bollinger Band Width % (contracción/expansión)', oos, [
    ['BBW < 2%   (squeeze)',   t => t.bbw15m < 2],
    ['BBW 2–5%',               t => t.bbw15m >= 2 && t.bbw15m < 5],
    ['BBW 5–10%',              t => t.bbw15m >= 5 && t.bbw15m < 10],
    ['BBW 10–20%',             t => t.bbw15m >= 10 && t.bbw15m < 20],
    ['BBW > 20%  (expansión)', t => t.bbw15m >= 20],
  ]);

  // ── [3] ΔCI 1h ────────────────────────────────────────────────────────────
  print1D('[3] ΔCI 1h — dirección CI en últimas 4h (4 velas × 1h)', oos, [
    ['ΔCI_1h > +12  (fuerte↑)', t => t.ciDelta1h > 12],
    ['ΔCI_1h +6 a +12',         t => t.ciDelta1h > 6 && t.ciDelta1h <= 12],
    ['ΔCI_1h -6 a +6 (estable)',t => t.ciDelta1h >= -6 && t.ciDelta1h <= 6],
    ['ΔCI_1h < -6  (bajando)',  t => t.ciDelta1h < -6],
  ]);

  // ── [4] ER 1h ─────────────────────────────────────────────────────────────
  print1D('[4] ER 1h — Efficiency Ratio Kaufman 1995 (mejor en 1h+)', oos, [
    ['ER_1h < 0.20  (ruido)',  t => t.er1h < 0.20],
    ['ER_1h 0.20–0.382',       t => t.er1h >= 0.20 && t.er1h < 0.382],
    ['ER_1h 0.382–0.618',      t => t.er1h >= 0.382 && t.er1h < 0.618],
    ['ER_1h > 0.618 (trend)',  t => t.er1h >= 0.618],
  ]);

  // ── [5] CI nivel 1h ───────────────────────────────────────────────────────
  print1D('[5] CI nivel 1h — régimen de ruido en 1h (Dreiss 1992)', oos, [
    ['CI_1h < 38.2 (trending)', t => t.ciNow1h < 38.2],
    ['CI_1h 38–50',             t => t.ciNow1h >= 38.2 && t.ciNow1h < 50],
    ['CI_1h 50–61.8',           t => t.ciNow1h >= 50 && t.ciNow1h < 61.8],
    ['CI_1h > 61.8 (choppy)',   t => t.ciNow1h >= 61.8],
  ]);

  // ── [6] Matriz ΔCI_15m × ΔCI_1h ──────────────────────────────────────────
  print2D('[6] MATRIZ — ΔCI_15m × ΔCI_1h', oos,
    [
      ['ΔCI15↑>+6',  t => t.ciDelta15m > 6],
      ['ΔCI15 est',  t => t.ciDelta15m >= -6 && t.ciDelta15m <= 6],
      ['ΔCI15↓<-6',  t => t.ciDelta15m < -6],
    ],
    [
      ['ΔCI1h↑>+6',  t => t.ciDelta1h > 6],
      ['ΔCI1h estable', t => t.ciDelta1h >= -6 && t.ciDelta1h <= 6],
      ['ΔCI1h↓<-6',  t => t.ciDelta1h < -6],
    ],
  );

  // ── [7] Matriz ΔCI_15m × ER_1h ───────────────────────────────────────────
  print2D('[7] MATRIZ — ΔCI_15m × ER_1h', oos,
    [
      ['ΔCI15↑>+6',  t => t.ciDelta15m > 6],
      ['ΔCI15 est',  t => t.ciDelta15m >= -6 && t.ciDelta15m <= 6],
      ['ΔCI15↓<-6',  t => t.ciDelta15m < -6],
    ],
    [
      ['ER_1h<0.382', t => t.er1h < 0.382],
      ['ER_1h 0.38–0.62', t => t.er1h >= 0.382 && t.er1h < 0.618],
      ['ER_1h>0.618', t => t.er1h >= 0.618],
    ],
  );

  // ── [8] Matriz BBW_15m × ΔCI_1h ──────────────────────────────────────────
  print2D('[8] MATRIZ — BBW_15m × ΔCI_1h', oos,
    [
      ['BBW < 5%',   t => t.bbw15m < 5],
      ['BBW 5–10%',  t => t.bbw15m >= 5 && t.bbw15m < 10],
      ['BBW > 10%',  t => t.bbw15m >= 10],
    ],
    [
      ['ΔCI1h↑>+6',    t => t.ciDelta1h > 6],
      ['ΔCI1h estable', t => t.ciDelta1h >= -6 && t.ciDelta1h <= 6],
      ['ΔCI1h↓<-6',    t => t.ciDelta1h < -6],
    ],
  );

  // ── [9] Pérdidas — concentración por indicador ────────────────────────────
  const losses = oos.filter(t => !t.win);
  console.log('\n' + '═'.repeat(76));
  console.log(' [9] CONCENTRACIÓN DE PÉRDIDAS OOS');
  console.log('─'.repeat(76));
  console.log(` Total pérdidas: ${losses.length} / ${oos.length} (${(losses.length/oos.length*100).toFixed(1)}%)`);
  console.log(` M1A: ${losses.filter(t=>t.mechanism==='M1A').length}  CIMA: ${losses.filter(t=>t.mechanism==='CIMA').length}\n`);

  const pct = (sub: Trade[]) => {
    const l = sub.filter(t => !t.win).length;
    return `${l} (${losses.length ? (l/losses.length*100).toFixed(1) : 0}%)`;
  };
  const wr2 = (sub: Trade[]) => sub.length ? ` WR%=${wrOf(sub).toFixed(1)}%` : '';

  console.log(` ΔCI_15m > +6:      ${pct(oos.filter(t=>t.ciDelta15m>6))}${wr2(oos.filter(t=>t.ciDelta15m>6))}`);
  console.log(` ΔCI_15m > +12:     ${pct(oos.filter(t=>t.ciDelta15m>12))}${wr2(oos.filter(t=>t.ciDelta15m>12))}`);
  console.log(` ΔCI_1h > +6:       ${pct(oos.filter(t=>t.ciDelta1h>6))}${wr2(oos.filter(t=>t.ciDelta1h>6))}`);
  console.log(` ER_1h > 0.618:     ${pct(oos.filter(t=>t.er1h>=0.618))}${wr2(oos.filter(t=>t.er1h>=0.618))}`);
  console.log(` BBW_15m < 5%:      ${pct(oos.filter(t=>t.bbw15m<5))}${wr2(oos.filter(t=>t.bbw15m<5))}`);
  console.log(` CI_1h > 61.8:      ${pct(oos.filter(t=>t.ciNow1h>61.8))}${wr2(oos.filter(t=>t.ciNow1h>61.8))}`);

  console.log('\n' + '═'.repeat(76));
  console.log(' FIN H51');
  console.log('═'.repeat(76));
}

main().catch(console.error);
