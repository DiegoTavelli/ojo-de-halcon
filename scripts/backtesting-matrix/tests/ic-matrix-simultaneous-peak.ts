/**
 * tests/ic-matrix-simultaneous-peak.ts
 *
 * Hipotesis: detectar failure swing 1h INTRA-HORA usando RSI 1h "live"
 * (calculado desde cada cierre 15m como proxy del cierre 1h en curso).
 *
 * Caso concreto (ETH 8/6):
 *   21:30  RSI 15m=69.09 -- pico real, entrable
 *   21:45  RSI 15m=58.94 -- ya bajando
 *   23:45  IC_SIGNAL actual -- demasiado tarde, RSI 15m en 47
 *
 * Condicion nueva (ambas simultaneas en la misma barra i):
 *   - RSI 1h live[i] >= 60  AND  live[i] > live[i-1]  AND  live[i] > live[i+1]
 *   - RSI 15m[i]     >= thr AND  r15m[i] > r15m[i-1]  AND  r15m[i] > r15m[i+1]
 *   - S1 4h = BEAR (SHORT) / BULL (LONG)
 *   - Lupa score >= threshold
 *
 * Barrido thr_15m: 45 / 49 / 52 / 55 / 58 / 60 con thr_1h fijo = 60
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { RawSignal } from '../framework/engine/signal-scanner';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS       = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS         = Date.now();
const CTX_EXTRA      = 60 * 86_400_000;
const THR_1H         = 60;
const THRESHOLDS_15M = [45, 49, 52, 55, 58, 60];

// --- Wilder state incremental ------------------------------------------------

interface WState { avgGain: number; avgLoss: number; prevClose: number; }

function wStep(s: WState, c: number, p = 14): WState {
  const d = c - s.prevClose;
  const g = d > 0 ? d : 0;
  const l = d < 0 ? -d : 0;
  return { avgGain: (s.avgGain*(p-1)+g)/p, avgLoss: (s.avgLoss*(p-1)+l)/p, prevClose: c };
}
const toRsi = (s: WState) => s.avgLoss === 0 ? 100 : 100 - 100/(1+s.avgGain/s.avgLoss);

/**
 * Para cada barra 15m[i], devuelve el RSI 1h "live":
 * lo que marcaria el RSI 1h si la hora cerrara ahora al precio closes15m[i].
 * - Barras i%4===3 (cierre real 1h): RSI 1h exacto
 * - Barras intra-hora: estado del ultimo cierre 1h + 1 paso con closes15m[i]
 */
function calcLiveRsi1h(closes15m: number[], period = 14): number[] {
  const n   = closes15m.length;
  const out = new Array<number>(n).fill(NaN);

  const c1h:   number[] = [];
  const idx1h: number[] = [];
  for (let i = 3; i < n; i += 4) { c1h.push(closes15m[i]); idx1h.push(i); }
  if (c1h.length <= period) return out;

  let sg = 0, sl = 0;
  for (let k = 1; k <= period; k++) {
    const d = c1h[k] - c1h[k-1];
    if (d > 0) sg += d; else sl += -d;
  }

  const states: (WState|null)[] = new Array(c1h.length).fill(null);
  states[period] = { avgGain: sg/period, avgLoss: sl/period, prevClose: c1h[period] };
  out[idx1h[period]] = toRsi(states[period]!);

  for (let k = period+1; k < c1h.length; k++) {
    states[k] = wStep(states[k-1]!, c1h[k]);
    out[idx1h[k]] = toRsi(states[k]!);
  }

  let lastState: WState|null = null;
  for (let i = 0; i < n; i++) {
    if (i % 4 === 3) {
      const k = Math.floor(i/4);
      if (states[k]) lastState = states[k];
    } else if (lastState) {
      out[i] = toRsi(wStep(lastState, closes15m[i]));
    }
  }
  return out;
}

// --- Helpers -----------------------------------------------------------------

interface Bkt { n: number; wins: number; }
const mk  = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, w: boolean) => { b.n++; if (w) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '      0        --        --';
  const p   = b.wins / b.n;
  const ci  = (1.96*Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n
    ? '  D='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const dn  = ref ? '  DN='+(b.n>=ref.n?'+':'')+(b.n-ref.n) : '';
  return 'N='+String(b.n).padStart(5)+'  WR='+(p*100).toFixed(1).padStart(5)+'% +-'+ci+'%  PnL='+(Number(pnl)>=0?'+':'')+pnl+dwr+dn;
}

const isLow1h = (rsi1h: number, dir: 'SHORT'|'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

// --- Main --------------------------------------------------------------------

async function main(): Promise<void> {
  const baseline = mk();
  const newOnly: Record<number, Bkt> = {};
  for (const t of THRESHOLDS_15M) newOnly[t] = mk();

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write('  '+symbol.padEnd(12));

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS-CTX_EXTRA,  TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS-CTX_EXTRA,  TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS-8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);
    const liveRsi1h  = calcLiveRsi1h(closes15m);

    const baseSigs   = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS, thresholdShort: 60, thresholdLong: 40,
    });
    const baseIdxSet = new Set<number>();
    let nBase = 0;

    for (const sig of baseSigs) {
      if (!sig.c0Ok || !sig.fgOk) continue;
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (ft.lupaScoreV3 < (isLow1h(sig.ctx1h.rsi, sig.dir) ? 5 : 7)) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      add(baseline, sim.result === 'TP');
      baseIdxSet.add(sig.m1Idx);
      nBase++;
    }

    const MAX_BARS = 192;
    const limit    = bars15m.length - MAX_BARS - 2;
    let nNew = 0;

    for (let i = 41; i < limit; i++) {
      const ts = bars15m[i].ts;
      if (ts < FROM_OOS || ts > TO_OOS) continue;
      if (baseIdxSet.has(i)) continue;

      const rL = liveRsi1h[i], rLp = liveRsi1h[i-1], rLn = liveRsi1h[i+1];
      if (isNaN(rL) || isNaN(rLp) || isNaN(rLn)) continue;

      const r = rsi15m[i], rp = rsi15m[i-1], rn = rsi15m[i+1];
      if (isNaN(r) || isNaN(rp) || isNaN(rn)) continue;

      const live1hS = rL >= THR_1H && rL > rLp && rL > rLn;
      const live1hL = rL <= (100-THR_1H) && rL < rLp && rL < rLn;
      if (!live1hS && !live1hL) continue;

      const dir: 'SHORT'|'LONG' = live1hS ? 'SHORT' : 'LONG';

      if (dir === 'SHORT' && !(r > rp && r > rn)) continue;
      if (dir === 'LONG'  && !(r < rp && r < rn)) continue;

      const ctx4h = lookup4h(ts, map4h);
      const ctx1h = lookup1h(ts, map1h);
      if (!ctx4h || !ctx1h) continue;

      const c0Ok = dir === 'SHORT'
        ? (ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL')
        : (ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL');
      if (!c0Ok) continue;

      const hInWindow = ((ts / 3_600_000) % 4);
      let peakCount = 0;
      for (let j = Math.max(0, i-40); j < i-1; j++) {
        const rv = rsi15m[j];
        if (isNaN(rv) || isNaN(rsi15m[j-1]) || isNaN(rsi15m[j+1])) continue;
        if (dir === 'SHORT' && rv >= 55 && rv > rsi15m[j-1] && rv > rsi15m[j+1]) peakCount++;
        if (dir === 'LONG'  && rv <= 45 && rv < rsi15m[j-1] && rv < rsi15m[j+1]) peakCount++;
      }
      let score = 0;
      if (dir === 'SHORT') {
        if (r >= 75) score += 3; else if (r >= 70) score += 2; else if (r >= 65) score += 1;
      } else {
        if (r <= 25) score += 3; else if (r <= 30) score += 2; else if (r <= 35) score += 1;
      }
      if (peakCount >= 3) score += 2; else if (peakCount >= 2) score += 1;
      if (hInWindow <= 1) score += 1;

      const synSig: RawSignal = {
        ts, dir, m1Idx: i, m1Bar: bars15m[i], m1Rsi: r,
        ctx4h, ctx1h,
        c0Ok: true, h3Ok: hInWindow < 3,
        rsiStrong: dir === 'SHORT' ? r >= 65 : r <= 35,
        fgOk: true,
        hInWindow, peakCount, score,
      };

      const ft = extractFeatures(synSig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (ft.lupaScoreV3 < (isLow1h(ctx1h.rsi, dir) ? 5 : 7)) continue;

      const sim = simulateTrade(synSig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win = sim.result === 'TP';
      for (const t of THRESHOLDS_15M) {
        const inZone = dir === 'SHORT' ? r >= t : r <= (100-t);
        if (inZone) add(newOnly[t], win);
      }
      nNew++;
    }

    console.log('  base='+nBase+'  nuevo='+nNew);
  }

  const div = '  ' + '='.repeat(112);
  const sep = '  ' + '-'.repeat(112);

  console.log('\n\n' + div);
  console.log('  SIMULTANEO: RSI 1h live >= 60 + RSI 15m pico en la misma barra');
  console.log('  25 simbolos | OOS 2024-06-01->hoy | c0 + score>=7');
  console.log(div);

  console.log('\n  BASELINE (sistema actual, threshold 15m=60)');
  console.log(sep);
  console.log('  Senales actuales                          ' + fmt(baseline));

  console.log('\n  SENALES NUEVAS (NO capturadas por baseline, con live RSI 1h >=60)');
  console.log(sep);
  for (const t of THRESHOLDS_15M) {
    const label = ('  thr_15m >= '+t+'                               ').slice(0,42);
    console.log(label + '  ' + fmt(newOnly[t]));
  }

  console.log('\n  COMBINADO baseline + senales nuevas');
  console.log(sep);
  for (const t of THRESHOLDS_15M) {
    const comb  = { n: baseline.n + newOnly[t].n, wins: baseline.wins + newOnly[t].wins };
    const label = ('  thr_15m >= '+t+' (total)                      ').slice(0,42);
    console.log(label + '  ' + fmt(comb, baseline));
  }

  console.log('\n  INTERPRETACION');
  console.log(sep);
  if (baseline.n > 0) {
    console.log('  Baseline: WR '+(baseline.wins/baseline.n*100).toFixed(1)+'%  N='+baseline.n);
    for (const t of THRESHOLDS_15M) {
      const b = newOnly[t];
      if (!b.n) { console.log('  thr>='+t+': 0 senales nuevas'); continue; }
      const wr = (b.wins/b.n*100).toFixed(1);
      const ci = (1.96*Math.sqrt((b.wins/b.n)*(1-b.wins/b.n)/b.n)*100).toFixed(1);
      console.log('  thr>='+t+': +'+b.n+' senales nuevas  WR='+wr+'% +-'+ci+'%');
    }
  }
  console.log('\n' + div + '\n');
}

main().catch(console.error);