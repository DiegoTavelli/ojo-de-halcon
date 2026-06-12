/**
 * SG-14: Validador de liquidaciones
 *
 * Para cada episodio NEUTRAL activo del modelo sg-13, simula día a día:
 *   - Qué BUY levels se llenaron acumulativamente
 *   - Avg entry y qty total resultante
 *   - Precio de liquidación (fórmula Binance isolated margin)
 *   - Si algún low diario tocó o superó el precio de liquidación
 *
 * Fórmula: Liq = (Qty × AvgEntry − Capital) / (Qty × (1 − MMR))
 * MMR = 0.40% para notional < $5,000 (nuestro rango de operación)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-14-liquidation-validator.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Config — idéntica a sg-13 ────────────────────────────────────────────────

const SPACING_PCT  = 0.020;
const ATR_MULT     = 5;
const LEVERAGE     = 5;
const WEL          = 0.80;
const MIN_ATR_PCT  = 0.015;
const MMR          = 0.004;   // 0.40% — bracket < $5,000
const FLOOR_CONFIRM = 2;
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

// ─── Pool (réplica mínima) ────────────────────────────────────────────────────

class CapitalPool {
  private available: number;
  private allocated: Record<string, number> = {};
  constructor(readonly total: number) { this.available = total; }
  allocate(symbol: string, amount: number): boolean {
    if (this.allocated[symbol]) return true;
    if ((this.total - this.available) / this.total >= POOL_MAX_DEPLOYED) return false;
    if (this.available - amount < POOL_MIN_RESERVE) return false;
    this.available -= amount;
    this.allocated[symbol] = amount;
    return true;
  }
  release(symbol: string): void {
    const a = this.allocated[symbol];
    if (!a) return;
    this.available += a;
    delete this.allocated[symbol];
  }
}

// ─── Liquidación ──────────────────────────────────────────────────────────────

function calcLiqPrice(qty: number, avgEntry: number, capital: number): number {
  if (qty <= 0) return 0;
  return (qty * avgEntry - capital) / (qty * (1 - MMR));
}

// ─── Resultado de validación por episodio ─────────────────────────────────────

interface LiqEvent {
  symbol:     string;
  openDate:   string;
  liqDate:    string;
  liqPrice:   number;
  lowOfDay:   number;
  center:     number;
  capital:    number;
  daysActive: number;
}

interface EpSummary {
  symbol:    string;
  openDate:  string;
  closeDate: string;
  capital:   number;
  center:    number;
  lowerLimit: number;
  liqEvents: LiqEvent[];
  minBuffer: number;   // % mínimo de buffer entre low y liq en cualquier día
  safe:      boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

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

// ─── Validación de liquidación para un episodio ───────────────────────────────
//
// Durante el episodio, simulamos exactamente qué BUY levels se llenaron
// cada día (usando candle.low para detectar si el precio tocó el nivel).
// Calculamos Liq Price en cada día y comparamos con candle.low.

function validateEpisode(
  candles:     Candle[],
  openIdx:     number,
  closeIdx:    number,
  center:      number,
  capital:     number,
): { events: LiqEvent[]; minBuffer: number } {
  const notionalTotal = capital * LEVERAGE * WEL;
  const halfRange     = (calcAtr([...candles], 14)[openIdx] / center) * ATR_MULT * 0.80 / 2;
  const numLevels     = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  const notionalPerLv = notionalTotal / numLevels;

  // Construir niveles BUY: center*(1 - spacing*i) para i=1..numLevels
  const buyLevels: number[] = [];
  for (let i = 1; i <= numLevels; i++) {
    buyLevels.push(center * (1 - SPACING_PCT * i));
  }

  const filledLevels = new Set<number>();  // índice del nivel llenado
  const events: LiqEvent[] = [];
  let minBuffer = Infinity;

  for (let day = openIdx; day <= closeIdx && day < candles.length; day++) {
    const c = candles[day];

    // Llenar cualquier BUY level cuyo precio <= low de hoy
    for (let li = 0; li < buyLevels.length; li++) {
      if (!filledLevels.has(li) && c.l <= buyLevels[li]) {
        filledLevels.add(li);
      }
    }

    if (filledLevels.size === 0) continue;

    // Calcular avg entry y qty total
    let totalQty  = 0;
    let totalCost = 0;
    for (const li of filledLevels) {
      const price = buyLevels[li];
      const qty   = notionalPerLv / price;
      totalQty  += qty;
      totalCost += notionalPerLv;  // = qty × price
    }
    const avgEntry = totalCost / totalQty;
    const liqPrice = calcLiqPrice(totalQty, avgEntry, capital);

    // Buffer: qué tan lejos está el low de la liquidación (positivo = seguro)
    const buffer = liqPrice > 0 ? (c.l - liqPrice) / c.l * 100 : 100;
    if (buffer < minBuffer) minBuffer = buffer;

    // ¿El low tocó o cruzó el precio de liquidación?
    if (liqPrice > 0 && c.l <= liqPrice) {
      const date = new Date(c.ts).toISOString().slice(0, 10);
      const openDate = new Date(candles[openIdx].ts).toISOString().slice(0, 10);
      events.push({
        symbol:     '',
        openDate,
        liqDate:    date,
        liqPrice,
        lowOfDay:   c.l,
        center,
        capital,
        daysActive: day - openIdx,
      });
    }
  }

  return { events, minBuffer: minBuffer === Infinity ? 100 : minBuffer };
}

// ─── Simulación completa (replica lógica sg-13 para extraer episodios) ────────

async function main() {
  console.log('');
  console.log('╔════════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-14: Validador de liquidaciones — 21 símbolos                         ║');
  console.log('║  Verifica si algún low diario tocó el precio de liquidación              ║');
  console.log('║  Fórmula: Liq = (Qty × AvgEntry − Capital) / (Qty × (1 − MMR=0.4%))    ║');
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
      loaded.push({
        symbol, capitalUSD,
        candles,
        regimeBars: calcRegime(candles),
        atrArr:     calcAtr(candles, 14),
      });
      process.stdout.write(`  ✓ ${symbol}\n`);
    } catch { process.stdout.write(`  ✗ ${symbol}\n`); }
  }

  const pool = new CapitalPool(POOL_TOTAL);
  const allEpisodeSummaries: EpSummary[] = [];
  let totalEpisodes = 0;
  let liqEpisodes   = 0;

  console.log('');
  console.log('  Validando episodios...');

  for (const { symbol, capitalUSD, candles, regimeBars, atrArr } of loaded) {
    const regimeStr = regimeBars.map((r) => r.regime as string);

    type SymState = 'IDLE' | 'NEUTRAL_WAITING' | 'PAUSED';
    let state: SymState = 'IDLE';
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
        const waitDays  = waitingSince !== null ? i - waitingSince : 999;
        const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
        if (isNeutral || waitDays >= FLOOR_MAX_WAIT) {
          state = 'IDLE'; waitingSince = null;
        } else { i++; continue; }
      }

      if (state === 'IDLE') {
        const atr = atrArr[i];
        if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }

        const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
        if (!isNeutral) { i++; continue; }  // solo validamos NEUTRAL

        if (!pool.allocate(symbol, capitalUSD)) { i++; continue; }

        // Simular la duración del episodio (find closeDay)
        const center     = candles[i].c;
        const atrPct     = (atrArr[i] ?? 0) / center;
        const halfRange  = atrPct * ATR_MULT * 0.80 / 2;
        const upperLimit = center * (1 + halfRange * 2);
        const lowerLimit = center * (1 - halfRange * 2);

        // Avanzar hasta que: precio salga del rango, régimen cambie, o fin de datos
        let closeIdx = i + 1;
        let closeReason = 'END';

        while (closeIdx < candles.length - 1) {
          const cClose = candles[closeIdx];
          const rClose = regimeBars[closeIdx];

          if (!NEUTRAL_REGIMES.includes(rClose.regime)) { closeReason = 'REGIME_EXIT'; break; }
          if (cClose.h >= upperLimit) { closeReason = 'DGT_UPSIDE'; break; }
          if (cClose.l <= lowerLimit) { closeReason = 'DGT_DOWNSIDE'; break; }
          closeIdx++;
        }

        // Validar liquidación durante este episodio
        const { events, minBuffer } = validateEpisode(candles, i, closeIdx, center, capitalUSD);

        const openDate  = new Date(candles[i].ts).toISOString().slice(0, 10);
        const closeDate = new Date(candles[closeIdx].ts).toISOString().slice(0, 10);

        const epSummary: EpSummary = {
          symbol, openDate, closeDate, capital: capitalUSD,
          center, lowerLimit, liqEvents: events.map((e) => ({ ...e, symbol })),
          minBuffer, safe: events.length === 0,
        };

        allEpisodeSummaries.push(epSummary);
        totalEpisodes++;
        if (events.length > 0) liqEpisodes++;

        // Continuar: si fue re-anchor, entrar en WAITING
        if (closeReason === 'DGT_DOWNSIDE' || closeReason === 'DGT_UPSIDE') {
          const dir = closeReason === 'DGT_DOWNSIDE' ? 'DOWN' : 'UP';
          const floorIdx = detectFloor(candles, closeIdx, dir);
          state = 'NEUTRAL_WAITING';
          waitingSince = closeIdx;
          i = Math.min(floorIdx, candles.length - 4);
        } else {
          pool.release(symbol);
          state = 'IDLE';
          i = closeIdx + 1;
        }
        continue;
      }

      i++;
    }

    if (state !== 'IDLE' && state !== 'PAUSED') pool.release(symbol);
  }

  // ─── RESULTADOS ───────────────────────────────────────────────────────────

  const allLiqEvents = allEpisodeSummaries.flatMap((e) => e.liqEvents);
  const safeEps      = allEpisodeSummaries.filter((e) => e.safe);
  const unsafeEps    = allEpisodeSummaries.filter((e) => !e.safe);

  // Buffer mínimo por símbolo
  const bufferBySym: Record<string, number[]> = {};
  for (const ep of allEpisodeSummaries) {
    if (!bufferBySym[ep.symbol]) bufferBySym[ep.symbol] = [];
    bufferBySym[ep.symbol].push(ep.minBuffer);
  }

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESULTADO GLOBAL                                                        │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  Episodios NEUTRAL analizados:  ${totalEpisodes}`);
  console.log(`  Episodios seguros (sin liq):   ${safeEps.length}  (${(safeEps.length/totalEpisodes*100).toFixed(1)}%)`);
  console.log(`  Episodios con liquidación:     ${liqEpisodes}  (${(liqEpisodes/totalEpisodes*100).toFixed(1)}%)`);
  console.log(`  Eventos de liquidación totales:${allLiqEvents.length}`);
  console.log('');

  if (liqEpisodes === 0) {
    console.log('  ✅ MODELO VALIDADO: ningún episodio alcanzó el precio de liquidación.');
    console.log('     Con 5x leverage y ATR×5 de rango, el buffer es suficiente en todos los casos.');
  } else {
    console.log('  ⚠️  LIQUIDACIONES DETECTADAS — ver detalle abajo.');
  }

  // Buffer por símbolo
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  BUFFER MÍNIMO POR SÍMBOLO (% entre low diario y liq price)             │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Símbolo'.padEnd(14)} ${'Eps'.padStart(4)} ${'Buffer mín%'.padStart(12)} ${'Buffer prom%'.padStart(13)} ${'Liq events'.padStart(11)}`);
  console.log(`  ${'─'.repeat(58)}`);

  const symStats = Object.entries(bufferBySym)
    .map(([sym, bufs]) => ({
      sym,
      eps: bufs.length,
      minBuf: Math.min(...bufs),
      avgBuf: bufs.reduce((a, b) => a + b, 0) / bufs.length,
      liqEvts: allLiqEvents.filter((e) => e.symbol === sym).length,
    }))
    .sort((a, b) => a.minBuf - b.minBuf);

  for (const s of symStats) {
    const flag = s.liqEvts > 0 ? ' ⚠️' : s.minBuf < 5 ? ' !' : '';
    console.log(
      `  ${s.sym.padEnd(14)} ${String(s.eps).padStart(4)} ${s.minBuf.toFixed(1).padStart(11)}% ${s.avgBuf.toFixed(1).padStart(12)}%  ${String(s.liqEvts).padStart(10)}${flag}`,
    );
  }

  // Detalle de liquidaciones
  if (allLiqEvents.length > 0) {
    console.log('');
    console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
    console.log('  │  DETALLE DE LIQUIDACIONES                                               │');
    console.log('  └──────────────────────────────────────────────────────────────────────────┘');
    console.log('');
    for (const ev of allLiqEvents.slice(0, 20)) {
      console.log(
        `  ${ev.symbol.padEnd(14)} abierto ${ev.openDate} → liq ${ev.liqDate}  ` +
        `liq=$${ev.liqPrice.toFixed(4)}  low=$${ev.lowOfDay.toFixed(4)}  ` +
        `centro=$${ev.center.toFixed(4)}  día+${ev.daysActive}`
      );
    }
    if (allLiqEvents.length > 20) console.log(`  ... y ${allLiqEvents.length - 20} más`);
  }

  // Episodios con buffer más ajustado (top 10 más peligrosos)
  const tightest = [...allEpisodeSummaries]
    .filter((e) => e.minBuffer < 100)
    .sort((a, b) => a.minBuffer - b.minBuffer)
    .slice(0, 10);

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  TOP 10 EPISODIOS CON MENOR BUFFER (más peligrosos)                     │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Símbolo'.padEnd(14)} ${'Apertura'.padEnd(12)} ${'Cierre'.padEnd(12)} ${'Buffer mín%'.padStart(12)} ${'Liq events'.padStart(11)}`);
  console.log(`  ${'─'.repeat(66)}`);
  for (const ep of tightest) {
    const flag = ep.liqEvents.length > 0 ? ' ⚠️  LIQUIDADO' : ep.minBuffer < 5 ? ' !' : '';
    console.log(
      `  ${ep.symbol.padEnd(14)} ${ep.openDate.padEnd(12)} ${ep.closeDate.padEnd(12)} ${ep.minBuffer.toFixed(1).padStart(11)}%  ${String(ep.liqEvents.length).padStart(10)}${flag}`
    );
  }

  console.log('');
  console.log(`  Configuración validada: 5x leverage · ATR×5 rango · MMR 0.40%`);
  console.log('');
}

main().catch(console.error);
