/**
 * tests/wr-baseline-sol.ts
 *
 * Baseline WR de M1A y CIMA en SOL con el simulador corregido
 * (entrada en trigger bar m1Idx+1, SL en peak bar high/low).
 *
 * Compara visualmente vs el baseline anterior (entrada en m1Idx = look-forward).
 * Referencia anterior (lupa-full-matrix, 16 símbolos): M1A 84.4%, CIMA 95.9%
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOL = 'SOLUSDT';
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;

function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}

function lupaCimaOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  return (norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0) + (drop1 >= 8 ? 1 : 0) >= 2;
}

async function main() {
  console.log(`\n  ${SYMBOL} — cargando...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
  ]);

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

  console.log(`  ${sigs.length} señales scanner\n`);

  let m1aTP = 0, m1aSL = 0, m1aOP = 0;
  let cimaTP = 0, cimaSL = 0, cimaOP = 0;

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

    if (sig.mechanism === 'M1A') {
      if (r === 'TP') m1aTP++; else if (r === 'SL') m1aSL++; else m1aOP++;
    } else {
      if (r === 'TP') cimaTP++; else if (r === 'SL') cimaSL++; else cimaOP++;
    }
  }

  const fmt = (tp: number, sl: number, op: number) => {
    const n = tp + sl + op;
    if (!n) return '─ (n=0)';
    return `WR ${(tp/n*100).toFixed(1)}%  SL ${(sl/n*100).toFixed(1)}%  OPEN ${(op/n*100).toFixed(1)}%  n=${n}`;
  };

  const SEP = '═'.repeat(60);
  console.log(SEP);
  console.log(` BASELINE CORREGIDO — ${SYMBOL} | OOS 2024-06-01 → hoy`);
  console.log(` (entrada en trigger bar m1Idx+1, SL en peak bar)`);
  console.log(SEP);
  console.log(` M1A:  ${fmt(m1aTP,  m1aSL,  m1aOP)}`);
  console.log(` CIMA: ${fmt(cimaTP, cimaSL, cimaOP)}`);
  console.log(SEP);
  console.log(` Referencia anterior (look-forward, 16 símbolos):`);
  console.log(`   M1A baseline:  84.4%`);
  console.log(`   CIMA baseline: 95.9%`);
  console.log('');
}

main().catch(console.error);
