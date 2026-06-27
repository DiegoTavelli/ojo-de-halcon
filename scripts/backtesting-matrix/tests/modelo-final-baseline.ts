/**
 * tests/modelo-final-baseline.ts
 *
 * Baseline oficial del modelo IC Matrix — 2026-06-27.
 *
 * Corre M1A y CIMA con los gates definitivos (ver framework/engine/gates.ts).
 * Sin look-forward. Sin mecanismos no validados (Cardwell, APEX-DOUBLE, CASCADE).
 *
 * Resultados esperados (validados en sesiones previas):
 *   M1A ANCHOR total:    WR ~69.7%  n~36884
 *   CIMA score V2 ≥3:   WR ~67.5%  n~17013
 *   Combinado:           WR ~69.0%  n~53897
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi }                        from '../framework/indicators';
import { evaluateM1A, evaluateCIMA }            from '../framework/engine/gates';
import type { Candle }                          from '../framework/indicators';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';
import type { Trajectory }                      from '../framework/indicators/rsi-shape/trajectory';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const SLOT_1H = 3_600_000;

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => {
  if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++;
};
const nA  = (a: Acc) => a.tp + a.sl + a.open;
const wrA = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slA = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// ── M1A ───────────────────────────────────────────────────────────────────────
const m1aAll       = mkAcc();
const m1aAncTotal  = mkAcc();
const m1aVavTotal  = mkAcc();
const m1aTiers     = { 1: mkAcc(), 2: mkAcc(), 3: mkAcc(), 4: mkAcc() } as Record<number, Acc>;
const m1aVavResc   = mkAcc();

// ── CIMA ──────────────────────────────────────────────────────────────────────
const cimaAll      = mkAcc();
const cimaGate3    = mkAcc();
const cimaGate4    = mkAcc();
const cimaGate5    = mkAcc();
const cimaBelow3   = mkAcc();

// ── Combinado ─────────────────────────────────────────────────────────────────
const combined     = mkAcc();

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

    // Shape index 1h — necesario para CIMA Score V2
    const rsi1hArr   = calcWilderRsi(b1h.map((c: Candle) => c.c), 14);
    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal: 5.0, zigzagMinBars: 2,
      overboughtThresh: 60, oversoldThresh: 40, trajectoryLookback: 20,
    });
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    for (const sig of scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })) {
      const { result } = simulateTrade(sig, b15m);

      // Shape 1h para CIMA
      const slot1h  = Math.floor(b15m[sig.m1Idx].ts / SLOT_1H) * SLOT_1H;
      const idx1h   = ts1hToIdx.get(slot1h) ?? -1;
      const shape1h = (idx1h >= 20 ? shapeIdx1h(idx1h).shape : 'UNDEFINED') as ShapeType;
      const traj1h  = (idx1h >= 20 ? shapeIdx1h(idx1h).trajectory : 'NEUTRAL') as Trajectory;

      if (sig.mechanism === 'M1A') {
        addR(m1aAll, result);
        const ev = evaluateM1A(sig);

        if (ev.anchorFired) addR(m1aAncTotal, result);
        else                addR(m1aVavTotal, result);

        if (!ev.gate) continue;

        if (ev.tier === 'VAV_RESCUE') {
          addR(m1aVavResc, result);
        } else {
          addR(m1aTiers[ev.tier as number], result);
          addR(combined, result);
        }
      }

      if (sig.mechanism === 'CIMA') {
        addR(cimaAll, result);
        const ev = evaluateCIMA(sig, {
          shape1h, traj1h,
          shape15m: 'UNDEFINED' as ShapeType,
          traj15m:  'NEUTRAL'   as Trajectory,
          ci1h: NaN,
        });

        if (ev.score >= 5) addR(cimaGate5, result);
        if (ev.score >= 4) addR(cimaGate4, result);
        if (ev.gate)  { addR(cimaGate3, result); addR(combined, result); }
        else            addR(cimaBelow3, result);
      }
    }
    console.log('ok');
  }

  // ─── Output ─────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(70);
  const SEP2 = '═'.repeat(70);

  const row = (label: string, acc: Acc, ref?: number) => {
    if (nA(acc) < 20) return `  ${label.padEnd(34)}  n=${String(nA(acc)).padStart(6)}  (insuf.)`;
    const wr = wrA(acc);
    const d  = ref !== undefined ? wr - ref : NaN;
    const ds = isNaN(d) ? '' : ` (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp)`;
    const mk = isNaN(d) ? '' : d >= 10 ? ' ◄◄' : d >= 5 ? ' ◄ ' : d >= 3 ? ' ·  ' : '    ';
    return `  ${label.padEnd(34)}  n=${String(nA(acc)).padStart(6)}  WR ${wr.toFixed(1)}%  SL ${slA(acc).toFixed(1)}%${ds}${mk}`;
  };

  const bM  = wrA(m1aAll);
  const bC  = wrA(cimaAll);

  console.log(`\n${SEP2}`);
  console.log(` IC MATRIX — BASELINE OFICIAL 2026-06-27`);
  console.log(` OOS 2024-06-01 → hoy | 16 símbolos | sin look-forward`);
  console.log(`${SEP2}`);

  console.log(`\n── M1A ──────────────────────────────────────────────────────────`);
  console.log(SEP);
  console.log(row('Total (sin gate)',              m1aAll));
  console.log(row('ANCHOR total',                  m1aAncTotal,  bM));
  console.log(row('VAV total (descartado)',        m1aVavTotal,  bM));
  console.log(SEP);
  console.log(`  — Tiers productivos (ANCHOR) —`);
  console.log(row('Tier 1  ANCHOR + rsi1h≤45',    m1aTiers[1],  bM));
  console.log(row('Tier 2  ANCHOR + rsi1h 45-50', m1aTiers[2],  bM));
  console.log(row('Tier 3  ANCHOR + rsi1h 50-55', m1aTiers[3],  bM));
  console.log(row('Tier 4  ANCHOR + rsi1h >55',   m1aTiers[4],  bM));
  console.log(row('VAV rescate (rsi1h≤40)',        m1aVavResc,   bM));

  console.log(`\n── CIMA ─────────────────────────────────────────────────────────`);
  console.log(SEP);
  console.log(row('Total (sin gate)',              cimaAll));
  console.log(row('Score V2 ≥ 3  (gate base)',    cimaGate3,    bC));
  console.log(row('Score V2 ≥ 4  (gate premium)', cimaGate4,    bC));
  console.log(row('Score V2 ≥ 5  (gate top)',     cimaGate5,    bC));
  console.log(row('Score V2 < 3  (descartadas)',  cimaBelow3,   bC));

  console.log(`\n${SEP2}`);
  console.log(` COMBINADO FINAL  M1A(ANCHOR Tier1-4) + CIMA(score≥3)`);
  console.log(`${SEP2}`);
  console.log(row('Modelo final',                 combined));
  const ancN = nA(m1aTiers[1])+nA(m1aTiers[2])+nA(m1aTiers[3])+nA(m1aTiers[4]);
  const ancTP= m1aTiers[1].tp+m1aTiers[2].tp+m1aTiers[3].tp+m1aTiers[4].tp;
  console.log(`\n  M1A (Tier 1-4):    n=${ancN}   WR ${(ancTP/ancN*100).toFixed(1)}%`);
  console.log(`  CIMA (score≥3):    n=${nA(cimaGate3)}  WR ${wrA(cimaGate3).toFixed(1)}%`);
  console.log(`  Total combinado:   n=${nA(combined)}  WR ${wrA(combined).toFixed(1)}%`);
  console.log(`\n ◄◄ +10pp  ◄ +5pp  · +3pp  (delta vs total sin gate del mecanismo)\n`);
}

main().catch(console.error);
