/**
 * sg-19-symbol-mode-selector.ts
 *
 * Lifetime + IS/OOS breakdown por símbolo y modo: NEUTRAL / TRENDING_LONG / TRENDING_SHORT
 * Universo: 170 USDT-M perpetuals con historia ≥ 2.5 años (excluye BTC, stables, ETFs).
 * Output: console + docs/arquitectura/smart-grid-universe.md
 *
 * USO:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-19-symbol-mode-selector.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fetchCandles }   from '../framework/data/fetcher';
import { calcRegime }     from '../framework/engine/regime';
import { simulateGrid }   from '../framework/engine/simulator';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import { calcAtr }        from '../framework/indicators/index';
import type { Candle }    from '../framework/indicators/index';
import type { RegimeBar } from '../framework/engine/regime';

// ─── Universo completo (170 símbolos, sin BTC, stables ni ETFs de acciones) ──

const UNIVERSE = [
  'ETHUSDT','SOLUSDT','ZECUSDT','DOGEUSDT','WLDUSDT','STGUSDT','XRPUSDT','NEARUSDT',
  'RIFUSDT','BNBUSDT','1000PEPEUSDT','ADAUSDT','SUIUSDT','FILUSDT','XMRUSDT','DOTUSDT',
  'XLMUSDT','BCHUSDT','FETUSDT','AVAXUSDT','OPUSDT','ICPUSDT','LINKUSDT','INJUSDT',
  'LTCUSDT','AAVEUSDT','TRXUSDT','CRVUSDT','ENJUSDT','UNIUSDT','1000SHIBUSDT','APTUSDT',
  'CHZUSDT','SEIUSDT','ORDIUSDT','TIAUSDT','JTOUSDT','IDUSDT','HBARUSDT','ARBUSDT',
  'DASHUSDT','ALGOUSDT','PENDLEUSDT','ATOMUSDT','PYTHUSDT','ETCUSDT','1000BONKUSDT',
  'ICXUSDT','ARUSDT','ARKMUSDT','LDOUSDT','GALAUSDT','DYDXUSDT','RUNEUSDT','AXSUSDT',
  'MEMEUSDT','1000FLOKIUSDT','MOVRUSDT','APEUSDT','ZENUSDT','GRTUSDT','VETUSDT','COMPUSDT',
  'ENSUSDT','SANDUSDT','CAKEUSDT','ASTRUSDT','TLMUSDT','STXUSDT','AGLDUSDT','SNXUSDT',
  'GMTUSDT','TUSDT','LPTUSDT','TRBUSDT','KASUSDT','YGGUSDT','PEOPLEUSDT','EGLDUSDT',
  'ROSEUSDT','NEOUSDT','DUSKUSDT','ONTUSDT','KAVAUSDT','IOTAUSDT','BATUSDT','MANAUSDT',
  'SUSHIUSDT','CFXUSDT','STORJUSDT','XTZUSDT','IMXUSDT','THETAUSDT','QNTUSDT','JASMYUSDT',
  '1000SATSUSDT','SKLUSDT','HFTUSDT','MASKUSDT','SUPERUSDT','EDUUSDT','ACHUSDT','API3USDT',
  'BLURUSDT','MAGICUSDT','GTCUSDT','BIGTIMEUSDT','IOTXUSDT','ZRXUSDT','NFPUSDT','MINAUSDT',
  'ANKRUSDT','CTSIUSDT','ILVUSDT','RVNUSDT','JOEUSDT','1INCHUSDT','ALICEUSDT','ZILUSDT',
  'POLYXUSDT','QTUMUSDT','RLCUSDT','SFPUSDT','CYBERUSDT','XVGUSDT','SSVUSDT','ACEUSDT',
  'AUCTIONUSDT','RSRUSDT','DODOXUSDT','ETHWUSDT','COTIUSDT','CHRUSDT','KSMUSDT','SPELLUSDT',
  'LQTYUSDT','BICOUSDT','ARKUSDT','NMRUSDT','ONGUSDT','1000RATSUSDT','YFIUSDT','OGNUSDT',
  '1000XECUSDT','WOOUSDT','FLOWUSDT','IOSTUSDT','UMAUSDT','KNCUSDT','GASUSDT','BANDUSDT',
  'BSVUSDT','ARPAUSDT','BELUSDT','C98USDT','GMXUSDT','CKBUSDT','MAVUSDT','CELOUSDT',
  'ONEUSDT','BEAMXUSDT','MTLUSDT','WAXPUSDT','HOTUSDT','CELRUSDT','TWTUSDT','POWRUSDT',
  'XVSUSDT','BNTUSDT','STEEMUSDT',
];

// ─── Config idéntica a producción ────────────────────────────────────────────

const SPACING_PCT  = 0.020;
const ATR_MULT     = 5;
const LEVERAGE     = 5;
const WEL          = 0.80;
const MIN_ATR_PCT  = 0.015;
const CAPITAL_USD  = 100;

const FROM         = new Date('2020-01-01').getTime();
const OOS_START    = new Date('2024-01-01').getTime();
const TO           = Date.now();

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const FLOOR_CONFIRM   = 2;
const FLOOR_MAX_WAIT  = 5;

// ─── Tipos ────────────────────────────────────────────────────────────────────

type GridMode = 'NEUTRAL' | 'TRENDING_LONG' | 'TRENDING_SHORT';

interface ModeStats {
  isEps: number; isPnl: number;
  ooEps: number; ooPnl: number;
  rts:   number;
}

interface SymbolResult {
  symbol:  string;
  candles: number;
  listed:  string;
  modes:   Record<GridMode, ModeStats>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildConfig(candles: Candle[], idx: number, atrArr: number[], type: 'NEUTRAL'|'LONG'|'SHORT'): GridConfig | null {
  const atr = atrArr[idx]; const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct = atr / price;
  const halfRange = atrPct * ATR_MULT * 0.80 / 2;
  const levels = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  return { type, centerPrice: price, upperLimit: price*(1+halfRange*2), lowerLimit: price*(1-halfRange*2),
           spacingPct: SPACING_PCT, levels, capitalUSD: CAPITAL_USD, leverage: LEVERAGE, wel: WEL, fundingPerDay: 0 };
}

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN'|'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable = 0;
  for (let j = fromDay+1; j < Math.min(fromDay+FLOOR_MAX_WAIT+2, candles.length); j++) {
    if (dir === 'DOWN') { if (candles[j].l < extreme) { extreme=candles[j].l; stable=0; } else if (++stable>=FLOOR_CONFIRM) return j+1; }
    else               { if (candles[j].h > extreme) { extreme=candles[j].h; stable=0; } else if (++stable>=FLOOR_CONFIRM) return j+1; }
  }
  return Math.min(fromDay+FLOOR_MAX_WAIT, candles.length-2);
}

function emptyMode(): ModeStats { return { isEps:0, isPnl:0, ooEps:0, ooPnl:0, rts:0 }; }

function addEpisode(stats: ModeStats, sim: GridSimResult, openDay: number, candles: Candle[]) {
  const isOos = candles[openDay].ts >= OOS_START;
  if (isOos) { stats.ooEps++; stats.ooPnl += sim.totalPnl; }
  else        { stats.isEps++; stats.isPnl += sim.totalPnl; }
  stats.rts += sim.roundTrips.length;
}

function runSymbol(candles: Candle[], regimeBars: RegimeBar[]): Record<GridMode, ModeStats> {
  const atrArr = calcAtr(candles, 14);
  const modes: Record<GridMode, ModeStats> = { NEUTRAL: emptyMode(), TRENDING_LONG: emptyMode(), TRENDING_SHORT: emptyMode() };
  let i = 50;
  while (i < candles.length - 3) {
    const rb = regimeBars[i];
    const atr = atrArr[i];
    if (!isNaN(atr) && atr/candles[i].c < MIN_ATR_PCT) { i++; continue; }
    const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
    const isTrending = rb.regime === 'TRENDING';
    if (!isNeutral && !isTrending) { i++; continue; }

    if (isNeutral) {
      const cfg = buildConfig(candles, i, atrArr, 'NEUTRAL');
      if (!cfg) { i++; continue; }
      const sim = simulateGrid(candles, cfg, i);
      if (!sim || sim.closeDay <= i) { i++; continue; }
      addEpisode(modes.NEUTRAL, sim, i, candles);
      if (sim.closeReason === 'DGT_UPSIDE')         i = detectFloor(candles, sim.closeDay, 'UP');
      else if (sim.closeReason === 'DGT_DOWNSIDE_HOLD') i = detectFloor(candles, sim.closeDay, 'DOWN');
      else i = sim.closeDay + 1;
    } else {
      const dir  = rb.trendDir ?? 'LONG';
      const type = dir === 'LONG' ? 'LONG' : 'SHORT';
      const mode: GridMode = dir === 'LONG' ? 'TRENDING_LONG' : 'TRENDING_SHORT';
      const cfg  = buildConfig(candles, i, atrArr, type);
      if (!cfg) { i++; continue; }
      const regimeStr = regimeBars.map(r => r.regime);
      const sim = simulateGrid(candles, cfg, i, regimeStr, ['TRENDING']);
      if (!sim || sim.closeDay <= i) { i++; continue; }
      addEpisode(modes[mode], sim, i, candles);
      i = sim.closeDay + 1;
    }
  }
  return modes;
}

function totalPnl(m: ModeStats) { return m.isPnl + m.ooPnl; }
function totalEps(m: ModeStats) { return m.isEps + m.ooEps; }
function ooPpe(m: ModeStats)    { return m.ooEps > 0 ? m.ooPnl / m.ooEps : 0; }
function ltPpe(m: ModeStats)    { const e = totalEps(m); return e > 0 ? totalPnl(m) / e : 0; }

// ─── Tier asignación ─────────────────────────────────────────────────────────

function assignTier(r: SymbolResult): string {
  const n  = r.modes.NEUTRAL;
  const lt = n.isPnl + n.ooPnl;
  const oo = n.ooPnl;
  // Tier 1: lifetime > $1500 Y OOS > $600
  if (lt >= 1500 && oo >= 600) return 'TIER1';
  // Tier 2: lifetime > $700 Y OOS > $300
  if (lt >= 700  && oo >= 300) return 'TIER2';
  // Tier 3: lifetime > $200 Y OOS > $100
  if (lt >= 200  && oo >= 100) return 'TIER3';
  return 'EXCLUIR';
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const results: SymbolResult[] = [];

  console.log(`\nSG-19 — ${UNIVERSE.length} símbolos USDT-M perpetuals\n`);

  for (const symbol of UNIVERSE) {
    process.stdout.write(`  ${symbol.padEnd(18)} cargando...\r`);
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO, false);
      if (candles.length < 150) { process.stdout.write(`  ${symbol.padEnd(18)} SKIP (${candles.length} velas)\n`); continue; }
      const listed = new Date(candles[0].ts).toISOString().slice(0,10);
      const regimeBars = calcRegime(candles);
      const modes = runSymbol(candles, regimeBars);
      results.push({ symbol, candles: candles.length, listed, modes });
      const tier = assignTier({ symbol, candles: candles.length, listed, modes });
      const lt = (modes.NEUTRAL.isPnl + modes.NEUTRAL.ooPnl).toFixed(0);
      process.stdout.write(`  ${symbol.padEnd(18)} ${tier.padEnd(8)} N.lifetime=$${lt}\n`);
    } catch (e) {
      process.stdout.write(`  ${symbol.padEnd(18)} ERROR: ${(e as Error).message.slice(0,60)}\n`);
    }
  }

  // ─── Ordenar por lifetime NEUTRAL desc ───────────────────────────────────

  const sorted = [...results].sort((a, b) =>
    (totalPnl(b.modes.NEUTRAL)) - (totalPnl(a.modes.NEUTRAL))
  );

  // ─── Escribir MD ──────────────────────────────────────────────────────────

  const outPath = path.resolve(__dirname, '../../../motor/docs/smart-grid-universe.md');
  const lines: string[] = [];

  lines.push(`# Smart Grid Universe — Análisis por símbolo`);
  lines.push(`\n> Generado: ${new Date().toISOString().slice(0,10)} | sg-19 | Capital $${CAPITAL_USD}/símbolo, 5x leverage, 2% spacing`);
  lines.push(`> IS: 2020→2024 | OOS: 2024→hoy`);
  lines.push(`> Universo: ${results.length} USDT-M perpetuals con historia ≥ 2.5 años`);

  // Tabla maestra
  lines.push(`\n## Tabla maestra — NEUTRAL (modo principal)`);
  lines.push(`\n| Símbolo | Tier | Listed | LT PnL | LT Eps | LT $/ep | IS PnL | IS Eps | OOS PnL | OOS Eps | OOS $/ep |`);
  lines.push(`|---|---|---|---|---|---|---|---|---|---|---|`);

  for (const r of sorted) {
    const n    = r.modes.NEUTRAL;
    const tier = assignTier(r);
    lines.push(
      `| ${r.symbol} | ${tier} | ${r.listed} |` +
      ` $${totalPnl(n).toFixed(0)} | ${totalEps(n)} | $${ltPpe(n).toFixed(0)} |` +
      ` $${n.isPnl.toFixed(0)} | ${n.isEps} | $${n.ooPnl.toFixed(0)} | ${n.ooEps} | $${ooPpe(n).toFixed(0)} |`
    );
  }

  // Tabla TRENDING
  lines.push(`\n## Tabla TRENDING_LONG y TRENDING_SHORT`);
  lines.push(`\n| Símbolo | TL LT PnL | TL OOS PnL | TL OOS Eps | TS LT PnL | TS OOS PnL | TS OOS Eps |`);
  lines.push(`|---|---|---|---|---|---|---|`);

  for (const r of sorted) {
    const tl = r.modes.TRENDING_LONG;
    const ts = r.modes.TRENDING_SHORT;
    const any = totalPnl(tl) > 0 || totalPnl(ts) > 0;
    if (!any) continue;
    lines.push(
      `| ${r.symbol} |` +
      ` $${totalPnl(tl).toFixed(0)} | $${tl.ooPnl.toFixed(0)} | ${tl.ooEps} |` +
      ` $${totalPnl(ts).toFixed(0)} | $${ts.ooPnl.toFixed(0)} | ${ts.ooEps} |`
    );
  }

  // Resumen tiers
  const t1 = sorted.filter(r => assignTier(r) === 'TIER1');
  const t2 = sorted.filter(r => assignTier(r) === 'TIER2');
  const t3 = sorted.filter(r => assignTier(r) === 'TIER3');
  const ex = sorted.filter(r => assignTier(r) === 'EXCLUIR');

  lines.push(`\n## Resumen por Tier`);
  lines.push(`\n| Tier | N | Criterio | Símbolos |`);
  lines.push(`|---|---|---|---|`);
  lines.push(`| TIER1 | ${t1.length} | LT≥$1500 AND OOS≥$600 | ${t1.map(r=>r.symbol).join(', ')} |`);
  lines.push(`| TIER2 | ${t2.length} | LT≥$700 AND OOS≥$300 | ${t2.map(r=>r.symbol).join(', ')} |`);
  lines.push(`| TIER3 | ${t3.length} | LT≥$200 AND OOS≥$100 | ${t3.map(r=>r.symbol).join(', ')} |`);
  lines.push(`| EXCLUIR | ${ex.length} | bajo umbral | ${ex.map(r=>r.symbol).join(', ')} |`);

  lines.push(`\n## Parámetros de configuración sugeridos`);
  lines.push(`\n- **Pool total**: $1000`);
  lines.push(`- **Capital TIER1**: $50/símbolo`);
  lines.push(`- **Capital TIER2**: $30/símbolo`);
  lines.push(`- **Leverage**: 5x (validado en sg-11)`);
  lines.push(`- **Spacing**: 2% (validado en sg-08)`);
  lines.push(`- **WEL**: 0.80 (validado en sg-16)`);
  lines.push(`- **TIER3 y EXCLUIR**: no desplegar hasta más datos OOS`);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n'));
  console.log(`\nMD escrito en: ${outPath}`);

  // ─── Resumen en consola ───────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(90)}`);
  console.log(` TIER 1 (${t1.length} símbolos) — LT≥$1500 AND OOS≥$600`);
  console.log('═'.repeat(90));
  console.log(` ${'Símbolo'.padEnd(18)} ${'LT PnL'.padStart(9)} ${'LT eps'.padStart(7)} ${'LT$/ep'.padStart(8)} ${'IS PnL'.padStart(9)} ${'OOS PnL'.padStart(9)} ${'OOS eps'.padStart(8)} ${'OOS$/ep'.padStart(8)}`);
  console.log('─'.repeat(90));
  for (const r of t1) {
    const n = r.modes.NEUTRAL;
    console.log(` ${r.symbol.padEnd(18)} ${('$'+totalPnl(n).toFixed(0)).padStart(9)} ${String(totalEps(n)).padStart(7)} ${('$'+ltPpe(n).toFixed(0)).padStart(8)} ${('$'+n.isPnl.toFixed(0)).padStart(9)} ${('$'+n.ooPnl.toFixed(0)).padStart(9)} ${String(n.ooEps).padStart(8)} ${('$'+ooPpe(n).toFixed(0)).padStart(8)}`);
  }

  console.log(`\n${'═'.repeat(90)}`);
  console.log(` TIER 2 (${t2.length} símbolos) — LT≥$700 AND OOS≥$300`);
  console.log('═'.repeat(90));
  for (const r of t2) {
    const n = r.modes.NEUTRAL;
    console.log(` ${r.symbol.padEnd(18)} ${('$'+totalPnl(n).toFixed(0)).padStart(9)} ${String(totalEps(n)).padStart(7)} ${('$'+ltPpe(n).toFixed(0)).padStart(8)} ${('$'+n.isPnl.toFixed(0)).padStart(9)} ${('$'+n.ooPnl.toFixed(0)).padStart(9)} ${String(n.ooEps).padStart(8)} ${('$'+ooPpe(n).toFixed(0)).padStart(8)}`);
  }

  console.log(`\n${'═'.repeat(90)}`);
  console.log(` TIER 3 (${t3.length}) y EXCLUIR (${ex.length})`);
  console.log('─'.repeat(90));
  for (const r of [...t3, ...ex]) {
    const n = r.modes.NEUTRAL; const tier = assignTier(r);
    console.log(` ${r.symbol.padEnd(18)} ${tier.padEnd(8)} LT=$${totalPnl(n).toFixed(0).padStart(6)}  OOS=$${n.ooPnl.toFixed(0).padStart(6)}  OOS_eps=${n.ooEps}`);
  }

  console.log(`\n Total analizados: ${results.length} | T1: ${t1.length} | T2: ${t2.length} | T3: ${t3.length} | Excluir: ${ex.length}`);
}

run().catch(console.error);
