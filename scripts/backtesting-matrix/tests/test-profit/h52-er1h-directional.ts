/**
 * h52-er1h-directional.ts
 *
 * Hipótesis: ER_1h signed (direccional) discrimina mejor que ER_1h absoluto.
 *
 * En h51 encontramos: ER_1h > 0.618 → M1A=82.3% ❌ pero CIMA=94.6% ✅
 * Hipótesis: el problema no es "hay tendencia" sino "la tendencia 1h va en contra de la señal".
 *
 * ER_1h_signed = (close[i] - close[i-10]) / Σ|close[j]-close[j-1]|  → [-1..+1]
 *   > 0: 1h tendiendo hacia arriba
 *   < 0: 1h tendiendo hacia abajo
 *
 * ALINEACIÓN:
 *   SHORT aligned   = er1hSigned < 0  (1h baja = confirma SHORT)
 *   LONG  aligned   = er1hSigned > 0  (1h sube = confirma LONG)
 *   Countertrend    = señal va contra la tendencia 1h
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h52-er1h-directional.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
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
const SLOT_1H  = 3_600_000;
const ER_PERIOD = 10;

// ─── ER signed (Kaufman directional) ─────────────────────────────────────────
// Rango [-1..+1]: positivo = precio neto subió, negativo = precio neto bajó.

function calcERSigned(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(0);
  for (let i = period; i < closes.length; i++) {
    const netMove  = closes[i] - closes[i - period]; // signed
    let totalPath  = 0;
    for (let j = i - period + 1; j <= i; j++) {
      totalPath += Math.abs(closes[j] - closes[j - 1]);
    }
    out[i] = totalPath > 0 ? Math.max(-1, Math.min(1, netMove / totalPath)) : 0;
  }
  return out;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Mechanism = 'M1A' | 'CIMA';

interface Trade {
  ts:          number;
  dir:         'SHORT' | 'LONG';
  isOos:       boolean;
  win:         boolean;
  mechanism:   Mechanism;
  er1hSigned:  number;   // [-1..+1]
  er1hAbs:     number;   // [0..+1]
  aligned:     boolean;  // er1hSigned y dir van en la misma dirección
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

function cell(arr: Trade[], pad = 20): string {
  const w = wrOf(arr), n = arr.length;
  if (n < 10) return '     —'.padEnd(pad);
  return `${ic(w, n)} ${w.toFixed(1)}% N=${n}`.padEnd(pad);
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

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const rsi15m     = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr   = calcWilderRsi(bars1h.map(b => b.c));
    const er1hSigned = calcERSigned(bars1h.map(b => b.c), ER_PERIOD);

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
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)            idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs)  { idxPrev = j; break; }
      }
      const slope = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope >= 0 : slope <= 0) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const idx1h = lookup1hIdx(signal.ts, bars1h);
      const er    = idx1h >= 0 ? er1hSigned[idx1h] : 0;

      // aligned = la tendencia 1h confirma la dirección de la señal
      const aligned = dir === 'SHORT' ? er < 0 : er > 0;

      trades.push({
        ts:         signal.ts,
        dir:        dir as 'SHORT' | 'LONG',
        isOos:      signal.ts >= FROM_OOS,
        win:        sim.result === 'TP',
        mechanism,
        er1hSigned: er,
        er1hAbs:    Math.abs(er),
        aligned,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Print helpers ────────────────────────────────────────────────────────────

function printSection(title: string, oos: Trade[], buckets: [string, (t: Trade) => boolean][]) {
  const W = 80;
  console.log('\n' + '═'.repeat(W));
  console.log(' ' + title);
  console.log('─'.repeat(W));
  console.log(` ${'Bucket'.padEnd(28)}  ${'TOTAL'.padEnd(20)}  ${'M1A'.padEnd(20)}  ${'CIMA'.padEnd(20)}`);
  console.log('─'.repeat(W));
  for (const [label, fn] of buckets) {
    const sub  = oos.filter(fn);
    const m1a  = sub.filter(t => t.mechanism === 'M1A');
    const cima = sub.filter(t => t.mechanism === 'CIMA');
    console.log(` ${label.padEnd(28)}  ${cell(sub)}  ${cell(m1a)}  ${cell(cima)}`);
  }
}

function printDirSplit(title: string, oos: Trade[], buckets: [string, (t: Trade) => boolean][]) {
  const W = 80;
  const short = oos.filter(t => t.dir === 'SHORT');
  const long  = oos.filter(t => t.dir === 'LONG');
  console.log('\n' + '═'.repeat(W));
  console.log(' ' + title);
  console.log('─'.repeat(W));
  console.log(` ${'Bucket'.padEnd(28)}  ${'SHORT'.padEnd(20)}  ${'LONG'.padEnd(20)}`);
  console.log('─'.repeat(W));
  for (const [label, fn] of buckets) {
    const s = short.filter(fn);
    const l = long.filter(fn);
    console.log(` ${label.padEnd(28)}  ${cell(s)}  ${cell(l)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(80));
  console.log(' H52 — ER 1h Direccional — alineación señal vs tendencia 1h');
  console.log(` Símbolos: ${SYMBOLS.length} | IS: 2024-06→2025-06 | OOS: 2025-06→hoy`);
  console.log(` ER_period: ${ER_PERIOD} velas 1h (= 10h lookback)`);
  console.log(' Hipótesis: SHORT en ER_1h > 0 (1h sube) = contratrend → peor WR%');
  console.log('═'.repeat(80) + '\n');

  const all: Trade[] = [];
  let ok = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)}`);
    const t = await processSym(sym);
    if (!t.length) { console.log('sin datos'); continue; }
    all.push(...t);
    ok++;
    const oos = t.filter(x => x.isOos);
    console.log(`OOS: M1A=${oos.filter(x=>x.mechanism==='M1A').length} CIMA=${oos.filter(x=>x.mechanism==='CIMA').length}`);
  }

  const oos  = all.filter(t => t.isOos);
  const m1a  = oos.filter(t => t.mechanism === 'M1A');
  const cima = oos.filter(t => t.mechanism === 'CIMA');

  console.log('\n' + '═'.repeat(80));
  console.log(` Símbolos: ${ok}/${SYMBOLS.length} | OOS: ${oos.length}`);
  console.log(` M1A: ${m1a.length} WR%=${wrOf(m1a).toFixed(1)}%  |  CIMA: ${cima.length} WR%=${wrOf(cima).toFixed(1)}%`);
  console.log(` SHORT: ${oos.filter(t=>t.dir==='SHORT').length} WR%=${wrOf(oos.filter(t=>t.dir==='SHORT')).toFixed(1)}%  |  LONG: ${oos.filter(t=>t.dir==='LONG').length} WR%=${wrOf(oos.filter(t=>t.dir==='LONG')).toFixed(1)}%`);
  console.log(` Aligned (1h confirma): ${oos.filter(t=>t.aligned).length} | Countertrend: ${oos.filter(t=>!t.aligned).length}`);

  // ── [1] ER_1h signed — todos ──────────────────────────────────────────────

  printSection('[1] ER_1h signed — buckets por magnitud y dirección (total OOS)', oos, [
    ['ER_1h < -0.618  (fuerte↓)',  t => t.er1hSigned < -0.618],
    ['ER_1h -0.618 a -0.382',      t => t.er1hSigned >= -0.618 && t.er1hSigned < -0.382],
    ['ER_1h -0.382 a 0 (flat↓)',  t => t.er1hSigned >= -0.382 && t.er1hSigned < 0],
    ['ER_1h 0 a +0.382 (flat↑)',  t => t.er1hSigned >= 0 && t.er1hSigned < 0.382],
    ['ER_1h +0.382 a +0.618',      t => t.er1hSigned >= 0.382 && t.er1hSigned < 0.618],
    ['ER_1h > +0.618  (fuerte↑)',  t => t.er1hSigned >= 0.618],
  ]);

  // ── [2] Alineación — clave ────────────────────────────────────────────────

  printSection('[2] ALINEACIÓN — ER_1h dirección vs dirección de señal', oos, [
    ['ALIGNED fuerte  (|er|>0.618)',  t => t.aligned && t.er1hAbs >= 0.618],
    ['ALIGNED débil   (|er|0.382-0.618)', t => t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['FLAT            (|er|<0.382)',  t => t.er1hAbs < 0.382],
    ['COUNTER débil   (|er|0.382-0.618)', t => !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['COUNTER fuerte  (|er|>0.618)', t => !t.aligned && t.er1hAbs >= 0.618],
  ]);

  // ── [3] Alineación por dirección de señal (SHORT vs LONG separados) ───────

  printDirSplit('[3] ALINEACIÓN por dirección de señal — SHORT vs LONG', oos, [
    ['ALIGNED fuerte  (|er|>0.618)',       t => t.aligned && t.er1hAbs >= 0.618],
    ['ALIGNED débil   (|er|0.382-0.618)',  t => t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['FLAT            (|er|<0.382)',        t => t.er1hAbs < 0.382],
    ['COUNTER débil   (|er|0.382-0.618)',  t => !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['COUNTER fuerte  (|er|>0.618)',       t => !t.aligned && t.er1hAbs >= 0.618],
  ]);

  // ── [4] M1A solo — el mecanismo problemático en h51 ──────────────────────

  printSection('[4] M1A — SHORT vs LONG × alineación ER_1h', m1a, [
    ['SHORT aligned fuerte',   t => t.dir === 'SHORT' && t.aligned && t.er1hAbs >= 0.618],
    ['SHORT aligned débil',    t => t.dir === 'SHORT' && t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['SHORT flat',             t => t.dir === 'SHORT' && t.er1hAbs < 0.382],
    ['SHORT counter débil',    t => t.dir === 'SHORT' && !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['SHORT counter fuerte',   t => t.dir === 'SHORT' && !t.aligned && t.er1hAbs >= 0.618],
    ['─────────────────────', _t => false],
    ['LONG aligned fuerte',    t => t.dir === 'LONG' && t.aligned && t.er1hAbs >= 0.618],
    ['LONG aligned débil',     t => t.dir === 'LONG' && t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['LONG flat',              t => t.dir === 'LONG' && t.er1hAbs < 0.382],
    ['LONG counter débil',     t => t.dir === 'LONG' && !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['LONG counter fuerte',    t => t.dir === 'LONG' && !t.aligned && t.er1hAbs >= 0.618],
  ]);

  // ── [5] CIMA solo — debería ser menos sensible a la dirección 1h ─────────

  printSection('[5] CIMA — SHORT vs LONG × alineación ER_1h', cima, [
    ['SHORT aligned fuerte',   t => t.dir === 'SHORT' && t.aligned && t.er1hAbs >= 0.618],
    ['SHORT aligned débil',    t => t.dir === 'SHORT' && t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['SHORT flat',             t => t.dir === 'SHORT' && t.er1hAbs < 0.382],
    ['SHORT counter débil',    t => t.dir === 'SHORT' && !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['SHORT counter fuerte',   t => t.dir === 'SHORT' && !t.aligned && t.er1hAbs >= 0.618],
    ['─────────────────────', _t => false],
    ['LONG aligned fuerte',    t => t.dir === 'LONG' && t.aligned && t.er1hAbs >= 0.618],
    ['LONG aligned débil',     t => t.dir === 'LONG' && t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['LONG flat',              t => t.dir === 'LONG' && t.er1hAbs < 0.382],
    ['LONG counter débil',     t => t.dir === 'LONG' && !t.aligned && t.er1hAbs >= 0.382 && t.er1hAbs < 0.618],
    ['LONG counter fuerte',    t => t.dir === 'LONG' && !t.aligned && t.er1hAbs >= 0.618],
  ]);

  // ── [6] Simulación veto COUNTER fuerte ────────────────────────────────────

  const strong  = oos.filter(t => !t.aligned && t.er1hAbs >= 0.618);
  const vetoed  = strong;
  const passing = oos.filter(t => !((!t.aligned) && t.er1hAbs >= 0.618));

  console.log('\n' + '═'.repeat(80));
  console.log(' [6] SIMULACIÓN — veto COUNTER fuerte (|er|>0.618 en contra de señal)');
  console.log('─'.repeat(80));
  console.log(` Sin veto:   WR%=${wrOf(oos).toFixed(1)}%  N=${oos.length}`);
  console.log(` Con veto:   WR%=${wrOf(passing).toFixed(1)}%  N=${passing.length}`);
  console.log(` Vetados:    ${vetoed.length} (${(vetoed.length/oos.length*100).toFixed(1)}%)  WR% vetados=${wrOf(vetoed).toFixed(1)}%`);
  console.log(` Mejora:     ${(wrOf(passing) - wrOf(oos)) >= 0 ? '+' : ''}${(wrOf(passing) - wrOf(oos)).toFixed(1)}pp`);
  console.log('');

  const m1aVet  = m1a.filter(t => !t.aligned && t.er1hAbs >= 0.618);
  const cimaVet = cima.filter(t => !t.aligned && t.er1hAbs >= 0.618);
  console.log(` M1A vetados:  ${m1aVet.length}  WR%=${wrOf(m1aVet).toFixed(1)}%`);
  console.log(` CIMA vetados: ${cimaVet.length}  WR%=${wrOf(cimaVet).toFixed(1)}%`);

  // ── [7] Veredicto ─────────────────────────────────────────────────────────

  const wrAligned = wrOf(oos.filter(t => t.aligned));
  const wrCounter = wrOf(oos.filter(t => !t.aligned));
  const diffAligned = wrAligned - wrCounter;
  const wrCounterStrong = wrOf(oos.filter(t => !t.aligned && t.er1hAbs >= 0.618));
  const diffStrong = wrOf(oos) - wrCounterStrong;

  console.log('\n' + '═'.repeat(80));
  console.log(' VEREDICTO');
  console.log('═'.repeat(80));
  console.log(` ALIGNED vs COUNTER (todos): ${diffAligned >= 0 ? '+' : ''}${diffAligned.toFixed(1)}pp`);
  console.log(` WR% ALIGNED=${wrAligned.toFixed(1)}% | COUNTER=${wrCounter.toFixed(1)}% | COUNTER_FUERTE=${wrCounterStrong.toFixed(1)}%`);
  console.log(` Gap COUNTER_FUERTE vs total: -${diffStrong.toFixed(1)}pp`);

  if (diffAligned >= 5 && diffStrong >= 5) {
    console.log('\n ✅ ER_1h direccional discrimina: alineación importa.');
    if (wrOf(passing) - wrOf(oos) >= 1) {
      console.log(` ✅ Veto COUNTER fuerte mejora WR% en +${(wrOf(passing) - wrOf(oos)).toFixed(1)}pp vetando ${(vetoed.length/oos.length*100).toFixed(1)}%`);
      console.log('    → Candidato para gate asimétrico (M1A COUNTER = veto, CIMA revisar)');
    }
  } else if (diffAligned >= 3) {
    console.log('\n ⚠️  Discrimina parcialmente — revisar si N es suficiente por bucket.');
  } else {
    console.log('\n ❌ ER_1h direccional no discrimina. La dirección de la tendencia 1h no es el driver.');
    console.log('    → Revisar hipótesis o explorar otras variables.');
  }

  console.log('\n' + '═'.repeat(80));
  console.log(' FIN H52');
  console.log('═'.repeat(80));
}

main().catch(console.error);
