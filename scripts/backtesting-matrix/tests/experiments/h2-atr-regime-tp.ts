/**
 * test-profit/h2-atr-regime-tp.ts
 *
 * H2 — TP proporcional al régimen ATR del símbolo
 *
 * Hipótesis (Kaufman / Wilder):
 *   Cuando el mercado está en expansión de volatilidad (ATR actual alto vs
 *   su promedio histórico), los movimientos de precio post-pico son mayores.
 *   Ampliar el TP en régimen expansivo captura ese runway extra.
 *
 * `atrRatio4h` = ATR_actual / ATR_promedio_10_barras (ya calculado en features)
 *   > 1.30  → expansión fuerte   → rrRatio = 1.5
 *   1.0-1.3 → régimen normal     → rrRatio = 1.0
 *   < 0.80  → compresión         → rrRatio = 0.8  (mercado lateral — TP más cerca)
 *
 * Baseline: rrRatio = 1.0 siempre
 *
 * Reporta:
 *   - WR y EV por bucket de atrRatio (< 0.8 | 0.8-1.0 | 1.0-1.3 | > 1.3)
 *   - Comparación global baseline vs H2
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h2-atr-regime-tp.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SIM_ATR_MULT = 0.20;
const SL_FLOOR_PCT = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── H2: rrRatio según régimen ATR ───────────────────────────────────────────
function h2RrRatio(atrRatio: number): number {
  if (atrRatio > 1.30) return 1.5;   // expansión fuerte
  if (atrRatio > 1.00) return 1.2;   // expansión leve
  if (atrRatio > 0.80) return 1.0;   // régimen normal
  return 0.85;                        // compresión — TP más conservador
}

function h2Regime(atrRatio: number): string {
  if (atrRatio > 1.30) return 'EXPANSION_FUERTE (>1.3)';
  if (atrRatio > 1.00) return 'EXPANSION_LEVE  (1.0-1.3)';
  if (atrRatio > 0.80) return 'NORMAL          (0.8-1.0)';
  return                       'COMPRESION      (<0.8)';
}

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Tipos ───────────────────────────────────────────────────────────────────
interface TradeSample {
  atrRatio:   number;
  slDistPct:  number;
  resultBase: 'TP' | 'SL';
  resultH2:   'TP' | 'SL';
  rrH2:       number;
  regime:     string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function evCalc(wins: number, n: number, avgRr: number, avgSl: number): number {
  if (n === 0) return 0;
  const wr = wins / n;
  return (wr * avgRr - (1 - wr)) * avgSl;
}

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' H2 — TP proporcional al régimen ATR (Kaufman dynamic sizing)');
  console.log(' atrRatio = ATR_actual / ATR_promedio_10_barras_4h');
  console.log(' >1.3 → rrRatio=1.5 | 1.0-1.3 → 1.2 | 0.8-1.0 → 1.0 | <0.8 → 0.85');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  const all: TradeSample[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)}`);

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

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter(s => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    let symN = 0, symBaseWins = 0, symH2Wins = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const slPct   = Math.max(probe.slDistPct, SL_FLOOR_PCT);
      const rrBase  = slPct / probe.slDistPct;

      const simBase = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrBase });
      if (simBase.result === 'OPEN') continue;

      const rrH2Raw = h2RrRatio(ft.atrRatio4h);
      const rrH2    = rrBase * rrH2Raw;
      const simH2   = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrH2 });
      if (simH2.result === 'OPEN') continue;

      all.push({
        atrRatio:   ft.atrRatio4h,
        slDistPct:  slPct,
        resultBase: simBase.result,
        resultH2:   simH2.result,
        rrH2:       rrH2Raw,
        regime:     h2Regime(ft.atrRatio4h),
      });

      symN++;
      if (simBase.result === 'TP') symBaseWins++;
      if (simH2.result   === 'TP') symH2Wins++;
    }

    const wrB = symN > 0 ? (symBaseWins / symN * 100).toFixed(1) : '-';
    const wrH = symN > 0 ? (symH2Wins  / symN * 100).toFixed(1) : '-';
    console.log(`N=${String(symN).padStart(4)}  WR_base=${wrB}%  WR_h2=${wrH}%`);
  }

  // ─── Resumen por régimen ATR ──────────────────────────────────────────────
  console.log('\n' + '═'.repeat(72));
  console.log('RESUMEN POR RÉGIMEN ATR\n');

  const regimes = [
    'EXPANSION_FUERTE (>1.3)',
    'EXPANSION_LEVE  (1.0-1.3)',
    'NORMAL          (0.8-1.0)',
    'COMPRESION      (<0.8)',
  ];

  console.log('  Régimen                    N     WR_base  WR_h2    EV_base   EV_h2    ΔEV');
  console.log('  ' + '─'.repeat(70));

  let totalN = 0, totalBaseWins = 0, totalH2Wins = 0;
  let totalEvBase = 0, totalEvH2 = 0;

  for (const regime of regimes) {
    const group = all.filter(t => t.regime === regime);
    if (group.length === 0) continue;
    const n      = group.length;
    const bWins  = group.filter(t => t.resultBase === 'TP').length;
    const h2Wins = group.filter(t => t.resultH2   === 'TP').length;
    const avgSl  = group.reduce((a, t) => a + t.slDistPct, 0) / n;
    const avgRr  = group.reduce((a, t) => a + t.rrH2, 0) / n;
    const evBase = evCalc(bWins,  n, 1.0,   avgSl);
    const evH2   = evCalc(h2Wins, n, avgRr, avgSl);
    const delta  = evH2 - evBase;
    const sign   = delta >= 0 ? '+' : '';

    console.log(
      `  ${regime.padEnd(26)}  ${String(n).padStart(5)}  ` +
      `${(bWins  / n * 100).toFixed(1)}%   ${(h2Wins / n * 100).toFixed(1)}%    ` +
      `${evBase >= 0 ? '+' : ''}${evBase.toFixed(4)}%  ${evH2 >= 0 ? '+' : ''}${evH2.toFixed(4)}%  ${sign}${delta.toFixed(4)}%`
    );

    totalN += n;
    totalBaseWins += bWins;
    totalH2Wins   += h2Wins;
  }

  const avgSlAll  = all.reduce((a, t) => a + t.slDistPct, 0) / totalN;
  const avgRrAll  = all.reduce((a, t) => a + t.rrH2, 0) / totalN;
  const evBaseAll = evCalc(totalBaseWins, totalN, 1.0,       avgSlAll);
  const evH2All   = evCalc(totalH2Wins,  totalN, avgRrAll,   avgSlAll);
  const deltaAll  = evH2All - evBaseAll;

  console.log('  ' + '─'.repeat(70));
  console.log(
    `  ${'TOTAL'.padEnd(26)}  ${String(totalN).padStart(5)}  ` +
    `${(totalBaseWins / totalN * 100).toFixed(1)}%   ${(totalH2Wins / totalN * 100).toFixed(1)}%    ` +
    `${evBaseAll >= 0 ? '+' : ''}${evBaseAll.toFixed(4)}%  ${evH2All >= 0 ? '+' : ''}${evH2All.toFixed(4)}%  ${deltaAll >= 0 ? '+' : ''}${deltaAll.toFixed(4)}%`
  );

  // ─── Distribución de atrRatio en el dataset ──────────────────────────────
  console.log('\n  Distribución de atrRatio4h en señales válidas:');
  const sorted = all.map(t => t.atrRatio).sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.floor(sorted.length * p / 100)];
  console.log(`  p10=${pct(10).toFixed(3)}  p25=${pct(25).toFixed(3)}  p50=${pct(50).toFixed(3)}  p75=${pct(75).toFixed(3)}  p90=${pct(90).toFixed(3)}  avg=${(sorted.reduce((a,b)=>a+b,0)/sorted.length).toFixed(3)}`);
  const exp = all.filter(t => t.atrRatio > 1.0).length;
  console.log(`  Trades en expansión (atrRatio>1.0): ${exp} (${(exp/all.length*100).toFixed(1)}%)`);

  console.log('\n' + '═'.repeat(72));
  console.log('INTERPRETACIÓN:');
  console.log('  En expansión fuerte (>1.3): si ΔEV > 0 → ampliar TP en volatilidad alta funciona');
  console.log('  En compresión (<0.8): si ΔEV < 0 → mercado lateral no da runway, TP conservador correcto');
  console.log('  El ATR percentil relativo (Kaufman) captura régimen intra-símbolo, no absoluto');
  console.log('═'.repeat(72));
}

run().catch(console.error);
