/**
 * tests/neckline-vs-5pp-sol.ts
 *
 * Compara dos lógicas de entrada en SOLUSDT, separadas por mecanismo:
 *
 * ENTRADA A — Sistema actual (5pp fijo):
 *   Primera vela post-pico donde RSI < peak - 5pp → entra al cierre.
 *
 * ENTRADA B — Neckline (Wilder V1):
 *   Primera vela donde RSI < V1 (mínimo RSI entre pico previo y pico actual).
 *   Más temprana si V1 > peak-5, más tardía si V1 < peak-5.
 *   En producción esto se detecta intra-vela: aún mejor.
 *
 * ENTRADA C — LP+LP filter (continuación):
 *   Mismo entry que A (5pp) pero solo cuando los últimos dos tokens del
 *   ZigZag son LP, LP (dos picos decrecientes consecutivos).
 *   Valida si el patrón de continuación tiene WR diferente.
 *
 * Lupa gates (idénticos al framework productivo):
 *   M1A:  extractFeatures() → lupaScoreV3 ≥ 7 (o ≥ 5 si rsi1h < 55 SHORT)
 *   CIMA: rsi1hScore + drop1Score ≥ 2
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { RawSignal }                       from '../framework/engine/signal-scanner';
import type { Candle }                          from '../framework/indicators';

const SYMBOL = 'SOLUSDT';
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;

// ─── Lupa gates (productivos) ─────────────────────────────────────────────────

function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}

function lupaCimaOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm     = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  return rsiScore + (drop1 >= 8 ? 1 : 0) >= 2;
}

// ─── Simulación custom (entrada en bar arbitrario) ────────────────────────────

interface TradeResult {
  result:      'TP' | 'SL' | 'OPEN';
  barsToEntry: number;
  slDistPct:   number;
}

function simulateFromBar(sig: RawSignal, bars15m: Candle[], entryBar: number, maxBars = 192): TradeResult | null {
  if (entryBar >= bars15m.length) return null;
  const bar   = bars15m[entryBar];
  const entry = bar.c;
  const atr   = sig.ctx4h.atr;
  const dir   = sig.dir;

  const extreme = dir === 'SHORT' ? bar.h : bar.l;
  const slDist  = Math.abs(extreme - entry) + atr * 0.20;
  if (slDist <= 0) return null;

  const sl    = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tp    = dir === 'SHORT' ? entry - slDist : entry + slDist;
  const slPct = slDist / entry * 100;

  for (let k = 1; k <= maxBars && entryBar + k < bars15m.length; k++) {
    const c = bars15m[entryBar + k];
    if (dir === 'SHORT') {
      if (c.l <= tp) return { result: 'TP', barsToEntry: entryBar - sig.m1Idx, slDistPct: slPct };
      if (c.h >= sl) return { result: 'SL', barsToEntry: entryBar - sig.m1Idx, slDistPct: slPct };
    } else {
      if (c.h >= tp) return { result: 'TP', barsToEntry: entryBar - sig.m1Idx, slDistPct: slPct };
      if (c.l <= sl) return { result: 'SL', barsToEntry: entryBar - sig.m1Idx, slDistPct: slPct };
    }
  }
  return { result: 'OPEN', barsToEntry: entryBar - sig.m1Idx, slDistPct: slPct };
}

// ─── Funciones de detección — PRODUCTIVAS ────────────────────────────────────

function find5ppEntry(rsi15m: number[], peakBar: number, peakRsi: number, dir: 'SHORT' | 'LONG', maxBars = 8): number | null {
  const thr = dir === 'SHORT' ? peakRsi - 5 : peakRsi + 5;
  for (let i = peakBar + 1; i <= peakBar + maxBars && i < rsi15m.length; i++) {
    const r = rsi15m[i];
    if (isNaN(r)) continue;
    if (dir === 'SHORT' && r < thr) return i;
    if (dir === 'LONG'  && r > thr) return i;
  }
  return null;
}

function findNecklineEntry(rsi15m: number[], peakBar: number, neckline: number | null, dir: 'SHORT' | 'LONG', maxBars = 12): number | null {
  if (neckline === null) return null;
  for (let i = peakBar + 1; i <= peakBar + maxBars && i < rsi15m.length; i++) {
    const r = rsi15m[i];
    if (isNaN(r)) continue;
    if (dir === 'SHORT' && r < neckline) return i;
    if (dir === 'LONG'  && r > neckline) return i;
  }
  return null;
}

function isLpLp(tokens: string[]): boolean {
  if (tokens.length < 2) return false;
  return tokens[tokens.length - 1] === 'LP' && tokens[tokens.length - 2] === 'LP';
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; barsSum: number; slSum: number; noEntry: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0, barsSum: 0, slSum: 0, noEntry: 0 });

function addRes(a: Acc, r: TradeResult | null) {
  if (!r) { a.noEntry++; return; }
  if (r.result === 'TP') a.tp++;
  else if (r.result === 'SL') a.sl++;
  else a.open++;
  a.barsSum += r.barsToEntry;
  a.slSum   += r.slDistPct;
}

function fmtAcc(a: Acc, label: string): string {
  const total = a.tp + a.sl + a.open;
  if (total < 10) return ` ${label}: ─ (n=${total} insuf, noEntry=${a.noEntry})`;
  const wrPct  = (a.tp / total * 100).toFixed(1);
  const slPct  = (a.sl / total * 100).toFixed(1);
  const avgBar = (a.barsSum / total).toFixed(1);
  const avgSL  = (a.slSum  / total).toFixed(2);
  return ` ${label}: WR ${wrPct}%  SL ${slPct}%  n=${total}  avgEntry=${avgBar}v  avgSL=${avgSL}%  noEntry=${a.noEntry}`;
}

const timing = { earlier: 0, later: 0, equal: 0, noNeck: 0 };
const results = {
  M1A:  { a5pp: mkAcc(), aNeck: mkAcc(), aLpLp: mkAcc() },
  CIMA: { a5pp: mkAcc(), aNeck: mkAcc(), aLpLp: mkAcc() },
};

async function main() {
  console.log(`\n  Descargando ${SYMBOL}...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
  ]);

  const map4h    = build4hContextMap(b4h);
  const map1h    = build1hContextMap(b1h, map4h);
  const sigs     = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  const closes15m = b15m.map((c: Candle) => c.c);
  const rsi15m    = calcWilderRsi(closes15m, 14);
  const bb15m     = calcBB(closes15m);

  const atr4hArr = calcAtrRatio(new Array(b4h.length).fill(1));
  const s1Arr4h  = b4h.map((_: Candle, i: number) => {
    const ts = b4h[i].ts;
    return map4h.get(ts - 14_400_000)?.s1 ?? 'NEUTRAL';
  });
  const bars4hTs = b4h.map((c: Candle) => c.ts);

  console.log(`  ${sigs.length} señales totales\n`);

  let tokenSample = false;

  for (const sig of sigs) {
    const { dir, m1Idx, m1Rsi, mechanism } = sig;
    const ctx1hAny = sig.ctx1h as any;
    const rsi1h    = ctx1hAny?.rsi1h ?? ctx1hAny?.rsi ?? 50;

    if (mechanism === 'M1A') {
      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft || !lupaM1AOk(ft.lupaScoreV3, rsi1h, dir)) continue;
    } else if (mechanism === 'CIMA') {
      const drop1 = sig.effectiveDrop ?? 0;
      if (!lupaCimaOk(rsi1h, drop1, dir)) continue;
    } else {
      continue;
    }

    const sh       = computeRsiShapeContext(rsi15m, m1Idx);
    const tokens   = sh.recentTokens as string[];
    const neckline = sh.neckline;

    if (!tokenSample) {
      console.log(`  [debug] tokens ejemplo: [${tokens.join(', ')}]  neckline=${neckline}  peakRsi=${m1Rsi.toFixed(1)}`);
      tokenSample = true;
    }

    const bar5pp = find5ppEntry(rsi15m, m1Idx, m1Rsi, dir);
    const barNeck = findNecklineEntry(rsi15m, m1Idx, neckline, dir);

    if (neckline === null) {
      timing.noNeck++;
    } else if (bar5pp !== null && barNeck !== null) {
      if (barNeck < bar5pp)      timing.earlier++;
      else if (barNeck > bar5pp) timing.later++;
      else                       timing.equal++;
    }

    const acc = mechanism === 'M1A' ? results.M1A : results.CIMA;

    addRes(acc.a5pp, bar5pp !== null ? simulateFromBar(sig, b15m, bar5pp) : null);
    if (neckline !== null) addRes(acc.aNeck, barNeck !== null ? simulateFromBar(sig, b15m, barNeck) : null);
    if (isLpLp(tokens))   addRes(acc.aLpLp, bar5pp !== null ? simulateFromBar(sig, b15m, bar5pp) : null);
  }

  const SEP = '═'.repeat(72);

  for (const mech of ['M1A', 'CIMA'] as const) {
    const r = results[mech];
    console.log(`\n${SEP}`);
    console.log(` ${mech} — ${SYMBOL} | OOS 2024-06-01 → hoy`);
    console.log(SEP);
    console.log(fmtAcc(r.a5pp,  'A. 5pp FIJO  (sistema actual)           '));
    console.log(fmtAcc(r.aNeck, 'B. NECKLINE  (Wilder V1, pico previo)   '));
    console.log(fmtAcc(r.aLpLp, 'C. LP+LP     (continuación, entry 5pp)  '));
  }

  console.log(`\n${SEP}`);
  console.log(` TIMING — Neckline vs 5pp`);
  console.log(SEP);
  const tot = timing.earlier + timing.later + timing.equal;
  const pct = (x: number) => tot ? (x / tot * 100).toFixed(0) + '%' : '─';
  console.log(`  Neckline ANTES   que 5pp: ${timing.earlier} (${pct(timing.earlier)}) → entrada más temprana`);
  console.log(`  Neckline DESPUÉS que 5pp: ${timing.later}  (${pct(timing.later)}) → mayor confirmación`);
  console.log(`  Mismo bar               : ${timing.equal}`);
  console.log(`  Sin neckline (1er pico) : ${timing.noNeck}`);

  console.log(`\n${SEP}`);
  console.log(` DELTAS`);
  console.log(SEP);
  for (const mech of ['M1A', 'CIMA'] as const) {
    const r   = results[mech];
    const n5  = r.a5pp.tp  + r.a5pp.sl  + r.a5pp.open;
    const nN  = r.aNeck.tp + r.aNeck.sl + r.aNeck.open;
    const nLP = r.aLpLp.tp + r.aLpLp.sl + r.aLpLp.open;
    const wr5  = n5  ? r.a5pp.tp  / n5  * 100 : NaN;
    const wrN  = nN  ? r.aNeck.tp / nN  * 100 : NaN;
    const wrLP = nLP ? r.aLpLp.tp / nLP * 100 : NaN;
    if (!isNaN(wrN))  console.log(`  ${mech} neckline vs 5pp: ${wrN - wr5 >= 0 ? '+' : ''}${(wrN - wr5).toFixed(1)}pp WR`);
    if (!isNaN(wrLP)) console.log(`  ${mech} LP+LP vs todos : ${wrLP - wr5 >= 0 ? '+' : ''}${(wrLP - wr5).toFixed(1)}pp WR  (n=${nLP})`);
  }
  console.log('');
}

main().catch(console.error);
