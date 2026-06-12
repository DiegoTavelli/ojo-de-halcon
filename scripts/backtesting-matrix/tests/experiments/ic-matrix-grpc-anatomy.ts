/**
 * tests/ic-matrix-grpc-anatomy.ts
 *
 * Anatomía del Grupo C del experimento live1h-rsi.
 *
 * Grupo C = señales donde ctx1h.rsi < 55 (SHORT) / > 45 (LONG) en el M1.
 * Es decir: la 1h NO está en zona de pullback extendido cuando entra la señal.
 * Sorpresa: WR=76.5% > WR(A)=69.2% — ¿por qué?
 *
 * Disección por:
 *   1. Distribución de ctx1h.rsi en C vs A (bucketed)
 *   2. Distribución de ctx4h.rsi (¿tendencia 4h más fuerte?)
 *   3. Distribución de score Lupa (¿mejor calidad de setup?)
 *   4. barsSinceFlip4h (¿tendencia 4h más madura?)
 *   5. ctx1h.s1 en C (¿en qué fase está la 1h?)
 *   6. WR por rango de ctx1h.rsi (10pp buckets)
 *   7. Cross: rsi1h-bajo + score alto — ¿es la combinación ganadora?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

// ─── Universo y período ───────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;
const RSI1H_ZONE = 55;  // mismo umbral que live1h-rsi

// ─── Estructuras ──────────────────────────────────────────────────────────────

interface WR { n: number; wins: number }
function mkWR(): WR { return { n: 0, wins: 0 } }
function addWR(w: WR, win: boolean) { w.n++; if (win) w.wins++ }
function fmtWR(w: WR, label = ''): string {
  if (w.n === 0) return `     0      —       ${label}`;
  const wr = (w.wins / w.n * 100).toFixed(1);
  const ci = (1.96 * Math.sqrt((w.wins/w.n)*(1-w.wins/w.n)/w.n)*100).toFixed(1);
  const pnl = ((w.wins*1.5-(w.n-w.wins))*5).toFixed(0);
  return `N=${String(w.n).padStart(5)}  WR=${wr}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}  ${label}`;
}

// Buckets de RSI 1h en rangos de 10pp
// SHORT: 0-9, 10-19, 20-29, 30-39, 40-44, 45-49, 50-54  (todos < 55)
// LONG:  46-50, 51-55, 56-59, 60-69, 70-79, 80-89, 90-99 (todos > 45)
// Usamos un mapa rsi1h → [0..9] range index = floor(rsi/10)

interface Breakdown {
  // Por rango rsi1h (10pp buckets, índice = floor(rsi/10))
  byRsi1hRange: WR[];   // índice 0..9 = rsi 0-9 … 90-99
  // Por score (0..8)
  byScore: WR[];
  // Por barsSinceFlip4h (0,1,2,3,4,5,6+)
  byBars4h: WR[];
  // Por rsi4h rango (10pp buckets)
  byRsi4hRange: WR[];
  // Por ctx1h.s1
  byS1_1h: { BULL: WR; BEAR: WR; NEUTRAL: WR };
  // Cross: score≥4 AND rsi1h baja vs alta
  crossLowRsiHighScore: WR;
  crossLowRsiLowScore: WR;
  crossHighRsiHighScore: WR;  // grupo A con score alto
  crossHighRsiLowScore: WR;   // grupo A con score bajo
  // Total del grupo
  total: WR;
}

function mkBreakdown(): Breakdown {
  return {
    byRsi1hRange:   Array.from({length:10}, mkWR),
    byScore:        Array.from({length:9},  mkWR),
    byBars4h:       Array.from({length:8},  mkWR),  // 0..6, 7+=index 7
    byRsi4hRange:   Array.from({length:10}, mkWR),
    byS1_1h:        { BULL: mkWR(), BEAR: mkWR(), NEUTRAL: mkWR() },
    crossLowRsiHighScore:  mkWR(),
    crossLowRsiLowScore:   mkWR(),
    crossHighRsiHighScore: mkWR(),
    crossHighRsiLowScore:  mkWR(),
    total: mkWR(),
  };
}

function fillBreakdown(
  bd: Breakdown,
  win: boolean,
  rsi1h: number,
  rsi4h: number,
  score: number,
  bars4h: number,
  s1_1h: string,
  isGroupA: boolean,  // true = rsi1h≥55 (A), false = rsi1h<55 (C)
) {
  addWR(bd.total, win);
  addWR(bd.byRsi1hRange[Math.min(Math.floor(rsi1h / 10), 9)], win);
  addWR(bd.byScore[Math.min(score, 8)], win);
  const barsIdx = Math.min(bars4h, 7);
  addWR(bd.byBars4h[barsIdx], win);
  addWR(bd.byRsi4hRange[Math.min(Math.floor(rsi4h / 10), 9)], win);
  const s1key = s1_1h as 'BULL' | 'BEAR' | 'NEUTRAL';
  if (s1key in bd.byS1_1h) addWR(bd.byS1_1h[s1key], win);

  const highScore = score >= 5;
  if (!isGroupA && highScore)  addWR(bd.crossLowRsiHighScore,  win);
  if (!isGroupA && !highScore) addWR(bd.crossLowRsiLowScore,   win);
  if (isGroupA  && highScore)  addWR(bd.crossHighRsiHighScore, win);
  if (isGroupA  && !highScore) addWR(bd.crossHighRsiLowScore,  win);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const bdC_short = mkBreakdown();
  const bdC_long  = mkBreakdown();
  const bdA_short = mkBreakdown();
  const bdA_long  = mkBreakdown();

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nSig = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;
      if (sig.score < 4) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(
        sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs,
      );
      if (!features) continue;

      const dir    = sig.dir;
      const win    = sim.result === 'TP';
      const rsi1h  = sig.ctx1h.rsi;
      const rsi4h  = sig.ctx4h.rsi;
      const score  = sig.score;
      const bars4h = features.barsSinceFlip4h ?? 0;
      const s1_1h  = sig.ctx1h.s1 ?? 'NEUTRAL';

      const isGroupA = dir === 'SHORT' ? rsi1h >= RSI1H_ZONE : rsi1h <= (100 - RSI1H_ZONE);

      if (dir === 'SHORT') {
        fillBreakdown(isGroupA ? bdA_short : bdC_short, win, rsi1h, rsi4h, score, bars4h, s1_1h as string, isGroupA);
      } else {
        fillBreakdown(isGroupA ? bdA_long : bdC_long, win, rsi1h, rsi4h, score, bars4h, s1_1h as string, isGroupA);
      }

      nSig++;
    }

    console.log(`${String(nSig).padStart(4)} señales`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  const line = '  ' + '─'.repeat(80);

  function printSection(title: string, bdC: Breakdown, bdA: Breakdown, dir: 'SHORT' | 'LONG') {
    console.log(`\n  ══ ${dir} ══ ${title} ════════════════════════════════════════════════`);
    console.log(`  Total A (rsi1h≥55):  ${fmtWR(bdA.total)}`);
    console.log(`  Total C (rsi1h<55):  ${fmtWR(bdC.total)}`);

    console.log(`\n  — Por rango RSI 1h (10pp buckets) —`);
    const labels1h = ['0-9','10-19','20-29','30-39','40-49','50-54*','55-59*','60-69','70-79','80+'];
    // Para SHORT: C = índices 0-5 (rsi<55), A = índices 5-9 (rsi≥55)
    for (let i = 0; i <= 9; i++) {
      const marker = dir === 'SHORT'
        ? (i < 5 ? ' C' : (i === 5 ? ' C/A' : ' A'))
        : (i > 4 ? ' C' : (i === 4 ? ' C/A' : ' A'));
      const rng = `${i*10}-${i*10+9}`;
      const bC = bdC.byRsi1hRange[i];
      const bA = bdA.byRsi1hRange[i];
      if (bC.n > 0) console.log(`    rsi1h ${rng.padEnd(6)} [C]${marker}  ${fmtWR(bC)}`);
      if (bA.n > 0) console.log(`    rsi1h ${rng.padEnd(6)} [A]${marker}  ${fmtWR(bA)}`);
    }

    console.log(`\n  — Por Score Lupa (C vs A) —`);
    for (let s = 4; s <= 8; s++) {
      const bC = bdC.byScore[s];
      const bA = bdA.byScore[s];
      if (bC.n > 0 || bA.n > 0) {
        if (bC.n > 0) console.log(`    score=${s} [C]  ${fmtWR(bC)}`);
        if (bA.n > 0) console.log(`    score=${s} [A]  ${fmtWR(bA)}`);
      }
    }

    console.log(`\n  — Por barsSinceFlip4h (C vs A) —`);
    for (let b = 0; b <= 7; b++) {
      const bC = bdC.byBars4h[b];
      const bA = bdA.byBars4h[b];
      const lbl = b === 7 ? '7+' : String(b);
      if (bC.n > 0) console.log(`    bars4h=${lbl} [C]  ${fmtWR(bC)}`);
      if (bA.n > 0) console.log(`    bars4h=${lbl} [A]  ${fmtWR(bA)}`);
    }

    console.log(`\n  — Por rango RSI 4h (C vs A) —`);
    for (let i = 0; i <= 9; i++) {
      const bC = bdC.byRsi4hRange[i];
      const bA = bdA.byRsi4hRange[i];
      const rng = `${i*10}-${i*10+9}`;
      if (bC.n > 0) console.log(`    rsi4h ${rng.padEnd(6)} [C]  ${fmtWR(bC)}`);
      if (bA.n > 0) console.log(`    rsi4h ${rng.padEnd(6)} [A]  ${fmtWR(bA)}`);
    }

    console.log(`\n  — Por S1 de la 1h (C vs A) —`);
    for (const k of ['BULL','BEAR','NEUTRAL'] as const) {
      if (bdC.byS1_1h[k].n > 0) console.log(`    s1_1h=${k} [C]  ${fmtWR(bdC.byS1_1h[k])}`);
      if (bdA.byS1_1h[k].n > 0) console.log(`    s1_1h=${k} [A]  ${fmtWR(bdA.byS1_1h[k])}`);
    }

    console.log(`\n  — Cross: rsi1h × score —`);
    console.log(`    C (rsi1h<55) + score≥5:  ${fmtWR(bdC.crossLowRsiHighScore)}`);
    console.log(`    C (rsi1h<55) + score<5:   ${fmtWR(bdC.crossLowRsiLowScore)}`);
    console.log(`    A (rsi1h≥55) + score≥5:  ${fmtWR(bdA.crossHighRsiHighScore)}`);
    console.log(`    A (rsi1h≥55) + score<5:   ${fmtWR(bdA.crossHighRsiLowScore)}`);
  }

  printSection('Grupo C vs A', bdC_short, bdA_short, 'SHORT');
  printSection('Grupo C vs A', bdC_long, bdA_long, 'LONG');

  // Síntesis consolidada SHORT+LONG
  console.log('\n\n  ══ SÍNTESIS CONSOLIDADA (SHORT + LONG) ══════════════════════════════════════');
  console.log('\n  — Por rango RSI 1h —');
  for (let i = 0; i <= 9; i++) {
    const cN = bdC_short.byRsi1hRange[i].n + bdC_long.byRsi1hRange[i].n;
    const cW = bdC_short.byRsi1hRange[i].wins + bdC_long.byRsi1hRange[i].wins;
    const aN = bdA_short.byRsi1hRange[i].n + bdA_long.byRsi1hRange[i].n;
    const aW = bdA_short.byRsi1hRange[i].wins + bdA_long.byRsi1hRange[i].wins;
    const rng = `${i*10}-${i*10+9}`;
    if (cN > 0) {
      const wr = (cW/cN*100).toFixed(1);
      const ci = (1.96*Math.sqrt((cW/cN)*(1-cW/cN)/cN)*100).toFixed(1);
      console.log(`    rsi1h ${rng.padEnd(6)} [C]  N=${String(cN).padStart(5)}  WR=${wr}% ±${ci}%`);
    }
    if (aN > 0) {
      const wr = (aW/aN*100).toFixed(1);
      const ci = (1.96*Math.sqrt((aW/aN)*(1-aW/aN)/aN)*100).toFixed(1);
      console.log(`    rsi1h ${rng.padEnd(6)} [A]  N=${String(aN).padStart(5)}  WR=${wr}% ±${ci}%`);
    }
  }

  console.log('\n  — Cross score × rsi1h consolidado —');
  const combos = [
    ['C + score≥5', bdC_short.crossLowRsiHighScore,  bdC_long.crossLowRsiHighScore],
    ['C + score=4', bdC_short.crossLowRsiLowScore,   bdC_long.crossLowRsiLowScore],
    ['A + score≥5', bdA_short.crossHighRsiHighScore, bdA_long.crossHighRsiHighScore],
    ['A + score=4', bdA_short.crossHighRsiLowScore,  bdA_long.crossHighRsiLowScore],
  ] as [string, WR, WR][];

  for (const [lbl, s, l] of combos) {
    const n = s.n + l.n;
    const w = s.wins + l.wins;
    if (n === 0) continue;
    const wr = (w/n*100).toFixed(1);
    const ci = (1.96*Math.sqrt((w/n)*(1-w/n)/n)*100).toFixed(1);
    const pnl = ((w*1.5-(n-w))*5).toFixed(0);
    console.log(`    ${lbl.padEnd(15)}  N=${String(n).padStart(5)}  WR=${wr}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}`);
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
