/**
 * h99 — SL/TP Parameter Sweep
 *
 * Toma las señales de h98 (CSV) y las re-simula con múltiples combinaciones
 * de ATR_MULT × RR_RATIO usando velas 1m reales.
 *
 * Por qué re-simular en lugar de leer el CSV: el CSV de h98 fue generado con
 * ATR_MULT=0.05 / RR=1.2. Con parámetros más amplios el outcome cambia —
 * necesitamos iterar las velas 1m con cada set de parámetros.
 *
 * Los filtros de régimen aplicados son los mejores hallazgos de h98:
 *   A) GRIS_CLEAN + peakCount≥3         (WR base 66.7%, N=42 OOS)
 *   B) peakCount≥3 + adx<20             (WR base 60.0%, N=55 OOS)
 *   C) s1=BULL + macdHist4h<0           (WR base 61.2%, N=67 OOS — mayor N)
 *   D) SIN FILTRO (baseline c0Ok+fgOk)  (WR base 43.6% — control)
 *
 * Parámetros a sweepear:
 *   ATR_MULT: 0.05 / 0.30 / 0.60 / 1.00
 *   RR_RATIO: 1.0  / 1.5  / 2.0  / 3.0
 *   (16 combinaciones × 4 grupos = 64 celdas por período)
 *
 * MAX_BARS_1M extendido a 72h (4320 barras) para dar tiempo a TPs amplios.
 *
 * Output por combinación (grupo × atrMult × rrRatio):
 *   WR IS | WR OOS | N IS | N OOS | EV IS | EV OOS
 *   EV = (WR × RR) - (1-WR)   ← expectativa matemática por trade
 *
 * SOLUSDT | IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h99-sltp-sweep.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL   = 'SOLUSDT';
const FROM     = new Date('2024-06-01').getTime();
const IS_END   = new Date('2025-06-01').getTime();
const TO       = new Date('2026-06-30').getTime();
const CTX      = 90 * 86_400_000;

// Extendido a 72h para que TPs amplios (~3%) tengan tiempo de alcanzarse
const MAX_BARS_1M = 4320;  // 72h × 60min

// Parámetros a sweepear
const ATR_MULTS  = [0.05, 0.30, 0.60, 1.00];
const RR_RATIOS  = [1.0, 1.5, 2.0, 3.0];

// ─── Grupos de régimen (filtros h98) ─────────────────────────────────────────

interface RegimeFilter {
  name: string;
  fn: (sig: RawSignal, ctx: SigContext) => boolean;
}

interface SigContext {
  ciRegime:    string | null;
  peakCount:   number;
  adx1h:       number;
  s1:          string;
  macdHist4h:  number;
}

// El contexto extra lo calculamos inline para cada señal
function buildSigContext(sig: RawSignal): SigContext {
  const ctx4h = sig.ctx4h;
  const ctx1h = sig.ctx1h;
  return {
    ciRegime:   ctx1h?.ciRegime ?? null,
    peakCount:  sig.peakCount ?? 0,
    adx1h:      ctx1h?.adx ?? 0,
    s1:         ctx4h?.s1 ?? 'NEUTRAL',
    macdHist4h: ctx4h?.macdHist ?? 0,
  };
}

const REGIME_GROUPS: RegimeFilter[] = [
  {
    name: 'CONTROL (c0+fg)',
    fn: () => true,
  },
  {
    name: 'GRIS_CLEAN + peakCount≥3',
    fn: (_, ctx) => ctx.ciRegime === 'GRIS_CLEAN' && ctx.peakCount >= 3,
  },
  {
    name: 'peakCount≥3 + adx<20',
    fn: (_, ctx) => ctx.peakCount >= 3 && ctx.adx1h < 20,
  },
  {
    name: 's1=BULL + macdHist<0',
    fn: (_, ctx) => ctx.s1 === 'BULL' && ctx.macdHist4h < 0,
  },
  {
    name: 'GRIS_CLEAN + peakCount≥3 + adx<20',
    fn: (_, ctx) => ctx.ciRegime === 'GRIS_CLEAN' && ctx.peakCount >= 3 && ctx.adx1h < 20,
  },
];

// ─── Simulador 1m ─────────────────────────────────────────────────────────────

interface Sim1mResult {
  outcome:    'TP' | 'SL' | 'OPEN';
  barsToExit: number;
  slDistPct:  number;
}

function simulate1m(
  sig:      RawSignal,
  bars15m:  Candle[],
  bars1m:   Candle[],
  atrMult:  number,
  rrRatio:  number,
): Sim1mResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar || !ctx4h) return { outcome: 'OPEN', barsToExit: 0, slDistPct: 0 };

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * atrMult;

  if (slDist <= 0 || entry <= 0) return { outcome: 'OPEN', barsToExit: 0, slDistPct: 0 };

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const slDistPct = slDist / entry * 100;

  const entryTs = entryBar.ts;
  const start1m = bars1m.findIndex(b => b.ts >= entryTs);
  if (start1m < 0) return { outcome: 'OPEN', barsToExit: 0, slDistPct };

  const limit = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { outcome: 'SL', barsToExit: i - start1m, slDistPct };
      if (b.l <= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, slDistPct };
    } else {
      if (b.l <= slPrice) return { outcome: 'SL', barsToExit: i - start1m, slDistPct };
      if (b.h >= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, slDistPct };
    }
  }

  return { outcome: 'OPEN', barsToExit: MAX_BARS_1M, slDistPct };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const wrPct  = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp / n * 100).toFixed(1) + '%' : '—  '; };
const nn     = (c: Cell) => c.tp + c.sl;
// Expectativa matemática: positiva = sistema ganador
const ev     = (c: Cell, rr: number) => {
  const n = c.tp + c.sl;
  if (!n) return '—';
  const wrv = c.tp / n;
  return ((wrv * rr) - (1 - wrv)).toFixed(3);
};

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'='.repeat(80)}`);
  console.log(` H99 — SL/TP Parameter Sweep | ${SYMBOL} | 72h window`);
  console.log(`${'='.repeat(80)}\n`);

  console.log(' Cargando velas...');
  const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO, false),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);
  console.log(` ✓ 4h=${bars4h.length} | 1h=${bars1h.length} | 15m=${bars15m.length} | 1m=${bars1m.length}\n`);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  const signals = allSignals.filter(s => s.c0Ok && s.fgOk);
  console.log(` Señales con c0Ok+fgOk: ${signals.length}\n`);

  // ─── Pre-calcular contexto de régimen por señal ────────────────────────────
  const sigContexts = signals.map(s => buildSigContext(s));

  // ─── Estructura de resultados: [grupoIdx][atrIdx][rrIdx] → { is, oos } ─────
  type PeriodCells = { is: Cell; oos: Cell };
  const results: PeriodCells[][][] = REGIME_GROUPS.map(() =>
    ATR_MULTS.map(() => RR_RATIOS.map(() => ({ is: mkCell(), oos: mkCell() })))
  );

  // ─── Loop principal ────────────────────────────────────────────────────────
  console.log(' Simulando (puede tomar varios minutos con MAX=72h)...\n');

  let processed = 0;
  for (let si = 0; si < signals.length; si++) {
    const sig = signals[si];
    const sigCtx = sigContexts[si];
    const isOos = sig.ts >= IS_END ? 'oos' : 'is';

    // Simular para cada combinación de parámetros
    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const sim = simulate1m(sig, bars15m, bars1m, ATR_MULTS[ai], RR_RATIOS[ri]);
        if (sim.outcome === 'OPEN') continue;

        // Acumular en cada grupo si la señal pasa el filtro
        for (let gi = 0; gi < REGIME_GROUPS.length; gi++) {
          if (!REGIME_GROUPS[gi].fn(sig, sigCtx)) continue;
          const cell = results[gi][ai][ri][isOos];
          if (sim.outcome === 'TP') cell.tp++;
          else cell.sl++;
        }
      }
    }

    processed++;
    if (processed % 500 === 0) process.stdout.write(` ${processed}/${signals.length}...\r`);
  }

  console.log(` ✓ ${processed} señales procesadas\n`);

  // ─── Output ───────────────────────────────────────────────────────────────
  for (let gi = 0; gi < REGIME_GROUPS.length; gi++) {
    const group = REGIME_GROUPS[gi];
    console.log(`\n${'─'.repeat(80)}`);
    console.log(` GRUPO: ${group.name}`);
    console.log(`${'─'.repeat(80)}`);

    // Header
    console.log(
      ' ATR_MULT  RR_RATIO |' +
      '  IS WR (N)     IS EV  |' +
      '  OOS WR (N)    OOS EV'
    );
    console.log(' ' + '-'.repeat(78));

    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const { is, oos } = results[gi][ai][ri];
        const atrStr = ATR_MULTS[ai].toFixed(2).padStart(4);
        const rrStr  = RR_RATIOS[ri].toFixed(1).padStart(3);
        const isWr   = wrPct(is).padStart(7);
        const isN    = String(nn(is)).padStart(5);
        const isEv   = ev(is, RR_RATIOS[ri]).padStart(7);
        const oosWr  = wrPct(oos).padStart(7);
        const oosN   = String(nn(oos)).padStart(5);
        const oosEv  = ev(oos, RR_RATIOS[ri]).padStart(7);

        // Marcar las mejores combinaciones (EV OOS > 0.3)
        const evOosNum = nn(oos) > 0 ? (oos.tp / nn(oos) * RR_RATIOS[ri]) - (oos.sl / nn(oos)) : -99;
        const star = evOosNum > 0.5 ? ' ⭐' : evOosNum > 0.3 ? ' ✅' : '';

        console.log(
          ` ${atrStr}      ${rrStr}    |` +
          `  ${isWr} (N=${isN})  ${isEv}  |` +
          `  ${oosWr} (N=${oosN})  ${oosEv}${star}`
        );
      }
      if (ai < ATR_MULTS.length - 1) console.log(' ' + '-'.repeat(78));
    }
  }

  // ─── Tabla resumen: top 10 combinaciones por EV OOS ───────────────────────
  console.log(`\n${'='.repeat(80)}`);
  console.log(' TOP COMBINACIONES — ordenado por EV OOS (N_OOS≥10)');
  console.log(`${'='.repeat(80)}`);
  console.log(' Grupo                              ATR   RR  | WR OOS    N | EV OOS');
  console.log(' ' + '-'.repeat(78));

  interface TopEntry {
    group: string;
    atrMult: number;
    rrRatio: number;
    oosWr: number;
    oosN: number;
    oosEv: number;
  }

  const topEntries: TopEntry[] = [];
  for (let gi = 0; gi < REGIME_GROUPS.length; gi++) {
    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const { oos } = results[gi][ai][ri];
        const n = nn(oos);
        if (n < 10) continue;
        const wrv = oos.tp / n;
        const evv = (wrv * RR_RATIOS[ri]) - (1 - wrv);
        topEntries.push({
          group: REGIME_GROUPS[gi].name,
          atrMult: ATR_MULTS[ai],
          rrRatio: RR_RATIOS[ri],
          oosWr: wrv,
          oosN: n,
          oosEv: evv,
        });
      }
    }
  }

  topEntries.sort((a, b) => b.oosEv - a.oosEv);
  for (const e of topEntries.slice(0, 15)) {
    const groupStr = e.group.substring(0, 34).padEnd(34);
    const atrStr   = e.atrMult.toFixed(2).padStart(4);
    const rrStr    = e.rrRatio.toFixed(1).padStart(3);
    const wrStr    = (e.oosWr * 100).toFixed(1).padStart(6) + '%';
    const nStr     = String(e.oosN).padStart(4);
    const evStr    = e.oosEv.toFixed(3).padStart(7);
    const star     = e.oosEv > 0.5 ? ' ⭐' : '';
    console.log(` ${groupStr}  ${atrStr}  ${rrStr} | ${wrStr}  ${nStr} | ${evStr}${star}`);
  }

  // ─── CSV de resultados detallados ─────────────────────────────────────────
  const csvPath = path.resolve(__dirname, '../../.cache/h99-sltp-sweep-results.csv');
  const csvRows: string[] = [
    'group,atrMult,rrRatio,is_wr,is_n,is_ev,oos_wr,oos_n,oos_ev'
  ];

  for (let gi = 0; gi < REGIME_GROUPS.length; gi++) {
    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const { is, oos } = results[gi][ai][ri];
        const isN  = nn(is);
        const oosN = nn(oos);
        const isWrv  = isN  ? is.tp  / isN  : 0;
        const oosWrv = oosN ? oos.tp / oosN : 0;
        const isEv   = isN  ? (isWrv  * RR_RATIOS[ri]) - (1 - isWrv)  : 0;
        const oosEv  = oosN ? (oosWrv * RR_RATIOS[ri]) - (1 - oosWrv) : 0;
        csvRows.push([
          `"${REGIME_GROUPS[gi].name}"`,
          ATR_MULTS[ai], RR_RATIOS[ri],
          isWrv.toFixed(4),  isN,  isEv.toFixed(4),
          oosWrv.toFixed(4), oosN, oosEv.toFixed(4),
        ].join(','));
      }
    }
  }

  fs.writeFileSync(csvPath, csvRows.join('\n'));
  console.log(`\n CSV exportado → ${csvPath}\n`);
  console.log(`${'='.repeat(80)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
