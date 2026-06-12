/**
 * SG-13: Pool real — 21 símbolos compitiendo por capital
 *
 * Todos los símbolos aprobados (sg-10 + sg-12) corren con un único pool de $1,000.
 * El capital se reserva al abrir y se libera al cerrar (capital bloqueado en WAITING).
 * Si no hay capital disponible → símbolo queda en espera ese día.
 *
 * Config: 5x leverage · WEL 0.80 · spacing 2% · ATR_MULT 5
 *
 * Métricas extras que reporta este test:
 *   - Activos simultáneos promedio / máximo
 *   - Histograma de concurrencia
 *   - Capital utilizado promedio y pico
 *   - Señales descartadas por falta de capital
 *   - PnL mensual acumulado
 *   - Top/peor episodios
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-13-pool-21-symbols.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SPACING_PCT      = 0.020;
const ATR_MULT         = 5;
const LEVERAGE         = 5;
const WEL              = 0.80;
const MIN_ATR_PCT      = 0.015;
const FLOOR_CONFIRM    = 2;
const FLOOR_MAX_WAIT   = 5;

const POOL_TOTAL        = 1000;
const POOL_MIN_RESERVE  = 100;
const POOL_MAX_DEPLOYED = 0.90;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// Universo combinado: mejores del sg-13 original + todos los de IC Matrix
// Orden: Tier 1 (mejores históricos) → Tier 2 (IC Matrix) → Tier 3 (más cortos/volátiles)
// Quitados: GRT, RENDER, AXS, ALGO, SAND (peor ratio PnL/capital o no son mid-cap)
const SYMBOL_CONFIG: Array<{ symbol: string; capitalUSD: number }> = [
  // ── Tier 1: mejores en sg-13 ────────────────────────────────────────────
  { symbol: 'DOTUSDT',        capitalUSD: 150 },
  { symbol: 'NEARUSDT',       capitalUSD: 150 },
  { symbol: 'AVAXUSDT',       capitalUSD: 150 },
  { symbol: 'ATOMUSDT',       capitalUSD: 150 },
  { symbol: 'SOLUSDT',        capitalUSD: 150 },
  { symbol: 'ETHUSDT',        capitalUSD: 150 },
  { symbol: 'BNBUSDT',        capitalUSD: 150 },
  // ── Tier 2: IC Matrix mid-caps ──────────────────────────────────────────
  { symbol: 'INJUSDT',        capitalUSD: 100 },
  { symbol: 'LINKUSDT',       capitalUSD: 100 },
  { symbol: 'AAVEUSDT',       capitalUSD: 100 },
  { symbol: 'CRVUSDT',        capitalUSD: 100 },
  { symbol: 'XRPUSDT',        capitalUSD: 100 },
  { symbol: 'UNIUSDT',        capitalUSD: 100 },
  { symbol: 'DOGEUSDT',       capitalUSD: 100 },
  { symbol: 'FILUSDT',        capitalUSD: 100 },
  { symbol: 'LTCUSDT',        capitalUSD: 100 },
  { symbol: 'BCHUSDT',        capitalUSD: 100 },
  { symbol: 'OPUSDT',         capitalUSD: 100 },
  { symbol: 'ARBUSDT',        capitalUSD: 100 },
  { symbol: 'RUNEUSDT',       capitalUSD: 100 },
  { symbol: 'FETUSDT',        capitalUSD: 100 },
  // ── Tier 3: historia más corta o mayor volatilidad ──────────────────────
  { symbol: 'SUIUSDT',        capitalUSD:  75 },
  { symbol: 'APTUSDT',        capitalUSD:  75 },
  { symbol: 'WLDUSDT',        capitalUSD:  75 },
  { symbol: 'ENAUSDT',        capitalUSD:  75 },
  { symbol: 'SEIUSDT',        capitalUSD:  75 },
  { symbol: 'TIAUSDT',        capitalUSD:  75 },
  { symbol: 'LDOUSDT',        capitalUSD:  75 },
  { symbol: 'JUPUSDT',        capitalUSD:  75 },
  { symbol: 'WIFUSDT',        capitalUSD:  75 },
  { symbol: 'STRKUSDT',       capitalUSD:  75 },
  { symbol: 'PENDLEUSDT',     capitalUSD:  75 },
  { symbol: '1000PEPEUSDT',   capitalUSD:  75 },
];

// ─── Pool de capital ──────────────────────────────────────────────────────────

interface SkippedEntry { symbol: string; ts: number; reason: string }

class CapitalPool {
  private available:  number;
  private allocated:  Record<string, number> = {};
  readonly skipped:   SkippedEntry[] = [];

  constructor(readonly total: number) { this.available = total; }

  allocate(symbol: string, amount: number, ts: number): boolean {
    if (this.allocated[symbol]) return true;
    const deployedPct = (this.total - this.available) / this.total;
    if (deployedPct >= POOL_MAX_DEPLOYED) {
      this.skipped.push({ symbol, ts, reason: 'MAX_DEPLOYED' });
      return false;
    }
    if (this.available - amount < POOL_MIN_RESERVE) {
      this.skipped.push({ symbol, ts, reason: 'MIN_RESERVE' });
      return false;
    }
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

  getDeployed(): number { return this.total - this.available; }
  getAvailable(): number { return this.available; }
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

type SymState = 'IDLE' | 'NEUTRAL_ACTIVE' | 'NEUTRAL_WAITING' | 'TRENDING_ACTIVE' | 'PAUSED';

interface SymbolState {
  state:        SymState;
  waitingSince: number | null;
  pnl:          number;
  rts:          number;
  reanchors:    number;
  episodes:     number;
}

interface EpisodeLog {
  symbol:      string;
  type:        string;
  openTs:      number;    // timestamp Unix en segundos
  closeTs:     number;
  pnl:         number;
  rts:         number;
  closeReason: string;
  wasReanchor: boolean;
}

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

function buildNeutral(candles: Candle[], idx: number, atrArr: number[], capital: number): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const halfRange = (atr / price) * ATR_MULT * 0.80 / 2;
  const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  return {
    type: 'NEUTRAL', centerPrice: price,
    upperLimit: price * (1 + halfRange * 2),
    lowerLimit: price * (1 - halfRange * 2),
    spacingPct: SPACING_PCT, levels, capitalUSD: capital,
    leverage: LEVERAGE, wel: WEL, fundingPerDay: 0,
  };
}

// ─── Simulación por símbolo ───────────────────────────────────────────────────

function runSymbol(
  symbol:     string,
  capital:    number,
  candles:    Candle[],
  regimeBars: RegimeBar[],
  pool:       CapitalPool,
  episodes:   EpisodeLog[],
): SymbolState {
  const atrArr    = calcAtr(candles, 14);
  const regimeStr = regimeBars.map((r) => r.regime as string);

  const st: SymbolState = {
    state: 'IDLE', waitingSince: null,
    pnl: 0, rts: 0, reanchors: 0, episodes: 0,
  };

  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime === 'NO_GRID') {
      if (st.state === 'NEUTRAL_ACTIVE' || st.state === 'TRENDING_ACTIVE') {
        pool.release(symbol);
        st.state = 'PAUSED';
      }
      i++; continue;
    }

    if (st.state === 'PAUSED') {
      st.state = 'IDLE';
    }

    if (st.state === 'NEUTRAL_WAITING') {
      const waitDays  = st.waitingSince !== null ? i - st.waitingSince : 999;
      const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
      if (isNeutral || waitDays >= FLOOR_MAX_WAIT) {
        st.state        = 'IDLE';
        st.waitingSince = null;
      } else {
        i++; continue;
      }
    }

    if (st.state === 'IDLE') {
      const atr = atrArr[i];
      if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }

      const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
      const isTrending = rb.regime === 'TRENDING';
      if (!isNeutral && !isTrending) { i++; continue; }

      if (!pool.allocate(symbol, capital, candles[i].ts)) { i++; continue; }

      let result:   GridSimResult;
      let gridType: 'NEUTRAL' | 'TRENDING';

      if (isNeutral) {
        const cfg = buildNeutral(candles, i, atrArr, capital);
        if (!cfg) { pool.release(symbol); i++; continue; }
        result   = simulateGrid(candles, cfg, i, regimeStr, NEUTRAL_REGIMES);
        gridType = 'NEUTRAL';
        st.state = 'NEUTRAL_ACTIVE';
      } else {
        const dir  = rb.trendDir ?? 'LONG';
        const tCfg = buildTrending(candles, i, {
          capitalUSD: capital, leverage: LEVERAGE, fundingPerDay: 0,
          levels: 8, spacingAtrMult: 2.0,
          upsideLimitMult: 6.0, downsideLimitMult: 2.5,
          direction: dir, requireAboveSma50: true,
        });
        if (!tCfg) { pool.release(symbol); i++; continue; }
        result   = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
        gridType = 'TRENDING';
        st.state = 'TRENDING_ACTIVE';
      }

      const closeIdx = Math.min(result.closeDay, candles.length - 1);
      const epPnl    = result.roundTrips.reduce((s, rt) => s + rt.profitUSD, 0) - result.feesPaid;

      st.pnl      += epPnl;
      st.rts      += result.roundTrips.length;
      st.episodes++;

      const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE';

      episodes.push({
        symbol, type: gridType,
        openTs:  candles[i].ts,
        closeTs: candles[closeIdx].ts,
        pnl: epPnl, rts: result.roundTrips.length,
        closeReason: result.closeReason,
        wasReanchor: isReanchor,
      });

      if (isReanchor && gridType === 'NEUTRAL') {
        const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
        const floorIdx = detectFloor(candles, closeIdx, dir);
        st.state        = 'NEUTRAL_WAITING';
        st.waitingSince = closeIdx;
        st.reanchors++;
        i = Math.min(floorIdx, candles.length - 4);
        continue;
      }

      pool.release(symbol);
      st.state = 'IDLE';
      i = closeIdx + 1;
      continue;
    }

    i++;
  }

  if (st.state !== 'IDLE' && st.state !== 'PAUSED') pool.release(symbol);
  return st;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔════════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-13: Pool real — universo combinado compitiendo por $1,000            ║');
  console.log('║  5x leverage · WEL 0.80 · spacing 2% · fees maker 0.02%                 ║');
  console.log('║  Capital bloqueado en WAITING · PnL = solo round-trips realizados        ║');
  console.log('╚════════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  // Cargar datos
  console.log('  Cargando datos...');
  const loaded: Array<{
    symbol: string; capitalUSD: number;
    candles: Candle[]; regimeBars: RegimeBar[];
  }> = [];

  for (const { symbol, capitalUSD } of SYMBOL_CONFIG) {
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO);
      if (candles.length < 200) { console.log(`  ⚠  ${symbol}: insuficiente (${candles.length})`); continue; }
      loaded.push({ symbol, capitalUSD, candles, regimeBars: calcRegime(candles) });
      console.log(`  ✓ ${symbol.padEnd(14)} ${candles.length} velas`);
    } catch (e) {
      console.log(`  ✗ ${symbol}: ${(e as Error).message}`);
    }
  }

  const pool:     CapitalPool  = new CapitalPool(POOL_TOTAL);
  const episodes: EpisodeLog[] = [];
  const results:  Record<string, SymbolState> = {};

  // Simular — el orden define prioridad de capital (Tier 1 primero)
  console.log('');
  console.log(`  Simulando ${loaded.length} símbolos con pool compartido...`);
  for (const { symbol, capitalUSD, candles, regimeBars } of loaded) {
    results[symbol] = runSymbol(symbol, capitalUSD, candles, regimeBars, pool, episodes);
  }

  // ─── 1. Resultados por símbolo ────────────────────────────────────────────
  const sortedSyms = Object.entries(results).sort((a, b) => b[1].pnl - a[1].pnl);
  let totalPnl = 0;
  let totalRts = 0;

  // Precalcular métricas por símbolo desde episodes[]
  interface SymDetail {
    pnlNeutral:  number; rtsNeutral:  number; epsNeutral:  number;
    pnlTrending: number; rtsTrending: number; epsTrending: number;
    stopHits:    number; avgDays:     number; bestEp:      number; worstEp: number;
  }
  const symDetail: Record<string, SymDetail> = {};
  for (const [sym] of sortedSyms) {
    const eps = episodes.filter((e) => e.symbol === sym);
    const neutral  = eps.filter((e) => e.type === 'NEUTRAL');
    const trending = eps.filter((e) => e.type === 'TRENDING');
    const sampleTs = eps[0]?.openTs ?? 0;
    const ts = sampleTs > 1e12 ? 1 : 1000;
    const avgDays = eps.length === 0 ? 0
      : eps.reduce((s, e) => s + ((e.closeTs - e.openTs) * ts) / 86400000, 0) / eps.length;
    const pnls = eps.map((e) => e.pnl);
    symDetail[sym] = {
      pnlNeutral:  neutral.reduce((s, e) => s + e.pnl, 0),
      rtsNeutral:  neutral.reduce((s, e) => s + e.rts, 0),
      epsNeutral:  neutral.length,
      pnlTrending: trending.reduce((s, e) => s + e.pnl, 0),
      rtsTrending: trending.reduce((s, e) => s + e.rts, 0),
      epsTrending: trending.length,
      stopHits:    eps.filter((e) => e.closeReason === 'DYNAMIC_STOP').length,
      avgDays:     avgDays,
      bestEp:      pnls.length ? Math.max(...pnls) : 0,
      worstEp:     pnls.length ? Math.min(...pnls) : 0,
    };
  }

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESULTADOS POR SÍMBOLO — DETALLE NEUTRAL vs TRENDING                                                          │');
  console.log('  └──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Símbolo'.padEnd(14)} ${'Cap'.padStart(4)}  ${'──── NEUTRAL ────'.padEnd(26)}  ${'── TRENDING ──'.padEnd(22)}  ${'Stops'.padStart(5)}  ${'AvgDías'.padStart(7)}  ${'BestEp'.padStart(7)}  ${'WorstEp'.padStart(8)}`);
  console.log(`  ${''.padEnd(14)} ${''.padStart(4)}  ${'PnL$'.padStart(8)} ${'RTs'.padStart(5)} ${'Eps'.padStart(4)} ${'PnL$/Ep'.padStart(7)}  ${'PnL$'.padStart(8)} ${'RTs'.padStart(5)} ${'Eps'.padStart(3)}  ${''.padStart(5)}  ${''.padStart(7)}  ${''.padStart(7)}  ${''.padStart(8)}`);
  console.log(`  ${'─'.repeat(112)}`);

  for (const [sym, st] of sortedSyms) {
    const capCfg = SYMBOL_CONFIG.find((c) => c.symbol === sym);
    const d      = symDetail[sym];
    const pnlStr = (st.pnl >= 0 ? '+$' : '-$') + Math.abs(st.pnl).toFixed(0);
    const nPer   = d.epsNeutral  > 0 ? (d.pnlNeutral  / d.epsNeutral).toFixed(0)  : '—';
    const tPer   = d.epsTrending > 0 ? (d.pnlTrending / d.epsTrending).toFixed(0) : '—';
    const nPnl   = (d.pnlNeutral  >= 0 ? '+$' : '-$') + Math.abs(d.pnlNeutral).toFixed(0);
    const tPnl   = (d.pnlTrending >= 0 ? '+$' : '-$') + Math.abs(d.pnlTrending).toFixed(0);
    console.log(
      `  ${sym.padEnd(14)} ${String(capCfg?.capitalUSD ?? 0).padStart(4)}  ` +
      `${nPnl.padStart(8)} ${String(d.rtsNeutral).padStart(5)} ${String(d.epsNeutral).padStart(4)} ${nPer.padStart(7)}  ` +
      `${tPnl.padStart(8)} ${String(d.rtsTrending).padStart(5)} ${String(d.epsTrending).padStart(3)}  ` +
      `${String(d.stopHits).padStart(5)}  ${d.avgDays.toFixed(1).padStart(7)}  ` +
      `${('+$' + d.bestEp.toFixed(0)).padStart(7)}  ${((d.worstEp >= 0 ? '+$' : '-$') + Math.abs(d.worstEp).toFixed(0)).padStart(8)}`,
    );
    totalPnl += st.pnl;
    totalRts += st.rts;
  }
  console.log(`  ${'─'.repeat(112)}`);
  console.log(`  ${'TOTAL'.padEnd(14)} ${''.padStart(4)}  ${('+$' + totalPnl.toFixed(0)).padStart(8)} ${String(totalRts).padStart(5)}`);

  // ─── 2. Señales descartadas ───────────────────────────────────────────────
  const skipped = pool.skipped;
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  SEÑALES DESCARTADAS POR FALTA DE CAPITAL                               │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');

  if (skipped.length === 0) {
    console.log('  (ninguna — el pool siempre tuvo capital suficiente)');
  } else {
    const bySymbol: Record<string, number> = {};
    const byReason: Record<string, number> = {};
    for (const sk of skipped) {
      bySymbol[sk.symbol] = (bySymbol[sk.symbol] ?? 0) + 1;
      byReason[sk.reason] = (byReason[sk.reason] ?? 0) + 1;
    }
    console.log(`  Total: ${skipped.length} señales perdidas`);
    console.log('');
    console.log(`  ${'Símbolo'.padEnd(14)} ${'Veces bloqueado'.padStart(16)}`);
    console.log(`  ${'─'.repeat(32)}`);
    for (const [sym, count] of Object.entries(bySymbol).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${sym.padEnd(14)} ${String(count).padStart(16)}`);
    }
    console.log('');
    console.log('  Por razón:');
    for (const [reason, count] of Object.entries(byReason)) {
      console.log(`    ${reason}: ${count}`);
    }
  }

  // ─── 3. Concurrencia — calculada post-proceso desde episodios ─────────────
  // Para cada día del período, contar cuántos episodios estaban activos
  // Los episodios usan timestamps Unix (segundos si viene del fetcher, ms si no)
  // Detectamos la escala: si el timestamp > 1e12 es ms, sino segundos
  // Candle.ts está en segundos — convertir a ms para Date
  const sampleTs = episodes[0]?.openTs ?? 0;
  const tsScale  = sampleTs > 1e12 ? 1 : 1000;

  const allEpTs = new Set<number>();
  for (const ep of episodes) {
    const openMs  = ep.openTs  * tsScale;
    const closeMs = ep.closeTs * tsScale;
    for (let d = openMs; d <= closeMs; d += 86400000) {
      allEpTs.add(d - (d % 86400000));
    }
  }
  const allDays = Array.from(allEpTs).sort((a, b) => a - b);

  const concHist: Record<number, number> = {};
  let   maxActive    = 0;
  let   sumActive    = 0;
  let   maxDeployed  = 0;
  let   sumDeployed  = 0;

  for (const dayMs of allDays) {
    const activeEps = episodes.filter((ep) => {
      const openMs  = ep.openTs  * tsScale;
      const closeMs = ep.closeTs * tsScale;
      return openMs <= dayMs && closeMs >= dayMs;
    });
    const n        = activeEps.length;
    const deployed = activeEps.reduce((s, ep) => {
      const capCfg = SYMBOL_CONFIG.find((c) => c.symbol === ep.symbol);
      return s + (capCfg?.capitalUSD ?? 0);
    }, 0);

    concHist[n] = (concHist[n] ?? 0) + 1;
    sumActive   += n;
    sumDeployed += deployed;
    if (n        > maxActive)   maxActive   = n;
    if (deployed > maxDeployed) maxDeployed = deployed;
  }

  const daysCount = allDays.length || 1;
  const avgActive   = sumActive   / daysCount;
  const avgDeployed = sumDeployed / daysCount;

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  CONCURRENCIA DE GRIDS ACTIVOS                                          │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  Grids activos promedio:    ${avgActive.toFixed(1)}`);
  console.log(`  Grids activos máximo:      ${maxActive}`);
  console.log(`  Capital desplegado prom:   $${avgDeployed.toFixed(0)}`);
  console.log(`  Capital desplegado pico:   $${maxDeployed.toFixed(0)} / $${POOL_TOTAL}`);
  console.log('');
  console.log('  Histograma (N grids activos → días):');
  for (let n = 0; n <= maxActive; n++) {
    const days = concHist[n] ?? 0;
    const pct  = ((days / daysCount) * 100).toFixed(1);
    const bar  = '█'.repeat(Math.min(40, Math.round((days / daysCount) * 80)));
    console.log(`    ${String(n).padStart(2)} grids: ${String(days).padStart(5)} días (${pct.padStart(5)}%)  ${bar}`);
  }

  // ─── 4. PnL mensual acumulado ─────────────────────────────────────────────
  const monthlyPnl: Record<string, number> = {};
  for (const ep of episodes) {
    const d   = new Date(ep.closeTs * tsScale);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    monthlyPnl[key] = (monthlyPnl[key] ?? 0) + ep.pnl;
  }

  let cumPnl   = 0;
  let monthCnt = 0;
  const months = Object.keys(monthlyPnl).sort();

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  PnL MENSUAL ACUMULADO                                                  │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');

  for (const m of months) {
    cumPnl += monthlyPnl[m];
    monthCnt++;
    const sign  = monthlyPnl[m] >= 0 ? '+' : '';
    const bar   = monthlyPnl[m] >= 0
      ? '▓'.repeat(Math.min(20, Math.round(monthlyPnl[m] / 50)))
      : '░'.repeat(Math.min(10, Math.round(Math.abs(monthlyPnl[m]) / 50)));
    console.log(`    ${m}   ${(sign + '$' + Math.abs(monthlyPnl[m]).toFixed(0)).padStart(9)}   acum: +$${cumPnl.toFixed(0).padStart(8)}  ${bar}`);
  }

  const avgMonthly = monthCnt > 0 ? cumPnl / monthCnt : 0;

  // ─── 5. Resumen final ─────────────────────────────────────────────────────
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESUMEN FINAL                                                          │');
  console.log('  └──────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  PnL total acumulado:       +$${totalPnl.toFixed(0)}`);
  console.log(`  Round-trips totales:       ${totalRts}`);
  console.log(`  Episodios totales:         ${episodes.length}`);
  console.log(`  Episodios con re-anchor:   ${episodes.filter((e) => e.wasReanchor).length}`);
  console.log(`  Señales bloqueadas:        ${skipped.length}`);
  console.log(`  Meses simulados:           ${monthCnt}`);
  console.log(`  PnL promedio / mes:        +$${avgMonthly.toFixed(0)}`);
  console.log(`  Grids activos promedio:    ${avgActive.toFixed(1)}`);
  console.log(`  Capital desplegado pico:   $${maxDeployed.toFixed(0)} / $${POOL_TOTAL}`);
  console.log(`  Eficiencia de capital:     ${((totalPnl / (maxDeployed || 1)) * 100).toFixed(1)}% retorno sobre pico desplegado`);
  console.log('');

  // Top 5 episodios
  const topEps = [...episodes].sort((a, b) => b.pnl - a.pnl).slice(0, 5);
  console.log('  Top 5 episodios por PnL:');
  for (const ep of topEps) {
    const openStr  = new Date(ep.openTs  * tsScale).toISOString().slice(0, 10);
    const closeStr = new Date(ep.closeTs * tsScale).toISOString().slice(0, 10);
    console.log(`    ${ep.symbol.padEnd(14)} +$${ep.pnl.toFixed(0).padStart(7)}  ${ep.type.padEnd(8)} ${openStr} → ${closeStr}  (${ep.closeReason})`);
  }

  const worstEps = [...episodes].sort((a, b) => a.pnl - b.pnl).slice(0, 3);
  console.log('');
  console.log('  Peores 3 episodios:');
  for (const ep of worstEps) {
    const openStr  = new Date(ep.openTs  * tsScale).toISOString().slice(0, 10);
    const closeStr = new Date(ep.closeTs * tsScale).toISOString().slice(0, 10);
    const sign     = ep.pnl >= 0 ? '+' : '';
    console.log(`    ${ep.symbol.padEnd(14)} ${sign}$${ep.pnl.toFixed(0).padStart(7)}  ${ep.type.padEnd(8)} ${openStr} → ${closeStr}  (${ep.closeReason})`);
  }

  console.log('');
}

main().catch(console.error);
