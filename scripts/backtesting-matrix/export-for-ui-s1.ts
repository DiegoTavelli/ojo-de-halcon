/**
 * export-for-ui-s1.ts
 *
 * Exporta a la UI el modelo con SOLO la capa S1 (MACD+EMA score≥2, 4h).
 * Sin gates de producción ni filtros adicionales — solo el filtro directional
 * validado en h119/h122 (WR=68% OOS en SHORT y LONG).
 *
 * Objetivo: visualizar en la UI que el filtro S1 solo ya produce ~68% WR,
 * como base para agregar S2 encima.
 *
 * Uso:
 *   ts-node --transpile-only export-for-ui-s1.ts --symbol=ETHUSDT
 *   ts-node --transpile-only export-for-ui-s1.ts --symbol=SOLUSDT
 *   ts-node --transpile-only export-for-ui-s1.ts --symbol=AVAXUSDT
 *
 * Escribe a los MISMOS archivos en public/matrix/ → la UI carga lo que esté ahí.
 * Para volver al modelo producción: correr export-for-ui.ts.
 */

import * as fs   from 'fs';
import * as path from 'path';

import { fetchCandles }                          from './framework/data/fetcher';
import { fetch1mWindow }                         from './framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap }  from './framework/data/context-builder';
import { scanSignals }                           from './framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, freshRsi15m, closedClosesUntil } from './framework/engine/sim-1m';
import { evaluateM1A, evaluateCIMA }             from './framework/engine/gates';
import { calcWilderRsi }                         from './framework/indicators/index';
import { IC_TABLES }                             from '../motor/src/ic-matrix/ic-matrix.config';

// ── Alineación a vela 4h ─────────────────────────────────────────────────────
const H4 = 14_400_000;
function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── CLI args ─────────────────────────────────────────────────────────────────

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v]=a.replace('--','').split('='); return [k,v.join('=')]; }));
const SYMBOL = ((args.symbol ?? 'ETHUSDT') as string).toUpperCase();
const FROM   = args.from
  ? new Date(args.from + 'T00:00:00Z').getTime()
  : new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const IS_END = new Date('2024-06-01T00:00:00Z').getTime() + 365 * 86_400_000; // 2025-06-01

// S1 threshold (validado h119/h122)
const S1_THRESHOLD = 2;

// ── Funciones de voto S1 (idénticas a h119/h122) ─────────────────────────────

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2;
    if (distPct < -1) return +1;
    if (distPct <  0) return  0;
    return -1;
  } else {
    if (distPct >  3) return +2;
    if (distPct >  1) return +1;
    if (distPct > -1) return  0;
    if (distPct > -3) return -1;
    return -2;
  }
}

function s1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  const hist  = ctx4h.macdHist      ?? 0;
  const slope = ctx4h.macdHistSlope ?? 0;  // campo real en context-builder
  const dist  = ctx4h.ema4hDistPct  ?? 0;
  return macdVote(hist, slope, dir) + emaVote(dist, dir);
}

// ── Sim 1m por trade ─────────────────────────────────────────────────────────

type RsiPoint = { time: number; value: number };

type Sim1mResult = {
  fillPrice: number; fillTs: number;
  slPrice: number;   tpPrice: number;
  exitPrice: number; exitTs: number;
  outcome: string;
  candles: [number, number, number, number, number][];
  rsi1mRaw:    RsiPoint[];
  rsi15mFresh: RsiPoint[];
} | undefined;

function buildSim1m(
  sig: ReturnType<typeof scanSignals>[number],
  bars15m: { ts: number; o: number; h: number; l: number; c: number; v: number }[],
  bars1m:  { ts: number; o: number; h: number; l: number; c: number; v: number }[],
  rsi1mByTs: Map<number, number>,
): Sim1mResult {
  if (!bars1m.length) return undefined;

  const result = runTrigger(sig, bars15m, bars1m, DEFAULT_SIM_PARAMS);
  if (result.result !== 'ENTERED') return undefined;

  const wf = walkForward1m(
    sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
    bars1m, DEFAULT_SIM_PARAMS,
  );

  const winFrom = sig.m1Bar.ts - 30 * 60_000;
  const winTo   = (wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs)) + 5 * 60_000;
  const windowBars = bars1m.filter(b => b.ts >= winFrom && b.ts <= winTo);
  const candles = windowBars.map(b => [b.ts, b.o, b.h, b.l, b.c] as [number, number, number, number, number]);

  const rsi1mRaw: RsiPoint[]    = [];
  const rsi15mFresh: RsiPoint[] = [];

  for (const bar of windowBars) {
    const timeS = Math.floor(bar.ts / 1000);
    const raw = rsi1mByTs.get(bar.ts);
    if (raw !== undefined && !isNaN(raw)) rsi1mRaw.push({ time: timeS, value: +raw.toFixed(2) });
    const closed15m = closedClosesUntil(bars15m as any, bar.ts);
    const fresh = freshRsi15m(bar.ts, closed15m, [bar as any]);
    if (!isNaN(fresh)) rsi15mFresh.push({ time: timeS, value: +fresh.toFixed(2) });
  }

  return {
    fillPrice: result.fillPrice,
    fillTs:    result.fillTs,
    slPrice:   result.slPrice,
    tpPrice:   result.tpPrice,
    exitPrice: wf.exitPrice ?? result.fillPrice,
    exitTs:    wf.exitTs    ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs),
    outcome:   wf.outcome,
    candles,
    rsi1mRaw,
    rsi15mFresh,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n  [export-for-ui-s1] ${SYMBOL} — modelo S1 MACD+EMA score≥${S1_THRESHOLD}`);
  console.log(`  ${new Date(FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}\n`);

  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, false);

  console.log(`  Cargando velas 1m desde caché...`);
  const bars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const rsi1hArr  = calcWilderRsi(bars1h.map(b => b.c), 14);
  const rsi1mArr  = calcWilderRsi(bars1m.map(b => b.c), 14);
  const rsi1mByTs = new Map<number, number>(bars1m.map((b, i) => [b.ts, rsi1mArr[i]]));

  const signals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
    symbol: SYMBOL, icTables: IC_TABLES as any,
  });

  interface TradeExport {
    id: number;
    isOos: 'IS' | 'OOS';
    direction: 'SHORT' | 'LONG';
    mechanism: 'M1A' | 'CIMA';
    icTableGateOk?: boolean;
    s1Score: number;
    entryTs: number;
    exitTs: number;
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    exitPrice: number;
    result: 'TP' | 'SL' | 'LOCK';
    bars: number;
    pnlPct: number;
    icSignal: { s1: string; ic4h: number; icir: number; n: number; rsi1hAtSignal: number; capital: number; };
    lupa: {
      score: number; threshold: number; boosted: boolean; rsi1h: number;
      rsiScore: number; peakScore: number; timingScore: number;
      slopeScore: number; wickScore: number; rsi4hScore: number;
      macdComboA: number; peakFlipPenalty: number;
      breakdown?: string; anchorFired?: boolean; tierLabel?: string;
      capitalRatio?: number; rsi1hNorm?: number;
    };
    failureSwing: { m1Rsi: number; m1Price: number; m1Ts: number; };
    sim1m?: {
      fillPrice: number; fillTs: number;
      slPrice: number;   tpPrice: number;
      exitPrice: number; exitTs: number;
      outcome: string;
      candles: [number, number, number, number, number][];
      rsi1mRaw:    RsiPoint[];
      rsi15mFresh: RsiPoint[];
    };
  }

  const trades: TradeExport[] = [];
  let id = 1;
  let busyUntil = 0; // compartido — igual que h122

  for (const sig of signals) {
    // ── Gate producción: M1A o CIMA debe pasar (igual que h122 línea 141) ─
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;

    // No-overlap — busyUntil compartido como en h122
    if (sig.ts < busyUntil) continue;

    // ── Gate S1: macdHistSlope correcto, igual que h122 línea 164 ─────────
    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;
    const score = s1Score(ctx4h, sig.dir);
    if (score < S1_THRESHOLD) continue;

    // ── Simulación 1m — fuente de verdad ────────────────────────────────
    const sim1m = buildSim1m(sig, bars15m, bars1m, rsi1mByTs);
    if (!sim1m) continue;
    if (sim1m.outcome !== 'TP' && sim1m.outcome !== 'SL' && sim1m.outcome !== 'LOCK') continue;

    busyUntil = sim1m.exitTs;

    const entryTs    = sim1m.fillTs;
    const exitTs     = sim1m.exitTs;
    const entryPrice = sim1m.fillPrice;
    const exitPrice  = sim1m.exitPrice;
    const tpPrice    = sim1m.tpPrice;
    const slPrice    = sim1m.slPrice;
    const result     = sim1m.outcome as 'TP' | 'SL' | 'LOCK';
    const bars       = (exitTs - entryTs) / (15 * 60_000);
    const pnlPct     = (result === 'TP' || result === 'LOCK')
      ? Math.abs(exitPrice - entryPrice) / entryPrice * 100
      : -Math.abs(exitPrice - entryPrice) / entryPrice * 100;

    trades.push({
      id: id++,
      isOos:     sig.ts >= IS_END ? 'OOS' : 'IS',
      direction: sig.dir,
      mechanism: sig.mechanism as 'M1A' | 'CIMA',
      icTableGateOk: sig.icTableGateOk,
      s1Score:   score,
      entryTs, exitTs, entryPrice, tpPrice, slPrice, exitPrice,
      result, bars, pnlPct,
      icSignal: {
        s1:              ctx4h.s1 as any ?? '',
        ic4h:            ctx4h.macdHist ?? 0,
        icir:            0,
        n:               0,
        rsi1hAtSignal:   sig.ctx1h.rsi,
        capital:         0,
      },
      lupa: {
        score: 0, threshold: 0, boosted: false, rsi1h: sig.ctx1h.rsi,
        rsiScore: 0, peakScore: 0, timingScore: 0,
        slopeScore: 0, wickScore: 0, rsi4hScore: 0,
        macdComboA: 0, peakFlipPenalty: 0,
        breakdown: `S1_score=${score} (macd+ema)`,
        tierLabel: `S1≥${S1_THRESHOLD}`,
      },
      failureSwing: { m1Rsi: sig.m1Rsi, m1Price: sig.m1Bar.c, m1Ts: sig.ts },
      sim1m,
    });
  }

  trades.sort((a, b) => a.entryTs - b.entryTs);
  trades.forEach((t, i) => { t.id = i + 1; });

  // ── Candles CSV ───────────────────────────────────────────────────────────

  const relevantBars = bars15m.filter(b => b.ts >= FROM);
  const csvLines = ['timestamp,open,high,low,close,volume'];
  for (const b of relevantBars) {
    csvLines.push(`${b.ts},${b.o},${b.h},${b.l},${b.c},${b.v}`);
  }

  // ── Velas 1h y RSI 1h (para vista Wave) ──────────────────────────────────

  const candles1h = bars1h
    .filter(b => b.ts >= FROM)
    .map(b => [b.ts, b.o, b.h, b.l, b.c] as [number, number, number, number, number]);

  const rsi1hForUi = bars1h
    .filter(b => b.ts >= FROM)
    .map((b) => {
      const idx = bars1h.indexOf(b);
      const v = rsi1hArr[idx];
      return isNaN(v) ? null : { time: Math.floor(b.ts / 1000), value: +v.toFixed(2) };
    })
    .filter((x): x is { time: number; value: number } => x !== null);

  // ── Output ────────────────────────────────────────────────────────────────

  const outDir = path.resolve(__dirname, '../../../../binance bot/binance-front/public/matrix');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const tradesPath  = path.join(outDir, `matrix-backtest-${SYMBOL}.json`);
  const candlesPath = path.join(outDir, `matrix-candles-${SYMBOL}.csv`);

  const output = {
    symbol:      SYMBOL,
    model:       `S1_MACD_EMA_score_gte_${S1_THRESHOLD}`,
    generatedAt: Date.now(),
    fromTs:      FROM,
    toTs:        TO,
    isEndTs:     IS_END,
    trades,
    candles1h,
    rsi1h: rsi1hForUi,
  };

  fs.writeFileSync(tradesPath,  JSON.stringify(output, null, 2));
  fs.writeFileSync(candlesPath, csvLines.join('\n'));

  // ── Resumen consola ───────────────────────────────────────────────────────

  const isT  = trades.filter(t => t.isOos === 'IS');
  const oosT = trades.filter(t => t.isOos === 'OOS');
  const wr = (t: typeof trades) =>
    t.length ? ((t.filter(x => x.result === 'TP' || x.result === 'LOCK').length / t.length) * 100).toFixed(1) : '-';

  console.log(`  ✅ ${SYMBOL}`);
  console.log(`     Total : ${trades.length} trades | WR=${wr(trades)}%`);
  console.log(`     IS    : ${isT.length} trades  | WR=${wr(isT)}%`);
  console.log(`     OOS   : ${oosT.length} trades  | WR=${wr(oosT)}%`);
  console.log(`     SHORT : ${trades.filter(t=>t.direction==='SHORT').length} | LONG: ${trades.filter(t=>t.direction==='LONG').length}`);
  console.log(`     CIMA  : ${trades.filter(t=>t.mechanism==='CIMA').length} | M1A: ${trades.filter(t=>t.mechanism==='M1A').length}`);
  console.log(`  → ${tradesPath}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
