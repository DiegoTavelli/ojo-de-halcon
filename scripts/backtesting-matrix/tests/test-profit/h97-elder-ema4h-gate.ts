/**
 * h97 — Gate Elder EMA 4h: ¿las señales cerca del EMA 4h tienen mejor WR?
 *
 * Hipótesis (mesa de trabajo 2026-06-30):
 *   Elder Triple Screen establece que la entrada óptima SHORT ocurre cuando
 *   el precio retrocede AL EMA de la escala mayor (4h) — el "rebote al EMA".
 *   Si ema4hDistPct ≈ 0% (precio tocando el EMA 4h) → setup Elder completo.
 *   Si ema4hDistPct muy negativo → precio lejos por debajo del EMA → entrada tardía.
 *   Si ema4hDistPct muy positivo → precio sobre el EMA → aún no retrocedió.
 *
 * Test:
 *   Segmentar las señales gateadas (score≥4 + fgOk + c0Ok) por ema4hDistPct
 *   en bandas absolutas: ≤0.5%, 0.5-1%, 1-2%, 2-5%, 5-10%, 10%+
 *   Mostrar WR IS / OOS por banda para SHORT y LONG por separado.
 *
 *   También: ema4hSlope — ¿el WR es mejor cuando el EMA 4h baja (SHORT)?
 *   Y: ema1hDistPct — ¿el precio 1h cerca del EMA 1h agrega algo?
 *
 * 16 símbolos | IS: 2024-06-01→2025-06-01 | OOS: 2025-06-01→2026-06-30
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h97-elder-ema4h-gate.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A }                          from '../../framework/engine/gates';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT',
  'LINKUSDT', 'AVAXUSDT', 'DOTUSDT', 'NEARUSDT', 'INJUSDT',
  'ARBUSDT', 'OPUSDT', 'LDOUSDT', 'WLDUSDT', 'RUNEUSDT', 'TIAUSDT',
];

const FROM    = new Date('2024-06-01').getTime();
const IS_END  = new Date('2025-06-01').getTime();
const TO      = new Date('2026-06-30').getTime();
const CTX     = 90 * 86_400_000;
const ATR_MULT = 0.05;
const RR       = 1.2;

// ─── Bandas ema4hDistPct (valor absoluto — SHORT y LONG son simétricos) ───────

const DIST_BANDS = [
  { label: '≤0.5%',  min: 0,   max: 0.5  },
  { label: '0.5–1%', min: 0.5, max: 1.0  },
  { label: '1–2%',   min: 1.0, max: 2.0  },
  { label: '2–5%',   min: 2.0, max: 5.0  },
  { label: '5–10%',  min: 5.0, max: 10.0 },
  { label: '10%+',   min: 10,  max: 9999 },
];

// ─── Cell ─────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const addCell = (c: Cell, r: 'TP' | 'SL') => { r === 'TP' ? c.tp++ : c.sl++; };
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp / n * 100).toFixed(1) + '%' : '—'; };
const nn  = (c: Cell) => c.tp + c.sl;

// ─── Main ─────────────────────────────────────────────────────────────────────

interface BandRow {
  is:   { short: Cell; long: Cell; };
  oos:  { short: Cell; long: Cell; };
}

async function main() {
  // Totales globales por banda
  const rows: BandRow[] = DIST_BANDS.map(() => ({
    is:  { short: mkCell(), long: mkCell() },
    oos: { short: mkCell(), long: mkCell() },
  }));

  // También totales sin filtro EMA (baseline)
  const baseline = {
    is:  { short: mkCell(), long: mkCell() },
    oos: { short: mkCell(), long: mkCell() },
  };

  // Datos para slope analysis: ema4hSlope negativo (bajando) vs positivo (subiendo)
  const slopeNeg = { is: { short: mkCell(), long: mkCell() }, oos: { short: mkCell(), long: mkCell() } };
  const slopePos = { is: { short: mkCell(), long: mkCell() }, oos: { short: mkCell(), long: mkCell() } };

  let totalSignals = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const sigs = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    });

    for (const sig of sigs) {
      // Gates base (producción sin IC_TABLES): c0Ok + fgOk + M1A gate (score≥4 ANCHOR)
      if (!sig.c0Ok || !sig.fgOk) continue;
      const m1aEval = evaluateM1A(sig);
      if (!m1aEval.gate) continue;

      const sim = simulateTrade(sig, bars15m, { atrMult: ATR_MULT, rrRatio: RR, maxBars: 96 });
      const result = sim.result;
      if (result !== 'TP' && result !== 'SL') continue;

      totalSignals++;
      const period = sig.ts >= IS_END ? 'oos' : 'is';
      const dir    = sig.dir === 'SHORT' ? 'short' : 'long';

      // Baseline (sin gate EMA)
      addCell(baseline[period][dir], result);

      // Slope del EMA 4h
      const slope = sig.ctx4h.ema4hSlope;
      if (!isNaN(slope)) {
        if (slope < 0) addCell(slopeNeg[period][dir], result);
        else           addCell(slopePos[period][dir], result);
      }

      // Banda ema4hDistPct (valor absoluto — distancia al EMA sin importar lado)
      const dist = Math.abs(sig.ctx4h.ema4hDistPct);
      if (!isNaN(dist)) {
        const bi = DIST_BANDS.findIndex(b => dist >= b.min && dist < b.max);
        if (bi >= 0) addCell(rows[bi][period][dir], result);
      }
    }

    process.stdout.write(` ✓\n`);
  }

  // ─── Output ──────────────────────────────────────────────────────────────────

  console.log(`\n${'='.repeat(72)}`);
  console.log(` H97 — Gate Elder EMA 4h | ${totalSignals} trades gateados (M1A c0Ok+fg+score≥4)`);
  console.log(`${'='.repeat(72)}\n`);

  // Baseline
  console.log('── BASELINE (sin gate EMA 4h) ──────────────────────────────────────');
  console.log(`  IS   SHORT: ${wr(baseline.is.short).padStart(6)} (N=${nn(baseline.is.short)})   LONG: ${wr(baseline.is.long).padStart(6)} (N=${nn(baseline.is.long)})`);
  console.log(`  OOS  SHORT: ${wr(baseline.oos.short).padStart(6)} (N=${nn(baseline.oos.short)})   LONG: ${wr(baseline.oos.long).padStart(6)} (N=${nn(baseline.oos.long)})`);

  // Slope analysis
  console.log('\n── SLOPE EMA 4h ─────────────────────────────────────────────────────');
  console.log('  EMA bajando (slope<0):');
  console.log(`    IS   SHORT: ${wr(slopeNeg.is.short).padStart(6)} (N=${nn(slopeNeg.is.short)})   LONG: ${wr(slopeNeg.is.long).padStart(6)} (N=${nn(slopeNeg.is.long)})`);
  console.log(`    OOS  SHORT: ${wr(slopeNeg.oos.short).padStart(6)} (N=${nn(slopeNeg.oos.short)})   LONG: ${wr(slopeNeg.oos.long).padStart(6)} (N=${nn(slopeNeg.oos.long)})`);
  console.log('  EMA subiendo (slope>0):');
  console.log(`    IS   SHORT: ${wr(slopePos.is.short).padStart(6)} (N=${nn(slopePos.is.short)})   LONG: ${wr(slopePos.is.long).padStart(6)} (N=${nn(slopePos.is.long)})`);
  console.log(`    OOS  SHORT: ${wr(slopePos.oos.short).padStart(6)} (N=${nn(slopePos.oos.short)})   LONG: ${wr(slopePos.oos.long).padStart(6)} (N=${nn(slopePos.oos.long)})`);

  // Bandas ema4hDistPct
  console.log('\n── BANDAS ema4hDistPct (|dist| desde EMA 4h) ───────────────────────');
  console.log(`  ${'Banda'.padEnd(10)}  ${'IS SHORT'.padEnd(14)}  ${'IS LONG'.padEnd(14)}  ${'OOS SHORT'.padEnd(14)}  ${'OOS LONG'}`);
  console.log(`  ${'-'.repeat(72)}`);
  for (let i = 0; i < DIST_BANDS.length; i++) {
    const r = rows[i];
    const b = DIST_BANDS[i].label.padEnd(10);
    const is_s  = `${wr(r.is.short).padStart(6)} N=${nn(r.is.short)}`;
    const is_l  = `${wr(r.is.long).padStart(6)} N=${nn(r.is.long)}`;
    const oos_s = `${wr(r.oos.short).padStart(6)} N=${nn(r.oos.short)}`;
    const oos_l = `${wr(r.oos.long).padStart(6)} N=${nn(r.oos.long)}`;
    console.log(`  ${b}  ${is_s.padEnd(14)}  ${is_l.padEnd(14)}  ${oos_s.padEnd(14)}  ${oos_l}`);
  }

  console.log(`\n${'='.repeat(72)}`);
  console.log(` Conclusión Elder: comparar OOS SHORT en banda ≤1% vs baseline.`);
  console.log(` Si WR sube >3pp → price@EMA gate tiene edge real.`);
  console.log(`${'='.repeat(72)}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
