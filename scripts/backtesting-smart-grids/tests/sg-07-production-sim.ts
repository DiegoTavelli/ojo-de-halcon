/**
 * SG-07: Simulación de producción — state machine completa
 *
 * Emula cómo correría el bot en producción:
 *   RUNNING       → grid neutral activo, se re-ancla cuando toca límite
 *   WAITING_FLOOR → grid cerrado, esperando que el precio estabilice
 *                   (floor = N velas sin hacer nuevo mínimo/máximo)
 *   TRENDING      → grid direccional activo (LONG o SHORT)
 *   PAUSED        → NO_GRID, nada
 *
 * Métricas clave:
 *   - Lifetime del grid (% del tiempo en cada estado)
 *   - Max drawdown acumulado
 *   - PnL por estado (neutral vs trending vs floor-wait)
 *   - Cuánto se "perdió" esperando el piso
 *
 * Configs: variamos spacing en % real (0.5, 1.0, 1.5, 2.0, 2.5%)
 *          y floor_wait (2, 3, 5 velas)
 *
 * Símbolos: SOLUSDT, ADAUSDT, AVAXUSDT
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-07-production-sim.ts
 */

import { fetchCandles }               from '../framework/data/fetcher';
import { calcRegime }                 from '../framework/engine/regime';
import { simulateGrid }               from '../framework/engine/simulator';
import { buildTrending }              from '../framework/strategies/trending';
import type { GridConfig }            from '../framework/engine/simulator';
import type { RegimeBar }             from '../framework/engine/regime';
import type { Candle }                from '../framework/indicators/index';
import { calcAtr }                    from '../framework/indicators/index';

// ─── Parámetros globales ─────────────────────────────────────────────────────

const CAPITAL      = 1000;
const LEVERAGE     = 5;
const FUNDING_DAY  = 0.0001;
const SYMBOLS      = ['SOLUSDT', 'ADAUSDT', 'AVAXUSDT'];
const FROM         = new Date('2020-01-01').getTime();
const TO           = Date.now();

// ─── Configuraciones a testear ───────────────────────────────────────────────

interface Sg07Config {
  id:               string;
  spacingPct:       number;   // spacing fijo en % real (0.5–2.5%)
  reanchorAtrMult:  number;   // rango ±ATR × mult (trigger al 80%)
  floorWaitBars:    number;   // velas de estabilidad antes de reabrir
  capitalRatio:     number;   // % capital en el grid neutral
}

const CONFIGS: Sg07Config[] = [
  // Spacing 0.5% — muy fino (como scalping en diario, prob demasiado)
  { id: '0.5%-fw2', spacingPct: 0.5,  reanchorAtrMult: 5, floorWaitBars: 2, capitalRatio: 0.8 },
  { id: '0.5%-fw5', spacingPct: 0.5,  reanchorAtrMult: 5, floorWaitBars: 5, capitalRatio: 0.8 },

  // Spacing 1% — razonable para diario
  { id: '1.0%-fw2', spacingPct: 1.0,  reanchorAtrMult: 5, floorWaitBars: 2, capitalRatio: 0.8 },
  { id: '1.0%-fw3', spacingPct: 1.0,  reanchorAtrMult: 5, floorWaitBars: 3, capitalRatio: 0.8 },
  { id: '1.0%-fw5', spacingPct: 1.0,  reanchorAtrMult: 5, floorWaitBars: 5, capitalRatio: 0.8 },

  // Spacing 1.5%
  { id: '1.5%-fw2', spacingPct: 1.5,  reanchorAtrMult: 5, floorWaitBars: 2, capitalRatio: 0.8 },
  { id: '1.5%-fw3', spacingPct: 1.5,  reanchorAtrMult: 5, floorWaitBars: 3, capitalRatio: 0.8 },

  // Spacing 2%
  { id: '2.0%-fw2', spacingPct: 2.0,  reanchorAtrMult: 5, floorWaitBars: 2, capitalRatio: 0.8 },
  { id: '2.0%-fw3', spacingPct: 2.0,  reanchorAtrMult: 5, floorWaitBars: 3, capitalRatio: 0.8 },

  // Spacing 2.5% (lo que usábamos antes)
  { id: '2.5%-fw2', spacingPct: 2.5,  reanchorAtrMult: 5, floorWaitBars: 2, capitalRatio: 0.8 },

  // Rango más amplio con spacing 1%
  { id: '1.0%-ra8', spacingPct: 1.0,  reanchorAtrMult: 8, floorWaitBars: 2, capitalRatio: 0.8 },
  { id: '1.0%-ra8-fw3', spacingPct: 1.0, reanchorAtrMult: 8, floorWaitBars: 3, capitalRatio: 0.8 },
];

// ─── State machine ────────────────────────────────────────────────────────────

type BotState = 'NEUTRAL' | 'TRENDING' | 'WAITING_FLOOR' | 'PAUSED';

interface StateEntry {
  state:    BotState;
  startIdx: number;
  endIdx:   number;
  days:     number;
  pnl:      number;
}

interface SimResult {
  totalPnl:       number;
  maxDrawdown:     number;   // máxima caída acumulada desde un pico
  stateHistory:   StateEntry[];
  // tiempos
  daysNeutral:    number;
  daysTrending:   number;
  daysWaiting:    number;
  daysPaused:     number;
  // episodios
  neutralEps:     number;
  trendEps:       number;
  reanchors:      number;
  floorWaits:     number;
}

// ─── Floor detection ─────────────────────────────────────────────────────────
//
// Después de un re-anchor bajista: "piso" = N velas sin hacer nuevo mínimo
// Después de un re-anchor alcista: "techo" = N velas sin hacer nuevo máximo
// Esto simula esperar que el movimiento se agote antes de reabrir.

function detectFloor(
  candles:     Candle[],
  fromIdx:     number,
  direction:   'DOWN' | 'UP',   // qué límite fue tocado
  waitBars:    number,
): number {
  // Retorna el primer índice donde se puede reabrir (piso/techo confirmado)
  // Si no encuentra en 10 velas, reabre igual (no esperar demasiado)
  const maxWait = Math.min(waitBars + 2, 10);
  let extreme = direction === 'DOWN' ? candles[fromIdx].l : candles[fromIdx].h;
  let stableCount = 0;

  for (let j = fromIdx + 1; j < Math.min(fromIdx + maxWait + 1, candles.length); j++) {
    const c = candles[j];
    if (direction === 'DOWN') {
      if (c.l < extreme) {
        extreme = c.l;
        stableCount = 0;
      } else {
        stableCount++;
        if (stableCount >= waitBars) return j + 1;
      }
    } else {
      if (c.h > extreme) {
        extreme = c.h;
        stableCount = 0;
      } else {
        stableCount++;
        if (stableCount >= waitBars) return j + 1;
      }
    }
  }
  return fromIdx + maxWait; // timeout — reabrimos de todas formas
}

// ─── Builder del grid neutral ─────────────────────────────────────────────────

function buildNeutralGrid(
  candles:  Candle[],
  idx:      number,
  cfg:      Sg07Config,
  atrArr:   number[],
): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct    = atr / price;
  const rangePct  = atrPct * cfg.reanchorAtrMult * 0.80;  // trigger al 80%
  const spacing   = cfg.spacingPct / 100;
  const levels    = Math.max(Math.floor(rangePct / spacing), 3);

  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + rangePct),
    lowerLimit:    price * (1 - rangePct),
    spacingPct:    spacing,
    levels:        Math.min(levels, 80),
    capitalUSD:    CAPITAL * cfg.capitalRatio,
    leverage:      LEVERAGE,
    wel:           0.50,
    fundingPerDay: FUNDING_DAY,
  };
}

// ─── Runner principal con state machine ──────────────────────────────────────

function runStateMachine(
  candles:    Candle[],
  regimeBars: RegimeBar[],
  cfg:        Sg07Config,
  atrArr:     number[],
): SimResult {
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const result: SimResult = {
    totalPnl: 0, maxDrawdown: 0, stateHistory: [],
    daysNeutral: 0, daysTrending: 0, daysWaiting: 0, daysPaused: 0,
    neutralEps: 0, trendEps: 0, reanchors: 0, floorWaits: 0,
  };

  const base = { capitalUSD: CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };
  let i = 50;
  let peakPnl = 0;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    // ── PAUSED: NO_GRID ───────────────────────────────────────────────────────
    if (rb.regime === 'NO_GRID') {
      result.daysPaused++;
      i++;
      continue;
    }

    // ── TRENDING: grid direccional ────────────────────────────────────────────
    if (rb.regime === 'TRENDING') {
      const dir = rb.trendDir ?? 'LONG';
      const tCfg = buildTrending(candles, i, {
        ...base, levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: dir, requireAboveSma50: true,
      });
      if (!tCfg) { i++; continue; }

      const r        = simulateGrid(candles, tCfg, i, regimeStr);
      const closeIdx = Math.min(r.closeDay, candles.length - 1);

      result.totalPnl    += r.totalPnl;
      result.daysTrending += r.daysActive;
      result.trendEps++;
      result.stateHistory.push({
        state: 'TRENDING', startIdx: i, endIdx: closeIdx,
        days: r.daysActive, pnl: r.totalPnl,
      });

      peakPnl = Math.max(peakPnl, result.totalPnl);
      result.maxDrawdown = Math.max(result.maxDrawdown, peakPnl - result.totalPnl);

      i = closeIdx + 1;
      continue;
    }

    // ── NEUTRAL: grid dinámico ────────────────────────────────────────────────
    const gridCfg = buildNeutralGrid(candles, i, cfg, atrArr);
    if (!gridCfg) { i++; continue; }

    const r        = simulateGrid(candles, gridCfg, i, regimeStr);
    const closeIdx = Math.min(r.closeDay, candles.length - 1);

    result.totalPnl    += r.totalPnl;
    result.daysNeutral += r.daysActive;
    result.neutralEps++;
    result.stateHistory.push({
      state: 'NEUTRAL', startIdx: i, endIdx: closeIdx,
      days: r.daysActive, pnl: r.totalPnl,
    });

    peakPnl = Math.max(peakPnl, result.totalPnl);
    result.maxDrawdown = Math.max(result.maxDrawdown, peakPnl - result.totalPnl);

    // ── Re-anchor: el grid tocó un límite ────────────────────────────────────
    if (r.closeReason === 'DGT_DOWNSIDE_HOLD' || r.closeReason === 'DGT_UPSIDE') {
      result.reanchors++;
      const direction: 'DOWN' | 'UP' = r.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';

      // Detectar piso/techo antes de reabrir
      const floorIdx = detectFloor(candles, closeIdx, direction, cfg.floorWaitBars);
      const waitDays = floorIdx - closeIdx;

      if (waitDays > 0) {
        result.floorWaits++;
        result.daysWaiting += waitDays;
        result.stateHistory.push({
          state: 'WAITING_FLOOR', startIdx: closeIdx, endIdx: floorIdx,
          days: waitDays, pnl: 0,
        });
      }

      // Verificar que cuando reabrimos no estamos en TRENDING o NO_GRID
      const nextIdx = Math.min(floorIdx, candles.length - 4);
      const nextRb  = regimeBars[nextIdx];
      if (nextRb.regime === 'NO_GRID' || nextRb.regime === 'TRENDING') {
        i = nextIdx;  // dejar que el loop principal maneje el estado
        continue;
      }

      i = nextIdx;
      continue;
    }

    i = closeIdx + 1;
  }

  return result;
}

// ─── Calcular métricas de lifetime ───────────────────────────────────────────

function lifetimePct(r: SimResult, total: number) {
  return {
    neutral:  (r.daysNeutral  / total * 100).toFixed(0),
    trending: (r.daysTrending / total * 100).toFixed(0),
    waiting:  (r.daysWaiting  / total * 100).toFixed(0),
    paused:   (r.daysPaused   / total * 100).toFixed(0),
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-07: Simulación de producción — state machine completa           ║');
  console.log('║  NEUTRAL ↔ WAITING_FLOOR ↔ TRENDING ↔ PAUSED                      ║');
  console.log('║  Símbolos: SOL, ADA, AVAX | 2020→2026 | $1000 × 5x                ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  const globalByConfig: Record<string, { pnl: number; dd: number; neutral: number; waiting: number }> = {};
  for (const c of CONFIGS) globalByConfig[c.id] = { pnl: 0, dd: 0, neutral: 0, waiting: 0 };

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ ${symbol}...`);
    const candles    = await fetchCandles(symbol, '1d', FROM, TO);
    const regimeBars = calcRegime(candles);
    const atrArr     = calcAtr(candles, 14);
    const totalDays  = candles.length;
    process.stdout.write(` ${totalDays} velas\n`);

    const startDate = new Date(candles[50].ts).toISOString().slice(0, 7);
    const endDate   = new Date(candles[candles.length - 1].ts).toISOString().slice(0, 7);
    console.log(`  Período: ${startDate} → ${endDate}  (${totalDays} días)`);

    // Régimen base
    const regCount: Record<string, number> = {};
    for (const r of regimeBars) regCount[r.regime] = (regCount[r.regime] ?? 0) + 1;
    const tPct = ((regCount['TRENDING'] ?? 0) / totalDays * 100).toFixed(0);
    const nPct = ((regCount['NO_GRID']  ?? 0) / totalDays * 100).toFixed(0);
    const lPct = (100 - Number(tPct) - Number(nPct)).toFixed(0);
    console.log(`  Régimen base: TRENDING ${tPct}%  NO_GRID ${nPct}%  LATERAL/GRIS ${lPct}%`);

    console.log(`\n  ${'Config'.padEnd(14)} ${'Total$'.padStart(8)} ${'MaxDD$'.padStart(8)} ${'Neut%'.padStart(6)} ${'Trend%'.padStart(7)} ${'Wait%'.padStart(6)} ${'Paus%'.padStart(6)} ${'Re-anc'.padStart(7)} ${'Lvls'.padStart(5)}`);
    console.log(`  ${'─'.repeat(74)}`);

    for (const cfg of CONFIGS) {
      const r = runStateMachine(candles, regimeBars, cfg, atrArr);
      const lt = lifetimePct(r, totalDays);

      // Calcular niveles reales típicos
      const midIdx  = Math.floor(candles.length / 2);
      const midAtr  = calcAtr(candles, 14)[midIdx] / candles[midIdx].c;
      const rangePct = midAtr * cfg.reanchorAtrMult * 0.80;
      const levels  = Math.min(Math.max(Math.floor(rangePct / (cfg.spacingPct / 100)), 3), 80);

      const pnlStr = `${r.totalPnl >= 0 ? '+' : ''}$${Math.abs(r.totalPnl).toFixed(0)}`;
      const ddStr  = `-$${r.maxDrawdown.toFixed(0)}`;

      console.log(
        `  ${cfg.id.padEnd(14)}` +
        ` ${pnlStr.padStart(8)}` +
        ` ${ddStr.padStart(8)}` +
        ` ${lt.neutral.padStart(5)}%` +
        ` ${lt.trending.padStart(6)}%` +
        ` ${lt.waiting.padStart(5)}%` +
        ` ${lt.paused.padStart(5)}%` +
        ` ${r.reanchors.toString().padStart(7)}` +
        ` ${levels.toString().padStart(5)}`,
      );

      globalByConfig[cfg.id].pnl     += r.totalPnl;
      globalByConfig[cfg.id].dd      = Math.max(globalByConfig[cfg.id].dd, r.maxDrawdown);
      globalByConfig[cfg.id].neutral += r.daysNeutral;
      globalByConfig[cfg.id].waiting += r.daysWaiting;
    }

    // Detalle del mejor config en este símbolo (mayor PnL)
    let bestCfg = CONFIGS[0];
    let bestPnl = -Infinity;
    for (const cfg of CONFIGS) {
      const r = runStateMachine(candles, regimeBars, cfg, atrArr);
      if (r.totalPnl > bestPnl) { bestPnl = r.totalPnl; bestCfg = cfg; }
    }
    const bestResult = runStateMachine(candles, regimeBars, bestCfg, atrArr);

    // Mostrar los 5 peores episodios (mayor pérdida individual)
    const worstEps = bestResult.stateHistory
      .filter((e) => e.pnl < 0)
      .sort((a, b) => a.pnl - b.pnl)
      .slice(0, 3);

    if (worstEps.length > 0) {
      console.log(`\n  📌 Mejor config: ${bestCfg.id}  PnL: +$${bestPnl.toFixed(0)}`);
      console.log(`  Peores episodios individuales:`);
      for (const ep of worstEps) {
        const date = new Date(candles[ep.startIdx].ts).toISOString().slice(0, 10);
        console.log(`    ${date}  ${ep.state.padEnd(14)}  ${ep.days}d  -$${Math.abs(ep.pnl).toFixed(0)}`);
      }
    }
  }

  // ── Ranking global ────────────────────────────────────────────────────────
  console.log(`\n\n${'═'.repeat(72)}`);
  console.log(` RANKING GLOBAL — 3 símbolos (SOL + ADA + AVAX)`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  ${'Config'.padEnd(14)} ${'PnL total'.padStart(10)} ${'% $3k'.padStart(8)} ${'MaxDD'.padStart(8)} ${'DD%cap'.padStart(8)} ${'Re-ancs'.padStart(8)}`);
  console.log(`  ${'─'.repeat(62)}`);

  const sorted = Object.entries(globalByConfig).sort((a, b) => b[1].pnl - a[1].pnl);
  for (const [id, g] of sorted) {
    const pct    = (g.pnl / (CAPITAL * SYMBOLS.length) * 100).toFixed(1);
    const ddPct  = (g.dd / CAPITAL * 100).toFixed(1);
    const pnlStr = `${g.pnl >= 0 ? '+' : ''}$${Math.abs(g.pnl).toFixed(0)}`;
    console.log(
      `  ${id.padEnd(14)}` +
      ` ${pnlStr.padStart(10)}` +
      ` ${(g.pnl >= 0 ? '+' : '') + pct + '%'.padStart(1)}.padStart(8)`.slice(0, 12) +
      ` -$${g.dd.toFixed(0).padStart(5)}` +
      ` ${ddPct.padStart(6)}%` +
      ` ${g.pnl >= 0 ? '' : ''}`.slice(0, 2),
    );
  }

  // Tabla limpia
  console.log(`\n  ${'─'.repeat(62)}`);
  console.log(`  ${'Config'.padEnd(14)} ${'PnL total'.padStart(10)} ${'% $3k cap'.padStart(10)} ${'Max DD'.padStart(9)} ${'DD %cap'.padStart(8)}`);
  console.log(`  ${'─'.repeat(62)}`);
  for (const [id, g] of sorted) {
    const pct   = (g.pnl / (CAPITAL * SYMBOLS.length) * 100);
    const ddPct = (g.dd / CAPITAL * 100);
    const sign  = g.pnl >= 0 ? '+' : '';
    console.log(
      `  ${id.padEnd(14)}` +
      ` ${(sign + '$' + Math.abs(g.pnl).toFixed(0)).padStart(10)}` +
      ` ${(sign + pct.toFixed(1) + '%').padStart(10)}` +
      ` ${('-$' + g.dd.toFixed(0)).padStart(9)}` +
      ` ${(ddPct.toFixed(1) + '%').padStart(8)}`,
    );
  }

  console.log(`\n✅ SG-07 completado.`);
  console.log(`   Siguiente: comparar el ganador vs HODL del mismo período para contexto.`);
}

main().catch(console.error);
