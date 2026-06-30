/**
 * tests/h85-decomp-matrix-3sym.ts
 *
 * Matriz de descomposición completa — 3 símbolos (SOL/LINK/ETH), IS y OOS.
 *
 * Por cada señal captura:
 *   - Mecanismo, dirección, anchorFired, offset de entrada (0=VAV, 1=+1 vela, 2=+2 velas)
 *   - M1A: tier (1-4, VAV_RESCUE), rsi1hNorm
 *   - CIMA: score, tier (BASE/STANDARD/PREMIUM), breakdown
 *   - Shape: peakCount, hInWindow, rsiStrong, effectiveDrop
 *
 * Simula el mismo trade con 3 precios de entrada distintos:
 *   offset=0 → bars15m[m1Idx+1].c  (VAV siempre, ANCHOR también usaba este — el bug)
 *   offset=1 → bars15m[m1Idx+2].c  (primera vela extra)
 *   offset=2 → bars15m[m1Idx+3].c  (segunda vela extra)
 * Esto permite ver la curva real de deterioro de entrada sin el bias del look-ahead.
 *
 * Output: WR%, EV (RR=1.2), N — por cada slice relevante.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h85-decomp-matrix-3sym.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals, type RawSignal }          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A }            from '../framework/engine/gates';
import { calcWilderRsi }                        from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS  = ['SOLUSDT', 'LINKUSDT', 'ETHUSDT'];
const IS_FROM  = new Date('2023-01-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;
const RR       = 1.2;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Row {
  period:    'IS' | 'OOS';
  mech:      'M1A' | 'CIMA';
  dir:       'SHORT' | 'LONG';
  anchor:    boolean;
  offset:    0 | 1 | 2;          // entryIdx - m1Idx - 1
  realOffset: number;             // offset real de esta señal (del entryIdx correcto)
  m1aTier:   string;              // M1A: '1'|'2'|'3'|'4'|'VAV_RESCUE'|'N/A'
  cimaScore: number;              // CIMA: 0-8 (0 = no CIMA)
  cimaTier:  string;              // CIMA: 'BASE'|'STANDARD'|'PREMIUM'|'N/A'
  rsi1hNorm: number;              // RSI 1h normalizado (SHORT: rsi1h, LONG: 100-rsi1h)
  peakCount: number;
  hInWindow: boolean;
  rsiStrong: boolean;
  result:    'TP' | 'SL' | 'OPEN';
}

// ─── Acumulador ───────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const n   = (c: Cell) => c.tp + c.sl;
const wr  = (c: Cell) => n(c) ? (c.tp / n(c) * 100) : NaN;
const ev  = (c: Cell) => n(c) ? ((c.tp * RR - c.sl) / n(c)) : NaN;
const fmt = (c: Cell) =>
  n(c) === 0
    ? '  n=    0  WR=    ─    EV=     ─'
    : `  n=${String(n(c)).padStart(5)}  WR=${wr(c).toFixed(1).padStart(5)}%  EV=${ev(c).toFixed(3).padStart(7)}`;

// ─── Helper prev peak RSI 1h ─────────────────────────────────────────────────

function findPrevPeakRsi1h(
  b1h: { ts: number }[], rsi1h: number[], sigTs: number, dir: 'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) { if (b1h[i].ts <= sigTs) idx = i; else break; }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

// ─── Por símbolo ─────────────────────────────────────────────────────────────

async function runSym(sym: string, rows: Row[]): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '1h',  IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '4h',  IS_FROM - CTX, OOS_TO),
  ]);
  const map4h    = build4hContextMap(b4h);
  const map1h    = build1hContextMap(b1h);
  const rsi1hArr = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs     = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs as RawSignal[]) {
    const period: 'IS' | 'OOS' = sig.ts >= OOS_FROM ? 'OOS' : 'IS';

    // ── Gate hermético ────────────────────────────────────────────────────────
    let m1aTier   = 'N/A';
    let cimaScore = 0;
    let cimaTier  = 'N/A';
    let rsi1hNorm = 50;
    let gate      = false;

    if (sig.mechanism === 'CIMA') {
      const prevPeak = findPrevPeakRsi1h(b1h, rsi1hArr, sig.ts, sig.dir);
      const ev       = evaluateCIMA(sig, prevPeak);
      gate      = ev.gate;
      cimaScore = ev.score;
      cimaTier  = ev.tier ?? 'N/A';
      rsi1hNorm = sig.dir === 'SHORT' ? sig.ctx1h.rsi : 100 - sig.ctx1h.rsi;
    } else {
      const ev  = evaluateM1A(sig);
      gate      = ev.gate;
      m1aTier   = String(ev.tier);
      rsi1hNorm = ev.rsi1hNorm;
    }
    if (!gate) continue;

    // ── Offset real de esta señal ─────────────────────────────────────────────
    const realOffset = sig.entryIdx - sig.m1Idx - 1; // 0=VAV, 1=+1 vela ANCHOR, 2=+2 velas

    // ── Simular en 3 puntos de entrada distintos ──────────────────────────────
    for (const offset of [0, 1, 2] as const) {
      const entryBarIdx = sig.m1Idx + 1 + offset;
      const entryBar    = b15m[entryBarIdx];
      if (!entryBar) continue;

      const sim = simulateTrade(sig, b15m, {}, entryBar.c);
      if (sim.result === 'OPEN') {
        rows.push({ period, mech: sig.mechanism, dir: sig.dir, anchor: sig.anchorFired,
          offset, realOffset, m1aTier, cimaScore, cimaTier, rsi1hNorm,
          peakCount: sig.peakCount, hInWindow: sig.hInWindow, rsiStrong: sig.rsiStrong,
          result: 'OPEN' });
        continue;
      }
      rows.push({
        period, mech: sig.mechanism, dir: sig.dir, anchor: sig.anchorFired,
        offset, realOffset, m1aTier, cimaScore, cimaTier, rsi1hNorm,
        peakCount: sig.peakCount, hInWindow: sig.hInWindow, rsiStrong: sig.rsiStrong,
        result: sim.result as 'TP' | 'SL',
      });
    }
  }
}

// ─── Reporte ─────────────────────────────────────────────────────────────────

function aggregate(rows: Row[], pred: (r: Row) => boolean): Cell {
  const c = mkCell();
  for (const r of rows) {
    if (!pred(r) || r.result === 'OPEN') continue;
    if (r.result === 'TP') c.tp++; else c.sl++;
  }
  return c;
}

function section(title: string) {
  console.log(`\n${'═'.repeat(78)}`);
  console.log(`  ${title}`);
  console.log('═'.repeat(78));
}

function row(label: string, c: Cell) {
  console.log(`  ${label.padEnd(38)}${fmt(c)}`);
}

function printReport(rows: Row[]) {
  for (const period of ['IS', 'OOS'] as const) {
    const P = (r: Row) => r.period === period;

    section(`${period} (${period === 'IS' ? '2023-01 → 2024-06' : '2024-06 → 2025-12'})`);

    // ── 1. TOTAL por mecanismo × dirección ──────────────────────────────────
    console.log('\n  ── 1. Mecanismo × Dirección × Offset de entrada ──────────────────────');
    console.log(`  ${'Segmento'.padEnd(38)}  ${'n'.padStart(6)}  ${'WR'.padStart(6)}  ${'EV'.padStart(7)}`);
    console.log(`  ${'─'.repeat(64)}`);
    for (const mech of ['M1A', 'CIMA'] as const) {
      for (const dir of ['SHORT', 'LONG'] as const) {
        for (const offset of [0, 1, 2] as const) {
          const label = `${mech} ${dir} entry=m1Idx+${1+offset}`;
          row(label, aggregate(rows, r => P(r) && r.mech === mech && r.dir === dir && r.offset === offset));
        }
      }
      console.log();
    }

    // ── 2. Señales ANCHOR vs VAV por offset ─────────────────────────────────
    console.log('\n  ── 2. ANCHOR vs VAV — impacto del offset ──────────────────────────────');
    for (const anchor of [true, false]) {
      const tag = anchor ? 'ANCHOR' : 'VAV   ';
      for (const offset of [0, 1, 2] as const) {
        row(`${tag} entry=m1Idx+${1+offset}`,
          aggregate(rows, r => P(r) && r.anchor === anchor && r.offset === offset));
      }
      console.log();
    }

    // ── 3. Offset REAL vs offset simulado — qué pasa si entrás tarde ────────
    console.log('\n  ── 3. Entrada en su offset real (el que produjo el signal) ─────────────');
    console.log('     (realOffset=0 → VAV, realOffset=1 → ANCHOR +1 vela, etc.)');
    for (const realOff of [0, 1, 2]) {
      for (const simOff of [0, 1, 2] as const) {
        const c = aggregate(rows, r => P(r) && r.realOffset === realOff && r.offset === simOff);
        if (n(c) > 0) row(`real+${realOff} sim en m1Idx+${1+simOff}`, c);
      }
    }

    // ── 4. M1A por tier ─────────────────────────────────────────────────────
    console.log('\n  ── 4. M1A — Tier × Offset ─────────────────────────────────────────────');
    for (const tier of ['1', '2', '3', '4', 'VAV_RESCUE']) {
      for (const offset of [0, 1, 2] as const) {
        const c = aggregate(rows, r => P(r) && r.mech === 'M1A' && r.m1aTier === tier && r.offset === offset);
        if (n(c) > 0) row(`M1A tier=${tier} entry=m1Idx+${1+offset}`, c);
      }
      console.log();
    }

    // ── 5. CIMA por score bucket ─────────────────────────────────────────────
    console.log('\n  ── 5. CIMA — Score bucket × Offset ────────────────────────────────────');
    for (const [label, pred] of [
      ['score=3 (BASE)',   (s: number) => s === 3],
      ['score=4',         (s: number) => s === 4],
      ['score≥5 (PREM)',  (s: number) => s >= 5],
    ] as const) {
      for (const offset of [0, 1, 2] as const) {
        const c = aggregate(rows, r => P(r) && r.mech === 'CIMA' && pred(r.cimaScore) && r.offset === offset);
        if (n(c) > 0) row(`CIMA ${label} entry=m1Idx+${1+offset}`, c);
      }
      console.log();
    }

    // ── 6. RSI 1h normalizado (buckets) ─────────────────────────────────────
    console.log('\n  ── 6. RSI 1h normalizado × Mecanismo × Offset ──────────────────────────');
    for (const mech of ['M1A', 'CIMA'] as const) {
      for (const [label, predRsi] of [
        ['rsi1hNorm ≤40',    (v: number) => v <= 40],
        ['rsi1hNorm 41-50',  (v: number) => v > 40 && v <= 50],
        ['rsi1hNorm 51-60',  (v: number) => v > 50 && v <= 60],
        ['rsi1hNorm >60',    (v: number) => v > 60],
      ] as const) {
        for (const offset of [0, 1, 2] as const) {
          const c = aggregate(rows, r => P(r) && r.mech === mech && predRsi(r.rsi1hNorm) && r.offset === offset);
          if (n(c) > 0) row(`${mech} ${label} m1Idx+${1+offset}`, c);
        }
      }
      console.log();
    }

    // ── 7. Shape: peakCount × hInWindow ─────────────────────────────────────
    console.log('\n  ── 7. PeakCount × Offset (M1A+CIMA combinados) ────────────────────────');
    for (const pk of [1, 2, 3]) {
      for (const offset of [0, 1, 2] as const) {
        const c = aggregate(rows, r => P(r) && r.peakCount === pk && r.offset === offset);
        if (n(c) > 0) row(`peakCount=${pk} entry=m1Idx+${1+offset}`, c);
      }
    }
    console.log();
    console.log('  hInWindow × Offset:');
    for (const hiw of [true, false]) {
      for (const offset of [0, 1, 2] as const) {
        const c = aggregate(rows, r => P(r) && r.hInWindow === hiw && r.offset === offset);
        if (n(c) > 0) row(`hInWindow=${hiw} entry=m1Idx+${1+offset}`, c);
      }
    }
  }

  console.log('\n' + '═'.repeat(78) + '\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n═══════════════════════════════════════════════════════════════════════════');
  console.log('  h85 — Matriz de descomposición completa — SOL/LINK/ETH');
  console.log('  CIMA: ANCHOR+score≥3 | M1A: ANCHOR+VAV_RESCUE | RR=1.2 ATR×0.05');
  console.log('  Entry simulada en 3 offsets: m1Idx+1 / +2 / +3');
  console.log('═══════════════════════════════════════════════════════════════════════════\n');

  const rows: Row[] = [];
  for (const sym of SYMBOLS) {
    process.stdout.write(`  procesando ${sym}...\r`);
    await runSym(sym, rows);
  }
  console.log(`  Listo — ${rows.length} filas (señales × 3 offsets)\n`);

  printReport(rows);
}

main().catch(e => { console.error(e); process.exit(1); });
