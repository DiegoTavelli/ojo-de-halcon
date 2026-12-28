/**
 * tests/m1a-anchor-by-side.ts
 *
 * Hipótesis: el ANCHOR discrimina diferente en SHORT vs LONG.
 * En cripto los pumps son más violentos que los dumps → el agotamiento
 * en LONG puede ser más rápido (VAV) y el ANCHOR en LONG podría ser
 * señal de continuación alcista, no de agotamiento.
 *
 * Explora:
 *   A. ANCHOR vs VAV separado por SHORT y LONG
 *   B. rsi1hNorm × ANCHOR por dirección
 *   C. ¿Existe un umbral diferente de drop para ANCHOR por lado?
 *      (drop 5-7pp vs drop >7pp × ANCHOR × dirección)
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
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

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => {
  if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++;
};
const nA  = (a: Acc) => a.tp + a.sl + a.open;
const wrA = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slA = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// ── A: totales por lado × tipo ────────────────────────────────────────────────
const sAnc  = mkAcc(); const sVav  = mkAcc(); // SHORT anchor / VAV
const lAnc  = mkAcc(); const lVav  = mkAcc(); // LONG  anchor / VAV
const sAll  = mkAcc(); const lAll  = mkAcc(); // totales por lado

// ── B: rsi1hNorm buckets × lado × tipo ───────────────────────────────────────
const RSI_LEVELS = [40, 45, 50, 55, 999] as const;
type RsiKey = typeof RSI_LEVELS[number];

const gridAnc: Record<'S'|'L', Map<RsiKey, Acc>> = {
  S: new Map(RSI_LEVELS.map(r => [r, mkAcc()])),
  L: new Map(RSI_LEVELS.map(r => [r, mkAcc()])),
};
const gridVav: Record<'S'|'L', Map<RsiKey, Acc>> = {
  S: new Map(RSI_LEVELS.map(r => [r, mkAcc()])),
  L: new Map(RSI_LEVELS.map(r => [r, mkAcc()])),
};

// ── C: drop size × lado × tipo ───────────────────────────────────────────────
// drop "pequeño" = 5-7pp, drop "grande" = >7pp
const dropSmAnc: Record<'S'|'L', Acc> = { S: mkAcc(), L: mkAcc() };
const dropLgAnc: Record<'S'|'L', Acc> = { S: mkAcc(), L: mkAcc() };
const dropSmVav: Record<'S'|'L', Acc> = { S: mkAcc(), L: mkAcc() };
const dropLgVav: Record<'S'|'L', Acc> = { S: mkAcc(), L: mkAcc() };

// ── D: combinación ANCHOR × rsi1h≤50 × lado (para el modelo final) ───────────
const ancRsi50S = mkAcc(); const ancRsi50L = mkAcc();
const ancRsi45S = mkAcc(); const ancRsi45L = mkAcc();
const ancRsi55S = mkAcc(); const ancRsi55L = mkAcc();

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

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      const side = sig.dir === 'SHORT' ? 'S' : 'L';

      addR(side === 'S' ? sAll : lAll, result);

      const isAnc  = sig.anchorFired;
      const rsi1h  = (sig.ctx1h as any)?.rsi ?? 50;
      const rsi1hN = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
      const drop   = sig.effectiveDrop ?? 0;

      // A
      if (side === 'S') { addR(isAnc ? sAnc : sVav, result); }
      else              { addR(isAnc ? lAnc : lVav, result); }

      // B — rsi buckets acumulativos
      for (const rTh of RSI_LEVELS) {
        if (rsi1hN > rTh) continue;
        addR(isAnc ? gridAnc[side].get(rTh)! : gridVav[side].get(rTh)!, result);
      }

      // C — drop size
      const dropBucket = drop <= 7 ? 'Sm' : 'Lg';
      if (isAnc) addR(dropBucket === 'Sm' ? dropSmAnc[side] : dropLgAnc[side], result);
      else       addR(dropBucket === 'Sm' ? dropSmVav[side] : dropLgVav[side], result);

      // D — modelo final por lado
      if (isAnc) {
        if (rsi1hN <= 45) { addR(ancRsi45S === ancRsi45S && side === 'S' ? ancRsi45S : ancRsi45L, result); } // fix below
        if (rsi1hN <= 50) { addR(side === 'S' ? ancRsi50S : ancRsi50L, result); }
        if (rsi1hN <= 55) { addR(side === 'S' ? ancRsi55S : ancRsi55L, result); }
        if (rsi1hN <= 45) { addR(side === 'S' ? ancRsi45S : ancRsi45L, result); }
      }
    }
    console.log('ok');
  }

  // ─── Output ─────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(76);
  const SEP2 = '═'.repeat(76);
  const baseS = wrA(sAll);
  const baseL = wrA(lAll);

  const row = (label: string, s: Acc, l: Acc, refS = baseS, refL = baseL) => {
    const fmtSide = (acc: Acc, ref: number) => {
      if (nA(acc) < 20) return `  —   `.padEnd(22);
      const wr = wrA(acc);
      const d  = wr - ref;
      const mk = d >= 10 ? '◄◄' : d >= 5 ? '◄ ' : d >= 3 ? '· ' : '  ';
      return `${wr.toFixed(1)}% SL${slA(acc).toFixed(0)}% (${d >= 0 ? '+' : ''}${d.toFixed(0)}pp)${mk} n=${String(nA(acc)).padStart(5)}`;
    };
    return `  ${label.padEnd(26)} │ SHORT: ${fmtSide(s, refS)} │ LONG: ${fmtSide(l, refL)}`;
  };

  const rsiLabel: Record<RsiKey, string> = { 40:'≤40', 45:'≤45', 50:'≤50', 55:'≤55', 999:'all' };

  console.log(`\n${SEP2}`);
  console.log(` M1A — Análisis por dirección SHORT vs LONG`);
  console.log(` Base SHORT: WR ${baseS.toFixed(1)}%  n=${nA(sAll)}`);
  console.log(` Base LONG:  WR ${baseL.toFixed(1)}%  n=${nA(lAll)}`);
  console.log(`${SEP2}`);

  console.log(`\n── A: ANCHOR vs VAV por dirección ─────────────────────────────────────────`);
  console.log(SEP);
  console.log(row('ANCHOR',  sAnc, lAnc));
  console.log(row('VAV',     sVav, lVav));

  console.log(`\n── B: ANCHOR × rsi1hNorm por dirección  (delta vs base de cada lado) ─────`);
  console.log(SEP);
  for (const rTh of RSI_LEVELS) {
    console.log(row(`ANCHOR rsi1h${rsiLabel[rTh]}`, gridAnc['S'].get(rTh)!, gridAnc['L'].get(rTh)!));
  }
  console.log(SEP);
  console.log(`  — VAV por rsi1h —`);
  for (const rTh of RSI_LEVELS) {
    console.log(row(`VAV rsi1h${rsiLabel[rTh]}`,    gridVav['S'].get(rTh)!, gridVav['L'].get(rTh)!));
  }

  console.log(`\n── C: Drop size × lado × tipo  (5-7pp vs >7pp) ────────────────────────────`);
  console.log(SEP);
  console.log(row('ANCHOR drop 5-7pp',  dropSmAnc['S'], dropSmAnc['L']));
  console.log(row('ANCHOR drop >7pp',   dropLgAnc['S'], dropLgAnc['L']));
  console.log(row('VAV    drop 5-7pp',  dropSmVav['S'], dropSmVav['L']));
  console.log(row('VAV    drop >7pp',   dropLgVav['S'], dropLgVav['L']));

  console.log(`\n── D: Modelo tiers SHORT vs LONG  (referencia: ANCHOR+rsi≤50) ─────────────`);
  console.log(SEP);
  console.log(row('ANCHOR + rsi1h≤45',  ancRsi45S, ancRsi45L));
  console.log(row('ANCHOR + rsi1h≤50',  ancRsi50S, ancRsi50L));
  console.log(row('ANCHOR + rsi1h≤55',  ancRsi55S, ancRsi55L));

  console.log(`\n ◄◄ +10pp  ◄ +5pp  · +3pp  (delta vs base del lado)\n`);
}

main().catch(console.error);
