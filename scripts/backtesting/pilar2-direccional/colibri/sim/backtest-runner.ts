/**
 * backtest-runner.ts — Orquestador del backtest Colibrí con pipeline productivo.
 *
 * Pipeline emulado (idéntico al orden de producción):
 *   1. cfg.filter()          — filtro determinístico per-símbolo
 *   2. Loop 1-min (≤45min):
 *      a. Stale adverso/favorable → ABORT si se supera umbral
 *      b. RsiPattern15m          → si confirms: paso 2c; si no: siguiente minuto
 *      c. check5mDecline         → si confirmed: ENTRY; si no: siguiente minuto
 *   3. Si expira sin entrada → SKIP
 *
 * Uso:
 *   npx tsx sim/backtest-runner.ts --symbol=SOLUSDT [--from=2025-01-01] [--to=2025-12-31]
 *
 * Output: escribe el JSON resultante en public/pilar2/colibri-smcbb-SOLUSDT-trades.json
 * con los campos adicionales:
 *   entry_trigger: '15M' | '5M_A' | '5M_B' | 'SKIP_RSI' | 'SKIP_STALE' | 'SKIP_EXPIRE'
 *   rsiPatternResult: { signal, currentRsi, peakRsi, troughRsi }
 *   decline5mResult:  { path, rsi1, rsi2, rsi3, volRatio, bbPct5m, btcRsi5m }
 *   entryMinute:      minutos desde la señal hasta la entrada (0 = entrada inmediata)
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { COLIBRI_SYMBOLS } from '../../../../motor/src/colibri/colibri.config.ts';
import type { ColibriSignal } from '../../../../motor/src/colibri/colibri.config.ts';

import { buildKlinesCache, getClosedKlinesBefore } from './klines-cache.ts';
import { evaluateRsiPattern, computeAtrFactor, DEFAULT_SIM_PARAMS } from './rsi-pattern.sim.ts';
import type { SimParams } from './rsi-pattern.sim.ts';
import { evaluateDecline5m }                        from './decline-5m.sim.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Configuración ─────────────────────────────────────────────────────────────

const PENDING_MAX_MS  = 45 * 60_000;  // 45 min ventana máxima
const TICK_MS         = 60_000;       // 1 tick = 1 minuto (igual que producción)

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);

const SYMBOL = (args.symbol ?? 'SOLUSDT').toUpperCase();
const FROM   = args.from ?? '2025-05-01';
const TO     = args.to   ?? '2026-05-31';

const fromMs = new Date(FROM + 'T00:00:00Z').getTime();
const toMs   = new Date(TO   + 'T23:59:59Z').getTime();

// ─── Parámetros de simulación (CLI overrides) ──────────────────────────────────
const simParams: SimParams = {
  ...DEFAULT_SIM_PARAMS,
  troughOffset:      args.troughOffset      ? parseInt(args.troughOffset)        : DEFAULT_SIM_PARAMS.troughOffset,
  minRsiDeclineLong: args.minRsiDeclineLong ? parseFloat(args.minRsiDeclineLong) : DEFAULT_SIM_PARAMS.minRsiDeclineLong,
  staleAdversoPct:   args.staleAdversoPct   ? parseFloat(args.staleAdversoPct)   : DEFAULT_SIM_PARAMS.staleAdversoPct,
  staleAtrWeight:    args.staleAtrWeight    ? parseFloat(args.staleAtrWeight)    : DEFAULT_SIM_PARAMS.staleAtrWeight,
  bypass5m:          args.bypass5m === 'true' || args.bypass5m === '1',
  minFreshGap:       args.minFreshGap       ? parseFloat(args.minFreshGap)       : DEFAULT_SIM_PARAMS.minFreshGap,
  volRatioA:         args.volRatioA         ? parseFloat(args.volRatioA)         : DEFAULT_SIM_PARAMS.volRatioA,
  volRatioB:         args.volRatioB         ? parseFloat(args.volRatioB)         : DEFAULT_SIM_PARAMS.volRatioB,
};

// ─── Tipos ─────────────────────────────────────────────────────────────────────

type EntryTrigger =
  | '15M'         // entró directo: RsiPattern confirmó en el primer tick
  | '5M_A'        // entró por pending: 5m Path A
  | '5M_B'        // entró por pending: 5m Path B
  | 'SKIP_RSI'    // 45min expiró sin que RsiPattern confirmara
  | 'SKIP_STALE'  // abortado por stale adverso o favorable
  | 'SKIP_5M';    // RsiPattern confirmó pero 5m nunca confirmó en la ventana

interface TradeResult {
  entry_trigger:    EntryTrigger;
  entryMinute:      number;   // minutos desde señal hasta entrada
  rsiPatternResult: {
    signal:     string;
    currentRsi: number;
    peakRsi:    number;
    troughRsi:  number;
  } | null;
  decline5mResult: {
    path:      string | null;
    rsi1:      number;
    rsi2:      number;
    rsi3:      number;
    volRatio:  number;
    bbPct5m:   number;
    btcRsi5m:  number;
  } | null;
}

// ─── Adaptador al tipo ColibriSignal ───────────────────────────────────────────

/** Convierte un trade del backtest JSON al tipo ColibriSignal que espera cfg.filter() */
function toSignal(t: Record<string, unknown>): ColibriSignal {
  return {
    symbol:    SYMBOL,
    direction: t.direction as 'SHORT' | 'LONG',
    score:     (t.score      as number) ?? 0,
    entry:     (t.entryPrice as number) ?? 0,
    tp:        (t.tpPrice    as number) ?? 0,
    sl:        (t.slPrice    as number) ?? 0,
    volRatio:  (t.volRatio   as number) ?? 1,
    mechaPct:  (t.mechaPct   as number) ?? 0,
    btcBias:   (t.btcBias    as 'BULLISH' | 'BEARISH' | 'NEUTRAL') ?? 'NEUTRAL',
    rsi15m:    (t.rsi15m     as number) ?? 50,
    rsi1h:     (t.rsi1h      as number) ?? 50,
    hourUTC:   (t.hourUTC    as number) ?? 0,
    monthUTC:  (t.monthUTC   as number) ?? 0,
    funding:   0,   // no disponible en backtest
    bb_pct:    0,   // no disponible en backtest
  };
}

/** Timestamp de entrada del trade en ms */
function getSignalTs(t: Record<string, unknown>): number {
  // backtest JSON usa entryTime en segundos unix
  if (typeof t.entryTime === 'number') return t.entryTime * 1000;
  // fallback legacy
  if (typeof t.openTs === 'string') return new Date(t.openTs).getTime();
  return 0;
}

// ─── Simulación del ciclo de pending (1 tick = 1 minuto) ──────────────────────

function simulatePending(
  signal: ColibriSignal,
  signalTs: number,  // ms timestamp de la señal
  klines15m: import('./klines-cache.js').Kline[],
  klines15mSol: import('./klines-cache.js').Kline[],
  klines5m: import('./klines-cache.js').Kline[],
  klines5mBtc: import('./klines-cache.js').Kline[],
  filterScore: number,
  sim: SimParams,
): TradeResult {
  const { direction } = signal;
  const signalPrice          = signal.entry;
  const originalSignalPrice  = signal.entry;
  const expiresAt            = signalTs + PENDING_MAX_MS;

  const atrFactor = computeAtrFactor(klines15m, klines15mSol, signalTs);

  let lastRsiResult: TradeResult['rsiPatternResult'] = null;
  let isFirstTick = true;

  for (let nowMs = signalTs; nowMs <= expiresAt; nowMs += TICK_MS) {
    // ── Evaluación RsiPattern en este tick ──────────────────────────────────
    const rsiEval = evaluateRsiPattern(
      direction,
      klines15m,
      nowMs,
      signalPrice,
      originalSignalPrice,
      filterScore,
      atrFactor,
      sim,
    );

    lastRsiResult = {
      signal:     rsiEval.tag === 'PASS' ? rsiEval.signal : rsiEval.reason,
      currentRsi: rsiEval.currentRsi,
      peakRsi:    rsiEval.peakRsi,
      troughRsi:  rsiEval.troughRsi,
    };

    // ── Stale → abortar ventana ─────────────────────────────────────────────
    if (rsiEval.tag === 'ABORT' &&
       (rsiEval.reason === 'stale_adverso' || rsiEval.reason === 'stale_favorable')) {
      return {
        entry_trigger:    'SKIP_STALE',
        entryMinute:      Math.floor((nowMs - signalTs) / 60_000),
        rsiPatternResult: lastRsiResult,
        decline5mResult:  null,
      };
    }

    // ── RsiPattern confirmó → evaluar 5m (o bypass directo) ────────────────
    if (rsiEval.tag === 'PASS' && rsiEval.signal === 'confirms') {
      const decline = sim.bypass5m
        ? { confirmed: true, path: null, rsi1: 0, rsi2: 0, rsi3: 0, volRatio: 0, bbPct5m: 0, btcRsi5m: 0 }
        : evaluateDecline5m(klines5m, klines5mBtc, nowMs, direction, sim);
      const minutesSinceSignal = Math.floor((nowMs - signalTs) / 60_000);

      if (decline.confirmed) {
        const trigger: EntryTrigger =
          isFirstTick ? '15M' : (sim.bypass5m ? '5M_A' : decline.path === 'A' ? '5M_A' : '5M_B');

        return {
          entry_trigger:    trigger,
          entryMinute:      minutesSinceSignal,
          rsiPatternResult: lastRsiResult,
          decline5mResult: {
            path:     decline.path,
            rsi1:     decline.rsi1,
            rsi2:     decline.rsi2,
            rsi3:     decline.rsi3,
            volRatio: decline.volRatio,
            bbPct5m:  decline.bbPct5m,
            btcRsi5m: decline.btcRsi5m,
          },
        };
      }

      // 5m no confirmó aún — continuar esperando (no abortar, igual que producción)
    }

    isFirstTick = false;
  }

  // ── Ventan expirada ─────────────────────────────────────────────────────────
  // Distinguir si RsiPattern llegó a confirmar alguna vez pero 5m nunca confirmó
  const lastSignal = lastRsiResult?.signal;
  const trigger: EntryTrigger =
    (lastSignal === 'confirms') ? 'SKIP_5M' : 'SKIP_RSI';

  return {
    entry_trigger:    trigger,
    entryMinute:      45,
    rsiPatternResult: lastRsiResult,
    decline5mResult:  null,
  };
}

// ─── Main ──────────────────────────────────────────────────────────────────────

(async () => {
  // Validar símbolo
  const cfg = COLIBRI_SYMBOLS[SYMBOL];
  if (!cfg) {
    console.error(`\n❌ Símbolo no registrado: ${SYMBOL}`);
    console.error(`   Disponibles: ${Object.keys(COLIBRI_SYMBOLS).join(', ')}\n`);
    process.exit(1);
  }

  // Cargar JSON de señales backtest
  const tradesPath = path.resolve(
    __dirname,
    '../../../../../../../binance bot/binance-front/public/pilar2',
    `colibri-smcbb-${SYMBOL}-trades.json`,
  );
  if (!fs.existsSync(tradesPath)) {
    console.error(`\n❌ Trades no encontrados: ${tradesPath}`);
    console.error(`   Generar primero con: colibri-smcbb-backtest.cjs --symbol=${SYMBOL} --export\n`);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(tradesPath, 'utf-8'));
  const allTrades = (Array.isArray(raw) ? raw : raw.trades) as Record<string, unknown>[];

  // Filtrar por rango de fechas
  const trades = allTrades.filter((t) => {
    const ts = getSignalTs(t);
    return ts >= fromMs && ts <= toMs;
  });

  const simLabel = [
    simParams.troughOffset      !== DEFAULT_SIM_PARAMS.troughOffset      ? `trough+${simParams.troughOffset}`           : '',
    simParams.minRsiDeclineLong !== DEFAULT_SIM_PARAMS.minRsiDeclineLong ? `rsiDecline=${simParams.minRsiDeclineLong}`  : '',
    simParams.staleAdversoPct   !== DEFAULT_SIM_PARAMS.staleAdversoPct   ? `stalePct=${simParams.staleAdversoPct}`      : '',
    simParams.staleAtrWeight    !== DEFAULT_SIM_PARAMS.staleAtrWeight    ? `staleAtr=${simParams.staleAtrWeight}`       : '',
    simParams.bypass5m                                                   ? 'bypass5m'                                  : '',
    simParams.volRatioA         !== DEFAULT_SIM_PARAMS.volRatioA         ? `volA=${simParams.volRatioA}`               : '',
    simParams.volRatioB         !== DEFAULT_SIM_PARAMS.volRatioB         ? `volB=${simParams.volRatioB}`               : '',
    simParams.minFreshGap       !== DEFAULT_SIM_PARAMS.minFreshGap       ? `gap=${simParams.minFreshGap}`              : '',
  ].filter(Boolean).join(' ');

  console.log(`\n${'═'.repeat(60)}`);
  console.log(` Colibrí Backtest — Pipeline productivo | ${SYMBOL}`);
  console.log(` Período: ${FROM} → ${TO} | ${trades.length} señales`);
  if (simLabel) console.log(` Params: ${simLabel}`);
  console.log(`${'═'.repeat(60)}\n`);

  // Pre-cargar klines del año
  console.log(' ⬇  Pre-cargando klines históricos...');
  const symbols = [SYMBOL];
  const cache = await buildKlinesCache(symbols, fromMs, toMs);

  const klines15m    = cache.klines15m.get(SYMBOL)!;
  const klines15mSol = cache.klines15m.get('SOLUSDT') ?? klines15m; // para atrFactor
  const klines5m     = cache.klines5m.get(SYMBOL)!;
  const klines5mBtc  = cache.klines5mBtc;

  console.log(` ✅ Cache listo: ${klines15m.length} velas 15m, ${klines5m.length} velas 5m\n`);

  // ── Procesar señales ────────────────────────────────────────────────────────

  const results: Record<string, unknown>[] = [];
  let nEntrada15m = 0, nEntrada5mA = 0, nEntrada5mB = 0;
  let nSkipRsi = 0, nSkipStale = 0, nSkip5m = 0;
  let nSkipFilter = 0;

  for (let i = 0; i < trades.length; i++) {
    const trade = trades[i];
    const signalTs = getSignalTs(trade);

    // Paso 1: filtro per-símbolo
    const signal = toSignal(trade);
    const filterResult = cfg.filter(signal);

    if (!filterResult.approved) {
      nSkipFilter++;
      results.push({
        ...trade,
        entry_trigger: 'SKIP_FILTER',
        filterDecision: filterResult.decision,
        filterReason:   filterResult.reason,
      });
      continue;
    }

    // Paso 2: simulación del ciclo pending (1 tick/min, ventana 45min)
    process.stdout.write(`  [${i + 1}/${trades.length}] ${new Date(signalTs).toISOString().slice(0, 16)} ${signal.direction}... `);

    const result = simulatePending(
      signal,
      signalTs,
      klines15m,
      klines15mSol,
      klines5m,
      klines5mBtc,
      filterResult.score,
      simParams,
    );

    switch (result.entry_trigger) {
      case '15M':        nEntrada15m++;  break;
      case '5M_A':       nEntrada5mA++;  break;
      case '5M_B':       nEntrada5mB++;  break;
      case 'SKIP_RSI':   nSkipRsi++;     break;
      case 'SKIP_STALE': nSkipStale++;   break;
      case 'SKIP_5M':    nSkip5m++;      break;
    }

    process.stdout.write(`${result.entry_trigger} +${result.entryMinute}min\n`);

    results.push({
      ...trade,
      filterDecision:   filterResult.decision,
      filterConviction: filterResult.conviction,
      filterScore:      filterResult.score,
      filterReason:     filterResult.reason,
      ...result,
    });
  }

  // ── Resumen ─────────────────────────────────────────────────────────────────

  const entries   = results.filter((r) => ['15M', '5M_A', '5M_B'].includes(r.entry_trigger as string));
  const skips     = results.filter((r) => (r.entry_trigger as string).startsWith('SKIP'));
  const wins      = entries.filter((r) => (r.pnl as number) > 0);

  const totalPnl  = entries.reduce((s, r) => s + (r.pnl as number), 0);
  const winRate   = entries.length ? (wins.length / entries.length * 100).toFixed(1) : '0';

  console.log(`\n${'═'.repeat(60)}`);
  console.log(` RESULTADO`);
  console.log(`${'═'.repeat(60)}`);
  console.log(` Señales totales:     ${trades.length}`);
  console.log(` Skip filtro:         ${nSkipFilter}`);
  console.log(` ─`);
  console.log(` Entradas 15M:        ${nEntrada15m}`);
  console.log(` Entradas 5M Path A:  ${nEntrada5mA}`);
  console.log(` Entradas 5M Path B:  ${nEntrada5mB}`);
  console.log(` ─`);
  console.log(` Skip RsiPattern:     ${nSkipRsi}`);
  console.log(` Skip Stale:          ${nSkipStale}`);
  console.log(` Skip 5m no confirm:  ${nSkip5m}`);
  console.log(` ─`);
  console.log(` Entradas totales:    ${entries.length} | WR ${winRate}% | PnL $${totalPnl.toFixed(2)}`);
  console.log(`${'═'.repeat(60)}\n`);

  // ── Escribir output — archivo separado, no sobreescribir el original ─────────

  const outPath = tradesPath.replace('.json', '-sim.json');
  const output = Array.isArray(raw)
    ? results
    : { ...raw, trades: results, simGeneratedAt: new Date().toISOString() };
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  console.log(` ✅ Escrito: ${outPath}\n`);
})();
