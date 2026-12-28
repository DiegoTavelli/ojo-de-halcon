/**
 * SG-18: ¿Cuántos días lleva el régimen lateral cuando abrimos el grid?
 *
 * Pregunta clave: si el régimen lateral empezó hace 20 días y recién hoy
 * abrimos el grid, ¿estamos entrando tarde? ¿Los episodios abiertos cuando
 * el régimen ya lleva muchos días tienen peor outcome?
 *
 * Métricas:
 *   - "regime age at open" = días consecutivos en régimen válido ANTES de abrir
 *   - PnL total del episodio vs regime age → ¿hay degradación con edad alta?
 *   - Close reason vs regime age → ¿los REGIME_EXIT tempranos son entradas tardías?
 *   - Distribución de duración total de períodos laterales (cuántos días dura un lateral típico)
 *
 * USO:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-18-regime-age-at-open.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Parámetros productivos ───────────────────────────────────────────────────

const SPACING_PCT    = 0.020;
const ATR_MULT       = 5;
const LEVERAGE       = 5;
const WEL            = 0.80;
const MIN_ATR_PCT    = 0.015;
const FLOOR_CONFIRM  = 2;
const FLOOR_MAX_WAIT = 5;

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

const SYMBOLS = [
  { symbol: 'DOTUSDT',    capitalUSD: 150 },
  { symbol: 'AVAXUSDT',   capitalUSD: 150 },
  { symbol: 'NEARUSDT',   capitalUSD: 150 },
  { symbol: 'ATOMUSDT',   capitalUSD: 150 },
  { symbol: 'FILUSDT',    capitalUSD: 100 },
  { symbol: 'CRVUSDT',    capitalUSD: 100 },
  { symbol: 'XRPUSDT',    capitalUSD: 100 },
  { symbol: 'AAVEUSDT',   capitalUSD: 100 },
  { symbol: 'UNIUSDT',    capitalUSD: 100 },
  { symbol: 'DOGEUSDT',   capitalUSD: 100 },
  { symbol: 'SUIUSDT',    capitalUSD: 100 },
  { symbol: 'INJUSDT',    capitalUSD: 100 },
  { symbol: 'RENDERUSDT', capitalUSD: 100 },
  { symbol: 'WLDUSDT',    capitalUSD:  75 },
  { symbol: 'APTUSDT',    capitalUSD:  75 },
  { symbol: 'OPUSDT',     capitalUSD:  75 },
  { symbol: 'LTCUSDT',    capitalUSD:  75 },
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface EpisodeWithAge {
  symbol:      string;
  regimeAge:   number;   // días consecutivos en régimen válido ANTES de abrir
  daysActive:  number;   // duración del episodio
  closeReason: string;
  totalPnl:    number;   // realized + inventory al cierre
  realizedPnl: number;
}

interface RegimePeriod {
  startDay: number;
  endDay:   number;
  duration: number;   // días
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildNeutral(candles: Candle[], idx: number, atrArr: number[], capital: number): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct    = atr / price;
  const halfRange = atrPct * ATR_MULT * 0.80 / 2;
  const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  return {
    type: 'NEUTRAL', centerPrice: price,
    upperLimit:    price * (1 + halfRange * 2),
    lowerLimit:    price * (1 - halfRange * 2),
    spacingPct:    SPACING_PCT, levels,
    capitalUSD:    capital, leverage: LEVERAGE, wel: WEL, fundingPerDay: 0,
  };
}

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable  = 0;
  for (let j = fromDay + 1; j < Math.min(fromDay + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    }
  }
  return Math.min(fromDay + FLOOR_MAX_WAIT, candles.length - 2);
}

function percentile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(Math.floor(s.length * p), s.length - 1)];
}

function mean(arr: number[]): number {
  return arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : 0;
}

// ─── Simulación por símbolo ───────────────────────────────────────────────────

function runSymbol(
  symbol: string, candles: Candle[], regimeBars: RegimeBar[], capital: number,
): { episodes: EpisodeWithAge[]; regimePeriods: RegimePeriod[] } {
  const atrArr = calcAtr(candles, 14);
  const episodes: EpisodeWithAge[] = [];
  const regimePeriods: RegimePeriod[] = [];

  // ── Calcular períodos laterales consecutivos (para distribución de duración) ─
  let periodStart: number | null = null;
  for (let i = 50; i < regimeBars.length; i++) {
    const isValid = NEUTRAL_REGIMES.includes(regimeBars[i].regime);
    if (isValid && periodStart === null) periodStart = i;
    if (!isValid && periodStart !== null) {
      regimePeriods.push({ startDay: periodStart, endDay: i - 1, duration: i - periodStart });
      periodStart = null;
    }
  }
  if (periodStart !== null) {
    regimePeriods.push({ startDay: periodStart, endDay: regimeBars.length - 1, duration: regimeBars.length - periodStart });
  }

  // ── Simular episodios ─────────────────────────────────────────────────────
  type State = 'IDLE' | 'WAITING';
  let state: State = 'IDLE';
  let waitingSince: number | null = null;
  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (state === 'WAITING') {
      const waitDays  = waitingSince !== null ? i - waitingSince : 999;
      const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
      if (isNeutral || waitDays >= FLOOR_MAX_WAIT) { state = 'IDLE'; waitingSince = null; }
      else { i++; continue; }
    }

    if (rb.regime === 'NO_GRID' || !NEUTRAL_REGIMES.includes(rb.regime)) { i++; continue; }

    const atr = atrArr[i];
    if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }

    const cfg = buildNeutral(candles, i, atrArr, capital);
    if (!cfg) { i++; continue; }

    // ── Calcular regime age: cuántos días lleva el régimen actual ANTES de hoy ─
    let regimeAge = 0;
    for (let back = i - 1; back >= 50; back--) {
      if (NEUTRAL_REGIMES.includes(regimeBars[back].regime)) regimeAge++;
      else break;
    }

    // ── Simular episodio ──────────────────────────────────────────────────────
    const sim: GridSimResult = simulateGrid(candles, cfg, i);
    if (!sim || sim.closeDay <= i) { i++; continue; }

    const realizedPnl = sim.roundTrips.reduce((s, rt) => s + rt.profitUSD, 0);

    episodes.push({
      symbol,
      regimeAge,
      daysActive:  sim.daysActive,
      closeReason: sim.closeReason,
      realizedPnl,
      totalPnl:    sim.totalPnl,
    });

    // Re-anchor: esperar floor
    if (sim.closeReason === 'DGT_UPSIDE' || sim.closeReason === 'DGT_DOWNSIDE_HOLD') {
      const dir = sim.closeReason === 'DGT_UPSIDE' ? 'UP' : 'DOWN';
      const resumeDay = detectFloor(candles, sim.closeDay, dir);
      i = resumeDay;
      state = 'IDLE';
    } else {
      i = sim.closeDay + 1;
      state = 'IDLE';
    }
  }

  return { episodes, regimePeriods };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const W = 110;
  console.log('═'.repeat(W));
  console.log(' SG-18 — Regime Age at Open: ¿entramos tarde en el lateral?');
  console.log('═'.repeat(W));

  const allEpisodes:      EpisodeWithAge[] = [];
  const allRegimePeriods: RegimePeriod[]   = [];

  for (const { symbol, capitalUSD } of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(16)} cargando...\r`);
    const candles    = await fetchCandles(symbol, '1d', FROM, TO, false);
    const regimeBars = calcRegime(candles);
    const { episodes, regimePeriods } = runSymbol(symbol, candles, regimeBars, capitalUSD);
    allEpisodes.push(...episodes);
    allRegimePeriods.push(...regimePeriods);
    process.stdout.write(`  ${symbol.padEnd(16)} episodes=${episodes.length}  periods=${regimePeriods.length}\n`);
  }

  const total = allEpisodes.length;
  console.log(`\nTotal episodios: ${total}\n`);

  // ─── 1. Distribución de duración de períodos laterales ─────────────────────

  console.log('═'.repeat(W));
  console.log(' 1. ¿CUÁNTO DURA UN PERÍODO LATERAL? (distribución completa)');
  console.log('═'.repeat(W));
  const durations = allRegimePeriods.map(p => p.duration);
  console.log(` N períodos: ${durations.length}`);
  console.log(` p10: ${percentile(durations, 0.10).toFixed(0)}d  p25: ${percentile(durations, 0.25).toFixed(0)}d  median: ${percentile(durations, 0.50).toFixed(0)}d  p75: ${percentile(durations, 0.75).toFixed(0)}d  p90: ${percentile(durations, 0.90).toFixed(0)}d`);
  console.log(` mean: ${mean(durations).toFixed(1)}d`);

  // ─── 2. Distribución de regime age al abrir ────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 2. ¿CUÁNTOS DÍAS LLEVA EL LATERAL CUANDO ABRIMOS EL GRID?');
  console.log('═'.repeat(W));
  const ages = allEpisodes.map(e => e.regimeAge);
  console.log(` p10: ${percentile(ages, 0.10).toFixed(0)}d  p25: ${percentile(ages, 0.25).toFixed(0)}d  median: ${percentile(ages, 0.50).toFixed(0)}d  p75: ${percentile(ages, 0.75).toFixed(0)}d  p90: ${percentile(ages, 0.90).toFixed(0)}d`);
  console.log(` mean: ${mean(ages).toFixed(1)}d`);

  // ─── 3. PnL y close reason por bucket de regime age ───────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 3. PnL Y CLOSE REASON POR RÉGIMEN AGE AL ABRIR');
  console.log('═'.repeat(W));
  const SEP = '─'.repeat(W);
  console.log(' Age bucket   │   N  │ PnL mean │ PnL p25 │ PnL med │ PnL p75 │ REGIME_EXIT% │ DGT_UP% │ STOP%');
  console.log(SEP);

  const ageBuckets = [
    { label: '0 días (1er día)' , min: 0,  max: 0  },
    { label: '1-3 días',          min: 1,  max: 3  },
    { label: '4-7 días',          min: 4,  max: 7  },
    { label: '8-14 días',         min: 8,  max: 14 },
    { label: '15-21 días',        min: 15, max: 21 },
    { label: '22-30 días',        min: 22, max: 30 },
    { label: '>30 días',          min: 31, max: 9999},
  ];

  for (const { label, min, max } of ageBuckets) {
    const sub = allEpisodes.filter(e => e.regimeAge >= min && e.regimeAge <= max);
    if (!sub.length) continue;
    const pnls       = sub.map(e => e.totalPnl);
    const regimeExit = sub.filter(e => e.closeReason === 'REGIME_EXIT').length / sub.length * 100;
    const dgtUp      = sub.filter(e => e.closeReason === 'DGT_UPSIDE').length / sub.length * 100;
    const stop       = sub.filter(e => e.closeReason === 'DYNAMIC_STOP').length / sub.length * 100;
    console.log(
      ` ${label.padEnd(14)} │ ${String(sub.length).padStart(4)} │` +
      ` ${mean(pnls).toFixed(2).padStart(8)} │` +
      ` ${percentile(pnls, 0.25).toFixed(2).padStart(7)} │` +
      ` ${percentile(pnls, 0.50).toFixed(2).padStart(7)} │` +
      ` ${percentile(pnls, 0.75).toFixed(2).padStart(7)} │` +
      ` ${regimeExit.toFixed(1).padStart(12)}% │` +
      ` ${dgtUp.toFixed(1).padStart(7)}% │` +
      ` ${stop.toFixed(1).padStart(4)}%`
    );
  }

  // ─── 4. ¿Cuánto del período lateral ya consumimos al abrir? ───────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 4. REGIME AGE / PERIOD DURATION — ¿qué % del lateral ya pasó al abrir?');
  console.log('    (solo episodios donde conocemos el período completo)');
  console.log('═'.repeat(W));

  // Para cada episodio, encontrar el período lateral al que pertenece
  // y calcular qué % ya había transcurrido
  const consumed: number[] = [];
  for (const ep of allEpisodes) {
    // Aproximación: regime age vs duración media del lateral
    const medianDuration = percentile(durations, 0.50);
    if (medianDuration > 0) consumed.push(ep.regimeAge / medianDuration);
  }
  console.log(` p10: ${(percentile(consumed, 0.10)*100).toFixed(0)}%  p25: ${(percentile(consumed, 0.25)*100).toFixed(0)}%  median: ${(percentile(consumed, 0.50)*100).toFixed(0)}%  p75: ${(percentile(consumed, 0.75)*100).toFixed(0)}%  p90: ${(percentile(consumed, 0.90)*100).toFixed(0)}%`);

  // ─── 5. ¿Un filtro de max age ayudaría? ───────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 5. IMPACTO DE FILTRO MAX AGE — ¿mejoraría el PnL medio si solo entramos cuando es joven?');
  console.log('═'.repeat(W));
  console.log(' Max age filter  │   N  │ N filtrado │ PnL mean │ PnL med │ REGIME_EXIT%');
  console.log(SEP);

  const allMean = mean(allEpisodes.map(e => e.totalPnl));
  console.log(` Sin filtro      │ ${String(total).padStart(4)} │          — │ ${allMean.toFixed(2).padStart(8)} │ ${percentile(allEpisodes.map(e=>e.totalPnl),0.5).toFixed(2).padStart(7)} │ ${(allEpisodes.filter(e=>e.closeReason==='REGIME_EXIT').length/total*100).toFixed(1).padStart(12)}%`);

  for (const maxAge of [3, 5, 7, 10, 14]) {
    const filtered   = allEpisodes.filter(e => e.regimeAge <= maxAge);
    const excluded   = total - filtered.length;
    const pnls       = filtered.map(e => e.totalPnl);
    const reExit     = filtered.filter(e=>e.closeReason==='REGIME_EXIT').length/filtered.length*100;
    console.log(
      ` age ≤ ${String(maxAge).padEnd(2)}d        │ ${String(filtered.length).padStart(4)} │ ${String(excluded).padStart(10)} │` +
      ` ${mean(pnls).toFixed(2).padStart(8)} │ ${percentile(pnls,0.5).toFixed(2).padStart(7)} │ ${reExit.toFixed(1).padStart(12)}%`
    );
  }

  // ─── 6. Análisis DGT_UPSIDE — ¿vale la pena detectar antes? ──────────────

  const reasons = ['DGT_UPSIDE', 'DGT_DOWNSIDE_HOLD', 'DYNAMIC_STOP', 'END_OF_DATA'];
  console.log('\n' + '═'.repeat(W));
  console.log(' 6. DESGLOSE POR CLOSE REASON — ¿qué pasa en DGT_UPSIDE?');
  console.log('═'.repeat(W));
  console.log(' Close reason       │   N  │   %  │ PnL mean │ PnL p25 │ PnL med │ PnL p75 │ Days mean');
  console.log(SEP);

  for (const r of reasons) {
    const sub  = allEpisodes.filter(e => e.closeReason === r);
    if (!sub.length) continue;
    const pct  = (sub.length / total * 100).toFixed(1);
    const pnls = sub.map(e => e.totalPnl);
    const days = sub.map(e => e.daysActive);
    console.log(
      ` ${r.padEnd(18)} │ ${String(sub.length).padStart(4)} │ ${pct.padStart(4)}% │` +
      ` ${mean(pnls).toFixed(2).padStart(8)} │` +
      ` ${percentile(pnls, 0.25).toFixed(2).padStart(7)} │` +
      ` ${percentile(pnls, 0.50).toFixed(2).padStart(7)} │` +
      ` ${percentile(pnls, 0.75).toFixed(2).padStart(7)} │` +
      ` ${mean(days).toFixed(1).padStart(9)}d`
    );
  }

  // DGT_UPSIDE: ¿cuántos tenían PnL positivo antes de re-anchor?
  const dgtUp = allEpisodes.filter(e => e.closeReason === 'DGT_UPSIDE');
  const dgtUpPos = dgtUp.filter(e => e.realizedPnl > 0);
  const dgtUpNeg = dgtUp.filter(e => e.realizedPnl <= 0);
  console.log(`\n DGT_UPSIDE breakdown:`);
  console.log(`   Con realized PnL > 0 (round trips antes del re-anchor): ${dgtUpPos.length} (${(dgtUpPos.length/dgtUp.length*100).toFixed(0)}%)`);
  console.log(`   Con realized PnL ≤ 0 (precio subió directo, sin round trips): ${dgtUpNeg.length} (${(dgtUpNeg.length/dgtUp.length*100).toFixed(0)}%)`);
  if (dgtUpNeg.length) {
    console.log(`   → Estos ${dgtUpNeg.length} son los que un early warning podría haber cortado antes`);
    console.log(`   → PnL medio en esos casos: $${mean(dgtUpNeg.map(e=>e.totalPnl)).toFixed(2)}`);
  }

  // ¿Cuántos días duran los DGT_UPSIDE antes de llegar al límite?
  console.log(`\n DGT_UPSIDE duración hasta re-anchor:`);
  const dgtDays = dgtUp.map(e => e.daysActive);
  console.log(`   p25: ${percentile(dgtDays, 0.25).toFixed(0)}d  median: ${percentile(dgtDays, 0.50).toFixed(0)}d  p75: ${percentile(dgtDays, 0.75).toFixed(0)}d  mean: ${mean(dgtDays).toFixed(1)}d`);

  console.log('\n' + '═'.repeat(W));
  console.log(' Interpretación:');
  console.log('   Si PnL mean mejora con age bajo → hay valor en esperar el inicio del lateral');
  console.log('   Si REGIME_EXIT% baja con age bajo → las entradas tardías son las que salen antes por cambio de régimen');
  console.log('   Duración mediana del lateral vs age mediana al abrir → cuánto del período ya consumimos típicamente');
  console.log('═'.repeat(W));
}

run().catch(console.error);
