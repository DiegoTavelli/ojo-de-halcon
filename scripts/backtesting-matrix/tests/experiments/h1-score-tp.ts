/**
 * test-profit/h1-score-tp.ts
 *
 * H1 — TP proporcional al Lupa score
 *
 * Hipótesis (Tharp / Cardwell):
 *   Las señales con score alto tienen más runway de precio porque el
 *   agotamiento es más limpio. TP más lejos captura ese runway sin
 *   sacrificar demasiado WR.
 *
 * Modelo H1:
 *   lupaScore 5-6 → rrRatio = 1.0  (R:R 1:1, como hoy)
 *   lupaScore 7-8 → rrRatio = 1.3  (TP 30% más lejos)
 *   lupaScore  >8 → rrRatio = 1.5  (scores altos raros — ver si aparecen)
 *
 * Baseline:  rrRatio = 1.0 siempre (modelo actual en producción)
 *
 * Métricas reportadas por subset de score:
 *   WR_baseline | WR_h1 | EV_baseline | EV_h1 | ΔEV
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h1-score-tp.ts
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

// ─── H1: rrRatio según lupaScore ─────────────────────────────────────────────
function h1RrRatio(lupaScore: number): number {
  if (lupaScore >= 9) return 1.5;
  if (lupaScore >= 7) return 1.3;
  return 1.0;
}

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Tipos ───────────────────────────────────────────────────────────────────
interface TradeSample {
  lupaScore:   number;
  slDistPct:   number;
  resultBase:  'TP' | 'SL';
  resultH1:    'TP' | 'SL';
  rrH1:        number;
}

// ─── Helpers EV ──────────────────────────────────────────────────────────────
function ev(wins: number, n: number, avgRr: number, avgSl: number): number {
  if (n === 0) return 0;
  const wr = wins / n;
  // EV = WR × (TP dist) - (1-WR) × (SL dist)
  //    = WR × (rrRatio × slPct) - (1-WR) × slPct
  return (wr * avgRr - (1 - wr)) * avgSl;
}

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' H1 — TP proporcional a Lupa score');
  console.log(' Baseline: rrRatio=1.0 (simétrico)');
  console.log(' H1:       score 5-6 → 1.0 | score 7-8 → 1.3 | score ≥9 → 1.5');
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

    let symN = 0, symBaseWins = 0, symH1Wins = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      // Probe para calcular slDistPct y aplicar floor
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const slPct  = Math.max(probe.slDistPct, SL_FLOOR_PCT);
      const rrBase = slPct / probe.slDistPct;  // ajuste por floor (generalmente 1.0)

      // Baseline: simétrico 1:1
      const simBase = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrBase });
      if (simBase.result === 'OPEN') continue;

      // H1: rrRatio según score, ajustado por floor
      const rrH1Raw = h1RrRatio(ft.lupaScoreV3);
      const rrH1    = rrBase * rrH1Raw;
      const simH1   = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrH1 });
      if (simH1.result === 'OPEN') continue;

      all.push({
        lupaScore:  ft.lupaScoreV3,
        slDistPct:  slPct,
        resultBase: simBase.result,
        resultH1:   simH1.result,
        rrH1:       rrH1Raw,
      });

      symN++;
      if (simBase.result === 'TP') symBaseWins++;
      if (simH1.result  === 'TP') symH1Wins++;
    }

    const wrB = symN > 0 ? (symBaseWins / symN * 100).toFixed(1) : '-';
    const wrH = symN > 0 ? (symH1Wins  / symN * 100).toFixed(1) : '-';
    console.log(`N=${String(symN).padStart(4)}  WR_base=${wrB}%  WR_h1=${wrH}%`);
  }

  // ─── Resumen global ──────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(68));
  console.log('RESUMEN GLOBAL\n');

  const scoreGroups = [
    { label: 'score 5-6 (rrH1=1.0)', min: 5, max: 6 },
    { label: 'score 7-8 (rrH1=1.3)', min: 7, max: 8 },
    { label: 'score ≥9  (rrH1=1.5)', min: 9, max: 99 },
    { label: 'TODOS',                  min: 0, max: 99 },
  ];

  console.log('  Grupo                    N     WR_base  WR_h1    EV_base   EV_h1    ΔEV');
  console.log('  ' + '─'.repeat(66));

  for (const g of scoreGroups) {
    const group = all.filter(t => t.lupaScore >= g.min && t.lupaScore <= g.max);
    if (group.length === 0) continue;
    const n       = group.length;
    const bWins   = group.filter(t => t.resultBase === 'TP').length;
    const h1Wins  = group.filter(t => t.resultH1  === 'TP').length;
    const wrB     = bWins  / n;
    const wrH     = h1Wins / n;
    const avgSl   = group.reduce((a, t) => a + t.slDistPct, 0) / n;
    const avgRrH1 = group.reduce((a, t) => a + t.rrH1, 0) / n;
    const evBase  = ev(bWins,  n, 1.0,    avgSl);
    const evH1    = ev(h1Wins, n, avgRrH1, avgSl);
    const delta   = evH1 - evBase;
    const sign    = delta >= 0 ? '+' : '';
    console.log(
      `  ${g.label.padEnd(24)}  ${String(n).padStart(5)}  ` +
      `${(wrB * 100).toFixed(1)}%   ${(wrH * 100).toFixed(1)}%    ` +
      `${evBase >= 0 ? '+' : ''}${evBase.toFixed(4)}%  ${evH1 >= 0 ? '+' : ''}${evH1.toFixed(4)}%  ${sign}${delta.toFixed(4)}%`
    );
  }

  // ─── Distribución de scores en el dataset ───────────────────────────────
  console.log('\n  Distribución de lupaScoreV3 en señales válidas:');
  const scoreDist = new Map<number, { n: number; wins: number }>();
  for (const t of all) {
    const e = scoreDist.get(t.lupaScore) ?? { n: 0, wins: 0 };
    e.n++;
    if (t.resultBase === 'TP') e.wins++;
    scoreDist.set(t.lupaScore, e);
  }
  for (const s of [...scoreDist.keys()].sort((a, b) => a - b)) {
    const e  = scoreDist.get(s)!;
    const wr = (e.wins / e.n * 100).toFixed(1);
    console.log(`    score ${s}: N=${String(e.n).padStart(5)}  WR=${wr}%`);
  }

  console.log('\n' + '═'.repeat(68));
  console.log('INTERPRETACIÓN:');
  console.log('  ΔEV > 0 → H1 mejora el modelo para ese grupo');
  console.log('  ΔEV < 0 → ampliar TP no compensó la caída de WR');
  console.log('  EV en % del capital arriesgado (promedio por trade)');
  console.log('═'.repeat(68));
}

run().catch(console.error);
