/**
 * tests/mfs-1m-validation.ts
 *
 * Mesa de laboratorio — MFS-1m (Mini Failure Swing en 1 minuto).
 *
 * Objetivo: validar el mecanismo propuesto sobre los 9 casos reales de SL_HIT
 * del histórico IC Matrix (jun-2026) que tienen entry_price válido.
 *
 * Metodología:
 *   - Descarga klines 1m a .cache/ por cada caso (fapi.binance.com)
 *   - Identifica la ventana del Trigger que generó la entrada real
 *     (15m candle que contiene ts_open)
 *   - Simula MFS-1m tick a tick: activationRsi1m → miniPeak → FairPoint
 *   - Reporta si el MFS habría BLOQUEADO la entrada antes de ts_open
 *
 * Parámetros primera corrida:
 *   RSI_PERIOD = 7  (más responsivo para mini swings de 3-7 velas)
 *   DELTA_MIN  = 3pp fijo (luego dinámico según drop_15m)
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/mfs-1m-validation.ts
 */

import { fetchCandles } from '../framework/data/fetcher';

// ─── Tipos locales ─────────────────────────────────────────────────────────────

interface Candle1m {
  ts: number;
  c: number;
}

// ─── Casos SL_HIT válidos del histórico real ──────────────────────────────────
// Excluidos: RENDER 06-09 y DOT 06-09 (entry_price no capturado: "0.000")

interface Case {
  label: string;
  symbol: string;
  tsSignalMs: number; // ts_signal del JSON
  tsOpenMs: number;   // ts_open del JSON — momento real de entrada
  entryPrice: number;
  exitPrice: number;
}

const CASES: Case[] = [
  {
    label: 'SOL 06-10',
    symbol: 'SOLUSDT',
    tsSignalMs: new Date('2026-06-10T13:00:30.374Z').getTime(),
    tsOpenMs:   new Date('2026-06-10T14:02:10.209Z').getTime(),
    entryPrice: 64.84,
    exitPrice:  65.19,
  },
  {
    label: 'OP 06-10',
    symbol: 'OPUSDT',
    tsSignalMs: new Date('2026-06-10T13:00:33.449Z').getTime(),
    tsOpenMs:   new Date('2026-06-10T14:18:13.458Z').getTime(),
    entryPrice: 0.0952,
    exitPrice:  0.0961,
  },
  {
    label: 'CRV 06-10',
    symbol: 'CRVUSDT',
    tsSignalMs: new Date('2026-06-10T13:38:06.483Z').getTime(),
    tsOpenMs:   new Date('2026-06-10T15:17:08.487Z').getTime(),
    entryPrice: 0.2118,
    exitPrice:  0.2137,
  },
  {
    label: 'NEAR 06-13',
    symbol: 'NEARUSDT',
    tsSignalMs: new Date('2026-06-13T06:00:30.692Z').getTime(),
    tsOpenMs:   new Date('2026-06-13T07:59:06.905Z').getTime(),
    entryPrice: 2.023,
    exitPrice:  2.048,
  },
  {
    label: 'NEAR 06-14',
    symbol: 'NEARUSDT',
    tsSignalMs: new Date('2026-06-14T16:00:30.608Z').getTime(),
    tsOpenMs:   new Date('2026-06-14T17:06:07.780Z').getTime(),
    entryPrice: 2.084,
    exitPrice:  2.099,
  },
  {
    label: 'TIA 06-14',
    symbol: 'TIAUSDT',
    tsSignalMs: new Date('2026-06-14T18:44:41.237Z').getTime(),
    tsOpenMs:   new Date('2026-06-14T19:56:10.017Z').getTime(),
    entryPrice: 0.3381,
    exitPrice:  0.3419,
  },
  {
    label: 'SEI 06-20',
    symbol: 'SEIUSDT',
    tsSignalMs: new Date('2026-06-20T04:00:34.598Z').getTime(),
    tsOpenMs:   new Date('2026-06-20T05:34:30.120Z').getTime(),
    entryPrice: 0.05389,
    exitPrice:  0.05457,
  },
  {
    label: 'RUNE 06-20',
    symbol: 'RUNEUSDT',
    tsSignalMs: new Date('2026-06-20T05:00:35.061Z').getTime(),
    tsOpenMs:   new Date('2026-06-20T05:35:26.476Z').getTime(),
    entryPrice: 0.3926,
    exitPrice:  0.3975,
  },
  {
    label: 'BNB 06-22',
    symbol: 'BNBUSDT',
    tsSignalMs: new Date('2026-06-23T00:00:37.291Z').getTime(),
    tsOpenMs:   new Date('2026-06-23T01:48:07.157Z').getTime(),
    entryPrice: 589.22,
    exitPrice:  592.19,
  },
];

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

function calcRsiArray(closes: number[], period: number): number[] {
  const result = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return result;

  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period;
  al /= period;
  result[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

// ─── MFS-1m simulator ─────────────────────────────────────────────────────────

interface MfsState {
  activationRsi1m: number;
  miniPeak1m: number;
  miniRallyConfirmed: boolean;
  mfsConfirmed: boolean;
  mfsConfirmedAtMin: number | null;
  mfsConfirmedPrice: number | null;
  fairPoint: number;
  deltaAchieved: number;
}

interface SimResult {
  // Estado del MFS al momento exacto de la entrada real (ts_open)
  atEntry: MfsState;
  // Estado del MFS al final de la ventana del Trigger (si no entró antes)
  atWindowEnd: MfsState;
  // RSI 1m en el tick de entrada real
  rsiAtEntry: number;
  // ¿MFS bloqueó la entrada? (no confirmado en ts_open)
  blockedEntry: boolean;
  // Si bloqueó: ¿se habría confirmado después? ¿a qué precio?
  confirmedAfterEntry: boolean;
  confirmedAfterMin: number | null;
  confirmedAfterPrice: number | null;
  // Ventana del Trigger
  windowStartMs: number;
  windowEndMs: number;
}

function simulateMfs(
  candles: Candle1m[],
  rsiArr: number[],
  tsOpenMs: number,
  deltaMin: number,
): SimResult {
  const MS_15M = 15 * 60_000;
  const windowStartMs = Math.floor(tsOpenMs / MS_15M) * MS_15M;
  const windowEndMs   = windowStartMs + MS_15M;

  const startIdx = candles.findIndex(c => c.ts >= windowStartMs);
  const entryIdx = candles.findIndex(c => c.ts >= tsOpenMs);

  const emptyState = (): MfsState => ({
    activationRsi1m: 0, miniPeak1m: 0, miniRallyConfirmed: false,
    mfsConfirmed: false, mfsConfirmedAtMin: null, mfsConfirmedPrice: null,
    fairPoint: 0, deltaAchieved: 0,
  });

  if (startIdx < 0 || entryIdx < 0) {
    return {
      atEntry: emptyState(), atWindowEnd: emptyState(), rsiAtEntry: 0,
      blockedEntry: false, confirmedAfterEntry: false,
      confirmedAfterMin: null, confirmedAfterPrice: null,
      windowStartMs, windowEndMs,
    };
  }

  const activationRsi1m = rsiArr[startIdx];

  // Si activation ya >= 55 (zona alta SHORT), miniRallyConfirmed desde el tick 0
  let miniPeak1m = activationRsi1m;
  let miniRallyConfirmed = activationRsi1m >= 55;
  let mfsConfirmed = false;
  let mfsConfirmedAtMin: number | null = null;
  let mfsConfirmedPrice: number | null = null;

  let stateAtEntry: MfsState | null = null;
  let confirmedAfterEntry = false;
  let confirmedAfterMin: number | null = null;
  let confirmedAfterPrice: number | null = null;
  let entryPassed = false;

  for (let i = startIdx; i < candles.length && candles[i].ts < windowEndMs; i++) {
    const rsi = rsiArr[i];
    const minFromStart = Math.round((candles[i].ts - windowStartMs) / 60_000);

    // Capturar estado justo antes de que llegue la entrada real
    if (!entryPassed && candles[i].ts >= tsOpenMs) {
      entryPassed = true;
      stateAtEntry = {
        activationRsi1m,
        miniPeak1m,
        miniRallyConfirmed,
        mfsConfirmed,
        mfsConfirmedAtMin,
        mfsConfirmedPrice,
        fairPoint: (miniPeak1m + activationRsi1m) / 2,
        deltaAchieved: miniPeak1m - activationRsi1m,
      };
    }

    // Actualizar mini peak
    if (rsi > miniPeak1m) miniPeak1m = rsi;

    // Rally confirmado
    if (!miniRallyConfirmed && (miniPeak1m - activationRsi1m) >= deltaMin) {
      miniRallyConfirmed = true;
    }

    // FairPoint y confirmación MFS
    if (miniRallyConfirmed && !mfsConfirmed) {
      const fp = (miniPeak1m + activationRsi1m) / 2;
      if (rsi <= fp) {
        mfsConfirmed = true;
        mfsConfirmedAtMin = minFromStart;
        mfsConfirmedPrice = candles[i].c;
        // Si ya pasó la entrada real: MFS se confirmó después
        if (entryPassed && !confirmedAfterEntry) {
          confirmedAfterEntry = true;
          confirmedAfterMin   = minFromStart;
          confirmedAfterPrice = candles[i].c;
        }
      }
    }
  }

  if (!stateAtEntry) {
    stateAtEntry = {
      activationRsi1m, miniPeak1m, miniRallyConfirmed, mfsConfirmed,
      mfsConfirmedAtMin, mfsConfirmedPrice,
      fairPoint: (miniPeak1m + activationRsi1m) / 2,
      deltaAchieved: miniPeak1m - activationRsi1m,
    };
  }

  const atWindowEnd: MfsState = {
    activationRsi1m, miniPeak1m, miniRallyConfirmed, mfsConfirmed,
    mfsConfirmedAtMin, mfsConfirmedPrice,
    fairPoint: (miniPeak1m + activationRsi1m) / 2,
    deltaAchieved: miniPeak1m - activationRsi1m,
  };

  return {
    atEntry: stateAtEntry,
    atWindowEnd,
    rsiAtEntry: rsiArr[entryIdx],
    blockedEntry: !stateAtEntry.mfsConfirmed,
    confirmedAfterEntry,
    confirmedAfterMin,
    confirmedAfterPrice,
    windowStartMs,
    windowEndMs,
  };
}

// ─── Helpers de formato ────────────────────────────────────────────────────────

function fmtMs(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + ' UTC';
}

function fmtPct(a: number, b: number): string {
  return ((Math.abs(b - a) / a) * 100).toFixed(2) + '%';
}

// ─── Main ─────────────────────────────────────────────────────────────────────

const RSI_PERIOD = 7;
const DELTA_MIN  = 3; // pp — primera corrida con valor fijo; luego = drop_15m × 0.5

async function main() {
  console.log('\n' + '═'.repeat(70));
  console.log(' MFS-1m VALIDATION — Mesa de laboratorio  (9 casos SL_HIT reales)');
  console.log(` RSI period: ${RSI_PERIOD}  |  Δ_min: ${DELTA_MIN}pp fijo`);
  console.log('═'.repeat(70));

  let blocked = 0;
  let blockedAndConfirmedLater = 0;

  for (const c of CASES) {
    process.stdout.write(`\n▶ ${c.label} (${c.symbol}) — descargando 1m... `);

    // Fetch: desde 25min antes del ts_signal (warmup RSI) hasta 45min post-entrada
    const fromMs = c.tsSignalMs - 25 * 60_000;
    const toMs   = c.tsOpenMs   + 45 * 60_000;
    const candles = await fetchCandles(c.symbol, '1m', fromMs, toMs, false);
    const closes  = candles.map(k => k.c);
    const rsiArr  = calcRsiArray(closes, RSI_PERIOD);
    const candles1m: Candle1m[] = candles.map(k => ({ ts: k.ts, c: k.c }));

    console.log(`${candles.length} velas`);

    const r = simulateMfs(candles1m, rsiArr, c.tsOpenMs, DELTA_MIN);
    const { atEntry: s } = r;
    const slPct = fmtPct(c.entryPrice, c.exitPrice);

    console.log(`  Ventana Trigger:      ${fmtMs(r.windowStartMs)} → ${fmtMs(r.windowEndMs)}`);
    console.log(`  ts_open:              ${fmtMs(c.tsOpenMs)}`);
    console.log(`  ─────────────────────────────────────────────`);
    console.log(`  activationRsi1m:      ${s.activationRsi1m.toFixed(1)}`);
    console.log(`  miniPeak1m:           ${s.miniPeak1m.toFixed(1)}  (Δ alcanzado: ${s.deltaAchieved.toFixed(1)}pp / req ${DELTA_MIN}pp)`);
    console.log(`  miniRallyConfirmed:   ${s.miniRallyConfirmed}`);
    console.log(`  FairPoint:            ${s.fairPoint.toFixed(1)}`);
    console.log(`  mfsConfirmed@entry:   ${s.mfsConfirmed}`);
    console.log(`  RSI 1m en entrada:    ${r.rsiAtEntry.toFixed(1)}`);
    console.log(`  Entry real:           ${c.entryPrice}  →  SL: ${c.exitPrice}  (${slPct} en contra)`);

    if (r.blockedEntry) {
      blocked++;
      if (r.confirmedAfterEntry) {
        blockedAndConfirmedLater++;
        console.log(`  → 🛡  BLOQUEADO — MFS se habría confirmado ${r.confirmedAfterMin}min después @ ${r.confirmedAfterPrice}`);
        console.log(`     (entrada alternativa habría sido ${r.confirmedAfterPrice} vs real ${c.entryPrice})`);
      } else {
        console.log(`  → 🛡  BLOQUEADO — MFS nunca se confirmó en esta ventana`);
        console.log(`     (Trigger expiraría → FS re-evalúa próxima vela 15m)`);
      }
    } else {
      console.log(`  → ⚠️  HUBIERA ENTRADO igual (mfsConfirmed antes de ts_open)`);
      console.log(`     (MFS confirmado @ min ${s.mfsConfirmedAtMin} precio ${s.mfsConfirmedPrice})`);
    }
  }

  console.log('\n' + '═'.repeat(70));
  console.log(' RESUMEN FINAL');
  console.log('═'.repeat(70));
  console.log(` Total casos SL_HIT:       ${CASES.length}`);
  console.log(` MFS habría BLOQUEADO:     ${blocked}/${CASES.length}`);
  console.log(` De esos, MFS luego OK:    ${blockedAndConfirmedLater} (entrada posterior potencialmente mejor)`);
  console.log(` No bloqueados:            ${CASES.length - blocked} (habrían entrado igual)`);
  console.log('═'.repeat(70) + '\n');
}

main().catch(console.error);
