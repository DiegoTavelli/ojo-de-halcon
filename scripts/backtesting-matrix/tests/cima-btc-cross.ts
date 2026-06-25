/**
 * tests/cima-btc-cross.ts
 *
 * Tabla cruzada: CIMA RSI peak × BTC RSI 15m → WR
 *
 * Hipótesis: CIMA con pico bajo (48-56) + BTC RSI 15m alto (>65)
 * tiene WR significativamente peor porque el pico no es exhaustion
 * propia sino un arrastre de BTC. M1A no se analiza aquí.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr    = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const fmt   = (b: Bucket) => `WR${wr(b).toFixed(1)}% n=${b.tp+b.sl+b.lock} sl=${b.sl}`;

// ─── BTC RSI map ─────────────────────────────────────────────────────────────

function buildBtcRsiMap(bars: { ts: number; c: number }[]): Map<number, number> {
  const rsi = calcWilderRsi(bars.map(b => b.c));
  const map = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) if (rsi[i] != null) map.set(bars[i].ts, rsi[i]);
  return map;
}

// ─── Buckets ─────────────────────────────────────────────────────────────────

// CIMA RSI peak zones (m1Rsi)
const CIMA_ZONES = ['48-52', '52-56', '56-60', '60+'] as const;
type CimaZone = typeof CIMA_ZONES[number];
function cimaZone(rsi: number): CimaZone {
  if (rsi < 52) return '48-52';
  if (rsi < 56) return '52-56';
  if (rsi < 60) return '56-60';
  return '60+';
}

// BTC RSI 15m zones (dir-adjusted)
const BTC_ZONES = ['<50', '50-60', '60-65', '65-70', '>70'] as const;
type BtcZone = typeof BTC_ZONES[number];
function btcZone(rsi: number): BtcZone {
  if (rsi < 50) return '<50';
  if (rsi < 60) return '50-60';
  if (rsi < 65) return '60-65';
  if (rsi < 70) return '65-70';
  return '>70';
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars  = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcRsiMap = buildBtcRsiMap(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // cross[cimaZone][btcZone] = bucket
  const cross: Record<CimaZone, Record<BtcZone, Bucket>> = {} as any;
  for (const cz of CIMA_ZONES) {
    cross[cz] = {} as any;
    for (const bz of BTC_ZONES) cross[cz][bz] = empty();
  }

  // M1A separado para comparación
  const m1aByBtc: Record<BtcZone, Bucket> = {} as any;
  for (const bz of BTC_ZONES) m1aByBtc[bz] = empty();

  let cimaTotal = 0, m1aTotal = 0, btcMissing = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const { extractFeatures } = await import('../framework/engine/feature-extractor');
    const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
    const lupaOk = (score: number, rsi1h: number, dir: string, hasV3: boolean) =>
      !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let cnt = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      let passes = false;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima && cima.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const result = sim.result;

      // BTC RSI dir-adjusted en el peak
      const btcRsiRaw = btcRsiMap.get(sig.ts);
      if (btcRsiRaw == null) { btcMissing++; continue; }
      const btcRsiDir = sig.dir === 'SHORT' ? btcRsiRaw : (100 - btcRsiRaw);
      const bz = btcZone(btcRsiDir);

      if (sig.mechanism === 'CIMA') {
        const cz = cimaZone(sig.m1Rsi);
        add(cross[cz][bz], result);
        cimaTotal++;
      } else {
        add(m1aByBtc[bz], result);
        m1aTotal++;
      }
      cnt++;
    }
    process.stdout.write(`${cnt}\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(90)}`);
  console.log(`  TABLA CRUZADA: CIMA RSI peak × BTC RSI 15m dir-adjusted`);
  console.log(`  CIMA: ${cimaTotal} trades | M1A: ${m1aTotal} trades | BTC missing: ${btcMissing}`);
  console.log(`${'═'.repeat(90)}\n`);

  // Header
  const pad = 18;
  console.log('  CIMA peak RSI'.padEnd(14) +
    BTC_ZONES.map(z => z.padEnd(pad)).join(''));
  console.log('  ' + '─'.repeat(14 + BTC_ZONES.length * pad));

  for (const cz of CIMA_ZONES) {
    const row = `  ${cz.padEnd(12)}  ` +
      BTC_ZONES.map(bz => {
        const b = cross[cz][bz];
        const n = b.tp + b.sl + b.lock;
        if (!n) return '—'.padEnd(pad);
        const w = wr(b);
        // Marcar casos problemáticos
        const flag = w < 93 ? ' ←!' : w < 95 ? ' ←' : '';
        return `WR${w.toFixed(1)}% n=${n}${flag}`.padEnd(pad);
      }).join('');
    console.log(row);
  }

  // M1A por referencia
  console.log(`\n  ${'─'.repeat(14 + BTC_ZONES.length * pad)}`);
  console.log('  M1A (ref)'.padEnd(14) + '  ' +
    BTC_ZONES.map(bz => {
      const b = m1aByBtc[bz];
      const n = b.tp + b.sl + b.lock;
      if (!n) return '—'.padEnd(pad);
      return `WR${wr(b).toFixed(1)}% n=${n}`.padEnd(pad);
    }).join(''));

  // Análisis textual del caso crítico
  console.log(`\n  ─── Caso crítico: CIMA 48-52 × BTC >70 ───`);
  const critico = cross['48-52']['>70'];
  const baseline_cima = CIMA_ZONES.reduce((acc, cz) =>
    BTC_ZONES.reduce((a, bz) => {
      const b = cross[cz][bz];
      a.tp += b.tp; a.sl += b.sl; a.lock += b.lock; return a;
    }, acc), empty());
  console.log(`  CIMA baseline (todo):  ${fmt(baseline_cima)}`);
  console.log(`  CIMA 48-52 + BTC>70:   ${fmt(critico)}`);
  console.log(`  CIMA 48-52 + BTC<50:   ${fmt(cross['48-52']['<50'])}`);
  console.log(`  CIMA 56-60 + BTC>70:   ${fmt(cross['56-60']['>70'])}`);
  console.log(`  M1A  + BTC>70:         ${fmt(m1aByBtc['>70'])}`);

  // Delta SL rate del caso crítico vs baseline
  const baselineSLrate = baseline_cima.sl / (baseline_cima.tp + baseline_cima.sl + baseline_cima.lock) * 100;
  const criticoN = critico.tp + critico.sl + critico.lock;
  if (criticoN > 0) {
    const criticoSLrate = critico.sl / criticoN * 100;
    console.log(`\n  SL rate CIMA baseline:  ${baselineSLrate.toFixed(1)}%`);
    console.log(`  SL rate caso crítico:   ${criticoSLrate.toFixed(1)}%  (×${(criticoSLrate/baselineSLrate).toFixed(1)} el baseline)`);
  }

  console.log(`\n${'═'.repeat(90)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
