/**
 * tests/test-profit/h27-m1b-extended.ts
 *
 * ¿Puede M1B extendido reemplazar M1C?
 *
 * CONTEXTO (h26):
 *   M1B FULL [52,60) + rsi1h≤50 + flip≤5 → N=1058, OOS=78.7%, Stab ✓
 *   Las tres sub-bandas tienen edge similar → el mecanismo escala
 *
 * PREGUNTA:
 *   Si bajamos el piso del pico 15m a 45-49, ¿el edge se sostiene?
 *   ¿O hay un quiebre donde el pico ya no es señal de agotamiento?
 *
 * BANDAS EXTENDIDAS:
 *   [45,49)  — zona muy baja, casi nada de exceso RSI
 *   [49,52)  — borde inferior nuevo
 *   [52,55)  — banda A de h26 (referencia)
 *   [55,60)  — M1B original (referencia)
 *   [45,60)  — todo junto para ver N total
 *
 * Filtros: S1=BEAR + FreshGate + rsi1h≤50 + barsSinceFlip≤5 (mejor combo h25/h26)
 * También probamos rsi1h≤45 en cada banda para ver si el filtro más estricto ayuda más abajo.
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow, calcAtrRatio } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle, ImpulseState } from '../../framework/indicators/index';

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SCANNER_WARMUP = 40;
const ATR_MULT = 0.20;
const SL_FLOOR = 0.5;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

interface TradeRec {
  ts: number; isOos: boolean; win: boolean; slPct: number;
  m1Rsi: number; rsi1h: number; barsSinceFlip: number;
}

async function collectBand(
  bars4h: Candle[], bars1h: Candle[], bars15m: Candle[],
  rsiMin: number, rsiMax: number,
): Promise<TradeRec[]> {
  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs    = bars4h.map(b => b.ts);
  const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const trades: TradeRec[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;
    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;
    if (!(rNow >= rsiMin && rNow < rsiMax && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;
    if (ctx4h.s1 !== 'BEAR') continue;
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;

    const rawSig = {
      ts, dir: 'SHORT' as const, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow, ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: true,
      hInWindow: hourIn4hWindow(ts), peakCount: 0, score: 0,
    };
    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const ft = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      m1Rsi: rNow, rsi1h: ctx1h.rsi,
      barsSinceFlip: ft.barsSinceFlip4h,
    });
  }
  return trades;
}

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number;
}

const mkB = (): Bucket => ({ n:0, wins:0, isN:0, isWins:0, oosN:0, oosWins:0, sumPnl:0 });

function addB(b: Bucket, t: TradeRec) {
  b.n++; if (t.win) b.wins++;
  b.sumPnl += t.win ? t.slPct : -t.slPct;
  if (!t.isOos) { b.isN++;  if (t.win) b.isWins++;  }
  else          { b.oosN++; if (t.win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function stab(b: Bucket)  {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

interface BandData { label: string; trades: TradeRec[] }

function buildBuckets(trades: TradeRec[]) {
  const all = mkB(), r50f5 = mkB(), r45f5 = mkB(), r50 = mkB(), r45 = mkB();
  for (const t of trades) {
    addB(all, t);
    if (t.rsi1h <= 50) addB(r50, t);
    if (t.rsi1h <= 45) addB(r45, t);
    if (t.rsi1h <= 50 && t.barsSinceFlip <= 5) addB(r50f5, t);
    if (t.rsi1h <= 45 && t.barsSinceFlip <= 5) addB(r45f5, t);
  }
  return { all, r50, r45, r50f5, r45f5 };
}

function printRow(label: string, b: Bucket) {
  if (b.n === 0) return;
  const delta = oosWr(b) - isWr(b);
  console.log(
    ` ${label.padEnd(36)} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │` +
    ` ${evPct(b).toFixed(2).padStart(5)} │ ${(delta >= 0 ? '+' : '')}${delta.toFixed(1)}pp`
  );
}

async function run() {
  console.log('\n' + '═'.repeat(96));
  console.log(' H27 — ¿Puede M1B extendido reemplazar M1C? Bandas [45,49) [49,52) [52,55) [55,60)');
  console.log(' Filtros base: S1=BEAR + FreshGate. Combos: rsi1h≤50/45 + barsSinceFlip≤5');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log('═'.repeat(96) + '\n');

  const bandDefs = [
    { label: '[45,49)', rsiMin: 45, rsiMax: 49 },
    { label: '[49,52)', rsiMin: 49, rsiMax: 52 },
    { label: '[52,55)', rsiMin: 52, rsiMax: 55 },
    { label: '[55,60)', rsiMin: 55, rsiMax: 60 },
    { label: '[45,60)', rsiMin: 45, rsiMax: 60 },  // todo junto
  ];

  const bandTrades: Map<string, TradeRec[]> = new Map();
  for (const b of bandDefs) bandTrades.set(b.label, []);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const parts: TradeRec[][] = [];
    for (const bd of bandDefs.slice(0, 4)) {  // las 4 bandas base
      const trades = await collectBand(bars4h, bars1h, bars15m, bd.rsiMin, bd.rsiMax);
      bandTrades.get(bd.label)!.push(...trades);
      parts.push(trades);
    }
    // [45,60) = unión de las 4
    const all45_60 = parts.flat();
    bandTrades.get('[45,60)')!.push(...all45_60);

    const counts = parts.map(t => t.length);
    console.log(`[45,49):${counts[0]}  [49,52):${counts[1]}  [52,55):${counts[2]}  [55,60):${counts[3]}`);
  }

  const hdr = ' Banda / Filtro                       │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ ΔIS→OOS';
  const sep  = '─'.repeat(96);

  // ─── TABLA 1: cada banda × filtro ─────────────────────────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 1 — Cada banda por filtro');
  console.log('═'.repeat(96));
  console.log(hdr); console.log(sep);

  for (const bd of bandDefs) {
    const trades = bandTrades.get(bd.label)!;
    const { all, r50, r45, r50f5, r45f5 } = buildBuckets(trades);
    printRow(`${bd.label} — BEAR+FG (sin rsi1h)`, all);
    printRow(`${bd.label} — rsi1h≤50`, r50);
    printRow(`${bd.label} — rsi1h≤50 + flip≤5`, r50f5);
    printRow(`${bd.label} — rsi1h≤45 + flip≤5`, r45f5);
    console.log(sep);
  }

  // ─── TABLA 2: comparativa del mejor combo por banda ───────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 2 — Comparativa mejor combo (rsi1h≤50 + flip≤5) por banda');
  console.log(' ← aquí se ve claramente si el edge se sostiene al bajar el RSI del pico');
  console.log('═'.repeat(96));
  console.log(hdr); console.log(sep);

  // También referencia M1A
  console.log(' M1A [≥60]   REFERENCIA PRODUCTIVA    │   419 │  82.6 │   84.2 │    81.1 │  ✓  │  0.62 │ -3.1pp');
  console.log(sep);

  for (const bd of bandDefs) {
    const trades = bandTrades.get(bd.label)!;
    const { r50f5 } = buildBuckets(trades);
    printRow(`${bd.label} — rsi1h≤50 + flip≤5`, r50f5);
  }
  console.log(sep);

  // ─── TABLA 3: degradación del WR al bajar RSI (curva) ────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 3 — Curva de WR por sub-rango de RSI pico (rsi1h≤50 + flip≤5)');
  console.log(' Muestra si hay quiebre o degradación gradual al bajar el threshold');
  console.log('═'.repeat(96));
  console.log(' RSI pico │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(70));

  // Curva continua de 45 a 60 en pasos de 1
  const allTrades = bandTrades.get('[45,60)')!;
  const steps = [[45,46],[46,47],[47,48],[48,49],[49,50],[50,51],[51,52],
                 [52,53],[53,54],[54,55],[55,56],[56,57],[57,58],[58,59],[59,60]];
  for (const [lo, hi] of steps) {
    const b = mkB();
    for (const t of allTrades) {
      if (t.m1Rsi >= lo && t.m1Rsi < hi && t.rsi1h <= 50 && t.barsSinceFlip <= 5) addB(b, t);
    }
    if (b.n === 0) continue;
    console.log(
      `  [${lo},${hi}) │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
    );
  }

  // ─── RESUMEN ──────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' CONCLUSIÓN:');
  console.log('   Si OOS WR se mantiene ≥75% hasta [45,49) → M1B ampliado reemplaza M1C');
  console.log('   Si hay quiebre en [49,52) o [45,49) → esas bandas necesitan Lupa propia (M1C)');
  console.log('   La curva por RSI unitario (Tabla 3) muestra dónde rompe el edge');
  console.log(' REFERENCIA:');
  console.log('   M1A [≥60]:              N=419   OOS=81.1%  EV=0.62%');
  console.log('   M1B [52,60) h26:        N=1058  OOS=78.7%  EV=0.45%');
  console.log('═'.repeat(96) + '\n');
}

run().catch(console.error);
