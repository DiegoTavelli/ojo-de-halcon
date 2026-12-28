/**
 * tests/test-profit/h23-m2-filtered.ts
 *
 * M2 detector con filtros de producción + sensibilidad al lookback.
 *
 * FILTROS AGREGADOS vs h22:
 *   - S1=BEAR obligatorio (vs NEUTRAL permitido en h22)
 *   - FreshGate activo
 *   - Distancia mínima M1→M2: ≥5 velas 15m (evita que sean el mismo movimiento)
 *   - Solo el M1 MÁS RECIENTE del lookback cuenta (no el más alto histórico)
 *     → el drop se mide contra el M1 inmediatamente anterior, no contra cualquiera
 *
 * LOOKBACKS A COMPARAR:
 *   L16 = 16 velas (4h — 1 ventana 4h completa)
 *   L24 = 24 velas (6h — 1.5 ventanas)
 *   L40 = 40 velas (10h — baseline h22)
 *
 * Hipótesis: lookback más corto = M2 más fresco = mejor WR.
 * Con 16 velas el M2 está en el mismo impulso que el M1.
 * Con 40 velas podemos estar capturando M2 de un impulso completamente distinto.
 *
 * Score M2 (igual a h22 — no se toca para comparar):
 *   caída M1→M2: ≥15pp→3  ≥10pp→2  ≥5pp→1
 *   RSI M2:      ≤55→2    ≤60→1
 *   RSI 1h:      ≤50→2    ≤55→1
 *   multi-M1:    ≥2→1
 *   Max = 8
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h23-m2-filtered.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

const SCANNER_WARMUP   = 40;
const M1_THRESHOLD     = 60;
const M2_RSI_MIN       = 50;
const M2_RSI_MAX       = 65;
const MIN_DIST_M1_M2   = 5;    // mínimo de velas entre M1 y M2
const ATR_MULT         = 0.20;
const SL_FLOOR         = 0.5;

const LOOKBACKS        = [16, 24, 40];
const SCORE_THRESHOLDS = [3, 4, 5, 6];

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Score M2 (igual a h22 para comparabilidad) ───────────────────────────────

function scoreM2(drop: number, m2Rsi: number, rsi1h: number, m1Count: number): number {
  let s = 0;
  if (drop >= 15) s += 3;
  else if (drop >= 10) s += 2;
  else if (drop >= 5)  s += 1;
  if (m2Rsi <= 55)      s += 2;
  else if (m2Rsi <= 60) s += 1;
  if (rsi1h <= 50)      s += 2;
  else if (rsi1h <= 55) s += 1;
  if (m1Count >= 2)     s += 1;
  return s;
}

// ─── Detector M2 filtrado ─────────────────────────────────────────────────────

interface M2Signal {
  ts: number;
  m2Idx: number;
  m2Rsi: number;
  m1Rsi: number;      // RSI del M1 más reciente (no el más alto)
  m1Idx: number;      // índice del M1 más reciente
  m1Count: number;
  drop: number;
  rsi1h: number;
  score: number;
  ctx4h: any;
  ctx1h: any;
  fgOk: boolean;
  hInWindow: number;
}

function detectM2(
  bars15m: Candle[],
  map4h: Map<number, any>,
  map1h: Map<number, any>,
  rsi15m: number[],
  lookback: number,
): M2Signal[] {
  const results: M2Signal[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + lookback + 1; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // Pico local en rango M2
    if (!(rNow > rPrev && rNow > rNext)) continue;
    if (rNow < M2_RSI_MIN || rNow >= M2_RSI_MAX) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // S1=BEAR obligatorio
    if (ctx4h.s1 !== 'BEAR') continue;

    // FreshGate obligatorio
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;

    // Buscar M1s en el lookback — tomar el MÁS RECIENTE con distancia mínima
    let recentM1Rsi  = 0;
    let recentM1Idx  = -1;
    let m1Count      = 0;
    const start = Math.max(0, i - lookback);
    for (let j = start + 1; j < i - MIN_DIST_M1_M2; j++) {
      const r  = rsi15m[j];
      const rp = rsi15m[j - 1];
      const rn = rsi15m[j + 1];
      if (isNaN(r) || isNaN(rp) || isNaN(rn)) continue;
      if (r >= M1_THRESHOLD && r > rp && r > rn) {
        m1Count++;
        if (j > recentM1Idx) {   // más reciente
          recentM1Idx = j;
          recentM1Rsi = r;
        }
      }
    }

    if (m1Count === 0) continue;

    // M2 debe ser menor que el M1 más reciente (failure swing real)
    if (rNow >= recentM1Rsi) continue;

    const drop  = recentM1Rsi - rNow;
    const score = scoreM2(drop, rNow, ctx1h.rsi, m1Count);
    const hInWindow = hourIn4hWindow(ts);

    results.push({
      ts, m2Idx: i, m2Rsi: rNow,
      m1Rsi: recentM1Rsi, m1Idx: recentM1Idx,
      m1Count, drop, rsi1h: ctx1h.rsi, score,
      ctx4h, ctx1h,
      fgOk: true,   // ya filtrado arriba
      hInWindow,
    });
  }

  return results;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number; sumDrop: number;
}

const mkB = (): Bucket => ({ n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0, sumPnl: 0, sumDrop: 0 });

function addB(b: Bucket, win: boolean, slPct: number, isOos: boolean, drop: number) {
  b.n++; if (win) b.wins++;
  b.sumPnl  += win ? slPct : -slPct;
  b.sumDrop += drop;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function avgDrop(b: Bucket) { return b.n  > 0 ? b.sumDrop / b.n         : 0; }
function stab(b: Bucket)  {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(95));
  console.log(' H23 — M2 Detector filtrado: S1=BEAR + FreshGate + dist≥5 + M1 más reciente');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log(' Lookbacks: L16 (4h) | L24 (6h) | L40 (10h)');
  console.log('═'.repeat(95) + '\n');

  // buckets[lookback][scoreThreshold]
  const buckets: Record<number, Record<number, Bucket>> = {};
  for (const lb of LOOKBACKS) {
    buckets[lb] = {};
    for (const t of SCORE_THRESHOLDS) buckets[lb][t] = mkB();
  }

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const rsi15m = calcWilderRsi(bars15m.map(b => b.c));

    const symCounts: string[] = [];

    for (const lb of LOOKBACKS) {
      const signals = detectM2(bars15m, map4h, map1h, rsi15m, lb);
      let count = 0;

      for (const sig of signals) {
        const rawSig = {
          ts: sig.ts, dir: 'SHORT' as const, m1Idx: sig.m2Idx,
          m1Bar: bars15m[sig.m2Idx], m1Rsi: sig.m2Rsi,
          ctx4h: sig.ctx4h, ctx1h: sig.ctx1h,
          c0Ok: true, h3Ok: sig.hInWindow < 3, rsiStrong: false,
          fgOk: true, hInWindow: sig.hInWindow,
          peakCount: sig.m1Count, score: sig.score,
        };

        const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
        if (sim.result === 'OPEN') continue;

        const win   = sim.result === 'TP';
        const slPct = Math.max(sim.slDistPct, SL_FLOOR);
        const isOos = sig.ts >= FROM_OOS;

        for (const t of SCORE_THRESHOLDS) {
          if (sig.score >= t) {
            addB(buckets[lb][t], win, slPct, isOos, sig.drop);
            if (t === SCORE_THRESHOLDS[0]) count++;
          }
        }
      }
      symCounts.push(`L${lb}:${count}`);
    }

    console.log(symCounts.join('  '));
  }

  // ─── TABLAS POR LOOKBACK ──────────────────────────────────────────────────────

  for (const lb of LOOKBACKS) {
    const label = lb === 16 ? '4h' : lb === 24 ? '6h' : '10h';
    console.log('\n' + '═'.repeat(85));
    console.log(` LOOKBACK L${lb} (${label})`);
    console.log('═'.repeat(85));
    console.log(
      ' Score≥ │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ AvgDrop'
    );
    console.log('─'.repeat(85));

    for (const t of SCORE_THRESHOLDS) {
      const b = buckets[lb][t];
      console.log(
        `    ≥${t}  │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
        ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}   │` +
        ` ${evPct(b).toFixed(2).padStart(5)} │ ${avgDrop(b).toFixed(1).padStart(5)}pp`
      );
    }
    console.log('─'.repeat(85));
  }

  // ─── COMPARATIVA DIRECTA ──────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(85));
  console.log(' COMPARATIVA — score≥5 (el más informativo) por lookback');
  console.log('─'.repeat(85));
  console.log(' Lookback │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ AvgDrop');
  console.log('─'.repeat(85));
  for (const lb of LOOKBACKS) {
    const label = lb === 16 ? '4h ' : lb === 24 ? '6h ' : '10h';
    const b = buckets[lb][5];
    console.log(
      `  L${lb} ${label} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}   │` +
      ` ${evPct(b).toFixed(2).padStart(5)} │ ${avgDrop(b).toFixed(1).padStart(5)}pp`
    );
  }
  console.log('─'.repeat(85));

  console.log('\n REFERENCIA baseline M1 (Mec A+B):  N=419  WR=82.6%  OOS=81.1%  EV=0.62%');
  console.log(' Referencia h22 sin filtros (≥5):   N=75512  WR=72.1%  OOS=72.5%  EV=0.36%');
  console.log('\n Si WR M2 filtrado ≥ 76% estable → vale calibrar threshold productivo.');
  console.log(' Si WR no mejora respecto a h22 → los filtros no ayudan, revisar scoring.');
  console.log('═'.repeat(85) + '\n');
}

run().catch(console.error);
