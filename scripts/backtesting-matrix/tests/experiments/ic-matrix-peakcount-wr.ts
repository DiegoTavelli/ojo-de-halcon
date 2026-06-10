import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';

const SYMBOLS = 'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'.split(',');
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

async function main() {
  const byPeak: Record<number, { n: number; wins: number }> = {};
  for (let i = 0; i <= 6; i++) byPeak[i] = { n: 0, wins: 0 };

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);
    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);
    const result  = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL, scoreMin: 4, captureFeatures: true,
    });
    for (const t of result.resolved) {
      if (!t.features) continue;
      const pk = Math.min(t.features.peakCount ?? 0, 6);
      byPeak[pk].n++;
      if (t.result === 'TP') byPeak[pk].wins++;
    }
    console.log('ok');
  }

  console.log('\n  peakCount    N      WR%     nota');
  console.log('  ──────────────────────────────────────');
  for (let i = 0; i <= 6; i++) {
    const b  = byPeak[i];
    const wr = b.n ? (b.wins / b.n * 100).toFixed(1) + '%' : '  —  ';
    const nota = i === 0 ? '(primer pico, sin historia)' : i <= 2 ? '(historia corta)' : '(historia larga — posible stale)';
    console.log(`  ${i}           ${String(b.n).padStart(5)}  ${wr.padStart(6)}  ${nota}`);
  }
  console.log('\n  Conclusión:');
  console.log('  Si WR cae con peakCount alto → lookback 20 captura picos stale del régimen anterior');
  console.log('  Si WR es estable → el lookback actual está bien');
}

main().catch(e => { console.error(e.message); process.exit(1); });
