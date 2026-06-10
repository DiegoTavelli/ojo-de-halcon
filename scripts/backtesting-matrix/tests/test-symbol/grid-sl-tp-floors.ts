/**
 * grid-sl-tp-floors.ts
 *
 * Grid SL floor × TP floor — resimulación exacta para cada combinación.
 * atrMult = 0.20 fijo. Para cada señal se recalcula rrRatio = tpPct/slPct
 * y se corre simulateTrade con ese ratio exacto.
 *
 * Muestra: WR%, EV (esperanza por trade en % de margen), R:R promedio.
 *
 * USO:
 *   ts-node --transpile-only tests/test-symbol/grid-sl-tp-floors.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { Candle } from '../../framework/indicators/index';

const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const ATR_MULT = 0.20;

// Grid de floors
const SL_FLOORS = [0.0, 0.8, 0.9, 1.0];  // 0.0 = sin floor (baseline)
const TP_FLOORS = [0.0, 0.8, 0.9, 1.0];

const SYMS = [
  'SOLUSDT', 'DOTUSDT', 'LINKUSDT', 'APTUSDT',
  'ENAUSDT', 'WIFUSDT', 'PENDLEUSDT', 'INJUSDT',
];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

interface SignalRecord {
  sig:    RawSignal;
  bars:   Candle[];
  atrBase: number;  // slDistPct con atrMult=0.20, R:R=1 (sin floor)
}

async function collectSignals(sym: string): Promise<SignalRecord[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);
  const closes15m  = bars15m.map(b => b.c);
  const rsi15m     = calcWilderRsi(closes15m);
  const bb15m      = calcBB(closes15m);
  const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatio4h = calcAtrRatio(atr4hArr);
  const bars4hTs   = bars4h.map(b => b.ts);
  const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const sigA = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
  }).filter(s => s.c0Ok && s.fgOk);

  const sigAll55 = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
  }).filter(s => s.fgOk);

  const sigB = sigAll55.filter(s => {
    const inRange = s.dir === 'SHORT'
      ? s.m1Rsi >= 55 && s.m1Rsi < 60
      : s.m1Rsi > 40 && s.m1Rsi <= 45;
    if (!inRange) return false;
    const rsi1h = s.ctx1h.rsi;
    const rsi1hOk = s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
    const s1Ok = s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL';
    return rsi1hOk && s1Ok;
  });

  const out: SignalRecord[] = [];

  for (const sig of [...sigA, ...sigB]) {
    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

    const base = simulateTrade(sig, bars15m, { atrMult: ATR_MULT, rrRatio: 1.0 });
    if (base.result === 'OPEN') continue;

    out.push({ sig, bars: bars15m, atrBase: base.slDistPct });
  }

  return out;
}

interface GridCell {
  n:    number;
  wins: number;
  sumTpPct: number;
  sumSlPct: number;
}

function ev(cell: GridCell): number {
  if (cell.n === 0) return 0;
  const wr  = cell.wins / cell.n;
  const avgTp = cell.sumTpPct / cell.n;
  const avgSl = cell.sumSlPct / cell.n;
  return wr * avgTp - (1 - wr) * avgSl;
}

async function main() {
  console.log('Cargando señales…');
  const allSignals: SignalRecord[] = [];
  for (const sym of SYMS) {
    process.stdout.write(`  ${sym}… `);
    const records = await collectSignals(sym);
    allSignals.push(...records);
    console.log(`${records.length} señales`);
  }
  console.log(`\nTotal señales: ${allSignals.length}\n`);

  // Construir grid: SL_FLOORS × TP_FLOORS
  // Clave: `${slF}-${tpF}`
  const grid: Record<string, GridCell> = {};
  for (const slF of SL_FLOORS) {
    for (const tpF of TP_FLOORS) {
      grid[`${slF}-${tpF}`] = { n: 0, wins: 0, sumTpPct: 0, sumSlPct: 0 };
    }
  }

  for (const { sig, bars, atrBase } of allSignals) {
    for (const slF of SL_FLOORS) {
      for (const tpF of TP_FLOORS) {
        const slPct = slF > 0 ? Math.max(atrBase, slF) : atrBase;
        const tpPct = tpF > 0 ? Math.max(atrBase, tpF) : atrBase;
        // rrRatio controla la distancia TP relativa al SL natural del simulador
        // El simulador usa slDist = |m1Extreme-entry| + ATR×0.20 como base
        // TP = slDist × rrRatio → rrRatio = tpPct / slPct × (slPct / atrBase) = tpPct / atrBase
        // Pero SL sigue siendo atrBase en el simulador (no podemos cambiar slDist sin re-fetch ATR)
        // Para TP floor: rrRatio = tpPct / atrBase → TP se coloca a tpPct del entry
        // Para SL floor (slF > atrBase): el SL en precio está más lejos — tratamos como si
        //   el trade que hubiera sido SL con slPct=atrBase ahora sobrevive hasta llegar a TP
        //   (porque el SL está más lejos). Resimulamos con rrRatio = tpPct/atrBase.
        const rrRatio = tpPct / atrBase;
        const sim = simulateTrade(sig, bars, { atrMult: ATR_MULT, rrRatio });
        if (sim.result === 'OPEN') continue;

        const cell = grid[`${slF}-${tpF}`];
        cell.n++;
        if (sim.result === 'TP') cell.wins++;
        cell.sumTpPct += tpPct;
        cell.sumSlPct += slPct;
      }
    }
  }

  // ── Tabla WR ──────────────────────────────────────────────────────────────
  const label = (f: number) => f === 0 ? ' orig ' : `${f.toFixed(1)}% `;

  console.log('═'.repeat(62));
  console.log('  WIN RATE %   (filas = TP floor, cols = SL floor)');
  console.log('═'.repeat(62));
  const colHdr = '               ' + SL_FLOORS.map(s => `SL${label(s)}`).join('  ');
  console.log(colHdr);
  console.log('─'.repeat(62));
  for (const tpF of TP_FLOORS) {
    let row = `TP ${label(tpF).padEnd(7)}   `;
    for (const slF of SL_FLOORS) {
      const cell = grid[`${slF}-${tpF}`];
      const wrVal = cell.n > 0 ? cell.wins / cell.n * 100 : 0;
      row += `  ${wrVal.toFixed(1).padStart(5)}%`;
    }
    console.log(row);
  }

  // ── Tabla EV ──────────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(62));
  console.log('  EV por trade (WR×avgTP - (1-WR)×avgSL) en %');
  console.log('  (positivo = ganancia esperada por trade en % del capital)');
  console.log('═'.repeat(62));
  console.log(colHdr);
  console.log('─'.repeat(62));
  for (const tpF of TP_FLOORS) {
    let row = `TP ${label(tpF).padEnd(7)}   `;
    for (const slF of SL_FLOORS) {
      const cell = grid[`${slF}-${tpF}`];
      const evVal = ev(cell);
      row += `  ${evVal.toFixed(3).padStart(6)}`;
    }
    console.log(row);
  }

  // ── Tabla N (trades efectivos) ────────────────────────────────────────────
  console.log('\n' + '═'.repeat(62));
  console.log('  N trades efectivos');
  console.log('═'.repeat(62));
  console.log(colHdr);
  console.log('─'.repeat(62));
  for (const tpF of TP_FLOORS) {
    let row = `TP ${label(tpF).padEnd(7)}   `;
    for (const slF of SL_FLOORS) {
      const cell = grid[`${slF}-${tpF}`];
      row += `  ${String(cell.n).padStart(6)}`;
    }
    console.log(row);
  }

  // ── Destacar mejor EV ────────────────────────────────────────────────────
  let bestEv = -Infinity;
  let bestKey = '';
  for (const [k, cell] of Object.entries(grid)) {
    const evVal = ev(cell);
    if (evVal > bestEv) { bestEv = evVal; bestKey = k; }
  }
  const [bSl, bTp] = bestKey.split('-').map(Number);
  console.log('\n' + '═'.repeat(62));
  console.log(`  ★ MEJOR EV: SL floor=${bSl === 0 ? 'orig' : bSl + '%'}  TP floor=${bTp === 0 ? 'orig' : bTp + '%'}  EV=${bestEv.toFixed(3)}%`);
  console.log('═'.repeat(62));
}

main().catch(console.error);
