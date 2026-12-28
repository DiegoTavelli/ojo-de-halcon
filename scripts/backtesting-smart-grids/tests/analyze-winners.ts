/**
 * analyze-winners.ts
 * Analiza ATR, levels, halfRange y Neutral% de los T1+T2 vs una muestra de perdedores.
 * Objetivo: entender qué estructura tienen los ganadores del modelo sg-19 corregido.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { calcAtr }      from '../framework/indicators/index';
import { calcRegime }   from '../framework/engine/regime';

const WINNERS_T1 = ['STEEMUSDT'];
const WINNERS_T2 = [
  'COTIUSDT','1000XECUSDT','C98USDT','ICXUSDT','SNXUSDT',
  'TLMUSDT','POWRUSDT','GASUSDT','ACEUSDT','SANDUSDT',
  'XTZUSDT','ENJUSDT','1INCHUSDT','ILVUSDT','KAVAUSDT',
  'TIAUSDT','ANKRUSDT','WOOUSDT','EGLDUSDT',
];
const LOSERS = [
  'DASHUSDT','ALICEUSDT','GTCUSDT','XMRUSDT','ATOMUSDT',
  'SOLUSDT','ETHUSDT','LINKUSDT','ADAUSDT','RUNEUSDT',
];

const SPACING_PCT = 0.020;
const ATR_MULT    = 5;
const WEL         = 0.80;
const FROM        = new Date('2020-01-01').getTime();

async function analyzeSymbol(symbol: string, tier: string) {
  const candles = await fetchCandles(symbol, '1d', FROM, Date.now(), false);
  const atrArr  = calcAtr(candles, 14);
  const regimes = calcRegime(candles);

  const atrPcts: number[] = [];
  const levelCounts: number[] = [];
  let neutralDays = 0;

  for (let i = 50; i < candles.length; i++) {
    const price = candles[i].c;
    const atr   = atrArr[i];
    if (isNaN(atr) || price <= 0) continue;

    const atrPct    = atr / price;
    const halfRange = atrPct * ATR_MULT * WEL / 2;
    const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));

    atrPcts.push(atrPct);
    levelCounts.push(levels);

    const r = regimes[i]?.regime;
    if (r === 'LATERAL' || r === 'GRIS_CLEAN' || r === 'GRIS_NOISY') neutralDays++;
  }

  atrPcts.sort((a, b) => a - b);
  const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const pct = (arr: number[], p: number) => arr[Math.floor(arr.length * p)] ?? arr[0];

  const avgAtr     = avg(atrPcts);
  const medAtr     = pct(atrPcts, 0.5);
  const p10Atr     = pct(atrPcts, 0.10);
  const p90Atr     = pct(atrPcts, 0.90);
  const avgLevels  = avg(levelCounts);
  const avgHalf    = avgAtr * ATR_MULT * WEL / 2;
  // Ratio: cuántas veces cubre el halfRange al ATR diario promedio
  // Alto = grid cubre muchos días de volatilidad = pocas llegadas a límites
  const coverRatio = avgHalf / avgAtr;
  const neutralPct = neutralDays / atrPcts.length;

  console.log(
    symbol.padEnd(16) +
    tier.padEnd(6) +
    (avgAtr  * 100).toFixed(2).padStart(6) + '%  ' +
    (medAtr  * 100).toFixed(2).padStart(6) + '%  ' +
    (p10Atr  * 100).toFixed(2).padStart(6) + '%  ' +
    (p90Atr  * 100).toFixed(2).padStart(6) + '%  ' +
    avgLevels.toFixed(1).padStart(6) + '  ' +
    (avgHalf * 100).toFixed(1).padStart(6) + '%  ' +
    coverRatio.toFixed(1).padStart(5) + 'x  ' +
    (neutralPct * 100).toFixed(0).padStart(4) + '%'
  );
}

async function main() {
  console.log('\n=== ANÁLISIS ESTRUCTURAL: T1+T2 vs PERDEDORES (sg-19 modelo corregido) ===\n');
  console.log(
    'Símbolo'.padEnd(16) + 'Tier'.padEnd(6) +
    'ATR%avg  ATR%med  ATR%p10  ATR%p90  Levels  Half%  Cover  Neut%'
  );
  console.log('─'.repeat(100));

  console.log('── TIER 1 ──────────────────────────────────────────────────────────────────────────────────────');
  for (const s of WINNERS_T1) await analyzeSymbol(s, 'T1').catch(e => console.log(`${s} ERROR: ${e.message}`));

  console.log('── TIER 2 ──────────────────────────────────────────────────────────────────────────────────────');
  for (const s of WINNERS_T2) await analyzeSymbol(s, 'T2').catch(e => console.log(`${s} ERROR: ${e.message}`));

  console.log('── EXCLUIDOS (muestra) ─────────────────────────────────────────────────────────────────────────');
  for (const s of LOSERS) await analyzeSymbol(s, 'EXCL').catch(e => console.log(`${s} ERROR: ${e.message}`));

  console.log('\n');
  console.log('ATR%avg:  volatilidad diaria promedio del activo');
  console.log('ATR%p10:  volatilidad en días tranquilos');
  console.log('ATR%p90:  volatilidad en días violentos (picos)');
  console.log('Levels:   niveles generados con ATR_MULT=5, spacing=2%');
  console.log('Half%:    cobertura de un lado del grid = ATR*5*0.8/2');
  console.log('Cover:    halfRange / ATR_diario — alto = grid aguanta más días sin tocar límites');
  console.log('Neut%:    % del tiempo en régimen neutral (LATERAL/GRIS)');
}

main().catch(console.error);
