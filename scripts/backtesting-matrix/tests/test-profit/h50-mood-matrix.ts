/**
 * h50-mood-matrix.ts
 *
 * Matriz de Market Mood — distribución completa de todos los indicadores
 * sobre la población real de señales CIMA (5 símbolos productivos).
 *
 * POR CADA TRADE REGISTRA:
 *   ciNow    — nivel CI 15m al momento de la señal
 *   ciDelta  — CI[i] - CI[i-4] (dirección en 1h)
 *   adxNow   — nivel ADX 15m
 *   adxDelta — ADX[i] - ADX[i-4] (dirección en 1h)
 *   er       — Efficiency Ratio Kaufman (0=ruido, 1=tendencia pura)
 *
 * MUESTRA:
 *   - WR% OOS por bucket de cada indicador (independiente)
 *   - Tabla de distribución: en qué valores ocurren las pérdidas
 *   - Combinaciones de dos indicadores (AND) que mejor discriminan
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h50-mood-matrix.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';
import { buildMarketMood15m } from '../../framework/model/market-mood';

const SYMBOLS  = ['SOLUSDT', 'LDOUSDT', 'INJUSDT', 'RUNEUSDT', 'LINKUSDT'];
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface TradeResult {
  sym:      string;
  ts:       number;
  dir:      'SHORT' | 'LONG';
  isOos:    boolean;
  win:      boolean;
  ciNow:    number;
  ciDelta:  number;
  adxNow:   number;
  adxDelta: number;
  er:       number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], signalTs: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = signalTs - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < signalTs && e.ts >= cutoff) {
      if (!best || e.ts > best.ts) best = e;
    }
  }
  return best;
}

function wrOf(arr: TradeResult[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}

function ic(w: number): string {
  if (isNaN(w)) return '  —  ';
  return w >= 88 ? '✅' : w >= 80 ? '⚠️' : '❌';
}

function fmtRow(label: string, sub: TradeResult[]): string {
  const w = wrOf(sub);
  return ` ${label.padEnd(16)}  ${ic(w)} ${isNaN(w) ? '   —  ' : w.toFixed(1).padStart(5) + '%'}  N=${String(sub.length).padStart(4)}`;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function processSym(sym: string): Promise<TradeResult[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const mood15m  = buildMarketMood15m(bars15m);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
  });

  const trades: TradeResult[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (m1Rsi < 48 || m1Rsi >= 62) continue;
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop   = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    const prev1h = dir === 'SHORT'
      ? findPeak(peaks1h, signal.ts) : findPeak(troughs1h, signal.ts);

    const result = detectCima(
      signal, drop, prev1h, bb15m[i]?.wickRatio,
      signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope,
    );
    if (!result?.fires) continue;

    const slotMs = 4 * 3_600_000;
    let idxNow = -1, idxPrev = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
      if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
    }
    const slope   = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
    if (dir === 'SHORT' ? slope >= 0 : slope <= 0) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const m = mood15m[i];
    trades.push({
      sym, ts: signal.ts, dir: dir as 'SHORT' | 'LONG',
      isOos: signal.ts >= FROM_OOS, win: sim.result === 'TP',
      ciNow: m.ciNow, ciDelta: m.ciDelta,
      adxNow: m.adxNow, adxDelta: m.adxDelta,
      er: m.er,
    });
  }
  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(72));
  console.log(' H50 — Market Mood Matrix — distribución completa de indicadores');
  console.log(' Símbolos: ' + SYMBOLS.join(', '));
  console.log(' IS: 2024-06→2025-06 | OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  const all: TradeResult[] = [];
  for (const sym of SYMBOLS) {
    process.stdout.write(`  Procesando ${sym}... `);
    const t = await processSym(sym);
    all.push(...t);
    console.log(`${t.length} trades`);
  }

  const oos = all.filter(t => t.isOos);
  const is  = all.filter(t => !t.isOos);
  console.log(`\n  Total: IS=${is.length} OOS=${oos.length}\n`);

  const sep = '─'.repeat(72);
  const hdr = '═'.repeat(72);

  // ── 1. CI nivel ───────────────────────────────────────────────────────────
  console.log(hdr);
  console.log(' [1] CI NIVEL — ciNow al momento de la señal');
  console.log(sep);
  const ciLevels = [
    ['CI < 38.2  (trending)',  (t: TradeResult) => t.ciNow < 38.2],
    ['CI 38–50',               (t: TradeResult) => t.ciNow >= 38.2 && t.ciNow < 50],
    ['CI 50–61.8',             (t: TradeResult) => t.ciNow >= 50 && t.ciNow < 61.8],
    ['CI > 61.8  (choppy)',    (t: TradeResult) => t.ciNow >= 61.8],
  ] as [string, (t: TradeResult) => boolean][];
  for (const [label, fn] of ciLevels) console.log(fmtRow(label, oos.filter(fn)));

  // ── 2. CI delta ───────────────────────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [2] CI DELTA — ci[i] - ci[i-4] (dirección 1h en 15m)');
  console.log(sep);
  const ciDeltas = [
    ['ΔCI > +12  (fuerte↑)',  (t: TradeResult) => t.ciDelta > 12],
    ['ΔCI +6 a +12',          (t: TradeResult) => t.ciDelta > 6 && t.ciDelta <= 12],
    ['ΔCI -6 a +6 (estable)', (t: TradeResult) => t.ciDelta >= -6 && t.ciDelta <= 6],
    ['ΔCI -12 a -6',          (t: TradeResult) => t.ciDelta < -6 && t.ciDelta >= -12],
    ['ΔCI < -12  (fuerte↓)', (t: TradeResult) => t.ciDelta < -12],
  ] as [string, (t: TradeResult) => boolean][];
  for (const [label, fn] of ciDeltas) console.log(fmtRow(label, oos.filter(fn)));

  // ── 3. ADX nivel ──────────────────────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [3] ADX NIVEL — adxNow al momento de la señal');
  console.log(sep);
  const adxLevels = [
    ['ADX < 10   (muy débil)', (t: TradeResult) => t.adxNow < 10],
    ['ADX 10–20',              (t: TradeResult) => t.adxNow >= 10 && t.adxNow < 20],
    ['ADX 20–30',              (t: TradeResult) => t.adxNow >= 20 && t.adxNow < 30],
    ['ADX > 30   (fuerte)',    (t: TradeResult) => t.adxNow >= 30],
  ] as [string, (t: TradeResult) => boolean][];
  for (const [label, fn] of adxLevels) console.log(fmtRow(label, oos.filter(fn)));

  // ── 4. ADX delta ──────────────────────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [4] ADX DELTA — adx[i] - adx[i-4] (dirección 1h en 15m)');
  console.log(sep);
  const adxDeltas = [
    ['ΔADX > +3   (fuerte↑)', (t: TradeResult) => t.adxDelta > 3],
    ['ΔADX +1.5 a +3',        (t: TradeResult) => t.adxDelta > 1.5 && t.adxDelta <= 3],
    ['ΔADX -1.5 a +1.5',      (t: TradeResult) => t.adxDelta >= -1.5 && t.adxDelta <= 1.5],
    ['ΔADX -3 a -1.5',        (t: TradeResult) => t.adxDelta < -1.5 && t.adxDelta >= -3],
    ['ΔADX < -3   (fuerte↓)', (t: TradeResult) => t.adxDelta < -3],
  ] as [string, (t: TradeResult) => boolean][];
  for (const [label, fn] of adxDeltas) console.log(fmtRow(label, oos.filter(fn)));

  // ── 5. Efficiency Ratio ───────────────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [5] EFFICIENCY RATIO (Kaufman 1995) — er al momento de la señal');
  console.log('     0 = ruido puro / zigzag | 1 = tendencia limpia');
  console.log(sep);
  const erBuckets = [
    ['ER < 0.20  (ruido máx)', (t: TradeResult) => t.er < 0.20],
    ['ER 0.20–0.382',          (t: TradeResult) => t.er >= 0.20 && t.er < 0.382],
    ['ER 0.382–0.618',         (t: TradeResult) => t.er >= 0.382 && t.er < 0.618],
    ['ER 0.618–0.80',          (t: TradeResult) => t.er >= 0.618 && t.er < 0.80],
    ['ER > 0.80  (tendencia)', (t: TradeResult) => t.er >= 0.80],
  ] as [string, (t: TradeResult) => boolean][];
  for (const [label, fn] of erBuckets) console.log(fmtRow(label, oos.filter(fn)));

  // ── 6. Combinaciones AND ──────────────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [6] COMBINACIONES AND — mejores pares de indicadores (OOS)');
  console.log('     Solo condiciones que identifican trades MALOS (para vetar)');
  console.log(sep);

  type Cond = [(t: TradeResult) => boolean, string];
  const badConds: Cond[] = [
    [t => t.ciDelta > 6,    'ΔCI>+6'],
    [t => t.ciDelta > 12,   'ΔCI>+12'],
    [t => t.er < 0.382,     'ER<0.382'],
    [t => t.er < 0.20,      'ER<0.20'],
    [t => t.adxDelta < -1.5,'ΔADX<-1.5'],
    [t => t.ciNow > 61.8,   'CI>61.8'],
    [t => t.adxNow < 10,    'ADX<10'],
  ];

  const combos: { label: string; sub: TradeResult[] }[] = [];
  for (let a = 0; a < badConds.length; a++) {
    for (let b = a + 1; b < badConds.length; b++) {
      const [fnA, lblA] = badConds[a];
      const [fnB, lblB] = badConds[b];
      const sub = oos.filter(t => fnA(t) && fnB(t));
      if (sub.length >= 10) combos.push({ label: `${lblA} AND ${lblB}`, sub });
    }
  }
  // Ordenar por WR% ascendente (peores primero = mejores candidatos a vetar)
  combos.sort((a, b) => wrOf(a.sub) - wrOf(b.sub));
  for (const { label, sub } of combos.slice(0, 12)) {
    const w = wrOf(sub);
    const vetaBase = oos.length ? (sub.length / oos.length * 100).toFixed(1) : '0';
    const mejora   = wrOf(oos.filter(t => !combos[0].sub.includes(t))) - wrOf(oos);
    console.log(` ${label.padEnd(28)}  ${ic(w)} ${w.toFixed(1).padStart(5)}%  N=${String(sub.length).padStart(4)}  (${vetaBase}% del total)`);
  }

  // ── 7. Simulación veto combinado ──────────────────────────────────────────
  console.log('\n' + hdr);
  console.log(' [7] SIMULACIÓN — veto de la PEOR combinación AND encontrada');
  console.log(sep);

  if (combos.length > 0) {
    const worst = combos[0];
    const filtered = oos.filter(t => !worst.sub.includes(t));
    const wrBase   = wrOf(oos);
    const wrVeto   = wrOf(filtered);
    console.log(` Condición vetada: ${worst.label}`);
    console.log(` Sin veto: WR% ${wrBase.toFixed(1)}%  N=${oos.length}`);
    console.log(` Con veto: WR% ${wrVeto.toFixed(1)}%  N=${filtered.length}  (vetados: ${worst.sub.length}, ${(worst.sub.length/oos.length*100).toFixed(1)}%)`);
    console.log(` Mejora:   ${(wrVeto - wrBase) >= 0 ? '+' : ''}${(wrVeto - wrBase).toFixed(1)}pp`);
  }

  // ── 8. Tabla de pérdidas — en qué valores ocurren los SL ─────────────────
  console.log('\n' + hdr);
  console.log(' [8] DÓNDE OCURREN LAS PÉRDIDAS OOS — distribución de SL por indicador');
  console.log(sep);
  const losses = oos.filter(t => !t.win);
  console.log(` Total pérdidas OOS: ${losses.length} / ${oos.length} (${(losses.length/oos.length*100).toFixed(1)}%)\n`);

  const pctLoss = (sub: TradeResult[]) => {
    if (!losses.length) return '0.0';
    return (sub.filter(t => !t.win).length / losses.length * 100).toFixed(1);
  };

  console.log(' ER < 0.382 concentra: ' + pctLoss(oos.filter(t => t.er < 0.382)) + '% de las pérdidas');
  console.log(' ΔCI > +6   concentra: ' + pctLoss(oos.filter(t => t.ciDelta > 6)) + '% de las pérdidas');
  console.log(' ΔADX < -1.5 concentra: ' + pctLoss(oos.filter(t => t.adxDelta < -1.5)) + '% de las pérdidas');
  console.log(' CI > 61.8  concentra: ' + pctLoss(oos.filter(t => t.ciNow > 61.8)) + '% de las pérdidas');

  console.log('\n' + hdr);
  console.log(' FIN H50');
  console.log(hdr);
}

main().catch(console.error);
