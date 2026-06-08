/**
 * tests/ic-matrix-btc-sizing.ts
 *
 * Pregunta central:
 *   ¿Usar BTC Failure Swing 1h como variable de sizing mejora el PnL total
 *   sin incrementar el drawdown de forma inaceptable?
 *
 * Tres estrategias comparadas:
 *
 *   A — Producción actual (baseline)
 *     score 0-3  → $25  (25% capital)
 *     score 4-5  → $38  (75% capital)
 *     score 6+   → $50  (100% capital)
 *
 *   B — Score ampliado con BTC FS como variable extra
 *     scoreEff = scoreLupa + (btcFsAligned ? +2 : btcFsAny ? +1 : 0)
 *     mismos tramos de sizing aplicados al scoreEff
 *     score 0-3  → $25
 *     score 4-5  → $38
 *     score 6+   → $50
 *
 *   C — BTC FS activo = capital máximo forzado
 *     sin BTC FS → sizing normal por score (igual que A)
 *     BTC FS activo (cualquier dirección) → siempre $50
 *
 * Métricas comparadas:
 *   - PnL total acumulado ($)
 *   - Drawdown máximo ($)
 *   - Win rate (no cambia — las señales son las mismas)
 *   - Cuántas operaciones cambian de tamaño vs A
 *   - PnL por tramo de sizing
 *
 * Metodología:
 *   - Pipeline idéntico al baseline: C0+FG+RSI≥65+score≥4
 *   - Leverage 10x en todos los casos
 *   - SL/TP ATR×0.20 simétrico (igual que producción)
 *   - OOS: 2024-06-01 → hoy
 *   - 10 símbolos representativos
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-btc-sizing.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';
import { calcWilderRsi, detectFailureSwing } from '../framework/indicators/index';
import type { Candle } from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = (
  process.env.SYMBOLS ??
  'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'
).split(',');

const LEVERAGE       = 10;
const MAX_CAPITAL    = 50;    // $50 = 100%
const MID_CAPITAL    = 38;    // $38 = 75%
const MIN_CAPITAL    = 25;    // $25 = 25%
const FROM_OOS       = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS         = Date.now();
const CTX_EXTRA      = 60 * 86_400_000;
const BTC_FS_LOOKBACK = 12;
const SLOT_1H        = 3_600_000;

// ─── BTC Context ──────────────────────────────────────────────────────────────

interface BtcCtx { fsShort: boolean; fsLong: boolean; }

function buildBtcMap(bars1h: Candle[]): Map<number, BtcCtx> {
  const closes = bars1h.map((b) => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcCtx>();
  for (let i = BTC_FS_LOOKBACK + 1; i < bars1h.length; i++) {
    const window = rsi.slice(Math.max(0, i - BTC_FS_LOOKBACK), i + 1);
    const fsS = detectFailureSwing(window, 'SHORT', BTC_FS_LOOKBACK);
    const fsL = detectFailureSwing(window, 'LONG',  BTC_FS_LOOKBACK);
    map.set(bars1h[i].ts, {
      fsShort: fsS.detected || fsS.phase === 'PEAK2_FOUND',
      fsLong:  fsL.detected || fsL.phase === 'PEAK2_FOUND',
    });
  }
  return map;
}

function lookupBtc(ts: number, btcMap: Map<number, BtcCtx>): BtcCtx {
  return btcMap.get(Math.floor(ts / SLOT_1H) * SLOT_1H) ?? { fsShort: false, fsLong: false };
}

// ─── Sizing ───────────────────────────────────────────────────────────────────

function sizeA(score: number): number {
  if (score >= 6) return MAX_CAPITAL;
  if (score >= 4) return MID_CAPITAL;
  return MIN_CAPITAL;
}

function sizeB(score: number, btc: BtcCtx): number {
  const aligned  = (score >= 4); // ya pasó score≥4 por pipeline
  const btcBoost = (btc.fsShort || btc.fsLong) ? (aligned ? 2 : 1) : 0;
  const scoreEff = score + btcBoost;
  if (scoreEff >= 6) return MAX_CAPITAL;
  if (scoreEff >= 4) return MID_CAPITAL;
  return MIN_CAPITAL;
}

function sizeC(score: number, btc: BtcCtx): number {
  if (btc.fsShort || btc.fsLong) return MAX_CAPITAL;
  return sizeA(score);
}

// ─── Simulación de PnL con sizing ────────────────────────────────────────────

interface TradeResult {
  ts:       number;
  dir:      string;
  result:   string;
  score:    number;
  btc:      BtcCtx;
  slDistPct: number;  // % distancia SL desde entry (= magnitud del TP también, R:R 1:1)
}

interface StrategyStats {
  trades:      number;
  wins:        number;
  totalPnl:    number;   // $ acumulado
  maxDD:       number;   // drawdown máximo en $
  changed:     number;   // operaciones con sizing distinto vs A
  bySize: {
    min:  { n: number; wins: number; pnl: number };
    mid:  { n: number; wins: number; pnl: number };
    max:  { n: number; wins: number; pnl: number };
  };
}

function simulate(
  records: TradeResult[],
  sizeFn: (score: number, btc: BtcCtx) => number,
  baseline?: (score: number, btc: BtcCtx) => number,
): StrategyStats {
  let totalPnl = 0;
  let peak     = 0;
  let maxDD    = 0;
  let changed  = 0;

  const bySize = {
    min:  { n: 0, wins: 0, pnl: 0 },
    mid:  { n: 0, wins: 0, pnl: 0 },
    max:  { n: 0, wins: 0, pnl: 0 },
  };

  let wins = 0;

  for (const t of records) {
    const capital = sizeFn(t.score, t.btc);
    if (baseline && sizeFn(t.score, t.btc) !== baseline(t.score, t.btc)) changed++;

    // PnL en $: capital × leverage × pnlPct%
    // pnlPct ya está en %, por ejemplo 0.5% = 0.005 como fracción
    // TP = +slDistPct, SL = -slDistPct (R:R 1:1 simétrico)
    const pnlSign  = t.result === 'TP' ? 1 : -1;
    const tradePnl = capital * LEVERAGE * (pnlSign * t.slDistPct / 100);
    totalPnl += tradePnl;
    if (totalPnl > peak) peak = totalPnl;
    const dd = peak - totalPnl;
    if (dd > maxDD) maxDD = dd;

    if (t.result === 'TP') wins++;

    const bucket = capital === MAX_CAPITAL ? 'max' : capital === MID_CAPITAL ? 'mid' : 'min';
    bySize[bucket].n++;
    if (t.result === 'TP') bySize[bucket].wins++;
    bySize[bucket].pnl += tradePnl;
  }

  return {
    trades: records.length,
    wins,
    totalPnl,
    maxDD,
    changed,
    bySize,
  };
}

// ─── Output ───────────────────────────────────────────────────────────────────

function sep(c = '═', n = 76): string { return c.repeat(n); }

function printStrategy(label: string, s: StrategyStats, ref?: StrategyStats): void {
  const wr   = (s.wins / s.trades * 100).toFixed(1);
  const dPnl = ref ? ` (Δ${(s.totalPnl - ref.totalPnl) >= 0 ? '+' : ''}$${(s.totalPnl - ref.totalPnl).toFixed(0)})` : '';
  const dDD  = ref ? ` (Δ${(s.maxDD - ref.maxDD) >= 0 ? '+' : ''}$${(s.maxDD - ref.maxDD).toFixed(0)})` : '';

  console.log(`\n  ${label}`);
  console.log(`  ${'─'.repeat(60)}`);
  console.log(`  Trades:       ${s.trades}  |  WR: ${wr}%`);
  console.log(`  PnL total:    $${s.totalPnl.toFixed(0).padStart(8)}${dPnl}`);
  console.log(`  Max Drawdown: $${s.maxDD.toFixed(0).padStart(8)}${dDD}`);
  if (ref) console.log(`  Ops cambiadas vs A: ${s.changed} (${(s.changed / s.trades * 100).toFixed(1)}%)`);

  console.log(`\n  Distribución sizing:`);
  const sMin = s.bySize.min, sMid = s.bySize.mid, sMax = s.bySize.max;
  const wrMin = sMin.n ? (sMin.wins / sMin.n * 100).toFixed(1) : '—';
  const wrMid = sMid.n ? (sMid.wins / sMid.n * 100).toFixed(1) : '—';
  const wrMax = sMax.n ? (sMax.wins / sMax.n * 100).toFixed(1) : '—';
  console.log(`  ${'Tramo'.padEnd(8)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL$'.padStart(9)}`);
  console.log(`  ${'─'.repeat(32)}`);
  console.log(`  ${'$25'.padEnd(8)} ${String(sMin.n).padStart(5)} ${wrMin.padStart(6)} ${('$' + sMin.pnl.toFixed(0)).padStart(9)}`);
  console.log(`  ${'$38'.padEnd(8)} ${String(sMid.n).padStart(5)} ${wrMid.padStart(6)} ${('$' + sMid.pnl.toFixed(0)).padStart(9)}`);
  console.log(`  ${'$50'.padEnd(8)} ${String(sMax.n).padStart(5)} ${wrMax.padStart(6)} ${('$' + sMax.pnl.toFixed(0)).padStart(9)}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${sep()}`);
  console.log(' IC Matrix — BTC Context Sizing (A vs B vs C)');
  console.log(' A: sizing por score actual  |  B: score + BTC FS boost  |  C: BTC FS → max siempre');
  console.log(` OOS: 2024-06-01 → hoy  |  C0+FG+RSI≥65+score≥4  |  ${LEVERAGE}x`);
  console.log(` Capital: $25/$38/$50  |  Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(sep());

  // BTC 1h
  process.stdout.write('\n  Fetching BTC 1h... ');
  const btcBars = await fetchCandles('BTCUSDT', '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
  const btcMap  = buildBtcMap(btcBars);
  console.log(`${btcBars.length} barras`);

  const allRecords: TradeResult[] = [];

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const result = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL,
      scoreMin: 4,
      captureFeatures: false,
    });

    let count = 0;
    for (const trade of result.resolved) {
      const btc = lookupBtc(trade.ts, btcMap);
      allRecords.push({
        ts:       trade.ts,
        dir:      trade.dir,
        result:   trade.result,
        score:    trade.signal.score,
        btc,
        slDistPct: trade.sim.slDistPct,
      });
      count++;
    }
    console.log(`${count} trades`);
  }

  // Ordenar por timestamp para drawdown correcto
  allRecords.sort((a, b) => a.ts - b.ts);

  console.log(`\n  Total trades resueltos: ${allRecords.length}`);

  // ── Simular las tres estrategias ──────────────────────────────────────────
  const statsA = simulate(allRecords, sizeA);
  const statsB = simulate(allRecords, sizeB, sizeA);
  const statsC = simulate(allRecords, sizeC, sizeA);

  // ── Output ────────────────────────────────────────────────────────────────
  console.log(`\n${sep()}`);
  console.log(' RESULTADOS — PnL acumulado y drawdown por estrategia');
  console.log(sep());

  printStrategy('ESTRATEGIA A — Producción actual (baseline)', statsA);
  printStrategy('ESTRATEGIA B — Score + BTC FS boost (+1/+2)', statsB, statsA);
  printStrategy('ESTRATEGIA C — BTC FS activo → $50 siempre', statsC, statsA);

  // ── Tabla comparativa rápida ──────────────────────────────────────────────
  console.log(`\n${sep()}`);
  console.log(' TABLA COMPARATIVA');
  console.log(sep());
  console.log(`  ${'Estrategia'.padEnd(12)} ${'PnL $'.padStart(10)} ${'Max DD $'.padStart(10)} ${'DD/PnL'.padStart(8)} ${'Ops↑'.padStart(6)}`);
  console.log(`  ${'─'.repeat(52)}`);

  for (const [label, s, ref] of [
    ['A (actual)', statsA, null],
    ['B (btc boost)', statsB, statsA],
    ['C (btc max)', statsC, statsA],
  ] as [string, StrategyStats, StrategyStats | null][]) {
    const ddRatio = s.totalPnl > 0 ? (s.maxDD / s.totalPnl * 100).toFixed(1) + '%' : '—';
    const changed = ref ? String(s.changed) : '—';
    const pnlDelta = ref ? ` (${(s.totalPnl - ref.totalPnl) >= 0 ? '+' : ''}$${(s.totalPnl - ref.totalPnl).toFixed(0)})` : '';
    console.log(
      `  ${label.padEnd(14)}` +
      ` $${s.totalPnl.toFixed(0).padStart(8)}${pnlDelta.padEnd(12)}` +
      ` $${s.maxDD.toFixed(0).padStart(8)}` +
      ` ${ddRatio.padStart(8)}` +
      ` ${changed.padStart(6)}`
    );
  }

  console.log(`\n${sep()}`);
  console.log(' CÓMO LEER:');
  console.log('  - PnL mayor con DD/PnL similar o menor → estrategia dominante');
  console.log('  - DD/PnL: cuánto del PnL total llegó a estar en riesgo en el peor momento');
  console.log('  - Ops↑: cuántas operaciones subieron de capital vs A');
  console.log('  - Si B ≈ A: el boost de score no mueve el sizing suficiente');
  console.log('  - Si C >> A con DD razonable: BTC FS activo justifica capital máximo');
  console.log(sep());
}

main().catch((err) => {
  console.error('\n[ERROR]', err.message, '\n', err.stack);
  process.exit(1);
});
