/**
 * tests/s1s2-cross-matrix.ts
 *
 * Matriz cruzada S1 × S2 — 16 símbolos, OOS 2024-06-01 → hoy.
 *
 * Dimensiones:
 *   S1 (4h): RSI normalizado en 3 buckets (bajo / medio / OB)
 *   S2 (1h): CI en 2 buckets (trending <50 / chop ≥50)
 *            + RSI 1h normalizado en 3 buckets
 *
 * El objetivo: saber si las combinaciones superan la suma de los efectos
 * individuales — si RSI4h_MEDIO + CI_TRENDING da más que cada uno solo.
 *
 * Formato de salida: tabla 3×2 para cada mecanismo (APEX y ZONE).
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

function lupaApexOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}
function lupaZoneOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  return (norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0) + (drop1 >= 8 ? 1 : 0) >= 2;
}

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r==='TP') a.tp++; else if (r==='SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const fmt   = (a: Acc, base: number) => {
  if (nA(a) < 30) return `   ─    (n=${String(nA(a)).padStart(4)})`;
  const wr = wrA(a);
  const d  = wr - base;
  const fl = (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
  const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
  return `WR ${wr.toFixed(1)}%${mk} ${fl.padStart(8)}  n=${String(nA(a)).padStart(5)}`;
};

// S1: RSI 4h normalizado (SHORT: rsi4h, LONG: 100-rsi4h)
function rsi4hBucket(rsi4h: number, dir: 'SHORT' | 'LONG'): 'LOW' | 'MID' | 'OB' {
  const norm = dir === 'SHORT' ? rsi4h : 100 - rsi4h;
  if (norm >= 65) return 'OB';  // sobrecomprado (peor zona para SHORT)
  if (norm >= 50) return 'MID'; // zona neutral-alta
  return 'LOW';                 // zona baja (RSI4h aún no está extendido → margin)
}

// S2: CI 1h — punto de corte en 50 (no las bandas Fibonacci, sino la mitad)
function ciClass(ci: number): 'TREND' | 'CHOP' {
  return ci < 50 ? 'TREND' : 'CHOP';
}

// S2: RSI 1h normalizado en 3 buckets
function rsi1hBucket(rsi1h: number, dir: 'SHORT' | 'LONG'): 'EXTREME' | 'MED' | 'HIGH' {
  // Para SHORT: rsi1h normalizado = rsi1h; para LONG = 100-rsi1h
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  if (norm <= 45) return 'EXTREME'; // RSI 1h muy bajo en SHORT → divergencia fuerte
  if (norm <= 55) return 'MED';
  return 'HIGH';                    // RSI 1h muy alto en SHORT → acompañando el peak
}

type R4h  = 'LOW' | 'MID' | 'OB';
type CiCl = 'TREND' | 'CHOP';
type R1h  = 'EXTREME' | 'MED' | 'HIGH';

// ─── Acumuladores ─────────────────────────────────────────────────────────────

// Matrix RSI4h × CI: 3 × 2 = 6 celdas
const apexM: Record<R4h, Record<CiCl, Acc>> = {
  LOW: { TREND: mkAcc(), CHOP: mkAcc() },
  MID: { TREND: mkAcc(), CHOP: mkAcc() },
  OB:  { TREND: mkAcc(), CHOP: mkAcc() },
};
const zoneM: Record<R4h, Record<CiCl, Acc>> = {
  LOW: { TREND: mkAcc(), CHOP: mkAcc() },
  MID: { TREND: mkAcc(), CHOP: mkAcc() },
  OB:  { TREND: mkAcc(), CHOP: mkAcc() },
};

// Matrix RSI4h × RSI1h: 3 × 3 = 9 celdas
const apexR: Record<R4h, Record<R1h, Acc>> = {
  LOW: { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
  MID: { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
  OB:  { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
};
const zoneR: Record<R4h, Record<R1h, Acc>> = {
  LOW: { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
  MID: { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
  OB:  { EXTREME: mkAcc(), MED: mkAcc(), HIGH: mkAcc() },
};

const apexAll = mkAcc(), zoneAll = mkAcc();

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);
    const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) =>
      map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    for (const sig of sigs) {
      const ctx1h = sig.ctx1h as any;
      const ctx4h = sig.ctx4h as any;
      const rsi1h  = ctx1h?.rsi  ?? 50;
      const rsi4h  = ctx4h?.rsi  ?? 50;
      const ci1h   = ctx1h?.ci   ?? NaN;
      if (isNaN(ci1h) || isNaN(rsi4h)) continue;

      const dir = sig.dir;

      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (!ft || !lupaApexOk(ft.lupaScoreV3, rsi1h, dir)) continue;
        const r4   = rsi4hBucket(rsi4h, dir);
        const ci   = ciClass(ci1h);
        const r1   = rsi1hBucket(rsi1h, dir);
        const res  = simulateTrade(sig, b15m).result;
        addR(apexM[r4][ci], res);
        addR(apexR[r4][r1], res);
        addR(apexAll, res);

      } else if (sig.mechanism === 'CIMA') {
        if (!lupaZoneOk(rsi1h, sig.effectiveDrop ?? 0, dir)) continue;
        const r4   = rsi4hBucket(rsi4h, dir);
        const ci   = ciClass(ci1h);
        const r1   = rsi1hBucket(rsi1h, dir);
        const res  = simulateTrade(sig, b15m).result;
        addR(zoneM[r4][ci], res);
        addR(zoneR[r4][r1], res);
        addR(zoneAll, res);
      }
    }
    console.log('ok');
  }

  const SEP  = '═'.repeat(74);
  const SEP2 = '─'.repeat(74);

  // ─── APEX ─────────────────────────────────────────────────────────────────
  const bA = wrA(apexAll);
  console.log(`\n${SEP}`);
  console.log(` APEX (ex-M1A) — n=${nA(apexAll)}  baseline WR ${bA.toFixed(1)}%`);
  console.log(`${SEP}`);

  console.log('\n  [RSI 4h × CI 1h]\n');
  console.log('  RSI 4h ↓  CI 1h →     TRENDING (<50)                CHOP (≥50)');
  console.log(`  ${SEP2.slice(0,70)}`);
  for (const r4 of ['LOW','MID','OB'] as R4h[]) {
    const label = r4==='LOW' ? 'RSI4h bajo  (<50 norm)' : r4==='MID' ? 'RSI4h medio (50-65)  ' : 'RSI4h OB    (≥65)    ';
    console.log(`  ${label}  ${fmt(apexM[r4]['TREND'], bA)}    ${fmt(apexM[r4]['CHOP'], bA)}`);
  }

  console.log('\n  [RSI 4h × RSI 1h]\n');
  console.log('  RSI 4h ↓  RSI 1h →    EXTREME (≤45 norm)           MED (46-55)              HIGH (>55)');
  console.log(`  ${SEP2.slice(0,74)}`);
  for (const r4 of ['LOW','MID','OB'] as R4h[]) {
    const label = r4==='LOW' ? 'RSI4h bajo  (<50) ' : r4==='MID' ? 'RSI4h medio (50-65)' : 'RSI4h OB    (≥65)  ';
    console.log(`  ${label}  ${fmt(apexR[r4]['EXTREME'], bA)}    ${fmt(apexR[r4]['MED'], bA)}    ${fmt(apexR[r4]['HIGH'], bA)}`);
  }

  // ─── ZONE ─────────────────────────────────────────────────────────────────
  const bZ = wrA(zoneAll);
  console.log(`\n${SEP}`);
  console.log(` ZONE (ex-CIMA) — n=${nA(zoneAll)}  baseline WR ${bZ.toFixed(1)}%`);
  console.log(`${SEP}`);

  console.log('\n  [RSI 4h × CI 1h]\n');
  console.log('  RSI 4h ↓  CI 1h →     TRENDING (<50)                CHOP (≥50)');
  console.log(`  ${SEP2.slice(0,70)}`);
  for (const r4 of ['LOW','MID','OB'] as R4h[]) {
    const label = r4==='LOW' ? 'RSI4h bajo  (<50 norm)' : r4==='MID' ? 'RSI4h medio (50-65)  ' : 'RSI4h OB    (≥65)    ';
    console.log(`  ${label}  ${fmt(zoneM[r4]['TREND'], bA)}    ${fmt(zoneM[r4]['CHOP'], bA)}`);
  }

  console.log('\n  [RSI 4h × RSI 1h]\n');
  console.log('  RSI 4h ↓  RSI 1h →    EXTREME (≤45 norm)           MED (46-55)              HIGH (>55)');
  console.log(`  ${SEP2.slice(0,74)}`);
  for (const r4 of ['LOW','MID','OB'] as R4h[]) {
    const label = r4==='LOW' ? 'RSI4h bajo  (<50) ' : r4==='MID' ? 'RSI4h medio (50-65)' : 'RSI4h OB    (≥65)  ';
    console.log(`  ${label}  ${fmt(zoneR[r4]['EXTREME'], bA)}    ${fmt(zoneR[r4]['MED'], bA)}    ${fmt(zoneR[r4]['HIGH'], bA)}`);
  }

  console.log(`\n${SEP}`);
  console.log(' ◄ delta ≥5pp  · delta ≥3pp  |  SHORT: norm=rsi  LONG: norm=100-rsi');
  console.log('');
}

main().catch(console.error);
