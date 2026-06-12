import { fetchCandles } from '../framework/data/fetcher';
import { calcWilderRsi } from '../framework/indicators/index';

async function main() {
  const FROM = new Date('2026-06-07T00:00:00Z').getTime();
  const TO   = new Date('2026-06-09T06:00:00Z').getTime();

  const bars15m = await fetchCandles('ETHUSDT', '15m', FROM, TO, false);
  const closes  = bars15m.map(b => b.c);
  const rsi15m  = calcWilderRsi(closes);

  // RSI 1h desde 15m
  const closes1hSeq: number[] = [];
  const idx1h: number[]       = [];
  for (let i = 3; i < closes.length; i += 4) {
    closes1hSeq.push(closes[i]);
    idx1h.push(i);
  }
  const rsi1hSeq = calcWilderRsi(closes1hSeq);
  const rsi1hMap = new Map<number, number>();
  for (let k = 0; k < idx1h.length; k++) rsi1hMap.set(idx1h[k], rsi1hSeq[k]);

  // Mostrar desde las 18:00 del 8 hasta el fin
  const cutTs = new Date('2026-06-08T18:00:00Z').getTime();

  console.log('\nETH — RSI 15m y RSI 1h (cierre de hora) | Jun 8 18:00 → Jun 9 06:00\n');
  console.log('Timestamp UTC       Precio    RSI_15m   RSI_1h(si cierra hora)');
  console.log('─'.repeat(65));

  for (let i = 0; i < bars15m.length; i++) {
    const b = bars15m[i];
    if (b.ts < cutTs) continue;

    const date  = new Date(b.ts).toISOString().replace('T',' ').slice(0,16);
    const r15   = isNaN(rsi15m[i]) ? '   —  ' : rsi15m[i].toFixed(2).padStart(7);
    const r1h   = rsi1hMap.has(i) ? rsi1hMap.get(i)!.toFixed(2).padStart(7) : '      ';
    const mark  = rsi1hMap.has(i) ? ' ← 1h CLOSE' : '';
    console.log(`${date}  ${b.c.toFixed(2).padStart(9)}  ${r15}   ${r1h}${mark}`);
  }
}

main().catch(console.error);
