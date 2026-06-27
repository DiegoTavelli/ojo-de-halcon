/**
 * tests/ci-gate-all.ts
 *
 * Valida el CI (Choppiness Index) como discriminador nativo en ctx1h.
 * 16 símbolos, OOS 2024-06-01 → hoy.
 *
 * APEX (ex-M1A): mejor con CI ALTO (chop → reversiones más limpias)
 * ZONE (ex-CIMA): mejor con CI BAJO (tendencia → continuación válida)
 *
 * Buckets CI:
 *   TRENDING : CI < 38.2
 *   LOW      : 38.2–50
 *   MID      : 50–61.8
 *   CHOP     : CI ≥ 61.8
 *
 * También muestra el impacto de gates propuestos:
 *   APEX gate: CI ≥ 38.2 (excluir TRENDING)   → esperado: +WR, −n
 *   ZONE gate: CI < 61.8 (excluir CHOP)        → esperado: +WR, −n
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
const addR  = (a: Acc, r: string) => { if (r==='TP') a.tp++; else if (r==='SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const fmtA  = (a: Acc) => nA(a) < 20
  ? `─ (n=${nA(a)})`
  : `WR ${wrA(a).toFixed(1)}%  SL ${(a.sl/nA(a)*100).toFixed(1)}%  n=${nA(a)}`;

function ciBucket(ci: number): 'TRENDING' | 'LOW' | 'MID' | 'CHOP' {
  if (ci < 38.2) return 'TRENDING';
  if (ci < 50)   return 'LOW';
  if (ci < 61.8) return 'MID';
  return 'CHOP';
}

async function main() {
  // Totales por mecanismo × bucket CI
  const apex  = { TRENDING: mkAcc(), LOW: mkAcc(), MID: mkAcc(), CHOP: mkAcc(), ALL: mkAcc() };
  const zone  = { TRENDING: mkAcc(), LOW: mkAcc(), MID: mkAcc(), CHOP: mkAcc(), ALL: mkAcc() };

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);          // CI ya está dentro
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
      const rsi1h = ctx1h?.rsi ?? 50;
      const ci    = ctx1h?.ci  ?? NaN;
      if (isNaN(ci)) continue;

      const dir = sig.dir;
      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (!ft || !lupaM1AOk(ft.lupaScoreV3, rsi1h, dir)) continue;
      } else if (sig.mechanism === 'CIMA') {
        if (!lupaCimaOk(rsi1h, sig.effectiveDrop ?? 0, dir)) continue;
      } else continue;

      const r   = simulateTrade(sig, b15m).result;
      const bkt = ciBucket(ci);
      const acc = sig.mechanism === 'M1A' ? apex : zone;
      addR(acc[bkt], r);
      addR(acc.ALL, r);
    }
    console.log('ok');
  }

  const SEP = '═'.repeat(70);
  const delta = (a: Acc, base: Acc) => {
    if (nA(a) < 20 || nA(base) < 20) return '';
    const d = wrA(a) - wrA(base);
    return (d >= 0 ? ' +' : ' ') + d.toFixed(1) + 'pp' + (Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '');
  };

  for (const [name, acc] of [['APEX (ex-M1A)', apex], ['ZONE (ex-CIMA)', zone]] as const) {
    console.log(`\n${SEP}`);
    console.log(` ${name} — 16 símbolos | baseline: ${fmtA(acc.ALL)}`);
    console.log(SEP);
    for (const bkt of ['TRENDING','LOW','MID','CHOP'] as const) {
      const label = bkt === 'TRENDING' ? 'CI <38.2  (trending puro)' :
                    bkt === 'LOW'      ? 'CI 38-50               ' :
                    bkt === 'MID'      ? 'CI 50-61.8             ' :
                                         'CI ≥61.8  (chop puro)  ';
      console.log(`  ${label}  ${fmtA(acc[bkt])}${delta(acc[bkt], acc.ALL)}`);
    }
    console.log('');

    // Impacto del gate propuesto
    const gateApex = { tp: acc.LOW.tp+acc.MID.tp+acc.CHOP.tp, sl: acc.LOW.sl+acc.MID.sl+acc.CHOP.sl, open: acc.LOW.open+acc.MID.open+acc.CHOP.open };
    const gateZone = { tp: acc.TRENDING.tp+acc.LOW.tp+acc.MID.tp, sl: acc.TRENDING.sl+acc.LOW.sl+acc.MID.sl, open: acc.TRENDING.open+acc.LOW.open+acc.MID.open };
    if (name.startsWith('APEX')) {
      console.log(`  Gate APEX (CI ≥38.2, excluye TRENDING): ${fmtA(gateApex)}${delta(gateApex, acc.ALL)}`);
    } else {
      console.log(`  Gate ZONE (CI <61.8, excluye CHOP):     ${fmtA(gateZone)}${delta(gateZone, acc.ALL)}`);
    }
  }

  console.log(`\n${SEP}`);
  console.log(' Interpretación:');
  console.log('   APEX mejora excluyendo TRENDING (CI<38.2): mercado con tendencia fuerte → RSI peaks no revierten');
  console.log('   ZONE mejora excluyendo CHOP (CI≥61.8): mercado sin dirección → continuación no se sostiene');
  console.log('');
}

main().catch(console.error);
