/**
 * h61-m1-context-vars.ts
 *
 * Explora variables adicionales del contexto M1 previo:
 *
 * VAR A — RSI 1h cuando ocurrió el M1 previo
 *          Si el 1h estaba en 70+ durante el M1 → estructura bajista fuerte
 *
 * VAR B — Cuántos M1s hubo en las últimas 64 velas (16h)
 *          Zona de distribución activa vs M1 aislado
 *
 * VAR C — Max RSI recovery entre M1 previo y CIMA
 *          RSI subió hasta X antes del CIMA. Si volvió casi al mismo nivel → ruido
 *          Si apenas rebotó → precio cayendo en serio
 *
 * VAR D — Price drop % entre el cierre del M1 previo y el CIMA
 *          ¿El precio realmente cayó desde el M1 o solo RSI divergió?
 *
 * VAR E — Combinaciones de las mejores variables
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h61-m1-context-vars.ts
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
const WINDOW             = 64; // 16h en velas 15m

interface Trade {
  sym:    string;
  ts:     number;
  isOos:  boolean;
  win:    boolean;
  dir:    'SHORT' | 'LONG';

  // Del M1 previo
  distPrev:    number | null;
  rsiM1prev:   number | null;  // RSI 15m del M1 anterior
  rsi1hAtM1:   number | null;  // RSI 1h cuando ocurrió el M1 previo
  m1CountWin:  number;          // cuántos M1s en las últimas 64 velas
  maxRecovery: number | null;   // máx RSI 15m entre M1 previo y CIMA (recovery)
  priceDropPct: number | null;  // % caída de precio desde cierre M1 hasta cierre CIMA
}

function buildM1s15m(rsi: number[], dir: 'SHORT' | 'LONG'): { idx: number; rsi: number }[] {
  const out: { idx: number; rsi: number }[] = [];
  for (let i = 1; i < rsi.length - 1; i++) {
    if (isNaN(rsi[i])) continue;
    if (dir === 'SHORT' && rsi[i] >= M1_THRESHOLD_SHORT && rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1])
      out.push({ idx: i, rsi: rsi[i] });
    if (dir === 'LONG'  && rsi[i] <= M1_THRESHOLD_LONG  && rsi[i] < rsi[i-1] && rsi[i] < rsi[i+1])
      out.push({ idx: i, rsi: rsi[i] });
  }
  return out;
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16*3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms; let best: Rsi1hExtreme | null = null;
  for (const e of ex) if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  return best;
}

function wr(arr: Trade[]): string {
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}

function hdr(cols: string[]): string { return cols.join(''); }

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,           TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,           TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000,   TO, false);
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
      if (isNaN(rsi15m[i + 1])) continue;

      // Gate slope 1h (producción)
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev4h = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow    === -1 && bars1h[j].ts <= signal.ts)             idxNow    = j;
        if (idxNow    !== -1 && bars1h[j].ts <= signal.ts - slotMs)  { idxPrev4h = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev4h >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev4h] : 0;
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

      const m1s = dir === 'SHORT' ? m1sShort : m1sLong;

      // M1 anterior más cercano
      let distPrev: number | null = null;
      let rsiM1prev: number | null = null;
      let m1PrevIdx: number | null = null;
      for (let k = m1s.length - 1; k >= 0; k--) {
        const m = m1s[k];
        if (m.idx >= i) continue;
        const d = i - m.idx;
        if (d > WINDOW) break;
        distPrev = d; rsiM1prev = m.rsi; m1PrevIdx = m.idx;
        break;
      }

      // VAR A: RSI 1h cuando ocurrió el M1 previo
      let rsi1hAtM1: number | null = null;
      if (m1PrevIdx !== null) {
        const m1Ts = bars15m[m1PrevIdx].ts;
        let best1hIdx = -1;
        for (let j = bars1h.length - 1; j >= 0; j--) {
          if (bars1h[j].ts <= m1Ts) { best1hIdx = j; break; }
        }
        if (best1hIdx >= 0) rsi1hAtM1 = rsi1hArr[best1hIdx];
      }

      // VAR B: cuántos M1s en ventana de 64 velas previas
      const winStart = Math.max(0, i - WINDOW);
      const m1CountWin = m1s.filter(m => m.idx >= winStart && m.idx < i).length;

      // VAR C: max RSI entre M1 previo y CIMA (recovery)
      let maxRecovery: number | null = null;
      if (m1PrevIdx !== null) {
        let maxR = -Infinity;
        for (let j = m1PrevIdx + 1; j < i; j++) {
          const r = rsi15m[j];
          if (!isNaN(r)) {
            // SHORT: recovery es subida de RSI. LONG: recovery es bajada
            const rv = dir === 'SHORT' ? r : 100 - r;
            if (rv > maxR) maxR = rv;
          }
        }
        if (maxR > -Infinity) maxRecovery = maxR;
      }

      // VAR D: price drop % desde cierre M1 previo hasta cierre CIMA
      let priceDropPct: number | null = null;
      if (m1PrevIdx !== null) {
        const priceM1   = bars15m[m1PrevIdx].c;
        const priceCima = bars15m[i].c;
        if (priceM1 > 0) {
          priceDropPct = dir === 'SHORT'
            ? (priceM1 - priceCima) / priceM1 * 100
            : (priceCima - priceM1) / priceM1 * 100;
        }
      }

      out.push({
        sym, ts: signal.ts,
        isOos: signal.ts >= FROM_OOS,
        win: sim.result === 'TP',
        dir,
        distPrev, rsiM1prev, rsi1hAtM1,
        m1CountWin, maxRecovery, priceDropPct,
      });
    }

    return out;
  } catch { return []; }
}

// ─── Print helper ─────────────────────────────────────────────────────────────

function printBuckets(
  label: string,
  buckets: { label: string; fn: (t: Trade) => boolean }[],
  all: Trade[],
) {
  const is_  = all.filter(t => !t.isOos);
  const oos  = all.filter(t =>  t.isOos);
  console.log(`\n${'═'.repeat(68)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(68));
  console.log(`${'Bucket'.padEnd(26)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log('─'.repeat(56));
  for (const { label: l, fn } of buckets) {
    const g  = all.filter(fn);
    const gi = g.filter(t => !t.isOos);
    const go = g.filter(t =>  t.isOos);
    console.log(`${l.padEnd(26)} ${String(gi.length).padStart(6)} ${wr(gi).padStart(7)} ${String(go.length).padStart(6)} ${wr(go).padStart(7)}`);
  }
}

function printGates(
  label: string,
  gates: { label: string; fn: (t: Trade) => boolean }[],
  all: Trade[],
) {
  const total = all.length;
  console.log(`\n${'═'.repeat(74)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(74));
  console.log(`${'Gate'.padEnd(32)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'filt%'.padStart(7)}`);
  console.log('─'.repeat(72));
  for (const { label: l, fn } of gates) {
    const pass   = all.filter(fn);
    const passIs = pass.filter(t => !t.isOos);
    const passOo = pass.filter(t =>  t.isOos);
    const filt   = ((1 - pass.length / total) * 100).toFixed(1) + '%';
    console.log(`${l.padEnd(32)} ${String(passIs.length).padStart(6)} ${wr(passIs).padStart(7)} ${String(passOo.length).padStart(6)} ${wr(passOo).padStart(7)} ${filt.padStart(7)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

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

  // ─── VAR A: RSI 1h cuando ocurrió el M1 previo ───────────────────────────

  printBuckets('VAR A — RSI 1h del mercado cuando ocurrió el M1 previo', [
    { label: 'sin M1 previo',       fn: t => t.rsi1hAtM1 === null },
    { label: 'rsi1h <50 en M1',     fn: t => t.rsi1hAtM1 !== null && t.rsi1hAtM1 < 50 },
    { label: 'rsi1h 50-55 en M1',   fn: t => t.rsi1hAtM1 !== null && t.rsi1hAtM1 >= 50 && t.rsi1hAtM1 < 55 },
    { label: 'rsi1h 55-60 en M1',   fn: t => t.rsi1hAtM1 !== null && t.rsi1hAtM1 >= 55 && t.rsi1hAtM1 < 60 },
    { label: 'rsi1h 60-65 en M1',   fn: t => t.rsi1hAtM1 !== null && t.rsi1hAtM1 >= 60 && t.rsi1hAtM1 < 65 },
    { label: 'rsi1h ≥65 en M1',     fn: t => t.rsi1hAtM1 !== null && t.rsi1hAtM1 >= 65 },
  ], all);

  printGates('VAR A — Gates por RSI 1h en M1 previo', [
    { label: 'rsi1h≥55 en M1 (o sin M1)',  fn: t => t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 55 },
    { label: 'rsi1h≥58 en M1 (o sin M1)',  fn: t => t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 58 },
    { label: 'rsi1h≥60 en M1 (o sin M1)',  fn: t => t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 60 },
    { label: 'rsi1h≥65 en M1 (o sin M1)',  fn: t => t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 65 },
  ], all);

  // ─── VAR B: Cantidad de M1s en ventana ───────────────────────────────────

  printBuckets('VAR B — Cantidad de M1s en las últimas 64 velas (16h)', [
    { label: '0 M1s (ninguno previo)',  fn: t => t.m1CountWin === 0 },
    { label: '1 M1',                   fn: t => t.m1CountWin === 1 },
    { label: '2 M1s',                  fn: t => t.m1CountWin === 2 },
    { label: '3 M1s',                  fn: t => t.m1CountWin === 3 },
    { label: '4+ M1s',                 fn: t => t.m1CountWin >= 4 },
  ], all);

  // ─── VAR C: Max RSI recovery entre M1 y CIMA ─────────────────────────────

  printBuckets('VAR C — Max RSI recovery entre M1 previo y CIMA (SHORT: subida RSI, LONG: bajada)', [
    { label: 'sin M1 previo',          fn: t => t.maxRecovery === null },
    { label: 'recovery <52',           fn: t => t.maxRecovery !== null && t.maxRecovery < 52 },
    { label: 'recovery 52-55',         fn: t => t.maxRecovery !== null && t.maxRecovery >= 52 && t.maxRecovery < 55 },
    { label: 'recovery 55-58',         fn: t => t.maxRecovery !== null && t.maxRecovery >= 55 && t.maxRecovery < 58 },
    { label: 'recovery 58-62',         fn: t => t.maxRecovery !== null && t.maxRecovery >= 58 && t.maxRecovery < 62 },
    { label: 'recovery ≥62 (volvió al M1)', fn: t => t.maxRecovery !== null && t.maxRecovery >= 62 },
  ], all);

  printGates('VAR C — Gates por recovery máximo', [
    { label: 'recovery <58 (o sin M1)',   fn: t => t.maxRecovery === null || t.maxRecovery < 58 },
    { label: 'recovery <55 (o sin M1)',   fn: t => t.maxRecovery === null || t.maxRecovery < 55 },
    { label: 'recovery <52 (o sin M1)',   fn: t => t.maxRecovery === null || t.maxRecovery < 52 },
  ], all);

  // ─── VAR D: Price drop % ──────────────────────────────────────────────────

  printBuckets('VAR D — Price drop % desde cierre M1 previo hasta CIMA', [
    { label: 'sin M1 previo',       fn: t => t.priceDropPct === null },
    { label: 'precio subió/plano',  fn: t => t.priceDropPct !== null && t.priceDropPct <= 0 },
    { label: 'drop 0-1%',           fn: t => t.priceDropPct !== null && t.priceDropPct > 0  && t.priceDropPct < 1 },
    { label: 'drop 1-3%',           fn: t => t.priceDropPct !== null && t.priceDropPct >= 1 && t.priceDropPct < 3 },
    { label: 'drop 3-5%',           fn: t => t.priceDropPct !== null && t.priceDropPct >= 3 && t.priceDropPct < 5 },
    { label: 'drop ≥5%',            fn: t => t.priceDropPct !== null && t.priceDropPct >= 5 },
  ], all);

  printGates('VAR D — Gates por price drop', [
    { label: 'drop≥1% (o sin M1)',   fn: t => t.priceDropPct === null || t.priceDropPct >= 1 },
    { label: 'drop≥2% (o sin M1)',   fn: t => t.priceDropPct === null || t.priceDropPct >= 2 },
    { label: 'drop≥3% (o sin M1)',   fn: t => t.priceDropPct === null || t.priceDropPct >= 3 },
    { label: 'drop≥5% (o sin M1)',   fn: t => t.priceDropPct === null || t.priceDropPct >= 5 },
  ], all);

  // ─── VAR E: Mejores combinaciones ────────────────────────────────────────

  printGates('VAR E — Mejores combinaciones de variables', [
    { label: 'rsi1h≥55 AND recovery<58',
      fn: t => (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 55) && (t.maxRecovery === null || t.maxRecovery < 58) },
    { label: 'rsi1h≥60 AND recovery<58',
      fn: t => (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 60) && (t.maxRecovery === null || t.maxRecovery < 58) },
    { label: 'rsi1h≥55 AND drop≥2%',
      fn: t => (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 55) && (t.priceDropPct === null || t.priceDropPct >= 2) },
    { label: 'recovery<58 AND drop≥2%',
      fn: t => (t.maxRecovery === null || t.maxRecovery < 58) && (t.priceDropPct === null || t.priceDropPct >= 2) },
    { label: 'rsi1h≥55 AND recovery<58 AND drop≥2%',
      fn: t => (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 55) && (t.maxRecovery === null || t.maxRecovery < 58) && (t.priceDropPct === null || t.priceDropPct >= 2) },
    { label: 'rsi1h≥60 AND recovery<55 AND drop≥3%',
      fn: t => (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 60) && (t.maxRecovery === null || t.maxRecovery < 55) && (t.priceDropPct === null || t.priceDropPct >= 3) },
    { label: 'm1Count≤2 AND recovery<58',
      fn: t => t.m1CountWin <= 2 && (t.maxRecovery === null || t.maxRecovery < 58) },
    { label: 'm1Count≤1 AND rsi1h≥55',
      fn: t => t.m1CountWin <= 1 && (t.rsi1hAtM1 === null || t.rsi1hAtM1 >= 55) },
  ], all);

  console.log('\n' + '═'.repeat(74) + '\n');
}

main().catch(console.error);
