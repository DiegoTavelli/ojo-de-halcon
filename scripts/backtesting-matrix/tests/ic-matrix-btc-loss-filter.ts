/**
 * tests/ic-matrix-btc-loss-filter.ts
 *
 * Pregunta: ¿Qué condición BTC tenían las operaciones perdedoras?
 * Si el 70%+ de las pérdidas ocurrieron con BTC SUBIENDO para SHORTs
 * (o BTC BAJANDO para LONGs), ese gate evita pérdidas sin vetar buenas señales.
 *
 * Output:
 *   - Distribución BTC RSI direction en WINS vs LOSSES (separado SHORT/LONG)
 *   - Simulación: ¿cuántas pérdidas se evitan con gate BTC direction?
 *   - Costo del gate: ¿cuántas ganancias se bloquean?
 *   - Ratio pérdidas evitadas / ganancias bloqueadas → si >2x vale la pena
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';
import { calcWilderRsi } from '../framework/indicators/index';
import type { Candle } from '../framework/indicators/index';

const SYMBOLS   = 'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'.split(',');
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;
const SLOT_1H   = 3_600_000;

// ─── BTC context ─────────────────────────────────────────────────────────────

interface BtcCtx { rsi: number; delta3h: number; }
type RsiDir = 'SUBIENDO' | 'PLANO' | 'BAJANDO';

function buildBtcMap(bars1h: Candle[]): Map<number, BtcCtx> {
  const closes = bars1h.map(b => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcCtx>();
  for (let i = 17; i < bars1h.length; i++) {
    map.set(bars1h[i].ts, { rsi: rsi[i], delta3h: rsi[i] - rsi[i - 3] });
  }
  return map;
}

function lookupBtc(ts: number, map: Map<number, BtcCtx>): BtcCtx | null {
  return map.get(Math.floor(ts / SLOT_1H) * SLOT_1H) ?? null;
}

function dir(delta: number): RsiDir {
  if (delta > 2)  return 'SUBIENDO';
  if (delta < -2) return 'BAJANDO';
  return 'PLANO';
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Cell { wins: number; losses: number; }
function cell(): Cell { return { wins: 0, losses: 0 }; }

const DIRS: RsiDir[] = ['SUBIENDO', 'PLANO', 'BAJANDO'];
type Side = 'SHORT' | 'LONG';
const SIDES: Side[] = ['SHORT', 'LONG'];

// grid[side][dir]
const grid: Record<Side, Record<RsiDir, Cell>> = {
  SHORT: { SUBIENDO: cell(), PLANO: cell(), BAJANDO: cell() },
  LONG:  { SUBIENDO: cell(), PLANO: cell(), BAJANDO: cell() },
};

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const sep = (n = 72) => '═'.repeat(n);
  console.log(`\n${sep()}`);
  console.log(' IC Matrix — Análisis de pérdidas vs contexto BTC');
  console.log(' ¿Qué tenía BTC cuando perdimos? ¿Gate vale la pena?');
  console.log(sep());

  process.stdout.write('\n  Fetching BTC 1h... ');
  const btcBars = await fetchCandles('BTCUSDT', '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
  const btcMap  = buildBtcMap(btcBars);
  console.log(`${btcBars.length} barras`);

  let total = 0, noCtx = 0;

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);
    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);
    const result  = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL, scoreMin: 4, captureFeatures: false,
    });

    let cnt = 0;
    for (const t of result.resolved) {
      const btc = lookupBtc(t.ts, btcMap);
      if (!btc) { noCtx++; continue; }
      const d    = dir(btc.delta3h);
      const side = t.dir as Side;
      const isWin = t.result === 'TP';
      if (isWin) grid[side][d].wins++;
      else        grid[side][d].losses++;
      cnt++; total++;
    }
    console.log(`${cnt} trades`);
  }

  console.log(`\n  Total: ${total}  |  Sin ctx BTC: ${noCtx}`);

  // ── Tabla principal ──────────────────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' DISTRIBUCIÓN WINS vs LOSSES por dirección BTC — separado por lado');
  console.log(sep());

  for (const side of SIDES) {
    const totalSide = DIRS.reduce((s, d) => s + grid[side][d].wins + grid[side][d].losses, 0);
    console.log(`\n  ── ${side} (${totalSide} operaciones) ──`);
    console.log(`  ${'BTC dir'.padEnd(12)} ${'Wins'.padStart(6)} ${'Losses'.padStart(7)} ${'WR%'.padStart(7)} ${'% del total SL'.padStart(16)}`);
    console.log(`  ${'─'.repeat(52)}`);

    const totalLosses = DIRS.reduce((s, d) => s + grid[side][d].losses, 0);
    for (const d of DIRS) {
      const c   = grid[side][d];
      const n   = c.wins + c.losses;
      const wr  = n ? (c.wins / n * 100).toFixed(1) + '%' : '—';
      const pct = totalLosses ? (c.losses / totalLosses * 100).toFixed(1) + '%' : '—';
      const flag = (side === 'SHORT' && d === 'SUBIENDO' && c.losses / totalLosses > 0.4) ? ' ◄ MAYORÍA DE PÉRDIDAS'
                 : (side === 'LONG'  && d === 'BAJANDO'  && c.losses / totalLosses > 0.4) ? ' ◄ MAYORÍA DE PÉRDIDAS'
                 : '';
      console.log(`  ${d.padEnd(12)} ${String(c.wins).padStart(6)} ${String(c.losses).padStart(7)} ${wr.padStart(7)} ${pct.padStart(16)}${flag}`);
    }
  }

  // ── Simulación del gate ──────────────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' SIMULACIÓN DE GATE: vetar SHORT cuando BTC SUBIENDO / LONG cuando BTC BAJANDO');
  console.log(sep());

  for (const side of SIDES) {
    const badDir: RsiDir = side === 'SHORT' ? 'SUBIENDO' : 'BAJANDO';
    const c = grid[side][badDir];
    const totalLosses = DIRS.reduce((s, d) => s + grid[side][d].losses, 0);
    const totalWins   = DIRS.reduce((s, d) => s + grid[side][d].wins,   0);
    const pctLossEvit = totalLosses ? (c.losses / totalLosses * 100).toFixed(1) : '—';
    const pctWinBlock = totalWins   ? (c.wins   / totalWins   * 100).toFixed(1) : '—';
    const ratio = c.wins > 0 ? (c.losses / c.wins).toFixed(2) : '∞';

    console.log(`\n  ${side} — gate: vetar cuando BTC ${badDir}`);
    console.log(`  Pérdidas evitadas: ${c.losses} / ${totalLosses} (${pctLossEvit}% del total de SL en ${side})`);
    console.log(`  Ganancias bloqueadas: ${c.wins} / ${totalWins} (${pctWinBlock}% del total de TP en ${side})`);
    console.log(`  Ratio pérdidas evitadas / ganancias bloqueadas: ${ratio}x`);
    const verdict = parseFloat(ratio) >= 1.5
      ? '  → GATE VALE LA PENA (evita más pérdidas de las que bloquea)'
      : '  → GATE NO VALE (bloquea demasiadas ganancias)';
    console.log(verdict);
  }

  console.log(`\n${sep()}`);
  console.log(' CRITERIO: ratio ≥1.5x → gate tiene edge neto positivo');
  console.log(' Si ratio <1.5 → el gate daña más de lo que ayuda — no implementar');
  console.log(sep());
}

main().catch(e => { console.error(e.message); process.exit(1); });
