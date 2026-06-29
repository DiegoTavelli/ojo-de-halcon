/**
 * h70b — CIMA V3a: comparación gate≥3 vs gate≥4
 *
 * Mismos 16 símbolos del baseline OOS (2024-06-01 → hoy).
 * Objetivo: cuántas operaciones y WR en cada umbral de gate.
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const ATR  = 0.05; const RR = 1.2; const MAX_BARS = 96;

interface Cell { tp: number; sl: number; pnl: number; }
const mk = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });
function add(c: Cell, r: 'TP'|'SL') {
  if (r === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
}
const wr  = (c: Cell) => { const n = c.tp+c.sl; return n ? c.tp/n*100 : NaN; };
const ev  = (c: Cell) => { const n = c.tp+c.sl; return n ? c.pnl/n : NaN; };
const nn  = (c: Cell) => c.tp+c.sl;

function getPrevPeak(bars1h: Candle[], rsi1h: number[], ts: number): number | null {
  const idx = bars1h.findIndex((b, i) =>
    b.ts <= ts && (i === bars1h.length - 1 || bars1h[i + 1].ts > ts));
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

const all = mk(), s3exact = mk(), gate3 = mk(), gate4 = mk();

async function main() {
  console.log(`\nh70b — CIMA V3a gate≥3 vs gate≥4 | OOS 2024-06 → hoy | ${SYMBOLS.length} símbolos\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    const rsi1hSeries = calcWilderRsi(b1h.map((c: Candle) => c.c), 14);
    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);

    for (const sig of scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })) {
      if (sig.mechanism !== 'CIMA') continue;
      const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
      if (base.result === 'OPEN') continue;
      const res = base.result as 'TP'|'SL';

      const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
      const ev_r = evaluateCIMA(sig, prevPeak);

      add(all, res);
      if (ev_r.score === 3)  add(s3exact, res);
      if (ev_r.score >= 3)   add(gate3, res);
      if (ev_r.score >= 4)   add(gate4, res);
    }
    console.log('ok');
  }

  const SEP = '═'.repeat(72);
  const row = (label: string, c: Cell, refN?: number) => {
    const pct = refN ? ` (${(nn(c)/refN*100).toFixed(0)}% del total)` : '';
    return `  ${label.padEnd(24)}  n=${String(nn(c)).padStart(6)}${pct.padEnd(22)}  WR ${wr(c).toFixed(1)}%  EV ${ev(c).toFixed(3)}`;
  };

  console.log(`\n${SEP}`);
  console.log(` CIMA V3a — Comparación de gates`);
  console.log(` OOS 2024-06-01 → hoy | ${SYMBOLS.length} símbolos | ATR=${ATR} RR=${RR}`);
  console.log(`${SEP}`);
  console.log(row('Sin gate (total)', all));
  console.log(`  ${'─'.repeat(70)}`);
  console.log(row('gate ≥ 3  (V3a)', gate3, nn(all)));
  console.log(row('  score = 3 solo', s3exact, nn(all)));
  console.log(row('  score ≥ 4 (gate actual)', gate4, nn(all)));
  console.log(`  ${'─'.repeat(70)}`);

  // Delta entre gates
  const lostN  = nn(gate3) - nn(gate4);
  const lostWr = wr(s3exact);
  console.log(`\n  Operaciones score=3 que perdemos con gate≥4: ${lostN}  WR ${lostWr.toFixed(1)}%`);
  console.log(`  EV score=3: ${ev(s3exact).toFixed(3)} vs EV score≥4: ${ev(gate4).toFixed(3)}`);

  const totalEv3 = nn(gate3) * ev(gate3);
  const totalEv4 = nn(gate4) * ev(gate4);
  console.log(`\n  EV acumulado gate≥3: ${totalEv3.toFixed(0)} RR-units`);
  console.log(`  EV acumulado gate≥4: ${totalEv4.toFixed(0)} RR-units`);
  console.log(`  Diferencia:          ${(totalEv3 - totalEv4).toFixed(0)} RR-units dejados afuera`);
  console.log(`${SEP}\n`);
}

main().catch(console.error);
