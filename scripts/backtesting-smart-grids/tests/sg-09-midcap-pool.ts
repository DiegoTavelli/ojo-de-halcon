/**
 * SG-09: Mid-caps + análisis de pool de capital
 *
 * OBJETIVO:
 *   1. Validar la estrategia en mid-caps de Matrix (NEAR, ATOM, INJ, DOT, APT, OP, RENDER, SUI)
 *   2. Medir cuánto capital consume cada episodio (utilización real)
 *   3. Simular un pool compartido de $1000:
 *      - Cada símbolo pide capital cuando abre un grid
 *      - Si el pool no tiene suficiente → skip (espera)
 *      - Medir cuántos símbolos podrían correr en paralelo
 *   4. Recomendar el número óptimo de símbolos para maximizar uso del pool
 *
 * Config fija: spacing 2.0% (ganador de sg-08), ATR×5×80% range
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-09-midcap-pool.ts
 */

import { fetchCandles }     from '../framework/data/fetcher';
import { calcRegime }       from '../framework/engine/regime';
import { simulateGrid }     from '../framework/engine/simulator';
import { buildTrending }    from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar }   from '../framework/engine/regime';
import type { Candle }      from '../framework/indicators/index';
import { calcAtr }          from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const POOL_CAPITAL    = 1000;   // capital total del pool
const LEVERAGE        = 5;
const FUNDING_DAY     = 0.0001;
const SPACING_PCT     = 0.020;  // 2.0% ganador de sg-08
const ATR_MULT        = 5;
const WEL             = 0.60;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

// Symbols: mid-caps con historia ≥ 2 años
const SYMBOLS = [
  'NEARUSDT',    // desde ~2020
  'ATOMUSDT',    // desde ~2019
  'INJUSDT',     // desde ~2020
  'DOTUSDT',     // desde ~2020
  'APTUSDT',     // desde 2022
  'OPUSDT',      // desde 2022
  'RENDERUSDT',  // desde 2023 (más corto)
  'SUIUSDT',     // desde 2023
];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// ─── Builders ─────────────────────────────────────────────────────────────────

function buildNeutral(candles: Candle[], idx: number, atrArr: number[], capital: number): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct   = atr / price;
  const rangePct = atrPct * ATR_MULT * 0.80;
  const levels   = Math.max(Math.min(Math.floor(rangePct / SPACING_PCT), 80), 3);
  return {
    type: 'NEUTRAL', centerPrice: price,
    upperLimit: price * (1 + rangePct), lowerLimit: price * (1 - rangePct),
    spacingPct: SPACING_PCT, levels, capitalUSD: capital,
    leverage: LEVERAGE, wel: WEL, fundingPerDay: FUNDING_DAY,
  };
}

// ─── Runner por símbolo — registra exposición diaria ─────────────────────────

interface DayRecord {
  idx:      number;
  state:    'NEUTRAL' | 'TRENDING' | 'WAITING' | 'PAUSED' | 'IDLE';
  exposure: number;   // USD en el mercado ese día (margin)
  capital:  number;   // capital asignado a este grid
}

interface SymbolRun {
  symbol:     string;
  totalPnl:   number;
  maxDD:      number;
  days:       DayRecord[];
  totalRTs:   number;
  // utilización
  avgExposurePct:  number;   // promedio de cuánto capital estaba desplegado (% del capital asignado)
  peakExposurePct: number;   // máximo puntual
  activeDaysPct:   number;   // % días con grid activo (neut + trend)
}

function detectFloor(candles: Candle[], from: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[from].l : candles[from].h;
  let stable  = 0;
  for (let j = from + 1; j < Math.min(from + 6, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= 2)     return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= 2)     return j + 1;
    }
  }
  return from + 5;
}

function runSymbol(candles: Candle[], regimeBars: RegimeBar[], capital: number): Omit<SymbolRun, 'symbol'> {
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const atrArr    = calcAtr(candles, 14);
  const days: DayRecord[] = [];

  // Pre-fill todos los días como IDLE
  for (let k = 0; k < candles.length; k++) {
    days.push({ idx: k, state: 'IDLE', exposure: 0, capital: 0 });
  }

  let totalPnl = 0, maxDD = 0, peakPnl = 0, totalRTs = 0;
  let i = 50;
  const base = { capitalUSD: capital, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime === 'NO_GRID') {
      days[i].state = 'PAUSED';
      i++;
      continue;
    }

    let result: GridSimResult;
    let state: 'NEUTRAL' | 'TRENDING';

    if (rb.regime === 'TRENDING') {
      const dir  = rb.trendDir ?? 'LONG';
      const tCfg = buildTrending(candles, i, {
        ...base, levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: dir, requireAboveSma50: true,
      });
      if (!tCfg) { i++; continue; }
      result = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
      state  = 'TRENDING';
    } else {
      const cfg = buildNeutral(candles, i, atrArr, capital);
      if (!cfg) { i++; continue; }
      result = simulateGrid(candles, cfg, i, regimeStr, NEUTRAL_REGIMES);
      state  = 'NEUTRAL';
    }

    const closeIdx = Math.min(result.closeDay, candles.length - 1);

    // Registrar exposición diaria para este episodio
    for (let d = i; d <= closeIdx && d < candles.length; d++) {
      const expDay = result.dailyExposures[d - i] ?? 0;
      days[d].state    = state;
      days[d].exposure = expDay;
      days[d].capital  = capital;
    }

    totalPnl += result.totalPnl;
    totalRTs += result.roundTrips.length;
    peakPnl   = Math.max(peakPnl, totalPnl);
    maxDD     = Math.max(maxDD, peakPnl - totalPnl);

    if (result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE') {
      const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
      const floorIdx = detectFloor(candles, closeIdx, dir);
      for (let d = closeIdx + 1; d < floorIdx && d < candles.length; d++) {
        days[d].state = 'WAITING';
      }
      i = Math.min(floorIdx, candles.length - 4);
      continue;
    }

    i = closeIdx + 1;
  }

  // Calcular métricas de utilización
  const activeDays = days.filter((d) => d.state === 'NEUTRAL' || d.state === 'TRENDING');
  const allExpPct  = activeDays.map((d) => d.exposure / capital * 100);
  const avgExpPct  = allExpPct.length > 0 ? allExpPct.reduce((s, v) => s + v, 0) / allExpPct.length : 0;
  const peakExpPct = allExpPct.length > 0 ? Math.max(...allExpPct) : 0;
  const activePct  = activeDays.length / candles.length * 100;

  return { totalPnl, maxDD, days, totalRTs, avgExposurePct: avgExpPct, peakExposurePct: peakExpPct, activeDaysPct: activePct };
}

// ─── Simulación del pool compartido ──────────────────────────────────────────

interface PoolDay {
  idx:          number;
  activeSyms:   string[];
  totalExposure: number;   // USD total en el mercado ese día
  poolUsed:     number;    // capital del pool comprometido ese día
}

function simulatePool(
  symbolRuns: Record<string, SymbolRun>,
  poolCapital: number,
  capitalPerSym: number,
): {
  dailyPool: PoolDay[];
  avgPoolUsedPct: number;
  peakPoolUsedPct: number;
  skippedEps: number;
  poolPnl: number;       // PnL total si todos los símbolos caben siempre
} {
  const syms   = Object.keys(symbolRuns);
  const maxLen = Math.max(...syms.map((s) => symbolRuns[s].days.length));
  const daily: PoolDay[] = [];

  let totalPoolUsed = 0, peakPoolUsed = 0, poolPnl = 0;

  for (const s of syms) poolPnl += symbolRuns[s].totalPnl;

  for (let d = 0; d < maxLen; d++) {
    const active: string[] = [];
    let poolUsed = 0, totalExp = 0;

    for (const s of syms) {
      const day = symbolRuns[s].days[d];
      if (!day) continue;
      if (day.state === 'NEUTRAL' || day.state === 'TRENDING') {
        // Verificar si hay capital disponible en el pool
        if (poolUsed + capitalPerSym <= poolCapital) {
          active.push(s);
          poolUsed  += capitalPerSym;
          totalExp  += day.exposure;
        }
        // Si no hay capital → ese día ese símbolo no opera (skip)
      }
    }

    daily.push({ idx: d, activeSyms: active, totalExposure: totalExp, poolUsed });
    totalPoolUsed += poolUsed;
    if (poolUsed > peakPoolUsed) peakPoolUsed = poolUsed;
  }

  return {
    dailyPool:       daily,
    avgPoolUsedPct:  totalPoolUsed / maxLen / poolCapital * 100,
    peakPoolUsedPct: peakPoolUsed / poolCapital * 100,
    skippedEps:      0,
    poolPnl,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-09: Mid-caps + análisis de pool de capital $1000               ║');
  console.log('║  Spacing 2.0% | ATR×5 range | sin capital fijo por símbolo        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  const symbolRuns: Record<string, SymbolRun> = {};

  // ── Por símbolo: correr con capital fijo $1000 para ver métricas puras ──────
  console.log(`\n  ${'Símbolo'.padEnd(14)} ${'PnL$'.padStart(8)} ${'MaxDD$'.padStart(8)} ${'RTs'.padStart(6)} ${'Activo%'.padStart(8)} ${'AvgExp%'.padStart(8)} ${'PeakExp%'.padStart(9)} ${'Días'.padStart(5)}`);
  console.log(`  ${'─'.repeat(72)}`);

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ⏳ ${symbol.padEnd(12)}`);
    let candles: Candle[];
    try {
      candles = await fetchCandles(symbol, '1d', FROM, TO);
    } catch {
      console.log(` — sin datos`);
      continue;
    }
    if (candles.length < 200) { console.log(` — insuficiente (${candles.length} velas)`); continue; }

    const regimeBars = calcRegime(candles);
    const r          = runSymbol(candles, regimeBars, POOL_CAPITAL);

    symbolRuns[symbol] = { symbol, ...r };

    const pnlStr = `${r.totalPnl >= 0 ? '+' : ''}$${Math.abs(r.totalPnl).toFixed(0)}`;
    const ddStr  = `-$${r.maxDD.toFixed(0)}`;
    process.stdout.write(
      ` ${pnlStr.padStart(8)} ${ddStr.padStart(8)}` +
      ` ${r.totalRTs.toString().padStart(6)}` +
      ` ${r.activeDaysPct.toFixed(0).padStart(7)}%` +
      ` ${r.avgExposurePct.toFixed(1).padStart(7)}%` +
      ` ${r.peakExposurePct.toFixed(1).padStart(8)}%` +
      ` ${candles.length.toString().padStart(5)}\n`,
    );
  }

  if (Object.keys(symbolRuns).length === 0) {
    console.log('\n⚠️  Sin datos para ningún símbolo.');
    return;
  }

  // ── Análisis de concurrencia ────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(72)}`);
  console.log(` ANÁLISIS DE CONCURRENCIA — ¿cuántos símbolos activos al mismo tiempo?`);
  console.log(`${'═'.repeat(72)}`);

  // Contar cuántos símbolos tienen grid activo en el mismo día
  const syms   = Object.keys(symbolRuns);
  const maxLen = Math.max(...syms.map((s) => symbolRuns[s].days.length));
  const concurrentCounts: number[] = [];

  for (let d = 0; d < maxLen; d++) {
    let active = 0;
    for (const s of syms) {
      const day = symbolRuns[s].days[d];
      if (day && (day.state === 'NEUTRAL' || day.state === 'TRENDING')) active++;
    }
    concurrentCounts.push(active);
  }

  const maxConcurrent  = Math.max(...concurrentCounts);
  const avgConcurrent  = concurrentCounts.reduce((a, b) => a + b, 0) / concurrentCounts.length;
  const distrib: number[] = new Array(maxConcurrent + 1).fill(0);
  for (const c of concurrentCounts) distrib[c]++;

  console.log(`\n  Simultáneos máximos:   ${maxConcurrent} símbolos`);
  console.log(`  Simultáneos promedio:  ${avgConcurrent.toFixed(1)} símbolos`);
  console.log(`\n  Distribución (% de días con N símbolos activos):`);
  for (let n = 0; n <= maxConcurrent; n++) {
    const pct = (distrib[n] / maxLen * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(Number(pct) / 2));
    console.log(`    ${n} simult.: ${pct.padStart(5)}%  ${bar}`);
  }

  // ── Simulación de pool con distintos tamaños ──────────────────────────────
  console.log(`\n${'═'.repeat(72)}`);
  console.log(` SIMULACIÓN DE POOL — $${POOL_CAPITAL} compartido entre símbolos`);
  console.log(`${'═'.repeat(72)}`);

  const totalIndepPnl = syms.reduce((s, sym) => s + symbolRuns[sym].totalPnl, 0);
  console.log(`  PnL si cada símbolo tuviera $${POOL_CAPITAL} propio: +$${totalIndepPnl.toFixed(0)}  (referencia)`);

  // Con distintos capital por símbolo
  const capOptions = [50, 75, 100, 125, 150, 200];
  console.log(`\n  ${'Cap/sym'.padStart(8)} ${'MaxSym'.padStart(8)} ${'AvgPool%'.padStart(9)} ${'PeakPool%'.padStart(10)} ${'~Syms act'.padStart(10)}`);
  console.log(`  ${'─'.repeat(50)}`);

  for (const capPerSym of capOptions) {
    const maxSym = Math.floor(POOL_CAPITAL / capPerSym);
    const poolSim = simulatePool(symbolRuns, POOL_CAPITAL, capPerSym);

    // Cuántos símbolos realmente activos en promedio con este capital
    const avgActive = poolSim.avgPoolUsedPct / 100 * POOL_CAPITAL / capPerSym;

    console.log(
      `  $${capPerSym.toString().padStart(6)}` +
      ` ${maxSym.toString().padStart(8)}` +
      ` ${poolSim.avgPoolUsedPct.toFixed(1).padStart(8)}%` +
      ` ${poolSim.peakPoolUsedPct.toFixed(1).padStart(9)}%` +
      ` ${avgActive.toFixed(1).padStart(10)}`,
    );
  }

  // ── Recomendación final ───────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(72)}`);
  console.log(` RESUMEN Y RECOMENDACIÓN`);
  console.log(`${'═'.repeat(72)}`);

  const sorted = syms.sort((a, b) => symbolRuns[b].totalPnl - symbolRuns[a].totalPnl);
  console.log(`\n  Ranking de símbolos por PnL (con $${POOL_CAPITAL} individual):`);
  for (const s of sorted) {
    const r = symbolRuns[s];
    const sign = r.totalPnl >= 0 ? '+' : '';
    console.log(
      `    ${s.padEnd(14)} ${(sign + '$' + Math.abs(r.totalPnl).toFixed(0)).padStart(9)}` +
      `  activo ${r.activeDaysPct.toFixed(0)}% del tiempo` +
      `  avg exposure ${r.avgExposurePct.toFixed(1)}% del capital`,
    );
  }

  const avgActive = avgConcurrent;
  const avgExpPct = syms.reduce((s, sym) => s + symbolRuns[sym].avgExposurePct, 0) / syms.length;
  const recommended = Math.ceil(POOL_CAPITAL / (avgExpPct / 100 * POOL_CAPITAL / avgActive + 1));

  console.log(`\n  Simultáneos promedio:  ${avgConcurrent.toFixed(1)} de ${syms.length} símbolos`);
  console.log(`  Exposición promedio:   ${avgExpPct.toFixed(1)}% del capital por símbolo activo`);
  console.log(`\n  ➜  Con $${POOL_CAPITAL} y capital ${Math.round(POOL_CAPITAL / Math.ceil(avgConcurrent + 1))} por símbolo:`);
  console.log(`     Podés correr ~${Math.ceil(avgConcurrent + 1)} símbolos en paralelo sin quedarte sin capital`);
  console.log(`     En momentos pico (${maxConcurrent} activos) el pool estaría al ${(maxConcurrent * Math.round(POOL_CAPITAL / Math.ceil(avgConcurrent + 1)) / POOL_CAPITAL * 100).toFixed(0)}%`);

  console.log(`\n✅ SG-09 completado.`);
}

main().catch(console.error);
