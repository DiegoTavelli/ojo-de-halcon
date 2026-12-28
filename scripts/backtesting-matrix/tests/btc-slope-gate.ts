/**
 * tests/btc-slope-gate.ts
 *
 * Hipótesis: vetando SHORT cuando BTC RSI 1h slope (últimas 3 velas cerradas) > umbral,
 * ¿mejora el WR y cuántos SLs históricos hubiera evitado?
 *
 * Anti-lookahead estricto:
 *   - Se usa la vela 1h de BTC que CERRÓ antes del peak (no la que está abriendo).
 *   - Si peakTs = 02:00:00 UTC, la última vela cerrada es la de 01:00 UTC.
 *
 * Corremos sobre todos los símbolos del dropdown para tener sample size real.
 */

import { fetchCandles }                        from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { detectCimaProd }                       from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators/index';
import type { ImpulseState }                    from '../framework/indicators/index';
import type { BarContext4h }                    from '../framework/data/context-builder';

// ─── Config ──────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const IS_END  = new Date('2025-06-01T00:00:00Z').getTime();

// Umbrales a testear
const THRESHOLDS = [0.5, 0.8, 1.0, 1.2, 1.5];

// Gate Lupa — igual que export-for-ui
const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── BTC RSI builder ─────────────────────────────────────────────────────────

interface BtcCtx { rsi: number; slope3: number; close: number }

function buildBtcMap(bars1hBtc: { ts: number; c: number }[]): Map<number, BtcCtx> {
  const closes  = bars1hBtc.map(b => b.c);
  const rsiArr  = calcWilderRsi(closes);
  const map     = new Map<number, BtcCtx>();

  for (let i = 3; i < bars1hBtc.length; i++) {
    if (rsiArr[i] == null || rsiArr[i-3] == null) continue;
    const slope3 = (rsiArr[i] - rsiArr[i-3]) / 3;
    map.set(bars1hBtc[i].ts, { rsi: rsiArr[i], slope3, close: closes[i] });
  }
  return map;
}

/**
 * Obtiene el contexto BTC de la última vela 1h CERRADA antes del peakTs.
 * Anti-lookahead: si peakTs cae en la apertura de una nueva 1h, usa la anterior.
 */
function getBtcCtx(peakTs: number, btcMap: Map<number, BtcCtx>): BtcCtx | undefined {
  const H = 3_600_000;
  // Vela que CERRÓ justo antes de peakTs: la cuyo openTime = floor((peakTs - 1ms) / H) * H
  const prevHourTs = Math.floor((peakTs - 1) / H) * H;
  return btcMap.get(prevHourTs);
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
function emptyBucket(): Bucket { return { tp: 0, sl: 0, lock: 0 } }
function wr(b: Bucket) { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100).toFixed(1) : '—'; }
function total(b: Bucket) { return b.tp+b.sl+b.lock; }

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 1h (período completo)...');
  const btcBars1h = await fetchCandles('BTCUSDT', '1h', FROM - CTX, TO, false);
  const btcMap    = buildBtcMap(btcBars1h);
  console.log(`  BTC 1h: ${btcBars1h.length} velas, mapa: ${btcMap.size} entradas\n`);

  // Acumuladores por threshold
  const withFilter  : Record<number, Bucket> = {};
  const noFilter    : Bucket = emptyBucket();

  // Desglose de casos vetados
  const vetoed: Record<number, { saved: number; missed: number }> = {};

  for (const thr of THRESHOLDS) {
    withFilter[thr] = emptyBucket();
    vetoed[thr]     = { saved: 0, missed: 0 };
  }

  // Distribución de slope en SLs y TPs (sin filtro) — para entender la forma
  const slopeDist: { sl: number[]; tp: number[]; lock: number[] } = { sl: [], tp: [], lock: [] };

  let totalSymbols = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const bb15m      = calcBB(closes15m);
    const atrRatio4h = calcAtrRatio(atr4hArr);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let symCount = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      // Gate Lupa (igual que export-for-ui)
      let passes: boolean;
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

      const result = sim.result as 'TP' | 'SL' | 'LOCK';

      // Sin filtro — acumulamos
      if (result === 'TP')   noFilter.tp++;
      else if (result === 'SL')   noFilter.sl++;
      else                         noFilter.lock++;

      // Obtener slope BTC — anti-lookahead: vela CERRADA antes del peak
      const btcCtx = getBtcCtx(sig.ts, btcMap);
      const slope  = btcCtx?.slope3 ?? 0;

      // Distribución por resultado
      if (result === 'SL')   slopeDist.sl.push(slope);
      else if (result === 'TP')   slopeDist.tp.push(slope);
      else                        slopeDist.lock.push(slope);

      // Con filtro por threshold — si vetado NO se suma al bucket
      for (const thr of THRESHOLDS) {
        const isVetoed = (sig.dir === 'SHORT' && slope > thr) ||
                         (sig.dir === 'LONG'  && slope < -thr);
        if (isVetoed) {
          if (result === 'SL') vetoed[thr].saved++;
          else                 vetoed[thr].missed++;
        } else {
          if (result === 'TP')        withFilter[thr].tp++;
          else if (result === 'SL')   withFilter[thr].sl++;
          else                        withFilter[thr].lock++;
        }
      }

      symCount++;
    }

    process.stdout.write(`${symCount} trades\n`);
    totalSymbols++;
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const n = total(noFilter);
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  SIN FILTRO: ${n} trades | WR ${wr(noFilter)}% | TP ${noFilter.tp} LOCK ${noFilter.lock} SL ${noFilter.sl}`);
  console.log(`${'═'.repeat(70)}\n`);

  console.log('  Threshold   Trades   WR%     SLs salvados  TPs perdidos  Delta WR');
  console.log('  ' + '─'.repeat(65));
  for (const thr of THRESHOLDS) {
    const b   = withFilter[thr];
    const n2  = total(b);
    const wrB = wr(b);
    const wrN = parseFloat(wr(noFilter));
    const wrC = parseFloat(wrB);
    const delta = (wrC - wrN).toFixed(1);
    const sign  = parseFloat(delta) > 0 ? '+' : '';
    console.log(
      `  slope>${thr.toFixed(1).padStart(3)}   ${String(n2).padStart(6)}   ${wrB.padStart(5)}%  ` +
      `  +${vetoed[thr].saved} SL      -${vetoed[thr].missed} TP/LOCK     ${sign}${delta}%`
    );
  }

  // ─── Distribución de slope por resultado ──────────────────────────────────
  function pct(arr: number[], lo: number, hi: number) {
    const count = arr.filter(x => x >= lo && x < hi).length;
    return arr.length ? ((count / arr.length) * 100).toFixed(1) : '0';
  }

  console.log(`\n${'─'.repeat(70)}`);
  console.log('  Distribución de BTC slope 1h en cada resultado (sin filtro):');
  console.log('  Rango slope      SL %    TP %    LOCK %');
  console.log('  ' + '─'.repeat(48));
  const ranges: [number, number, string][] = [
    [-9, -1.5, '<-1.5 (BTC cayendo fuerte)'],
    [-1.5, -0.5, '-1.5 a -0.5 (BTC bajando)'],
    [-0.5, 0.5, '-0.5 a +0.5 (BTC lateral)'],
    [0.5, 1.0,  '+0.5 a +1.0 (BTC subiendo)'],
    [1.0, 9.0,  '>+1.0 (BTC subiendo fuerte)'],
  ];
  for (const [lo, hi, label] of ranges) {
    console.log(
      `  ${label.padEnd(32)}` +
      `${pct(slopeDist.sl,   lo, hi).padStart(5)}%  ` +
      `${pct(slopeDist.tp,   lo, hi).padStart(5)}%  ` +
      `${pct(slopeDist.lock, lo, hi).padStart(5)}%`
    );
  }

  // ─── OOS breakdown ────────────────────────────────────────────────────────
  // Mismo análisis pero solo OOS (desde 2025-06-01)
  console.log(`\n${'─'.repeat(70)}`);
  console.log('  (Para análisis IS vs OOS separado, re-correr con --oos flag)');
  console.log(`${'═'.repeat(70)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
