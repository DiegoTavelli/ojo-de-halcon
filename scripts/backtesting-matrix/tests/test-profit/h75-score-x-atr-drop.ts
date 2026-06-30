/**
 * h75 — Score CIMA × dropInATRs: ¿puede el ATR separar el score=3?
 *
 * Contexto:
 *   score=3 (BASE) → capitalRatio 0.70 → WR ~67% en h71
 *   score=4 (PREMIUM) → capitalRatio 1.00 → WR ~74% en h71
 *   h74 mostró: dropInATRs <4 → WR 70-77% | dropInATRs 12+ → WR 63%
 *
 * Hipótesis:
 *   score=3 + dropInATRs ≤4 → WR cercano a score=4 → podría ser PREMIUM
 *   score=3 + dropInATRs 12+ → WR degradado → podría ser DISCARD
 *   score=4 + dropInATRs 12+ → ¿también degrada o el score lo compensa?
 *
 * Grid: (score: 3 | 4 | 5) × (dropInATRs: 0-2 | 2-4 | 4-7 | 7-12 | 12+)
 *
 * Propuesta de nueva clasificación a validar:
 *   PREMIUM+  → score≥4 + dropInATRs ≤4      (los mejores)
 *   PREMIUM   → score≥4 + dropInATRs 4-12     (normal)
 *   BASE+     → score=3 + dropInATRs ≤4       (¿equivale a PREMIUM?)
 *   BASE      → score=3 + dropInATRs 4-12     (actual)
 *   DISCARD   → score=3 + dropInATRs >12  (¿peor que no entrar?)
 *
 * Solo SHORT (donde el patrón fue confirmado en h74).
 * 16 símbolos | OOS 2024-06-01 → 2025-12-31 | CIMA gate≥3
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h75-score-x-atr-drop.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi, calcAtr }               from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT',
  'LINKUSDT', 'AVAXUSDT', 'DOTUSDT', 'NEARUSDT', 'INJUSDT',
  'ARBUSDT', 'OPUSDT', 'LDOUSDT', 'WLDUSDT', 'RUNEUSDT', 'TIAUSDT',
];

const OOS_FROM   = new Date('2024-06-01').getTime();
const OOS_TO     = new Date('2025-12-31').getTime();
const CTX        = 90 * 86_400_000;
const FETCH_FROM = OOS_FROM - CTX;

const ATR_PARAMS = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;
const WIN_BARS   = 168;  // 30d en 4h

// ─── Ejes del grid ────────────────────────────────────────────────────────────

const SCORES = [3, 4, 5];  // scores posibles en CIMA V3a (max=4 con rsiScore+drop+lh)

const ATR_BANDS = [
  { label: '0–2 ATR',  min: 0,  max: 2  },
  { label: '2–4 ATR',  min: 2,  max: 4  },
  { label: '4–7 ATR',  min: 4,  max: 7  },
  { label: '7–12 ATR', min: 7,  max: 12 },
  { label: '12+ ATR',  min: 12, max: 9999 },
];
const NB = ATR_BANDS.length;

// ─── Cell ─────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });

function addCell(c: Cell, r: 'TP' | 'SL') {
  if (r === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
}
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.pnl / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;

function bIdx(atrUnits: number): number {
  for (let i = 0; i < ATR_BANDS.length; i++) {
    if (atrUnits >= ATR_BANDS[i].min && atrUnits < ATR_BANDS[i].max) return i;
  }
  return ATR_BANDS.length - 1;
}

// ─── Acumuladores globales ────────────────────────────────────────────────────

// grid[scoreIdx][atrBandIdx]
// scoreIdx: 0=score3, 1=score4, 2=score≥5 (si existe)
const grid: Cell[][] = SCORES.map(() => Array.from({ length: NB }, mkCell));

// Totales por score (sin filtro ATR)
const totByScore: Cell[] = SCORES.map(() => mkCell());

// También acumular las 5 nuevas categorías propuestas
const newCats = {
  premiumPlus:  mkCell(),  // score≥4 + ≤2 ATR
  premium:      mkCell(),  // score≥4 + 2-12 ATR
  basePlus:     mkCell(),  // score=3 + ≤4 ATR
  base:         mkCell(),  // score=3 + 4-12 ATR
  discard:      mkCell(),  // score=3 + 12+ ATR
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

function windowHigh(bars4h: Candle[], sigTs: number, nBars: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const startIdx = Math.max(0, endIdx - nBars + 1);
  const slice = bars4h.slice(startIdx, endIdx + 1);
  return Math.max(...slice.map(b => b.h));
}

function atr4hAt(bars4h: Candle[], sigTs: number): number {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const start = Math.max(0, endIdx - 30);
  const slice = bars4h.slice(start, endIdx + 1);
  const arr = calcAtr(slice, 14);
  return arr[arr.length - 1] ?? 0;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, OOS_TO),
  ]);
  if (b15m.length < 200) return;

  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs        = scanSignals(b15m, map4h, map1h, { from: OOS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;

    const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
    const ev_c     = evaluateCIMA(sig, prevPeak);
    if (!ev_c.gate) continue;

    const sim = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (sim.result === 'OPEN') continue;
    const result = sim.result as 'TP' | 'SL';

    const entry = sim.entryPrice;
    const high  = windowHigh(b4h, sig.ts, WIN_BARS);
    const atr4h = atr4hAt(b4h, sig.ts);
    const atrU  = atr4h > 0 ? Math.abs(entry - high) / atr4h : 0;
    const bi    = bIdx(atrU);
    const score = ev_c.score;

    const si = SCORES.indexOf(Math.min(score, 5));
    if (si >= 0) {
      addCell(grid[si][bi], result);
      addCell(totByScore[si], result);
    }

    // Nuevas categorías propuestas
    if (score >= 4) {
      if (atrU <= 2)         addCell(newCats.premiumPlus, result);
      else if (atrU <= 12)   addCell(newCats.premium,     result);
      else                   addCell(newCats.premium,     result);  // score≥4 siempre premium
    } else if (score === 3) {
      if (atrU <= 4)         addCell(newCats.basePlus,  result);
      else if (atrU <= 12)   addCell(newCats.base,      result);
      else                   addCell(newCats.discard,   result);
    }
  }
}

// ─── Formateo ─────────────────────────────────────────────────────────────────

function fCell(c: Cell, ref: number) {
  const n = nn(c);
  const w = wr(c);
  const d = !isNaN(w) && n > 0 ? w - ref : NaN;
  if (n === 0) return '    ─── ';
  const flag = w >= 74 ? '🔵' : w >= 70 ? '✅' : w >= 66 ? '⚠️' : '🚫';
  return `${(w.toFixed(1)+'%').padStart(6)} n=${String(n).padStart(5)} ${flag}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const SEP  = '─'.repeat(80);
  const SEP2 = '═'.repeat(80);

  console.log(`\nh75 — Score CIMA × dropInATRs | ¿puede el ATR separar el score=3?`);
  console.log(`  16 símbolos | OOS 2024-H2→2025 | CIMA gate≥3 | SHORT only\n`);

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}... `);
    await runSym(sym);
    process.stdout.write(`ok\n`);
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  console.log(`\n${SEP2}`);
  console.log(` h75 — GRID: Score × dropInATRs | OOS | 16 símbolos | CIMA SHORT`);
  console.log(`${SEP2}`);

  // Totales por score
  console.log(`\n Referencia (sin filtro ATR):`);
  for (let si = 0; si < SCORES.length; si++) {
    const c = totByScore[si];
    if (nn(c) === 0) continue;
    const tag = SCORES[si] === 3 ? 'BASE   ' : SCORES[si] === 4 ? 'PREMIUM' : 'SCORE5 ';
    console.log(`   score=${SCORES[si]} (${tag})  WR=${wr(c).toFixed(1)}%  n=${nn(c)}  EV=${ev(c).toFixed(3)}`);
  }

  // Grid principal
  console.log(`\n Grid score × ATR bands:`);
  console.log(SEP);
  const scoreLabels = ['score=3 (BASE)   ', 'score=4 (PREMIUM)', 'score=5 (ULTRA)  '];
  const refWRs      = SCORES.map((_, si) => wr(totByScore[si]));

  // Header
  let hdr = `  ${''.padEnd(18)} `;
  for (const b of ATR_BANDS) hdr += `  ${b.label.padEnd(20)}`;
  console.log(hdr);
  console.log(`  ${'─'.repeat(76)}`);

  for (let si = 0; si < SCORES.length; si++) {
    if (nn(totByScore[si]) === 0) continue;
    let row = `  ${scoreLabels[si]} `;
    for (let bi = 0; bi < NB; bi++) {
      row += `  ${fCell(grid[si][bi], refWRs[si]).padEnd(20)}`;
    }
    console.log(row);
  }

  // Columna ATR-total por score (para ver degradación)
  console.log(`\n Degradación por ATR band (WR — cada fila es un score):`);
  console.log(SEP);
  console.log(`  ${'Score'.padEnd(20)} ` + ATR_BANDS.map(b => b.label.padStart(9)).join('  '));
  console.log(`  ${'─'.repeat(72)}`);
  for (let si = 0; si < SCORES.length; si++) {
    if (nn(totByScore[si]) === 0) continue;
    let row = `  ${scoreLabels[si]} `;
    for (let bi = 0; bi < NB; bi++) {
      const c = grid[si][bi];
      row += `  ${nn(c) === 0 ? '   ─── ' : (wr(c).toFixed(1)+'%').padStart(7)}`;
    }
    console.log(row);
  }

  // Nuevas categorías
  console.log(`\n\n${SEP2}`);
  console.log(` h75 — NUEVA CLASIFICACIÓN PROPUESTA (5 tiers)`);
  console.log(`${SEP2}`);
  console.log(`  La idea: usar ATR drop para sub-dividir score=3 y mejorar capitalRatio`);
  console.log(SEP);
  console.log(`  ${'Tier'.padEnd(22)}  ${'n'.padStart(6)}  ${'WR%'.padStart(7)}  ${'EV'.padStart(7)}  Descripción`);
  console.log(`  ${'─'.repeat(72)}`);

  const cats = [
    { name: 'PREMIUM+ (score≥4 ≤2ATR)', c: newCats.premiumPlus,  desc: 'señal fuerte, precio fresco' },
    { name: 'PREMIUM  (score≥4 2-12ATR)', c: newCats.premium,    desc: 'señal fuerte, algo extendida' },
    { name: 'BASE+    (score=3 ≤4ATR)',   c: newCats.basePlus,   desc: '¿equivale a PREMIUM?' },
    { name: 'BASE     (score=3 4-12ATR)', c: newCats.base,       desc: 'zona actual completa' },
    { name: 'DISCARD  (score=3 >12ATR)',  c: newCats.discard,    desc: '¿mejor no entrar?' },
  ];

  for (const { name, c, desc } of cats) {
    const n = nn(c);
    const w = wr(c);
    const e = ev(c);
    const flag = isNaN(w) ? '─' : w >= 74 ? '🔵 PREMIUM' : w >= 70 ? '✅ buena' : w >= 66 ? '⚠️  media' : '🚫 baja';
    console.log(
      `  ${name.padEnd(28)}` +
      `  ${String(n).padStart(6)}` +
      `  ${isNaN(w) ? '    ─── ' : (w.toFixed(1)+'%').padStart(7)}` +
      `  ${isNaN(e) ? '    ─── ' : e.toFixed(3).padStart(7)}` +
      `  ${flag} — ${desc}`
    );
  }

  // Comparativa clave: BASE+ vs PREMIUM
  const bp = newCats.basePlus;
  const pm = newCats.premium;
  const pmp = newCats.premiumPlus;
  const disc = newCats.discard;

  console.log(`\n Conclusión clave:`);
  console.log(SEP);
  console.log(`  ¿BASE+ (score=3 drop≤4ATR) está cerca de PREMIUM (score≥4)?`);
  if (nn(bp) > 0 && nn(pm) > 0) {
    const delta = wr(bp) - wr(pm);
    console.log(`  BASE+: ${wr(bp).toFixed(1)}% | PREMIUM: ${wr(pm).toFixed(1)}% | Δ = ${delta.toFixed(1)}pp`);
    if (Math.abs(delta) <= 2) {
      console.log(`  → ✅ BASE+ y PREMIUM son equivalentes. Subir BASE+ a capitalRatio=1.00 es válido.`);
    } else if (delta > 2) {
      console.log(`  → 🔵 BASE+ SUPERA a PREMIUM. Señales score=3 frescas son las mejores.`);
    } else {
      console.log(`  → ❌ BASE+ es inferior a PREMIUM. El ATR solo no eleva el score=3.`);
    }
  }

  if (nn(disc) > 0) {
    const deltaD = wr(disc) - wr(newCats.base);
    console.log(`\n  ¿DISCARD (score=3 drop>12ATR) es peor que BASE normal?`);
    console.log(`  DISCARD: ${wr(disc).toFixed(1)}% | BASE: ${wr(newCats.base).toFixed(1)}% | Δ = ${deltaD.toFixed(1)}pp`);
    if (deltaD < -3) {
      console.log(`  → 🚫 DISCARD degrada ~${Math.abs(deltaD).toFixed(1)}pp. Tiene sentido descartar o reducir capital.`);
    } else {
      console.log(`  → ⚠️  La diferencia es pequeña. El descarte no está justificado estadísticamente.`);
    }
  }

  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
