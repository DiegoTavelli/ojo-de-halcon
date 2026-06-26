/**
 * tests/s1s2-matrix-sol.ts
 *
 * Matriz completa S1 (4h) + S2 (1h) sobre SOLUSDT.
 * Objetivo: identificar qué variables de capas superiores discriminan WR
 * en el simulador corregido (baseline: M1A 55.6%, CIMA 63.8%).
 *
 * Variables S1 (4h):
 *   - s1: ya es gate (BEAR), pero ver si fuerza del impulse importa
 *   - RSI 4h: nivel al momento de la señal
 *   - macdHist 4h: positivo/negativo
 *   - macdHistSlope 4h: creciendo/cayendo
 *
 * Variables S2 (1h) — existentes:
 *   - RSI 1h: nivel (ya en Lupa, pero ver distribución completa)
 *   - s1 1h: impulse state
 *   - macdHist 1h: dirección
 *   - macdHistSlope 1h: dirección
 *
 * Variables S2 (1h) — NUEVAS:
 *   - ADX 14: fuerza de tendencia (<20 débil, 20-30, 30+)
 *   - CI 14: Choppiness Index (<38.2 trending, 38.2-61.8, >61.8 choppy)
 *   - RSI Shape 1h: trajectory + shape (infraestructura aplicada a timeframe superior)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOL = 'SOLUSDT';
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;

// ─── Lupa gates ───────────────────────────────────────────────────────────────

function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}
function lupaCimaOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  return (norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0) + (drop1 >= 8 ? 1 : 0) >= 2;
}

// ─── ADX (Wilder, period 14) ──────────────────────────────────────────────────

function calcAdx(candles: Candle[], period = 14): number[] {
  const n   = candles.length;
  const adx = new Array<number>(n).fill(NaN);
  if (n < period * 2) return adx;

  const tr  = new Array<number>(n).fill(0);
  const pdm = new Array<number>(n).fill(0);
  const ndm = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    tr[i]  = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
    const up   = c.h - p.h;
    const down = p.l - c.l;
    pdm[i] = (up > down && up > 0) ? up : 0;
    ndm[i] = (down > up && down > 0) ? down : 0;
  }

  // Wilder smooth
  let tr14 = tr.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let pd14 = pdm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let nd14 = ndm.slice(1, period + 1).reduce((a, b) => a + b, 0);

  const dxArr: number[] = [];
  for (let i = period + 1; i < n; i++) {
    tr14 = tr14 - tr14 / period + tr[i];
    pd14 = pd14 - pd14 / period + pdm[i];
    nd14 = nd14 - nd14 / period + ndm[i];
    const diP = tr14 > 0 ? 100 * pd14 / tr14 : 0;
    const diN = tr14 > 0 ? 100 * nd14 / tr14 : 0;
    const sum = diP + diN;
    dxArr.push(sum > 0 ? 100 * Math.abs(diP - diN) / sum : 0);
  }

  // Smooth DX → ADX
  const offset = period + 1;
  let adxVal = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  adx[offset + period - 1] = adxVal;
  for (let i = period; i < dxArr.length; i++) {
    adxVal = (adxVal * (period - 1) + dxArr[i]) / period;
    adx[offset + i] = adxVal;
  }
  return adx;
}

// ─── Choppiness Index (period 14) ─────────────────────────────────────────────

function calcCi(candles: Candle[], period = 14): number[] {
  const n   = candles.length;
  const ci  = new Array<number>(n).fill(NaN);
  const tr  = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    tr[i] = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }
  const logN = Math.log10(period);
  for (let i = period; i < n; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const hh = Math.max(...slice.map(c => c.h));
    const ll = Math.min(...slice.map(c => c.l));
    const rng = hh - ll;
    if (rng <= 0) continue;
    const sumTr = tr.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0);
    ci[i] = 100 * Math.log10(sumTr / rng) / logN;
  }
  return ci;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; open: number; }
const mkB = (): Bucket => ({ tp: 0, sl: 0, open: 0 });
function addB(b: Bucket, r: string) { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; }
const nB  = (b: Bucket) => b.tp + b.sl + b.open;
const wrB = (b: Bucket) => nB(b) ? b.tp / nB(b) * 100 : NaN;

function fmtRow(label: string, b: Bucket, base: number): string {
  if (nB(b) < 15) return `  ${label.padEnd(36)} ─ (n=${nB(b)})`;
  const w = wrB(b);
  const d = w - base;
  const dStr = (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
  const flag = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '';
  return `  ${label.padEnd(36)} WR ${w.toFixed(1)}%  n=${String(nB(b)).padStart(4)}  ${dStr}${flag}`;
}

function printSection(title: string, map: Record<string, Bucket>, base: number) {
  console.log(`\n ── ${title}`);
  const entries = Object.entries(map).sort((a, b) => {
    const na = parseFloat(a[0]), nb = parseFloat(b[0]);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return wrB(b[1]) - wrB(a[1]);
  });
  for (const [k, v] of entries) console.log(fmtRow(k, v, base));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n  Descargando ${SYMBOL}...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);

  const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // Arrays para extractFeatures (M1A)
  const closes15m = b15m.map((c: Candle) => c.c);
  const rsi15m    = calcWilderRsi(closes15m, 14);
  const bb15m     = calcBB(closes15m);
  const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
  const s1Arr4h   = b4h.map((_: Candle, i: number) =>
    map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
  const bars4hTs  = b4h.map((c: Candle) => c.ts);

  // Indicadores 1h nuevos
  const adx1h  = calcAdx(b1h);
  const ci1h   = calcCi(b1h);
  const rsi1hA = calcWilderRsi(b1h.map((c: Candle) => c.c), 14);
  const ts1h   = b1h.map((c: Candle) => c.ts);

  // Helper: índice 1h dado timestamp 15m
  const SLOT1H = 3_600_000;
  function idx1h(ts15m: number): number {
    const slot = Math.floor(ts15m / SLOT1H) * SLOT1H;
    return ts1h.findIndex(t => t === slot);
  }

  console.log(`  ${sigs.length} señales scanner\n`);

  // Acumuladores por mecanismo
  type SectionMap = Record<string, Bucket>;
  function mkSections() {
    return {
      base: mkB(),
      // S1
      s1_4h:        {} as SectionMap,
      rsi4h:        {} as SectionMap,
      macdHist4h:   {} as SectionMap,
      macdSlope4h:  {} as SectionMap,
      // S2 existente
      rsi1h:        {} as SectionMap,
      s1_1h:        {} as SectionMap,
      macdHist1h:   {} as SectionMap,
      macdSlope1h:  {} as SectionMap,
      // S2 nuevo
      adx:          {} as SectionMap,
      ci:           {} as SectionMap,
      shape1hTraj:  {} as SectionMap,
      shape1hShape: {} as SectionMap,
    };
  }

  function acc(m: SectionMap, key: string, r: string) {
    if (!m[key]) m[key] = mkB();
    addB(m[key], r);
  }

  const M1A  = mkSections();
  const CIMA = mkSections();

  for (const sig of sigs) {
    const ctx1h  = sig.ctx1h as any;
    const ctx4h  = sig.ctx4h;
    const rsi1hV = ctx1h?.rsi ?? 50;
    const dir    = sig.dir;

    // Lupa gate
    if (sig.mechanism === 'M1A') {
      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft || !lupaM1AOk(ft.lupaScoreV3, rsi1hV, dir)) continue;
    } else if (sig.mechanism === 'CIMA') {
      if (!lupaCimaOk(rsi1hV, sig.effectiveDrop ?? 0, dir)) continue;
    } else continue;

    const r   = simulateTrade(sig, b15m).result;
    const sec = sig.mechanism === 'M1A' ? M1A : CIMA;
    addB(sec.base, r);

    // ── S1 (4h) ──────────────────────────────────────────────────────────────
    acc(sec.s1_4h,      ctx4h.s1,                                            r);

    const rsi4hNorm = dir === 'SHORT' ? ctx4h.rsi : 100 - ctx4h.rsi;
    const rsi4hBkt  = rsi4hNorm >= 65 ? 'A: ≥65 (OB 4h)' :
                      rsi4hNorm >= 55 ? 'B: 55-65'       :
                      rsi4hNorm >= 45 ? 'C: 45-55'       : 'D: <45';
    acc(sec.rsi4h, rsi4hBkt, r);

    acc(sec.macdHist4h,  ctx4h.macdHist > 0 ? 'positivo' : 'negativo',      r);
    acc(sec.macdSlope4h, ctx4h.macdHistSlope > 0 ? 'subiendo' : 'bajando',  r);

    // ── S2 (1h) — existente ──────────────────────────────────────────────────
    const rsi1hNorm = dir === 'SHORT' ? rsi1hV : 100 - rsi1hV;
    const rsi1hBkt  = rsi1hNorm <= 35 ? 'A: ≤35 (OS 1h)' :
                      rsi1hNorm <= 45 ? 'B: 36-45'        :
                      rsi1hNorm <= 55 ? 'C: 46-55'        :
                      rsi1hNorm <= 65 ? 'D: 56-65'        : 'E: >65';
    acc(sec.rsi1h, rsi1hBkt, r);

    acc(sec.s1_1h,      (ctx1h?.s1 ?? 'NEUTRAL'),                           r);
    acc(sec.macdHist1h, (ctx1h?.macdHist ?? 0) > 0 ? 'positivo' : 'negativo', r);
    acc(sec.macdSlope1h,(ctx1h?.macdHistSlope ?? 0) > 0 ? 'subiendo' : 'bajando', r);

    // ── S2 (1h) — nuevos ─────────────────────────────────────────────────────
    const i1h    = idx1h(sig.ts);
    const adxVal = i1h >= 0 ? adx1h[i1h] : NaN;
    const ciVal  = i1h >= 0 ? ci1h[i1h]  : NaN;

    if (!isNaN(adxVal)) {
      const adxBkt = adxVal >= 30 ? 'A: ≥30 (tendencia fuerte)' :
                     adxVal >= 20 ? 'B: 20-30 (tendencia)' :
                                    'C: <20 (débil/chop)';
      acc(sec.adx, adxBkt, r);
    }

    if (!isNaN(ciVal)) {
      const ciBkt = ciVal < 38.2 ? 'A: <38.2 (trending puro)' :
                    ciVal < 50   ? 'B: 38.2-50'               :
                    ciVal < 61.8 ? 'C: 50-61.8'               :
                                   'D: ≥61.8 (chop puro)';
      acc(sec.ci, ciBkt, r);
    }

    // RSI shape en 1h
    if (i1h >= 14) {
      const sh1h = computeRsiShapeContext(rsi1hA, i1h);
      acc(sec.shape1hTraj,  sh1h.trajectory, r);
      acc(sec.shape1hShape, sh1h.shape,      r);
    }
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  const SEP = '═'.repeat(64);

  for (const [mech, sec] of [['M1A', M1A], ['CIMA', CIMA]] as const) {
    const base = wrB(sec.base);
    console.log(`\n${SEP}`);
    console.log(` ${mech} — ${SYMBOL} | baseline WR ${base.toFixed(1)}%  n=${nB(sec.base)}`);
    console.log(`${SEP}`);

    printSection('S1 — impulse 4h',        sec.s1_4h,       base);
    printSection('S1 — RSI 4h (norm)',      sec.rsi4h,       base);
    printSection('S1 — MACD hist 4h',       sec.macdHist4h,  base);
    printSection('S1 — MACD slope 4h',      sec.macdSlope4h, base);
    printSection('S2 — RSI 1h (norm)',       sec.rsi1h,       base);
    printSection('S2 — impulse 1h',          sec.s1_1h,       base);
    printSection('S2 — MACD hist 1h',        sec.macdHist1h,  base);
    printSection('S2 — MACD slope 1h',       sec.macdSlope1h, base);
    printSection('S2 — ADX 14 (1h) NUEVO',   sec.adx,         base);
    printSection('S2 — CI 14 (1h) NUEVO',    sec.ci,          base);
    printSection('S2 — RSI shape 1h traj.', sec.shape1hTraj,  base);
    printSection('S2 — RSI shape 1h shape', sec.shape1hShape, base);
  }

  console.log(`\n${SEP}`);
  console.log(' ◄ = delta ≥5pp  · = delta ≥3pp');
  console.log('');
}

main().catch(console.error);
