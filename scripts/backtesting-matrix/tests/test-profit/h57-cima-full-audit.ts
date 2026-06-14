/**
 * h57-cima-full-audit.ts
 *
 * Auditoría completa del mecanismo CIMA.
 *
 * PREGUNTAS:
 *   1. ¿Qué componentes de la Lupa CIMA predicen WR realmente?
 *      (lhScore, rsi1hScore, peakPos, wickScore, macdScore — contribución individual)
 *   2. ¿El score actual ≥5 sigue siendo el threshold correcto?
 *   3. ¿El slope_3v gate (+5pp OOS de h56) es estable por símbolo?
 *   4. ¿Slope gate + score ≥ X dan mejor resultado que cada uno solo?
 *   5. ¿El mecanismo CIMA tiene look-ahead bias? (re-validación integridad)
 *
 * ESTRUCTURA:
 *   BLOQUE A — Distribución de score y WR por nivel (¿threshold correcto?)
 *   BLOQUE B — Contribución individual de cada componente Lupa
 *   BLOQUE C — Slope gate (h56) validado por símbolo (estabilidad)
 *   BLOQUE D — Combinaciones score × slope
 *   BLOQUE E — Conclusión: spec nuevo CIMA
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h57-cima-full-audit.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { evaluateLupaCima } from '../../framework/model/lupa-cima';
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

// ─── Tipos ─────────────────────────────────────────────────────────────────────

interface Trade {
  sym:      string;
  ts:       number;
  isOos:    boolean;
  win:      boolean;
  // Lupa breakdown
  score:       number;
  lhScore:     number;
  rsi1hScore:  number;
  peakPos:     number;
  wickScore:   number;
  macdScore:   number;
  isCardwell:  boolean;
  lhMagnitude: number;
  rsiPeak:     number;
  rsi1h:       number;
  // Slope gate (h56)
  drop1:    number;
  slope3v:  number;   // drop en 3 velas / 3
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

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

function wr(arr: Trade[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}
function fmt(n: number, d = 1): string {
  return isNaN(n) ? 'N/A' : n.toFixed(d) + '%';
}
function fmtN(n: number): string {
  return String(n).padStart(4);
}

// ─── Procesar símbolo ──────────────────────────────────────────────────────────

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,           TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,           TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const bb15m    = calcBB(bars15m.map(b => b.c));

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 3 >= bars15m.length) continue;

      const rsiNext  = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;

      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      const drop3 = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;

      // Gate B slope 1h (producción)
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

      // Calcular Lupa CIMA completa (incluyendo wickRatio)
      const bar   = bars15m[i];
      const range = bar.h - bar.l;
      const upperWick = bar.h - Math.max(bar.o, bar.c);
      const wickRatio = range > 0 ? upperWick / range : undefined;

      const lupa = evaluateLupaCima({
        rsiPeak:         m1Rsi,
        direction:       dir,
        prev1hExtreme:   prev1h,
        rsi1h:           signal.ctx1h.rsi,
        wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });

      if (!lupa.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      trades.push({
        sym,
        ts:      signal.ts,
        isOos:   signal.ts >= FROM_OOS,
        win:     sim.result === 'TP',
        score:       lupa.score,
        lhScore:     lupa.breakdown.lhScore,
        rsi1hScore:  lupa.breakdown.rsi1hScore,
        peakPos:     lupa.breakdown.peakPos,
        wickScore:   lupa.breakdown.wickScore,
        macdScore:   lupa.breakdown.macdScore,
        isCardwell:  lupa.isCardwell,
        lhMagnitude: lupa.lhMagnitude,
        rsiPeak:     m1Rsi,
        rsi1h:       signal.ctx1h.rsi,
        drop1,
        slope3v:     drop3 / 3,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h57 — CIMA Full Mechanism Audit\n');
  console.log(`Procesando ${SYMBOLS.length} símbolos...`);

  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    const trades = await processSym(sym);
    all.push(...trades);
    process.stdout.write('.');
  }
  console.log('\n');

  const oos = all.filter(t => t.isOos);
  const is_ = all.filter(t => !t.isOos);
  console.log(`IS  trades: ${is_.length}   WR=${fmt(wr(is_))}`);
  console.log(`OOS trades: ${oos.length}   WR=${fmt(wr(oos))}\n`);

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE A — Score distribution
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE A — Score Lupa CIMA (threshold actual ≥5)');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  Score    IS_N  IS_WR    OOS_N  OOS_WR   Stab');
  for (let s = 5; s <= 11; s++) {
    const isS  = is_.filter(t => t.score === s);
    const oosS = oos.filter(t => t.score === s);
    const stab = Math.abs(wr(isS) - wr(oosS)) < 5 ? '✓' : '⚠';
    console.log(
      `  score=${s}  ${fmtN(isS.length)}  ${fmt(wr(isS)).padStart(7)}` +
      `   ${fmtN(oosS.length)}  ${fmt(wr(oosS)).padStart(7)}   ${stab}`
    );
  }
  console.log('  ─────────────────────────────────────────────────────────────');
  for (const [label, minScore] of [['≥5', 5], ['≥6', 6], ['≥7', 7]] as [string, number][]) {
    const isS  = is_.filter(t => t.score >= minScore);
    const oosS = oos.filter(t => t.score >= minScore);
    const stab = Math.abs(wr(isS) - wr(oosS)) < 5 ? '✓' : '⚠';
    console.log(
      `  score${label}  ${fmtN(isS.length)}  ${fmt(wr(isS)).padStart(7)}` +
      `   ${fmtN(oosS.length)}  ${fmt(wr(oosS)).padStart(7)}   ${stab}`
    );
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE B — Contribución individual por componente
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE B — Contribución individual de componentes Lupa CIMA (OOS)');
  console.log('(¿cuánto mejora WR tener ese componente vs no tenerlo?)');
  console.log('═══════════════════════════════════════════════════════════════');

  const components: Array<{ name: string; fn: (t: Trade) => boolean }> = [
    { name: 'lhScore=0     (sin Cardwell)',    fn: t => t.lhScore === 0 },
    { name: 'lhScore=1     (lhMag 5-10pp)',    fn: t => t.lhScore === 1 },
    { name: 'lhScore=2     (lhMag 10-15pp)',   fn: t => t.lhScore === 2 },
    { name: 'lhScore=3     (lhMag >15pp)',     fn: t => t.lhScore === 3 },
    { name: '─────────────────────────────',   fn: () => false },
    { name: 'rsi1hScore=0  (RSI1h >50norm)',   fn: t => t.rsi1hScore === 0 },
    { name: 'rsi1hScore=1  (RSI1h ≤50norm)',   fn: t => t.rsi1hScore === 1 },
    { name: 'rsi1hScore=2  (RSI1h ≤45norm)',   fn: t => t.rsi1hScore === 2 },
    { name: 'rsi1hScore=3  (RSI1h ≤40norm)',   fn: t => t.rsi1hScore === 3 },
    { name: '─────────────────────────────',   fn: () => false },
    { name: 'peakPos=0     (pico >57norm)',    fn: t => t.peakPos === 0 },
    { name: 'peakPos=1     (pico 53-57norm)',  fn: t => t.peakPos === 1 },
    { name: 'peakPos=2     (pico <53norm)',    fn: t => t.peakPos === 2 },
    { name: '─────────────────────────────',   fn: () => false },
    { name: 'wickScore=0   (wick ≥0.35)',      fn: t => t.wickScore === 0 },
    { name: 'wickScore=1   (wick 0.20-0.35)',  fn: t => t.wickScore === 1 },
    { name: 'wickScore=2   (wick <0.20)',      fn: t => t.wickScore === 2 },
    { name: '─────────────────────────────',   fn: () => false },
    { name: 'macdScore=0   (sin combo)',       fn: t => t.macdScore === 0 },
    { name: 'macdScore=1   (ambos slopes<0)',  fn: t => t.macdScore === 1 },
  ];

  for (const c of components) {
    if (c.name.startsWith('─')) { console.log('  ' + c.name); continue; }
    const sub = oos.filter(c.fn);
    console.log(`  ${c.name.padEnd(32)} N=${fmtN(sub.length)}  WR=${fmt(wr(sub))}`);
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE C — Slope gate por símbolo (estabilidad h56)
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE C — Slope gate (slope3v ≥1.0) por símbolo (OOS)');
  console.log('Columnas: sym | base_N | base_WR | gated_N | gated_WR | Δpp | veto%');
  console.log('═══════════════════════════════════════════════════════════════');

  const syms = [...new Set(oos.map(t => t.sym))].sort();
  let symsBetter = 0, symsWorse = 0;
  for (const sym of syms) {
    const symTrades = oos.filter(t => t.sym === sym);
    if (symTrades.length < 5) continue;
    const gated  = symTrades.filter(t => t.slope3v >= 1.0);
    const vetoed = symTrades.filter(t => t.slope3v < 1.0);
    const base   = wr(symTrades);
    const gatedW = wr(gated);
    const delta  = gatedW - base;
    const vetoPct = (vetoed.length / symTrades.length * 100).toFixed(0);
    const trend = delta > 0.5 ? '↑' : delta < -0.5 ? '↓' : '=';
    if (delta > 0) symsBetter++; else symsWorse++;
    console.log(
      `  ${sym.replace('USDT','').padEnd(10)} ` +
      `N=${fmtN(symTrades.length)} WR=${fmt(base)} → ` +
      `N=${fmtN(gated.length)} WR=${fmt(gatedW)} ` +
      `Δ=${(delta >= 0 ? '+' : '') + delta.toFixed(1)}pp  veto=${vetoPct}%  ${trend}`
    );
  }
  console.log(`\n  Símbolos mejoran: ${symsBetter} | empeoran: ${symsWorse}`);

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE D — Combinaciones score × slope
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE D — Combinaciones Score × Slope gate (OOS)');
  console.log('═══════════════════════════════════════════════════════════════');

  const combos: Array<{ label: string; fn: (t: Trade) => boolean }> = [
    { label: 'score≥5  (base actual)',              fn: t => t.score >= 5 },
    { label: 'score≥5 + slope≥1.0',                fn: t => t.score >= 5 && t.slope3v >= 1.0 },
    { label: 'score≥5 + slope≥2.0',                fn: t => t.score >= 5 && t.slope3v >= 2.0 },
    { label: 'score≥6  ',                           fn: t => t.score >= 6 },
    { label: 'score≥6 + slope≥1.0',                fn: t => t.score >= 6 && t.slope3v >= 1.0 },
    { label: 'score≥7  ',                           fn: t => t.score >= 7 },
    { label: 'score≥7 + slope≥1.0',                fn: t => t.score >= 7 && t.slope3v >= 1.0 },
    { label: 'slope≥1.0 (solo slope, sin score)',  fn: t => t.slope3v >= 1.0 },
    { label: 'slope≥2.0 (solo slope, sin score)',  fn: t => t.slope3v >= 2.0 },
  ];

  const baseN  = oos.length;
  const baseWR = wr(oos);
  console.log(`  Base (score≥5 ya aplicado en colección):  N=${baseN}  WR=${fmt(baseWR)}\n`);
  for (const c of combos) {
    const sub = oos.filter(c.fn);
    const delta = wr(sub) - baseWR;
    const vetoPct = ((baseN - sub.length) / baseN * 100).toFixed(1);
    console.log(
      `  ${c.label.padEnd(38)} N=${fmtN(sub.length)}  WR=${fmt(wr(sub)).padStart(7)}  ` +
      `Δ=${(delta >= 0 ? '+' : '') + delta.toFixed(1)}pp  veto=${vetoPct}%`
    );
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE E — Cardwell gate (¿requerirlo binario mejora?)
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE E — Cardwell (isCardwell=true) como gate binario (OOS)');
  console.log('═══════════════════════════════════════════════════════════════');
  const withCardwell    = oos.filter(t => t.isCardwell);
  const withoutCardwell = oos.filter(t => !t.isCardwell);
  console.log(`  Con Cardwell     N=${fmtN(withCardwell.length)}  WR=${fmt(wr(withCardwell))}`);
  console.log(`  Sin Cardwell     N=${fmtN(withoutCardwell.length)}  WR=${fmt(wr(withoutCardwell))}`);
  console.log(`  Cardwell+slope≥1 N=${fmtN(oos.filter(t=>t.isCardwell&&t.slope3v>=1).length)}  WR=${fmt(wr(oos.filter(t=>t.isCardwell&&t.slope3v>=1)))}`);

  // ══════════════════════════════════════════════════════════════════════════════
  // BLOQUE F — Drop1 × slope combinado (¿el drop1 ≥5 es suficiente?)
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('BLOQUE F — Drop1 (1 vela) vs Slope3v — relación entre ambos');
  console.log('═══════════════════════════════════════════════════════════════');
  const matrix: Array<{ row: string; col: string; fn: (t: Trade) => boolean }> = [
    { row: 'drop1<3',  col: 'slope<1',  fn: t => t.drop1 < 3  && t.slope3v < 1.0 },
    { row: 'drop1<3',  col: 'slope≥1',  fn: t => t.drop1 < 3  && t.slope3v >= 1.0 },
    { row: 'drop1 3-5',col: 'slope<1',  fn: t => t.drop1 >= 3 && t.drop1 < 5 && t.slope3v < 1.0 },
    { row: 'drop1 3-5',col: 'slope≥1',  fn: t => t.drop1 >= 3 && t.drop1 < 5 && t.slope3v >= 1.0 },
    { row: 'drop1≥5',  col: 'slope<1',  fn: t => t.drop1 >= 5 && t.slope3v < 1.0 },
    { row: 'drop1≥5',  col: 'slope≥1',  fn: t => t.drop1 >= 5 && t.slope3v >= 1.0 },
  ];
  for (const m of matrix) {
    const sub = oos.filter(m.fn);
    console.log(`  ${(m.row + ' & ' + m.col).padEnd(22)} N=${fmtN(sub.length)}  WR=${fmt(wr(sub))}`);
  }

  // ══════════════════════════════════════════════════════════════════════════════
  // RESUMEN FINAL
  // ══════════════════════════════════════════════════════════════════════════════
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('RESUMEN — spec candidato CIMA v2');
  console.log('═══════════════════════════════════════════════════════════════');

  // El mejor combo sin sacrificar demasiado volumen
  const candidates = [
    { label: 'score≥5 (actual)',           fn: (t: Trade) => t.score >= 5 },
    { label: 'score≥5 + slope≥1.0',        fn: (t: Trade) => t.score >= 5 && t.slope3v >= 1.0 },
    { label: 'score≥5 + slope≥1.5',        fn: (t: Trade) => t.score >= 5 && t.slope3v >= 1.5 },
    { label: 'score≥5 + slope≥2.0',        fn: (t: Trade) => t.score >= 5 && t.slope3v >= 2.0 },
    { label: 'score≥6 + slope≥1.0',        fn: (t: Trade) => t.score >= 6 && t.slope3v >= 1.0 },
  ];
  for (const c of candidates) {
    const sub = oos.filter(c.fn);
    const delta  = wr(sub) - baseWR;
    const vetoPct = ((baseN - sub.length) / baseN * 100).toFixed(1);
    console.log(
      `  ${c.label.padEnd(30)} N=${fmtN(sub.length)}  WR=${fmt(wr(sub))}  ` +
      `Δ=${(delta >= 0 ? '+' : '') + delta.toFixed(1)}pp  veto=${vetoPct}%`
    );
  }
}

main().catch(console.error);
