/**
 * h100 — Multi-Symbol Regime Validation
 *
 * Replica la lógica de h98 sobre 5 símbolos representativos del universo IC Matrix:
 *   ETHUSDT  — benchmark de referencia, alta liquidez
 *   LINKUSDT — mid-cap, reversiones limpias
 *   AVAXUSDT — alta volatilidad, comportamiento propio
 *   ATOMUSDT — baja correlación BTC relativa
 *   NEARUSDT — sector L1, ciclos propios
 *
 * Objetivo: confirmar si GRIS_CLEAN + peakCount≥3 es universal o específico de SOL.
 * La bandera roja de h99 (IS/OOS gap +30pp en SOL) se resuelve acá:
 *   - Si la celda gana en 4+/5 símbolos → es real, construir IC_TABLE desde h98
 *   - Si no → era ruido del N pequeño (N=42 OOS en SOL)
 *
 * Gates: c0Ok + fgOk (idéntico a h98 — máximo N por celda)
 * Simulación: 1m real, MAX=24h (1440 barras) — mismo que h98 para comparar
 * ATR_MULT=0.05 | RR_RATIO=1.2 (parámetros base)
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → 2026-06-30
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h100-multi-symbol.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS  = ['ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'ATOMUSDT', 'NEARUSDT'];
const FROM     = new Date('2024-06-01').getTime();
const IS_END   = new Date('2025-06-01').getTime();
const TO       = new Date('2026-06-30').getTime();
const CTX      = 90 * 86_400_000;
const ATR_MULT = 0.05;
const RR_RATIO = 1.2;
const MAX_BARS_1M = 1440;  // 24h
const MIN_N    = 12;

// ─── Grupos de régimen a validar (los ganadores de h98) ───────────────────────

interface RegimeGroup {
  name: string;
  fn: (sig: RawSignal) => boolean;
}

const GROUPS: RegimeGroup[] = [
  {
    name: 'BASELINE (c0+fg)',
    fn: () => true,
  },
  {
    name: 'GRIS_CLEAN + peakCount≥3',
    fn: sig => sig.ctx1h?.ciRegime === 'GRIS_CLEAN' && (sig.peakCount ?? 0) >= 3,
  },
  {
    name: 'peakCount≥3 + adx<20',
    fn: sig => (sig.peakCount ?? 0) >= 3 && (sig.ctx1h?.adx ?? 99) < 20,
  },
  {
    name: 's1=BULL + macdHist<0',
    fn: sig => sig.ctx4h?.s1 === 'BULL' && (sig.ctx4h?.macdHist ?? 0) < 0,
  },
  {
    name: 'LATERAL (peor — control negativo)',
    fn: sig => sig.ctx1h?.ciRegime === 'LATERAL',
  },
];

// ─── Simulador 1m ─────────────────────────────────────────────────────────────

function simulate1m(
  sig:     RawSignal,
  bars15m: Candle[],
  bars1m:  Candle[],
): 'TP' | 'SL' | 'OPEN' {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar || !ctx4h) return 'OPEN';

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * ATR_MULT;
  if (slDist <= 0 || entry <= 0) return 'OPEN';

  const slPrice = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;

  const start1m = bars1m.findIndex(b => b.ts >= entryBar.ts);
  if (start1m < 0) return 'OPEN';
  const limit = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return 'SL';
      if (b.l <= tpPrice) return 'TP';
    } else {
      if (b.l <= slPrice) return 'SL';
      if (b.h >= tpPrice) return 'TP';
    }
  }
  return 'OPEN';
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const nn     = (c: Cell) => c.tp + c.sl;
const wrPct  = (c: Cell) => { const n = nn(c); return n ? (c.tp / n * 100).toFixed(1) + '%' : '—  '; };
const delta  = (c: Cell, base: Cell) => {
  const n1 = nn(c); const n2 = nn(base);
  if (!n1 || !n2) return '—';
  const d = (c.tp / n1 - base.tp / n2) * 100;
  return (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
};

// ─── Procesamiento por símbolo ────────────────────────────────────────────────

interface SymbolResult {
  symbol: string;
  totalSignals: number;
  gated: number;
  // [grupoIdx] → { is, oos }
  groups: Array<{ is: Cell; oos: Cell }>;
}

async function processSymbol(symbol: string): Promise<SymbolResult> {
  process.stdout.write(`  ${symbol}... `);

  const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const allSigs = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });
  const signals = allSigs.filter(s => s.c0Ok && s.fgOk);

  const groups: Array<{ is: Cell; oos: Cell }> = GROUPS.map(() => ({
    is: mkCell(), oos: mkCell(),
  }));

  for (const sig of signals) {
    const outcome = simulate1m(sig, bars15m, bars1m);
    if (outcome === 'OPEN') continue;

    const period = sig.ts >= IS_END ? 'oos' : 'is';

    for (let gi = 0; gi < GROUPS.length; gi++) {
      if (!GROUPS[gi].fn(sig)) continue;
      const cell = groups[gi][period];
      if (outcome === 'TP') cell.tp++;
      else cell.sl++;
    }
  }

  process.stdout.write(`✓ (${signals.length} gated, ${bars1m.length} 1m bars)\n`);
  return { symbol, totalSignals: allSigs.length, gated: signals.length, groups };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'='.repeat(80)}`);
  console.log(` H100 — Multi-Symbol Regime Validation`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(` IS: 2024-06-01 → 2025-06-01  |  OOS: 2025-06-01 → 2026-06-30`);
  console.log(`${'='.repeat(80)}\n`);

  const results: SymbolResult[] = [];

  for (const sym of SYMBOLS) {
    results.push(await processSymbol(sym));
  }

  // ─── Tabla por grupo ────────────────────────────────────────────────────────
  for (let gi = 0; gi < GROUPS.length; gi++) {
    const groupName = GROUPS[gi].name;
    console.log(`\n${'─'.repeat(80)}`);
    console.log(` GRUPO: ${groupName}`);
    console.log(`${'─'.repeat(80)}`);
    console.log(` Símbolo     │ IS WR    (N)   │ OOS WR    (N)  │ Δ OOS vs CONTROL`);
    console.log(` ─────────────┼────────────────┼────────────────┼──────────────────`);

    for (const res of results) {
      const g = res.groups[gi];
      const base = res.groups[0]; // BASELINE
      const isStr  = `${wrPct(g.is).padStart(6)} (N=${String(nn(g.is)).padStart(4)})`;
      const oosStr = `${wrPct(g.oos).padStart(6)} (N=${String(nn(g.oos)).padStart(4)})`;
      const dStr   = gi === 0 ? '—' : delta(g.oos, base.oos);
      console.log(` ${res.symbol.padEnd(12)}│ ${isStr.padEnd(14)} │ ${oosStr.padEnd(14)} │ ${dStr}`);
    }
  }

  // ─── Tabla resumen — todos los grupos OOS por símbolo ──────────────────────
  console.log(`\n${'='.repeat(80)}`);
  console.log(' RESUMEN OOS — todos los grupos');
  console.log(`${'='.repeat(80)}`);

  // Header
  const header = ' Símbolo     │ BASELINE │ GRIS+pk≥3│ pk≥3+adx │ BUL+macd │ LATERAL  │ Señales';
  console.log(header);
  console.log(' ' + '─'.repeat(header.length - 1));

  for (const res of results) {
    const cols = res.groups.map((g, gi) => {
      const n = nn(g.oos);
      if (!n) return '—        ';
      const wr = (g.oos.tp / n * 100).toFixed(0) + '%';
      const star = gi > 0 && gi < 4 && (g.oos.tp / n) > (res.groups[0].oos.tp / nn(res.groups[0].oos)) + 0.10
        ? '⭐' : '  ';
      return `${wr.padStart(4)}(${String(n).padStart(3)})${star}`;
    });
    console.log(` ${res.symbol.padEnd(12)}│ ${cols.join(' │ ')} │ ${res.gated}`);
  }

  // ─── Conteo: en cuántos símbolos gana cada grupo ──────────────────────────
  console.log(`\n${'─'.repeat(80)}`);
  console.log(' CONSISTENCIA: ¿cuántos símbolos gana cada grupo? (OOS WR > BASELINE OOS)');
  console.log(`${'─'.repeat(80)}`);

  for (let gi = 1; gi < GROUPS.length; gi++) {
    let wins = 0;
    let total = 0;
    const details: string[] = [];

    for (const res of results) {
      const g    = res.groups[gi];
      const base = res.groups[0];
      const nG   = nn(g.oos);
      const nB   = nn(base.oos);
      if (nG < MIN_N || !nB) continue;
      total++;
      const wrG = g.oos.tp / nG;
      const wrB = base.oos.tp / nB;
      if (wrG > wrB) {
        wins++;
        details.push(`${res.symbol}(+${((wrG - wrB) * 100).toFixed(0)}pp)`);
      } else {
        details.push(`${res.symbol}(${((wrG - wrB) * 100).toFixed(0)}pp)`);
      }
    }

    const verdict = wins >= 4 ? '✅ UNIVERSAL' : wins >= 3 ? '⚠️  PARCIAL' : '❌ NO CONSISTENTE';
    console.log(` ${GROUPS[gi].name}`);
    console.log(`   Gana en ${wins}/${total} símbolos — ${verdict}`);
    console.log(`   Detalle: ${details.join(' | ')}`);
  }

  // ─── SOL como referencia ──────────────────────────────────────────────────
  console.log(`\n Referencia: SOL h98 OOS — BASELINE=43.6% | GRIS_CLEAN+pk≥3=66.7%(N=42)`);
  console.log(`${'='.repeat(80)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
