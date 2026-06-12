/**
 * tests/test-profit/h24-m1b-matrix.ts
 *
 * Matriz completa de condiciones para M1B (RSI pico 15m en [55, 60)).
 *
 * CONTEXTO:
 *   M1A (RSI ≥60) tiene Lupa calibrada, WR 82.6%, funciona en producción.
 *   M1B (RSI [55,60)) nunca tuvo threshold propio — el score máximo es 3
 *   (RSI height da 0 porque empieza en ≥65) lo que impide pasar threshold 5-7.
 *   Nunca se backtestó en serio. Este test encuentra su edge real.
 *
 * VARIABLES EN LA MATRIZ:
 *   rsi1h:      ≤45 / ≤50 / ≤55 / ≤60 (qué tan bajista es el contexto 1h)
 *   S1:         BEAR / BEAR+NEUTRAL
 *   peakCount:  ≥0 (libre) / ≥1 / ≥2
 *   FreshGate:  on / off
 *   hInWindow:  libre / ≤1 (timing en ventana 4h)
 *
 *   Total combinaciones: 4 × 2 × 3 × 2 × 2 = 96
 *   Se muestran solo las combinaciones con N≥30 y WR≥72%.
 *   Top 15 por WR OOS.
 *
 * Además: tabla de distribución cruda (todas las M1B sin filtro) para ver el universo.
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h24-m1b-matrix.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import type { Candle } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

const SCANNER_WARMUP = 40;
const ATR_MULT       = 0.20;
const SL_FLOOR       = 0.5;
const MIN_N          = 30;
const MIN_WR_OOS     = 72.0;
const TOP_N          = 20;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Dimensiones de la matriz ─────────────────────────────────────────────────

const RSI1H_THRESHOLDS = [45, 50, 55, 60] as const;
const S1_MODES         = ['BEAR', 'BEAR+NEUTRAL'] as const;
const PEAK_MINS        = [0, 1, 2] as const;
const FG_MODES         = ['FG_ON', 'FG_OFF'] as const;
const H_MODES          = ['H_ANY', 'H_TIGHT'] as const;  // tight = hInWindow≤1

type Rsi1hT  = typeof RSI1H_THRESHOLDS[number];
type S1Mode  = typeof S1_MODES[number];
type PeakMin = typeof PEAK_MINS[number];
type FgMode  = typeof FG_MODES[number];
type HMode   = typeof H_MODES[number];

interface ComboKey {
  rsi1h:  Rsi1hT;
  s1:     S1Mode;
  peaks:  PeakMin;
  fg:     FgMode;
  h:      HMode;
}

function comboLabel(k: ComboKey): string {
  return `rsi1h≤${k.rsi1h} | ${k.s1.padEnd(12)} | peaks≥${k.peaks} | ${k.fg} | ${k.h}`;
}

// ─── Señal M1B raw ────────────────────────────────────────────────────────────

interface M1BSignal {
  ts: number;
  idx: number;
  m1Rsi: number;
  rsi1h: number;
  s1: string;
  peakCount: number;
  fgOk: boolean;
  hInWindow: number;
  ctx4h: any;
  ctx1h: any;
}

function detectM1B(
  bars15m: Candle[],
  map4h: Map<number, any>,
  map1h: Map<number, any>,
  rsi15m: number[],
): M1BSignal[] {
  const results: M1BSignal[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // M1B: pico local en [55, 60)
    if (!(rNow >= 55 && rNow < 60 && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // peakCount: picos RSI ≥55 en las últimas 20 velas
    let peakCount = 0;
    const start = Math.max(0, i - 20);
    for (let j = start + 1; j < i - 1; j++) {
      const r = rsi15m[j];
      if (isNaN(r) || isNaN(rsi15m[j-1]) || isNaN(rsi15m[j+1])) continue;
      if (r >= 55 && r > rsi15m[j-1] && r > rsi15m[j+1]) peakCount++;
    }

    results.push({
      ts, idx: i, m1Rsi: rNow,
      rsi1h: ctx1h.rsi,
      s1: ctx4h.s1,
      peakCount,
      fgOk: freshGateOk(ts, map1h, 'SHORT'),
      hInWindow: hourIn4hWindow(ts),
      ctx4h, ctx1h,
    });
  }

  return results;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number;
}

const mkB = (): Bucket => ({ n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0, sumPnl: 0 });

function addB(b: Bucket, win: boolean, slPct: number, isOos: boolean) {
  b.n++; if (win) b.wins++;
  b.sumPnl += win ? slPct : -slPct;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function stab(b: Bucket)  {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Generar todas las combinaciones ─────────────────────────────────────────

function allCombos(): ComboKey[] {
  const out: ComboKey[] = [];
  for (const rsi1h of RSI1H_THRESHOLDS)
    for (const s1 of S1_MODES)
      for (const peaks of PEAK_MINS)
        for (const fg of FG_MODES)
          for (const h of H_MODES)
            out.push({ rsi1h, s1, peaks, fg, h });
  return out;
}

function passes(sig: M1BSignal, k: ComboKey): boolean {
  if (sig.rsi1h > k.rsi1h) return false;
  if (k.s1 === 'BEAR' && sig.s1 !== 'BEAR') return false;
  if (k.s1 === 'BEAR+NEUTRAL' && sig.s1 !== 'BEAR' && sig.s1 !== 'NEUTRAL') return false;
  if (sig.peakCount < k.peaks) return false;
  if (k.fg === 'FG_ON' && !sig.fgOk) return false;
  if (k.h === 'H_TIGHT' && sig.hInWindow > 1) return false;
  return true;
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(90));
  console.log(' H24 — Matriz M1B: RSI pico 15m [55,60) — todas las combinaciones de condiciones');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log(' Variables: rsi1h(4) × S1(2) × peaks(3) × FreshGate(2) × hInWindow(2) = 96 combos');
  console.log('═'.repeat(90) + '\n');

  const combos   = allCombos();
  const buckets  = new Map<string, Bucket>();
  for (const k of combos) buckets.set(comboLabel(k), mkB());

  // Distribución cruda
  let totalM1B = 0;
  const rawDist: Record<string, number> = { BEAR: 0, NEUTRAL: 0, BULL: 0 };

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h  = build4hContextMap(bars4h);
    const map1h  = build1hContextMap(bars1h);
    const rsi15m = calcWilderRsi(bars15m.map(b => b.c));

    const signals = detectM1B(bars15m, map4h, map1h, rsi15m);
    totalM1B += signals.length;
    for (const s of signals) rawDist[s.s1] = (rawDist[s.s1] ?? 0) + 1;

    let simulated = 0;
    // Pre-simular todos los trades M1B de este símbolo
    const simCache = new Map<number, { win: boolean; slPct: number } | null>();
    for (const sig of signals) {
      const rawSig = {
        ts: sig.ts, dir: 'SHORT' as const, m1Idx: sig.idx,
        m1Bar: bars15m[sig.idx], m1Rsi: sig.m1Rsi,
        ctx4h: sig.ctx4h, ctx1h: sig.ctx1h,
        c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: sig.fgOk,
        hInWindow: sig.hInWindow, peakCount: sig.peakCount, score: 0,
      };
      const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') { simCache.set(sig.ts, null); continue; }
      simCache.set(sig.ts, {
        win: sim.result === 'TP',
        slPct: Math.max(sim.slDistPct, SL_FLOOR),
      });
      simulated++;
    }

    // Aplicar cada combo
    for (const sig of signals) {
      const res = simCache.get(sig.ts);
      if (!res) continue;
      const isOos = sig.ts >= FROM_OOS;
      for (const k of combos) {
        if (!passes(sig, k)) continue;
        addB(buckets.get(comboLabel(k))!, res.win, res.slPct, isOos);
      }
    }

    console.log(`M1B:${signals.length} sim:${simulated}`);
  }

  // ─── DISTRIBUCIÓN CRUDA ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(90));
  console.log(' UNIVERSO M1B CRUDO (RSI pico [55,60), sin filtros)');
  console.log('─'.repeat(90));
  console.log(`  Total señales M1B: ${totalM1B}  (${(totalM1B / SYMBOLS.length).toFixed(0)} avg por símbolo)`);
  console.log(`  Por S1: BEAR=${rawDist['BEAR'] ?? 0}  NEUTRAL=${rawDist['NEUTRAL'] ?? 0}  BULL=${rawDist['BULL'] ?? 0}`);

  // ─── TOP COMBOS ────────────────────────────────────────────────────────────

  const results: Array<{ key: string; b: Bucket }> = [];
  for (const [key, b] of buckets.entries()) {
    if (b.n < MIN_N) continue;
    if (oosWr(b) < MIN_WR_OOS) continue;
    results.push({ key, b });
  }

  // Ordenar por OOS WR desc, luego N desc como desempate
  results.sort((a, b) => {
    const d = oosWr(b.b) - oosWr(a.b);
    return d !== 0 ? d : b.b.n - a.b.n;
  });

  const top = results.slice(0, TOP_N);

  console.log('\n' + '═'.repeat(90));
  console.log(` TOP ${TOP_N} COMBINACIONES (N≥${MIN_N}, OOS WR≥${MIN_WR_OOS}%) — ordenado por OOS WR`);
  console.log('═'.repeat(90));
  console.log(
    '   N   │ WR%  │ IS WR │OOS WR │Stab│  EV%  │ Condiciones'
  );
  console.log('─'.repeat(90));

  if (top.length === 0) {
    console.log('  (ninguna combinación supera el umbral — reducir MIN_WR_OOS o MIN_N)');
  } else {
    for (const { key, b } of top) {
      console.log(
        ` ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(4)} │ ${isWr(b).toFixed(1).padStart(5)} │` +
        ` ${oosWr(b).toFixed(1).padStart(5)} │  ${stab(b)}  │` +
        ` ${evPct(b).toFixed(2).padStart(5)} │ ${key}`
      );
    }
  }
  console.log('─'.repeat(90));

  // ─── TABLA RESUMEN POR RSI1H ──────────────────────────────────────────────

  console.log('\n' + '═'.repeat(90));
  console.log(' RESUMEN: impacto del rsi1h threshold (BEAR, FG_ON, peaks≥1, H_ANY)');
  console.log('─'.repeat(90));
  console.log('  rsi1h≤ │   N   │  WR%  │ IS WR │ OOS WR │ Stab │  EV%');
  console.log('─'.repeat(90));

  for (const t of RSI1H_THRESHOLDS) {
    const key = comboLabel({ rsi1h: t, s1: 'BEAR', peaks: 1, fg: 'FG_ON', h: 'H_ANY' });
    const b   = buckets.get(key)!;
    console.log(
      `     ≤${t} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(5)} │ ${oosWr(b).toFixed(1).padStart(6)} │  ${stab(b)}  │` +
      ` ${evPct(b).toFixed(2).padStart(5)}`
    );
  }

  // ─── TABLA RESUMEN POR PEAKS ──────────────────────────────────────────────

  console.log('\n RESUMEN: impacto de peakCount (BEAR, FG_ON, rsi1h≤55, H_ANY)');
  console.log('─'.repeat(90));
  console.log('  peaks≥ │   N   │  WR%  │ IS WR │ OOS WR │ Stab │  EV%');
  console.log('─'.repeat(90));

  for (const p of PEAK_MINS) {
    const key = comboLabel({ rsi1h: 55, s1: 'BEAR', peaks: p, fg: 'FG_ON', h: 'H_ANY' });
    const b   = buckets.get(key)!;
    console.log(
      `      ≥${p} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(5)} │ ${oosWr(b).toFixed(1).padStart(6)} │  ${stab(b)}  │` +
      ` ${evPct(b).toFixed(2).padStart(5)}`
    );
  }

  console.log('\n REFERENCIA M1A (Mec A+B productivo):  N=419  WR=82.6%  OOS=81.1%  EV=0.62%');
  console.log('═'.repeat(90) + '\n');
}

run().catch(console.error);
