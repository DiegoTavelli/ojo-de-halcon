/**
 * SG-15: Sweep de stops dinámicos sobre precio de liquidación
 *
 * Agrega un stop dinámico al modelo sg-13: cada día que el grid está activo
 * se calcula el precio de liquidación real (basado en fills acumulados) y se
 * coloca un stop a: Stop = liqPrice × (1 + buffer)
 *
 * Si el daily low toca el stop → grid cierra en ese precio (stop fill).
 * Se testean buffers: 5%, 10%, 15%, 20%, 25%, 30%
 *
 * Métricas por buffer:
 *   - Liquidaciones evitadas (episodios que habrían liquidado y el stop los salvó)
 *   - Stops falsos: stop triggeró pero el precio habría vuelto al rango (costo de oportunidad)
 *   - PnL total vs sg-13 sin stops
 *   - Promedio de días activos por episodio (el stop acorta episodios)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-15-stop-sweep.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Config — idéntica a sg-13 ────────────────────────────────────────────────

const SPACING_PCT    = 0.020;
const ATR_MULT       = 5;
const LEVERAGE       = 5;
const WEL            = 0.80;
const MIN_ATR_PCT    = 0.015;
const MMR            = 0.004;
const FLOOR_CONFIRM  = 2;
const FLOOR_MAX_WAIT = 5;

const POOL_TOTAL        = 1000;
const POOL_MIN_RESERVE  = 100;
const POOL_MAX_DEPLOYED = 0.90;

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

const SYMBOL_CONFIG: Array<{ symbol: string; capitalUSD: number }> = [
  { symbol: 'DOTUSDT',    capitalUSD: 150 },
  { symbol: 'AVAXUSDT',   capitalUSD: 150 },
  { symbol: 'NEARUSDT',   capitalUSD: 150 },
  { symbol: 'ATOMUSDT',   capitalUSD: 150 },
  { symbol: 'SANDUSDT',   capitalUSD: 100 },
  { symbol: 'FILUSDT',    capitalUSD: 100 },
  { symbol: 'CRVUSDT',    capitalUSD: 100 },
  { symbol: 'XRPUSDT',    capitalUSD: 100 },
  { symbol: 'ALGOUSDT',   capitalUSD: 100 },
  { symbol: 'GRTUSDT',    capitalUSD: 100 },
  { symbol: 'AAVEUSDT',   capitalUSD: 100 },
  { symbol: 'AXSUSDT',    capitalUSD: 100 },
  { symbol: 'UNIUSDT',    capitalUSD: 100 },
  { symbol: 'SUIUSDT',    capitalUSD: 100 },
  { symbol: 'DOGEUSDT',   capitalUSD: 100 },
  { symbol: 'INJUSDT',    capitalUSD: 100 },
  { symbol: 'LTCUSDT',    capitalUSD: 100 },
  { symbol: 'WLDUSDT',    capitalUSD:  75 },
  { symbol: 'RENDERUSDT', capitalUSD:  75 },
  { symbol: 'BCHUSDT',    capitalUSD:  75 },
  { symbol: 'APTUSDT',    capitalUSD:  75 },
];

const STOP_BUFFERS = [0.05, 0.10, 0.15, 0.20, 0.25, 0.30];

// ─── Helpers ──────────────────────────────────────────────────────────────────

class CapitalPool {
  private available: number;
  private allocated: Record<string, number> = {};
  constructor(readonly total: number) { this.available = total; }
  allocate(sym: string, amt: number): boolean {
    if (this.allocated[sym]) return true;
    if ((this.total - this.available) / this.total >= POOL_MAX_DEPLOYED) return false;
    if (this.available - amt < POOL_MIN_RESERVE) return false;
    this.available -= amt;
    this.allocated[sym] = amt;
    return true;
  }
  release(sym: string): void {
    const a = this.allocated[sym];
    if (!a) return;
    this.available += a;
    delete this.allocated[sym];
  }
}

function detectFloor(candles: Candle[], from: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[from].l : candles[from].h;
  let stable = 0;
  for (let j = from + 1; j < Math.min(from + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    }
  }
  return Math.min(from + FLOOR_MAX_WAIT, candles.length - 2);
}

function calcLiqPrice(qty: number, avgEntry: number, capital: number): number {
  if (qty <= 0) return 0;
  return (qty * avgEntry - capital) / (qty * (1 - MMR));
}

// ─── Simulación de un episodio con stop dinámico ──────────────────────────────
//
// Retorna:
//   closeDay: índice de cierre (puede ser el stop o el cierre natural)
//   closeReason: 'STOP_HIT' | 'NATURAL'
//   pnlRts: PnL de round-trips realizados dentro del episodio (simplificado)
//   wouldHaveLiquidated: si el episodio habría liquidado sin el stop
//   wasStopFalse: si el stop triggeró pero el precio habría vuelto al rango después

interface EpResult {
  closeDay:            number;
  closeReason:         string;
  daysActive:          number;
  wouldHaveLiquidated: boolean;
  stopTriggered:       boolean;
  stopFalse:           boolean;      // stop innecesario (precio habría recuperado)
  liqPriceAtStop:      number;
  stopPrice:           number;
  pnlApprox:           number;       // PnL aproximado basado en round-trips simulados
}

function simulateEpisodeWithStop(
  candles:    Candle[],
  openIdx:    number,
  maxCloseIdx: number,   // límite natural del episodio (régimen/límite)
  center:     number,
  capital:    number,
  stopBuffer: number,
  atrArr:     number[],
): EpResult {
  const notionalTotal = capital * LEVERAGE * WEL;
  const halfRange     = (atrArr[openIdx] / center) * ATR_MULT * 0.80 / 2;
  const numLevels     = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  const notionalPerLv = notionalTotal / numLevels;
  const lowerLimit    = center * (1 - halfRange * 2);
  const upperLimit    = center * (1 + halfRange * 2);

  // Niveles BUY y SELL
  const buyLevels:  number[] = [];
  const sellLevels: number[] = [];
  for (let i = 1; i <= numLevels; i++) {
    buyLevels.push(center  * (1 - SPACING_PCT * i));
    sellLevels.push(center * (1 + SPACING_PCT * i));
  }

  const filledBuys  = new Set<number>();
  const filledSells = new Set<number>();
  let pnlRts = 0;
  let wouldHaveLiquidated = false;
  let stopDay    = -1;
  let stopPrice  = 0;
  let stopLiqP   = 0;
  let naturalClose = maxCloseIdx;

  for (let day = openIdx; day <= maxCloseIdx && day < candles.length; day++) {
    const c = candles[day];

    // Fills de BUY (precio baja hasta el nivel)
    for (let li = 0; li < buyLevels.length; li++) {
      if (!filledBuys.has(li) && c.l <= buyLevels[li]) filledBuys.add(li);
    }
    // Fills de SELL (precio sube hasta el nivel) — round-trip si el BUY mismo nivel ya llenó
    for (let li = 0; li < sellLevels.length; li++) {
      if (!filledSells.has(li) && filledBuys.has(li) && c.h >= sellLevels[li]) {
        filledSells.add(li);
        // Profit aproximado: (sell - buy) × qty - fees
        const buyP  = buyLevels[li];
        const sellP = sellLevels[li];
        const qty   = notionalPerLv / buyP;
        pnlRts += qty * (sellP - buyP) - (qty * buyP + qty * sellP) * 0.0002;
      }
    }

    // Calcular liq price actual
    if (filledBuys.size === 0) continue;

    let totalQty = 0, totalCost = 0;
    for (const li of filledBuys) {
      if (filledSells.has(li)) continue;  // ya cerrada, no cuenta en posición abierta
      const price = buyLevels[li];
      const qty   = notionalPerLv / price;
      totalQty  += qty;
      totalCost += notionalPerLv;
    }

    if (totalQty <= 0) continue;

    const avgEntry = totalCost / totalQty;
    const liqPrice = calcLiqPrice(totalQty, avgEntry, capital);

    if (liqPrice <= 0) continue;

    // ¿Se habría liquidado sin stop?
    if (c.l <= liqPrice) wouldHaveLiquidated = true;

    // ¿El stop triggeró?
    const sp = liqPrice * (1 + stopBuffer);
    if (c.l <= sp && stopDay === -1) {
      stopDay   = day;
      stopPrice = sp;
      stopLiqP  = liqPrice;
      break;
    }
  }

  // ¿El stop fue falso? (precio habría recuperado si no hubiéramos cerrado)
  let stopFalse = false;
  if (stopDay !== -1 && !wouldHaveLiquidated) {
    // El stop triggeró pero el precio no llegó a liq — fue innecesario
    // Además, revisar si el precio volvió por encima del centro dentro de los 10 días siguientes
    const lookAhead = Math.min(stopDay + 10, candles.length - 1);
    for (let d = stopDay + 1; d <= lookAhead; d++) {
      if (candles[d].h >= center * 0.95) { stopFalse = true; break; }
    }
  }

  const closeDay    = stopDay !== -1 ? stopDay : naturalClose;
  const closeReason = stopDay !== -1 ? 'STOP_HIT' : 'NATURAL';

  return {
    closeDay,
    closeReason,
    daysActive:            closeDay - openIdx,
    wouldHaveLiquidated,
    stopTriggered:         stopDay !== -1,
    stopFalse,
    liqPriceAtStop:        stopLiqP,
    stopPrice,
    pnlApprox:             pnlRts,
  };
}

// ─── Estadísticas por buffer ──────────────────────────────────────────────────

interface BufferStats {
  buffer:            number;
  totalEpisodes:     number;
  liqAvoided:        number;    // habrían liquidado → stop los salvó
  stopsFalse:        number;    // stop innecesario (precio recuperó)
  stopsTotal:        number;    // total de stops triggerados
  pnlTotal:          number;
  avgDaysActive:     number;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔════════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-15: Sweep de stops dinámicos — Stop = liqPrice × (1 + buffer)        ║');
  console.log('║  21 símbolos · 5x leverage · buffers 5%→30%                             ║');
  console.log('╚════════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  console.log('  Cargando datos...');
  const loaded: Array<{
    symbol: string; capitalUSD: number;
    candles: Candle[]; regimeBars: RegimeBar[]; atrArr: number[];
  }> = [];

  for (const { symbol, capitalUSD } of SYMBOL_CONFIG) {
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO);
      if (candles.length < 200) continue;
      loaded.push({ symbol, capitalUSD, candles, regimeBars: calcRegime(candles), atrArr: calcAtr(candles, 14) });
      process.stdout.write(`  ✓ ${symbol}\n`);
    } catch { process.stdout.write(`  ✗ ${symbol}\n`); }
  }

  // Para cada buffer, correr la simulación completa
  const allStats: BufferStats[] = [];

  // Baseline: sin stops (lo que ya teníamos en sg-13/sg-14)
  const bufferList = [null, ...STOP_BUFFERS];  // null = sin stop

  for (const stopBuffer of bufferList) {
    const label = stopBuffer === null ? 'SIN STOP' : `${(stopBuffer * 100).toFixed(0)}%`;
    process.stdout.write(`\n  Simulando buffer=${label}...`);

    const pool = new CapitalPool(POOL_TOTAL);
    let totalEpisodes  = 0;
    let liqAvoided     = 0;
    let stopsFalse     = 0;
    let stopsTotal     = 0;
    let pnlTotal       = 0;
    let sumDays        = 0;
    let liqWouldOccur  = 0;

    for (const { symbol, capitalUSD, candles, regimeBars, atrArr } of loaded) {
      type SymState = 'IDLE' | 'NEUTRAL_WAITING' | 'PAUSED';
      let state: SymState   = 'IDLE';
      let waitingSince: number | null = null;
      let i = 50;

      while (i < candles.length - 3) {
        const rb = regimeBars[i];

        if (rb.regime === 'NO_GRID') {
          if (state !== 'IDLE') { pool.release(symbol); state = 'PAUSED'; }
          i++; continue;
        }
        if (state === 'PAUSED') state = 'IDLE';

        if (state === 'NEUTRAL_WAITING') {
          const waitDays = waitingSince !== null ? i - waitingSince : 999;
          if (NEUTRAL_REGIMES.includes(rb.regime) || waitDays >= FLOOR_MAX_WAIT) {
            state = 'IDLE'; waitingSince = null;
          } else { i++; continue; }
        }

        if (state === 'IDLE') {
          const atr = atrArr[i];
          if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }
          if (!NEUTRAL_REGIMES.includes(rb.regime)) { i++; continue; }
          if (!pool.allocate(symbol, capitalUSD)) { i++; continue; }

          // Encontrar cierre natural del episodio
          const center     = candles[i].c;
          const halfRange  = (atrArr[i] / center) * ATR_MULT * 0.80 / 2;
          const lowerLimit = center * (1 - halfRange * 2);
          const upperLimit = center * (1 + halfRange * 2);

          let naturalClose = i + 1;
          let naturalReason = 'END';
          while (naturalClose < candles.length - 1) {
            const cc = candles[naturalClose];
            const rc = regimeBars[naturalClose];
            if (!NEUTRAL_REGIMES.includes(rc.regime)) { naturalReason = 'REGIME_EXIT'; break; }
            if (cc.h >= upperLimit) { naturalReason = 'DGT_UPSIDE'; break; }
            if (cc.l <= lowerLimit) { naturalReason = 'DGT_DOWNSIDE'; break; }
            naturalClose++;
          }

          // Simular con stop (o sin stop si buffer es null)
          const ep = simulateEpisodeWithStop(
            candles, i, naturalClose, center, capitalUSD,
            stopBuffer ?? -1,  // -1 = desactivado
            atrArr,
          );

          totalEpisodes++;
          sumDays  += ep.daysActive;
          pnlTotal += ep.pnlApprox;

          if (ep.wouldHaveLiquidated) liqWouldOccur++;
          if (stopBuffer !== null) {
            if (ep.stopTriggered) {
              stopsTotal++;
              if (ep.wouldHaveLiquidated) liqAvoided++;
              if (ep.stopFalse)           stopsFalse++;
            }
          }

          // Avanzar
          if (ep.closeReason === 'STOP_HIT') {
            // Stop hit → liberar capital y volver a IDLE
            pool.release(symbol);
            state = 'IDLE';
            i = ep.closeDay + 1;
          } else if (naturalReason === 'DGT_DOWNSIDE' || naturalReason === 'DGT_UPSIDE') {
            const dir = naturalReason === 'DGT_DOWNSIDE' ? 'DOWN' : 'UP';
            const floorIdx = detectFloor(candles, naturalClose, dir);
            state = 'NEUTRAL_WAITING';
            waitingSince = naturalClose;
            i = Math.min(floorIdx, candles.length - 4);
          } else {
            pool.release(symbol);
            state = 'IDLE';
            i = naturalClose + 1;
          }
          continue;
        }

        i++;
      }
      if (state !== 'IDLE' && state !== 'PAUSED') pool.release(symbol);
    }

    const stats: BufferStats = {
      buffer:        stopBuffer ?? -1,
      totalEpisodes,
      liqAvoided,
      stopsFalse,
      stopsTotal,
      pnlTotal,
      avgDaysActive: totalEpisodes > 0 ? sumDays / totalEpisodes : 0,
    };

    if (stopBuffer === null) {
      // Baseline: reportar liqWouldOccur como referencia
      (stats as BufferStats & { liqWouldOccur?: number }).liqAvoided = liqWouldOccur;
    }

    allStats.push(stats);
    process.stdout.write(` ✓ eps=${totalEpisodes} pnl=+$${pnlTotal.toFixed(0)} stops=${stopsTotal} liqAvoided=${liqAvoided}\n`);
  }

  // ─── Tabla de resultados ──────────────────────────────────────────────────

  console.log('');
  console.log('  ┌────────────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  COMPARATIVA DE STOPS — Stop = liqPrice × (1 + buffer)                        │');
  console.log('  └────────────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Buffer'.padEnd(10)} ${'PnL$'.padStart(9)} ${'Eps'.padStart(5)} ${'LiqEvit'.padStart(8)} ${'StopFalso'.padStart(10)} ${'StopTotal'.padStart(10)} ${'DíasProm'.padStart(9)}`);
  console.log(`  ${'─'.repeat(66)}`);

  const baseline = allStats[0];
  for (const s of allStats) {
    const label   = s.buffer < 0 ? 'SIN STOP' : `+${(s.buffer * 100).toFixed(0)}%`;
    const pnlDiff = s.buffer < 0 ? '' : ` (${s.pnlTotal >= baseline.pnlTotal ? '+' : ''}${(s.pnlTotal - baseline.pnlTotal).toFixed(0)})`;
    const flag    = s.buffer > 0 && s.stopsFalse < s.liqAvoided * 0.5 ? ' ✅' :
                    s.buffer > 0 && s.stopsFalse > s.liqAvoided       ? ' ⚠️' : '';
    console.log(
      `  ${label.padEnd(10)} ${('+$' + s.pnlTotal.toFixed(0) + pnlDiff).padStart(20)} ` +
      `${String(s.totalEpisodes).padStart(5)} ${String(s.liqAvoided).padStart(8)} ` +
      `${String(s.stopsFalse).padStart(10)} ${String(s.stopsTotal).padStart(10)} ` +
      `${s.avgDaysActive.toFixed(1).padStart(9)}${flag}`,
    );
  }

  console.log(`  ${'─'.repeat(66)}`);
  console.log('');
  console.log('  Nota: "LiqEvit" en SIN STOP = total de episodios que habrían liquidado (referencia)');
  console.log('  "StopFalso" = stop triggeró pero precio recuperó a >95% del centro en 10 días');
  console.log('');

  // Recomendación
  const candidates = allStats.filter((s) => s.buffer > 0 && s.liqAvoided > 0);
  if (candidates.length > 0) {
    const best = candidates.reduce((a, b) => {
      const scoreA = a.liqAvoided - a.stopsFalse * 0.5;
      const scoreB = b.liqAvoided - b.stopsFalse * 0.5;
      return scoreA >= scoreB ? a : b;
    });
    console.log(`  RECOMENDACIÓN: buffer +${(best.buffer * 100).toFixed(0)}%`);
    console.log(`    → Evita ${best.liqAvoided} liquidaciones con solo ${best.stopsFalse} stops falsos`);
    console.log(`    → Stop se ubica en liqPrice × ${(1 + best.buffer).toFixed(2)}`);
    console.log(`    → En producción: GridMonitor computa liqPrice cada hora y ajusta el stop`);
  }

  console.log('');
}

main().catch(console.error);
