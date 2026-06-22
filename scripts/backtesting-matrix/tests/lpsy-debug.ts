import { fetchCandles }                          from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../framework/indicators/index';
import { calcSmc }                               from '../framework/engine/smc-engine';
import { lookup4h, lookup1h }                    from '../framework/data/context-builder';

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

async function main() {
  const bars15m = await fetchCandles('SOLUSDT', '15m', FROM - 8 * 3600_000, TO, false);
  const bars4h  = await fetchCandles('SOLUSDT', '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles('SOLUSDT', '1h',  FROM - CTX, TO, false);
  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);
  const rsi15m  = calcWilderRsi(bars15m.map(b => b.c));

  let found = 0, total = 0, c0Fail = 0, h3Fail = 0, fgFail = 0;

  for (let i = 35; i < bars15m.length - 1; i++) {
    const r = rsi15m[i];
    if (isNaN(r) || r < 35 || r >= 60) continue;
    if (r <= rsi15m[i - 1] || r <= rsi15m[i + 1]) continue;
    if (bars15m[i].ts < FROM) continue;
    total++;

    const ts    = bars15m[i].ts;
    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const c0Ok = ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL';
    const h3Ok = hourIn4hWindow(ts) < 3;
    const fgOk = freshGateOk(ts, map1h, 'SHORT');

    if (!c0Ok) { c0Fail++; continue; }
    if (!h3Ok) { h3Fail++; continue; }
    if (!fgOk) { fgFail++; continue; }

    // SMC con más historia (500 velas = 125h en 15m)
    const slice15m = bars15m.slice(Math.max(0, i - 500), i + 1).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    const smc15 = calcSmc(slice15m, 50, 5);

    // SMC en 1h
    const slice1h = bars1h.filter(b => b.ts <= ts).slice(-300).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    const smc1h = calcSmc(slice1h, 50, 5);

    const price = bars15m[i].c;

    const bearish15Internal = smc15.internalOrderBlocks.filter(ob => ob.bias === 'BEARISH' && ob.distPct <= 0);
    const bearish15Swing    = smc15.swingOrderBlocks.filter(ob => ob.bias === 'BEARISH' && ob.distPct <= 0);
    const bearish1hInternal = smc1h.internalOrderBlocks.filter(ob => ob.bias === 'BEARISH' && ob.distPct <= 0);
    const bearish1hSwing    = smc1h.swingOrderBlocks.filter(ob => ob.bias === 'BEARISH' && ob.distPct <= 0);

    console.log(`\n--- idx=${i} @ ${new Date(ts).toISOString()}  RSI=${r.toFixed(1)}  price=${price.toFixed(3)}  S1=${ctx4h.s1}`);
    console.log(`  15m OBs bearish above: internal=${bearish15Internal.length} swing=${bearish15Swing.length}`);
    if (bearish15Internal.length > 0) {
      bearish15Internal.slice(0,3).forEach(ob => {
        console.log(`    INT BEAR H=${ob.high.toFixed(3)} L=${ob.low.toFixed(3)} distPct=${(ob.distPct*100).toFixed(2)}% (@5%: ${Math.abs(ob.distPct)<=0.05})`);
      });
    }
    console.log(`  1h OBs bearish above: internal=${bearish1hInternal.length} swing=${bearish1hSwing.length}`);
    if (bearish1hInternal.length > 0) {
      bearish1hInternal.slice(0,3).forEach(ob => {
        console.log(`    INT BEAR H=${ob.high.toFixed(3)} L=${ob.low.toFixed(3)} distPct=${(ob.distPct*100).toFixed(2)}% (@5%: ${Math.abs(ob.distPct)<=0.05})`);
      });
    }

    found++;
    if (found >= 8) break;
  }

  console.log(`\n── Resumen ────────────────────────────────`);
  console.log(`Peaks [35,60) totales:  ${total}`);
  console.log(`Falló c0 (S1≠BEAR/NEU): ${c0Fail}`);
  console.log(`Falló h3 (H3 veto):     ${h3Fail}`);
  console.log(`Falló fg (FreshGate):   ${fgFail}`);
  console.log(`Pasaron todos:          ${found + (total - c0Fail - h3Fail - fgFail - found)}`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
