/**
 * SG-12: Sweep de candidatos adicionales
 *
 * Misma metodología que sg-10 (fees maker, realized-only PnL, re-anchor con
 * capital bloqueado) pero sin pool compartido — cada símbolo corre con $1000
 * dedicados para una comparación justa.
 *
 * Candidatos: ARB, DOGE, FIL, AAVE, UNI, LTC, BCH, MATIC/POL, TRX, ALGO,
 *             WLD, SEI, BNB, XRP, OMG, ENJ, CRV, SAND, AXS, GRT
 *
 * Config fija: 5x leverage, WEL 0.80, spacing 2%, ATR_MULT 5
 * (misma que los 9 ya aprobados para comparar en igualdad de condiciones)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-12-candidate-sweep.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Configuración ────────────────────────────────────────────────────────────

const SPACING_PCT      = 0.020;
const ATR_MULT         = 5;
const LEVERAGE         = 5;
const WEL              = 0.80;
const MIN_ATR_PCT      = 0.015;
const CAPITAL_PER_SYM  = 1000;    // capital fijo para comparación justa
const FLOOR_CONFIRM    = 2;
const FLOOR_MAX_WAIT   = 5;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// Candidatos a evaluar
const CANDIDATES = [
  'ARBUSDT',
  'DOGEUSDT',
  'FILUSDT',
  'AAVEUSDT',
  'UNIUSDT',
  'LTCUSDT',
  'BCHUSDT',
  'MATICUSDT',
  'TRXUSDT',
  'ALGOUSDT',
  'WLDUSDT',
  'SEIUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'CRVUSDT',
  'SANDUSDT',
  'AXSUSDT',
  'GRTUSDT',
  'ENAUSDT',
  'STXUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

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

function buildNeutral(candles: Candle[], idx: number, atrArr: number[]): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct    = atr / price;
  const halfRange = atrPct * ATR_MULT * 0.80 / 2;
  const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + halfRange * 2),
    lowerLimit:    price * (1 - halfRange * 2),
    spacingPct:    SPACING_PCT,
    levels,
    capitalUSD:    CAPITAL_PER_SYM,
    leverage:      LEVERAGE,
    wel:           WEL,
    fundingPerDay: 0,
  };
}

// ─── Simulación individual ────────────────────────────────────────────────────

interface SymResult {
  symbol:   string;
  pnl:      number;
  rts:      number;
  maxDD:    number;
  episodes: number;
  days:     number;
  bars:     number;
}

function runSymbol(symbol: string, candles: Candle[], regimeBars: RegimeBar[]): SymResult {
  const atrArr    = calcAtr(candles, 14);
  const regimeStr = regimeBars.map((r) => r.regime as string);

  let state:        'IDLE' | 'NEUTRAL_ACTIVE' | 'NEUTRAL_WAITING' | 'TRENDING_ACTIVE' | 'PAUSED' = 'IDLE';
  let waitingSince: number | null = null;

  let pnlCumul = 0;
  let maxPnl   = 0;
  let maxDD    = 0;
  let rts      = 0;
  let episodes = 0;

  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime === 'NO_GRID') {
      if (state === 'NEUTRAL_ACTIVE' || state === 'TRENDING_ACTIVE') state = 'PAUSED';
      i++; continue;
    }

    if (state === 'PAUSED') {
      state = 'IDLE';
      // re-evaluar mismo día
    }

    if (state === 'NEUTRAL_WAITING') {
      const waitDays  = waitingSince !== null ? i - waitingSince : 999;
      const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
      const timeout   = waitDays >= FLOOR_MAX_WAIT;
      if (isNeutral || timeout) {
        state        = 'IDLE';
        waitingSince = null;
        // re-evaluar mismo día como IDLE
      } else {
        i++; continue;
      }
    }

    if (state === 'IDLE') {
      const atr = atrArr[i];
      if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }

      const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
      const isTrending = rb.regime === 'TRENDING';

      if (!isNeutral && !isTrending) { i++; continue; }

      let result: GridSimResult;
      let gridType: 'NEUTRAL' | 'TRENDING';

      if (isNeutral) {
        const cfg = buildNeutral(candles, i, atrArr);
        if (!cfg) { i++; continue; }
        result   = simulateGrid(candles, cfg, i, regimeStr, NEUTRAL_REGIMES);
        gridType = 'NEUTRAL';
        state    = 'NEUTRAL_ACTIVE';
      } else {
        const dir  = rb.trendDir ?? 'LONG';
        const tCfg = buildTrending(candles, i, {
          capitalUSD: CAPITAL_PER_SYM, leverage: LEVERAGE, fundingPerDay: 0,
          levels: 8, spacingAtrMult: 2.0,
          upsideLimitMult: 6.0, downsideLimitMult: 2.5,
          direction: dir, requireAboveSma50: true,
        });
        if (!tCfg) { i++; continue; }
        result   = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
        gridType = 'TRENDING';
        state    = 'TRENDING_ACTIVE';
      }

      const closeIdx = Math.min(result.closeDay, candles.length - 1);
      const epPnl    = result.roundTrips.reduce((s, rt) => s + rt.profitUSD, 0) - result.feesPaid;

      pnlCumul += epPnl;
      rts      += result.roundTrips.length;
      episodes++;

      if (pnlCumul > maxPnl) maxPnl = pnlCumul;
      const dd = pnlCumul - maxPnl;
      if (dd < maxDD) maxDD = dd;

      const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE';

      if (isReanchor && gridType === 'NEUTRAL') {
        const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
        const floorIdx = detectFloor(candles, closeIdx, dir);
        state        = 'NEUTRAL_WAITING';
        waitingSince = closeIdx;
        i = Math.min(floorIdx, candles.length - 4);
        continue;
      }

      state = 'IDLE';
      i = closeIdx + 1;
      continue;
    }

    i++;
  }

  const days = Math.round((candles[candles.length - 1].t - candles[50].t) / 86400000);

  return { symbol, pnl: pnlCumul, rts, maxDD, episodes, days, bars: candles.length };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-12: Sweep de candidatos adicionales                                ║');
  console.log('║  $1000 capital / símbolo | 5x leverage | WEL 0.80 | sin pool           ║');
  console.log('╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const results: SymResult[] = [];

  for (const symbol of CANDIDATES) {
    process.stdout.write(`  Cargando ${symbol.padEnd(12)}...`);
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO);
      if (candles.length < 200) {
        console.log(` insuficiente (${candles.length} velas)`);
        continue;
      }
      const regimeBars = calcRegime(candles);
      const result     = runSymbol(symbol, candles, regimeBars);
      results.push(result);
      console.log(` ${candles.length} velas ✓`);
    } catch (e) {
      console.log(` ERROR: ${(e as Error).message}`);
    }
  }

  // ─── Tabla de resultados ──────────────────────────────────────────────────
  results.sort((a, b) => b.pnl - a.pnl);

  // Buscar los 9 aprobados para referencia
  const REFERENCIA: SymResult[] = [];

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESULTADOS — ordenados por PnL                                         │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Símbolo'.padEnd(14)} ${'PnL$'.padStart(9)} ${'RTs'.padStart(5)} ${'MaxDD$'.padStart(8)} ${'Ratio'.padStart(6)} ${'Días'.padStart(5)} ${'Velas'.padStart(6)}`);
  console.log(`  ${'─'.repeat(62)}`);

  for (const r of results) {
    const ratio  = r.maxDD !== 0 ? Math.abs(r.pnl / r.maxDD) : 0;
    const pnlStr = r.pnl >= 0 ? `+$${r.pnl.toFixed(0)}` : `-$${Math.abs(r.pnl).toFixed(0)}`;
    const ddStr  = r.maxDD !== 0 ? `-$${Math.abs(r.maxDD).toFixed(0)}` : '$0';

    // Indicador visual
    const tag = ratio >= 10 ? ' ★★' : ratio >= 5 ? ' ★' : r.pnl < 0 ? ' ✗' : '';

    console.log(
      `  ${r.symbol.padEnd(14)} ${pnlStr.padStart(9)} ${String(r.rts).padStart(5)} ${ddStr.padStart(8)} ${ratio.toFixed(1).padStart(6)} ${String(r.days).padStart(5)} ${String(r.bars).padStart(6)}${tag}`,
    );
  }

  console.log(`  ${'─'.repeat(62)}`);

  // ─── Ranking por ratio PnL/MaxDD ─────────────────────────────────────────
  const byRatio = [...results].sort((a, b) => {
    const ra = a.maxDD !== 0 ? Math.abs(a.pnl / a.maxDD) : 0;
    const rb = b.maxDD !== 0 ? Math.abs(b.pnl / b.maxDD) : 0;
    return rb - ra;
  });

  console.log('');
  console.log('  TOP por ratio PnL/MaxDD:');
  for (let k = 0; k < Math.min(5, byRatio.length); k++) {
    const r     = byRatio[k];
    const ratio = r.maxDD !== 0 ? Math.abs(r.pnl / r.maxDD) : 0;
    console.log(`    ${k + 1}. ${r.symbol.padEnd(14)} ratio ${ratio.toFixed(1)}x | PnL +$${r.pnl.toFixed(0)} | MaxDD -$${Math.abs(r.maxDD).toFixed(0)}`);
  }

  // ─── Resumen aptos para el pool ───────────────────────────────────────────
  console.log('');
  console.log('  CRITERIOS de inclusión en pool: PnL > $3,000 · ratio > 3.0 · velas > 500');
  console.log('');

  const aptos = results.filter((r) => {
    const ratio = r.maxDD !== 0 ? Math.abs(r.pnl / r.maxDD) : 0;
    return r.pnl > 3000 && ratio > 3.0 && r.bars >= 500;
  });

  if (aptos.length === 0) {
    console.log('  (ningún candidato cumple todos los criterios)');
  } else {
    console.log(`  Aptos (${aptos.length}):`);
    for (const r of aptos) {
      const ratio = r.maxDD !== 0 ? Math.abs(r.pnl / r.maxDD) : 0;
      console.log(`    ✅ ${r.symbol.padEnd(14)} +$${r.pnl.toFixed(0).padStart(7)} | ratio ${ratio.toFixed(1)}x | ${r.bars} velas`);
    }
  }

  console.log('');
  console.log('  Referencia de los 9 aprobados (sg-10, misma config):');
  console.log('    DOT +$21,702 ratio 14.0 | AVAX +$19,756 ratio 10.6 | NEAR +$15,522 ratio 12.2');
  console.log('    ATOM +$14,751 ratio 4.9 | SUI +$13,015 ratio 17.0 | INJ +$11,211 ratio 5.8');
  console.log('    RENDER +$8,254 ratio 26.4 | APT +$7,845 ratio 6.0 | OP +$7,748 ratio 2.6');
  console.log('');
}

main().catch(console.error);
