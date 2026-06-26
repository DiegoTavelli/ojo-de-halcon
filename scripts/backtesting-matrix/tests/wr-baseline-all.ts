/**
 * tests/wr-baseline-all.ts
 *
 * Baseline WR con simulador corregido (entrada en trigger bar m1Idx+1).
 * 16 símbolos OOS 2024-06-01 → hoy.
 * Referencia anterior (look-forward): M1A 84.4%, CIMA 95.9%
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

function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}

function lupaCimaOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  return (norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0) + (drop1 >= 8 ? 1 : 0) >= 2;
}

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const add   = (a: Acc, r: string) => { if (r==='TP') a.tp++; else if (r==='SL') a.sl++; else a.open++; };
const n     = (a: Acc) => a.tp + a.sl + a.open;
const wr    = (a: Acc) => n(a) ? (a.tp / n(a) * 100) : NaN;
const sl    = (a: Acc) => n(a) ? (a.sl / n(a) * 100) : NaN;
const fmt   = (a: Acc) => n(a) < 10 ? `─ (n=${n(a)})` : `WR ${wr(a).toFixed(1)}%  SL ${sl(a).toFixed(1)}%  n=${n(a)}`;

async function main() {
  const total = { m1a: mkAcc(), cima: mkAcc() };
  const rows: string[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h, map4h);
    const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) =>
      map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    const sym_m1a  = mkAcc();
    const sym_cima = mkAcc();

    for (const sig of sigs) {
      const ctx1h = sig.ctx1h as any;
      const rsi1h = ctx1h?.rsi1h ?? ctx1h?.rsi ?? 50;

      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (!ft || !lupaM1AOk(ft.lupaScoreV3, rsi1h, sig.dir)) continue;
      } else if (sig.mechanism === 'CIMA') {
        if (!lupaCimaOk(rsi1h, sig.effectiveDrop ?? 0, sig.dir)) continue;
      } else continue;

      const r = simulateTrade(sig, b15m).result;
      if (sig.mechanism === 'M1A') { add(sym_m1a, r); add(total.m1a, r); }
      else                          { add(sym_cima, r); add(total.cima, r); }
    }

    console.log('ok');
    rows.push(`  ${sym.padEnd(10)} M1A: ${fmt(sym_m1a).padEnd(30)}  CIMA: ${fmt(sym_cima)}`);
  }

  const SEP = '═'.repeat(72);
  console.log(`\n${SEP}`);
  console.log(` BASELINE CORREGIDO — 16 símbolos | OOS 2024-06-01 → hoy`);
  console.log(` Entrada: trigger bar (m1Idx+1)  |  SL: peak bar high/low`);
  console.log(SEP);
  for (const r of rows) console.log(r);
  console.log(SEP);
  console.log(`  TOTAL      M1A: ${fmt(total.m1a).padEnd(30)}  CIMA: ${fmt(total.cima)}`);
  console.log(SEP);
  console.log(` Referencia anterior (look-forward, m1Idx):`);
  console.log(`   M1A:  84.4%  SL 15.5%  n=71805`);
  console.log(`   CIMA: 95.9%  SL  4.1%  n=10851`);
  console.log('');
}

main().catch(console.error);
