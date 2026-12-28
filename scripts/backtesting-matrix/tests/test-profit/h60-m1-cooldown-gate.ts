/**
 * h60-m1-cooldown-gate.ts
 *
 * Basado en h59: el distPrev (M1 anterior) y distNext (M1 siguiente) muestran
 * que CIMAs lejos del último M1 ganan más.
 *
 * Este test prueba gates prácticos que SE PUEDEN aplicar en tiempo real:
 *
 * GATE 1 — Cooldown distPrev: exigir que el M1 previo haya sido hace ≥X velas 15m
 *           Prueba: ≥16 (4h), ≥20 (5h), ≥24 (6h), ≥32 (8h)
 *           → filtra CIMAs "todavía en la misma ola"
 *
 * GATE 2 — RSI drop desde M1 previo: rsi(M1prev) - rsi(CIMA)
 *           Si el precio subió poco y volvió a caer, el drop es pequeño → ruido
 *           Buckea por magnitud del drop: <5pp / 5-10pp / 10-15pp / >15pp
 *           → filtra rebotes débiles que no llegaron al 1h
 *
 * GATE 3 — Combinación cooldown × drop
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h60-m1-cooldown-gate.ts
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

const M1_THRESHOLD_SHORT = 60;
const M1_THRESHOLD_LONG  = 40;
const WINDOW_VELAS       = 64; // 16h

interface Trade {
  sym:      string;
  ts:       number;
  isOos:    boolean;
  win:      boolean;
  distPrev: number | null;  // velas 15m desde M1 anterior
  rsiM1prev: number | null; // RSI del M1 anterior (para calcular drop)
  rsiCima:  number;          // RSI del CIMA actual
  dropFromM1: number | null; // rsiM1prev - rsiCima (cuánto cayó desde el pico previo)
}

function buildM1s15m(rsi: number[], dir: 'SHORT' | 'LONG'): { idx: number; rsi: number }[] {
  const out: { idx: number; rsi: number }[] = [];
  for (let i = 1; i < rsi.length - 1; i++) {
    if (isNaN(rsi[i])) continue;
    if (dir === 'SHORT' &&
        rsi[i] >= M1_THRESHOLD_SHORT &&
        rsi[i] > rsi[i - 1] &&
        rsi[i] > rsi[i + 1]) {
      out.push({ idx: i, rsi: rsi[i] });
    }
    if (dir === 'LONG' &&
        rsi[i] <= M1_THRESHOLD_LONG &&
        rsi[i] < rsi[i - 1] &&
        rsi[i] < rsi[i + 1]) {
      out.push({ idx: i, rsi: rsi[i] });
    }
  }
  return out;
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
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}
function wrN(arr: Trade[]): number {
  if (!arr.length) return NaN;
  return arr.filter(t => t.win).length / arr.length * 100;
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

      // Gate slope 1h (producción)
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

      // Buscar M1 anterior más cercano
      const m1s = dir === 'SHORT' ? m1sShort : m1sLong;
      let distPrev: number | null = null;
      let rsiM1prev: number | null = null;
      for (let k = m1s.length - 1; k >= 0; k--) {
        const m = m1s[k];
        if (m.idx >= i) continue;
        const dist = i - m.idx;
        if (dist > WINDOW_VELAS) break;
        distPrev  = dist;
        rsiM1prev = m.rsi;
        break;
      }

      const dropFromM1 = rsiM1prev !== null
        ? (dir === 'SHORT' ? rsiM1prev - m1Rsi : m1Rsi - rsiM1prev)
        : null;

      out.push({
        sym, ts: signal.ts,
        isOos: signal.ts >= FROM_OOS,
        win:   sim.result === 'TP',
        distPrev,
        rsiM1prev,
        rsiCima: m1Rsi,
        dropFromM1,
      });
    }

    return out;
  } catch {
    return [];
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nCargando datos...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    const trades = await processSym(sym);
    all.push(...trades);
    process.stdout.write('.');
  }

  const total = all.length;
  const is_   = all.filter(t => !t.isOos);
  const oos   = all.filter(t =>  t.isOos);
  console.log(`\n\nTotal CIMAs: ${total} | IS: ${is_.length} | OOS: ${oos.length}`);
  console.log(`Baseline sin gate  — IS ${wr(is_)}  OOS ${wr(oos)}\n`);

  // ─── GATE 1: Cooldown distPrev ────────────────────────────────────────────

  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' GATE 1 — Cooldown: exigir distPrev ≥ X velas (tiempo desde último M1)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Gate'.padEnd(28)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'filtrados%'.padStart(11)}`);
  console.log('─'.repeat(68));

  for (const minVelas of [16, 20, 24, 32, 48]) {
    // Pasa: distPrev es null (>16h) O distPrev >= minVelas
    const pass = all.filter(t => t.distPrev === null || t.distPrev >= minVelas);
    const passIs  = pass.filter(t => !t.isOos);
    const passOos = pass.filter(t =>  t.isOos);
    const filtPct = ((1 - pass.length / total) * 100).toFixed(1);
    const label = `distPrev ≥ ${minVelas}v (~${(minVelas * 15 / 60).toFixed(0)}h) o sin M1`;
    console.log(`${label.padEnd(28)} ${String(passIs.length).padStart(6)} ${wr(passIs).padStart(7)} ${String(passOos.length).padStart(6)} ${wr(passOos).padStart(7)} ${(filtPct + '%').padStart(11)}`);
  }

  // ─── GATE 2: Drop desde M1 previo ────────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' GATE 2 — Drop RSI desde M1 previo hasta CIMA (rsiM1prev - rsiCima)');
  console.log(' (CIMAs sin M1 previo siempre pasan)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Drop bucket'.padEnd(22)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log('─'.repeat(56));

  const dropBuckets = [
    { label: 'sin M1 previo',  fn: (t: Trade) => t.dropFromM1 === null },
    { label: 'drop <5pp',      fn: (t: Trade) => t.dropFromM1 !== null && t.dropFromM1 < 5 },
    { label: 'drop 5-10pp',    fn: (t: Trade) => t.dropFromM1 !== null && t.dropFromM1 >= 5  && t.dropFromM1 < 10 },
    { label: 'drop 10-15pp',   fn: (t: Trade) => t.dropFromM1 !== null && t.dropFromM1 >= 10 && t.dropFromM1 < 15 },
    { label: 'drop 15-20pp',   fn: (t: Trade) => t.dropFromM1 !== null && t.dropFromM1 >= 15 && t.dropFromM1 < 20 },
    { label: 'drop ≥20pp',     fn: (t: Trade) => t.dropFromM1 !== null && t.dropFromM1 >= 20 },
  ];

  for (const { label, fn } of dropBuckets) {
    const grp    = all.filter(fn);
    const grpIs  = grp.filter(t => !t.isOos);
    const grpOos = grp.filter(t =>  t.isOos);
    console.log(`${label.padEnd(22)} ${String(grpIs.length).padStart(6)} ${wr(grpIs).padStart(7)} ${String(grpOos.length).padStart(6)} ${wr(grpOos).padStart(7)}`);
  }

  // Gate drop: pasa si sin M1 previo O drop >= threshold
  console.log('\n── Gate drop ≥ X pp (+ sin M1 siempre pasa) ────────────────────────');
  console.log(`${'Gate'.padEnd(28)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'filtrados%'.padStart(11)}`);
  console.log('─'.repeat(68));

  for (const minDrop of [5, 8, 10, 12, 15]) {
    const pass = all.filter(t => t.dropFromM1 === null || t.dropFromM1 >= minDrop);
    const passIs  = pass.filter(t => !t.isOos);
    const passOos = pass.filter(t =>  t.isOos);
    const filtPct = ((1 - pass.length / total) * 100).toFixed(1);
    console.log(`${'drop≥'+minDrop+'pp o sin M1'.padEnd(28)} ${String(passIs.length).padStart(6)} ${wr(passIs).padStart(7)} ${String(passOos.length).padStart(6)} ${wr(passOos).padStart(7)} ${(filtPct + '%').padStart(11)}`);
  }

  // ─── GATE 3: Combinación cooldown + drop ─────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' GATE 3 — Combinación: cooldown × drop (mejores de cada gate)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Combinación'.padEnd(38)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'filt%'.padStart(7)}`);
  console.log('─'.repeat(72));

  const combos: [number, number][] = [
    [16, 5], [16, 10], [20, 5], [20, 10], [24, 5], [24, 10], [32, 5], [32, 10],
  ];
  for (const [cd, dp] of combos) {
    const pass = all.filter(t =>
      (t.distPrev === null || t.distPrev >= cd) &&
      (t.dropFromM1 === null || t.dropFromM1 >= dp)
    );
    const passIs  = pass.filter(t => !t.isOos);
    const passOos = pass.filter(t =>  t.isOos);
    const filtPct = ((1 - pass.length / total) * 100).toFixed(1);
    const label = `cd≥${cd}v(${(cd*15/60).toFixed(0)}h) AND drop≥${dp}pp`;
    console.log(`${label.padEnd(38)} ${String(passIs.length).padStart(6)} ${wr(passIs).padStart(7)} ${String(passOos.length).padStart(6)} ${wr(passOos).padStart(7)} ${(filtPct+'%').padStart(7)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
