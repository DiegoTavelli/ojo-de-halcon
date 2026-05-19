/**
 * pressure-analyze.ts — Calibra EXIT_SCORE_THRESHOLD desde los JSONL de presión
 *
 * Lee todos los archivos JSONL en pressure-data/{SYMBOL}/ y simula, para cada
 * umbral candidato, cuántos SL_HIT habrían sido evitados vs cuántos TP_HIT habrían
 * sido cortados prematuramente.
 *
 * Uso:
 *   npx tsx pressure-analyze.ts --symbol=NEARUSDT
 *   npx tsx pressure-analyze.ts --symbol=NEARUSDT --min=1 --max=30 --step=0.5
 *   npx tsx pressure-analyze.ts --symbol=NEARUSDT --detail=15   (muestra minutas del peor SL)
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── CLI ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);

const SYMBOL      = args.symbol || 'NEARUSDT';
const THRESH_MIN  = parseFloat(args.min  || '0.5');
const THRESH_MAX  = parseFloat(args.max  || '40');
const THRESH_STEP = parseFloat(args.step || '0.5');
const DETAIL_AT   = args.detail ? parseFloat(args.detail) : null;

const DATA_DIR = path.resolve(__dirname, 'pressure-data', SYMBOL);

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface OpenLine {
  type: 'OPEN';
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  baseline: number;
  claudeDecision: string;
  claudeScore: number;
}

interface CandleLine {
  t: number;
  dir: 'bull' | 'bear' | 'doji';
  net: number;
  vol: number;
  vsBase: number;
  body: number;
  price: number;
  exitScore: number;
  wouldExit: boolean;
}

interface CloseLine {
  type: 'CLOSE';
  outcome: string;
  pnl: number;
  win: boolean;
  candles: number;
  durationMin: number;
  maxExitScore: number;
}

interface Trade {
  file: string;
  open: OpenLine;
  candles: CandleLine[];
  close: CloseLine;
}

// ─── Leer archivos JSONL ──────────────────────────────────────────────────────

function readTrades(): Trade[] {
  if (!fs.existsSync(DATA_DIR)) {
    console.error(`❌ No existe: ${DATA_DIR}`);
    console.error(`   Corrés primero: npx tsx pressure-backtest.ts --symbol=${SYMBOL}`);
    process.exit(1);
  }

  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.jsonl')).sort();
  const trades: Trade[] = [];

  for (const file of files) {
    const lines = fs.readFileSync(path.join(DATA_DIR, file), 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l));

    const open    = lines.find((l: any) => l.type === 'OPEN')    as OpenLine  | undefined;
    const close   = lines.find((l: any) => l.type === 'CLOSE')   as CloseLine | undefined;
    const candles = lines.filter((l: any) => !l.type)             as CandleLine[];

    if (!open || !close || candles.length === 0) continue;
    trades.push({ file, open, candles, close });
  }

  return trades;
}

// ─── Simulación para un threshold dado ───────────────────────────────────────

interface SimResult {
  threshold: number;
  // SL_HIT que habría cortado ANTES del SL real (exitMin < durationMin)
  sl_saved_early:   number; // llegó a tiempo (útil)
  sl_saved_late:    number; // llegó tarde — el SL ya se cerró (inútil)
  sl_missed:        number;
  // TP_HIT que habría cortado prematuramente
  tp_cut:     number;
  tp_kept:    number;
  // TIMEOUT
  timeout_cut: number;
  timeout_kept: number;
  // PnL estimado
  pnl_saved:  number;
  pnl_cost:   number;
  pnl_net:    number;
  // timing promedio de exit para SL_HIT que llegaron a tiempo
  sl_exit_min_avg: number;
}

function simulate(trades: Trade[], threshold: number): SimResult {
  let sl_saved_early = 0, sl_saved_late = 0, sl_missed = 0;
  let tp_cut   = 0, tp_kept  = 0;
  let timeout_cut = 0, timeout_kept = 0;
  let pnl_saved = 0, pnl_cost = 0;
  const sl_exit_mins: number[] = [];

  for (const trade of trades) {
    const outcome = trade.close.outcome;
    const exitCandle = trade.candles.find(c => c.exitScore >= threshold);
    const wouldExit  = exitCandle !== undefined;

    if (outcome === 'SL_HIT') {
      if (wouldExit) {
        // ¿Llegó antes de que el SL se cerrara? exitMin < durationMin del trade
        const exitedBeforeSl = exitCandle!.t < trade.close.durationMin;
        if (exitedBeforeSl) {
          sl_saved_early++;
          sl_exit_mins.push(exitCandle!.t);
          pnl_saved += Math.abs(trade.close.pnl); // aprox: evitamos toda la pérdida
        } else {
          sl_saved_late++; // exit llegó después — el SL ya había cerrado
        }
      } else {
        sl_missed++;
      }
    } else if (outcome === 'TP_HIT') {
      if (wouldExit) {
        tp_cut++;
        pnl_cost -= trade.close.pnl; // perdemos la ganancia (aprox)
      } else {
        tp_kept++;
      }
    } else if (outcome === 'TS_HIT') {
      if (wouldExit) { tp_cut++; pnl_cost -= trade.close.pnl; }
      else            { tp_kept++; }
    } else if (outcome === 'TIMEOUT') {
      if (wouldExit) { timeout_cut++; }
      else            { timeout_kept++; }
    }
  }

  const sl_exit_min_avg = sl_exit_mins.length > 0
    ? sl_exit_mins.reduce((s, v) => s + v, 0) / sl_exit_mins.length
    : 0;

  return {
    threshold,
    sl_saved_early, sl_saved_late, sl_missed,
    tp_cut,   tp_kept,
    timeout_cut, timeout_kept,
    pnl_saved: parseFloat(pnl_saved.toFixed(2)),
    pnl_cost:  parseFloat(pnl_cost.toFixed(2)),
    pnl_net:   parseFloat((pnl_saved - pnl_cost).toFixed(2)),
    sl_exit_min_avg: parseFloat(sl_exit_min_avg.toFixed(1)),
  };
}

// ─── Detalle de un trade a un threshold dado ──────────────────────────────────

function printDetail(trades: Trade[], threshold: number): void {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(` DETALLE CANDLE A CANDLE — threshold=${threshold}`);
  console.log(`${'═'.repeat(70)}`);

  const slTrades = trades.filter(t => t.close.outcome === 'SL_HIT');
  const saved    = slTrades.filter(t => t.candles.some(c => c.exitScore >= threshold));

  console.log(`\n SL_HIT salvados (${saved.length}/${slTrades.length}):\n`);
  for (const trade of saved.slice(0, 5)) {
    const exitC = trade.candles.find(c => c.exitScore >= threshold)!;
    console.log(` ${trade.file}`);
    console.log(`   direction=${trade.open.direction}  entry=${trade.open.entryPrice}  claudeScore=${trade.open.claudeScore}`);
    console.log(`   exit en t=${exitC.t}min  exitScore=${exitC.exitScore}  net=${exitC.net}  vsBase=${exitC.vsBase}  dir=${exitC.dir}`);
    console.log(`   pnl real: ${trade.close.pnl.toFixed(2)}  durationReal: ${trade.close.durationMin}min`);

    // Primeros 10 candles
    const cols = trade.candles.slice(0, 12).map(c =>
      `    t=${String(c.t).padStart(2)} ${c.dir.padEnd(4)} net=${c.net.toFixed(2).padStart(6)} vsB=${c.vsBase.toFixed(1).padStart(4)}x score=${c.exitScore.toFixed(1).padStart(5)}${c.exitScore >= threshold ? ' ←EXIT' : ''}`
    );
    console.log(cols.join('\n'));
    console.log();
  }

  // TP cortados: muestra 3
  const tpTrades  = trades.filter(t => t.close.outcome === 'TP_HIT');
  const tpCut     = tpTrades.filter(t => t.candles.some(c => c.exitScore >= threshold));
  console.log(` TP_HIT cortados prematuramente (${tpCut.length}/${tpTrades.length}):\n`);
  for (const trade of tpCut.slice(0, 3)) {
    const exitC = trade.candles.find(c => c.exitScore >= threshold)!;
    console.log(` ${trade.file}`);
    console.log(`   exit en t=${exitC.t}min  exitScore=${exitC.exitScore}  pnl ganado: +${trade.close.pnl.toFixed(2)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const trades = readTrades();
  if (trades.length === 0) {
    console.error('❌ Sin trades para analizar. Corrés primero pressure-backtest.ts');
    process.exit(1);
  }

  const byOutcome: Record<string, number> = {};
  for (const t of trades) {
    byOutcome[t.close.outcome] = (byOutcome[t.close.outcome] || 0) + 1;
  }

  console.log(`\n${'═'.repeat(75)}`);
  console.log(` Pressure Calibration — ${SYMBOL}`);
  console.log(`${'═'.repeat(75)}`);
  console.log(` Trades cargados: ${trades.length}`);
  for (const [k, v] of Object.entries(byOutcome)) console.log(`   ${k.padEnd(12)} N=${v}`);
  console.log(`\n Thresholds a evaluar: ${THRESH_MIN} → ${THRESH_MAX} (paso ${THRESH_STEP})`);
  console.log(`${'─'.repeat(75)}`);

  // Header tabla
  console.log(
    ' thresh │ SL_early(útil) │ SL_late │ SL_miss │ TP_cut │ TP_kept │ avgExitMin │ pnl_net'
  );
  console.log(`${'─'.repeat(82)}`);

  const results: SimResult[] = [];
  const totalSl = trades.filter(t => t.close.outcome === 'SL_HIT').length;
  const totalTp = trades.filter(t => ['TP_HIT','TS_HIT'].includes(t.close.outcome)).length;

  for (let t = THRESH_MIN; t <= THRESH_MAX + 1e-9; t += THRESH_STEP) {
    const r = simulate(trades, parseFloat(t.toFixed(2)));
    results.push(r);

    const slEarlyPct = totalSl > 0 ? ((r.sl_saved_early / totalSl) * 100).toFixed(0) : '0';
    const tpPct      = totalTp > 0 ? ((r.tp_cut / totalTp) * 100).toFixed(0) : '0';

    console.log(
      ` ${String(r.threshold).padEnd(6)} │` +
      ` ${String(r.sl_saved_early).padStart(4)} ${slEarlyPct.padStart(3)}%       │` +
      ` ${String(r.sl_saved_late).padStart(7)} │` +
      ` ${String(r.sl_missed).padStart(7)} │` +
      ` ${String(r.tp_cut).padStart(4)} ${tpPct.padStart(3)}% │` +
      ` ${String(r.tp_kept).padStart(7)} │` +
      ` ${String(r.sl_exit_min_avg).padStart(10)} │` +
      ` ${r.pnl_net >= 0 ? '+' : ''}${r.pnl_net.toFixed(1)}`
    );
  }

  // Punto óptimo: máximo pnl_net con sl_saved_early > 0
  const candidates = results.filter(r => r.sl_saved_early > 0);
  const best = candidates.reduce((a, b) => b.pnl_net > a.pnl_net ? b : a, candidates[0]);
  console.log(`${'─'.repeat(82)}`);
  console.log(` ★ Threshold óptimo (max pnl_net, con exits útiles): ${best.threshold}`);
  console.log(`   SL early (útiles): ${best.sl_saved_early}/${totalSl}  SL late (inútiles): ${best.sl_saved_late}`);
  console.log(`   TP cortados: ${best.tp_cut}/${totalTp}  avgExitMin para SL early: ${best.sl_exit_min_avg}min`);
  console.log(`   pnl_net estimado: ${best.pnl_net >= 0 ? '+' : ''}${best.pnl_net}`);
  console.log(`${'═'.repeat(75)}\n`);

  if (DETAIL_AT !== null) {
    printDetail(trades, DETAIL_AT);
  } else if (best) {
    console.log(` → Para ver candle a candle: --detail=${best.threshold}\n`);
  }
}

main();
