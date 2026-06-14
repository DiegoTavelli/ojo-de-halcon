/**
 * h56-cima-drop-velocity.ts
 *
 * HIPÓTESIS: CIMA entra tarde en picos redondeados porque el drop se mide
 * en solo 1 vela (prevRsi - currentRsi ≥ 3pp). Un pico que baja despacio
 * califica igual que uno que cae limpio y rápido.
 *
 * ANÁLISIS:
 *   Para cada trade CIMA, calcular la velocidad real de bajada desde el pico:
 *   - drop1  = rsi[peak] - rsi[peak+1]  (como ahora — 1 vela)
 *   - drop3  = rsi[peak] - rsi[peak+3]  (3 velas = 45 min)
 *   - slope  = drop3 / 3                (pp por vela)
 *   - canlesFromPeak = velas desde el último máximo real antes del pico (búsqueda en ventana de 8)
 *
 *   Buckets de velocidad:
 *   [FAST]  slope ≥ 2.0 pp/vela  → caída limpia/lineal
 *   [MED]   slope 1.0–2.0
 *   [SLOW]  slope < 1.0 pp/vela  → redondeado / gradual
 *
 * PREGUNTA: ¿los SLOW tienen WR significativamente peor?
 * Si sí → filtrar CIMA por slope es el gate correcto.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h56-cima-drop-velocity.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const SLOT_4H  = 3_600_000 * 4;

interface Trade {
  sym:      string;
  ts:       number;
  isOos:    boolean;
  win:      boolean;
  rsiPeak:  number;
  drop1:    number;   // drop 1 vela (como en producción)
  drop3:    number;   // drop 3 velas
  slope:    number;   // drop3 / 3
  // Pico real: puede que el pico de 1 vela no sea el pico de la secuencia
  // (el RSI puede haber estado alto 2-3 velas antes de bajar)
  barsFromRealPeak: number;  // velas desde el pico real al momento de detección
  realPeakRsi:      number;  // RSI en el pico real (puede ser mayor que rsiPeak del detector)
  slopeFromReal:    number;  // (realPeakRsi - rsi[peak+1]) / (barsFromRealPeak + 1)
}

function findPrev1h(
  extremes: Rsi1hExtreme[],
  ts: number,
  lookbackMs = 16 * 3_600_000,
): Rsi1hExtreme | null {
  const cutoff = ts - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of extremes) {
    if (e.ts < ts && e.ts >= cutoff && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wrOf(arr: Trade[]): string {
  if (!arr.length) return 'N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,             TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,             TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3_600_000,   TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      // Solo zona CIMA
      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;

      if (i + 3 >= bars15m.length) continue;

      const rsiNext  = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;

      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      const drop3 = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;

      // Gate B slope 1h (igual que producción)
      const slotMs  = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      const prev1h = dir === 'SHORT'
        ? findPrev1h(peaks1h, signal.ts)
        : findPrev1h(troughs1h, signal.ts);

      const detected = detectCima(signal, drop1, prev1h, undefined,
        signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope);
      if (!detected?.fires) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // ── Buscar pico REAL en ventana de 8 velas hacia atrás ──────────────────
      // El detector marca el primer tick de bajada (prevRsi > currentRsi).
      // El pico real puede estar 1-4 velas antes si el RSI estuvo plano o redondeado.
      let realPeakIdx = i;
      let realPeakRsi = m1Rsi;
      const SEARCH_BACK = 8;
      for (let j = i - 1; j >= Math.max(0, i - SEARCH_BACK); j--) {
        const r = rsi15m[j];
        if (isNaN(r)) break;
        if (dir === 'SHORT' && r > realPeakRsi) { realPeakRsi = r; realPeakIdx = j; }
        if (dir === 'LONG'  && r < realPeakRsi) { realPeakRsi = r; realPeakIdx = j; }
      }
      const barsFromRealPeak = i - realPeakIdx;
      const slopeFromReal = barsFromRealPeak > 0
        ? (dir === 'SHORT' ? realPeakRsi - rsiNext : rsiNext - realPeakRsi) / (barsFromRealPeak + 1)
        : drop1;

      trades.push({
        sym,
        ts:      signal.ts,
        isOos:   signal.ts >= FROM_OOS,
        win:     sim.result === 'TP',
        rsiPeak: m1Rsi,
        drop1,
        drop3,
        slope:   drop3 / 3,
        barsFromRealPeak,
        realPeakRsi,
        slopeFromReal,
      });
    }
    return trades;
  } catch (e) {
    return [];
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h56 — CIMA drop velocity analysis\n');
  console.log(`Procesando ${SYMBOLS.length} símbolos...`);

  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    const trades = await processSym(sym);
    all.push(...trades);
    process.stdout.write('.');
  }
  console.log(`\n\nTotal trades CIMA: ${all.length}`);

  const oos = all.filter(t => t.isOos);
  console.log(`OOS trades: ${oos.length}\n`);

  // ── Distribución 1: drop1 (como en producción — 1 vela) ─────────────────────
  console.log('═══════════════════════════════════════════════════════');
  console.log('DIST 1 — Drop 1 vela (producción actual)');
  console.log('═══════════════════════════════════════════════════════');
  const drop1Buckets = [
    { label: 'drop1  3-5pp', fn: (t: Trade) => t.drop1 >= 3 && t.drop1 < 5 },
    { label: 'drop1  5-8pp', fn: (t: Trade) => t.drop1 >= 5 && t.drop1 < 8 },
    { label: 'drop1 ≥ 8pp',  fn: (t: Trade) => t.drop1 >= 8 },
  ];
  for (const b of drop1Buckets) {
    const sub = oos.filter(b.fn);
    console.log(`  ${b.label.padEnd(18)} N=${String(sub.length).padStart(4)}  WR=${wrOf(sub)}`);
  }

  // ── Distribución 2: slope 3 velas ───────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('DIST 2 — Slope 3 velas (drop3/3, pp/vela)');
  console.log('═══════════════════════════════════════════════════════');
  const slopeBuckets = [
    { label: 'SLOW   < 1.0', fn: (t: Trade) => t.slope < 1.0 },
    { label: 'MED  1.0-2.0', fn: (t: Trade) => t.slope >= 1.0 && t.slope < 2.0 },
    { label: 'FAST   ≥ 2.0', fn: (t: Trade) => t.slope >= 2.0 },
  ];
  for (const b of slopeBuckets) {
    const sub = oos.filter(b.fn);
    console.log(`  ${b.label.padEnd(18)} N=${String(sub.length).padStart(4)}  WR=${wrOf(sub)}`);
  }

  // ── Distribución 3: barsFromRealPeak ────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('DIST 3 — Velas desde el pico real al momento de detección');
  console.log('(0 = pico nítido, 3+ = redondeado / entrada tardía)');
  console.log('═══════════════════════════════════════════════════════');
  const peakBuckets = [
    { label: 'barsFromPeak=0', fn: (t: Trade) => t.barsFromRealPeak === 0 },
    { label: 'barsFromPeak=1', fn: (t: Trade) => t.barsFromRealPeak === 1 },
    { label: 'barsFromPeak=2', fn: (t: Trade) => t.barsFromRealPeak === 2 },
    { label: 'barsFromPeak≥3', fn: (t: Trade) => t.barsFromRealPeak >= 3 },
  ];
  for (const b of peakBuckets) {
    const sub = oos.filter(b.fn);
    console.log(`  ${b.label.padEnd(18)} N=${String(sub.length).padStart(4)}  WR=${wrOf(sub)}`);
  }

  // ── Distribución 4: slopeFromReal ───────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('DIST 4 — Slope desde pico REAL (pp/vela)');
  console.log('═══════════════════════════════════════════════════════');
  const slopeRealBuckets = [
    { label: 'SLOW   < 1.0', fn: (t: Trade) => t.slopeFromReal < 1.0 },
    { label: 'MED  1.0-2.0', fn: (t: Trade) => t.slopeFromReal >= 1.0 && t.slopeFromReal < 2.0 },
    { label: 'FAST   ≥ 2.0', fn: (t: Trade) => t.slopeFromReal >= 2.0 },
  ];
  for (const b of slopeRealBuckets) {
    const sub = oos.filter(b.fn);
    console.log(`  ${b.label.padEnd(18)} N=${String(sub.length).padStart(4)}  WR=${wrOf(sub)}`);
  }

  // ── Simulación de gate: veto si barsFromRealPeak ≥ 2 ───────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('GATE SIM — veto si barsFromRealPeak ≥ 2 (entrada tarde)');
  console.log('═══════════════════════════════════════════════════════');
  const passed  = oos.filter(t => t.barsFromRealPeak < 2);
  const vetoed  = oos.filter(t => t.barsFromRealPeak >= 2);
  const baseWr  = parseFloat(wrOf(oos));
  const gatedWr = parseFloat(wrOf(passed));
  console.log(`  Base:   N=${oos.length}  WR=${wrOf(oos)}`);
  console.log(`  Passed: N=${passed.length}  WR=${wrOf(passed)}  Δ=${(gatedWr - baseWr).toFixed(1)}pp`);
  console.log(`  Vetoed: N=${vetoed.length}  WR=${wrOf(vetoed)}  (${(vetoed.length/oos.length*100).toFixed(1)}% vetado)`);

  // ── Simulación de gate: veto si slope < 1.0 ─────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('GATE SIM — veto si slope3velas < 1.0 pp/vela (caída lenta)');
  console.log('═══════════════════════════════════════════════════════');
  const passedSlope = oos.filter(t => t.slope >= 1.0);
  const vetoedSlope = oos.filter(t => t.slope < 1.0);
  const gatedWrSlope = parseFloat(wrOf(passedSlope));
  console.log(`  Base:   N=${oos.length}  WR=${wrOf(oos)}`);
  console.log(`  Passed: N=${passedSlope.length}  WR=${wrOf(passedSlope)}  Δ=${(gatedWrSlope - baseWr).toFixed(1)}pp`);
  console.log(`  Vetoed: N=${vetoedSlope.length}  WR=${wrOf(vetoedSlope)}  (${(vetoedSlope.length/oos.length*100).toFixed(1)}% vetado)`);

  // ── Combo: barsFromPeak < 2 AND slope ≥ 1.0 ─────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════');
  console.log('GATE SIM — combo: barsFromPeak < 2 AND slope ≥ 1.0');
  console.log('═══════════════════════════════════════════════════════');
  const passedCombo = oos.filter(t => t.barsFromRealPeak < 2 && t.slope >= 1.0);
  const vetoedCombo = oos.filter(t => t.barsFromRealPeak >= 2 || t.slope < 1.0);
  const gatedWrCombo = parseFloat(wrOf(passedCombo));
  console.log(`  Base:   N=${oos.length}  WR=${wrOf(oos)}`);
  console.log(`  Passed: N=${passedCombo.length}  WR=${wrOf(passedCombo)}  Δ=${(gatedWrCombo - baseWr).toFixed(1)}pp`);
  console.log(`  Vetoed: N=${vetoedCombo.length}  WR=${wrOf(vetoedCombo)}  (${(vetoedCombo.length/oos.length*100).toFixed(1)}% vetado)`);
}

main().catch(console.error);
