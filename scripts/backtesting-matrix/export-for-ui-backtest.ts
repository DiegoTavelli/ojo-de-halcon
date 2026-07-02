/**
 * export-for-ui-backtest.ts
 *
 * Versión de integración continua — muestra el universo limpio (h110 y sucesores).
 * Sin gates de producción: FS actúa casi solo, solo filtro mínimo de CIMA effectiveDrop≥5.
 *
 * NO TOCAR export-for-ui.ts — ese archivo es para el modelo producción validado visualmente.
 * Este archivo es para pruebas en curso en mesa de trabajo.
 *
 * Escribe a los MISMOS archivos en public/matrix/ → la UI carga lo que esté ahí.
 * Para volver al modelo producción: correr export-for-ui.ts.
 *
 * Uso:
 *   ts-node --transpile-only export-for-ui-backtest.ts --symbol=ETHUSDT
 *   ts-node --transpile-only export-for-ui-backtest.ts --symbol=SOLUSDT
 */

import * as fs   from 'fs';
import * as path from 'path';

import { fetchCandles }                  from './framework/data/fetcher';
import { fetch1mWindow }                   from './framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from './framework/data/context-builder';
import { scanSignals }                      from './framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, freshRsi15m, closedClosesUntil } from './framework/engine/sim-1m';
import { calcWilderRsi }                   from './framework/indicators/index';
import { IC_TABLES }                        from '../motor/src/ic-matrix/ic-matrix.config';

// ── CLI args ─────────────────────────────────────────────────────────────────

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v]=a.replace('--','').split('='); return [k,v.join('=')]; }));
const SYMBOL = ((args.symbol ?? 'ETHUSDT') as string).toUpperCase();
const FROM   = args.from
  ? new Date(args.from + 'T00:00:00Z').getTime()
  : new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;

const IS_END = new Date('2024-06-01T00:00:00Z').getTime() + 365 * 86_400_000; // 2025-06-01

// ── Sim 1m por trade ─────────────────────────────────────────────────────────

type RsiPoint = { time: number; value: number };

type Sim1mExport = {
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
): Sim1mExport {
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

  const rsi1mRaw: RsiPoint[] = [];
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
  console.log(`\n  [export-for-ui-backtest] ${SYMBOL}  universo limpio (h110)`);
  console.log(`  ${new Date(FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}\n`);

  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, false);

  console.log(`  Cargando velas 1m desde caché...`);
  const bars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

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
    entryTs: number;
    exitTs: number;
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    exitPrice: number;
    result: 'TP' | 'SL' | 'LOCK';
    bars: number;
    pnlPct: number;
    icSignal: {
      s1: string;
      ic4h: number; icir: number; n: number;
      rsi1hAtSignal: number; capital: number;
    };
    lupa: {
      score: number; threshold: number; boosted: boolean; rsi1h: number;
      rsiScore: number; peakScore: number; timingScore: number;
      slopeScore: number; wickScore: number; rsi4hScore: number;
      macdComboA: number; peakFlipPenalty: number;
      breakdown?: string; anchorFired?: boolean; tierLabel?: string;
      capitalRatio?: number; rsi1hNorm?: number;
    };
    failureSwing: { m1Rsi: number; m1Price: number; m1Ts: number; };
    sim1m?: ReturnType<typeof buildSim1m> extends infer T ? Exclude<T, undefined> : never;
  }

  const trades: TradeExport[] = [];
  let id = 1;
  let openUntilTs = 0; // timestamp ms hasta el cual hay una posición abierta

  for (const sig of signals) {
    // ── Una operación a la vez por símbolo (igual que producción) ─────────
    if (sig.ts < openUntilTs) continue;

    // ── Gate mínimo: CIMA requiere effectiveDrop≥5 en zona [48,62)
    // M1A no tiene gate adicional — el scanner ya garantiza RSI≥60+trough+breach
    if (sig.mechanism === 'CIMA') {
      const drop = sig.effectiveDrop ?? 0;
      if (drop < 5) continue;
    }

    // ── Simulación 1m — fuente de verdad para precio de fill y outcome ────
    const sim1m = buildSim1m(sig, bars15m, bars1m, rsi1mByTs);
    if (!sim1m) continue;
    if (sim1m.outcome !== 'TP' && sim1m.outcome !== 'SL' && sim1m.outcome !== 'LOCK') continue;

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

    if (sig.mechanism === 'CIMA') {
      openUntilTs = exitTs;
      trades.push({
        id: id++,
        isOos:     sig.ts >= IS_END ? 'OOS' : 'IS',
        direction: sig.dir,
        mechanism: 'CIMA',
        icTableGateOk: sig.icTableGateOk,
        entryTs, exitTs, entryPrice, tpPrice, slPrice, exitPrice,
        result, bars, pnlPct,
        icSignal: { s1: sig.ctx4h.s1, ic4h: 0, icir: 0, n: 0, rsi1hAtSignal: sig.ctx1h.rsi, capital: 0 },
        lupa: {
          score: 0, threshold: 0, boosted: false, rsi1h: sig.ctx1h.rsi,
          rsiScore: 0, peakScore: 0, timingScore: 0,
          slopeScore: 0, wickScore: 0, rsi4hScore: 0,
          macdComboA: 0, peakFlipPenalty: 0,
          breakdown: `effectiveDrop=${(sig.effectiveDrop ?? 0).toFixed(1)}pp`,
        },
        failureSwing: { m1Rsi: sig.m1Rsi, m1Price: sig.m1Bar.c, m1Ts: sig.ts },
        sim1m,
      });
      continue;
    }

    // M1A
    openUntilTs = exitTs;
    trades.push({
      id: id++,
      isOos:     sig.ts >= IS_END ? 'OOS' : 'IS',
      direction: sig.dir,
      mechanism: 'M1A',
      icTableGateOk: sig.icTableGateOk,
      entryTs, exitTs, entryPrice, tpPrice, slPrice, exitPrice,
      result, bars, pnlPct,
      icSignal: {
        s1: sig.ctx4h.s1, ic4h: sig.ctx4h.macdHist ?? 0,
        icir: 0, n: 0, rsi1hAtSignal: sig.ctx1h.rsi, capital: 0,
      },
      lupa: {
        score: 0, threshold: 0, boosted: false, rsi1h: sig.ctx1h.rsi,
        rsiScore: 0, peakScore: 0, timingScore: 0,
        slopeScore: 0, wickScore: 0, rsi4hScore: 0,
        macdComboA: 0, peakFlipPenalty: 0,
        anchorFired: sig.anchorFired,
        tierLabel: 'universo',
        capitalRatio: undefined,
        rsi1hNorm: undefined,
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

  // ── Output ────────────────────────────────────────────────────────────────

  const outDir = path.resolve(__dirname, '../../../../binance bot/binance-front/public/matrix');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const tradesPath  = path.join(outDir, `matrix-backtest-${SYMBOL}.json`);
  const candlesPath = path.join(outDir, `matrix-candles-${SYMBOL}.csv`);

  const output = {
    symbol: SYMBOL,
    generatedAt: Date.now(),
    fromTs: FROM,
    toTs: TO,
    isEndTs: IS_END,
    trades,
  };

  fs.writeFileSync(tradesPath,  JSON.stringify(output, null, 2));
  fs.writeFileSync(candlesPath, csvLines.join('\n'));

  const nTP   = trades.filter(t => t.result === 'TP').length;
  const nLOCK = trades.filter(t => t.result === 'LOCK').length;
  const nSL   = trades.filter(t => t.result === 'SL').length;
  const wr    = trades.length ? ((nTP + nLOCK) / trades.length * 100).toFixed(1) : '0';
  const nCima = trades.filter(t => t.mechanism === 'CIMA').length;
  const nM1a  = trades.filter(t => t.mechanism === 'M1A').length;
  const wrCima = nCima ? (trades.filter(t => t.mechanism === 'CIMA' && (t.result==='TP'||t.result==='LOCK')).length / nCima * 100).toFixed(1) : '-';
  const wrM1a  = nM1a  ? (trades.filter(t => t.mechanism === 'M1A'  && (t.result==='TP'||t.result==='LOCK')).length / nM1a  * 100).toFixed(1) : '-';
  const nOos  = trades.filter(t => t.isOos === 'OOS').length;
  const wrOos = nOos ? (trades.filter(t => t.isOos === 'OOS' && (t.result==='TP'||t.result==='LOCK')).length / nOos * 100).toFixed(1) : '-';

  console.log(`  ✅ ${SYMBOL}: ${trades.length} trades | WR=${wr}% (TP=${nTP} LOCK=${nLOCK} SL=${nSL})`);
  console.log(`     CIMA: ${nCima} trades WR=${wrCima}% | M1A: ${nM1a} trades WR=${wrM1a}%`);
  console.log(`     OOS: ${nOos} trades WR=${wrOos}%`);
  console.log(`  → ${tradesPath}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
