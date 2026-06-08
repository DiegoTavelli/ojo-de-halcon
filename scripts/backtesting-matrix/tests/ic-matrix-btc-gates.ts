/**
 * tests/ic-matrix-btc-gates.ts
 *
 * Para cada combinación (nivel BTC × dirección BTC × lado del trade),
 * calcula ratio pérdidas-evitadas / ganancias-bloqueadas.
 *
 * Solo las celdas con ratio ≥1.5 Y N_losses ≥15 tienen edge real.
 * Al final simula el efecto acumulado de aplicar SOLO esas compuertas.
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

type RsiLevel = '<40'|'40-50'|'50-55'|'55-60'|'60-65'|'65-70'|'>70';
type RsiDir   = 'SUBIENDO'|'PLANO'|'BAJANDO';
type Side     = 'SHORT'|'LONG';

const LEVELS: RsiLevel[] = ['<40','40-50','50-55','55-60','60-65','65-70','>70'];
const DIRS:   RsiDir[]   = ['SUBIENDO','PLANO','BAJANDO'];
const SIDES:  Side[]     = ['SHORT','LONG'];

interface BtcCtx { rsi: number; delta3h: number; }
interface Cell   { wins: number; losses: number; }

function cell(): Cell { return { wins: 0, losses: 0 }; }

function buildBtcMap(bars1h: Candle[]): Map<number, BtcCtx> {
  const closes = bars1h.map(b => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcCtx>();
  for (let i = 17; i < bars1h.length; i++)
    map.set(bars1h[i].ts, { rsi: rsi[i], delta3h: rsi[i] - rsi[i - 3] });
  return map;
}

function lookupBtc(ts: number, map: Map<number, BtcCtx>): BtcCtx | null {
  return map.get(Math.floor(ts / SLOT_1H) * SLOT_1H) ?? null;
}

function level(r: number): RsiLevel {
  if (r < 40) return '<40';
  if (r < 50) return '40-50';
  if (r < 55) return '50-55';
  if (r < 60) return '55-60';
  if (r < 65) return '60-65';
  if (r < 70) return '65-70';
  return '>70';
}

function rsiDir(d: number): RsiDir {
  if (d > 2) return 'SUBIENDO';
  if (d < -2) return 'BAJANDO';
  return 'PLANO';
}

function key(side: Side, lv: RsiLevel, dir: RsiDir): string {
  return `${side}|${lv}|${dir}`;
}

async function main() {
  const sep = (n = 76) => '═'.repeat(n);
  console.log(`\n${sep()}`);
  console.log(' IC Matrix — BTC Gates: ratio pérdidas-evitadas / ganancias-bloqueadas');
  console.log(' por cada combinación lado × nivel BTC × dirección BTC');
  console.log(` OOS: 2024-06-01 → hoy  |  N_losses mín = 15  |  ratio mín = 1.5x`);
  console.log(sep());

  process.stdout.write('\n  Fetching BTC 1h... ');
  const btcBars = await fetchCandles('BTCUSDT', '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
  const btcMap  = buildBtcMap(btcBars);
  console.log(`${btcBars.length} barras`);

  // grid[key] = { wins, losses }
  const grid: Record<string, Cell> = {};
  for (const s of SIDES) for (const lv of LEVELS) for (const d of DIRS)
    grid[key(s, lv, d)] = cell();

  // totales por lado (para calcular % de pérdidas/ganancias del universo)
  const totals: Record<Side, Cell> = { SHORT: cell(), LONG: cell() };

  let total = 0;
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
      if (!btc) continue;
      const s  = t.dir as Side;
      const lv = level(btc.rsi);
      const d  = rsiDir(btc.delta3h);
      const isWin = t.result === 'TP';
      if (isWin) { grid[key(s,lv,d)].wins++;  totals[s].wins++;  }
      else        { grid[key(s,lv,d)].losses++; totals[s].losses++; }
      cnt++; total++;
    }
    console.log(`${cnt} trades`);
  }
  console.log(`\n  Total: ${total}`);

  // ── Tabla completa con ratio ──────────────────────────────────────────────

  const MIN_LOSSES = 15;
  const MIN_RATIO  = 1.5;

  for (const side of SIDES) {
    const totLoss = totals[side].losses;
    const totWin  = totals[side].wins;

    console.log(`\n${sep()}`);
    console.log(` ${side} — pérdidas totales: ${totLoss}  |  ganancias totales: ${totWin}`);
    console.log(` ${'Nivel'.padEnd(8)} ${'Dir BTC'.padEnd(10)} ${'W'.padStart(5)} ${'L'.padStart(5)} ${'WR%'.padStart(6)} ${'ratio'.padStart(7)} ${'%SL'.padStart(6)}  veredicto`);
    console.log(` ${'─'.repeat(72)}`);

    const candidates: { lv: RsiLevel; d: RsiDir; ratio: number; c: Cell }[] = [];

    for (const lv of LEVELS) {
      for (const d of DIRS) {
        const c = grid[key(side, lv, d)];
        const n = c.wins + c.losses;
        if (n === 0) continue;
        const wr    = (c.wins / n * 100).toFixed(1) + '%';
        const ratio = c.wins > 0 ? c.losses / c.wins : 99;
        const pctSL = (c.losses / totLoss * 100).toFixed(1) + '%';
        const hasEdge = c.losses >= MIN_LOSSES && ratio >= MIN_RATIO;
        const verdict = hasEdge
          ? '✓ GATE VALE'
          : c.losses < MIN_LOSSES ? '(N bajo)'
          : '✗ no';
        const mark = hasEdge ? ' ◄' : '';
        console.log(` ${lv.padEnd(8)} ${d.padEnd(10)} ${String(c.wins).padStart(5)} ${String(c.losses).padStart(5)} ${wr.padStart(6)} ${ratio.toFixed(2).padStart(7)} ${pctSL.padStart(6)}  ${verdict}${mark}`);
        if (hasEdge) candidates.push({ lv, d, ratio, c });
      }
    }

    // ── Simulación acumulada solo con gates válidos ───────────────────────
    if (candidates.length === 0) {
      console.log(`\n  Sin gates con edge para ${side}.`);
      continue;
    }

    console.log(`\n  ── Simulación: aplicar SOLO los gates válidos para ${side} ──`);
    let lossEvit = 0, winBlock = 0;
    for (const { c } of candidates) { lossEvit += c.losses; winBlock += c.wins; }
    // desduplicar (un trade puede estar en solo 1 celda)
    const pctLoss = (lossEvit / totLoss * 100).toFixed(1);
    const pctWin  = (winBlock / totWin  * 100).toFixed(1);
    const ratioNet = winBlock > 0 ? (lossEvit / winBlock).toFixed(2) : '∞';
    console.log(`  Gates activos: ${candidates.map(x => `${x.lv}+${x.d}`).join(', ')}`);
    console.log(`  Pérdidas evitadas: ${lossEvit} / ${totLoss} (${pctLoss}%)`);
    console.log(`  Ganancias bloqueadas: ${winBlock} / ${totWin} (${pctWin}%)`);
    console.log(`  Ratio neto: ${ratioNet}x  ${parseFloat(ratioNet) >= MIN_RATIO ? '→ IMPLEMENTAR' : '→ revisar'}`);
  }

  console.log(`\n${sep()}`);
  console.log(' CRITERIO: ratio ≥1.5 con N_losses ≥15 → gate con edge estadístico real');
  console.log(' ratio = pérdidas evitadas / ganancias bloqueadas por esa compuerta');
  console.log(sep());
}

main().catch(e => { console.error(e.message); process.exit(1); });
