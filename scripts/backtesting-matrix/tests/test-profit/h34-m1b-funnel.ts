/**
 * h34-m1b-funnel.ts
 *
 * Diagnóstico de embudo M1B: ¿dónde se va el volumen?
 *
 * Por cada pico RSI en [52,60) muestra cuántos pasan cada gate:
 *   [0] Picos detectados en rango [52,60)
 *   [1] Después de rsi1h ≤ 50 (o ≥50 LONG)
 *   [2] Después de S1 = BEAR (o BULL)
 *   [3] Después de barsSinceFlip ≤ 5 (fresh gate)
 *   [4] Después de FreshGate (1h consecutivas)
 *   [5] Después de drop ≥ 5pp
 *   [6] Después de score ≥ 3 (todos los que pasan algo)
 *   [7] Después de score ≥ 5
 *   [8] Después de score ≥ 6 (threshold principal)
 *   + Distribución de scores para los que pasan [5]
 *
 * Responde: ¿los picos son raros, o son frecuentes pero filtrados?
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow, calcAtrRatio } from '../../framework/indicators/index';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { evaluateLupaM1B } from '../../framework/model/lupa-m1b';
import { SYMBOLS, M1B_EXCLUDED } from '../../framework/model/symbols';
import type { BarContext4h } from '../../framework/data/context-builder';

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

interface Funnel {
  peaks:        number;   // [52,60) local peaks
  rsi1hOk:     number;   // after rsi1h gate
  s1Ok:        number;   // after S1 gate
  flipOk:      number;   // after barsSinceFlip≤5
  fgOk:        number;   // after FreshGate
  dropOk:      number;   // after drop≥5pp
  score3:      number;   // score≥3
  score5:      number;   // score≥5
  score6:      number;   // score≥6 (fires)
  scoreRecov:  number;   // score=5+macd=1 (recovery rule)
  fires:       number;   // total that enter (score≥6 OR recovery)
  // score distribution for those passing drop gate
  scoreDist:   Record<number, number>;
  // breakdown por gate: what % got cut at each step
}

function mkFunnel(): Funnel {
  return {
    peaks: 0, rsi1hOk: 0, s1Ok: 0, flipOk: 0, fgOk: 0,
    dropOk: 0, score3: 0, score5: 0, score6: 0, scoreRecov: 0, fires: 0,
    scoreDist: {},
  };
}

async function collectFunnel(sym: string, dir: 'SHORT' | 'LONG'): Promise<Funnel> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
  if (bars15m.length < 200) return mkFunnel();

  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs   = bars4h.map(b => b.ts);
  const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as string);

  const f = mkFunnel();
  const limit = bars15m.length - 200;

  for (let i = 41; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // [0] Pico local en rango M1B
    const isM1BRange = dir === 'SHORT'
      ? rNow >= 52 && rNow < 60 && rNow > rPrev && rNow > rNext
      : rNow > 40 && rNow <= 48 && rNow < rPrev && rNow < rNext;
    if (!isM1BRange) continue;
    f.peaks++;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // [1] rsi1h gate
    const rsi1hOk = dir === 'SHORT' ? ctx1h.rsi <= 50 : ctx1h.rsi >= 50;
    if (!rsi1hOk) continue;
    f.rsi1hOk++;

    // [2] S1 gate
    const s1Ok = dir === 'SHORT' ? ctx4h.s1 === 'BEAR' : ctx4h.s1 === 'BULL';
    if (!s1Ok) continue;
    f.s1Ok++;

    // Extraer features para barsSinceFlip y FreshGate
    const rawSig = {
      ts, dir, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow,
      ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false,
      fgOk: freshGateOk(ts, map1h, dir),
      hInWindow: hourIn4hWindow(ts),
      peakCount: 0, score: 0,
    };
    const features = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h, bars4hTs);
    if (!features) continue;

    // [3] barsSinceFlip≤5
    if (features.barsSinceFlip4h > 5) continue;
    f.flipOk++;

    // [4] FreshGate
    if (!rawSig.fgOk) continue;
    f.fgOk++;

    // [5] Drop≥5pp
    const drop = dir === 'SHORT' ? rNow - rNext : rNext - rNow;
    if (drop < 5) continue;
    f.dropOk++;

    // Score Lupa M1B
    const lupa = evaluateLupaM1B({
      rsiPeak:         rNow,
      direction:       dir,
      hInWindow:       rawSig.hInWindow,
      rsi1h:           ctx1h.rsi,
      barsSinceFlip4h: features.barsSinceFlip4h,
      wickRatio:       features.wickRatio,
      macdHistSlope4h: features.macdHistSlope4h,
      macdHistSlope1h: features.macdHistSlope1h,
    });

    f.scoreDist[lupa.score] = (f.scoreDist[lupa.score] ?? 0) + 1;

    if (lupa.score >= 3) f.score3++;
    if (lupa.score >= 5) f.score5++;
    if (lupa.score >= 6) f.score6++;
    const isRecovery = lupa.score === 5 && lupa.breakdown.macdScore === 1;
    if (isRecovery) f.scoreRecov++;
    if (lupa.enterOnM1) f.fires++;
  }

  return f;
}

// ─── Agregar funnels ──────────────────────────────────────────────────────────

function addFunnels(a: Funnel, b: Funnel): Funnel {
  const r = mkFunnel();
  for (const key of Object.keys(a) as (keyof Funnel)[]) {
    if (key === 'scoreDist') continue;
    (r as any)[key] = ((a as any)[key] ?? 0) + ((b as any)[key] ?? 0);
  }
  for (const [k, v] of Object.entries(b.scoreDist)) {
    r.scoreDist[+k] = (r.scoreDist[+k] ?? 0) + v;
  }
  for (const [k, v] of Object.entries(a.scoreDist)) {
    r.scoreDist[+k] = (r.scoreDist[+k] ?? 0) + v;
  }
  return r;
}

function pct(num: number, denom: number): string {
  if (denom === 0) return '  —  ';
  return (num / denom * 100).toFixed(1).padStart(5) + '%';
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const W = 100;
  console.log('═'.repeat(W));
  console.log(' H34 — M1B Funnel: ¿Dónde se va el volumen?');
  console.log(' Por cada gate: cuántos picos pasan y cuántos se cortan');
  console.log('═'.repeat(W));

  const totShort = mkFunnel();
  const totLong  = mkFunnel();
  const symFunnels: Record<string, { s: Funnel; l: Funnel }> = {};

  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) {
      process.stdout.write(`  ${sym.padEnd(16)}  excluido M1B\n`);
      continue;
    }
    process.stdout.write(`  ${sym.padEnd(16)}  analizando...\r`);
    const [fS, fL] = await Promise.all([
      collectFunnel(sym, 'SHORT'),
      collectFunnel(sym, 'LONG'),
    ]);
    symFunnels[sym] = { s: fS, l: fL };
    const addF = addFunnels(fS, fL);
    for (const k of Object.keys(totShort) as (keyof Funnel)[]) {
      if (k === 'scoreDist') continue;
      (totShort as any)[k] += (fS as any)[k];
      (totLong as any)[k]  += (fL as any)[k];
    }
    for (const [k, v] of Object.entries(fS.scoreDist)) {
      totShort.scoreDist[+k] = (totShort.scoreDist[+k] ?? 0) + v;
    }
    for (const [k, v] of Object.entries(fL.scoreDist)) {
      totLong.scoreDist[+k] = (totLong.scoreDist[+k] ?? 0) + v;
    }
    process.stdout.write(`  ${sym.padEnd(16)}  S.peaks=${fS.peaks}→fires=${fS.fires}  L.peaks=${fL.peaks}→fires=${fL.fires}\n`);
  }

  // ─── Tabla 1: Embudo total SHORT ───────────────────────────────────────────

  const printFunnel = (title: string, f: Funnel) => {
    console.log(`\n${'─'.repeat(W)}`);
    console.log(` ${title}`);
    console.log(`${'─'.repeat(W)}`);
    const rows: [string, number, number][] = [
      ['[0] Picos en rango M1B',    f.peaks,   f.peaks],
      ['[1] Después rsi1h gate',     f.rsi1hOk, f.peaks],
      ['[2] Después S1=BEAR/BULL',   f.s1Ok,    f.peaks],
      ['[3] Después barsSinceFlip≤5',f.flipOk,  f.peaks],
      ['[4] Después FreshGate',      f.fgOk,    f.peaks],
      ['[5] Después drop≥5pp',       f.dropOk,  f.peaks],
      ['[6] Score≥3 (alguna calidad)',f.score3,  f.peaks],
      ['[7] Score≥5',                f.score5,  f.peaks],
      ['[8] Score≥6 (threshold)',    f.score6,  f.peaks],
      ['[9] Recovery (s=5+macd)',    f.scoreRecov, f.peaks],
      ['[→] FIRES (score≥6 OR rec)',  f.fires,   f.peaks],
    ];
    for (const [label, n, denom] of rows) {
      const bar = f.peaks > 0 ? '█'.repeat(Math.round(n / f.peaks * 40)) : '';
      console.log(`  ${label.padEnd(30)} ${String(n).padStart(6)}  (${pct(n, denom)} de picos)  ${bar}`);
    }

    // Score distribution
    console.log(`\n  Distribución de scores (de los ${f.dropOk} que pasan drop≥5pp):`);
    const maxS = Math.max(...Object.keys(f.scoreDist).map(Number), 10);
    for (let s = 0; s <= maxS; s++) {
      const n = f.scoreDist[s] ?? 0;
      if (n === 0) continue;
      const bar = '█'.repeat(Math.round(n / f.dropOk * 30));
      const marker = s >= 6 ? ' ← FIRES' : s === 5 ? ' ← recovery si macd=1' : '';
      console.log(`  Score ${s}: ${String(n).padStart(5)} (${pct(n, f.dropOk)})  ${bar}${marker}`);
    }
  };

  printFunnel('EMBUDO M1B — SHORT (26 símbolos, 2 años)', totShort);
  printFunnel('EMBUDO M1B — LONG  (26 símbolos, 2 años)', totLong);

  // ─── Tabla 2: Por gate — comparativa SHORT vs LONG ─────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' RESUMEN COMPARATIVO — Retención en cada gate (% de picos iniciales)');
  console.log('═'.repeat(W));
  console.log(` Gate                          │ SHORT N  │ SHORT% │ LONG N   │ LONG%  │ Corte SHORT │ Corte LONG`);
  console.log('─'.repeat(W));

  const gates: [string, keyof Funnel, keyof Funnel][] = [
    ['Picos en rango M1B',    'peaks',   'peaks'],
    ['rsi1h gate',            'rsi1hOk', 'peaks'],
    ['S1 gate',               's1Ok',    'peaks'],
    ['barsSinceFlip≤5',       'flipOk',  'peaks'],
    ['FreshGate',             'fgOk',    'peaks'],
    ['drop≥5pp',              'dropOk',  'peaks'],
    ['Score≥6 OR recovery',   'fires',   'peaks'],
  ];

  let prevS = totShort.peaks, prevL = totLong.peaks;
  for (const [label, key] of gates) {
    const nS = (totShort as any)[key] as number;
    const nL = (totLong  as any)[key] as number;
    const cutS = key === 'peaks' ? 0 : prevS - nS;
    const cutL = key === 'peaks' ? 0 : prevL - nL;
    console.log(
      ` ${label.padEnd(30)} │ ${String(nS).padStart(7)}  │ ${pct(nS, totShort.peaks)} │` +
      ` ${String(nL).padStart(7)}  │ ${pct(nL, totLong.peaks)} │` +
      ` ${key !== 'peaks' ? '-' + String(cutS).padStart(6) : '       '} (${key !== 'peaks' ? pct(cutS, prevS) : '  — '})  │` +
      ` ${key !== 'peaks' ? '-' + String(cutL).padStart(6) : '       '} (${key !== 'peaks' ? pct(cutL, prevL) : '  — '})`,
    );
    if (key !== 'peaks') { prevS = nS; prevL = nL; }
  }

  // ─── Tabla 3: Por símbolo — picos vs fires ─────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' POR SÍMBOLO — Picos detectados vs fires (SHORT y LONG)');
  console.log('═'.repeat(W));
  console.log(` Símbolo          │ S.Peaks │ S.→Drop │ S.Fires │ S.Conv% │ L.Peaks │ L.→Drop │ L.Fires │ L.Conv%`);
  console.log('─'.repeat(W));

  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) {
      console.log(` ${sym.padEnd(16)} │  excluido M1B`);
      continue;
    }
    const fS = symFunnels[sym]?.s ?? mkFunnel();
    const fL = symFunnels[sym]?.l ?? mkFunnel();
    console.log(
      ` ${sym.padEnd(16)} │` +
      ` ${String(fS.peaks).padStart(7)} │ ${String(fS.dropOk).padStart(7)} │ ${String(fS.fires).padStart(7)} │ ${pct(fS.fires, fS.peaks)} │` +
      ` ${String(fL.peaks).padStart(7)} │ ${String(fL.dropOk).padStart(7)} │ ${String(fL.fires).padStart(7)} │ ${pct(fL.fires, fL.peaks)}`,
    );
  }
}

run().catch(console.error);
