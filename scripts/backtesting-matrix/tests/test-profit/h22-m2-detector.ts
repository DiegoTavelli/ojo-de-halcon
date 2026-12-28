/**
 * tests/test-profit/h22-m2-detector.ts
 *
 * Detector M2 con Lupa propia — failure swing confirmado por contexto lookback.
 *
 * CONCEPTO:
 *   M1 = pico RSI alto (≥60) — el sistema lo detecta en tiempo real
 *   M2 = pico RSI más bajo que M1 — confirma el failure swing
 *
 *   Hoy el sistema solo detecta M2 si tenía una ventana activa de M1.
 *   Si el M1 ocurrió pero no fue capturado (sistema inactivo, o M1 no pasó filtros),
 *   el M2 queda invisible aunque el patrón sea válido.
 *
 *   Este test identifica M2 por CONTEXTO LOOKBACK:
 *     1. RSI actual = pico local en [50, 65)
 *     2. En las últimas LOOKBACK_M1 velas hay ≥1 pico RSI ≥ M1_THRESHOLD
 *     3. RSI actual < RSI del pico previo mayor (es efectivamente más bajo)
 *     → Eso es un M2 por contexto, no por ventana activa
 *
 * LUPA M2 — score propio (0-8):
 *   Factor 1 — Caída M1→M2 (cuanto más cayó el RSI, más fuerte la confirmación):
 *     ≥15pp  → 3 pts
 *     ≥10pp  → 2 pts
 *     ≥5pp   → 1 pt
 *   Factor 2 — RSI del M2 (más bajo = más agotado):
 *     ≤55    → 2 pts
 *     ≤60    → 1 pt
 *   Factor 3 — Contexto 1h (rsi1h bajo confirma tendencia):
 *     rsi1h ≤ 50  → 2 pts
 *     rsi1h ≤ 55  → 1 pt
 *   Factor 4 — Cantidad de M1s en lookback (más picos = patrón más establecido):
 *     ≥2 picos M1 → 1 pt
 *
 *   Max score = 8. Empezamos laxo (≥2) y vemos distribución.
 *
 * TABLA DE RESULTADOS:
 *   WR y EV por score mínimo (2, 3, 4, 5, 6) — IS y OOS separados
 *   Para encontrar el umbral óptimo sin overfitting
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h22-m2-detector.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, calcAtrRatio, freshGateOk, hourIn4hWindow } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle, ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

const SCANNER_WARMUP  = 40;
const M1_THRESHOLD    = 60;    // RSI mínimo para que algo cuente como M1 en lookback
const LOOKBACK_M1     = 40;    // velas 15m hacia atrás buscando M1s previos
const M2_RSI_MIN      = 50;    // RSI mínimo para detectar M2
const M2_RSI_MAX      = 65;    // RSI máximo para M2 (si es ≥65 sería otro M1, no M2)
const ATR_MULT        = 0.20;
const SL_FLOOR        = 0.5;

const SCORE_THRESHOLDS = [2, 3, 4, 5, 6];

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface M2Signal {
  ts: number;
  m2Idx: number;
  m2Rsi: number;
  m1Rsi: number;       // RSI del M1 previo más alto encontrado
  m1Count: number;     // cantidad de M1s en lookback
  drop: number;        // m1Rsi - m2Rsi
  rsi1h: number;
  s1: string;
  fgOk: boolean;
  hInWindow: number;
  score: number;
  // Para simulateTrade
  dir: 'SHORT';
  m1Bar: Candle;
  ctx4h: any;
  ctx1h: any;
  c0Ok: boolean;
  h3Ok: boolean;
  rsiStrong: boolean;
  peakCount: number;
  m1Idx: number;
}

// ─── Detector M2 ──────────────────────────────────────────────────────────────

function scoreM2(drop: number, m2Rsi: number, rsi1h: number, m1Count: number): number {
  let s = 0;

  // Factor 1: caída M1→M2
  if (drop >= 15) s += 3;
  else if (drop >= 10) s += 2;
  else if (drop >= 5)  s += 1;

  // Factor 2: RSI del M2 (más bajo = mejor)
  if (m2Rsi <= 55)      s += 2;
  else if (m2Rsi <= 60) s += 1;

  // Factor 3: RSI 1h (contexto tendencia)
  if (rsi1h <= 50)      s += 2;
  else if (rsi1h <= 55) s += 1;

  // Factor 4: múltiples M1s en lookback
  if (m1Count >= 2) s += 1;

  return s;
}

function detectM2Signals(
  bars15m: Candle[],
  map4h: Map<number, any>,
  map1h: Map<number, any>,
  rsi15m: number[],
): M2Signal[] {
  const results: M2Signal[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + LOOKBACK_M1 + 1; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // Debe ser pico local en rango M2
    const isPeak = rNow > rPrev && rNow > rNext;
    if (!isPeak) continue;
    if (rNow < M2_RSI_MIN || rNow >= M2_RSI_MAX) continue;

    // Buscar M1s en el lookback
    let highestM1Rsi = 0;
    let m1Count = 0;
    const start = Math.max(0, i - LOOKBACK_M1);
    for (let j = start + 1; j < i - 1; j++) {
      const r  = rsi15m[j];
      const rp = rsi15m[j - 1];
      const rn = rsi15m[j + 1];
      if (isNaN(r) || isNaN(rp) || isNaN(rn)) continue;
      if (r >= M1_THRESHOLD && r > rp && r > rn) {
        m1Count++;
        if (r > highestM1Rsi) highestM1Rsi = r;
      }
    }

    // Sin M1 previo en lookback → no es M2
    if (m1Count === 0) continue;

    // RSI actual debe ser menor que el M1 más alto (failure swing)
    if (rNow >= highestM1Rsi) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const hInWindow = hourIn4hWindow(ts);
    const fgOk      = freshGateOk(ts, map1h, 'SHORT');
    const c0Ok      = ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL';
    const drop      = highestM1Rsi - rNow;
    const score     = scoreM2(drop, rNow, ctx1h.rsi, m1Count);

    results.push({
      ts,
      m2Idx: i,
      m2Rsi: rNow,
      m1Rsi: highestM1Rsi,
      m1Count,
      drop,
      rsi1h: ctx1h.rsi,
      s1: ctx4h.s1,
      fgOk,
      hInWindow,
      score,
      dir: 'SHORT',
      m1Bar: bars15m[i],
      m1Idx: i,
      ctx4h,
      ctx1h,
      c0Ok,
      h3Ok: hInWindow < 3,
      rsiStrong: rNow >= 65,
      peakCount: m1Count,
    });
  }

  return results;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number;
  sumDrop: number;
  sumM2Rsi: number;
}

const mkB = (): Bucket => ({ n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0, sumPnl: 0, sumDrop: 0, sumM2Rsi: 0 });

function addB(b: Bucket, win: boolean, slPct: number, isOos: boolean, drop: number, m2Rsi: number) {
  b.n++;
  if (win) b.wins++;
  b.sumPnl  += win ? slPct : -slPct;
  b.sumDrop += drop;
  b.sumM2Rsi += m2Rsi;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function avgDrop(b: Bucket)  { return b.n > 0 ? b.sumDrop  / b.n : 0; }
function avgM2Rsi(b: Bucket) { return b.n > 0 ? b.sumM2Rsi / b.n : 0; }
function stab(b: Bucket) {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(90));
  console.log(' H22 — Detector M2 con Lupa propia (contexto lookback, sin ventana activa)');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log(` M2: RSI pico local [${M2_RSI_MIN}, ${M2_RSI_MAX})  |  M1 lookback: ${LOOKBACK_M1} velas 15m`);
  console.log(' Score M2: caída M1→M2 (3/2/1) + RSI M2 (2/1) + RSI 1h (2/1) + multi-M1 (1)');
  console.log('═'.repeat(90) + '\n');

  // Bucket por score threshold (laxo → estricto)
  const byScore: Record<number, Bucket> = {};
  for (const t of SCORE_THRESHOLDS) byScore[t] = mkB();

  // Distribución de scores (para ver la curva)
  const scoreDist: Record<number, number> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m);

    const signals = detectM2Signals(bars15m, map4h, map1h, rsi15m);

    // Contar scores para distribución
    for (const sig of signals) {
      scoreDist[sig.score] = (scoreDist[sig.score] ?? 0) + 1;
    }

    let counts: Record<number, number> = {};
    for (const t of SCORE_THRESHOLDS) counts[t] = 0;

    for (const sig of signals) {
      // Simular trade usando la vela M2 como punto de entrada
      const rawSig = {
        ts: sig.ts, dir: sig.dir, m1Idx: sig.m2Idx,
        m1Bar: sig.m1Bar, m1Rsi: sig.m2Rsi,
        ctx4h: sig.ctx4h, ctx1h: sig.ctx1h,
        c0Ok: sig.c0Ok, h3Ok: sig.h3Ok, rsiStrong: sig.rsiStrong,
        fgOk: sig.fgOk, hInWindow: sig.hInWindow,
        peakCount: sig.m1Count, score: sig.score,
      };

      const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const win   = sim.result === 'TP';
      const slPct = Math.max(sim.slDistPct, SL_FLOOR);
      const isOos = sig.ts >= FROM_OOS;

      for (const t of SCORE_THRESHOLDS) {
        if (sig.score < t) continue;
        addB(byScore[t], win, slPct, isOos, sig.drop, sig.m2Rsi);
        counts[t]++;
      }
    }

    const line = SCORE_THRESHOLDS.map(t => `≥${t}:${counts[t]}`).join('  ');
    console.log(line);
  }

  // ─── DISTRIBUCIÓN DE SCORES ───────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(90));
  console.log(' DISTRIBUCIÓN DE SCORES M2 (todos los candidatos, sin filtro)');
  console.log('─'.repeat(90));
  const maxCount = Math.max(...Object.values(scoreDist));
  for (const s of Object.keys(scoreDist).map(Number).sort((a, b) => a - b)) {
    const n    = scoreDist[s];
    const bar  = '█'.repeat(Math.round(n / maxCount * 30));
    console.log(`  Score ${s}  │ ${String(n).padStart(5)} │ ${bar}`);
  }

  // ─── TABLA PRINCIPAL ──────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(90));
  console.log(' RESULTADOS POR SCORE MÍNIMO');
  console.log('═'.repeat(90));
  console.log(
    ' Score≥ │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ AvgDrop │ AvgM2RSI'
  );
  console.log('─'.repeat(90));

  for (const t of SCORE_THRESHOLDS) {
    const b = byScore[t];
    console.log(
      `    ≥${t}  │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}   │` +
      ` ${evPct(b).toFixed(2).padStart(5)} │  ${avgDrop(b).toFixed(1).padStart(5)}pp │  ${avgM2Rsi(b).toFixed(1)}`
    );
  }
  console.log('─'.repeat(90));

  // ─── INTERPRETACIÓN ───────────────────────────────────────────────────────────

  console.log('\n REFERENCIA baseline (Mec A+B, Lupa M1):  N=419  WR=82.6%  OOS=81.1%  EV=0.62%');
  console.log('\n LECTURAS CLAVE:');
  console.log('   AvgDrop: caída promedio RSI de M1 a M2 — >10pp indica pattern sólido');
  console.log('   AvgM2RSI: RSI promedio del pico M2 — <58 es buena zona');
  console.log('   Si WR M2 ≥ 75% con N razonable → Lupa M2 válida, threshold a definir');
  console.log('   Si WR < 70% incluso en score alto → M2 por lookback no tiene edge');
  console.log('═'.repeat(90) + '\n');
}

run().catch(console.error);
