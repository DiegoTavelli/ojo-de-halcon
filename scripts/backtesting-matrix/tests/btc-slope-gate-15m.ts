/**
 * tests/btc-slope-gate-15m.ts
 *
 * Mismo análisis que btc-slope-gate.ts pero usando BTC 15m en lugar de 1h.
 *
 * Motivación: los TP/SL son de 0.5-2%. Una sola vela 15m de BTC en impulso
 * puede barrer el SL sin dar respiro. El RSI 1h "promedia" ese impulso.
 * El RSI 15m lo captura en el momento exacto de la entrada.
 *
 * Anti-lookahead:
 *   - El peak M1 ES una vela 15m cerrada. La misma vela BTC 15m está cerrada.
 *   - Usamos RSI y slope de BTC 15m en el timestamp del peak (mismo cierre).
 *   - No hay forward bias: ambas velas (símbolo y BTC) cerraron al mismo tiempo.
 *
 * Reporta:
 *   1. WR con/sin filtro para distintos umbrales de slope y level
 *   2. Distribución del RSI 15m BTC (level) por resultado
 *   3. Distribución del slope 15m BTC (Δ/vela en últimas 3 velas) por resultado
 *   4. Tabla cruzada: level x slope → WR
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

const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const IS_END = new Date('2025-06-01T00:00:00Z').getTime();

// Slope = Δ RSI sobre últimas N velas 15m de BTC
const SLOPE_N = 3; // 45 minutos

// Umbrales de slope a testear
const SLOPE_THR = [0.5, 0.8, 1.0, 1.5, 2.0];
// Umbrales de RSI level a testear
const LEVEL_THR = [55, 58, 60, 62, 65];

// ─── Lupa gate (igual que export-for-ui) ─────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── BTC 15m context builder ─────────────────────────────────────────────────

interface BtcBar15m { ts: number; rsi: number; slope: number; close: number }

function buildBtc15mMap(bars: { ts: number; c: number }[]): Map<number, BtcBar15m> {
  const closes = bars.map(b => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcBar15m>();
  for (let i = SLOPE_N; i < bars.length; i++) {
    if (rsi[i] == null || rsi[i - SLOPE_N] == null) continue;
    const slope = (rsi[i] - rsi[i - SLOPE_N]) / SLOPE_N;
    map.set(bars[i].ts, { ts: bars[i].ts, rsi: rsi[i], slope, close: closes[i] });
  }
  return map;
}

// ─── Stats helpers ───────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const addTo  = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr     = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const wrS    = (b: Bucket) => wr(b).toFixed(1);
const total  = (b: Bucket) => b.tp+b.sl+b.lock;

// Percentil de un array (para distribución de slope)
function pctInRange(arr: number[], lo: number, hi: number): string {
  if (!arr.length) return '0.0';
  return (arr.filter(x => x >= lo && x < hi).length / arr.length * 100).toFixed(1);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m (período completo)...');
  const btcBars15m = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcMap     = buildBtc15mMap(btcBars15m);
  console.log(`  BTC 15m: ${btcBars15m.length} velas, mapa: ${btcMap.size} entradas\n`);

  // Acumuladores globales
  const baseline = empty();

  // Por slope threshold: {threshold: bucket_sin_vetados}
  const bySlopeFilter: Record<number, { keeps: Bucket; savedSl: number; missedWin: number }> = {};
  for (const t of SLOPE_THR) bySlopeFilter[t] = { keeps: empty(), savedSl: 0, missedWin: 0 };

  // Por level threshold
  const byLevelFilter: Record<number, { keeps: Bucket; savedSl: number; missedWin: number }> = {};
  for (const t of LEVEL_THR) byLevelFilter[t] = { keeps: empty(), savedSl: 0, missedWin: 0 };

  // Distribución de slope/level por resultado (para entender la forma)
  const dist = { sl: [] as number[], tp: [] as number[], lock: [] as number[] };
  const distLevel = { sl: [] as number[], tp: [] as number[], lock: [] as number[] };

  // Tabla cruzada level x slope → bucket
  // nivel: bajo(<55), medio(55-65), alto(>65)
  // slope: bajando(<-0.5), lateral(-0.5 a 0.5), subiendo(>0.5)
  const crossTable: Record<string, Bucket> = {};
  const crossKeys = ['low','mid','hi'].flatMap(l => ['down','flat','up'].map(s => `${l}_${s}`));
  for (const k of crossKeys) crossTable[k] = empty();

  function crossKey(rsiLevel: number, slope: number): string {
    const l = rsiLevel < 55 ? 'low' : rsiLevel < 65 ? 'mid' : 'hi';
    const s = slope < -0.5 ? 'down' : slope > 0.5 ? 'up' : 'flat';
    return `${l}_${s}`;
  }

  // Contador de "btcCtx no encontrado"
  let missingBtc = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let symCount = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      // Gate Lupa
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

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const result = sim.result as 'TP' | 'SL' | 'LOCK';

      // BTC 15m context EN EL MISMO TIMESTAMP del peak (anti-lookahead: misma vela cerrada)
      const btcCtx = btcMap.get(sig.ts);
      if (!btcCtx) { missingBtc++; continue; }

      const btcSlope = btcCtx.slope;
      const btcRsi   = btcCtx.rsi;

      // Dirección simétrica: SHORT veta si BTC sube, LONG veta si BTC baja
      const slopeDir = sig.dir === 'SHORT' ? btcSlope : -btcSlope;
      const rsiDir   = sig.dir === 'SHORT' ? btcRsi   : (100 - btcRsi);

      // Baseline
      addTo(baseline, result);
      symCount++;

      // Distribuciones (con signo direccional)
      dist[result === 'TP' ? 'tp' : result === 'SL' ? 'sl' : 'lock'].push(slopeDir);
      distLevel[result === 'TP' ? 'tp' : result === 'SL' ? 'sl' : 'lock'].push(rsiDir);

      // Cross table
      addTo(crossTable[crossKey(rsiDir, slopeDir)], result);

      // Slope filter
      for (const t of SLOPE_THR) {
        if (slopeDir > t) {
          // vetado
          if (result === 'SL') bySlopeFilter[t].savedSl++;
          else                 bySlopeFilter[t].missedWin++;
        } else {
          addTo(bySlopeFilter[t].keeps, result);
        }
      }

      // Level filter
      for (const t of LEVEL_THR) {
        if (rsiDir > t) {
          if (result === 'SL') byLevelFilter[t].savedSl++;
          else                 byLevelFilter[t].missedWin++;
        } else {
          addTo(byLevelFilter[t].keeps, result);
        }
      }
    }

    process.stdout.write(`${symCount} trades\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const n = total(baseline);
  console.log(`\n${'═'.repeat(72)}`);
  console.log(`  BASELINE (sin filtro): ${n} trades | WR ${wrS(baseline)}% | TP ${baseline.tp} LOCK ${baseline.lock} SL ${baseline.sl}`);
  console.log(`  BTC ctx missing: ${missingBtc} (timestamps desincronizados 15m→15m)`);
  console.log(`${'═'.repeat(72)}\n`);

  // Slope filter
  console.log('  ─── FILTRO BTC RSI 15m SLOPE (Δ/vela sobre 3 velas = 45min) ───');
  console.log('  slope_dir>thr    Trades   WR%      +SL salvados   -TPs perdidos   ΔWR');
  console.log('  ' + '─'.repeat(68));
  for (const t of SLOPE_THR) {
    const b  = bySlopeFilter[t];
    const n2 = total(b.keeps);
    const delta = (wr(b.keeps) - wr(baseline)).toFixed(1);
    const sign  = parseFloat(delta) >= 0 ? '+' : '';
    console.log(
      `  slope>${String(t).padEnd(4)}   ${String(n2).padStart(6)}   ${wrS(b.keeps).padStart(5)}%  ` +
      `   +${b.savedSl} SL     -${b.missedWin} TP/LOCK     ${sign}${delta}%`
    );
  }

  // Level filter
  console.log('\n  ─── FILTRO BTC RSI 15m LEVEL (RSI del símbolo SHORT cuando >thr) ───');
  console.log('  rsi_dir>thr      Trades   WR%      +SL salvados   -TPs perdidos   ΔWR');
  console.log('  ' + '─'.repeat(68));
  for (const t of LEVEL_THR) {
    const b  = byLevelFilter[t];
    const n2 = total(b.keeps);
    const delta = (wr(b.keeps) - wr(baseline)).toFixed(1);
    const sign  = parseFloat(delta) >= 0 ? '+' : '';
    console.log(
      `  rsi>${String(t).padEnd(5)}   ${String(n2).padStart(6)}   ${wrS(b.keeps).padStart(5)}%  ` +
      `   +${b.savedSl} SL     -${b.missedWin} TP/LOCK     ${sign}${delta}%`
    );
  }

  // Distribución de slope por resultado
  console.log(`\n  ─── DISTRIBUCIÓN BTC SLOPE 15m (sign dir = SHORT: positivo = BTC sube) ───`);
  console.log('  Rango slope_dir        SL %    TP %    LOCK %   Ratio SL/win');
  console.log('  ' + '─'.repeat(58));
  const sRanges: [number, number, string][] = [
    [-9,  -2.0, '< -2.0 (BTC cayendo fuerte)'],
    [-2.0,-0.5, '-2.0 a -0.5 (BTC bajando)'],
    [-0.5, 0.5, '-0.5 a +0.5 (BTC lateral)'],
    [ 0.5, 1.0, '+0.5 a +1.0 (BTC sube suave)'],
    [ 1.0, 2.0, '+1.0 a +2.0 (BTC sube mod)'],
    [ 2.0, 9.0, '> +2.0 (BTC sube fuerte)'],
  ];
  for (const [lo, hi, label] of sRanges) {
    const slP   = parseFloat(pctInRange(dist.sl,   lo, hi));
    const tpP   = parseFloat(pctInRange(dist.tp,   lo, hi));
    const lkP   = parseFloat(pctInRange(dist.lock, lo, hi));
    // Para el ratio SL/win necesitamos contar absolutos
    const slN   = dist.sl.filter(x=>x>=lo&&x<hi).length;
    const tpN   = dist.tp.filter(x=>x>=lo&&x<hi).length;
    const lkN   = dist.lock.filter(x=>x>=lo&&x<hi).length;
    const ratio  = (tpN+lkN) > 0 ? (slN/(tpN+lkN)*100).toFixed(1) : '—';
    console.log(
      `  ${label.padEnd(28)} ${String(slP.toFixed(1)).padStart(5)}%  ${String(tpP.toFixed(1)).padStart(5)}%  ${String(lkP.toFixed(1)).padStart(5)}%   ${ratio}% SL/win`
    );
  }

  // Distribución de LEVEL por resultado
  console.log(`\n  ─── DISTRIBUCIÓN BTC RSI 15m LEVEL (dir-ajustado) ───`);
  console.log('  Rango rsi_dir          SL %    TP %    LOCK %   Ratio SL/win');
  console.log('  ' + '─'.repeat(58));
  const lRanges: [number, number, string][] = [
    [ 0,  40, '< 40 (BTC muy bajista)'],
    [40,  50, '40 - 50 (BTC bajista)'],
    [50,  60, '50 - 60 (BTC neutro)'],
    [60,  70, '60 - 70 (BTC alcista)'],
    [70, 100, '> 70 (BTC sobrecomprado)'],
  ];
  for (const [lo, hi, label] of lRanges) {
    const slN  = distLevel.sl.filter(x=>x>=lo&&x<hi).length;
    const tpN  = distLevel.tp.filter(x=>x>=lo&&x<hi).length;
    const lkN  = distLevel.lock.filter(x=>x>=lo&&x<hi).length;
    const slP  = distLevel.sl.length ? (slN/distLevel.sl.length*100).toFixed(1) : '0';
    const tpP  = distLevel.tp.length ? (tpN/distLevel.tp.length*100).toFixed(1) : '0';
    const lkP  = distLevel.lock.length ? (lkN/distLevel.lock.length*100).toFixed(1) : '0';
    const ratio = (tpN+lkN) > 0 ? (slN/(tpN+lkN)*100).toFixed(1) : '—';
    console.log(
      `  ${label.padEnd(28)} ${slP.padStart(5)}%  ${tpP.padStart(5)}%  ${lkP.padStart(5)}%   ${ratio}% SL/win`
    );
  }

  // Cross table
  console.log(`\n  ─── TABLA CRUZADA: BTC RSI LEVEL × SLOPE (WR% y N trades) ───`);
  console.log('                     BTC baja (slope<-0.5)  BTC lateral  BTC sube (slope>0.5)');
  console.log('  ' + '─'.repeat(68));
  for (const [lvl, lbl] of [['low','RSI<55'],['mid','RSI 55-65'],['hi','RSI>65']] as const) {
    const dw = crossTable[`${lvl}_down`];
    const fl = crossTable[`${lvl}_flat`];
    const up = crossTable[`${lvl}_up`];
    const fmt = (b: Bucket) => `WR${wrS(b)}% n=${total(b)}`;
    console.log(`  ${lbl.padEnd(14)} ${fmt(dw).padEnd(22)}  ${fmt(fl).padEnd(14)}  ${fmt(up)}`);
  }

  console.log(`\n${'═'.repeat(72)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
