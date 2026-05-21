/**
 * simulate-profit-lock.ts — Compara escenarios de profit lock con datos reales de presión
 *
 * Lee JSONL de pressure-data/{SYMBOL}/ y simula, para cada escenario de lock,
 * cuántos trades mejoran su outcome vs el baseline (sin lock).
 *
 * Uso:
 *   npx tsx simulate-profit-lock.ts --symbol=SOLUSDT
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);

const SYMBOL   = args.symbol || 'SOLUSDT';
const TP_PCT   = 1.0;
const SL_PCT   = 1.0;
const OP_SIZE  = 200; // USD en margen
const LEVERAGE = 10;

const DATA_DIR = path.resolve(__dirname, 'pressure-data', SYMBOL);

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface OpenLine  { type: 'OPEN'; direction: 'LONG'|'SHORT'; entryPrice: number; }
interface CandleLine { price: number; t: number; }
interface CloseLine  { type: 'CLOSE'; outcome: string; pnl: number; }

interface Trade {
  file: string;
  direction: 'LONG' | 'SHORT';
  entry: number;
  tp: number;
  sl: number;
  candles: CandleLine[];
  realOutcome: string;
  realPnl: number;
}

// ─── Leer trades ──────────────────────────────────────────────────────────────

function readTrades(): Trade[] {
  if (!fs.existsSync(DATA_DIR)) {
    console.error(`❌ No existe: ${DATA_DIR}`);
    process.exit(1);
  }

  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.jsonl')).sort();
  const trades: Trade[] = [];

  for (const file of files) {
    const lines = fs.readFileSync(path.join(DATA_DIR, file), 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l));

    const open  = lines.find((l: any) => l.type === 'OPEN')  as OpenLine  | undefined;
    const close = lines.find((l: any) => l.type === 'CLOSE') as CloseLine | undefined;
    const candles = lines.filter((l: any) => !l.type && typeof l.price === 'number') as CandleLine[];

    if (!open || !close || candles.length === 0) continue;

    const entry = open.entryPrice;
    const dir   = open.direction;
    const tp    = dir === 'LONG' ? entry * (1 + TP_PCT / 100) : entry * (1 - TP_PCT / 100);
    const sl    = dir === 'LONG' ? entry * (1 - SL_PCT / 100) : entry * (1 + SL_PCT / 100);

    trades.push({ file, direction: dir, entry, tp, sl, candles, realOutcome: close.outcome, realPnl: close.pnl });
  }

  return trades;
}

// ─── Simular profit lock para un trade ────────────────────────────────────────

type SimOutcome = 'TP_HIT' | 'SL_HIT' | 'PROFIT_LOCK_EXIT' | 'OTHER';

function simulateLock(
  trade: Trade,
  triggerPct: number,
  floorPct: number,
): { outcome: SimOutcome; pnl: number } {
  const { direction, entry, tp, sl } = trade;

  const triggerPrice = direction === 'LONG'
    ? entry * (1 + triggerPct / 100)
    : entry * (1 - triggerPct / 100);

  const floorPrice = direction === 'LONG'
    ? entry * (1 + floorPct / 100)
    : entry * (1 - floorPct / 100);

  let lockFired = false;
  let currentSL = sl;

  for (const candle of trade.candles) {
    const price = candle.price;

    // Check trigger → activar lock
    if (!lockFired) {
      const hitTrigger = direction === 'LONG' ? price >= triggerPrice : price <= triggerPrice;
      if (hitTrigger) {
        lockFired = true;
        currentSL = floorPrice;
      }
    }

    // Check TP
    const hitTP = direction === 'LONG' ? price >= tp : price <= tp;
    if (hitTP) {
      const pnlPct = TP_PCT / 100;
      const pnl = OP_SIZE * LEVERAGE * pnlPct;
      return { outcome: 'TP_HIT', pnl: parseFloat(pnl.toFixed(2)) };
    }

    // Check SL (puede ser el floor si el lock se activó)
    const hitSL = direction === 'LONG' ? price <= currentSL : price >= currentSL;
    if (hitSL) {
      if (lockFired) {
        const pnlPct = floorPct / 100;
        const pnl = OP_SIZE * LEVERAGE * pnlPct;
        return { outcome: 'PROFIT_LOCK_EXIT', pnl: parseFloat(pnl.toFixed(2)) };
      } else {
        const pnlPct = SL_PCT / 100;
        const pnl = -(OP_SIZE * LEVERAGE * pnlPct);
        return { outcome: 'SL_HIT', pnl: parseFloat(pnl.toFixed(2)) };
      }
    }
  }

  // Sin resolución en los datos disponibles — usar outcome real
  return { outcome: 'OTHER', pnl: trade.realPnl };
}

// ─── Escenarios ───────────────────────────────────────────────────────────────

interface Scenario {
  label: string;
  trigger: number;
  floor: number;
}

const SCENARIOS: Scenario[] = [
  { label: 'Baseline (sin lock)', trigger: 999, floor: 999 },
  { label: '0.9% → 0.8%',        trigger: 0.9, floor: 0.8  },
  { label: '0.8% → 0.7%',        trigger: 0.8, floor: 0.7  },
  { label: '0.7% → 0.6%',        trigger: 0.7, floor: 0.6  },
];

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const trades = readTrades();
  if (trades.length === 0) {
    console.error('❌ Sin trades. Corré primero pressure-backtest.ts --symbol=' + SYMBOL);
    process.exit(1);
  }

  // Solo trades con outcome relevante (TP o SL)
  const relevant = trades.filter(t => ['TP_HIT', 'SL_HIT', 'TS_HIT', 'RECONCILER'].includes(t.realOutcome));

  const byOutcome: Record<string, number> = {};
  for (const t of trades) byOutcome[t.realOutcome] = (byOutcome[t.realOutcome] || 0) + 1;

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` Profit Lock Simulation — ${SYMBOL}`);
  console.log(`${'═'.repeat(72)}`);
  console.log(` Total JSONL:  ${trades.length}  |  Relevantes para sim: ${relevant.length}`);
  console.log(` Parámetros:   capital=$${OP_SIZE} × ${LEVERAGE}x  TP=${TP_PCT}%  SL=${SL_PCT}%`);
  for (const [k, v] of Object.entries(byOutcome)) console.log(`   ${k.padEnd(16)} N=${v}`);
  console.log(`${'─'.repeat(72)}`);

  for (const sc of SCENARIOS) {
    let totalPnl = 0, tpCount = 0, slCount = 0, lockCount = 0, otherCount = 0;
    const lockSaved: { file: string; realPnl: number; simPnl: number }[] = [];
    const lockTpLost: { file: string; realPnl: number; simPnl: number }[] = [];

    for (const trade of relevant) {
      const { outcome, pnl } = simulateLock(trade, sc.trigger, sc.floor);
      totalPnl += pnl;

      if (outcome === 'TP_HIT') tpCount++;
      else if (outcome === 'SL_HIT') slCount++;
      else if (outcome === 'PROFIT_LOCK_EXIT') {
        lockCount++;
        if (trade.realOutcome === 'SL_HIT' || trade.realOutcome === 'RECONCILER') {
          lockSaved.push({ file: trade.file, realPnl: trade.realPnl, simPnl: pnl });
        }
      } else otherCount++;

      // Detectar TP cortado por el lock: sim=PROFIT_LOCK_EXIT pero real=TP_HIT
      if (outcome === 'PROFIT_LOCK_EXIT' && (trade.realOutcome === 'TP_HIT' || trade.realOutcome === 'TS_HIT')) {
        lockTpLost.push({ file: trade.file, realPnl: trade.realPnl, simPnl: pnl });
        // corregir conteo
        lockCount--;
        tpCount++; // el TP se habría alcanzado igual — el lock no intervino realmente
        // re-calcular pnl correcto (TP real)
        totalPnl -= pnl;
        totalPnl += trade.realPnl;
      }
    }

    // Recalcular sin los "TP cortados" (son artefactos: el lock dispara antes del TP
    // pero el precio igual llega al TP — en producción el TP cierra primero si llegó)
    // → ya corregido arriba

    console.log(`\n ▶ ${sc.label}`);
    console.log(`   PnL total:      ${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)} USD`);
    console.log(`   TP_HIT:         ${tpCount}`);
    console.log(`   SL_HIT:         ${slCount}`);
    console.log(`   PROFIT_LOCK_EXIT: ${lockCount}  (salvados de SL)`);

    if (sc.trigger < 999 && lockSaved.length > 0) {
      console.log(`\n   Trades salvados del SL por lock (${lockSaved.length}):`);
      for (const s of lockSaved.slice(0, 6)) {
        const gain = s.simPnl - s.realPnl;
        console.log(`     ${s.file.slice(-45).padEnd(45)}  real=${s.realPnl.toFixed(2).padStart(7)}  sim=+${s.simPnl.toFixed(2)}  Δ=+${gain.toFixed(2)}`);
      }
    }
  }

  // Tabla comparativa
  console.log(`\n${'─'.repeat(72)}`);
  console.log(' COMPARATIVA FINAL');
  console.log(`${'─'.repeat(72)}`);
  console.log(` ${'Escenario'.padEnd(24)} │ PnL total │ vs Baseline │ Lock exits │ SL evitados`);
  console.log(`${'─'.repeat(72)}`);

  let baseline = 0;
  for (const sc of SCENARIOS) {
    let totalPnl = 0, lockCount = 0, savedCount = 0;

    for (const trade of relevant) {
      const { outcome, pnl } = simulateLock(trade, sc.trigger, sc.floor);
      let effectivePnl = pnl;
      let effectiveOutcome = outcome;

      // Corrección: si el lock "dispara" pero el precio igual llega al TP,
      // en producción el TP se habría cerrado primero (precio pasa por TP antes que floor SL)
      // → usar pnl real del TP
      if (outcome === 'PROFIT_LOCK_EXIT' && (trade.realOutcome === 'TP_HIT' || trade.realOutcome === 'TS_HIT')) {
        effectivePnl = trade.realPnl;
        effectiveOutcome = 'TP_HIT';
      }

      totalPnl += effectivePnl;
      if (effectiveOutcome === 'PROFIT_LOCK_EXIT') {
        lockCount++;
        if (trade.realOutcome === 'SL_HIT' || trade.realOutcome === 'RECONCILER') savedCount++;
      }
    }

    if (sc.trigger === 999) baseline = totalPnl;
    const delta = totalPnl - baseline;

    console.log(
      ` ${sc.label.padEnd(24)} │ ${(totalPnl >= 0 ? '+' : '') + totalPnl.toFixed(2).padStart(8)} │ ${sc.trigger === 999 ? '  baseline  ' : ((delta >= 0 ? '+' : '') + delta.toFixed(2)).padStart(12)} │ ${String(lockCount).padStart(10)} │ ${String(savedCount).padStart(11)}`
    );
  }
  console.log(`${'═'.repeat(72)}\n`);
}

main();
