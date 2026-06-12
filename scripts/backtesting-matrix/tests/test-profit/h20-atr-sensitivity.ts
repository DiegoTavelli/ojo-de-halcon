/**
 * tests/test-profit/h20-atr-sensitivity.ts
 *
 * Modelo consolidado + sensibilidad al multiplicador ATR para SL/TP.
 *
 * Pregunta central: ¿El multiplicador ATR actual (0.20) es óptimo?
 * ¿Aumentarlo mejora el WR (menos whipsaws) a costa de mayor SL, o deteriora EV?
 *
 * Modelo productivo:
 *   - Mec A: RSI 15m ≥60, decline ≥5pp, score≥7 (o ≥5 con rsi1h<55), FreshGate
 *   - Mec B: RSI 15m [55,60), rsi1h≤55, S1=BEAR, score≥7 (o ≥5 con rsi1h<55)
 *   - Entrada: M1c (close de la vela pico — timing productivo real)
 *   - SL = max(|m1High - entry| + atr*MULT, SL_FLOOR%) — TP = SL (R:R 1:1)
 *
 * ATR multipliers testeados: 0.20 (actual), 0.30, 0.40, 0.50
 * Rango elegido: 0.20-0.50 cubre desde SL "ajustado" hasta SL "holgado".
 * Por encima de 0.50 el SL empieza a superar el 2% en símbolos volátiles
 * (ATR 4h promedio ~0.8-1.5% en el universo) → Kelly negativo.
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h20-atr-sensitivity.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SL_FLOOR = 0.5;

// Multiplicadores a comparar. 0.20 = producción actual.
const ATR_MULTS = [0.20, 0.30, 0.40, 0.50];

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Threshold production logic ────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number): boolean {
  return score >= (rsi1h < 55 ? 5 : 7);
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number;
  isOos: boolean;
  score: number;
  // Por cada multiplicador: win, slDistPct efectivo (con floor)
  results: Record<number, { win: boolean; slPct: number }>;
}

interface Bucket {
  n: number; wins: number;
  sumSl: number; sumSl2: number; // sumSl2 para promedio SL²
  isN: number; isWins: number;
  oosN: number; oosWins: number;
}

const mkB = (): Bucket => ({ n: 0, wins: 0, sumSl: 0, sumSl2: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0 });

function addB(b: Bucket, win: boolean, sl: number, isOos: boolean) {
  b.n++; b.wins += win ? 1 : 0;
  b.sumSl += sl; b.sumSl2 += sl * sl;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
}

function wrPct(b: Bucket): number { return b.n > 0 ? b.wins / b.n * 100 : 0; }
function avgSl(b: Bucket): number { return b.n > 0 ? b.sumSl / b.n : 0; }
function ev(b: Bucket): number {
  if (b.n === 0) return 0;
  const wr = b.wins / b.n;
  const sl = b.sumSl / b.n;
  return (wr * 2 - 1) * sl; // R:R 1:1
}
function isWrPct(b: Bucket): number { return b.isN > 0 ? b.isWins / b.isN * 100 : 0; }
function oosWrPct(b: Bucket): number { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function stability(b: Bucket): string {
  const d = Math.abs(isWrPct(b) - oosWrPct(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(80));
  console.log(' H20 — Modelo consolidado + sensibilidad ATR multiplier');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log(' Modelo: Mec A+B | Score≥7 (≥5 rsi1h<55) | FreshGate | entry M1c');
  console.log(' ATR testeados: ' + ATR_MULTS.map(m => m.toFixed(2)).join('  '));
  console.log('═'.repeat(80) + '\n');

  const trades: TradeRec[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Mec A: RSI ≥60, FreshGate, C0
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter((s: RawSignal) => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    // Mec B: RSI [55,60), rsi1h≤55, S1=BEAR, FreshGate
    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter((s: RawSignal) => s.fgOk && s.dir === 'SHORT')
      .filter((s: RawSignal) => s.m1Rsi >= 55 && s.m1Rsi < 60 && s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR');

    let n = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi)) continue;

        // Simular con cada multiplicador sobre la misma señal
        const results: TradeRec['results'] = {};
        let valid = true;

        for (const mult of ATR_MULTS) {
          const sim = simulateTrade(sig, bars15m, { atrMult: mult });
          if (sim.result === 'OPEN') { valid = false; break; }
          results[mult] = {
            win: sim.result === 'TP',
            slPct: Math.max(sim.slDistPct, SL_FLOOR),
          };
        }
        if (!valid) continue;

        trades.push({
          ts: sig.ts,
          isOos: sig.ts >= FROM_OOS,
          score: ft.lupaScoreV3,
          results,
        });
        n++;
      }
    }
    console.log(`n=${n}`);
  }

  console.log(`\n  Total trades: ${trades.length} (IS: ${trades.filter(t => !t.isOos).length} | OOS: ${trades.filter(t => t.isOos).length})\n`);

  // ─── TABLA PRINCIPAL: por multiplicador ──────────────────────────────────────

  console.log('─'.repeat(80));
  console.log('\n── TABLA 1: Modelo consolidado por ATR multiplier\n');
  console.log('  Mult  │    N   │  IS WR  │ OOS WR  │ Estab │  Avg SL%  │   EV%    │  ΔWR vs 0.20');
  console.log('  ──────┼────────┼─────────┼─────────┼───────┼───────────┼──────────┼─────────────');

  const buckets: Record<number, Bucket> = {};
  for (const mult of ATR_MULTS) buckets[mult] = mkB();

  for (const t of trades) {
    for (const mult of ATR_MULTS) {
      if (t.results[mult]) {
        addB(buckets[mult], t.results[mult].win, t.results[mult].slPct, t.isOos);
      }
    }
  }

  const baseWr = wrPct(buckets[0.20]);
  for (const mult of ATR_MULTS) {
    const b = buckets[mult];
    const delta = wrPct(b) - baseWr;
    const deltaStr = mult === 0.20 ? ' (base)    ' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp      `;
    const marker = mult === 0.20 ? ' ← actual' : '';
    console.log(
      `  ${mult.toFixed(2)}  │ ${String(b.n).padStart(6)} │ ${isWrPct(b).toFixed(1).padStart(6)}%  │ ${oosWrPct(b).toFixed(1).padStart(6)}%  │  ${stability(b)}    │   ${avgSl(b).toFixed(3)}%   │ ${(ev(b) >= 0 ? '+' : '') + ev(b).toFixed(4)}%  │  ${deltaStr}${marker}`
    );
  }

  // ─── TABLA 2: distribución SL por multiplicador ───────────────────────────

  console.log('\n─'.repeat(80));
  console.log('\n── TABLA 2: Distribución del SL efectivo (con floor 0.5%)\n');
  console.log('  Mult  │ P25 SL%  │ P50 SL%  │ P75 SL%  │ P90 SL%  │ max SL%');
  console.log('  ──────┼──────────┼──────────┼──────────┼──────────┼─────────');

  for (const mult of ATR_MULTS) {
    const sls = trades.map(t => t.results[mult]?.slPct ?? 0).filter(x => x > 0).sort((a, b) => a - b);
    if (sls.length === 0) continue;
    const p = (pct: number) => sls[Math.floor(sls.length * pct)];
    const marker = mult === 0.20 ? ' ← actual' : '';
    console.log(
      `  ${mult.toFixed(2)}  │  ${p(0.25).toFixed(3)}%  │  ${p(0.50).toFixed(3)}%  │  ${p(0.75).toFixed(3)}%  │  ${p(0.90).toFixed(3)}%  │  ${sls[sls.length - 1].toFixed(3)}%${marker}`
    );
  }

  // ─── TABLA 3: WR por score × multiplicador ────────────────────────────────

  console.log('\n─'.repeat(80));
  console.log('\n── TABLA 3: WR por score × ATR multiplier (OOS)\n');

  const scores = [...new Set(trades.map(t => t.score))].sort((a, b) => a - b);
  const scoreGroups = [
    { label: '≥9    ', fn: (s: number) => s >= 9 },
    { label: '7-8   ', fn: (s: number) => s >= 7 && s <= 8 },
    { label: '5-6   ', fn: (s: number) => s >= 5 && s <= 6 },
    { label: 'TOTAL ', fn: (_s: number) => true },
  ];

  const header = '  Score │ N(OOS) │ ' + ATR_MULTS.map(m => `0.${String(m*100|0).padStart(2,'0')}`).join('     │ ') + '    ';
  console.log(header);
  console.log('  ──────┼────────┼' + ATR_MULTS.map(() => '─────────').join('┼'));

  for (const grp of scoreGroups) {
    const filtered = trades.filter(t => t.isOos && grp.fn(t.score));
    if (filtered.length === 0) continue;
    const row = ATR_MULTS.map(mult => {
      const wins = filtered.filter(t => t.results[mult]?.win).length;
      return `${(wins / filtered.length * 100).toFixed(1)}%`.padStart(7);
    }).join('  │ ');
    console.log(`  ${grp.label}│ ${String(filtered.length).padStart(6)} │ ${row}  │`);
  }

  // ─── TABLA 4: IS vs OOS por multiplicador — estabilidad ──────────────────

  console.log('\n─'.repeat(80));
  console.log('\n── TABLA 4: IS vs OOS — estabilidad del modelo\n');
  console.log('  Mult  │  IS WR%  │ IS N  │  OOS WR%  │ OOS N  │  Δpp   │ Estable');
  console.log('  ──────┼──────────┼───────┼───────────┼────────┼────────┼────────');

  for (const mult of ATR_MULTS) {
    const b = buckets[mult];
    const delta = oosWrPct(b) - isWrPct(b);
    const marker = mult === 0.20 ? ' ← actual' : '';
    console.log(
      `  ${mult.toFixed(2)}  │  ${isWrPct(b).toFixed(1).padStart(6)}%  │ ${String(b.isN).padStart(5)} │  ${oosWrPct(b).toFixed(1).padStart(7)}%  │ ${String(b.oosN).padStart(6)} │  ${(delta >= 0 ? '+' : '') + delta.toFixed(1)}pp  │  ${stability(b)}${marker}`
    );
  }

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(80));
  console.log('\n── RESUMEN EJECUTIVO\n');

  const best = ATR_MULTS.reduce((prev, curr) =>
    ev(buckets[curr]) > ev(buckets[prev]) ? curr : prev
  );

  console.log(`  Modelo base (0.20):   WR=${wrPct(buckets[0.20]).toFixed(1)}%  EV=${ev(buckets[0.20]).toFixed(4)}%  avgSL=${avgSl(buckets[0.20]).toFixed(3)}%`);
  console.log(`  Mejor EV:     (${best.toFixed(2)}):   WR=${wrPct(buckets[best]).toFixed(1)}%  EV=${ev(buckets[best]).toFixed(4)}%  avgSL=${avgSl(buckets[best]).toFixed(3)}%`);

  const oosBase = oosWrPct(buckets[0.20]);
  for (const mult of ATR_MULTS.filter(m => m !== 0.20)) {
    const delta = oosWrPct(buckets[mult]) - oosBase;
    console.log(`  Δ OOS WR vs 0.20 con ${mult.toFixed(2)}: ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`);
  }

  console.log('\n  Interpretación:');
  console.log('  - Si Δ WR > +2pp y EV mejora: considerar subir ATR mult');
  console.log('  - Si Δ WR < +1pp pero SL sube >20%: el extra no justifica el riesgo');
  console.log('  - SL_FLOOR 0.5% actúa como techo para los SL más chicos');
  console.log('  - IS-OOS Δ > 5pp = instabilidad, no deployar');
  console.log('\n' + '═'.repeat(80) + '\n');
}

run().catch(console.error);
