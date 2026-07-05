/**
 * h139 — Validación combinada S1 scoring × S2 scoring
 *
 * Pregunta principal: ¿Son las 3 señales S2 ortogonales entre sí?
 *                     ¿Modula el nivel de S1 la calidad de S2?
 *
 * S1 score = macdVote(4h) + emaVote(4h)   ∈ [-4, +4]
 * S2 score SHORT = RPR(1w)≥60 + AvgRSI(20h)∈[50,60] + PeakDist(12h)∈[25,30]   ∈ [0,3]
 * S2 score LONG  = RPR(1d)≤10  + PeakDist(12h)∈[20,25] + Slope(5h)∈[-20,-15]  ∈ [0,3]
 *
 * Vistas de salida:
 *   A) S2 score marginal (sin filtro S1)  → ortogonalidad interna S2
 *   B) S1 gate solo (≥0/≥1/≥2/≥3/≥4)    → validación de S1 en este universo
 *   C) Tabla cruzada S1≥2 × S2 score      → interacción S1 alto potencia S2?
 *   D) Combinatorio final: 6 reglas        → qué threshold usar en producción
 *
 * 5 símbolos: SOLUSDT, ETHUSDT, BTCUSDT, ADAUSDT, XRPUSDT
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
} from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import {
  runTrigger,
  walkForward1m,
  DEFAULT_SIM_PARAMS,
} from '../framework/engine/sim-1m';
import {
  calcWilderRsi,
  calcRsiPercentileRank,
} from '../framework/indicators/index';

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BTCUSDT', 'ADAUSDT', 'XRPUSDT'];

const FROM = Date.UTC(2024, 5, 1);
const TO = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

// ── Parámetros de los instrumentos ────────────────────────────────────────────

// S1 scoring (validado h119)
const MACD_HIST_NEAR_ZERO = 0; // histograma > 0 = positivo

// S2 señales SHORT (validadas h137/h138)
const RPR_WEEKLY_LB = 120; // ~1 semana de barras 1h
const RPR_WEEKLY_MIN = 60; // percentil ≥60 → techo construido lentamente
const AVG_RSI_BARS = 20;
const AVG_RSI_LO = 50;
const AVG_RSI_HI = 60;
const PEAK_DIST_BARS = 12;
const PEAK_SHORT_LO = 25;
const PEAK_SHORT_HI = 30;

// S2 señales LONG (validadas h137/h138)
const RPR_DAILY_LB = 24; // ~1 día de barras 1h
const RPR_DAILY_MAX = 10; // percentil ≤10 → suelo diario
const PEAK_LONG_LO = 20;
const PEAK_LONG_HI = 25;
const SLOPE_BARS = 5;
const SLOPE_LONG_LO = -20;
const SLOPE_LONG_HI = -15;

const H4 = 14_400_000;
const H1 = 3_600_000;

function alignTo4h(ts: number): number {
  return Math.floor(ts / H4) * H4;
}
function alignTo1h(ts: number): number {
  return Math.floor(ts / H1) * H1;
}

// ── S1 scoring (idéntico a h119/h138) ─────────────────────────────────────────

function macdVoteS1(
  hist: number,
  histSlope: number,
  emaSlope: number,
  dir: 'SHORT' | 'LONG',
): number {
  const histDown = histSlope < 0;
  const emaDown = emaSlope < 0;
  if (dir === 'SHORT') {
    if (histDown && emaDown) return +2;
    if (histDown) return +1;
    if (!histDown && !emaDown) return -2;
    return -1;
  } else {
    if (!histDown && !emaDown) return +2;
    if (!histDown) return +1;
    if (histDown && emaDown) return -2;
    return -1;
  }
}

function emaVoteS1(
  distPct: number,
  emaSlope: number,
  dir: 'SHORT' | 'LONG',
): number {
  // precio < EMA → +1 SHORT; EMA slope bajando → +1 SHORT
  if (dir === 'SHORT') {
    return (distPct < 0 ? 1 : -1) + (emaSlope < 0 ? 1 : -1);
  } else {
    return (distPct > 0 ? 1 : -1) + (emaSlope > 0 ? 1 : -1);
  }
}

function calcS1Score(ctx4h: any, dir: 'SHORT' | 'LONG'): number {
  const mv = macdVoteS1(
    ctx4h.macdHist,
    ctx4h.macdHistSlope,
    ctx4h.ema4hSlope,
    dir,
  );
  const ev = emaVoteS1(ctx4h.ema4hDistPct, ctx4h.ema4hSlope, dir);
  return mv + ev;
}

// ── S2 scoring ────────────────────────────────────────────────────────────────

function calcPeakDist(rsi: number[], i: number): number {
  if (i < PEAK_DIST_BARS) return NaN;
  let peak = -Infinity;
  for (let j = i - PEAK_DIST_BARS; j <= i; j++) {
    if (!isNaN(rsi[j]) && rsi[j] > peak) peak = rsi[j];
  }
  return peak - rsi[i];
}

function calcSlope5(rsi: number[], i: number): number {
  if (i < SLOPE_BARS) return NaN;
  return rsi[i] - rsi[i - SLOPE_BARS];
}

function calcAvgRsi(rsi: number[], i: number): number {
  if (i < AVG_RSI_BARS) return NaN;
  let sum = 0;
  for (let j = i - AVG_RSI_BARS + 1; j <= i; j++) sum += rsi[j];
  return sum / AVG_RSI_BARS;
}

// rprWeeklyArr y rprDailyArr se pre-computan por símbolo antes del loop de señales
function calcS2ScoreShort(
  rsi1hArr: number[],
  rprWeeklyArr: number[],
  i: number,
): number {
  const rprW = rprWeeklyArr[i];
  const avgRsi = calcAvgRsi(rsi1hArr, i);
  const peak = calcPeakDist(rsi1hArr, i);

  const b0 = !isNaN(rprW) && rprW >= RPR_WEEKLY_MIN;
  const b1 = !isNaN(avgRsi) && avgRsi >= AVG_RSI_LO && avgRsi < AVG_RSI_HI;
  const b2 = !isNaN(peak) && peak >= PEAK_SHORT_LO && peak < PEAK_SHORT_HI;
  return (b0 ? 1 : 0) + (b1 ? 1 : 0) + (b2 ? 1 : 0);
}

function calcS2ScoreLong(
  rsi1hArr: number[],
  rprDailyArr: number[],
  i: number,
): number {
  const rprD = rprDailyArr[i];
  const peak = calcPeakDist(rsi1hArr, i);
  const slope = calcSlope5(rsi1hArr, i);

  const b0 = !isNaN(rprD) && rprD <= RPR_DAILY_MAX;
  const b1 = !isNaN(peak) && peak >= PEAK_LONG_LO && peak < PEAK_LONG_HI;
  const b2 = !isNaN(slope) && slope >= SLOPE_LONG_LO && slope < SLOPE_LONG_HI;
  return (b0 ? 1 : 0) + (b1 ? 1 : 0) + (b2 ? 1 : 0);
}

// ── Estructuras de acumulación ────────────────────────────────────────────────

interface Cell {
  n: number;
  win: number;
}
const nc = (): Cell => ({ n: 0, win: 0 });
function addCell(c: Cell, outcome: string) {
  c.n++;
  if (outcome === 'TP' || outcome === 'LOCK') c.win++;
}
const wr = (c: Cell): string =>
  c.n < 5
    ? `   n<5  `
    : `${((c.win / c.n) * 100).toFixed(1).padStart(5)}%  N=${String(c.n).padStart(4)}`;

function ev(c: Cell, rr = 1.2): string {
  if (c.n < 5) return '   ---  ';
  const w = c.win / c.n;
  return (w * rr - (1 - w) * 1).toFixed(3);
}

// Tabla vista A: s2Score 0/1/2/3, sin filtro S1 — agrupado
interface ViewA {
  short: Cell[]; // índice = s2Score 0..3
  long: Cell[];
}

// Tabla vista B: s1Score como threshold ≥X — agrupado
interface ViewB {
  short: Cell[]; // índice 0..5 = umbral 0,1,2,3,4 (s1≥0..s1≥4)
  long: Cell[];
}

// Tabla vista C: s1≥2 × s2Score — agrupado
interface ViewC {
  withS1: Cell[]; // s1≥2, s2Score 0..3
  noS1: Cell[]; // s1<2,  s2Score 0..3
}

// Vista D: 6 combinaciones finales — agrupado
interface ViewD {
  baseline: Cell;
  s1only: Cell; // s1≥2
  s2only: Cell; // s2≥1
  s1s2: Cell; // s1≥2 + s2≥1
  s1s2strong: Cell; // s1≥2 + s2≥2
  s1s2max: Cell; // s1≥2 + s2≥3
  s1highS2any: Cell; // s1≥3 + s2≥1
  s1highS2strong: Cell; // s1≥3 + s2≥2
}

function makeViewD(): ViewD {
  return {
    baseline: nc(),
    s1only: nc(),
    s2only: nc(),
    s1s2: nc(),
    s1s2strong: nc(),
    s1s2max: nc(),
    s1highS2any: nc(),
    s1highS2strong: nc(),
  };
}

// Acumuladores globales (suma de símbolos)
const gA_short: Cell[] = [nc(), nc(), nc(), nc()];
const gA_long: Cell[] = [nc(), nc(), nc(), nc()];
const gB_short: Cell[] = [nc(), nc(), nc(), nc(), nc()]; // thresholds 0,1,2,3,4
const gB_long: Cell[] = [nc(), nc(), nc(), nc(), nc()];
const gC_with_short: Cell[] = [nc(), nc(), nc(), nc()];
const gC_no_short: Cell[] = [nc(), nc(), nc(), nc()];
const gC_with_long: Cell[] = [nc(), nc(), nc(), nc()];
const gC_no_long: Cell[] = [nc(), nc(), nc(), nc()];
const gD_short: ViewD = makeViewD();
const gD_long: ViewD = makeViewD();

// ── Por símbolo ────────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h', FROM, TO, true),
    fetchCandles(symbol, '1h', FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) {
    console.log(`  ${symbol}: sin datos, saltando`);
    return;
  }

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  const rsi1hArr = calcWilderRsi(c1h.map((b) => b.c));
  const rprWeeklyArr = calcRsiPercentileRank(rsi1hArr, RPR_WEEKLY_LB);
  const rprDailyArr = calcRsiPercentileRank(rsi1hArr, RPR_DAILY_LB);

  // lookup timestamp → índice en array 1h
  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  const signals = scanSignals(c15m, map4h, map1h);

  let processed = 0;
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (sig.ts < busyUntil) continue;

    // ── Índice en el array 1h (última cerrada antes de la señal) ──────────
    const ts1h = alignTo1h(sig.ts - H1);
    const idx1h = ts1hToIdx.get(ts1h);
    if (idx1h === undefined) continue;
    if (idx1h < Math.max(RPR_WEEKLY_LB, AVG_RSI_BARS, PEAK_DIST_BARS)) continue;

    // ── S1 score ────────────────────────────────────────────────────────────
    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;
    const s1 = calcS1Score(ctx4h, sig.dir);

    // ── S2 score ────────────────────────────────────────────────────────────
    const s2Score =
      sig.dir === 'SHORT'
        ? calcS2ScoreShort(rsi1hArr, rprWeeklyArr, idx1h)
        : calcS2ScoreLong(rsi1hArr, rprDailyArr, idx1h);

    // ── Simular trade ────────────────────────────────────────────────────────
    const trigRes = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!trigRes || trigRes.result !== 'ENTERED') continue;
    const simRes = walkForward1m(
      sig.dir,
      trigRes.fillPrice,
      trigRes.fillTs,
      trigRes.slPrice,
      trigRes.tpPrice,
      c1m,
      DEFAULT_SIM_PARAMS,
    );
    if (!simRes || simRes.outcome === 'OPEN') continue;
    const outcome = simRes.outcome;
    busyUntil = simRes.exitTs ?? 0;

    processed++;

    // ── Acumular vistas ─────────────────────────────────────────────────────

    // Vista A (S2 marginal)
    if (sig.dir === 'SHORT') addCell(gA_short[s2Score], outcome);
    else addCell(gA_long[s2Score], outcome);

    // ── Acumular Vista B (S1 thresholds) ────────────────────────────────────
    const thresholds = [0, 1, 2, 3, 4];
    for (let t = 0; t < thresholds.length; t++) {
      if (sig.dir === 'SHORT' && s1 >= thresholds[t])
        addCell(gB_short[t], outcome);
      if (sig.dir === 'LONG' && s1 >= thresholds[t])
        addCell(gB_long[t], outcome);
    }

    // ── Acumular Vista C (S1≥2 × S2) ────────────────────────────────────────
    const hasS1 = s1 >= 2;
    if (sig.dir === 'SHORT') {
      if (hasS1) addCell(gC_with_short[s2Score], outcome);
      else addCell(gC_no_short[s2Score], outcome);
    } else {
      if (hasS1) addCell(gC_with_long[s2Score], outcome);
      else addCell(gC_no_long[s2Score], outcome);
    }

    // ── Acumular Vista D (combinaciones finales) ─────────────────────────────
    const d = sig.dir === 'SHORT' ? gD_short : gD_long;
    addCell(d.baseline, outcome);
    if (s1 >= 2) addCell(d.s1only, outcome);
    if (s2Score >= 1) addCell(d.s2only, outcome);
    if (s1 >= 2 && s2Score >= 1) addCell(d.s1s2, outcome);
    if (s1 >= 2 && s2Score >= 2) addCell(d.s1s2strong, outcome);
    if (s1 >= 2 && s2Score >= 3) addCell(d.s1s2max, outcome);
    if (s1 >= 3 && s2Score >= 1) addCell(d.s1highS2any, outcome);
    if (s1 >= 3 && s2Score >= 2) addCell(d.s1highS2strong, outcome);
  }

  const oosCount = signals.filter((s) => s.ts >= OOS_FROM).length;
  console.log(`  ${symbol}: ${oosCount} señales OOS → ${processed} simuladas`);
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h139 — S1 × S2 Combined Validation');
  console.log(`Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(`IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(
      `[${SYMBOLS.indexOf(sym) + 1}/${SYMBOLS.length}] ${sym}... `,
    );
    await runSymbol(sym);
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // VISTA A — S2 score marginal (sin filtro S1)
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(72));
  console.log(' VISTA A — S2 score marginal (sin filtro S1)');
  console.log('═'.repeat(72));
  console.log(' Score │          SHORT                 │          LONG');
  console.log(
    ' ──────┼────────────────────────────────┼───────────────────────────────',
  );
  for (let s = 0; s <= 3; s++) {
    const label =
      s === 0 ? 'S2=0  ' : s === 1 ? 'S2=1  ' : s === 2 ? 'S2=2  ' : 'S2=3  ';
    const sh = gA_short[s];
    const lo = gA_long[s];
    console.log(
      ` ${label} │  ${wr(sh)}  EV=${ev(sh)}  │  ${wr(lo)}  EV=${ev(lo)}`,
    );
  }
  const baseS = gA_short.reduce(
    (a, c) => ({ n: a.n + c.n, win: a.win + c.win }),
    nc(),
  );
  const baseL = gA_long.reduce(
    (a, c) => ({ n: a.n + c.n, win: a.win + c.win }),
    nc(),
  );
  console.log(
    ' ──────┼────────────────────────────────┼───────────────────────────────',
  );
  console.log(
    ` base  │  ${wr(baseS)}  EV=${ev(baseS)}  │  ${wr(baseL)}  EV=${ev(baseL)}`,
  );
  console.log(
    '\nSeñales S2 SHORT: RPR(1w)≥60 | AvgRSI(20h)[50-60] | PeakDist(12h)[25-30]',
  );
  console.log(
    'Señales S2 LONG:  RPR(1d)≤10 | PeakDist(12h)[20-25] | Slope(5h)[-20,-15]',
  );

  // ══════════════════════════════════════════════════════════════════════════════
  // VISTA B — S1 score thresholds (sin filtro S2)
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(72));
  console.log(' VISTA B — S1 gate solo (sin filtro S2)');
  console.log('═'.repeat(72));
  console.log(' Umbral│          SHORT                 │          LONG');
  console.log(
    ' ──────┼────────────────────────────────┼───────────────────────────────',
  );
  const labels = ['s1≥0', 's1≥1', 's1≥2', 's1≥3', 's1≥4'];
  for (let t = 0; t < labels.length; t++) {
    const sh = gB_short[t];
    const lo = gB_long[t];
    console.log(
      ` ${labels[t]}  │  ${wr(sh)}  EV=${ev(sh)}  │  ${wr(lo)}  EV=${ev(lo)}`,
    );
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // VISTA C — S1≥2 × S2 score
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(80));
  console.log(' VISTA C — Interacción S1≥2 × S2 score');
  console.log('═'.repeat(80));
  console.log('\nSHORT:');
  console.log(' Score │  con S1≥2                      │  sin S1 (S1<2)');
  console.log(
    ' ──────┼────────────────────────────────┼───────────────────────────────',
  );
  for (let s = 0; s <= 3; s++) {
    const with_ = gC_with_short[s];
    const no_ = gC_no_short[s];
    console.log(
      ` S2=${s}   │  ${wr(with_)}  EV=${ev(with_)}  │  ${wr(no_)}  EV=${ev(no_)}`,
    );
  }
  console.log('\nLONG:');
  console.log(' Score │  con S1≥2                      │  sin S1 (S1<2)');
  console.log(
    ' ──────┼────────────────────────────────┼───────────────────────────────',
  );
  for (let s = 0; s <= 3; s++) {
    const with_ = gC_with_long[s];
    const no_ = gC_no_long[s];
    console.log(
      ` S2=${s}   │  ${wr(with_)}  EV=${ev(with_)}  │  ${wr(no_)}  EV=${ev(no_)}`,
    );
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // VISTA D — Comparativa final: combinaciones candidatas a producción
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(72));
  console.log(' VISTA D — Combinaciones candidatas a producción');
  console.log('═'.repeat(72));
  console.log(
    ' Regla          │          SHORT                 │          LONG',
  );
  console.log(
    ' ───────────────┼────────────────────────────────┼───────────────────────────────',
  );

  const rules: Array<{ label: string; dsh: Cell; dlo: Cell }> = [
    { label: 'baseline      ', dsh: gD_short.baseline, dlo: gD_long.baseline },
    { label: 'S1≥2          ', dsh: gD_short.s1only, dlo: gD_long.s1only },
    { label: 'S2≥1          ', dsh: gD_short.s2only, dlo: gD_long.s2only },
    { label: 'S1≥2 + S2≥1   ', dsh: gD_short.s1s2, dlo: gD_long.s1s2 },
    {
      label: 'S1≥2 + S2≥2   ',
      dsh: gD_short.s1s2strong,
      dlo: gD_long.s1s2strong,
    },
    { label: 'S1≥2 + S2≥3   ', dsh: gD_short.s1s2max, dlo: gD_long.s1s2max },
    {
      label: 'S1≥3 + S2≥1   ',
      dsh: gD_short.s1highS2any,
      dlo: gD_long.s1highS2any,
    },
    {
      label: 'S1≥3 + S2≥2   ',
      dsh: gD_short.s1highS2strong,
      dlo: gD_long.s1highS2strong,
    },
  ];
  for (const r of rules) {
    console.log(
      ` ${r.label} │  ${wr(r.dsh)}  EV=${ev(r.dsh)}  │  ${wr(r.dlo)}  EV=${ev(r.dlo)}`,
    );
  }
  console.log('\nFIN h139');
}

main().catch(console.error);
