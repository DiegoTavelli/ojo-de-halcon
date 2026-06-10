/**
 * tests/test-profit/h8-entry-price-gap.ts
 *
 * Pregunta: ¿cuánto cuesta el gap de precio de entrada en Mec C?
 *
 * El backtest (H6/H7) entra al cierre del peak2Bar (bar i-1).
 * Producción entra al cierre de la barra siguiente (bar i) — una vela 15m después.
 *
 * Para SHORT: peak2 es máximo local → bar siguiente cerró más bajo → backtest era optimista.
 * Para LONG:  peak2 es mínimo local → bar siguiente cerró más alto → backtest era optimista.
 *
 * Este test corre las mismas señales Mec C con ambas configs y mide el delta real.
 *
 *   Config A — cierre peak2     (backtest actual)
 *   Config B — cierre bar+1     (producción actual)
 *
 * Si delta WR < 2pp → gap irrelevante, capitalRatio:0.5 lo cubre.
 * Si delta WR > 5pp → considerar Trigger 1m para Mec C.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h8-entry-price-gap.ts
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

const DROP     = 48;
const WIN_H    = 4;
const WEAK_MIN = 52;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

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

interface Bucket {
  n: number; wins: number; open: number;
  sumSl: number;
  // precio de entrada relativo al cierre del peak2
  sumEntryDeltaPct: number;
}
const mk = (): Bucket => ({ n: 0, wins: 0, open: 0, sumSl: 0, sumEntryDeltaPct: 0 });

function addResult(
  b: Bucket, sl: number, result: 'TP' | 'SL' | 'OPEN',
  entryDeltaPct: number,
) {
  if (result === 'OPEN') { b.open++; return; }
  b.n++; b.sumSl += sl; b.sumEntryDeltaPct += entryDeltaPct;
  if (result === 'TP') b.wins++;
}

const wr   = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const ev   = (b: Bucket) => {
  if (b.n === 0) return '      -      ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};
const avgDelta = (b: Bucket) =>
  b.n > 0 ? `${(b.sumEntryDeltaPct / b.n >= 0 ? '+' : '')}${(b.sumEntryDeltaPct / b.n).toFixed(4)}%` : '-';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

function isLocalMax(rsi: number[], i: number) {
  return i > 0 && i < rsi.length - 1 && rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1];
}
function isLocalMin(rsi: number[], i: number) {
  return i > 0 && i < rsi.length - 1 && rsi[i] < rsi[i-1] && rsi[i] < rsi[i+1];
}

function simAtr(
  entryBar: Candle, dir: 'SHORT' | 'LONG', atr4h: number,
  bars15m: Candle[], entryIdx: number,
): { result: 'TP' | 'SL' | 'OPEN'; slPct: number } {
  const entry   = entryBar.c;
  const extreme = dir === 'SHORT' ? entryBar.h : entryBar.l;
  const slDist  = Math.abs(extreme - entry) + atr4h * SIM_ATR_MULT;
  if (slDist <= 0) return { result: 'OPEN', slPct: 0 };
  const slPct = Math.max(slDist / entry * 100, SL_FLOOR);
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

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H8 — Mec C: gap de precio de entrada');
  console.log('   Config A: cierre peak2Bar      (backtest H6/H7)');
  console.log('   Config B: cierre bar+1         (producción actual)');
  console.log(' Período: 2024-06-01 → hoy | Excl. overlap Mec A+lupa');
  console.log('═'.repeat(72) + '\n');

  // Buckets globales
  const cfgA = mk(); const cfgB = mk();
  const cfgAs = mk(); const cfgBs = mk();  // SHORT
  const cfgAl = mk(); const cfgBl = mk();  // LONG

  // Período reciente
  const cfgAr = mk(); const cfgBr = mk();

  // Para medir la diferencia de precio entre peak2 close y bar+1 close
  const entryShifts: number[] = [];  // (bar+1.c - peak2.c) / peak2.c * 100 — para SHORT, negativo = mejor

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
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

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

    // ── Fase 2: Mec C — simular con A (peak2) y B (bar+1) ───────────────────

    const BARS_PER_H = 4;
    const lastM1: Record<'SHORT' | 'LONG', PeakMemory | null> = { SHORT: null, LONG: null };

    for (let i = 1; i < bars15m.length - 2; i++) {  // -2 para tener bar+1 disponible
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

        if (!freshGateOk(bars15m[i-1].ts, map1h, dir)) continue;
        const s1 = ctx4h.s1;
        if (dir === 'SHORT' && s1 !== 'BEAR' && s1 !== 'NEUTRAL') continue;
        if (dir === 'LONG'  && s1 !== 'BULL' && s1 !== 'NEUTRAL') continue;

        const peak2Idx = i - 1;
        const isOverlap = activeWindows.some(w => peak2Idx >= w.entryIdx && peak2Idx <= w.exitIdx);
        if (isOverlap) continue;

        lastM1[dir] = null;

        // ── Config A: entra en peak2Bar (backtest) ──────────────────────────
        const barA    = bars15m[i - 1];  // peak2
        const resA    = simAtr(barA, dir, ctx4h.atr, bars15m, i - 1);

        // ── Config B: entra en bar+1 (producción) ──────────────────────────
        // SL estructural sigue calculado desde peak2 (peak2Bar.h/l), no desde bar+1
        // porque en producción `executeMecCEntry` usa peak2Bar para el SL extremo
        const barB    = bars15m[i];      // barra confirmatoria
        const resB    = simAtr(barB, dir, ctx4h.atr, bars15m, i);

        // Delta de precio de entrada (positivo = peor para SHORT = más caro)
        const entryDeltaPct = (barB.c - barA.c) / barA.c * 100;
        entryShifts.push(dir === 'SHORT' ? entryDeltaPct : -entryDeltaPct);

        // Acumular — usamos el delta desde perspectiva del trader:
        // SHORT: entryDelta positivo = producción entró más alto (peor)
        // LONG:  entryDelta negativo = producción entró más bajo (peor)
        const dirDelta = dir === 'SHORT' ? entryDeltaPct : -entryDeltaPct;

        if (resA.result !== 'OPEN') {
          addResult(cfgA, resA.slPct, resA.result, 0);
          if (dir === 'SHORT') addResult(cfgAs, resA.slPct, resA.result, 0);
          else                 addResult(cfgAl, resA.slPct, resA.result, 0);
          if (bar.ts >= FROM_RECENT) addResult(cfgAr, resA.slPct, resA.result, 0);
        }
        if (resB.result !== 'OPEN') {
          addResult(cfgB, resB.slPct, resB.result, dirDelta);
          if (dir === 'SHORT') addResult(cfgBs, resB.slPct, resB.result, dirDelta);
          else                 addResult(cfgBl, resB.slPct, resB.result, dirDelta);
          if (bar.ts >= FROM_RECENT) addResult(cfgBr, resB.slPct, resB.result, dirDelta);
        }
      }
    }

    const deltaWr = cfgA.n > 0 && cfgB.n > 0
      ? `Δ=${((cfgB.wins/cfgB.n - cfgA.wins/cfgA.n)*100).toFixed(1)}pp`
      : '';
    console.log(`A=${cfgA.n}(${wr(cfgA)}) B=${cfgB.n}(${wr(cfgB)}) ${deltaWr}`);
  }

  // ─── Tabla principal ─────────────────────────────────────────────────────

  const wrDiff = cfgA.n > 0 && cfgB.n > 0
    ? (cfgB.wins / cfgB.n - cfgA.wins / cfgA.n) * 100
    : 0;

  console.log('\n' + '═'.repeat(72));
  console.log(' TABLA — 2024-06-01 → hoy\n');
  console.log('  Config            N       WR        EV/trade    ΔEntrada medio');
  console.log('  ' + '─'.repeat(60));

  function row(label: string, b: Bucket) {
    console.log(
      `  ${label.padEnd(17)} ${String(b.n).padStart(5)}   ${wr(b).padStart(6)}   ${ev(b).padStart(13)}   ${avgDelta(b)}`
    );
  }

  row('A — peak2 close', cfgA);
  row('  SHORT',         cfgAs);
  row('  LONG',          cfgAl);
  row('B — bar+1 close', cfgB);
  row('  SHORT',         cfgBs);
  row('  LONG',          cfgBl);

  console.log('\n' + '─'.repeat(72));
  console.log(' PERÍODO RECIENTE — 2026-03-01 → hoy\n');
  row('A — peak2 close', cfgAr);
  row('B — bar+1 close', cfgBr);

  // ─── Distribución del shift de precio ────────────────────────────────────

  const sorted = [...entryShifts].sort((a, b) => a - b);
  const p10 = sorted[Math.floor(sorted.length * 0.10)] ?? 0;
  const p25 = sorted[Math.floor(sorted.length * 0.25)] ?? 0;
  const p50 = sorted[Math.floor(sorted.length * 0.50)] ?? 0;
  const p75 = sorted[Math.floor(sorted.length * 0.75)] ?? 0;
  const p90 = sorted[Math.floor(sorted.length * 0.90)] ?? 0;
  const avgShift = entryShifts.length > 0
    ? entryShifts.reduce((a, b) => a + b, 0) / entryShifts.length
    : 0;
  const pctWorseForProd = entryShifts.filter(x => x > 0).length / entryShifts.length * 100;

  console.log('\n' + '─'.repeat(72));
  console.log(' DISTRIBUCIÓN SHIFT DE PRECIO (bar+1 vs peak2, ajustado por dirección)');
  console.log(' Positivo = producción entró PEOR que backtest | Negativo = mejor\n');
  console.log(`  Promedio: ${avgShift >= 0 ? '+' : ''}${avgShift.toFixed(4)}%`);
  console.log(`  p10: ${p10.toFixed(4)}%  p25: ${p25.toFixed(4)}%  p50: ${p50.toFixed(4)}%  p75: ${p75.toFixed(4)}%  p90: ${p90.toFixed(4)}%`);
  console.log(`  Trades donde producción entró PEOR: ${pctWorseForProd.toFixed(1)}%`);

  // ─── Veredicto ────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(72));
  console.log(' VEREDICTO\n');
  console.log(`  Delta WR global (B − A): ${wrDiff >= 0 ? '+' : ''}${wrDiff.toFixed(2)}pp`);

  if (Math.abs(wrDiff) < 2) {
    console.log('  → Gap IRRELEVANTE (<2pp).');
    console.log('    El backtest H6/H7 es válido como estimación de producción.');
    console.log('    capitalRatio:0.5 cubre el gap sin necesidad de Trigger 1m.');
  } else if (Math.abs(wrDiff) < 5) {
    console.log('  → Gap MODERADO (2-5pp).');
    console.log('    El backtest sobreestima levemente el WR real.');
    console.log('    Evaluar Trigger 1m para Mec C si se quiere cerrar el gap.');
  } else {
    console.log('  → Gap SIGNIFICATIVO (>5pp).');
    console.log('    El backtest NO es representativo de producción.');
    console.log('    Trigger 1m para Mec C es necesario antes de escalar capital.');
  }

  console.log('\n' + '═'.repeat(72));
}

run().catch(console.error);
