import { fetchCandles } from '../framework/data/fetcher';
import { calcWilderRsi } from '../framework/indicators/index';

async function main() {
  const FROM = new Date('2026-06-05T00:00:00Z').getTime();
  const TO   = new Date('2026-06-10T00:00:00Z').getTime();

  const bars1h  = await fetchCandles('ETHUSDT', '1h',  FROM, TO, false);
  const bars15m = await fetchCandles('ETHUSDT', '15m', FROM, TO, false);

  const closes1h    = bars1h.map(b => b.c);
  const rsi1hReal   = calcWilderRsi(closes1h);

  const closes15m = bars15m.map(b => b.c);
  const closes1hFrom15m: number[] = [];
  const idx1hFrom15m: number[]    = [];
  for (let i = 3; i < closes15m.length; i += 4) {
    closes1hFrom15m.push(closes15m[i]);
    idx1hFrom15m.push(i);
  }
  const rsi1hCalc = calcWilderRsi(closes1hFrom15m);

  console.log('\nValidación: RSI 1h real (Binance) vs RSI 1h calculado desde 15m');
  console.log('ETH | 2026-06-05 → 2026-06-10\n');
  console.log('Timestamp UTC            RSI_Real  RSI_Calc   Diff');
  console.log('─'.repeat(55));

  let maxDiff = 0, sumDiff = 0, count = 0;

  for (let k = 0; k < Math.min(rsi1hCalc.length, rsi1hReal.length); k++) {
    if (isNaN(rsi1hCalc[k]) || isNaN(rsi1hReal[k])) continue;

    const diff = Math.abs(rsi1hCalc[k] - rsi1hReal[k]);
    maxDiff = Math.max(maxDiff, diff);
    sumDiff += diff;
    count++;

    if (k < rsi1hCalc.length - 55) continue; // solo últimas 55 velas
    const ts   = bars1h[k].ts;
    const date = new Date(ts).toISOString().replace('T',' ').slice(0,16);
    const mark = diff > 0.3 ? ' ⚠' : '';
    console.log(`${date}  ${rsi1hReal[k].toFixed(2).padStart(8)}  ${rsi1hCalc[k].toFixed(2).padStart(8)}  ${diff.toFixed(3).padStart(6)}${mark}`);
  }

  console.log('─'.repeat(55));
  console.log(`\nDiff máxima:   ${maxDiff.toFixed(4)}`);
  console.log(`Diff promedio: ${(sumDiff/count).toFixed(4)}`);
  console.log(`Velas comparadas: ${count}`);

  if (maxDiff < 0.01) {
    console.log('\n✓ IDÉNTICO — el cálculo desde 15m reproduce el RSI 1h exactamente');
  } else {
    console.log('\n⚠ HAY DIFERENCIAS — revisar offset del muestreo');
  }
}

main().catch(console.error);
