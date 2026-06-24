/**
 * h59-cima-m1-proximity.ts
 *
 * Hipótesis de Diego: los CIMAs que ocurren cerca de un M1 (pico RSI 15m ≥60)
 * tienen mejor WR que los que están lejos.
 *
 * Para cada CIMA que dispara:
 *   - distPrev: velas 15m desde el M1 anterior más cercano (≥60 SHORT / ≤40 LONG)
 *   - distNext: velas 15m hasta el M1 posterior más cercano
 *
 * Segmentación WR:
 *   PREV: sin M1 | ≤4 | 5-8 | 9-16 | 17-32 | >32 velas
 *   NEXT: sin M1 | ≤4 | 5-8 | 9-16 | 17-32 | >32 velas
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h59-cima-m1-proximity.ts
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

// Threshold de M1 en 15m: pico RSI ≥60 SHORT / trough ≤40 LONG
const M1_THRESHOLD_SHORT = 60;
const M1_THRESHOLD_LONG  = 40;

interface Trade {
  sym:       string;
  ts:        number;
  isOos:     boolean;
  win:       boolean;
  distPrev:  number | null;  // velas 15m hasta M1 anterior (null = no hay en ventana)
  distNext:  number | null;  // velas 15m hasta M1 posterior (null = no hay en ventana)
  dir:       'SHORT' | 'LONG';
}

// Busca picos RSI 15m (≥60 SHORT / ≤40 LONG) en el array completo
function buildM1s15m(rsi: number[], dir: 'SHORT' | 'LONG'): number[] {
  const idxs: number[] = [];
  for (let i = 1; i < rsi.length - 1; i++) {
    if (isNaN(rsi[i])) continue;
    if (dir === 'SHORT' &&
        rsi[i] >= M1_THRESHOLD_SHORT &&
        rsi[i] > rsi[i - 1] &&
        rsi[i] > rsi[i + 1]) {
      idxs.push(i);
    }
    if (dir === 'LONG' &&
        rsi[i] <= M1_THRESHOLD_LONG &&
        rsi[i] < rsi[i - 1] &&
        rsi[i] < rsi[i + 1]) {
      idxs.push(i);
    }
  }
  return idxs;
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16 * 3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms;
  let best: Rsi1hExtreme | null = null;
  for (const e of ex) {
    if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wr(arr: Trade[]): string {
  if (!arr.length) return '  N/A ';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,           TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,           TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3_600_000, TO, false);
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

    // Precomputar M1s 15m SHORT y LONG
    const m1sShort = buildM1s15m(rsi15m, 'SHORT');
    const m1sLong  = buildM1s15m(rsi15m, 'LONG');

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 1 >= rsi15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;

      // Gate slope 1h (igual a producción)
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      const prev1h = dir === 'SHORT'
        ? findPrev1h(peaks1h, signal.ts)
        : findPrev1h(troughs1h, signal.ts);

      const bar = bars15m[i];
      const range = bar.h - bar.l;
      const upperWick = bar.h - Math.max(bar.o, bar.c);
      const wickRatio = range > 0 ? upperWick / range : undefined;

      const lupa = evaluateLupaCima({
        rsiPeak:         m1Rsi,
        direction:       dir,
        prev1hExtreme:   prev1h,
        rsi1h:           signal.ctx1h.rsi,
        wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });

      if (!lupa.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // ─── Calcular distancia a M1s 15m ──────────────────────────────────────
      const m1s = dir === 'SHORT' ? m1sShort : m1sLong;
      const WINDOW = 64; // máx 64 velas 15m = 16h

      // M1 anterior más cercano (excluye el pico actual i)
      let distPrev: number | null = null;
      for (let k = m1s.length - 1; k >= 0; k--) {
        const idx = m1s[k];
        if (idx >= i) continue; // solo anteriores
        const dist = i - idx;
        if (dist > WINDOW) break;
        distPrev = dist;
        break;
      }

      // M1 posterior más cercano
      let distNext: number | null = null;
      for (let k = 0; k < m1s.length; k++) {
        const idx = m1s[k];
        if (idx <= i) continue; // solo posteriores
        const dist = idx - i;
        if (dist > WINDOW) break;
        distNext = dist;
        break;
      }

      out.push({
        sym, ts: signal.ts,
        isOos: signal.ts >= FROM_OOS,
        win:   sim.result === 'TP',
        distPrev,
        distNext,
        dir,
      });
    }

    return out;
  } catch {
    return [];
  }
}

// ─── Bucket helpers ───────────────────────────────────────────────────────────

function bucket(dist: number | null): string {
  if (dist === null)  return 'sin M1 (>16h)';
  if (dist <= 4)      return '≤4  velas (~1h)';
  if (dist <= 8)      return '5-8 velas (~2h)';
  if (dist <= 16)     return '9-16 velas (~4h)';
  if (dist <= 32)     return '17-32 velas (~8h)';
  return               '33-64 velas (~16h)';
}

const BUCKET_ORDER = [
  '≤4  velas (~1h)',
  '5-8 velas (~2h)',
  '9-16 velas (~4h)',
  '17-32 velas (~8h)',
  '33-64 velas (~16h)',
  'sin M1 (>16h)',
];

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nCargando datos...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    const trades = await processSym(sym);
    all.push(...trades);
    process.stdout.write('.');
  }
  console.log(`\n\nTotal CIMAs: ${all.length} (IS: ${all.filter(t => !t.isOos).length} | OOS: ${all.filter(t => t.isOos).length})\n`);

  const is_  = all.filter(t => !t.isOos);
  const oos  = all.filter(t =>  t.isOos);

  // ─── BLOQUE A: WR por distancia al M1 ANTERIOR ───────────────────────────

  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' BLOQUE A — WR por distancia al M1 PREVIO más cercano (15m ≥60/≤40)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Bucket'.padEnd(22)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log('─'.repeat(56));

  for (const b of BUCKET_ORDER) {
    const isB  = is_.filter(t => bucket(t.distPrev) === b);
    const oosB = oos.filter(t => bucket(t.distPrev) === b);
    console.log(`${b.padEnd(22)} ${String(isB.length).padStart(6)} ${wr(isB).padStart(7)} ${String(oosB.length).padStart(6)} ${wr(oosB).padStart(7)}`);
  }

  // ─── BLOQUE B: WR por distancia al M1 POSTERIOR ──────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' BLOQUE B — WR por distancia al M1 SIGUIENTE más cercano');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Bucket'.padEnd(22)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log('─'.repeat(56));

  for (const b of BUCKET_ORDER) {
    const isB  = is_.filter(t => bucket(t.distNext) === b);
    const oosB = oos.filter(t => bucket(t.distNext) === b);
    console.log(`${b.padEnd(22)} ${String(isB.length).padStart(6)} ${wr(isB).padStart(7)} ${String(oosB.length).padStart(6)} ${wr(oosB).padStart(7)}`);
  }

  // ─── BLOQUE C: Cuadrante PREV × NEXT ─────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' BLOQUE C — CIMAs "entre dos M1s" (prev ≤16 velas Y next ≤16 velas)');
  console.log('══════════════════════════════════════════════════════════════════════');

  const sandwich = all.filter(t =>
    t.distPrev !== null && t.distPrev <= 16 &&
    t.distNext !== null && t.distNext <= 16
  );
  const sandIs  = sandwich.filter(t => !t.isOos);
  const sandOos = sandwich.filter(t =>  t.isOos);
  const rest    = all.filter(t => !sandwich.includes(t));
  const restIs  = rest.filter(t => !t.isOos);
  const restOos = rest.filter(t =>  t.isOos);

  console.log(`  Entre dos M1s (≤4h cada lado): IS ${sandIs.length} → ${wr(sandIs)}  |  OOS ${sandOos.length} → ${wr(sandOos)}`);
  console.log(`  Resto:                          IS ${restIs.length} → ${wr(restIs)}  |  OOS ${restOos.length} → ${wr(restOos)}`);

  // ─── BLOQUE D: Distribución raw de distancias ─────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' BLOQUE D — Histograma distancias PREV (cuántos CIMAs por bucket)');
  console.log('══════════════════════════════════════════════════════════════════════');
  for (const b of BUCKET_ORDER) {
    const n = all.filter(t => bucket(t.distPrev) === b).length;
    const pct = (n / all.length * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(n / all.length * 40));
    console.log(`  ${b.padEnd(22)} ${String(n).padStart(4)} (${pct.padStart(5)}%) ${bar}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' BLOQUE D2 — Histograma distancias NEXT');
  console.log('══════════════════════════════════════════════════════════════════════');
  for (const b of BUCKET_ORDER) {
    const n = all.filter(t => bucket(t.distNext) === b).length;
    const pct = (n / all.length * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(n / all.length * 40));
    console.log(`  ${b.padEnd(22)} ${String(n).padStart(4)} (${pct.padStart(5)}%) ${bar}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
