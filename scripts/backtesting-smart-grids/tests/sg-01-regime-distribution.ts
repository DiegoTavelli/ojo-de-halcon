/**
 * SG-01: Distribución de régimen en velas DIARIAS
 *
 * Pregunta: ¿cuánto tiempo pasa cada símbolo en cada régimen?
 *           ¿cuánto duran los episodios de TRENDING, LATERAL, etc.?
 *
 * Esto es la base para entender qué estrategia tiene más impacto.
 * Si TRENDING es el 50% del tiempo, esa estrategia tiene que funcionar.
 * Si LATERAL es el 4%, es marginal aunque sea perfecta.
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-01-regime-distribution.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { calcRegime, regimeDistribution, segmentEpisodes } from '../framework/engine/regime';

const SYMBOLS = ['SOLUSDT', 'ADAUSDT', 'LINKUSDT', 'ETHUSDT', 'BTCUSDT', 'AVAXUSDT'];
const FROM    = new Date('2023-01-01').getTime();
const TO      = Date.now();

async function main() {
  console.log('╔═══════════════════════════════════════════════════════════════╗');
  console.log('║  SG-01: Distribución de régimen — velas DIARIAS 2023→hoy      ║');
  console.log('╚═══════════════════════════════════════════════════════════════╝\n');

  for (const symbol of SYMBOLS) {
    const candles = await fetchCandles(symbol, '1d', FROM, TO);
    if (candles.length < 100) { console.log(`⚠️  ${symbol}: insuficientes velas`); continue; }

    const regimeBars = calcRegime(candles);
    const dist       = regimeDistribution(regimeBars);
    const episodes   = segmentEpisodes(regimeBars);

    // Distribución general
    console.log(`\n${'─'.repeat(58)}`);
    console.log(` ${symbol}  —  ${candles.length} días (${(candles.length / 365).toFixed(1)} años)`);
    console.log(`${'─'.repeat(58)}`);

    const order: string[] = ['TRENDING', 'GRIS_NOISY', 'GRIS_CLEAN', 'LATERAL', 'NO_GRID'];
    for (const r of order) {
      const d = dist[r as keyof typeof dist];
      if (!d) continue;
      const bar = '█'.repeat(Math.round(d.pct / 3));
      console.log(` ${r.padEnd(12)}  ${d.n.toString().padStart(4)}d  ${d.pct.toFixed(1).padStart(5)}%  ${bar}`);
    }

    // Duración de episodios
    const episodeStats: Record<string, number[]> = {};
    for (const ep of episodes) {
      if (!episodeStats[ep.regime]) episodeStats[ep.regime] = [];
      episodeStats[ep.regime].push(ep.days);
    }

    console.log(`\n  Duración promedio de episodios:`);
    for (const r of order) {
      const arr = episodeStats[r];
      if (!arr || arr.length === 0) continue;
      const avg = arr.reduce((s, v) => s + v, 0) / arr.length;
      const max = Math.max(...arr);
      const med = arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)];
      console.log(`   ${r.padEnd(12)} n=${arr.length.toString().padStart(3)} eps | avg=${avg.toFixed(1).padStart(5)}d | med=${med.toString().padStart(3)}d | max=${max.toString().padStart(3)}d`);
    }

    // Episodios TRENDING largos (>20 días) — los más relevantes para el grid
    const longTrending = episodes.filter((e) => e.regime === 'TRENDING' && e.days > 20);
    if (longTrending.length > 0) {
      console.log(`\n  Episodios TRENDING > 20 días:`);
      for (const ep of longTrending.slice(0, 5)) {
        const startDate = new Date(candles[ep.startIdx].ts).toISOString().slice(0, 10);
        const endDate   = new Date(candles[ep.endIdx].ts).toISOString().slice(0, 10);
        console.log(`   ${startDate} → ${endDate}  (${ep.days}d)  Dir: ${ep.trendDir ?? '?'}`);
      }
    }
  }

  console.log('\n✅ SG-01 completado.');
}

main().catch(console.error);
