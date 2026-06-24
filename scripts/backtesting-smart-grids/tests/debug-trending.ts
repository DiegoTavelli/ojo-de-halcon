/**
 * debug-trending.ts — verifica episodios TRENDING_SHORT baseline vs K=0.35
 * Para entender por qué TRENDING_SHORT explota con ATR spacing.
 */

import { fetchCandles }   from '../framework/data/fetcher';
import { calcRegime }     from '../framework/engine/regime';
import { simulateGrid }   from '../framework/engine/simulator';
import type { GridConfig } from '../framework/engine/simulator';
import { calcAtr }        from '../framework/indicators/index';
import type { Candle }    from '../framework/indicators/index';
import type { RegimeBar } from '../framework/engine/regime';

const ATR_MULT   = 5;  const LEVERAGE = 5;  const WEL = 0.80;
const MIN_ATR    = 0.015;  const CAPITAL  = 100;
const FROM       = new Date('2020-01-01').getTime();
const OOS_START  = new Date('2024-01-01').getTime();
const TO         = Date.now();
// Solo 10 símbolos para debug rápido
const SAMPLE = ['SOLUSDT','ETHUSDT','LINKUSDT','ADAUSDT','RUNEUSDT','BTCUSDT','BNBUSDT','AVAXUSDT','ATOMUSDT','DOTUSDT'];

function buildCfg(candles: Candle[], i: number, atrArr: number[], type: 'LONG'|'SHORT', K: number): GridConfig | null {
  const atr = atrArr[i]; const price = candles[i].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct  = atr / price;
  const spacing = K === 0 ? 0.02 : Math.min(0.06, Math.max(0.015, atrPct * K));
  const half    = atrPct * ATR_MULT * WEL / 2;
  const levels  = Math.max(2, Math.floor(half / spacing));
  return { type, centerPrice: price, upperLimit: price*(1+half*2), lowerLimit: price*(1-half*2),
           spacingPct: spacing, levels, capitalUSD: CAPITAL, leverage: LEVERAGE, wel: WEL, fundingPerDay: 0 };
}

async function analyzeShort(symbol: string, K: number) {
  const candles  = await fetchCandles(symbol, '1d', FROM, TO, false as any);
  const regimes  = calcRegime(candles);
  const atrArr   = calcAtr(candles, 14);
  const regArr   = regimes.map(r => r?.regime ?? '');

  let eps = 0, rtPnl = 0, invPnl = 0, oosRtPnl = 0, oosInvPnl = 0;

  let i = 50;
  while (i < candles.length - 3) {
    const rb = regimes[i];
    if (!rb || rb.regime !== 'TRENDING' || rb.trendDir !== 'SHORT') { i++; continue; }
    const atrPct = atrArr[i] / candles[i].c;
    if (isNaN(atrPct) || atrPct < MIN_ATR) { i++; continue; }
    const cfg = buildCfg(candles, i, atrArr, 'SHORT', K);
    if (!cfg) { i++; continue; }
    const sim = simulateGrid(candles, cfg, i, regArr, ['TRENDING']);
    if (!sim || sim.closeDay <= i) { i++; continue; }
    const isOos = candles[i].ts >= OOS_START;
    eps++;
    const rtSum = sim.roundTrips.reduce((s, r) => s + r.profitUSD, 0);
    rtPnl  += rtSum;
    invPnl += sim.inventoryPnlFinal;
    if (isOos) { oosRtPnl += rtSum; oosInvPnl += sim.inventoryPnlFinal; }
    i = sim.closeDay + 1;
  }

  return { eps, rtPnl, invPnl, total: rtPnl + invPnl, oosRtPnl, oosInvPnl, oosTotal: oosRtPnl + oosInvPnl };
}

async function main() {
  console.log('\n=== DEBUG TRENDING_SHORT: Round-trip PnL vs Inventory PnL ===\n');
  console.log('Símbolo'.padEnd(14) + 'K'.padEnd(6) + 'Eps'.padEnd(6) + 'RT$'.padEnd(10) + 'Inv$'.padEnd(10) + 'Total$'.padEnd(10) + 'OOS-RT$'.padEnd(10) + 'OOS-Inv$');
  console.log('─'.repeat(80));

  for (const sym of SAMPLE) {
    for (const K of [0, 0.35]) {
      try {
        const r = await analyzeShort(sym, K);
        console.log(
          sym.padEnd(14) + String(K).padEnd(6) +
          String(r.eps).padStart(4).padEnd(6) +
          `$${Math.round(r.rtPnl)}`.padStart(8).padEnd(10) +
          `$${Math.round(r.invPnl)}`.padStart(8).padEnd(10) +
          `$${Math.round(r.total)}`.padStart(8).padEnd(10) +
          `$${Math.round(r.oosRtPnl)}`.padStart(8).padEnd(10) +
          `$${Math.round(r.oosInvPnl)}`
        );
      } catch (e) { console.log(`${sym} K=${K} ERROR: ${(e as Error).message}`); }
    }
    console.log('');
  }
}
main().catch(console.error);
