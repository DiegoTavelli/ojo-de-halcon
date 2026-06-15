/**
 * sg-21-leverage-sweep.ts
 *
 * Compara leverage 5x→10x en los 78 símbolos NEUTRAL actuales (sg-20).
 * Stop dinámico con buffer 1.02 (2% sobre liquidación) en todos los casos.
 * Baseline: 5x con buffer 1.10 (producción actual).
 *
 * USO:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-21-leverage-sweep.ts
 */

import { fetchCandles }   from '../framework/data/fetcher';
import { calcRegime }     from '../framework/engine/regime';
import { simulateGrid }   from '../framework/engine/simulator';
import type { GridConfig } from '../framework/engine/simulator';
import { calcAtr }        from '../framework/indicators/index';
import type { Candle }    from '../framework/indicators/index';

// ─── Universo sg-20 (78 símbolos) ────────────────────────────────────────────

const UNIVERSE = [
  'COTIUSDT','STEEMUSDT','C98USDT','XTZUSDT','ICXUSDT','1INCHUSDT',
  'HBARUSDT','ARUSDT','KSMUSDT','CHRUSDT','SNXUSDT','TLMUSDT','SANDUSDT',
  'ENJUSDT','ACEUSDT','GASUSDT','TIAUSDT','NFPUSDT','LDOUSDT','GRTUSDT',
  'ONEUSDT','ANKRUSDT','ILVUSDT','ZRXUSDT','POWRUSDT','YFIUSDT','QNTUSDT',
  'AUCTIONUSDT','CELRUSDT','WAXPUSDT','EDUUSDT','MTLUSDT','ARKUSDT','API3USDT',
  'GMXUSDT','ZILUSDT','GALAUSDT','1000XECUSDT','SPELLUSDT','DODOXUSDT','UNIUSDT',
  'HFTUSDT','ACHUSDT','MAVUSDT','CELOUSDT','DOTUSDT','APTUSDT','ALGOUSDT',
  'ZENUSDT','BEAMXUSDT','KAVAUSDT','VETUSDT','THETAUSDT','IOSTUSDT','1000SATSUSDT',
  'BATUSDT','MINAUSDT','IOTAUSDT','ORDIUSDT','1000PEPEUSDT','ONGUSDT','BSVUSDT',
  'BNTUSDT','RSRUSDT','ASTRUSDT','BLURUSDT','MAGICUSDT','CFXUSDT','TWTUSDT',
  'XLMUSDT','HOTUSDT','FILUSDT','IDUSDT','AXSUSDT','AVAXUSDT','WOOUSDT','1000RATSUSDT',
];

// ─── Config ───────────────────────────────────────────────────────────────────

const ATR_K        = 0.35;
const MIN_SPACING  = 0.015;
const MAX_SPACING  = 0.060;
const ATR_MULT     = 5;
const WEL          = 0.80;
const MIN_ATR_PCT  = 0.015;
const CAPITAL_USD  = 100;   // base para comparar; escala linealmente
const MMR          = 0.004;

const FROM      = new Date('2020-01-01').getTime();
const OOS_START = new Date('2024-01-01').getTime();
const TO        = Date.now();

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const FLOOR_MAX_WAIT  = 5;

// Configuraciones a comparar: [leverage, stopBuffer, label]
const CONFIGS: [number, number, string][] = [
  [5,  1.10, '5x  buf=1.10 (PROD)'],
  [5,  1.02, '5x  buf=1.02'],
  [6,  1.02, '6x  buf=1.02'],
  [7,  1.02, '7x  buf=1.02'],
  [8,  1.02, '8x  buf=1.02'],
  [9,  1.02, '9x  buf=1.02'],
  [10, 1.02, '10x buf=1.02'],
];

// ─── Tipos resultado ──────────────────────────────────────────────────────────

interface SymResult {
  symbol:       string;
  ltPnl:        number;
  oosPnl:       number;
  episodes:     number;
  dynStops:     number;
  avgDays:      number;
}

interface SweepResult {
  label:        string;
  leverage:     number;
  stopBuffer:   number;
  symbols:      SymResult[];
  totalLT:      number;
  totalOOS:     number;
  dynStopPct:   number;
  avgEpLen:     number;
}

// ─── Helpers indicadores ──────────────────────────────────────────────────────

function calcFundingPerDay(leverage: number): number {
  // Funding típico cripto: 0.01% cada 8h = 0.03%/día sobre notional
  return 0.0003 * leverage;
}

// ─── Motor de simulación para un símbolo ─────────────────────────────────────

async function runSymbol(
  symbol: string,
  candles: Candle[],
  leverage: number,
  stopBuffer: number,
): Promise<SymResult> {
  const regimeBars = calcRegime(candles);
  const regimeArr  = regimeBars.map(r => r.regime);
  const atrArr     = calcAtr(candles, 14);

  let ltPnl = 0, oosPnl = 0, episodes = 0, dynStops = 0;
  const epLengths: number[] = [];

  let i = 50; // warmup
  let waitingSince: number | null = null;

  while (i < candles.length) {
    const regime = regimeArr[i];

    // Gestión de wait (FLOOR_MAX_WAIT días)
    if (waitingSince !== null) {
      const waited = i - waitingSince;
      const backToNeutral = NEUTRAL_REGIMES.includes(regime);
      const timeout = waited >= FLOOR_MAX_WAIT;
      if (!backToNeutral && !timeout) { i++; continue; }
      waitingSince = null;
    }

    if (!NEUTRAL_REGIMES.includes(regime)) { i++; continue; }

    const atr = atrArr[i];
    const price = candles[i].c;
    if (!atr || isNaN(atr)) { i++; continue; }
    const atrPct = atr / price;
    if (atrPct < MIN_ATR_PCT) { i++; continue; }

    const spacingPct  = Math.min(MAX_SPACING, Math.max(MIN_SPACING, atrPct * ATR_K));
    const halfRange   = (atr * ATR_MULT * 0.8) / 2;
    const numLevels   = Math.max(2, Math.floor(halfRange / price / spacingPct));

    const cfg: GridConfig = {
      type:             'NEUTRAL',
      centerPrice:      price,
      upperLimit:       price + halfRange,
      lowerLimit:       price - halfRange,
      spacingPct,
      levels:           numLevels,
      capitalUSD:       CAPITAL_USD,
      leverage,
      wel:              WEL,
      fundingPerDay:    calcFundingPerDay(leverage),
      dynamicStop:      true,
      dynamicStopBuffer: stopBuffer,
      mmr:              MMR,
    };

    const result = simulateGrid(candles, cfg, i, regimeArr, NEUTRAL_REGIMES);
    episodes++;
    epLengths.push(result.daysActive);

    const isOos = candles[i].ts >= OOS_START;
    const pnlScaled = result.totalPnl; // $100 base

    if (isOos) oosPnl += pnlScaled;
    ltPnl += pnlScaled;

    if (result.closeReason === 'DYNAMIC_STOP') dynStops++;

    // Después del episodio: si NO fue régimen, esperar
    if (result.closeReason === 'REGIME_EXIT') {
      waitingSince = result.closeDay;
    }

    i = result.closeDay + 1;
  }

  return {
    symbol,
    ltPnl,
    oosPnl,
    episodes,
    dynStops,
    avgDays: epLengths.length > 0 ? epLengths.reduce((a,b) => a+b,0)/epLengths.length : 0,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nCargando velas...');

  // Precarga velas (una sola vez para todos los configs)
  const candleMap = new Map<string, Candle[]>();
  for (const sym of UNIVERSE) {
    try {
      const c = await fetchCandles(sym, '1d', FROM, TO, false as any);
      if (c.length >= 100) candleMap.set(sym, c);
    } catch { /* skip */ }
    process.stdout.write('.');
  }
  console.log(`\n${candleMap.size}/${UNIVERSE.length} símbolos cargados\n`);

  const sweepResults: SweepResult[] = [];

  for (const [leverage, stopBuffer, label] of CONFIGS) {
    process.stdout.write(`Corriendo ${label}...`);
    const symbols: SymResult[] = [];

    for (const [sym, candles] of candleMap) {
      const r = await runSymbol(sym, candles, leverage, stopBuffer);
      symbols.push(r);
    }

    const totalLT  = symbols.reduce((s,r) => s + r.ltPnl,  0);
    const totalOOS = symbols.reduce((s,r) => s + r.oosPnl, 0);
    const totalEp  = symbols.reduce((s,r) => s + r.episodes, 0);
    const totalDS  = symbols.reduce((s,r) => s + r.dynStops, 0);
    const avgLen   = symbols.reduce((s,r) => s + r.avgDays * r.episodes, 0) / Math.max(1, totalEp);

    sweepResults.push({ label, leverage, stopBuffer, symbols, totalLT, totalOOS, dynStopPct: totalDS/Math.max(1,totalEp)*100, avgEpLen: avgLen });
    console.log(` LT $${totalLT.toFixed(0)} | OOS $${totalOOS.toFixed(0)}`);
  }

  // ─── Tabla resumen ────────────────────────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' LEVERAGE SWEEP — 78 símbolos NEUTRAL (capital base $100/símbolo)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(`${'Config'.padEnd(22)} ${'LT PnL'.padStart(10)} ${'OOS PnL'.padStart(10)} ${'DynStop%'.padStart(10)} ${'Avg días ep'.padStart(12)}`);
  console.log('─'.repeat(70));

  for (const r of sweepResults) {
    const dynStopStr = r.dynStopPct.toFixed(1) + '%';
    const oosStr     = '$' + r.totalOOS.toFixed(0);
    const ltStr      = '$' + r.totalLT.toFixed(0);
    const daysStr    = r.avgEpLen.toFixed(1) + 'd';
    console.log(`${r.label.padEnd(22)} ${ltStr.padStart(10)} ${oosStr.padStart(10)} ${dynStopStr.padStart(10)} ${daysStr.padStart(12)}`);
  }

  // ─── Top símbolos por leverage ────────────────────────────────────────────

  console.log('\n── Top 10 OOS por config ────────────────────────────────────────────');
  for (const r of sweepResults) {
    const top = [...r.symbols].sort((a,b) => b.oosPnl - a.oosPnl).slice(0,10);
    console.log(`\n${r.label}:`);
    console.log(top.map(s => `  ${s.symbol.padEnd(18)} OOS $${s.oosPnl.toFixed(0).padStart(7)}  LT $${s.ltPnl.toFixed(0).padStart(7)}  stops=${s.dynStops}/${s.episodes}`).join('\n'));
  }

  // ─── Símbolos que empeoran con más leverage ───────────────────────────────
  const base  = sweepResults[0]; // 5x buf=1.10
  const lev10 = sweepResults[sweepResults.length - 1]; // 10x buf=1.02

  const degraded = lev10.symbols
    .map(r10 => {
      const r5 = base.symbols.find(s => s.symbol === r10.symbol)!;
      return { symbol: r10.symbol, delta: r10.oosPnl - r5.oosPnl };
    })
    .filter(d => d.delta < -50)
    .sort((a,b) => a.delta - b.delta);

  if (degraded.length > 0) {
    console.log(`\n── Símbolos que degradan >$50 OOS con 10x vs prod (${degraded.length}) ──`);
    console.log(degraded.map(d => `  ${d.symbol.padEnd(18)} delta OOS $${d.delta.toFixed(0)}`).join('\n'));
  }

  console.log('\n══════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
