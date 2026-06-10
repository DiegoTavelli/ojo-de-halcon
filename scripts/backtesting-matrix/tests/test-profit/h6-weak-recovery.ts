/**
 * tests/test-profit/h6-weak-recovery.ts
 *
 * Experimento: "Recuperación débil" (Cardwell Negative Reversal)
 *
 * ─── Patrón ──────────────────────────────────────────────────────────────────
 *
 *   Peak1 (M1 real): RSI ≥60 SHORT / ≤40 LONG
 *   Drop:            RSI cae hasta ≤dropThreshold
 *   Peak2 (débil):   RSI rebota pero forma pico en [weakMin, 60) < Peak1
 *   → ENTRADA SHORT en cierre del Peak2
 *
 * ─── Corrección de overlap ───────────────────────────────────────────────────
 *
 * En producción el motor tiene 1 posición por símbolo.
 * Si Mec A+lupa ya entró, Mec C no puede disparar.
 * Este test mide:
 *   (A) WR bruto de Mec C (mezcla trades coincidentes — no realista)
 *   (B) WR real: Mec C excluyendo ventanas donde Mec A+lupa estaría activo
 *
 * La diferencia entre A y B revela cuánto del edge es genuinamente nuevo.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h6-weak-recovery.ts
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

// Ventana de validación reciente (últimos 3 meses)
const FROM_RECENT = new Date('2026-03-01T00:00:00Z').getTime();

const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// Parámetros óptimos identificados en sweep anterior
const DROP  = 48;   // RSI máximo tras Peak1 para considerar caída real
const WIN_H = 4;    // horas de validez del Peak1
const WEAK_MIN = 52; // RSI mínimo del Peak2

// ─── Tipos internos ──────────────────────────────────────────────────────────

interface PeakMemory {
  rsi:     number;
  ts:      number;
  idx:     number;
  dropMin: number;
}

// Ventana activa de un trade Mec A+lupa: [entryIdx, exitIdx]
interface ActiveWindow { entryIdx: number; exitIdx: number }

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wrFmt = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const evFmt = (b: Bucket) => {
  if (b.n === 0) return '     -     ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};
const dFmt = (a: Bucket, b: Bucket) => {
  if (a.n === 0 || b.n === 0) return '-';
  const d = (a.wins / a.n - b.wins / b.n) * 100;
  return `${d >= 0 ? '+' : ''}${d.toFixed(2)}pp`;
};

// ─── Lupa passesThreshold (réplica exacta del motor) ─────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Simulador local ─────────────────────────────────────────────────────────

function simTrade(
  bar: Candle, dir: 'SHORT' | 'LONG', atr4h: number,
  bars15m: Candle[], entryIdx: number,
): { result: 'TP' | 'SL' | 'OPEN'; slDistPct: number } {
  const entry   = bar.c;
  const extreme = dir === 'SHORT' ? bar.h : bar.l;
  const slDist  = Math.abs(extreme - entry) + atr4h * SIM_ATR_MULT;
  if (slDist <= 0) return { result: 'OPEN', slDistPct: 0 };
  const slDistPct = Math.max(slDist / entry * 100, SL_FLOOR);
  const tp = dir === 'SHORT' ? entry - entry * slDistPct / 100 : entry + entry * slDistPct / 100;
  const sl = dir === 'SHORT' ? entry + entry * slDistPct / 100 : entry - entry * slDistPct / 100;
  for (let j = entryIdx + 1; j < Math.min(entryIdx + 192, bars15m.length); j++) {
    const b = bars15m[j];
    if (dir === 'SHORT') {
      if (b.l <= tp) return { result: 'TP', slDistPct };
      if (b.h >= sl) return { result: 'SL', slDistPct };
    } else {
      if (b.h >= tp) return { result: 'TP', slDistPct };
      if (b.l <= sl) return { result: 'SL', slDistPct };
    }
  }
  return { result: 'OPEN', slDistPct };
}

// ─── Detección de picos locales ───────────────────────────────────────────────

function isLocalMax(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1];
}
function isLocalMin(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] < rsi[i-1] && rsi[i] < rsi[i+1];
}

// ─── Core ────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' H6 — Recuperación débil + corrección de overlap');
  console.log(` Params: drop≤${DROP}  window=${WIN_H}h  weakMin≥${WEAK_MIN}`);
  console.log(' Período completo: 2024-06-01 → hoy');
  console.log(' Período reciente: 2026-03-01 → hoy');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  // Acumuladores globales
  const mecA: Bucket    = mk();  // Mec A+lupa producción (baseline real)
  const mecC_all: Bucket  = mk();  // Mec C bruto (sin filtrar overlap)
  const mecC_excl: Bucket = mk();  // Mec C real (excluyendo ventanas Mec A activas)
  const mecC_overlap: Bucket = mk(); // Mec C que cayó en ventana Mec A (habría sido bloqueado)

  // Desglose por dirección — Mec C excl.
  const mecC_excl_short: Bucket = mk();
  const mecC_excl_long:  Bucket = mk();

  // Mismos acumuladores para período reciente
  const mecA_r: Bucket    = mk();
  const mecC_excl_r: Bucket = mk();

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
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── FASE 1: recolectar ventanas activas de Mec A+lupa ────────────────────
    // Una ventana = [entryIdx, exitIdx] donde el motor estaría en posición.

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

      const { rrRatio } = (() => {
        const slPct = Math.max(probe.slDistPct, SL_FLOOR);
        return { rrRatio: slPct / probe.slDistPct };
      })();
      const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio });
      if (sim.result === 'OPEN') continue;

      // Registrar ventana activa
      const entryIdx = sig.m1Idx;
      const exitIdx  = entryIdx + sim.bars;
      activeWindows.push({ entryIdx, exitIdx });

      // Acumular en mecA
      add(mecA, probe.slDistPct, sim.result === 'TP');
      if (sig.ts >= FROM_RECENT) add(mecA_r, probe.slDistPct, sim.result === 'TP');
    }

    // ── FASE 2: detectar señales Mec C y verificar overlap ────────────────────

    const BARS_PER_H = 4;
    const lastM1: Record<'SHORT' | 'LONG', PeakMemory | null> = { SHORT: null, LONG: null };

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

      // Registrar Peak1 real (confirmado en i, pico en i-1)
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

        // ¿Es Peak2 débil?
        const isWeakPeak = dir === 'SHORT'
          ? isLocalMax(rsi, i - 1) && peak2Rsi < 60 && peak2Rsi < mem.rsi
          : isLocalMin(rsi, i - 1) && peak2Rsi > 40 && peak2Rsi > mem.rsi;
        if (!isWeakPeak) continue;

        // Parámetros óptimos
        const peak2InRange = dir === 'SHORT' ? peak2Rsi >= WEAK_MIN : peak2Rsi <= (100 - WEAK_MIN);
        if (!peak2InRange) continue;
        const dropOk = dir === 'SHORT' ? mem.dropMin <= DROP : mem.dropMin >= (100 - DROP);
        if (!dropOk) continue;
        const ageBars = (i - 1) - mem.idx;
        if (ageBars > WIN_H * BARS_PER_H) continue;

        // Gates
        if (!freshGateOk(bars15m[i-1].ts, map1h, dir)) continue;
        const s1 = ctx4h.s1;
        if (dir === 'SHORT' && s1 !== 'BEAR' && s1 !== 'NEUTRAL') continue;
        if (dir === 'LONG'  && s1 !== 'BULL' && s1 !== 'NEUTRAL') continue;

        const sim = simTrade(bars15m[i-1], dir, ctx4h.atr, bars15m, i - 1);
        if (sim.result === 'OPEN') continue;
        const win = sim.result === 'TP';
        const peak2Idx = i - 1;

        // ¿El Peak2 cae dentro de una ventana activa de Mec A+lupa?
        const isOverlap = activeWindows.some(w => peak2Idx >= w.entryIdx && peak2Idx <= w.exitIdx);

        // Acumular
        add(mecC_all, sim.slDistPct, win);
        if (isOverlap) {
          add(mecC_overlap, sim.slDistPct, win);
        } else {
          add(mecC_excl, sim.slDistPct, win);
          if (dir === 'SHORT') add(mecC_excl_short, sim.slDistPct, win);
          else                 add(mecC_excl_long,  sim.slDistPct, win);
          if (bar.ts >= FROM_RECENT) add(mecC_excl_r, sim.slDistPct, win);
        }
      }
    }

    const overlapPct = mecC_all.n > 0
      ? ((mecC_all.n - mecC_excl.n) / mecC_all.n * 100).toFixed(0)
      : '0';
    console.log(
      `A=${mecA.n} mecC_all=${mecC_all.n} excl=${mecC_excl.n} overlap=${overlapPct}%`
    );
  }

  // ─── Tabla resumen ────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(72));
  console.log('RESULTADO GLOBAL — 2024-06-01 → hoy\n');
  console.log('  Modelo                          N        WR        EV');
  console.log('  ' + '─'.repeat(58));
  console.log(`  Mec A+lupa (baseline prod)   ${String(mecA.n).padStart(7)}  ${wrFmt(mecA).padStart(6)}  ${evFmt(mecA)}`);
  console.log(`  Mec C bruto (con overlap)    ${String(mecC_all.n).padStart(7)}  ${wrFmt(mecC_all).padStart(6)}  ${evFmt(mecC_all)}`);
  console.log(`  Mec C excl. overlap          ${String(mecC_excl.n).padStart(7)}  ${wrFmt(mecC_excl).padStart(6)}  ${evFmt(mecC_excl)}`);
  console.log(`  ├─ SHORT                     ${String(mecC_excl_short.n).padStart(7)}  ${wrFmt(mecC_excl_short).padStart(6)}  ${evFmt(mecC_excl_short)}`);
  console.log(`  ├─ LONG                      ${String(mecC_excl_long.n).padStart(7)}  ${wrFmt(mecC_excl_long).padStart(6)}  ${evFmt(mecC_excl_long)}`);
  console.log(`  └─ trades bloqueados (overlap)${String(mecC_overlap.n).padStart(6)}  ${wrFmt(mecC_overlap).padStart(6)}  ${evFmt(mecC_overlap)}`);

  const overlapTotal = mecC_all.n > 0 ? (mecC_overlap.n / mecC_all.n * 100).toFixed(1) : '-';
  console.log(`\n  Overlap: ${mecC_overlap.n} de ${mecC_all.n} señales Mec C (${overlapTotal}%) habrían sido bloqueadas en producción`);

  console.log('\n' + '─'.repeat(72));
  console.log('RESULTADO RECIENTE — 2026-03-01 → hoy (validación mercado actual)\n');
  console.log(`  Mec A+lupa (baseline prod)   ${String(mecA_r.n).padStart(7)}  ${wrFmt(mecA_r).padStart(6)}  ${evFmt(mecA_r)}`);
  console.log(`  Mec C excl. overlap          ${String(mecC_excl_r.n).padStart(7)}  ${wrFmt(mecC_excl_r).padStart(6)}  ${evFmt(mecC_excl_r)}`);

  // ─── Síntesis ────────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(72));
  console.log('SÍNTESIS\n');

  const mecCWr = mecC_excl.n > 0 ? mecC_excl.wins / mecC_excl.n * 100 : 0;
  const mecAWr = mecA.n > 0 ? mecA.wins / mecA.n * 100 : 0;

  if (mecC_excl.n < 200) {
    console.log('  ⚠️  N insuficiente en Mec C exclusivo para conclusión estadística.');
  } else if (mecCWr >= mecAWr + 3) {
    console.log(`  → Mec C tiene edge genuino incluso excluyendo el overlap.`);
    console.log(`    WR=${mecCWr.toFixed(1)}% vs Mec A ${mecAWr.toFixed(1)}% (+${(mecCWr-mecAWr).toFixed(1)}pp)`);
    console.log(`    N=${mecC_excl.n} señales que NO habrían sido capturadas por Mec A.`);
    console.log(`    Candidato a producción como Mec C encadenado.`);
  } else if (mecCWr >= mecAWr) {
    console.log(`  → Mec C está en línea con Mec A pero sin mejora clara.`);
    console.log(`    Evaluar si el volumen adicional de N=${mecC_excl.n} justifica la complejidad.`);
  } else {
    console.log(`  → Sin edge neto en señales no solapadas. El patrón captura ruido, no edge nuevo.`);
  }

  const overlapWr = mecC_overlap.n > 0 ? mecC_overlap.wins / mecC_overlap.n * 100 : 0;
  console.log(`\n  Señales bloqueadas (overlap): WR=${overlapWr.toFixed(1)}% — el motor ya las capturaría con Mec A.`);
  console.log('═'.repeat(72));
}

run().catch(console.error);
