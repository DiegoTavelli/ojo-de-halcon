/**
 * h72-m1a-score-breakdown.ts
 *
 * ¿Qué WR tienen los scores Lupa M1A 4, 5, 6 que HOY no entran?
 *
 * Patrón 100% framework — idéntico a diag-m1a-cima.ts:
 *   - scanSignals        → señales M1A (c0Ok + h3Ok + fgOk)
 *   - extractFeatures    → ft.lupaScoreV3 (el score real de producción)
 *   - simulateTrade      → resultado TP / SL
 *   - NINGUNA lógica recreada inline
 *
 * Gate idéntico al productivo:
 *   hasV3 = wickRatio != null || rsiSlope3 != null || rsi4hDirectional != null
 *   threshold = hasV3 ? (rsi1h < 55 SHORT / > 45 LONG → 5, sino 7) : 4
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h72-m1a-score-breakdown.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { extractFeatures }                      from '../../framework/engine/feature-extractor';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../../framework/indicators/index';
import type { BarContext4h }                    from '../../framework/data/context-builder';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const OOS_START = new Date('2025-06-01T00:00:00Z').getTime();
const OOS_FRESH = new Date('2026-03-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;

interface Trade {
  ts:     number;
  win:    boolean;
  score:  number;
  fires:  boolean;
  period: 'IS' | 'OOS' | 'OOS_FRESH';
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);
    const rsi15m  = calcWilderRsi(bars15m.map(b => b.c));
    const bb15m   = calcBB(bars15m.map(b => b.c));
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL'));

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    const out: Trade[] = [];

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h, bars4hTs);
      if (!ft) continue;

      const v3    = ft.lupaScoreV3;
      const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
      const fires = hasV3 ? v3 >= (isLow(sig.ctx1h.rsi, sig.dir) ? 5 : 7) : v3 >= 4;

      out.push({ ts: sig.ts, win: sim.result === 'TP', score: v3, fires, period: period(sig.ts) });
    }

    return out;
  } catch (e) {
    console.error(`  [${sym}] error:`, (e as Error).message.slice(0, 80));
    return [];
  }
}

function row(label: string, trades: Trade[], pad = 32) {
  if (!trades.length) { console.log(`  ${label.padEnd(pad)} n=   0  WR=   N/A`); return; }
  const wins = trades.filter(t => t.win).length;
  const wr   = (wins / trades.length * 100).toFixed(1);
  console.log(`  ${label.padEnd(pad)} n=${String(trades.length).padStart(5)}  WR=${String(wr + '%').padStart(6)}`);
}

async function main() {
  console.log(`\n  Procesando ${SYMBOLS.length} simbolos...`);

  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);
    const trades = await processSym(sym);
    all.push(...trades);
    process.stdout.write(` ${trades.length}\n`);
  }

  const oosAll   = all.filter(t => t.period !== 'IS');
  const oosFresh = all.filter(t => t.period === 'OOS_FRESH');

  for (const [label, base] of [
    ['OOS 2024-06 → hoy',       oosAll],
    ['OOS FRESCO 2026-03 → hoy', oosFresh],
  ] as [string, Trade[]][]) {
    console.log(`\n${'═'.repeat(65)}`);
    console.log(` ${label}`);
    console.log('═'.repeat(65));

    console.log('\n── ENTRAN HOY ────────────────────────────────────────────────────');
    row('TOTAL ENTRAN',            base.filter(t => t.fires));
    row('  score ≥10',             base.filter(t => t.fires && t.score >= 10));
    row('  score 7-9',             base.filter(t => t.fires && t.score >= 7 && t.score <= 9));
    row('  score 5-6 (boost 1h)',  base.filter(t => t.fires && t.score >= 5 && t.score < 7));

    console.log('\n── NO ENTRAN (BELOW_THRESHOLD) ───────────────────────────────────');
    row('TOTAL BELOW',             base.filter(t => !t.fires));
    row('  score 6 (sin boost)',   base.filter(t => !t.fires && t.score === 6));
    row('  score 5 (sin boost)',   base.filter(t => !t.fires && t.score === 5));
    row('  score 4',               base.filter(t => !t.fires && t.score === 4));
    row('  score 3',               base.filter(t => !t.fires && t.score === 3));
    row('  score ≤2',              base.filter(t => !t.fires && t.score <= 2));

    console.log('\n── DISTRIBUCIÓN COMPLETA ─────────────────────────────────────────');
    const scores = [...new Set(base.map(t => t.score))].sort((a, b) => a - b);
    for (const sc of scores) {
      const total  = base.filter(t => t.score === sc);
      const enters = total.filter(t => t.fires).length;
      const tag = enters === total.length ? '✓ entra'
                : enters > 0             ? '~ boost'
                :                          '✗ below';
      row(`  score ${sc}  [${tag}]`, total);
    }

    console.log('\n── DELTA: bajar gate a ≥6 ───────────────────────────────────────');
    row('Con gate ≥6 (hipotetico)', base.filter(t => t.score >= 6));
    row('Con gate actual',          base.filter(t => t.fires));
    row('  nuevas (solo sc=6)',     base.filter(t => !t.fires && t.score === 6));
  }

  console.log();
}

main().catch(console.error);
