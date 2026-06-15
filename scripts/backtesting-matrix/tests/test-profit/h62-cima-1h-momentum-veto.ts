/**
 * h62-cima-1h-momentum-veto.ts
 *
 * Problema identificado en producción (2026-06-15):
 *   ENA entró CIMA SHORT mientras precio subía 2 velas 1h consecutivas verdes.
 *   RSI cayó en zona media (48-62) no por distribución sino por normalización
 *   de momentum alcista. El CIMA lo lee como señal — error.
 *
 * HIPÓTESIS:
 *   Vetar CIMA cuando el precio viene subiendo en las últimas 2 velas 1h cerradas.
 *   Distintas formas de medir "subiendo":
 *
 *   VETO A — 2 velas 1h consecutivas green (close > open en ambas)
 *   VETO B — precio[1h now] > precio[1h now-2h] por más de X%
 *   VETO C — precio[1h now] > precio[1h now-1h] Y precio[1h now-1] > precio[1h now-2]
 *             (2 cierres consecutivos subiendo, sin importar color de vela)
 *   VETO D — RSI 1h subiendo: rsi1h[now] > rsi1h[now-1h] > rsi1h[now-2h]
 *
 * Cada veto se prueba solo y en combinación.
 * También se prueba threshold de magnitud (cuánto tiene que subir para vetar).
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h62-cima-1h-momentum-veto.ts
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

interface Trade {
  sym:   string;
  ts:    number;
  isOos: boolean;
  win:   boolean;
  dir:   'SHORT' | 'LONG';

  // Velas 1h al momento de la señal
  h1_green2:     boolean;   // últimas 2 velas 1h son green (close>open)
  h1_priceDelta: number;    // % cambio precio cierre 1h[now] vs cierre 1h[now-2]
  h1_closeUp2:   boolean;   // 2 cierres 1h consecutivos subiendo (close[0]>close[-1]>close[-2])
  h1_rsiUp2:     boolean;   // RSI 1h subiendo 2 períodos consecutivos
  h1_rsiDelta:   number;    // RSI 1h[now] - RSI 1h[now-2]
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
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev4h = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow   === -1 && bars1h[j].ts <= signal.ts)            idxNow   = j;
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

      // ── Calcular features 1h al momento de la señal ──────────────────────
      // idxNow = última vela 1h cuyo ts <= signal.ts — puede estar abierta aún.
      // Usamos idxNow-1, idxNow-2, idxNow-3: las 3 velas 1h completamente cerradas
      // anteriores a la vela en curso. Sin look-ahead, idéntico a producción.
      if (idxNow < 3) continue;

      const b0 = bars1h[idxNow - 1];  // última 1h cerrada completa
      const b1 = bars1h[idxNow - 2];  // anterior
      const b2 = bars1h[idxNow - 3];  // 2 velas atrás

      // VETO A: ambas últimas 2 velas 1h son green
      const green0 = b0.c > b0.o;
      const green1 = b1.c > b1.o;
      const h1_green2 = dir === 'SHORT' ? (green0 && green1) : (!green0 && !green1);

      // VETO B: % cambio precio en 2 velas 1h
      const h1_priceDelta = b2.c > 0
        ? (dir === 'SHORT'
            ? (b0.c - b2.c) / b2.c * 100   // subida para SHORT
            : (b2.c - b0.c) / b2.c * 100)   // bajada para LONG
        : 0;

      // VETO C: 2 cierres consecutivos en dirección contraria al trade
      const h1_closeUp2 = dir === 'SHORT'
        ? (b0.c > b1.c && b1.c > b2.c)
        : (b0.c < b1.c && b1.c < b2.c);

      // VETO D: RSI 1h subiendo 2 períodos
      const r0 = rsi1hArr[idxNow - 1];
      const r1 = rsi1hArr[idxNow - 2];
      const r2 = rsi1hArr[idxNow - 3];
      const h1_rsiUp2 = dir === 'SHORT'
        ? (!isNaN(r0) && !isNaN(r1) && !isNaN(r2) && r0 > r1 && r1 > r2)
        : (!isNaN(r0) && !isNaN(r1) && !isNaN(r2) && r0 < r1 && r1 < r2);
      const h1_rsiDelta = (!isNaN(r0) && !isNaN(r2))
        ? (dir === 'SHORT' ? r0 - r2 : r2 - r0)
        : 0;

      out.push({
        sym, ts: signal.ts,
        isOos: signal.ts >= FROM_OOS,
        win: sim.result === 'TP',
        dir,
        h1_green2, h1_priceDelta, h1_closeUp2, h1_rsiUp2, h1_rsiDelta,
      });
    }

    return out;
  } catch { return []; }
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
  console.log(`${'Gate (veto cuando condición es true)'.padEnd(38)} ${'IS n'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS n'.padStart(6)} ${'OOS WR'.padStart(7)} ${'veto%'.padStart(7)}`);
  console.log('─'.repeat(76));
  for (const { label: l, fn } of gates) {
    const pass   = all.filter(fn);
    const passIs = pass.filter(t => !t.isOos);
    const passOo = pass.filter(t =>  t.isOos);
    const vetoPct = ((1 - pass.length / total) * 100).toFixed(1) + '%';
    console.log(`${l.padEnd(38)} ${String(passIs.length).padStart(6)} ${wr(passIs).padStart(7)} ${String(passOo.length).padStart(6)} ${wr(passOo).padStart(7)} ${vetoPct.padStart(7)}`);
  }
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
    const g  = all.filter(fn);
    const gi = g.filter(t => !t.isOos);
    const go = g.filter(t =>  t.isOos);
    console.log(`${l.padEnd(26)} ${String(gi.length).padStart(6)} ${wr(gi).padStart(7)} ${String(go.length).padStart(6)} ${wr(go).padStart(7)}`);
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

  // ── Distribución: WR cuando veto aplica vs no aplica ─────────────────────

  printBuckets('VETO A — 2 velas 1h consecutivas green (SHORT) / red (LONG)', [
    { label: 'veto NO aplica',  fn: t => !t.h1_green2 },
    { label: 'veto SÍ aplica',  fn: t =>  t.h1_green2 },
  ], all);

  printBuckets('VETO B — % precio 2 velas 1h (en contra del trade)', [
    { label: 'precio bajó/plano',     fn: t => t.h1_priceDelta <= 0 },
    { label: 'subió 0-0.5%',          fn: t => t.h1_priceDelta > 0   && t.h1_priceDelta < 0.5 },
    { label: 'subió 0.5-1%',          fn: t => t.h1_priceDelta >= 0.5 && t.h1_priceDelta < 1 },
    { label: 'subió 1-2%',            fn: t => t.h1_priceDelta >= 1   && t.h1_priceDelta < 2 },
    { label: 'subió 2-3%',            fn: t => t.h1_priceDelta >= 2   && t.h1_priceDelta < 3 },
    { label: 'subió ≥3%',             fn: t => t.h1_priceDelta >= 3 },
  ], all);

  printBuckets('VETO C — 2 cierres 1h consecutivos en contra del trade', [
    { label: 'veto NO aplica',  fn: t => !t.h1_closeUp2 },
    { label: 'veto SÍ aplica',  fn: t =>  t.h1_closeUp2 },
  ], all);

  printBuckets('VETO D — RSI 1h subiendo 2 períodos consecutivos (SHORT)', [
    { label: 'RSI 1h NO sube 2 seguidos', fn: t => !t.h1_rsiUp2 },
    { label: 'RSI 1h SÍ sube 2 seguidos', fn: t =>  t.h1_rsiUp2 },
    { label: 'rsiDelta 1h <-2 (cayendo)',  fn: t => t.h1_rsiDelta < -2 },
    { label: 'rsiDelta 1h -2 a 0',        fn: t => t.h1_rsiDelta >= -2 && t.h1_rsiDelta < 0 },
    { label: 'rsiDelta 1h 0-2',           fn: t => t.h1_rsiDelta >= 0 && t.h1_rsiDelta < 2 },
    { label: 'rsiDelta 1h ≥2 (subiendo)', fn: t => t.h1_rsiDelta >= 2 },
  ], all);

  // ── Gates: vetar cuando condición aplica ─────────────────────────────────

  printGates('GATES individuales — pasar si veto NO aplica', [
    { label: 'NO green2',                      fn: t => !t.h1_green2 },
    { label: 'precio ≤0.5% contra trade',      fn: t => t.h1_priceDelta <= 0.5 },
    { label: 'precio ≤1% contra trade',        fn: t => t.h1_priceDelta <= 1 },
    { label: 'precio ≤2% contra trade',        fn: t => t.h1_priceDelta <= 2 },
    { label: 'NO closeUp2',                    fn: t => !t.h1_closeUp2 },
    { label: 'rsiDelta 1h <2 (no sube fuerte)', fn: t => t.h1_rsiDelta < 2 },
    { label: 'rsiDelta 1h ≤0 (no sube)',       fn: t => t.h1_rsiDelta <= 0 },
  ], all);

  printGates('GATES combinados', [
    { label: 'NO green2 AND precio≤1%',
      fn: t => !t.h1_green2 && t.h1_priceDelta <= 1 },
    { label: 'NO green2 AND NO closeUp2',
      fn: t => !t.h1_green2 && !t.h1_closeUp2 },
    { label: 'precio≤1% AND NO closeUp2',
      fn: t => t.h1_priceDelta <= 1 && !t.h1_closeUp2 },
    { label: 'precio≤1% AND rsiDelta<2',
      fn: t => t.h1_priceDelta <= 1 && t.h1_rsiDelta < 2 },
    { label: 'NO green2 AND precio≤1% AND NO closeUp2',
      fn: t => !t.h1_green2 && t.h1_priceDelta <= 1 && !t.h1_closeUp2 },
    { label: 'NO green2 AND rsiDelta≤0',
      fn: t => !t.h1_green2 && t.h1_rsiDelta <= 0 },
    { label: 'precio≤2% AND rsiDelta≤0',
      fn: t => t.h1_priceDelta <= 2 && t.h1_rsiDelta <= 0 },
  ], all);

  console.log('\n' + '═'.repeat(76) + '\n');
}

main().catch(console.error);
