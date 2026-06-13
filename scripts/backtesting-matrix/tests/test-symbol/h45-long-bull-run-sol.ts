/**
 * h45-long-bull-run-sol.ts
 *
 * ¿Qué WR logran los LONGs de SOL durante el bull run real?
 *
 * IS  2023-10-01 → 2024-06-01  (SOL $20 → $180, bull run puro)
 * OOS 2024-06-01 → 2025-06-01  (corrección + lateral)
 *
 * Queremos saber: en un mercado que sube de verdad, ¿los LONG entries
 * llegan a ≥84% WR? ¿Con qué frecuencia disparan?
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/h45-long-bull-run-sol.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray } from '../../framework/indicators/index';

const SYMBOL     = 'SOLUSDT';
const IS_START   = new Date('2023-10-01').getTime();
const IS_END     = new Date('2024-06-01').getTime();
const OOS_START  = new Date('2024-06-01').getTime();
const OOS_END    = new Date('2025-06-01').getTime();
const FETCH_FROM = new Date('2022-01-01').getTime();
const CTX_MS     = 90 * 86_400_000;
const MIN_N      = 20;
const MIN_IC     = 0.08;
const MIN_ICIR   = 0.30;

type S2 = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING';
type RsiZone = 'EXTREME_OB' | 'EXTREME_OS' | 'PLATEAU_OB' | 'PLATEAU_OS' | 'OB_APPROACH' | 'OS_APPROACH' | 'NEUTRAL';

function getCiRegime(ci: number, adx: number): S2 | null {
  if (ci > 62 && adx < 25) return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20) return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

function getRsiZone(rsiArr: number[], i: number): RsiZone {
  const r = rsiArr[i];
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';
  let obStreak = 0, osStreak = 0;
  for (let j = i; j >= 0 && rsiArr[j] >= 58 && rsiArr[j] <= 72; j--) obStreak++;
  for (let j = i; j >= 0 && rsiArr[j] >= 28 && rsiArr[j] <= 42; j--) osStreak++;
  if (obStreak >= 3) return 'PLATEAU_OB';
  if (osStreak >= 3) return 'PLATEAU_OS';
  if (r > 60 && r <= 72) return 'OB_APPROACH';
  if (r >= 28 && r < 40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

function calcCi(h: number[], l: number[], c: number[], p = 14): number[] {
  const ci = new Array(c.length).fill(55);
  for (let i = p; i < c.length; i++) {
    let s = 0, mxH = -Infinity, mnL = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      const pv = j === 0 ? c[j] : c[j - 1];
      s += Math.max(h[j] - l[j], Math.abs(h[j] - pv), Math.abs(l[j] - pv));
      if (h[j] > mxH) mxH = h[j];
      if (l[j] < mnL) mnL = l[j];
    }
    const r = mxH - mnL;
    ci[i] = r > 0 ? Math.max(0, Math.min(100, 100 * Math.log10(s / r) / Math.log10(p))) : 55;
  }
  return ci;
}

function calcAdx(h: number[], l: number[], c: number[], p = 14): number[] {
  const adx = new Array(c.length).fill(15);
  if (c.length < p * 2 + 2) return adx;
  const tr  = c.map((v, i) => i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i-1]), Math.abs(l[i] - c[i-1])));
  const dmP = h.map((v, i) => { if (i === 0) return 0; const u = v - h[i-1], d = l[i-1] - l[i]; return u > d && u > 0 ? u : 0; });
  const dmM = l.map((v, i) => { if (i === 0) return 0; const u = h[i] - h[i-1], d = l[i-1] - v; return d > u && d > 0 ? d : 0; });
  let a14 = tr.slice(1, p+1).reduce((s, v) => s + v, 0);
  let p14 = dmP.slice(1, p+1).reduce((s, v) => s + v, 0);
  let m14 = dmM.slice(1, p+1).reduce((s, v) => s + v, 0);
  const dx: number[] = [];
  for (let i = p + 1; i < c.length; i++) {
    a14 = a14 - a14/p + tr[i]; p14 = p14 - p14/p + dmP[i]; m14 = m14 - m14/p + dmM[i];
    const dp = a14 > 0 ? p14/a14*100 : 0, dm = a14 > 0 ? m14/a14*100 : 0;
    const s = dp + dm, d = s > 0 ? Math.abs(dp - dm) / s * 100 : 0;
    dx.push(d);
    if (dx.length === p) adx[i] = dx.reduce((a, b) => a + b, 0) / p;
    else if (dx.length > p) adx[i] = (adx[i-1] * (p-1) + d) / p;
  }
  return adx;
}

interface Obs { label: string; ret4: number; ts: number }
interface IcEntry { key: string; n: number; ic4h: number; icir: number; dirRate: number; magWin: number; magLoss: number; }

function analyzeIC(obs: Obs[]): IcEntry[] {
  const byLabel = new Map<string, Obs[]>();
  for (const o of obs) { if (!byLabel.has(o.label)) byLabel.set(o.label, []); byLabel.get(o.label)!.push(o); }
  const results: IcEntry[] = [];
  for (const [key, rows] of byLabel) {
    if (rows.length < MIN_N) continue;
    const rets = rows.map(r => r.ret4);
    const pos  = rets.filter(r => r > 0.3);
    const neg  = rets.filter(r => r < -0.3);
    const dirRate = pos.length / rets.length;
    const ic4h = (dirRate - 0.5) * 2;
    if (Math.abs(ic4h) < MIN_IC) continue;
    const magWin  = pos.length ? pos.reduce((s, v) => s + v, 0) / pos.length : 0;
    const magLoss = neg.length ? Math.abs(neg.reduce((s, v) => s + v, 0) / neg.length) : 0;
    const byMonth = new Map<string, number[]>();
    for (const r of rows) { const m = new Date(r.ts).toISOString().slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m)!.push(r.ret4); }
    const monthlyIC = [...byMonth.values()].map(mrs => { const p = mrs.filter(r => r > 0.3).length; return (p / mrs.length - 0.5) * 2; });
    const icMean = monthlyIC.reduce((s, v) => s + v, 0) / Math.max(monthlyIC.length, 1);
    const icStd  = Math.sqrt(monthlyIC.reduce((s, v) => s + (v - icMean) ** 2, 0) / Math.max(monthlyIC.length, 1));
    const icir   = icStd > 0 ? Math.abs(icMean) / icStd : 0;
    results.push({ key, n: rows.length, ic4h, icir, dirRate, magWin, magLoss });
  }
  return results.sort((a, b) => Math.abs(b.ic4h) - Math.abs(a.ic4h));
}

async function main() {
  console.log('═'.repeat(70));
  console.log(' H45 — LONG durante bull run real — SOLUSDT');
  console.log(` IS  2023-10-01 → 2024-06-01  (SOL $20 → $180, bull run)`);
  console.log(` OOS 2024-06-01 → 2025-06-01  (corrección + lateral)`);
  console.log('═'.repeat(70) + '\n');

  process.stdout.write('  Fetching SOLUSDT 1h... ');
  const bars1h = await fetchCandles(SYMBOL, '1h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars1h.length} velas`);

  process.stdout.write('  Fetching SOLUSDT 4h... ');
  const bars4h = await fetchCandles(SYMBOL, '4h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars4h.length} velas\n`);

  const c1h   = bars1h.map(b => b.c);
  const h1h   = bars1h.map(b => b.h);
  const l1h   = bars1h.map(b => b.l);
  const rsi1h = calcWilderRsi(c1h);
  const ci1h  = calcCi(h1h, l1h, c1h);
  const adx1h = calcAdx(h1h, l1h, c1h);

  const s1Arr = calcImpulseArray(bars4h.map(b => b.c));
  const impMap = new Map<number, string>();
  bars4h.forEach((b, i) => impMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1Arr[i]));
  const getS1 = (ts: number): string => {
    const slot = Math.floor(ts / 14_400_000) * 14_400_000;
    let best = 'NEUTRAL', bt = -Infinity;
    for (const [t, s] of impMap) if (t <= slot && t > bt) { bt = t; best = s; }
    return best;
  };

  const isLong: Obs[] = [], oosLong: Obs[] = [];
  let isN = 0, oosN = 0;
  // Separar también por S1
  const isS1Counts = new Map<string, number>();
  const oosS1Counts = new Map<string, number>();

  for (let i = 50; i < bars1h.length - 8; i++) {
    const bar = bars1h[i];
    const ts  = bar.ts;
    const inIS  = ts >= IS_START  && ts < IS_END;
    const inOOS = ts >= OOS_START && ts < OOS_END;
    if (!inIS && !inOOS) continue;

    const s2 = getCiRegime(ci1h[i], adx1h[i]);
    if (!s2) continue;
    const rz   = getRsiZone(rsi1h, i);
    const s1   = getS1(ts);
    const ret4 = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;

    const keys = [`${s1}+${s2}+${rz}`, `${s1}+${rz}`, `${s1}+${s2}`];

    if (inIS) {
      isN++;
      isS1Counts.set(s1, (isS1Counts.get(s1) ?? 0) + 1);
      for (const k of keys) isLong.push({ label: k, ret4, ts });
    } else {
      oosN++;
      oosS1Counts.set(s1, (oosS1Counts.get(s1) ?? 0) + 1);
      for (const k of keys) oosLong.push({ label: k, ret4, ts });
    }
  }

  console.log(`  IS  barras: ${isN}  |  OOS barras: ${oosN}`);
  console.log(`  IS  distribución S1:  ${[...isS1Counts.entries()].map(([k,v]) => `${k}=${v}`).join('  ')}`);
  console.log(`  OOS distribución S1:  ${[...oosS1Counts.entries()].map(([k,v]) => `${k}=${v}`).join('  ')}\n`);

  const isEntries = analyzeIC(isLong).filter(r => r.ic4h > 0 && r.icir >= MIN_ICIR);

  // Mapa OOS
  const oosMap = new Map<string, Obs[]>();
  for (const o of oosLong) { if (!oosMap.has(o.label)) oosMap.set(o.label, []); oosMap.get(o.label)!.push(o); }

  // Mostrar todos los entries IS con S1=BULL o S1=NEUTRAL, separados
  const bullIs = isEntries.filter(e => e.key.startsWith('BULL')).slice(0, 12);
  const neuIs  = isEntries.filter(e => e.key.startsWith('NEUTRAL')).slice(0, 8);

  function printBlock(entries: IcEntry[], title: string) {
    console.log(`\n${'─'.repeat(70)}`);
    console.log(` ${title}`);
    console.log(`${'─'.repeat(70)}`);
    console.log(` ${'KEY'.padEnd(36)} IS_WR%  IS_N   OOS_WR%  OOS_N`);
    console.log('─'.repeat(70));
    let tw = 0, tn = 0;
    for (const e of entries) {
      const isWr = e.dirRate * 100;
      const rows = oosMap.get(e.key) ?? [];
      if (rows.length < 5) {
        console.log(` ${e.key.padEnd(36)} ${isWr.toFixed(1).padStart(6)}%  ${String(e.n).padStart(5)}   [N OOS=${rows.length}]`);
        continue;
      }
      const wins = rows.filter(r => r.ret4 > 0.3).length;
      const wr   = wins / rows.length * 100;
      tw += wins; tn += rows.length;
      const ok = wr >= 84 ? '✅' : wr >= 75 ? '⚠️ ' : '❌';
      console.log(` ${e.key.padEnd(36)} ${isWr.toFixed(1).padStart(6)}%  ${String(e.n).padStart(5)}   ${ok} ${wr.toFixed(1).padStart(5)}%  N=${rows.length}`);
    }
    if (tn > 0) { console.log('─'.repeat(70)); console.log(` Combinado OOS: ${(tw/tn*100).toFixed(1)}%  N=${tn}`); }
  }

  printBlock(bullIs, 'LONG S1=BULL — IS bull run');
  printBlock(neuIs,  'LONG S1=NEUTRAL — IS bull run');

  // Resumen: ¿qué WR IS vs OOS para los mejores?
  console.log('\n' + '═'.repeat(70));
  console.log(' RESUMEN — Top entries por IS WR%');
  console.log('═'.repeat(70));
  const top = [...bullIs, ...neuIs]
    .filter(e => (oosMap.get(e.key) ?? []).length >= 10)
    .sort((a, b) => b.dirRate - a.dirRate)
    .slice(0, 10);
  console.log(` ${'KEY'.padEnd(36)} IS_WR%   OOS_WR%   OOS_N   pasa?`);
  console.log('─'.repeat(70));
  for (const e of top) {
    const rows = oosMap.get(e.key) ?? [];
    const wr   = rows.filter(r => r.ret4 > 0.3).length / rows.length * 100;
    const pasa = wr >= 84 ? '✅ SÍ' : wr >= 75 ? '⚠️  CERCA' : '❌ NO';
    console.log(` ${e.key.padEnd(36)} ${(e.dirRate*100).toFixed(1).padStart(6)}%   ${wr.toFixed(1).padStart(6)}%   N=${rows.length}   ${pasa}`);
  }

  console.log('\n' + '═'.repeat(70));
  console.log(' FIN H45');
  console.log('═'.repeat(70));
}

main().catch(console.error);
