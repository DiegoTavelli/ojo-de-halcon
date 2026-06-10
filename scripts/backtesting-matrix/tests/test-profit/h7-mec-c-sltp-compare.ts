/**
 * tests/test-profit/h7-mec-c-sltp-compare.ts
 *
 * Pregunta: ¿qué SL/TP usar en producción para Mec C?
 *
 * Compara tres configuraciones sobre las mismas señales Mec C (excluyendo
 * ventanas donde Mec A+lupa ya estaría en posición):
 *
 *   (1) ATR 4h × 0.20  — lo que usa el motor hoy (variable por trade)
 *   (2) Fijo 0.8% sym  — promedio alto histórico del sistema
 *   (3) Fijo 0.5% sym  — promedio conservador
 *
 * Para cada config se mide N, WR, EV (esperanza matemática por trade en % de capital),
 * SL promedio y distribución de resultado.
 *
 * Conclusión buscada: cuál config maximiza EV real sin depender de un SL muy amplio.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h7-mec-c-sltp-compare.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import {
  build4hContextMap, build1hContextMap,
  lookup4h, lookup1h,
} from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, calcAtrRatio, freshGateOk,
} from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import type { Candle, ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

// ─── Config ──────────────────────────────────────────────────────────────────

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const FROM_RECENT = new Date('2026-03-01T00:00:00Z').getTime();

// Mec C geometry params (validados en H4/H5/H6)
const DROP     = 48;
const WIN_H    = 4;
const WEAK_MIN = 52;

// Simulador ATR
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;   // floor compartido en todos los configs

// SL/TP fijos para configs 2 y 3
const FIXED_SL_08 = 0.8;
const FIXED_SL_05 = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface PeakMemory { rsi: number; ts: number; idx: number; dropMin: number }
interface ActiveWindow { entryIdx: number; exitIdx: number }

// Resultado de simular un trade con una config de SL/TP
interface SimResult { result: 'TP' | 'SL' | 'OPEN'; slPct: number }

// Bucket de estadísticas
interface Bucket {
  n: number; wins: number; losses: number; open: number;
  sumSl: number; sumSlWin: number; sumSlLoss: number;
}
const mk  = (): Bucket => ({ n: 0, wins: 0, losses: 0, open: 0, sumSl: 0, sumSlWin: 0, sumSlLoss: 0 });
function add(b: Bucket, sl: number, result: 'TP' | 'SL' | 'OPEN') {
  if (result === 'OPEN') { b.open++; return; }
  b.n++; b.sumSl += sl;
  if (result === 'TP') { b.wins++; b.sumSlWin += sl; }
  else                 { b.losses++; b.sumSlLoss += sl; }
}

// ─── Formatters ───────────────────────────────────────────────────────────────

const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
// EV simétrico 1:1 = (WR×2 - 1) × avg_sl
const ev  = (b: Bucket) => {
  if (b.n === 0) return '      -      ';
  const avgSl = b.sumSl / b.n;
  const v = (b.wins / b.n * 2 - 1) * avgSl;
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}% /trade`;
};
const avgSl = (b: Bucket) => b.n > 0 ? `${(b.sumSl / b.n).toFixed(3)}%` : '  -  ';

// ─── Lupa threshold (igual que H6) ───────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Simuladores ─────────────────────────────────────────────────────────────

/** Config 1 — ATR 4h × 0.20, floor SL_FLOOR, ventana 192 barras (48h) */
function simAtr(
  bar: Candle, dir: 'SHORT' | 'LONG', atr4h: number,
  bars15m: Candle[], entryIdx: number,
): SimResult {
  const entry   = bar.c;
  const extreme = dir === 'SHORT' ? bar.h : bar.l;
  const slDist  = Math.abs(extreme - entry) + atr4h * SIM_ATR_MULT;
  if (slDist <= 0) return { result: 'OPEN', slPct: 0 };
  const slPct = Math.max(slDist / entry * 100, SL_FLOOR);
  return simFixed(bar, dir, slPct, bars15m, entryIdx);
}

/** Config 2/3 — SL/TP fijo simétrico en % */
function simFixed(
  bar: Candle, dir: 'SHORT' | 'LONG', slPct: number,
  bars15m: Candle[], entryIdx: number,
): SimResult {
  const entry = bar.c;
  const tp = dir === 'SHORT' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100);
  const sl = dir === 'SHORT' ? entry * (1 + slPct / 100) : entry * (1 - slPct / 100);
  for (let j = entryIdx + 1; j < Math.min(entryIdx + 192, bars15m.length); j++) {
    const b = bars15m[j];
    if (dir === 'SHORT') {
      if (b.l <= tp) return { result: 'TP', slPct };
      if (b.h >= sl) return { result: 'SL', slPct };
    } else {
      if (b.h >= tp) return { result: 'TP', slPct };
      if (b.l <= sl) return { result: 'SL', slPct };
    }
  }
  return { result: 'OPEN', slPct };
}

// ─── Peak helpers ─────────────────────────────────────────────────────────────

function isLocalMax(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1];
}
function isLocalMin(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] < rsi[i-1] && rsi[i] < rsi[i+1];
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H7 — Mec C: comparativa SL/TP en producción');
  console.log(` Params: drop≤${DROP}  window=${WIN_H}h  weakMin≥${WEAK_MIN}`);
  console.log(' Configs:');
  console.log('   (1) ATR 4h × 0.20 + floor 0.5%  ← motor actual');
  console.log('   (2) Fijo 0.8% SL/TP simétrico');
  console.log('   (3) Fijo 0.5% SL/TP simétrico');
  console.log(' Período: 2024-06-01 → hoy | Excl. overlap Mec A+lupa');
  console.log('═'.repeat(72) + '\n');

  // Buckets por config — período completo
  const cfg1 = mk(); const cfg2 = mk(); const cfg3 = mk();

  // Buckets período reciente
  const cfg1r = mk(); const cfg2r = mk(); const cfg3r = mk();

  // Desglose SHORT/LONG por config (completo)
  const cfg1s = mk(); const cfg1l = mk();
  const cfg2s = mk(); const cfg2l = mk();
  const cfg3s = mk(); const cfg3l = mk();

  // Para distribución de SL ATR (config 1)
  const atrSlBuckets: number[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const closes = bars15m.map(b => b.c);
    const rsi    = calcWilderRsi(closes);
    const bb     = calcBB(closes);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── Fase 1: ventanas activas Mec A+lupa ──────────────────────────────────

    const activeWindows: ActiveWindow[] = [];

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi, bb, atrRatioArr, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const sim = simulateTrade(sig, bars15m, {
        atrMult: SIM_ATR_MULT,
        rrRatio: Math.max(probe.slDistPct, SL_FLOOR) / probe.slDistPct,
      });
      if (sim.result === 'OPEN') continue;
      activeWindows.push({ entryIdx: sig.m1Idx, exitIdx: sig.m1Idx + sim.bars });
    }

    // ── Fase 2: detectar Mec C y simular con 3 configs ───────────────────────

    const BARS_PER_H = 4;
    const lastM1: Record<'SHORT' | 'LONG', PeakMemory | null> = { SHORT: null, LONG: null };
    let symCount = 0;

    for (let i = 1; i < bars15m.length - 1; i++) {
      const bar    = bars15m[i];
      const rsiVal = rsi[i];
      if (isNaN(rsiVal)) continue;

      const ctx4h = lookup4h(bar.ts, map4h);
      const ctx1h = lookup1h(bar.ts, map1h);
      if (!ctx4h || !ctx1h) continue;

      // Actualizar dropMin
      for (const dir of ['SHORT', 'LONG'] as const) {
        const mem = lastM1[dir];
        if (!mem) continue;
        if (dir === 'SHORT' && rsiVal < mem.dropMin) mem.dropMin = rsiVal;
        if (dir === 'LONG'  && rsiVal > mem.dropMin) mem.dropMin = rsiVal;
      }

      // Registrar Peak1
      const prevRsi = rsi[i - 1];
      if (!isNaN(prevRsi)) {
        if (isLocalMax(rsi, i - 1) && prevRsi >= 60)
          lastM1['SHORT'] = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i - 1, dropMin: prevRsi };
        if (isLocalMin(rsi, i - 1) && prevRsi <= 40)
          lastM1['LONG']  = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i - 1, dropMin: prevRsi };
      }

      if (!isLocalMax(rsi, i - 1) && !isLocalMin(rsi, i - 1)) continue;
      if (bar.ts < FROM) continue;

      for (const dir of ['SHORT', 'LONG'] as const) {
        const mem = lastM1[dir];
        if (!mem) continue;

        const peak2Rsi = rsi[i - 1];
        if (isNaN(peak2Rsi)) continue;

        const isWeakPeak = dir === 'SHORT'
          ? isLocalMax(rsi, i - 1) && peak2Rsi < 60 && peak2Rsi < mem.rsi
          : isLocalMin(rsi, i - 1) && peak2Rsi > 40 && peak2Rsi > mem.rsi;
        if (!isWeakPeak) continue;

        const peak2InRange = dir === 'SHORT' ? peak2Rsi >= WEAK_MIN : peak2Rsi <= (100 - WEAK_MIN);
        if (!peak2InRange) continue;
        const dropOk = dir === 'SHORT' ? mem.dropMin <= DROP : mem.dropMin >= (100 - DROP);
        if (!dropOk) continue;
        if ((i - 1) - mem.idx > WIN_H * BARS_PER_H) continue;

        // Gates
        if (!freshGateOk(bars15m[i-1].ts, map1h, dir)) continue;
        const s1 = ctx4h.s1;
        if (dir === 'SHORT' && s1 !== 'BEAR' && s1 !== 'NEUTRAL') continue;
        if (dir === 'LONG'  && s1 !== 'BULL' && s1 !== 'NEUTRAL') continue;

        // Overlap check
        const peak2Idx = i - 1;
        const isOverlap = activeWindows.some(w => peak2Idx >= w.entryIdx && peak2Idx <= w.exitIdx);
        if (isOverlap) continue;

        // Consumir peak (una señal por Peak1)
        lastM1[dir] = null;

        const entryBar = bars15m[i - 1];
        const r1 = simAtr(entryBar, dir, ctx4h.atr, bars15m, i - 1);
        const r2 = simFixed(entryBar, dir, FIXED_SL_08, bars15m, i - 1);
        const r3 = simFixed(entryBar, dir, FIXED_SL_05, bars15m, i - 1);

        if (r1.result !== 'OPEN') {
          atrSlBuckets.push(r1.slPct);
          add(cfg1, r1.slPct, r1.result);
          if (dir === 'SHORT') add(cfg1s, r1.slPct, r1.result);
          else                 add(cfg1l, r1.slPct, r1.result);
          if (bar.ts >= FROM_RECENT) add(cfg1r, r1.slPct, r1.result);
        }
        if (r2.result !== 'OPEN') {
          add(cfg2, r2.slPct, r2.result);
          if (dir === 'SHORT') add(cfg2s, r2.slPct, r2.result);
          else                 add(cfg2l, r2.slPct, r2.result);
          if (bar.ts >= FROM_RECENT) add(cfg2r, r2.slPct, r2.result);
        }
        if (r3.result !== 'OPEN') {
          add(cfg3, r3.slPct, r3.result);
          if (dir === 'SHORT') add(cfg3s, r3.slPct, r3.result);
          else                 add(cfg3l, r3.slPct, r3.result);
          if (bar.ts >= FROM_RECENT) add(cfg3r, r3.slPct, r3.result);
        }

        symCount++;
      }
    }

    console.log(`cfg1=${cfg1.n}(${wr(cfg1)}) cfg2=${cfg2.n}(${wr(cfg2)}) cfg3=${cfg3.n}(${wr(cfg3)})`);
  }

  // ─── Distribución SL ATR ─────────────────────────────────────────────────

  const atrSlSorted = [...atrSlBuckets].sort((a, b) => a - b);
  const p25 = atrSlSorted[Math.floor(atrSlSorted.length * 0.25)] ?? 0;
  const p50 = atrSlSorted[Math.floor(atrSlSorted.length * 0.50)] ?? 0;
  const p75 = atrSlSorted[Math.floor(atrSlSorted.length * 0.75)] ?? 0;
  const p90 = atrSlSorted[Math.floor(atrSlSorted.length * 0.90)] ?? 0;
  const atrAvg = atrSlBuckets.length > 0 ? atrSlBuckets.reduce((a,b) => a+b, 0) / atrSlBuckets.length : 0;

  console.log('\n' + '═'.repeat(72));
  console.log(' TABLA PRINCIPAL — 2024-06-01 → hoy  (excluyendo overlap Mec A+lupa)\n');
  console.log('  Config                 N       WR       EV/trade    SL medio');
  console.log('  ' + '─'.repeat(60));

  function row(label: string, b: Bucket) {
    console.log(
      `  ${label.padEnd(22)} ${String(b.n).padStart(5)}   ${wr(b).padStart(6)}   ${ev(b).padStart(14)}   ${avgSl(b)}`
    );
  }

  row('(1) ATR 4h×0.20',   cfg1);
  row('  SHORT',            cfg1s);
  row('  LONG',             cfg1l);
  row('(2) Fijo 0.8% sym', cfg2);
  row('  SHORT',            cfg2s);
  row('  LONG',             cfg2l);
  row('(3) Fijo 0.5% sym', cfg3);
  row('  SHORT',            cfg3s);
  row('  LONG',             cfg3l);

  console.log('\n' + '─'.repeat(72));
  console.log(' PERÍODO RECIENTE — 2026-03-01 → hoy\n');
  row('(1) ATR 4h×0.20',   cfg1r);
  row('(2) Fijo 0.8% sym', cfg2r);
  row('(3) Fijo 0.5% sym', cfg3r);

  console.log('\n' + '─'.repeat(72));
  console.log(' DISTRIBUCIÓN SL con config ATR (muestra real del sistema)\n');
  console.log(`  Promedio: ${atrAvg.toFixed(3)}%`);
  console.log(`  p25: ${p25.toFixed(3)}%  p50: ${p50.toFixed(3)}%  p75: ${p75.toFixed(3)}%  p90: ${p90.toFixed(3)}%`);
  console.log(`  Rango: ${atrSlSorted[0]?.toFixed(3) ?? '-'}% → ${atrSlSorted[atrSlSorted.length - 1]?.toFixed(3) ?? '-'}%`);

  // ─── Análisis de sensibilidad ─────────────────────────────────────────────

  console.log('\n' + '─'.repeat(72));
  console.log(' ANÁLISIS DE SENSIBILIDAD — ¿qué config maximiza EV?\n');

  function evNum(b: Bucket): number {
    if (b.n === 0) return -Infinity;
    return (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  }

  const evs = [
    { label: 'ATR 4h×0.20', val: evNum(cfg1), wr: cfg1.wins / cfg1.n * 100 },
    { label: 'Fijo 0.8%',   val: evNum(cfg2), wr: cfg2.wins / cfg2.n * 100 },
    { label: 'Fijo 0.5%',   val: evNum(cfg3), wr: cfg3.wins / cfg3.n * 100 },
  ];
  const best = evs.reduce((a, b) => b.val > a.val ? b : a);

  for (const e of evs) {
    const mark = e.label === best.label ? ' ← MEJOR EV' : '';
    console.log(`  ${e.label.padEnd(14)}: EV=${e.val >= 0 ? '+' : ''}${e.val.toFixed(4)}%  WR=${e.wr.toFixed(1)}%${mark}`);
  }

  console.log('\n  Interpretación:');
  console.log('  • EV más alto = esperanza matemática por trade mayor');
  console.log('  • WR puede bajar con SL más ajustado pero EV puede subir si el WR se mantiene');
  console.log('  • Comparar también SL medio: SL más chico = más capital por trade = más riesgo absoluto');

  if (atrAvg > 0) {
    console.log(`\n  El SL ATR promedio fue ${atrAvg.toFixed(3)}%.`);
    if (atrAvg < 0.6) {
      console.log('  → ATR produce SL cercanos a 0.5% — las tres configs son similares en la práctica.');
    } else if (atrAvg > 1.0) {
      console.log('  → ATR produce SL > 1% en promedio — el SL fijo 0.8% es más conservador.');
      console.log('    Esto significa que la config ATR asume más riesgo pero puede dar WR más alto.');
    } else {
      console.log(`  → ATR promedio ${atrAvg.toFixed(2)}% está entre los dos fijos.`);
    }
  }

  console.log('\n' + '═'.repeat(72));
}

run().catch(console.error);
