/**
 * tests/modelo-final-baseline.ts
 *
 * Baseline oficial del modelo IC Matrix — V3a (junio 2026).
 *
 * Corre M1A y CIMA con los gates definitivos (framework/engine/gates.ts).
 * CIMA usa score V3a: RSI ≤45→+2 | ≤50→+1, drop≥8→+1, lower-high→+1, gate≥4.
 * Sin look-forward. Solo mecanismos productivos (FAILURE_SWING + TRIGGER_1M).
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcWilderRsi }                        from '../framework/indicators';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape';
import { evaluateM1A, evaluateCIMA }            from '../framework/engine/gates';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => {
  if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++;
};
const nA  = (a: Acc) => a.tp + a.sl + a.open;
const wrA = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slA = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// ── M1A ───────────────────────────────────────────────────────────────────────
const m1aAll      = mkAcc();
const m1aAncTotal = mkAcc();
const m1aVavTotal = mkAcc();
const m1aTiers    = { 1: mkAcc(), 2: mkAcc(), 3: mkAcc(), 4: mkAcc() } as Record<number, Acc>;
const m1aVavResc  = mkAcc();

// ── CIMA V3a ──────────────────────────────────────────────────────────────────
const cimaAll     = mkAcc();
const cimaGate4   = mkAcc();   // pasan el gate (score ≥ 4)
const cimaBelow4  = mkAcc();   // no pasan

// ── Combinado ─────────────────────────────────────────────────────────────────
const combined    = mkAcc();

// ── Helper: prevPeakRsi para CIMA V3a ─────────────────────────────────────────
function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  const idx = bars1h.findIndex((b, i) =>
    b.ts <= sigTs && (i === bars1h.length - 1 || bars1h[i + 1].ts > sigTs),
  );
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h      = build4hContextMap(b4h);
    const map1h      = build1hContextMap(b1h);
    const rsi1hSeries = calcWilderRsi(b1h.map((c: Candle) => c.c), 14);

    for (const sig of scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })) {
      const { result } = simulateTrade(sig, b15m);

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
        const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
        const ev = evaluateCIMA(sig, prevPeak);

        if (ev.gate) { addR(cimaGate4, result); addR(combined, result); }
        else           addR(cimaBelow4, result);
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
    const fl = isNaN(d) ? '' : d >= 10 ? ' ◄◄' : d >= 5 ? ' ◄' : d >= 3 ? ' ·' : '';
    return `  ${label.padEnd(34)}  n=${String(nA(acc)).padStart(6)}  WR ${wr.toFixed(1)}%  SL ${slA(acc).toFixed(1)}%${ds}${fl}`;
  };

  const m1aBase = wrA(m1aAll);
  const cimaBase = wrA(cimaAll);

  console.log(`\n${SEP2}`);
  console.log(` IC MATRIX — BASELINE OFICIAL V3a`);
  console.log(` OOS 2024-06-01 → hoy | ${SYMBOLS.length} símbolos | sin look-forward`);
  console.log(`${SEP2}\n`);

  console.log(`── M1A ${'─'.repeat(60)}`);
  console.log(SEP);
  console.log(row('Total (sin gate)',         m1aAll));
  console.log(row('ANCHOR total',             m1aAncTotal, m1aBase));
  console.log(row('VAV total (descartado)',    m1aVavTotal, m1aBase));
  console.log(SEP);
  console.log(`  — Tiers productivos (ANCHOR) —`);
  console.log(row('Tier 1  ANCHOR + rsi1h≤45',  m1aTiers[1], m1aBase));
  console.log(row('Tier 2  ANCHOR + rsi1h 45-50', m1aTiers[2], m1aBase));
  console.log(row('Tier 3  ANCHOR + rsi1h 50-55', m1aTiers[3], m1aBase));
  console.log(row('Tier 4  ANCHOR + rsi1h >55',  m1aTiers[4], m1aBase));
  console.log(row('VAV rescate (rsi1h≤40)',       m1aVavResc,  m1aBase));
  console.log();

  console.log(`── CIMA V3a (gate ≥4) ${'─'.repeat(48)}`);
  console.log(SEP);
  console.log(row('Total (sin gate)',          cimaAll));
  console.log(row('Score V3a ≥ 4  (PREMIUM)', cimaGate4,  cimaBase));
  console.log(row('Score V3a < 4  (DISCARD)', cimaBelow4, cimaBase));
  console.log();

  console.log(`${SEP2}`);
  console.log(` COMBINADO FINAL  M1A(ANCHOR Tier1-4) + CIMA(score≥4)`);
  console.log(`${SEP2}`);
  console.log(row('Modelo final', combined));
  console.log();
  console.log(`  M1A (Tier 1-4):    n=${nA(m1aTiers[1])+nA(m1aTiers[2])+nA(m1aTiers[3])+nA(m1aTiers[4])}   WR ${wrA({ tp: m1aTiers[1].tp+m1aTiers[2].tp+m1aTiers[3].tp+m1aTiers[4].tp, sl: m1aTiers[1].sl+m1aTiers[2].sl+m1aTiers[3].sl+m1aTiers[4].sl, open: 0 }).toFixed(1)}%`);
  console.log(`  CIMA (score≥4):    n=${nA(cimaGate4)}  WR ${wrA(cimaGate4).toFixed(1)}%`);
  console.log(`  Total combinado:   n=${nA(combined)} WR ${wrA(combined).toFixed(1)}%`);
  console.log();
  console.log(` ◄◄ +10pp  ◄ +5pp  · +3pp  (delta vs total sin gate del mecanismo)`);
}

main().catch(console.error);
