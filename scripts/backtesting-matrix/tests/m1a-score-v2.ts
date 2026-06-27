/**
 * tests/m1a-score-v2.ts
 *
 * Score V2 para M1A — incorpora los filtros S2 validados en la matriz.
 *
 * Componentes del score nuevo:
 *   lupaScoreV3   0-8   (base productiva actual, gate actual ≥7)
 *   rsi1hNorm     0-3   ≤35→+3 | ≤40→+2 | ≤45→+1 | >45→0
 *   shape1h       -2/+1  FAILURE_SWING→-2 | DESCENDING_PEAKS→+1 | otros→0
 *   ci1h          -1/0   <38.2 trending→-1
 *
 * Rango teórico: -3 a +12
 *
 * Output:
 *   Sección A — distribución exacta por score (cuántas señales caen en cada punto)
 *   Sección B — acumulado ≥X (el umbral de gate que elegiríamos en producción)
 *   Sección C — comparación vs score actual (lupaV3 ≥7 solo)
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const SLOT1H = 3_600_000;

// ─── Score V2 ─────────────────────────────────────────────────────────────────

function scoreM1aV2(
  lupaV3:    number,
  rsi1h:     number,
  dir:       'SHORT' | 'LONG',
  shape1h:   ShapeType,
  ci1h:      number,
): { score: number; breakdown: string } {
  const parts: string[] = [`lupaV3=${lupaV3}`];
  let s = lupaV3;

  // RSI 1h normalizado
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore = norm <= 35 ? 3 : norm <= 40 ? 2 : norm <= 45 ? 1 : 0;
  s += rsiScore;
  if (rsiScore) parts.push(`rsi1h(${norm.toFixed(0)})=+${rsiScore}`);

  // Shape 1h
  const shMod = shape1h === 'FAILURE_SWING'    ? -2
              : shape1h === 'DESCENDING_PEAKS'  ? +1
              : 0;
  s += shMod;
  if (shMod !== 0) parts.push(`shape1h(${shape1h})=${shMod > 0 ? '+' : ''}${shMod}`);

  // CI 1h
  const ciMod = (!isNaN(ci1h) && ci1h < 38.2) ? -1 : 0;
  s += ciMod;
  if (ciMod) parts.push(`ci(<38.2)=${ciMod}`);

  return { score: s, breakdown: parts.join(' | ') };
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slrA  = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// Score range: -3 a +12 → offset +3 para índice 0..15
const OFFSET = 3;
const SLOTS  = 16;
const byScore: Acc[] = Array.from({ length: SLOTS }, mkAcc);
const allM1a  = mkAcc();
// Baseline productivo: lupaV3 ≥ 7
const baselineProd = mkAcc();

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

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);

    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) =>
      map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    const closes1h  = b1h.map((c: Candle) => c.c);
    const rsi1hArr  = calcWilderRsi(closes1h, 14);

    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal:  5.0,
      zigzagMinBars:      2,
      overboughtThresh:   60,
      oversoldThresh:     40,
      trajectoryLookback: 20,
    });
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    // Precomputar shape 15m
    const closes15mArr = b15m.map((c: Candle) => c.c);
    const rsi15mArr    = calcWilderRsi(closes15mArr, 14);
    const shapeIdx15m  = buildShapeIndex(rsi15mArr, {
      zigzagMinReversal: 4.0,
      zigzagMinBars:     3,
      overboughtThresh:  65,
      oversoldThresh:    35,
      trajectoryLookback: 25,
    });

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(allM1a, result);

      // Score V2 (incluye lupaV3 como base)
      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft) continue;

      // Baseline productivo: lupaV3 ≥ 7
      if (ft.lupaScoreV3 >= 7) addR(baselineProd, result);

      const ctx1h   = sig.ctx1h as any;
      const rsi1h   = ctx1h?.rsi  ?? 50;
      const ci1h    = ctx1h?.ci   ?? NaN;

      const ts15m  = b15m[sig.m1Idx]?.ts ?? 0;
      const slot1h = Math.floor(ts15m / SLOT1H) * SLOT1H;
      const idx1h  = ts1hToIdx.get(slot1h) ?? -1;
      const shape1h = (idx1h >= 20 ? shapeIdx1h(idx1h).shape : 'UNDEFINED') as ShapeType;

      const { score } = scoreM1aV2(ft.lupaScoreV3, rsi1h, sig.dir, shape1h, ci1h);
      const idx = Math.max(0, Math.min(SLOTS - 1, score + OFFSET));
      addR(byScore[idx], result);
    }

    console.log(`ok (${sigs.length} señales M1A)`);
  }

  // ─── Output ───────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(80);
  const SEP2 = '═'.repeat(80);
  const base = wrA(allM1a);

  // Sección A — distribución exacta
  console.log(`\n${SEP2}`);
  console.log(` M1A Score V2 — distribución EXACTA`);
  console.log(` Base total: WR ${base.toFixed(1)}%  SL ${slrA(allM1a).toFixed(1)}%  n=${nA(allM1a)}`);
  console.log(` Baseline productivo (lupaV3≥7): WR ${wrA(baselineProd).toFixed(1)}%  n=${nA(baselineProd)}`);
  console.log(`${SEP2}`);
  console.log(` score │    n  │   WR    SL   │  delta vs base  │ % del total`);
  console.log(SEP);

  for (let i = 0; i < SLOTS; i++) {
    const sc  = i - OFFSET;
    const acc = byScore[i];
    if (nA(acc) === 0) continue;
    const wr  = wrA(acc);
    const d   = wr - base;
    const mk  = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    const pct = (nA(acc) / nA(allM1a) * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(parseFloat(pct) / 2));
    console.log(
      `  ${String(sc).padStart(3)}  │ ${String(nA(acc)).padStart(5)} │` +
      `  ${wr.toFixed(1)}%  ${slrA(acc).toFixed(1)}%  │` +
      `  ${(d >= 0 ? '+' : '')}${d.toFixed(1)}pp${mk}          │` +
      ` ${pct.padStart(5)}%  ${bar}`
    );
  }

  // Sección B — acumulados ≥X
  console.log(`\n${SEP2}`);
  console.log(` M1A Score V2 — ACUMULADO ≥ X`);
  console.log(`${SEP2}`);
  console.log(` gate ≥ │    n  │   WR    SL   │  delta vs base  │  delta vs prod  │ cobertura`);
  console.log(SEP);

  const prodWr = wrA(baselineProd);
  for (let th = SLOTS - 1 - OFFSET; th >= -OFFSET; th--) {
    const cum = mkAcc();
    for (let i = Math.max(0, th + OFFSET); i < SLOTS; i++) {
      cum.tp += byScore[i].tp; cum.sl += byScore[i].sl; cum.open += byScore[i].open;
    }
    if (nA(cum) === 0) continue;
    if (nA(cum) < 20 && th > 5) continue; // omitir extremos con pocos datos
    const wr  = wrA(cum);
    const d1  = wr - base;
    const d2  = wr - prodWr;
    const mk1 = Math.abs(d1) >= 5 ? ' ◄' : Math.abs(d1) >= 3 ? ' ·' : '  ';
    const mk2 = Math.abs(d2) >= 5 ? ' ◄' : Math.abs(d2) >= 3 ? ' ·' : '  ';
    const cov = (nA(cum) / nA(allM1a) * 100).toFixed(1);
    console.log(
      `  ≥ ${String(th).padStart(3)} │ ${String(nA(cum)).padStart(5)} │` +
      `  ${wr.toFixed(1)}%  ${slrA(cum).toFixed(1)}%  │` +
      `  ${(d1 >= 0 ? '+' : '')}${d1.toFixed(1)}pp${mk1}         │` +
      `  ${(d2 >= 0 ? '+' : '')}${d2.toFixed(1)}pp${mk2}         │` +
      `  ${cov}%`
    );
  }

  console.log(`\n  ◄ delta ≥5pp  · delta ≥3pp`);
  console.log(`  prod = lupaV3≥7 (WR ${prodWr.toFixed(1)}%, n=${nA(baselineProd)})\n`);
}

main().catch(console.error);
