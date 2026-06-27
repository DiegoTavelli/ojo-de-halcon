/**
 * tests/apex-zone-lupa-validation.ts
 *
 * Valida los nuevos scores APEX_LUPA y ZONE_LUPA contra el baseline.
 * 16 símbolos, OOS 2024-06-01 → hoy.
 *
 * Muestra para cada threshold:
 *   WR | SL% | n | cobertura vs baseline
 *
 * Usa buildShapeIndex() para precomputar shapes UNA VEZ por símbolo/timeframe.
 * Cada señal hace lookup O(k) en vez de O(n) → test en ~2min total.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { computeApexLupa, computeZoneLupa }     from '../framework/engine/apex-zone-lupa';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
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
const SLOT_1H = 3_600_000;

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r==='TP') a.tp++; else if (r==='SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

// Acumuladores por score (0..17 para APEX, 0..8 para ZONE)
const MAX_SCORE = 18;
const apexByScore: Acc[] = Array.from({ length: MAX_SCORE }, mkAcc);
const zoneByScore: Acc[] = Array.from({ length: MAX_SCORE }, mkAcc);
const apexAll = mkAcc();
const zoneAll = mkAcc();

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

    // Arrays para feature extractor
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) =>
      map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    // ── Precomputar shapes UNA VEZ — O(n) zigzag ─────────────────────────
    const closes1h = b1h.map((c: Candle) => c.c);
    const rsi1hArr = calcWilderRsi(closes1h, 14);

    const shapeIdx15m = buildShapeIndex(rsi15m, {
      zigzagMinReversal: 4.0,
      zigzagMinBars:     3,
      overboughtThresh:  65,
      oversoldThresh:    35,
      trajectoryLookback: 25,
    });

    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal: 5.0,   // threshold mayor en 1h
      zigzagMinBars:     2,
      overboughtThresh:  60,
      oversoldThresh:    40,
      trajectoryLookback: 20,
    });

    // Mapa ts → índice en b1h
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    // ── Loop de señales ───────────────────────────────────────────────────
    for (const sig of sigs) {
      const m1Idx = (sig as any).m1Idx as number;
      if (m1Idx === undefined || m1Idx < 20) continue;

      const dir    = sig.dir;
      const ctx1h  = sig.ctx1h as any;
      const rsi1h  = ctx1h?.rsi ?? 50;
      const ci1h   = ctx1h?.ci  ?? NaN;

      // Shape 15m: lookup O(k)
      const s15 = shapeIdx15m(m1Idx);

      // Shape 1h: lookup O(k) en el bar 1h correspondiente
      const ts15m   = b15m[m1Idx].ts;
      const slot1h  = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
      const idx1h   = ts1hToIdx.get(slot1h) ?? -1;
      const s1h     = idx1h >= 20 ? shapeIdx1h(idx1h) : { shape: 'UNDEFINED' as const, trajectory: 'NEUTRAL' as const, pivotCount: 0 };

      const shapeCtx = {
        shape15m: s15.shape,
        traj15m:  s15.trajectory,
        shape1h:  s1h.shape,
        traj1h:   s1h.trajectory,
        ci1h,
      };

      const result = simulateTrade(sig, b15m).result;

      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (!ft) continue;

        const apexResult = computeApexLupa(ft, shapeCtx, dir);
        const sc = Math.min(apexResult.score, MAX_SCORE - 1);
        if (sc >= 0) addR(apexByScore[sc], result);
        addR(apexAll, result);

      } else if (sig.mechanism === 'CIMA') {
        const effectiveDrop = (sig as any).effectiveDrop ?? 0;
        const zoneResult = computeZoneLupa(rsi1h, effectiveDrop, dir, shapeCtx);
        const sc = Math.min(zoneResult.score, MAX_SCORE - 1);
        if (sc >= 0) addR(zoneByScore[sc], result);
        addR(zoneAll, result);
      }
    }
    console.log('ok');
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  const SEP = '═'.repeat(72);
  const fmtA = (a: Acc, base: number, showDelta = true) => {
    if (nA(a) < 20) return `   ─    (n=${String(nA(a)).padStart(4)})`;
    const wr = wrA(a);
    const d  = wr - base;
    const dl = showDelta ? ((d>=0?'+':'')+d.toFixed(1)+'pp'+(Math.abs(d)>=5?' ◄':Math.abs(d)>=3?' ·':'  ')) : '';
    return `WR ${wr.toFixed(1)}%  SL ${(a.sl/nA(a)*100).toFixed(1)}%  n=${String(nA(a)).padStart(5)}  ${dl}`;
  };

  for (const [name, byScore, all] of [
    ['APEX (ex-M1A)', apexByScore, apexAll],
    ['ZONE (ex-CIMA)', zoneByScore, zoneAll],
  ] as const) {
    const base = wrA(all as Acc);
    console.log(`\n${SEP}`);
    console.log(` ${name} — sin filtro: ${fmtA(all as Acc, base, false)}`);
    console.log(SEP);
    console.log(' Score  │ Distribución ese score         │ Acumulado score ≥ N');
    console.log('────────┼────────────────────────────────┼─────────────────────────────────────');

    for (let th = 0; th <= 14; th++) {
      const exact = (byScore as Acc[])[th];
      // Acumulado: score ≥ th
      const cumAcc = mkAcc();
      for (let s = th; s < MAX_SCORE; s++) {
        const a = (byScore as Acc[])[s];
        cumAcc.tp += a.tp; cumAcc.sl += a.sl; cumAcc.open += a.open;
      }
      const cov = nA(all as Acc) > 0 ? (nA(cumAcc) / nA(all as Acc) * 100).toFixed(0) : '0';
      console.log(
        ` ≥ ${String(th).padStart(2)}   │ ${fmtA(exact, base)}   │ ${fmtA(cumAcc, base)}  cov=${cov}%`
      );
    }
  }

  console.log(`\n${SEP}`);
  console.log(' ◄ delta ≥5pp vs sin filtro  · delta ≥3pp');
  console.log('');
}

main().catch(console.error);
