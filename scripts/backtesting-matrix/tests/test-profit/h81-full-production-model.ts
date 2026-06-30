/**
 * h81 — Modelo productivo completo — 49 símbolos
 *
 * Refleja exactamente el sistema IC Matrix en producción al 2026-06-29:
 *   - CIMA: ANCHOR gate (VAV rechazado), Lupa score≥3, RR=1.2, ATR×0.05
 *   - M1A:  ANCHOR gate (VAV_RESCUE rsi1hNorm≤40), tiers 1-4
 *   - Defaults del framework = producción (no se pasan parámetros a simulateTrade)
 *
 * Breakdown: IS / OOS × CIMA / M1A × SHORT / LONG
 *
 * IS:  2023-01-01 → 2024-06-01
 * OOS: 2024-06-01 → 2025-12-31
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h81-full-production-model.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A }            from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';

// ── Símbolos (49 — universo productivo) ──────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT',
  'PENDLEUSDT', 'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'SEIUSDT', 'LDOUSDT',
  'RUNEUSDT', 'TIAUSDT', 'ENAUSDT', 'JUPUSDT', 'WIFUSDT',
  'BNBUSDT', '1000PEPEUSDT', 'RENDERUSDT', 'STRKUSDT', 'XRPUSDT',
  'ETHUSDT', 'FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'ADAUSDT',
  'DOGEUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT',
  'VETUSDT', 'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT',
  'ETCUSDT', 'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT',
  'XMRUSDT', 'ZECUSDT', 'KSMUSDT', 'FILUSDT',
];

const IS_FROM  = new Date('2023-01-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;

// ── Acumuladores ─────────────────────────────────────────────────────────────

type Period = 'IS' | 'OOS';
type Mech   = 'CIMA' | 'M1A';
type Dir    = 'SHORT' | 'LONG';

interface Cell { tp: number; sl: number; }
const mk = (): Cell => ({ tp: 0, sl: 0 });
const add = (c: Cell, r: string) => { if (r === 'TP') c.tp++; else if (r === 'SL') c.sl++; };
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev_ = (c: Cell, rr: number) => { const n = c.tp + c.sl; return n ? (c.tp * rr - c.sl) / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;

// rr del framework default (1.2) — solo para calcular EV en el reporte
const RR = 1.2;

type AccKey = `${Period}_${Mech}_${Dir}` | `${Period}_${Mech}` | `${Period}_ALL`;

const acc: Record<string, Cell> = {};
const key = (...parts: string[]) => parts.join('_');
const getC = (k: string): Cell => { if (!acc[k]) acc[k] = mk(); return acc[k]; };
const addTo = (period: Period, mech: Mech, dir: Dir, r: string) => {
  add(getC(key(period, mech, dir)), r);
  add(getC(key(period, mech)),      r);
  add(getC(key(period, 'ALL')),     r);
};

// ── Helper: pico previo RSI 1h ────────────────────────────────────────────────

function findPrevPeakRsi1h(
  b1h:   { ts: number }[],
  rsi1h: number[],
  sigTs: number,
  dir:   Dir,
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '1h',  IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '4h',  IS_FROM - CTX, OOS_TO),
  ]);

  const map4h   = build4hContextMap(b4h);
  const map1h   = build1hContextMap(b1h);
  const rsi1hArr = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs    = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    const period: Period = sig.ts >= OOS_FROM ? 'OOS' : 'IS';
    const dir: Dir = sig.dir;

    let gate = false;

    if (sig.mechanism === 'CIMA') {
      const prevPeak = findPrevPeakRsi1h(b1h, rsi1hArr, sig.ts, dir);
      gate = evaluateCIMA(sig, prevPeak).gate;
    } else if (sig.mechanism === 'M1A') {
      gate = evaluateM1A(sig).gate;
    }

    if (!gate) continue;

    // simulateTrade sin config = defaults del framework = producción
    const res = simulateTrade(sig, b15m);
    if (res.result === 'OPEN') continue;

    addTo(period, sig.mechanism as Mech, dir, res.result);
  }
}

// ── Reporte ───────────────────────────────────────────────────────────────────

function printRow(label: string, c: Cell) {
  const wrS = isNaN(wr(c))      ? '     ─── ' : `${wr(c).toFixed(1)}%`.padStart(8);
  const evS = isNaN(ev_(c, RR)) ? '   ─────' : ev_(c, RR).toFixed(3).padStart(7);
  console.log(`  ${label.padEnd(30)} ${String(nn(c)).padStart(6)}  ${wrS}  ${evS}`);
}

function printSection(period: Period) {
  console.log(`\n─── ${period} (${period === 'IS' ? '2023-01 → 2024-06' : '2024-06 → 2025-12'}) ─────────────────────────────────────────`);
  console.log(`  ${'Segmento'.padEnd(30)} ${'n'.padStart(6)}  ${'WR'.padStart(8)}  ${'EV'.padStart(7)}`);
  console.log(`  ${'─'.repeat(56)}`);

  printRow('TOTAL',           getC(key(period, 'ALL')));
  console.log();
  printRow('CIMA  (total)',   getC(key(period, 'CIMA')));
  printRow('CIMA  SHORT',     getC(key(period, 'CIMA', 'SHORT')));
  printRow('CIMA  LONG',      getC(key(period, 'CIMA', 'LONG')));
  console.log();
  printRow('M1A   (total)',   getC(key(period, 'M1A')));
  printRow('M1A   SHORT',     getC(key(period, 'M1A', 'SHORT')));
  printRow('M1A   LONG',      getC(key(period, 'M1A', 'LONG')));
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  h81 — Modelo productivo completo — 49 símbolos');
  console.log('  CIMA: ANCHOR+gate≥3 | M1A: ANCHOR+VAV_RESCUE | RR=1.2 ATR×0.05');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...                    \r`);
    try { await runSym(sym); } catch (e) { console.error(`\n  ✗ ${sym}: ${(e as Error).message}`); }
  }
  console.log('  Listo — 49 símbolos procesados.           \n');

  printSection('IS');
  printSection('OOS');

  console.log('\n═══════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
