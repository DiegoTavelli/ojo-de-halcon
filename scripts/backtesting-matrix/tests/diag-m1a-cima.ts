import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals, scanCimaSignalsProd } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { detectCimaProd } from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import { calcSmc } from '../framework/engine/smc-engine';
import type { BarContext4h } from '../framework/data/context-builder';

const SYMBOL = 'SOLUSDT';
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO = Date.now();
const CTX = 60 * 86_400_000;
const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;

async function main() {
  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, false);
  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);
  const closes15m = bars15m.map(b => b.c);
  const rsi15m = calcWilderRsi(closes15m);
  const bb15m = calcBB(closes15m);
  const atr4hArr = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatio4h = calcAtrRatio(atr4hArr);
  const bars4hTs = bars4h.map(b => b.ts);
  const s1Arr4h = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL'));

  const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

  let m1aTotal = 0, m1aFinal = 0;
  let breachCount = 0, chochCount = 0, openCount = 0, lupaCount = 0;
  const breachResults: ('TP' | 'SL')[] = [];

  for (const sig of signals) {
    if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;
    m1aTotal++;

    const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const nextBar = bars15m[sig.m1Idx + 1];
    if (nextBar && (sig.dir === 'SHORT' ? nextBar.h >= m1High : nextBar.l <= m1High)) {
      // Simular igual para ver qué WR hubieran tenido
      const simB = simulateTrade(sig, bars15m, {});
      if (simB.result !== 'OPEN') breachResults.push(simB.result as 'TP' | 'SL');
      breachCount++; continue;
    }

    if (sig.m1Idx >= 50) {
      const smcC = bars15m.slice(0, sig.m1Idx + 1).map(b => ({ time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c }));
      const lc = calcSmc(smcC, 50, 5).lastChoch;
      if (lc && lc.time >= sig.ts && (sig.dir === 'SHORT' ? lc.bias === 'BULLISH' : lc.bias === 'BEARISH')) {
        chochCount++; continue;
      }
    }

    const sim = simulateTrade(sig, bars15m, {});
    if (sim.result === 'OPEN') { openCount++; continue; }
    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h, bars4hTs);
    if (!ft) continue;
    const v3 = ft.lupaScoreV3;
    const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
    if (!(hasV3 ? v3 >= (isLow(sig.ctx1h.rsi, sig.dir) ? 5 : 7) : v3 >= 4)) { lupaCount++; continue; }
    m1aFinal++;
  }

  // CIMA
  const m1aIdxSet = new Set(signals.filter(s => s.c0Ok && s.h3Ok && s.fgOk).map(s => s.m1Idx));
  const cimaSignals = scanCimaSignalsProd(bars15m, map4h, map1h, { from: FROM, to: TO });
  let cimaDetected = 0, cimaFinal = 0, cimaBreach = 0, cimaOpen = 0, cimaDropFilter = 0;

  for (const sig of cimaSignals) {
    if (m1aIdxSet.has(sig.m1Idx) || !sig.h3Ok) continue;
    const drop = sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi);
    const cima = detectCimaProd(sig, drop);
    if (!cima || !cima.fires) { cimaDropFilter++; continue; }
    cimaDetected++;

    const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const nb = bars15m[sig.m1Idx + 1];
    if (nb && (sig.dir === 'SHORT' ? nb.h >= m1High : nb.l <= m1High)) { cimaBreach++; continue; }
    if (sig.m1Idx >= 50) {
      const smcC = bars15m.slice(0, sig.m1Idx + 1).map(b => ({ time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c }));
      const lc = calcSmc(smcC, 50, 5).lastChoch;
      if (lc && lc.time >= sig.ts && (sig.dir === 'SHORT' ? lc.bias === 'BULLISH' : lc.bias === 'BEARISH')) { cimaBreach++; continue; }
    }
    const sim = simulateTrade(sig, bars15m, {});
    if (sim.result === 'OPEN') { cimaOpen++; continue; }
    cimaFinal++;
  }

  console.log('\n══════════════════════════════════════════════');
  console.log(` DIAGNÓSTICO ${SYMBOL} — M1A vs CIMA`);
  console.log('══════════════════════════════════════════════');
  const breachTP = breachResults.filter(r => r === 'TP').length;
  const breachWR = breachResults.length ? (breachTP / breachResults.length * 100).toFixed(1) : '—';

  console.log('\n── M1A ──────────────────────────────────────');
  console.log(` Señales con c0+h3+fg:        ${String(m1aTotal).padStart(4)}`);
  console.log(` − PRICE_BREACH (sig[i+1]):   ${String(breachCount).padStart(4)}  (WR si hubieran entrado: ${breachWR}%  TP=${breachTP} SL=${breachResults.length - breachTP})`);
  console.log(` − CHOCH_INVALIDATION:        ${String(chochCount).padStart(4)}`);
  console.log(` − Sim OPEN (sin resolución): ${String(openCount).padStart(4)}`);
  console.log(` − Lupa score bajo umbral:    ${String(lupaCount).padStart(4)}`);
  console.log(` = M1A final en UI:           ${String(m1aFinal).padStart(4)}`);
  console.log('\n── CIMA ─────────────────────────────────────');
  console.log(` Señales escaneadas:          ${String(cimaSignals.length).padStart(4)}`);
  console.log(` − Drop filter (<5pp o S1):   ${String(cimaDropFilter).padStart(4)}`);
  console.log(` Pasan detectCimaProd:        ${String(cimaDetected).padStart(4)}`);
  console.log(` − BREACH/CHOCH:              ${String(cimaBreach).padStart(4)}`);
  console.log(` − Sim OPEN:                  ${String(cimaOpen).padStart(4)}`);
  console.log(` = CIMA final en UI:          ${String(cimaFinal).padStart(4)}`);
  console.log('\n── TOTAL ────────────────────────────────────');
  console.log(` Versión anterior (M1A sin gates + MechB):  798`);
  console.log(` Versión actual (M1A + gates + CIMA):       ${m1aFinal + cimaFinal}`);
  console.log(` Diferencia neta:            ${String((m1aFinal + cimaFinal) - 798).padStart(5)}`);
  console.log('══════════════════════════════════════════════\n');
}
main().catch(e => { console.error(e.message); process.exit(1); });
