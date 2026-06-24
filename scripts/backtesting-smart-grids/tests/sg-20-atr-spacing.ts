/**
 * sg-20-atr-spacing.ts
 *
 * Variante de sg-19 con spacing proporcional al ATR en vez de fijo 2%.
 * Formula: spacingPct = clamp(atrPct × K, MIN_SPACING, MAX_SPACING)
 *
 * Con K=0.25 y ATR típico 8%: spacing=2% (idéntico a sg-19 para simbolos promedio)
 * Con K=0.25 y ATR alto 10%:  spacing=2.5% (mas ancho, menos fills limites)
 * Con K=0.30 y ATR tipico 8%: spacing=2.4% (~6-7 niveles fijos)
 *
 * USO:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-20-atr-spacing.ts 0.25
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-20-atr-spacing.ts 0.30
 *
 * Sin argumento: corre baseline 2% fijo (mismos resultados que sg-19).
 */

import { fetchCandles }   from '../framework/data/fetcher';
import { calcRegime }     from '../framework/engine/regime';
import { simulateGrid }   from '../framework/engine/simulator';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import { calcAtr }        from '../framework/indicators/index';
import type { Candle }    from '../framework/indicators/index';
import type { RegimeBar } from '../framework/engine/regime';

// ─── Universo ────────────────────────────────────────────────────────────────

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

// ─── Parámetros: K desde argv o fijo ─────────────────────────────────────────

const K_ARG        = parseFloat(process.argv[2] ?? '0');
const USE_ATR_SPACING = K_ARG > 0;
const ATR_K        = USE_ATR_SPACING ? K_ARG : 0;
const MIN_SPACING  = 0.015;   // mínimo 1.5% para no perder fees
const MAX_SPACING  = 0.060;   // máximo 6%

const ATR_MULT     = 5;
const LEVERAGE     = 5;
const WEL          = 0.80;
const MIN_ATR_PCT  = 0.015;
const CAPITAL_USD  = 100;
const FIXED_SPACING = 0.020;  // baseline si K=0

const FROM         = new Date('2020-01-01').getTime();
const OOS_START    = new Date('2024-01-01').getTime();
const TO           = Date.now();

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const FLOOR_CONFIRM   = 2;
const FLOOR_MAX_WAIT  = 5;

// ─── Tiers ────────────────────────────────────────────────────────────────────

const TIER1_LT  = 1500;  const TIER1_OOS  = 600;
const TIER2_LT  = 700;   const TIER2_OOS  = 300;

// ─── Tipos ────────────────────────────────────────────────────────────────────

type GridMode = 'NEUTRAL' | 'TRENDING_LONG' | 'TRENDING_SHORT';

interface ModeStats {
  isEps: number; isPnl: number;
  ooEps: number; ooPnl: number;
  rts:   number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildConfig(
  candles: Candle[], idx: number, atrArr: number[],
  type: 'NEUTRAL' | 'LONG' | 'SHORT',
): GridConfig | null {
  const atr = atrArr[idx]; const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct = atr / price;

  // Spacing: fijo 2% (baseline) o proporcional al ATR
  const spacing = USE_ATR_SPACING
    ? Math.min(MAX_SPACING, Math.max(MIN_SPACING, atrPct * ATR_K))
    : FIXED_SPACING;

  const halfRange = atrPct * ATR_MULT * WEL / 2;
  const levels    = Math.max(2, Math.floor(halfRange / spacing));

  return {
    type,
    centerPrice:  price,
    upperLimit:   price * (1 + halfRange * 2),
    lowerLimit:   price * (1 - halfRange * 2),
    spacingPct:   spacing,
    levels,
    capitalUSD:   CAPITAL_USD,
    leverage:     LEVERAGE,
    wel:          WEL,
    fundingPerDay: 0,
  };
}

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable = 0;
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

function emptyMode(): ModeStats { return { isEps: 0, isPnl: 0, ooEps: 0, ooPnl: 0, rts: 0 }; }

function addEpisode(stats: ModeStats, sim: GridSimResult, openDay: number, candles: Candle[]) {
  const isOos = candles[openDay].ts >= OOS_START;
  if (isOos) { stats.ooEps++; stats.ooPnl += sim.totalPnl; }
  else        { stats.isEps++; stats.isPnl += sim.totalPnl; }
  stats.rts += sim.roundTrips.length;
}

function runSymbol(candles: Candle[], regimeBars: RegimeBar[]): Record<GridMode, ModeStats> {
  const atrArr = calcAtr(candles, 14);
  const modes: Record<GridMode, ModeStats> = {
    NEUTRAL: emptyMode(), TRENDING_LONG: emptyMode(), TRENDING_SHORT: emptyMode(),
  };
  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];
    if (!rb) { i++; continue; }

    const atr = atrArr[i]; const price = candles[i].c;
    if (isNaN(atr) || price <= 0) { i++; continue; }
    const atrPct = atr / price;
    if (atrPct < MIN_ATR_PCT) { i++; continue; }

    const r = rb.regime;

    // ── NEUTRAL ────────────────────────────────────────────────────────────
    if (NEUTRAL_REGIMES.includes(r)) {
      const cfg = buildConfig(candles, i, atrArr, 'NEUTRAL');
      if (!cfg) { i++; continue; }
      // Sin openRegimes: grid neutro corre hasta tocar límites (igual que sg-19)
      const sim     = simulateGrid(candles, cfg, i);
      if (!sim || sim.closeDay <= i) { i++; continue; }
      addEpisode(modes.NEUTRAL, sim, i, candles);
      i = sim.closeReason === 'DGT_UPSIDE' || sim.closeReason === 'DGT_DOWNSIDE_HOLD'
        ? detectFloor(candles, sim.closeDay, sim.closeReason === 'DGT_UPSIDE' ? 'UP' : 'DOWN')
        : sim.closeDay + 1;
      continue;
    }

    // ── TRENDING ───────────────────────────────────────────────────────────
    if (r === 'TRENDING') {
      const dir  = rb.trendDir ?? 'LONG';
      const type = dir === 'LONG' ? 'LONG' : 'SHORT';
      const mode: GridMode = dir === 'LONG' ? 'TRENDING_LONG' : 'TRENDING_SHORT';
      const cfg  = buildConfig(candles, i, atrArr, type);
      if (!cfg) { i++; continue; }
      const regArr = regimeBars.map(b => b?.regime ?? '');
      const sim    = simulateGrid(candles, cfg, i, regArr, ['TRENDING']);
      if (!sim || sim.closeDay <= i) { i++; continue; }
      addEpisode(modes[mode], sim, i, candles);
      i = sim.closeDay + 1;
      continue;
    }

    i++;
  }

  return modes;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

interface SymResult {
  symbol:       string;
  ltPnl:        number;
  ooPnl:        number;
  ooEps:        number;
  isPnl:        number;
  isEps:        number;
  ltEps:        number;
  tier:         string;
  trendLongOos:  number;
  trendShortOos: number;
}

async function main() {
  const label = USE_ATR_SPACING
    ? `sg-20 ATR-spacing K=${ATR_K} (min=${(MIN_SPACING*100).toFixed(1)}%, max=${(MAX_SPACING*100).toFixed(1)}%)`
    : 'sg-20 baseline (spacing=2% fijo)';

  process.stdout.write(`\n${label} — ${UNIVERSE.length} símbolos\n\n`);

  const results: SymResult[] = [];
  let done = 0;

  for (const symbol of UNIVERSE) {
    process.stdout.write(`  ${symbol.padEnd(18)} cargando...`);
    try {
      const candles    = await fetchCandles(symbol, '1d', FROM, TO, false as any);
      const regimeBars = calcRegime(candles);
      const modes      = runSymbol(candles, regimeBars);

      // Tier clasificado solo por NEUTRAL, igual que sg-19
      const ltPnl = modes.NEUTRAL.isPnl + modes.NEUTRAL.ooPnl;
      const ooPnl = modes.NEUTRAL.ooPnl;
      const ooEps = modes.NEUTRAL.ooEps;
      const isPnl = modes.NEUTRAL.isPnl;
      const isEps = modes.NEUTRAL.isEps;
      const ltEps = isEps + ooEps;

      const tier  = ltPnl >= TIER1_LT && ooPnl >= TIER1_OOS ? 'TIER1'
                  : ltPnl >= TIER2_LT && ooPnl >= TIER2_OOS ? 'TIER2'
                  : ltPnl >= 200      && ooPnl >= 100        ? 'TIER3'
                  : 'EXCLUIR';

      const trendLongOos  = modes.TRENDING_LONG.ooPnl;
      const trendShortOos = modes.TRENDING_SHORT.ooPnl;

      results.push({ symbol, ltPnl, ooPnl, ooEps, isPnl, isEps, ltEps, tier, trendLongOos, trendShortOos });
      process.stdout.write(`\r  ${symbol.padEnd(18)} ${tier.padEnd(8)} N.lifetime=$${Math.round(ltPnl)}\n`);
    } catch (e) {
      process.stdout.write(`\r  ${symbol.padEnd(18)} ERROR: ${(e as Error).message}\n`);
      results.push({ symbol, ltPnl: 0, ooPnl: 0, ooEps: 0, isPnl: 0, isEps: 0, ltEps: 0, tier: 'ERROR', trendLongOos: 0, trendShortOos: 0 });
    }
    done++;
  }

  // ─── Tabla resumen ──────────────────────────────────────────────────────────

  const t1 = results.filter(r => r.tier === 'TIER1');
  const t2 = results.filter(r => r.tier === 'TIER2');
  const t3 = results.filter(r => r.tier === 'TIER3');
  const ex = results.filter(r => r.tier === 'EXCLUIR' || r.tier === 'ERROR');

  const sortDesc = (arr: SymResult[]) => arr.sort((a, b) => b.ltPnl - a.ltPnl);

  const printRow = (r: SymResult) =>
    ` ${r.symbol.padEnd(18)}  $${Math.round(r.ltPnl).toString().padStart(6)}  ` +
    `${(r.isEps + r.ooEps).toString().padStart(4)}  $${Math.round(r.isPnl).toString().padStart(6)}  ` +
    `$${Math.round(r.ooPnl).toString().padStart(6)}  ${r.ooEps.toString().padStart(4)}` +
    `  $${Math.round(r.ooPnl / Math.max(r.ooEps, 1)).toString().padStart(5)}`;

  const header = ' Símbolo              LT PnL  LT eps   IS PnL   OOS PnL  OOS eps  OOS$/ep';
  const bar    = '═'.repeat(header.length + 2);

  console.log(`\n${bar}`);
  console.log(` TIER 1 (${t1.length} símbolos) — LT≥$${TIER1_LT} AND OOS≥$${TIER1_OOS}`);
  console.log(bar);
  console.log(header);
  console.log('─'.repeat(header.length + 2));
  for (const r of sortDesc(t1)) console.log(printRow(r));

  console.log(`\n${bar}`);
  console.log(` TIER 2 (${t2.length} símbolos) — LT≥$${TIER2_LT} AND OOS≥$${TIER2_OOS}`);
  console.log(bar);
  for (const r of sortDesc(t2)) console.log(printRow(r));

  console.log(`\n${bar}`);
  console.log(` TIER 3 (${t3.length}) y EXCLUIR (${ex.length})`);
  console.log('─'.repeat(header.length + 2));
  for (const r of [...sortDesc(t3), ...sortDesc(ex)]) {
    const tag = r.tier === 'TIER3' ? 'TIER3  ' : 'EXCLUIR';
    console.log(` ${r.symbol.padEnd(18)} ${tag}  LT=$${Math.round(r.ltPnl).toString().padStart(7)}  OOS=$${Math.round(r.ooPnl).toString().padStart(7)}  OOS_eps=${r.ooEps}`);
  }

  console.log(`\n Total analizados: ${results.length} | T1: ${t1.length} | T2: ${t2.length} | T3: ${t3.length} | Excluir: ${ex.length}`);

  // Resumen por tier: PnL total OOS (NEUTRAL)
  const sumOos = (arr: SymResult[]) => arr.reduce((s, r) => s + r.ooPnl, 0);
  console.log(`\n OOS PnL NEUTRAL →  T1: $${Math.round(sumOos(t1))} | T2: $${Math.round(sumOos(t2))} | T3: $${Math.round(sumOos(t3))}`);
  console.log(` OOS PnL T1+T2   →  $${Math.round(sumOos(t1) + sumOos(t2))} sobre ${t1.length + t2.length} símbolos`);
  console.log(` OOS PnL TRENDING_LONG  → $${Math.round(results.reduce((s,r) => s + r.trendLongOos, 0))}`);
  console.log(` OOS PnL TRENDING_SHORT → $${Math.round(results.reduce((s,r) => s + r.trendShortOos, 0))}`);
  console.log(` OOS PnL TRENDING TOTAL → $${Math.round(results.reduce((s,r) => s + r.trendLongOos + r.trendShortOos, 0))}`);
  console.log(` OOS PnL GRAND TOTAL    → $${Math.round(results.reduce((s,r) => s + r.ooPnl + r.trendLongOos + r.trendShortOos, 0))}\n`);
}

main().catch(console.error);
