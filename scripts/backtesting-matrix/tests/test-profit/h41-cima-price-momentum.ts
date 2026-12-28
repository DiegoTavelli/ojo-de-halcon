/**
 * h41-cima-price-momentum.ts
 *
 * Hipótesis: CIMA entra SHORT mientras precio está subiendo (recovery desde OS)
 * → peor WR que CIMA con precio plano o bajando.
 *
 * Variables de momentum de precio calculadas al momento del pico CIMA (bars15m[i-1]):
 *
 *   priceMom1h    precio[peak] vs precio[peak-4 velas 15m] → momentum última hora
 *   priceMom2h    precio[peak] vs precio[peak-8 velas 15m] → momentum últimas 2h
 *   priceMom4h    precio[peak] vs precio[peak-16 velas 15m] → momentum últimas 4h
 *   greenBars4    cuántas de las 4 velas 15m previas al pico son verdes (close>open)
 *   distFromLow   cuánto subió el precio desde el mínimo de las últimas 32 velas (8h)
 *   rsiAscentSlope  (rsi[peak] - rsi[peak-3]) / 3 — RSI subió rápido desde abajo (recovery)
 *                   vs cayó lentamente desde arriba (agotamiento)
 *
 * Modelo productivo: detectCimaProd con slope gate RSI 1h (igual a producción)
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h41-cima-price-momentum.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { calcWilderRsi } from '../../framework/indicators/index';
import { detectCimaProd } from '../../framework/model/detector';
import { SYMBOLS } from '../../framework/model/symbols';
import {
  mkBucket, addTrade, pWr, pIsWr, pOosWr, pDelta, pStab,
  type Bucket, type ModelTrade,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// ─── Trade extendido con momentum ────────────────────────────────────────────

interface CimaTrade extends ModelTrade {
  priceMom1h:     number;  // % precio[peak] vs precio[peak-4b] (positivo = subiendo)
  priceMom2h:     number;  // % precio[peak] vs precio[peak-8b]
  priceMom4h:     number;  // % precio[peak] vs precio[peak-16b]
  greenBars4:     number;  // 0-4: cuántas de las 4 velas previas son verdes
  distFromLow:    number;  // % subida desde mínimo de las últimas 32 velas (8h)
  rsiAscentSlope: number;  // (rsi[peak] - rsi[peak-3]) / 3 — positivo = RSI subió al pico
}

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<CimaTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 10 * 3600_000, TO, false);
  if (bars15m.length < 200) return [];

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 52,
    thresholdLong:  48,
    from: FROM,
    to:   TO,
  });

  const trades: CimaTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;

    // Solo CIMA (excluir M1A)
    if ((dir === 'SHORT' && m1Rsi >= 60) || (dir === 'LONG' && m1Rsi <= 40)) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;
    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    // Gate slope RSI 1h (producción)
    const signalTs = signal.ts;
    const slotMs   = 4 * 3_600_000;
    let idxNow = -1, idxPrev = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (idxNow === -1 && bars1h[j].ts <= signalTs) idxNow = j;
      if (idxNow !== -1 && bars1h[j].ts <= signalTs - slotMs) { idxPrev = j; break; }
    }
    const rsi1hSlope4h = (idxNow >= 0 && idxPrev >= 0)
      ? rsi1hArr[idxNow] - rsi1hArr[idxPrev]
      : undefined;

    const cimaResult = detectCimaProd(signal, drop, rsi1hSlope4h);
    if (!cimaResult || !cimaResult.fires) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // ── Variables de momentum de precio ──────────────────────────────────────
    // El pico CIMA es la vela i-1 (peakBar). i es la vela confirmatoria (drop).
    // Usamos el cierre del pico como referencia de precio de entrada.
    const peakIdx  = i - 1;  // índice del pico
    const peakClose = bars15m[peakIdx]?.c ?? bars15m[i].c;

    // priceMom1h: precio[peak] vs precio[peak-4] (4 velas 15m = 1h)
    const ref1h    = peakIdx >= 4 ? bars15m[peakIdx - 4].c : NaN;
    const priceMom1h = !isNaN(ref1h) && ref1h > 0
      ? ((peakClose - ref1h) / ref1h) * 100
      : 0;

    // priceMom2h: precio[peak] vs precio[peak-8]
    const ref2h    = peakIdx >= 8 ? bars15m[peakIdx - 8].c : NaN;
    const priceMom2h = !isNaN(ref2h) && ref2h > 0
      ? ((peakClose - ref2h) / ref2h) * 100
      : 0;

    // priceMom4h: precio[peak] vs precio[peak-16]
    const ref4h    = peakIdx >= 16 ? bars15m[peakIdx - 16].c : NaN;
    const priceMom4h = !isNaN(ref4h) && ref4h > 0
      ? ((peakClose - ref4h) / ref4h) * 100
      : 0;

    // greenBars4: cuántas de las 4 velas previas al pico son verdes
    let greenBars4 = 0;
    for (let k = 1; k <= 4; k++) {
      const b = bars15m[peakIdx - k];
      if (b && b.c > b.o) greenBars4++;
    }
    // Invertir para LONG (barras rojas = precio bajando = recovery)
    if (dir === 'LONG') greenBars4 = 4 - greenBars4;

    // distFromLow: % subida desde el mínimo de las últimas 32 velas (8h)
    const lookback = Math.min(32, peakIdx);
    let lowestLow = Infinity;
    for (let k = 1; k <= lookback; k++) {
      const b = bars15m[peakIdx - k];
      if (b) {
        const extreme = dir === 'SHORT' ? b.l : b.h;
        if (dir === 'SHORT' && extreme < lowestLow) lowestLow = extreme;
        if (dir === 'LONG'  && extreme > lowestLow) lowestLow = extreme;
      }
    }
    const distFromLow = lowestLow < Infinity && lowestLow > 0
      ? dir === 'SHORT'
        ? ((peakClose - lowestLow) / lowestLow) * 100
        : ((lowestLow - peakClose) / peakClose) * 100
      : 0;

    // rsiAscentSlope: (rsi[peak] - rsi[peak-3]) / 3
    // Positivo = RSI subió al pico (desde abajo = recovery)
    // Negativo = RSI bajó al pico (desde arriba = agotamiento natural)
    const rsiPeak3 = rsi15m[peakIdx - 3];
    const rsiAscentSlope = !isNaN(rsiPeak3)
      ? (m1Rsi - rsiPeak3) / 3
      : 0;

    trades.push({
      ts: signal.ts, sym, dir,
      mechanism:    'CIMA',
      score:        cimaResult.score,
      capitalRatio: cimaResult.capitalRatio,
      conviction:   cimaResult.conviction,
      isOos, win,
      validated:    true,
      priceMom1h,
      priceMom2h,
      priceMom4h,
      greenBars4,
      distFromLow,
      rsiAscentSlope,
    });
  }

  return trades;
}

// ─── Correlación de Pearson ───────────────────────────────────────────────────

function pearson(vals: number[], outcomes: number[]): number {
  const n = vals.length;
  if (n < 3) return NaN;
  const mx = vals.reduce((a, b) => a + b, 0) / n;
  const my = outcomes.reduce((a, b) => a + b, 0) / n;
  let num = 0, dxSq = 0, dySq = 0;
  for (let i = 0; i < n; i++) {
    const dx = vals[i] - mx, dy = outcomes[i] - my;
    num += dx * dy; dxSq += dx * dx; dySq += dy * dy;
  }
  const denom = Math.sqrt(dxSq * dySq);
  return denom === 0 ? 0 : num / denom;
}

// ─── Formato ──────────────────────────────────────────────────────────────────

const W = 130;

function fmt(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = ' Variante                                              │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H41 — CIMA Price Momentum: ¿entra SHORT mientras precio sube? (modelo productivo)');
  console.log(' Variables: priceMom1h/2h/4h, greenBars4, distFromLow, rsiAscentSlope');
  console.log(' Hipótesis: CIMA con precio subiendo → WR menor que CIMA con precio plano/bajando');
  console.log('═'.repeat(W));

  const allTrades: CimaTrade[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    allTrades.push(...trades);
    process.stdout.write(`  ${sym.padEnd(16)} n=${trades.length}\n`);
  }

  const total = allTrades.length;
  const oosAll = allTrades.filter(t => t.isOos);
  console.log(`\nTotal CIMA prod: ${total} | OOS: ${oosAll.length}\n`);

  // ─── 1. BASELINE ──────────────────────────────────────────────────────────

  console.log('═'.repeat(W));
  console.log(' 1. BASELINE CIMA (modelo productivo completo)');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);
  const bAll = mkBucket();
  allTrades.forEach(t => addTrade(bAll, t));
  console.log(` CIMA todos${''.padEnd(41)}  │ ${fmt(bAll)}`);

  // ─── 2. priceMom1h — momentum precio última hora ──────────────────────────

  const printMomBuckets = (
    label: string,
    getter: (t: CimaTrade) => number,
    buckets: Array<{ label: string; lo: number; hi: number }>,
  ) => {
    console.log('\n' + '═'.repeat(W));
    console.log(` ${label}`);
    console.log('    Para SHORT: positivo = precio subiendo al pico = posible recovery entry');
    console.log('═'.repeat(W));
    console.log(HDR); console.log(SEP);

    for (const { label: lbl, lo, hi } of buckets) {
      const b = mkBucket();
      allTrades.filter(t => {
        const v = getter(t);
        return v >= lo && v < hi;
      }).forEach(t => addTrade(b, t));
      console.log(` ${lbl.padEnd(52)} │ ${fmt(b)}`);
    }
  };

  printMomBuckets(
    '2. priceMom1h — % cambio precio en 1h (4 velas 15m) antes del pico',
    t => t.priceMom1h,
    [
      { label: '< -2%  (precio bajando fuerte)',  lo: -Infinity, hi: -2   },
      { label: '-2% a -0.5% (bajando moderado)',  lo: -2,        hi: -0.5 },
      { label: '-0.5% a +0.5% (plano)',           lo: -0.5,      hi: 0.5  },
      { label: '+0.5% a +2% (subiendo moderado)', lo: 0.5,       hi: 2    },
      { label: '> +2%  (subiendo fuerte)',         lo: 2,         hi: Infinity },
    ],
  );

  printMomBuckets(
    '3. priceMom2h — % cambio precio en 2h (8 velas 15m) antes del pico',
    t => t.priceMom2h,
    [
      { label: '< -3%  (precio bajando fuerte 2h)',  lo: -Infinity, hi: -3   },
      { label: '-3% a -1% (bajando moderado 2h)',    lo: -3,        hi: -1   },
      { label: '-1% a +1% (plano 2h)',               lo: -1,        hi: 1    },
      { label: '+1% a +3% (subiendo moderado 2h)',   lo: 1,         hi: 3    },
      { label: '> +3%  (subiendo fuerte 2h)',         lo: 3,         hi: Infinity },
    ],
  );

  printMomBuckets(
    '4. priceMom4h — % cambio precio en 4h (16 velas 15m) antes del pico',
    t => t.priceMom4h,
    [
      { label: '< -5%  (precio bajando fuerte 4h)',  lo: -Infinity, hi: -5   },
      { label: '-5% a -2% (bajando moderado 4h)',    lo: -5,        hi: -2   },
      { label: '-2% a +2% (plano 4h)',               lo: -2,        hi: 2    },
      { label: '+2% a +5% (subiendo moderado 4h)',   lo: 2,         hi: 5    },
      { label: '> +5%  (subiendo fuerte 4h)',         lo: 5,         hi: Infinity },
    ],
  );

  // ─── 5. greenBars4 — barras verdes previas ────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 5. greenBars4 — velas 15m verdes (precio subiendo) en las 4 velas previas al pico');
  console.log('    Para SHORT: 4 verdes = precio claramente en subida al pico');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  for (let g = 0; g <= 4; g++) {
    const b = mkBucket();
    allTrades.filter(t => t.greenBars4 === g).forEach(t => addTrade(b, t));
    const label = g === 0 ? '0 verdes (precio bajando/plano)' :
                  g === 4 ? '4 verdes (precio subiendo claro)' :
                  `${g} verdes`;
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 6. distFromLow — distancia desde mínimo de 8h ───────────────────────

  printMomBuckets(
    '6. distFromLow — cuánto subió el precio desde el mínimo de las últimas 8h',
    t => t.distFromLow,
    [
      { label: '0-1%   (cerca del low — no hay rally)',   lo: 0,   hi: 1   },
      { label: '1-3%   (pequeño rally desde low)',        lo: 1,   hi: 3   },
      { label: '3-6%   (rally moderado desde low)',       lo: 3,   hi: 6   },
      { label: '6-10%  (rally fuerte desde low)',         lo: 6,   hi: 10  },
      { label: '> 10%  (recuperación extendida)',         lo: 10,  hi: Infinity },
    ],
  );

  // ─── 7. rsiAscentSlope — RSI subió o cayó al pico ────────────────────────

  printMomBuckets(
    '7. rsiAscentSlope — (rsi[peak] - rsi[peak-3]) / 3 — cómo llegó el RSI al pico',
    t => t.rsiAscentSlope,
    [
      { label: '< -2pp/vela  (RSI cayó fuerte = agotamiento claro)',   lo: -Infinity, hi: -2 },
      { label: '-2 a -0.5pp/vela (RSI bajando lento al pico)',         lo: -2,        hi: -0.5 },
      { label: '-0.5 a +0.5pp/vela (RSI plano)',                       lo: -0.5,      hi: 0.5  },
      { label: '+0.5 a +2pp/vela (RSI subiendo = recovery)',           lo: 0.5,       hi: 2    },
      { label: '> +2pp/vela  (RSI subió fuerte = recovery claro)',     lo: 2,         hi: Infinity },
    ],
  );

  // ─── 8. CORRELACIÓN PEARSON (solo OOS) ───────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(` 8. CORRELACIÓN PEARSON — variables vs outcome WIN=1/LOSS=0 (solo OOS n=${oosAll.length})`);
  console.log('    r negativo = variable alta → más pérdidas (precio subiendo es malo)');
  console.log('═'.repeat(W));
  console.log(` ${'Variable'.padEnd(25)} │ Corr(r) │ MeanWIN │ MeanLOSS │ Delta(W-L)`);
  console.log(SEP);

  const numVars: Array<{ name: string; getter: (t: CimaTrade) => number }> = [
    { name: 'priceMom1h',      getter: t => t.priceMom1h },
    { name: 'priceMom2h',      getter: t => t.priceMom2h },
    { name: 'priceMom4h',      getter: t => t.priceMom4h },
    { name: 'greenBars4',      getter: t => t.greenBars4 },
    { name: 'distFromLow',     getter: t => t.distFromLow },
    { name: 'rsiAscentSlope',  getter: t => t.rsiAscentSlope },
    { name: 'score',           getter: t => t.score },
  ];

  for (const { name, getter } of numVars) {
    const vals     = oosAll.map(getter);
    const outcomes = oosAll.map(t => t.win ? 1 : 0);
    const r        = pearson(vals, outcomes);
    const wVals    = oosAll.filter(t => t.win).map(getter);
    const lVals    = oosAll.filter(t => !t.win).map(getter);
    const meanW    = wVals.length ? wVals.reduce((a, b) => a + b, 0) / wVals.length : NaN;
    const meanL    = lVals.length ? lVals.reduce((a, b) => a + b, 0) / lVals.length : NaN;
    const delta    = isNaN(meanW) || isNaN(meanL) ? NaN : meanW - meanL;
    const rStr     = isNaN(r) ? '   NaN ' : (r >= 0 ? ' +' : ' ') + r.toFixed(4);
    const dStr     = isNaN(delta) ? '   NaN' : (delta >= 0 ? '+' : '') + delta.toFixed(3);
    console.log(` ${name.padEnd(25)} │ ${rStr} │ ${meanW.toFixed(3).padStart(7)} │ ${meanL.toFixed(3).padStart(8)} │ ${dStr.padStart(10)}`);
  }

  // ─── 9. RESUMEN INTERPRETATIVO ────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 9. RESUMEN — ¿subida de precio predice SL en CIMA?');
  console.log('═'.repeat(W));

  const subiendo = oosAll.filter(t => t.priceMom1h > 1);
  const bajando  = oosAll.filter(t => t.priceMom1h < -1);
  const plano    = oosAll.filter(t => t.priceMom1h >= -1 && t.priceMom1h <= 1);
  const recovery = oosAll.filter(t => t.rsiAscentSlope > 1);
  const agot     = oosAll.filter(t => t.rsiAscentSlope < -1);
  const rally6   = oosAll.filter(t => t.distFromLow > 6);
  const noRally  = oosAll.filter(t => t.distFromLow <= 2);

  const wrOf = (arr: CimaTrade[]) => arr.length > 0
    ? (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%'
    : '—';

  console.log(`\n priceMom1h > +1% (precio subiendo):   WR=${wrOf(subiendo).padStart(6)}  n=${subiendo.length}`);
  console.log(` priceMom1h < -1% (precio bajando):    WR=${wrOf(bajando).padStart(6)}  n=${bajando.length}`);
  console.log(` priceMom1h plano [-1,+1]:             WR=${wrOf(plano).padStart(6)}  n=${plano.length}`);
  console.log(`\n rsiAscentSlope > +1 (RSI subió/recovery):  WR=${wrOf(recovery).padStart(6)}  n=${recovery.length}`);
  console.log(` rsiAscentSlope < -1 (RSI cayó/agotamiento): WR=${wrOf(agot).padStart(6)}  n=${agot.length}`);
  console.log(`\n distFromLow > 6% (rally fuerte desde low): WR=${wrOf(rally6).padStart(6)}  n=${rally6.length}`);
  console.log(` distFromLow ≤ 2% (cerca del low):          WR=${wrOf(noRally).padStart(6)}  n=${noRally.length}`);

  console.log('\n Interpretación:');
  console.log('   Si precio subiendo (priceMom1h > +1%) tiene WR < baseline por > 5pp → gate válido');
  console.log('   Si rsiAscentSlope > +1 (recovery RSI) tiene WR < baseline → gate válido');
  console.log('   Si ambos combinados muestran WR < 85% con n > 100 → implementar gate en producción');

  console.log('\n' + '═'.repeat(W));
}

run().catch(console.error);
