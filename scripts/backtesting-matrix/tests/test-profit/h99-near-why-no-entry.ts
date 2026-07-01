import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';

const SYMBOL = 'NEARUSDT';
const TO = Date.now();
const FROM = TO - 7 * 24 * 3600 * 1000; // últimos 7 días

function fmtTs(ts: number) { return new Date(ts).toISOString().replace('T',' ').slice(0,19)+'Z'; }

async function main() {
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM - 30*24*3600*1000, TO, true),
    fetchCandles(SYMBOL, '1h', FROM - 10*24*3600*1000, TO, true),
    fetchCandles(SYMBOL, '15m', FROM - 3*24*3600*1000, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h, map4h);
  const sigs = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO });
  console.log(`Señales (M1A+CIMA) detectadas en NEARUSDT, últimos 7 días: ${sigs.length}`);
  for (const s of sigs) {
    console.log(`  ${fmtTs(s.m1Bar.ts)} dir=${s.dir} mech=${s.mechanism} anchorFired=${s.anchorFired} rsi=${s.m1Rsi.toFixed(1)} obDist=${s.obDistPct?.toFixed(3)} h3Ok=${s.h3Ok} fgOk=${s.fgOk} c0Ok=${s.c0Ok}`);
  }

  // Mostrar contexto 1h/4h alrededor de la caída visible en el chart (precio cae de ~1.86 a ~1.74)
  console.log('\nVelas 15m con precio entre 1.85 y 1.74 (la baja visible en el chart):');
  for (const c of c15m) {
    if (c.ts < FROM) continue;
    if (c.h >= 1.84 && c.l <= 1.80) {
      console.log(`  ${fmtTs(c.ts)} O=${c.o} H=${c.h} L=${c.l} C=${c.c}`);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
