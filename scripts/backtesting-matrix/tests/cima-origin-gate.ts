/**
 * tests/cima-origin-gate.ts
 *
 * RSI Origin Gate para CIMA — ¿el RSI venía de arriba o de abajo del pico?
 *
 * Hipótesis: picos CIMA en zona 48-62 cuyo RSI mínimo reciente (N velas antes)
 * fue < threshold son RECOVERY BOUNCES, no distribución. WR peor = filtrar.
 *
 * Para cada señal CIMA SHORT OOS:
 *   min_rsi = min(RSI en las últimas LOOKBACK velas antes del pico)
 *
 *   Si min_rsi < threshold → "vino de abajo" (recovery) → candidato a vetar
 *   Si min_rsi >= threshold → "vino de arriba" (distribution) → señal válida
 *
 * Thresholds a validar: 35, 38, 40, 42, 45
 * Lookback a validar: 10, 15, 20 velas (2.5h, 3.75h, 5h)
 *
 * Output:
 *   - WR por bucket (origin_ok vs origin_veto) para cada combo threshold×lookback
 *   - Cuántas señales filtraría cada combinación
 *   - Comparación con baseline CIMA sin gate
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/cima-origin-gate.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcWilderRsi }                        from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const THRESHOLDS = [35, 38, 40, 42, 45] as const;
const LOOKBACKS  = [10, 15, 20] as const;

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number }
const empty = (): B => ({ tp: 0, sl: 0, open: 0 });
const add = (b: B, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; };
const n   = (b: B) => b.tp + b.sl + b.open;
const wr  = (b: B) => n(b) ? (b.tp / n(b) * 100) : NaN;
const slr = (b: B) => n(b) ? (b.sl / n(b) * 100) : NaN;
const fmt = (b: B, minN = 15) => n(b) >= minN
  ? `WR ${wr(b).toFixed(1)}%  SL ${slr(b).toFixed(1)}%  n=${n(b)}`
  : `─ (n=${n(b)} insuf)`;

// Lupa CIMA V2: rsi1hScore (0-3) + drop1Score (0-1) → score 0-4
// Umbral producción: score >= 2 (capitalRatio 0.75+)
function cimaLupaScore(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): number {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  const drop1Score = drop1 >= 8 ? 1 : 0;
  return rsi1hScore + drop1Score;
}
function lupaOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG', effectiveDrop?: number): boolean {
  // CIMA usa su propio score V2 — gate mínimo score >= 2
  if (effectiveDrop !== undefined) {
    return cimaLupaScore(rsi1h, effectiveDrop, dir) >= 2;
  }
  // M1A usa score V3 (0-8)
  const isLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (isLow ? 5 : 7);
}

// ─── Estructura de resultados ─────────────────────────────────────────────────

// [lookback][threshold] → { ok: señales que pasan el gate, veto: señales vetadas }
type Grid = Record<number, Record<number, { ok: B; veto: B }>>;

function makeGrid(): Grid {
  const g: Grid = {};
  for (const lb of LOOKBACKS) {
    g[lb] = {};
    for (const th of THRESHOLDS) {
      g[lb][th] = { ok: empty(), veto: empty() };
    }
  }
  return g;
}

// Separado por dirección
const gridShort = makeGrid();
const gridLong  = makeGrid();
const baseline  = { short: empty(), long: empty(), all: empty() };

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);

    const [bars15m, bars1h, bars4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);

    if (bars15m.length < 200) { console.log(' skip'); continue; }

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h, map4h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    for (const sig of signals) {
      // Solo señales CIMA
      if (sig.mechanism !== 'CIMA') continue;

      const rsi1h = sig.ctx1h?.rsi1h ?? 50;
      if (!lupaOk(sig.score, rsi1h, sig.dir, sig.effectiveDrop)) continue;

      const sim = simulateTrade(sig, bars15m);
      const dir = sig.dir;

      // Baseline: todas las CIMA con Lupa ok
      add(baseline.all, sim.result);
      if (dir === 'SHORT') add(baseline.short, sim.result);
      else                  add(baseline.long,  sim.result);

      // m1Idx apunta a la vela confirmatoria del drop.
      // El pico está en m1Idx - 1. Miramos los LOOKBACK bars ANTES del pico.
      const peakIdx = sig.m1Idx - 1;

      for (const lb of LOOKBACKS) {
        const startIdx = Math.max(0, peakIdx - lb);
        const rsiWindow = rsi15m.slice(startIdx, peakIdx); // excluye el pico mismo

        const minRsi = rsiWindow.length > 0
          ? Math.min(...rsiWindow.filter(r => !isNaN(r)))
          : 50;
        const maxRsi = rsiWindow.length > 0
          ? Math.max(...rsiWindow.filter(r => !isNaN(r)))
          : 50;

        // Para SHORT: veto si min reciente < threshold (vino de oversold)
        // Para LONG:  veto si max reciente > (100-threshold) (vino de overbought)
        for (const th of THRESHOLDS) {
          const isVeto = dir === 'SHORT'
            ? minRsi < th
            : maxRsi > (100 - th);

          const grid = dir === 'SHORT' ? gridShort : gridLong;
          if (isVeto) add(grid[lb][th].veto, sim.result);
          else        add(grid[lb][th].ok,   sim.result);
        }
      }
    }

    console.log(' ok');
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  console.log('\n════════════════════════════════════════════════════════════════════════');
  console.log(' CIMA RSI ORIGIN GATE — SHORT | OOS 2024-06-01 → hoy');
  console.log('════════════════════════════════════════════════════════════════════════');
  console.log(` Símbolos: ${SYMBOLS.length} | Lupa gate activo`);
  console.log(`\n BASELINE CIMA SHORT (sin gate): ${fmt(baseline.short)}`);
  console.log(`  BASELINE CIMA LONG  (sin gate): ${fmt(baseline.long)}`);
  console.log('');

  for (const lb of LOOKBACKS) {
    console.log(`\n ── LOOKBACK = ${lb} velas (${lb * 15 / 60}h antes del pico) ──`);
    console.log(` ${'Threshold'.padEnd(10)} ${'PASA GATE (origin ok)'.padEnd(40)} ${'VETADO (recovery)'.padEnd(40)} ${'Filter%'}`);
    console.log(' ' + '─'.repeat(100));

    for (const th of THRESHOLDS) {
      const ok   = gridShort[lb][th].ok;
      const veto = gridShort[lb][th].veto;
      const total = n(ok) + n(veto);
      const filterPct = total ? (n(veto) / total * 100).toFixed(1) : '─';
      const wrGain = n(ok) >= 15 && !isNaN(wr(ok))
        ? `(+${(wr(ok) - wr(baseline.short)).toFixed(1)}pp vs base)`
        : '';

      console.log(
        ` min_rsi<${String(th).padEnd(3)}  ` +
        `${fmt(ok).padEnd(40)} ` +
        `${fmt(veto).padEnd(40)} ` +
        `${String(filterPct).padStart(5)}%  ${wrGain}`
      );
    }
  }

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────
  console.log('\n════════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN — Mejor combo (mayor WR con gate + señales suficientes):');
  console.log('════════════════════════════════════════════════════════════════════════');

  let bestWr = wr(baseline.short);
  let bestCombo = 'baseline';

  for (const lb of LOOKBACKS) {
    for (const th of THRESHOLDS) {
      const ok = gridShort[lb][th].ok;
      if (n(ok) >= 30 && wr(ok) > bestWr) {
        bestWr = wr(ok);
        bestCombo = `lookback=${lb} threshold=${th}`;
      }
    }
  }

  console.log(` Baseline:  ${fmt(baseline.short)}`);
  console.log(` Mejor:     ${bestCombo} → WR ${bestWr.toFixed(1)}%`);
  console.log('');

  // También mostrar tabla de WR de vetados por combo (el "basura" que estamos filtrando)
  console.log(' WR de señales VETADAS (debería ser significativamente menor al baseline):');
  console.log(` ${'Combo'.padEnd(25)} ${'Vetadas WR'}`);
  for (const lb of LOOKBACKS) {
    for (const th of THRESHOLDS) {
      const veto = gridShort[lb][th].veto;
      if (n(veto) >= 10) {
        console.log(`  lb=${lb} th=${th}:             ${fmt(veto)}`);
      }
    }
  }
  console.log('════════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
