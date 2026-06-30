/**
 * h72 — Filtro "drop from high": ¿cuánto ya cayó el precio antes de entrar?
 *
 * Hipótesis: una señal CIMA SHORT cuando el precio ya cayó 20%+ desde el
 * máximo reciente tiene peor WR que cuando cayó <10%. El modelo actual no
 * captura este contexto — solo ve RSI, no "dónde estamos en el rango".
 *
 * Métricas calculadas en el momento de cada señal (entry bar):
 *   dropFromHigh   = (entry - windowHigh) / windowHigh × 100  (negativo = cayó)
 *   rangePosition  = (entry - windowLow) / (windowHigh - windowLow)
 *                    0.0 = en el mínimo del rango | 1.0 = en el máximo
 *
 * Ventanas testeadas (en velas 4h):
 *   7d  = 42 velas  |  14d = 84  |  21d = 126  |  30d = 168
 *
 * Bucketing por dropFromHigh:
 *   A) 0-5%   caída reciente      (entrada cerca del high — señal temprana)
 *   B) 5-10%  caída moderada
 *   C) 10-15% caída significativa
 *   D) 15-20% caída alta
 *   E) 20%+   caída extendida     (caso BNB/SOL del 28-jun — ya muy abajo)
 *
 * Símbolo: SOLUSDT — más historia OOS disponible.
 * Período: OOS 2024-06-01 → 2025-12-31 (no usado para diseñar el modelo).
 * Config:  ATR=0.05 RR=1.2 MAX_BARS=96 | CIMA gate≥3.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h72-drop-from-high-filter.ts
 */

import { fetchCandles }            from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }             from '../../framework/engine/signal-scanner';
import { simulateTrade }           from '../../framework/engine/trade-simulator';
import { evaluateCIMA }            from '../../framework/engine/gates';
import { calcWilderRsi }           from '../../framework/indicators/index';
import { computeRsiShapeContext }  from '../../framework/indicators/rsi-shape';
import type { Candle }             from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL   = 'SOLUSDT';
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;
const FETCH_FROM = OOS_FROM - CTX;

const ATR      = 0.05;
const RR       = 1.2;
const MAX_BARS = 96;

// Ventanas en velas 4h
const WINDOWS = [
  { label: '7d',  bars: 42  },
  { label: '14d', bars: 84  },
  { label: '21d', bars: 126 },
  { label: '30d', bars: 168 },
];

// Buckets de dropFromHigh (en % absoluto, SHORT → precio bajó)
const BUCKETS = [
  { label: '0–5%',   min: 0,  max: 5  },
  { label: '5–10%',  min: 5,  max: 10 },
  { label: '10–15%', min: 10, max: 15 },
  { label: '15–20%', min: 15, max: 20 },
  { label: '20%+',   min: 20, max: 999 },
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });
function add(c: Cell, r: 'TP' | 'SL') {
  if (r === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
}
function wr(c: Cell)  { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; }
function ev(c: Cell)  { const n = c.tp + c.sl; return n ? c.pnl / n : NaN; }
function nn(c: Cell)  { return c.tp + c.sl; }

// ─── Helper: prevPeakRsi1h ────────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

// ─── Helper: high/low de ventana 4h ──────────────────────────────────────────

function windowHighLow(
  bars4h:   Candle[],
  sigTs:    number,
  nBars:    number,
): { high: number; low: number } {
  // Encontrar la vela 4h más reciente en o antes de sigTs
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const startIdx = Math.max(0, endIdx - nBars + 1);
  const slice = bars4h.slice(startIdx, endIdx + 1);
  const high = Math.max(...slice.map(b => b.h));
  const low  = Math.min(...slice.map(b => b.l));
  return { high, low };
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

// grid[wi][bi] — TypeScript necesita el tipo explícito
type Grid = Array<Array<Cell>>;
const grid: Grid = WINDOWS.map(() => BUCKETS.map(() => mkCell()));
// Total CIMA OOS (sin filtro, para referencia)
const total = mkCell();

// También guardamos datos por señal para distribución
interface SigData {
  score:    number;
  drops:    number[];   // dropFromHigh por cada ventana
  ranges:   number[];   // rangePosition por cada ventana
  result:   'TP' | 'SL';
}
const sigDataArr: SigData[] = [];

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh72 — Drop from High Filter | ${SYMBOL} OOS 2024-H2→2025`);
  console.log(`  ATR=${ATR} RR=${RR} | CIMA gate≥3 | ventanas 7/14/21/30d\n`);
  console.log(`  Fetcheando candles...`);

  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(SYMBOL, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(SYMBOL, '4h',  FETCH_FROM, OOS_TO),
  ]);

  console.log(`  15m: ${b15m.length} | 1h: ${b1h.length} | 4h: ${b4h.length} velas`);

  const map4h      = build4hContextMap(b4h);
  const map1h      = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  const sigs = scanSignals(b15m, map4h, map1h, { from: OOS_FROM, to: OOS_TO });
  const cimaSigs = sigs.filter(s => s.mechanism === 'CIMA');

  console.log(`  Señales CIMA OOS totales: ${cimaSigs.length}\n`);

  for (const sig of cimaSigs) {
    const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
    const ev_cima  = evaluateCIMA(sig, prevPeak);
    if (!ev_cima.gate) continue;  // gate ≥3

    const sim = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (sim.result === 'OPEN') continue;
    const res = sim.result as 'TP' | 'SL';

    add(total, res);

    const entryPrice = sim.entryPrice;

    // Calcular drop/range para cada ventana
    const drops:  number[] = [];
    const ranges: number[] = [];

    for (let wi = 0; wi < WINDOWS.length; wi++) {
      const { high, low } = windowHighLow(b4h, sig.ts, WINDOWS[wi].bars);
      const dropPct  = high > 0 ? Math.abs((entryPrice - high) / high * 100) : 0;
      const rangePct = (high - low) > 0 ? (entryPrice - low) / (high - low) : 0.5;
      drops.push(dropPct);
      ranges.push(rangePct);

      // Bucket
      for (let bi = 0; bi < BUCKETS.length; bi++) {
        const b = BUCKETS[bi];
        if (dropPct >= b.min && dropPct < b.max) {
          add(grid[wi][bi], res);
          break;
        }
      }
    }

    sigDataArr.push({ score: ev_cima.score, drops, ranges, result: res });
  }

  // ─── Reporte ───────────────────────────────────────────────────────────────

  const SEP  = '─'.repeat(80);
  const SEP2 = '═'.repeat(80);

  console.log(`\n${SEP2}`);
  console.log(` h72 — RESULTADOS  |  ${SYMBOL} OOS  |  CIMA gate≥3  |  ATR=${ATR} RR=${RR}`);
  console.log(`${SEP2}`);
  console.log(`  Referencia total (sin filtro):  WR=${wr(total).toFixed(1)}%  n=${nn(total)}  EV=${ev(total).toFixed(3)}\n`);

  for (let wi = 0; wi < WINDOWS.length; wi++) {
    const w = WINDOWS[wi];
    console.log(`\n── Ventana ${w.label} (${w.bars} velas 4h) ──`);
    console.log(SEP);
    console.log(
      `  ${'Bucket'.padEnd(10)}` +
      `  ${'n'.padStart(5)}` +
      `  ${'WR%'.padStart(7)}` +
      `  ${'EV'.padStart(7)}` +
      `  ${'vs total'.padStart(9)}` +
      `  Veredicto`
    );
    console.log(`  ${'─'.repeat(60)}`);

    for (let bi = 0; bi < BUCKETS.length; bi++) {
      const c     = grid[wi][bi];
      const n     = nn(c);
      const wrC   = wr(c);
      const evC   = ev(c);
      const dWR   = n > 0 ? wrC - wr(total) : NaN;
      const dSign = isNaN(dWR) ? '   ---' : (dWR >= 0 ? '+' : '') + dWR.toFixed(1) + 'pp';
      const flag  = n === 0 ? '─' :
                    wrC >= 72 ? '✅ buena zona' :
                    wrC >= 66 ? '⚠️  degradada' :
                    '🚫 zona riesgosa';

      console.log(
        `  ${BUCKETS[bi].label.padEnd(10)}` +
        `  ${String(n).padStart(5)}` +
        `  ${isNaN(wrC) ? '  ---  ' : (wrC.toFixed(1) + '%').padStart(7)}` +
        `  ${isNaN(evC) ? '  ---  ' : evC.toFixed(3).padStart(7)}` +
        `  ${dSign.padStart(9)}` +
        `  ${flag}`
      );
    }

    // Mostrar también dónde cae el grueso de señales
    const totalW  = grid[wi].reduce((s, c) => s + nn(c), 0);
    const distrib = grid[wi].map((c, bi) =>
      `${BUCKETS[bi].label}:${totalW > 0 ? Math.round(nn(c)/totalW*100) : 0}%`
    ).join('  ');
    console.log(`\n  Distribución señales: ${distrib}`);
  }

  // Correlación drop vs resultado (resumen por ventana)
  console.log(`\n\n── Resumen: WR promedio ponderado en zona extendida (20%+) vs zona temprana (0-5%) ──`);
  console.log(SEP);
  console.log(`  ${'Ventana'.padEnd(8)}  ${'n(0-5%)'.padStart(8)}  ${'WR(0-5%)'.padStart(10)}  ${'n(20%+)'.padStart(8)}  ${'WR(20%+)'.padStart(10)}  Δ`);
  console.log(`  ${'─'.repeat(62)}`);

  for (let wi = 0; wi < WINDOWS.length; wi++) {
    const early    = grid[wi][0];  // 0-5%
    const extended = grid[wi][4];  // 20%+
    const delta    = (nn(early) > 0 && nn(extended) > 0)
      ? (wr(early) - wr(extended)).toFixed(1) + 'pp'
      : '─';
    console.log(
      `  ${WINDOWS[wi].label.padEnd(8)}` +
      `  ${String(nn(early)).padStart(8)}` +
      `  ${isNaN(wr(early)) ? '    ---   ' : (wr(early).toFixed(1)+'%').padStart(10)}` +
      `  ${String(nn(extended)).padStart(8)}` +
      `  ${isNaN(wr(extended)) ? '    ---   ' : (wr(extended).toFixed(1)+'%').padStart(10)}` +
      `  ${delta}`
    );
  }

  console.log(`\n  Hipótesis: si Δ es grande y consistente entre ventanas → el filtro agrega valor.`);
  console.log(`  Si Δ es pequeño o inconsistente → el contexto no discrimina lo suficiente.\n`);
  console.log(`${SEP2}\n`);
}

main().catch(console.error);
