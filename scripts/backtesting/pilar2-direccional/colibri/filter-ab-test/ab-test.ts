/**
 * ab-test.ts — A/B test de filtros Colibrí sobre señales raw.
 *
 * Uso:
 *   npx tsx ab-test.ts --symbol=SOLUSDT
 *   npx tsx ab-test.ts --symbol=SOLUSDT --direction=LONG
 *   npx tsx ab-test.ts --symbol=SOLUSDT --verbose
 *
 * Flujo:
 *   1. Lee raw-signals/SYMBOL-signals.json  (universo completo de señales BB)
 *   2. Config A = valores actuales en SYMBOL-params.json  (prod)
 *   3. Config B = idem + el cambio definido en este archivo
 *   4. Reporta impacto: cuántas señales entran/salen por subgrupo
 *
 * Para probar un cambio:
 *   1. Editar la sección "DEFINIR CAMBIO B" más abajo
 *   2. npx tsx ab-test.ts --symbol=SOLUSDT
 *   3. Si B mejora → actualizar sol-params.json → npx tsx populate.ts --symbol=SOLUSDT --params
 *   4. Verificar en UI → si ok → aplicar en sol.filter.ts
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { loadParams, applyParamsFilter } from './params-filter.js';
import type { SolParams } from './params-filter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── CLI ──────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')] as [string, string]; })
);

const SYMBOL     = (args.symbol    ?? 'SOLUSDT').toUpperCase();
const FILTER_DIR = args.direction?.toUpperCase() ?? null;
const VERBOSE    = 'verbose' in args;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface RawSignal {
  ts: number;
  direction: 'SHORT' | 'LONG';
  hourUTC: number;
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  volRatio: number;
  mechaPct: number;
  rsi15m: number;
  rsi1h: number;
  bbPct: number;
  er4h: number;
  detectorScore: number;
  [key: string]: unknown;
}

interface FilterResult {
  approved: boolean;
  vetoed: boolean;
  vetoReason?: string;
  score: number;
  conviction: string;
  decision: string;
}

// ─── Adaptador RawSignal → ColibriSignal ─────────────────────────────────────

function toColibriSignal(s: RawSignal) {
  return {
    symbol:    SYMBOL,
    direction: s.direction,
    score:     s.detectorScore,
    entry:     0, tp: 0, sl: 0,
    volRatio:  s.volRatio,
    mechaPct:  s.mechaPct,
    btcBias:   s.btcBias,
    rsi15m:    s.rsi15m,
    rsi1h:     s.rsi1h,
    hourUTC:   s.hourUTC,
    monthUTC:  (s.monthUTC as number) ?? 1,
    funding:   0,
    bb_pct:    s.bbPct,
  };
}

// ─── Wrapper para unificar tipo de retorno ────────────────────────────────────

function runFilter(s: RawSignal, params: SolParams): FilterResult {
  const r = applyParamsFilter(toColibriSignal(s), params);
  return {
    approved:   r.approved,
    vetoed:     r.conviction === 'VETO',
    vetoReason: r.conviction === 'VETO' ? r.reason : undefined,
    score:      r.score,
    conviction: r.conviction,
    decision:   r.decision,
  };
}

// ─── Stats ────────────────────────────────────────────────────────────────────

function printGroup(label: string, signals: RawSignal[], results: FilterResult[]) {
  const n        = signals.length;
  const approved = results.filter(r => r.approved).length;
  const vetoed   = results.filter(r => r.vetoed).length;
  const skipped  = results.filter(r => !r.approved && !r.vetoed).length;
  const pct      = n > 0 ? ((approved / n) * 100).toFixed(0) : '0';
  console.log(`  ${label.padEnd(32)} N=${String(n).padStart(4)}  entra=${String(approved).padStart(4)} (${pct}%)  veto=${String(vetoed).padStart(3)}  skip=${String(skipped).padStart(3)}`);
}

function subgroupDelta(
  signals: RawSignal[],
  resultsA: FilterResult[],
  resultsB: FilterResult[],
  filterFn: (s: RawSignal) => boolean,
  label: string,
) {
  const idxs = signals.map((_, i) => i).filter(i => filterFn(signals[i]));
  if (!idxs.length) return;
  const nA    = idxs.filter(i => resultsA[i].approved).length;
  const nB    = idxs.filter(i => resultsB[i].approved).length;
  const delta = nB - nA;
  const icon  = delta < 0 ? '↓' : delta > 0 ? '↑' : '=';
  const sign  = delta > 0 ? '+' : '';
  console.log(`  ${label.padEnd(32)} N=${String(idxs.length).padStart(4)}  A entra=${nA}  B entra=${nB}  Δ ${icon}${sign}${delta}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const rawPath = path.resolve(__dirname, '../raw-signals', `${SYMBOL}-signals.json`);
  if (!fs.existsSync(rawPath)) {
    console.error(`\n❌ Raw signals no encontrado: ${rawPath}`);
    console.error(`   Generar con:`);
    console.error(`   node experiments/colibri-smcbb-backtest.cjs --symbol=${SYMBOL} --days=365 --raw-export\n`);
    process.exit(1);
  }

  const rawData    = JSON.parse(fs.readFileSync(rawPath, 'utf-8'));
  const allSignals = (rawData.signals ?? rawData) as RawSignal[];
  const signals    = FILTER_DIR ? allSignals.filter(s => s.direction === FILTER_DIR) : allSignals;

  // Config A — estado actual (lee params.json tal cual)
  const paramsA: SolParams = loadParams(SYMBOL);

  // Config B — mismo base + cambio a probar (deep clone)
  const paramsB: SolParams = JSON.parse(JSON.stringify(paramsA));

  // ── DEFINIR CAMBIO B ──────────────────────────────────────────────────────
  // Descomentar y ajustar el valor que querés probar.
  // Un cambio por corrida — comparar uno a la vez para aislar el impacto.

  paramsB.long.btc_bias.bearish_score = -3;    // BTC BEARISH -3 para LONG (prod: -2)
  // paramsB.long.threshold_media = 4;          // subir umbral LONG a 4 (prod: 3)
  // paramsB.short.mecha.clean_score = 2;       // reducir bonus mecha limpia SHORT
  // paramsB.long.vetos.btc_neutral = false;    // quitar veto BTC NEUTRAL en LONG
  // ─────────────────────────────────────────────────────────────────────────

  const resultsA = signals.map(s => runFilter(s, paramsA));
  const resultsB = signals.map(s => runFilter(s, paramsB));

  const longs  = signals.filter(s => s.direction === 'LONG');
  const shorts = signals.filter(s => s.direction === 'SHORT');
  const rA_L   = resultsA.filter((_, i) => signals[i].direction === 'LONG');
  const rA_S   = resultsA.filter((_, i) => signals[i].direction === 'SHORT');
  const rB_L   = resultsB.filter((_, i) => signals[i].direction === 'LONG');
  const rB_S   = resultsB.filter((_, i) => signals[i].direction === 'SHORT');

  const changeDesc = `long.btc_bias.bearish_score = ${paramsB.long.btc_bias.bearish_score}`;

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` ${SYMBOL} A/B TEST — ${signals.length} señales raw${FILTER_DIR ? ' (' + FILTER_DIR + ')' : ''}`);
  console.log(` Config B: ${changeDesc}`);
  console.log(`${'═'.repeat(72)}\n`);

  console.log('── VOLUMEN (cuántas señales pasan el filtro):\n');
  printGroup('A — total', signals, resultsA);
  printGroup('B — total', signals, resultsB);
  console.log();
  if (!FILTER_DIR) {
    printGroup('A — LONG',  longs,  rA_L);
    printGroup('B — LONG',  longs,  rB_L);
    console.log();
    printGroup('A — SHORT', shorts, rA_S);
    printGroup('B — SHORT', shorts, rB_S);
    console.log();
  }

  console.log('── SUBGRUPOS — impacto del cambio B:\n');
  subgroupDelta(signals, resultsA, resultsB, s => s.direction === 'LONG'  && s.btcBias === 'BEARISH', 'LONG  + BTC BEARISH');
  subgroupDelta(signals, resultsA, resultsB, s => s.direction === 'LONG'  && s.btcBias === 'BULLISH', 'LONG  + BTC BULLISH');
  subgroupDelta(signals, resultsA, resultsB, s => s.direction === 'SHORT' && s.btcBias === 'BEARISH', 'SHORT + BTC BEARISH');
  subgroupDelta(signals, resultsA, resultsB, s => s.direction === 'LONG'  && s.btcBias === 'NEUTRAL', 'LONG  + BTC NEUTRAL');

  const affected = signals
    .map((s, i) => ({ s, a: resultsA[i], b: resultsB[i] }))
    .filter(({ a, b }) => a.approved !== b.approved || a.vetoed !== b.vetoed);

  console.log(`\n── TRADES AFECTADOS: ${affected.length} señales cambian de A a B\n`);

  if (VERBOSE && affected.length) {
    for (const { s, a, b } of affected) {
      const date = new Date(s.ts).toISOString().slice(0, 16).replace('T', ' ');
      const aStr = a.vetoed ? `VETO(${a.vetoReason})` : `score=${a.score} ${a.approved ? 'ENTRA' : 'SKIP'}`;
      const bStr = b.vetoed ? `VETO(${b.vetoReason})` : `score=${b.score} ${b.approved ? 'ENTRA' : 'SKIP'}`;
      console.log(`  ${date}  ${s.direction.padEnd(5)} btc=${s.btcBias.padEnd(8)} ${aStr.padEnd(22)} → ${bStr}`);
    }
    console.log();
  } else if (affected.length) {
    const nowEnter = affected.filter(({ a, b }) => !a.approved && b.approved).length;
    const nowSkip  = affected.filter(({ a, b }) =>  a.approved && !b.approved).length;
    if (nowSkip)  console.log(`  ↓ ${nowSkip}  dejan de entrar en B`);
    if (nowEnter) console.log(`  ↑ ${nowEnter} nuevas entradas en B`);
    console.log(`  (--verbose para ver detalle)\n`);
  }

  console.log('── SIGUIENTE PASO:\n');
  console.log(`  1. Si B es mejor → actualizar sol-params.json con el cambio`);
  console.log(`  2. npx tsx populate.ts --symbol=${SYMBOL} --params`);
  console.log(`     → escribe trades-sim.json (baseline intacto)`);
  console.log(`  3. Verificar resultado en UI`);
  console.log(`  4. Si ok → aplicar en sol.filter.ts\n`);
  console.log(`${'═'.repeat(72)}\n`);
}

main();
