/**
 * SG-08: Test limpio post-fix del simulator
 *
 * Fixes aplicados en simulator v2:
 *   1. NEUTRAL round-trips: BUY crea SELL par → se capturan oscilaciones reales
 *   2. Cierre de régimen correcto: neutral cierra al pasar a TRENDING/NO_GRID
 *                                   trending cierra al salir de TRENDING
 *
 * Capital: $1000 completo × 5x (sin reducción de capitalRatio)
 * Símbolos: SOLUSDT, ADAUSDT, AVAXUSDT
 * Período: 2020→2026
 *
 * Configs de spacing (% real): 0.5%, 1.0%, 1.5%, 2.0%, 2.5%
 * Rango trigger: ATR × 5 × 80%  (RA-TIGHT, el mejor de sg-06)
 *
 * Métricas:
 *   PnL total | RT (round-trips reales) | MaxDD | Lifetime % por estado
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-08-clean-production.ts
 */

import { fetchCandles }     from '../framework/data/fetcher';
import { calcRegime }       from '../framework/engine/regime';
import { simulateGrid }     from '../framework/engine/simulator';
import { buildTrending }    from '../framework/strategies/trending';
import type { GridConfig }  from '../framework/engine/simulator';
import type { RegimeBar }   from '../framework/engine/regime';
import type { Candle }      from '../framework/indicators/index';
import { calcAtr }          from '../framework/indicators/index';

const CAPITAL      = 1000;
const LEVERAGE     = 5;
const FUNDING_DAY  = 0.0001;
const SYMBOLS      = ['SOLUSDT', 'ADAUSDT', 'AVAXUSDT'];
const FROM         = new Date('2020-01-01').getTime();
const TO           = Date.now();

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

// ─── Configs a testear (spacing en % real, capital siempre $1000) ─────────────

interface Cfg {
  id:          string;
  spacingPct:  number;   // % real
  atrMult:     number;   // rango = ATR × atrMult × 0.80
}

const CONFIGS: Cfg[] = [
  { id: '0.5%',   spacingPct: 0.5,  atrMult: 5 },
  { id: '1.0%',   spacingPct: 1.0,  atrMult: 5 },
  { id: '1.5%',   spacingPct: 1.5,  atrMult: 5 },
  { id: '2.0%',   spacingPct: 2.0,  atrMult: 5 },
  { id: '2.5%',   spacingPct: 2.5,  atrMult: 5 },
  { id: '1.0%-r8', spacingPct: 1.0, atrMult: 8 },  // rango más amplio
];

// ─── Builder ──────────────────────────────────────────────────────────────────

function buildNeutral(candles: Candle[], idx: number, cfg: Cfg, atrArr: number[]): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct   = atr / price;
  const rangePct = atrPct * cfg.atrMult * 0.80;
  const spacing  = cfg.spacingPct / 100;
  const levels   = Math.max(Math.min(Math.floor(rangePct / spacing), 80), 3);

  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + rangePct),
    lowerLimit:    price * (1 - rangePct),
    spacingPct:    spacing,
    levels,
    capitalUSD:    CAPITAL,
    leverage:      LEVERAGE,
    wel:           0.60,
    fundingPerDay: FUNDING_DAY,
  };
}

// ─── State machine (corregida) ────────────────────────────────────────────────

interface EpResult {
  state:      'NEUTRAL' | 'TRENDING' | 'WAITING' | 'PAUSED';
  days:       number;
  pnl:        number;
  rts:        number;
  reason?:    string;
}

interface RunOut {
  totalPnl:    number;
  maxDD:       number;
  eps:         EpResult[];
  daysNeutral: number;
  daysTrend:   number;
  daysWait:    number;
  daysPaused:  number;
  reanchors:   number;
  totalRTs:    number;
}

function detectFloor(candles: Candle[], from: number, dir: 'DOWN' | 'UP'): number {
  let extreme    = dir === 'DOWN' ? candles[from].l : candles[from].h;
  let stable     = 0;
  const maxWait  = 5;
  for (let j = from + 1; j < Math.min(from + maxWait + 1, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= 2)     return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= 2)     return j + 1;
    }
  }
  return from + maxWait;
}

function run(candles: Candle[], regimeBars: RegimeBar[], cfg: Cfg, atrArr: number[]): RunOut {
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const out: RunOut = {
    totalPnl: 0, maxDD: 0, eps: [],
    daysNeutral: 0, daysTrend: 0, daysWait: 0, daysPaused: 0,
    reanchors: 0, totalRTs: 0,
  };
  let peakPnl = 0;
  let i = 50;

  const base = { capitalUSD: CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    // ── NO_GRID: pausa ────────────────────────────────────────────────────────
    if (rb.regime === 'NO_GRID') {
      out.daysPaused++;
      i++;
      continue;
    }

    // ── TRENDING: grid direccional con openRegimes correcto ──────────────────
    if (rb.regime === 'TRENDING') {
      const dir   = rb.trendDir ?? 'LONG';
      const tCfg  = buildTrending(candles, i, {
        ...base, levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: dir, requireAboveSma50: true,
      });
      if (!tCfg) { i++; continue; }

      const r        = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
      const closeIdx = Math.min(r.closeDay, candles.length - 1);

      out.totalPnl  += r.totalPnl;
      out.daysTrend += r.daysActive;
      out.totalRTs  += r.roundTrips.length;
      out.eps.push({ state: 'TRENDING', days: r.daysActive, pnl: r.totalPnl, rts: r.roundTrips.length, reason: r.closeReason });
      peakPnl        = Math.max(peakPnl, out.totalPnl);
      out.maxDD      = Math.max(out.maxDD, peakPnl - out.totalPnl);
      i = closeIdx + 1;
      continue;
    }

    // ── NEUTRAL: grid dinámico con openRegimes correcto ───────────────────────
    const gridCfg = buildNeutral(candles, i, cfg, atrArr);
    if (!gridCfg) { i++; continue; }

    const r        = simulateGrid(candles, gridCfg, i, regimeStr, NEUTRAL_REGIMES);
    const closeIdx = Math.min(r.closeDay, candles.length - 1);

    out.totalPnl    += r.totalPnl;
    out.daysNeutral += r.daysActive;
    out.totalRTs    += r.roundTrips.length;
    out.eps.push({ state: 'NEUTRAL', days: r.daysActive, pnl: r.totalPnl, rts: r.roundTrips.length, reason: r.closeReason });
    peakPnl  = Math.max(peakPnl, out.totalPnl);
    out.maxDD = Math.max(out.maxDD, peakPnl - out.totalPnl);

    if (r.closeReason === 'DGT_DOWNSIDE_HOLD' || r.closeReason === 'DGT_UPSIDE') {
      out.reanchors++;
      const dir      = r.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
      const floorIdx = detectFloor(candles, closeIdx, dir);
      const waitDays = floorIdx - closeIdx;
      if (waitDays > 0) {
        out.daysWait += waitDays;
        out.eps.push({ state: 'WAITING', days: waitDays, pnl: 0, rts: 0 });
      }
      i = Math.min(floorIdx, candles.length - 4);
      continue;
    }

    i = closeIdx + 1;
  }

  return out;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-08: Test limpio — simulator v2 (round-trips + régimen correcto) ║');
  console.log('║  Capital $1000 × 5x completo | SOL · ADA · AVAX | 2020→2026        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  const global: Record<string, { pnl: number; maxDD: number; rts: number }> = {};
  for (const c of CONFIGS) global[c.id] = { pnl: 0, maxDD: 0, rts: 0 };

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ ${symbol}...`);
    const candles    = await fetchCandles(symbol, '1d', FROM, TO);
    const regimeBars = calcRegime(candles);
    const atrArr     = calcAtr(candles, 14);
    process.stdout.write(` ${candles.length} velas\n`);

    const totalDays = candles.length;
    const regCount: Record<string, number> = {};
    for (const r of regimeBars) regCount[r.regime] = (regCount[r.regime] ?? 0) + 1;

    console.log(
      `  Régimen: TRENDING ${((regCount['TRENDING'] ?? 0) / totalDays * 100).toFixed(0)}%` +
      `  NO_GRID ${((regCount['NO_GRID'] ?? 0) / totalDays * 100).toFixed(0)}%` +
      `  NEUTRAL ${(100 - (regCount['TRENDING'] ?? 0) / totalDays * 100 - (regCount['NO_GRID'] ?? 0) / totalDays * 100).toFixed(0)}%`,
    );

    console.log(`\n  ${'Config'.padEnd(10)} ${'Total$'.padStart(8)} ${'MaxDD$'.padStart(8)} ${'RT total'.padStart(9)} ${'Neut%'.padStart(6)} ${'Trend%'.padStart(7)} ${'Wait%'.padStart(6)} ${'Paus%'.padStart(6)} ${'Re-anc'.padStart(7)} ${'Lvls'.padStart(5)}`);
    console.log(`  ${'─'.repeat(80)}`);

    for (const cfg of CONFIGS) {
      const r  = run(candles, regimeBars, cfg, atrArr);
      const lt = {
        neut:  (r.daysNeutral / totalDays * 100).toFixed(0),
        trend: (r.daysTrend   / totalDays * 100).toFixed(0),
        wait:  (r.daysWait    / totalDays * 100).toFixed(0),
        pause: (r.daysPaused  / totalDays * 100).toFixed(0),
      };

      // Niveles reales típicos
      const midIdx  = Math.floor(candles.length / 2);
      const midAtr  = atrArr[midIdx] / candles[midIdx].c;
      const range   = midAtr * cfg.atrMult * 0.80;
      const levels  = Math.min(Math.max(Math.floor(range / (cfg.spacingPct / 100)), 3), 80);

      const pnlStr = `${r.totalPnl >= 0 ? '+' : ''}$${Math.abs(r.totalPnl).toFixed(0)}`;
      const ddStr  = `-$${r.maxDD.toFixed(0)}`;

      console.log(
        `  ${cfg.id.padEnd(10)}` +
        ` ${pnlStr.padStart(8)}` +
        ` ${ddStr.padStart(8)}` +
        ` ${r.totalRTs.toString().padStart(9)}` +
        ` ${lt.neut.padStart(5)}%` +
        ` ${lt.trend.padStart(6)}%` +
        ` ${lt.wait.padStart(5)}%` +
        ` ${lt.pause.padStart(5)}%` +
        ` ${r.reanchors.toString().padStart(7)}` +
        ` ${levels.toString().padStart(5)}`,
      );

      global[cfg.id].pnl   += r.totalPnl;
      global[cfg.id].maxDD  = Math.max(global[cfg.id].maxDD, r.maxDD);
      global[cfg.id].rts   += r.totalRTs;
    }

    // Desglose del mejor config en este símbolo
    let bestCfg = CONFIGS[0]; let bestPnl = -Infinity;
    for (const cfg of CONFIGS) {
      const r = run(candles, regimeBars, cfg, atrArr);
      if (r.totalPnl > bestPnl) { bestPnl = r.totalPnl; bestCfg = cfg; }
    }
    const best = run(candles, regimeBars, bestCfg, atrArr);

    const neutralEps = best.eps.filter((e) => e.state === 'NEUTRAL');
    const trendEps   = best.eps.filter((e) => e.state === 'TRENDING');
    const neutralPnl = neutralEps.reduce((s, e) => s + e.pnl, 0);
    const trendPnl   = trendEps.reduce((s, e) => s + e.pnl, 0);
    const neutralRTs = neutralEps.reduce((s, e) => s + e.rts, 0);

    console.log(`\n  📌 Mejor: ${bestCfg.id}  PnL +$${bestPnl.toFixed(0)}`);
    console.log(`     Neutral: $${neutralPnl.toFixed(0)} (${neutralEps.length} eps, ${neutralRTs} RTs)`);
    console.log(`     Trending: $${trendPnl.toFixed(0)} (${trendEps.length} eps)`);

    const worst = [...best.eps].filter((e) => e.pnl < -10).sort((a, b) => a.pnl - b.pnl).slice(0, 3);
    if (worst.length > 0) {
      console.log(`     Peores episodios: ${worst.map((e) => `${e.state} ${e.days}d $${e.pnl.toFixed(0)}`).join(' | ')}`);
    }
  }

  // ── Ranking global ────────────────────────────────────────────────────────
  console.log(`\n\n${'═'.repeat(72)}`);
  console.log(` RANKING GLOBAL — SOL + ADA + AVAX ($3000 capital total)`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  ${'Config'.padEnd(10)} ${'PnL total'.padStart(10)} ${'% $3k'.padStart(8)} ${'MaxDD'.padStart(8)} ${'DD%cap'.padStart(8)} ${'RTs tot'.padStart(8)}`);
  console.log(`  ${'─'.repeat(58)}`);

  const sorted = Object.entries(global).sort((a, b) => b[1].pnl - a[1].pnl);
  for (const [id, g] of sorted) {
    const pct    = (g.pnl / (CAPITAL * SYMBOLS.length) * 100);
    const ddPct  = (g.maxDD / CAPITAL * 100);
    const sign   = g.pnl >= 0 ? '+' : '';
    console.log(
      `  ${id.padEnd(10)}` +
      ` ${(sign + '$' + Math.abs(g.pnl).toFixed(0)).padStart(10)}` +
      ` ${(sign + pct.toFixed(1) + '%').padStart(8)}` +
      ` ${('-$' + g.maxDD.toFixed(0)).padStart(8)}` +
      ` ${(ddPct.toFixed(1) + '%').padStart(8)}` +
      ` ${g.rts.toString().padStart(8)}`,
    );
  }

  console.log(`\n  Referencia: sg-03 (viejo simulator, todos regímenes):  +$5,581  (+111% sobre $5k)`);
  console.log(`\n✅ SG-08 completado.`);
}

main().catch(console.error);
