import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { calcWilderRsi } from '../../framework/indicators';

const SYMBOL = 'NEARUSDT';
const TO = Date.now();
const FROM = TO - 2*24*3600*1000;
function fmtTs(ts:number){return new Date(ts).toISOString().replace('T',' ').slice(0,19)+'Z';}

async function main(){
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', TO-40*24*3600*1000, TO, false),
    fetchCandles(SYMBOL, '1h', TO-12*24*3600*1000, TO, false),
    fetchCandles(SYMBOL, '15m', TO-5*24*3600*1000, TO, false),
  ]);
  console.log('Última vela 15m disponible:', fmtTs(c15m[c15m.length-1].ts), c15m[c15m.length-1]);
  const closes = c15m.map(c=>c.c);
  const rsiArr = calcWilderRsi(closes, 14);
  console.log('\nVelas 15m últimas 48h con RSI:');
  for (let i=0;i<c15m.length;i++){
    if (c15m[i].ts < FROM) continue;
    console.log(`  ${fmtTs(c15m[i].ts)} O=${c15m[i].o} H=${c15m[i].h} L=${c15m[i].l} C=${c15m[i].c} RSI=${rsiArr[i]?.toFixed(1)}`);
  }
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h, map4h);
  const sigs = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO });
  console.log(`\nSeñales detectadas en las últimas 48h: ${sigs.length}`);
  for (const s of sigs) console.log(`  ${fmtTs(s.m1Bar.ts)} dir=${s.dir} mech=${s.mechanism} anchorFired=${s.anchorFired} rsi=${s.m1Rsi.toFixed(1)} obDist=${s.obDistPct} h3Ok=${s.h3Ok} fgOk=${s.fgOk} c0Ok=${s.c0Ok}`);
}
main().catch(e=>{console.error(e);process.exit(1);});
