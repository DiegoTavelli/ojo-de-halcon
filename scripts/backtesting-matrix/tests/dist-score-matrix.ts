/**
 * DISTRIBUCIÓN — Score Matrix v1
 *
 * Base fija: 1h internal OBs ≥2 dentro del 8%, RSI zone [35,50)
 * Variables nuevas:
 *   A) multi-peak RSI declinante en 1h (≥2 picos, cada uno ≥4pp menor)
 *   B) ratio vol verde/rojo en 15m < threshold
 *   C) CHoCH bearish count en 15m últimas 8h
 *
 * Output: tabla con WR para cada combinación de filtros adicionales
 *
 * Ejecutar:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/dist-score-matrix.ts
 */

import { fetchCandles }                          from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../framework/indicators/index';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { calcSmc }                               from '../framework/engine/smc-engine';
import { lookup4h, lookup1h }                    from '../framework/data/context-builder';
import type { Bar }                              from '../framework/data/fetcher';
import type { BarContext4h }                     from '../framework/data/context-builder';

// ─── Config fija (mejor resultado de lpsy-matrix) ────────────────────────────

const SYMBOLS          = ['SOLUSDT', 'NEARUSDT', 'LINKUSDT', 'ADAUSDT'] as const;
const FROM             = new Date('2024-06-01T00:00:00Z').getTime();
const TO               = Date.now();
const CTX              = 60 * 86_400_000;

// Base: solo RSI zone (OBs van dentro del score)
const RSI_ZONE_MIN     = 33;
const RSI_ZONE_MAX     = 55;   // zona amplia — el score filtra

// Extremo previo
const EXTREME_THRESHOLD = 62;
const EXTREME_LOOKBACK  = 32;     // 8h en 15m
const EXTREME_DROP_MIN  = 12;

// ─── Parámetros variables a combinar ─────────────────────────────────────────

// A) Multi-peak RSI 1h declinante
const PEAK_MIN_DROPS   = [3, 4, 5]  as const;   // mínimo pp de caída entre picos
const PEAK_MIN_COUNT   = [2, 3]     as const;   // picos mínimos requeridos

// B) Ratio volumen verde/rojo en 15m
const VOL_RATIOS       = [0.65, 0.75, 0.85] as const;  // green/red < threshold

// C) CHoCH bearish recientes en 15m
const CHOCH_MIN_COUNTS = [1, 2] as const;   // CHoCH bajistas en últimas 8h

// ─── Tipos ───────────────────────────────────────────────────────────────────

interface DistCandidate {
  i15m:     number;
  ts:       number;
  rsi15m:   number;
  dir:      'SHORT' | 'LONG';
  bar:      Bar;
  ctx4h:    BarContext4h;
  // Dimensiones precomputadas
  obCount:  number;          // OBs en 1h dentro de 8%
  rsiPeaks1h: { rsi: number; ts: number }[];  // picos RSI 1h detectados (últimos 8)
  volRatio: number;          // avg verde / avg rojo últimas 20 velas 15m
  chochCount: number;        // CHoCH bearish en últimas 8h en 15m
}

interface ComboKey {
  peakDrop:   number;
  peakCount:  number;
  volRatio:   number;
  chochCount: number;
}

interface ComboResult {
  tp:   number;
  n:    number;
  wr:   number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function localPeak(rsi: number[], i: number): boolean {
  return i >= 2 && i + 2 < rsi.length &&
    !isNaN(rsi[i]) && !isNaN(rsi[i-1]) && !isNaN(rsi[i+1]) &&
    rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1] &&
    rsi[i] > rsi[i-2] && rsi[i] > rsi[i+2];
}

function findPriorExtreme(rsi: number[], i: number): number | null {
  let best: number | null = null;
  for (let j = Math.max(0, i - EXTREME_LOOKBACK); j < i; j++) {
    if (!isNaN(rsi[j]) && rsi[j] >= EXTREME_THRESHOLD) {
      if (best === null || rsi[j] > best) best = rsi[j];
    }
  }
  return best;
}

/** Detecta picos RSI declinantes en barras 1h, devuelve los últimos N picos */
function detectRsiPeaks1h(
  bars1h: Bar[],
  untilTs: number,
  lookback1h: number = 72,    // últimas 72h de 1h bars
  minSpacing: number = 3,     // mínimo 3h entre picos
): { rsi: number; ts: number }[] {
  const slice = bars1h.filter(b => b.ts <= untilTs).slice(-lookback1h);
  const rsi1h = calcWilderRsi(slice.map(b => b.c));
  const peaks: { rsi: number; ts: number }[] = [];

  for (let i = 2; i < slice.length - 2; i++) {
    if (localPeak(rsi1h, i)) {
      const prev = peaks[peaks.length - 1];
      const prevIdx = prev ? slice.findIndex(b => b.ts === prev.ts) : -999;
      if (!prev || (i - prevIdx) >= minSpacing) {
        peaks.push({ rsi: rsi1h[i], ts: slice[i].ts });
      }
    }
  }
  return peaks;
}

/** ¿Los últimos N picos son declinantes con caída ≥ minDrop entre cada par? */
function hasDecliningPeaks(
  peaks: { rsi: number }[],
  minCount: number,
  minDrop: number,
): boolean {
  if (peaks.length < minCount) return false;
  // Verificar los últimos minCount picos
  const tail = peaks.slice(-minCount);
  for (let i = 1; i < tail.length; i++) {
    if (tail[i-1].rsi - tail[i].rsi < minDrop) return false;
  }
  return true;
}

/** Ratio avg vol verde / avg vol rojo en las últimas N velas 15m */
function volPressureRatio(bars15m: Bar[], fromIdx: number, n: number = 20): number {
  const slice = bars15m.slice(Math.max(0, fromIdx - n), fromIdx + 1);
  const greenVols = slice.filter(b => b.c >= b.o).map(b => b.v);
  const redVols   = slice.filter(b => b.c < b.o).map(b => b.v);
  if (greenVols.length === 0 || redVols.length === 0) return 1;
  const avgGreen = greenVols.reduce((a, b) => a + b, 0) / greenVols.length;
  const avgRed   = redVols.reduce((a, b) => a + b, 0) / redVols.length;
  return avgRed > 0 ? avgGreen / avgRed : 1;
}

/** Cuenta CHoCH bajistas en 15m dentro de las últimas windowMs ms */
function countBearishChoch(smcResult: ReturnType<typeof calcSmc>, fromTs: number, windowMs: number = 8 * 3600_000): number {
  return smcResult.recentStructure.filter(ev =>
    ev.type === 'CHoCH' &&
    ev.bias === 'BEARISH' &&
    ev.time >= fromTs - windowMs
  ).length;
}

// ─── Carga de datos por símbolo ───────────────────────────────────────────────

async function buildCandidates(symbol: string): Promise<{ candidates: DistCandidate[]; bars15m: Bar[] }> {
  const bars4h  = await fetchCandles(symbol, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(symbol, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(symbol, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));

  const candidates: DistCandidate[] = [];

  for (let i = EXTREME_LOOKBACK + 1; i < bars15m.length - 1; i++) {
    const rNow = rsi15m[i];
    if (isNaN(rNow) || rNow < RSI_ZONE_MIN || rNow >= RSI_ZONE_MAX) continue;
    if (!localPeak(rsi15m, i)) continue;

    const ts  = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    // Extremo previo
    const extreme = findPriorExtreme(rsi15m, i);
    if (!extreme) continue;
    if (extreme - rNow < EXTREME_DROP_MIN) continue;

    // Contexto macro
    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const c0Ok = ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL';
    if (!c0Ok) continue;
    if (hourIn4hWindow(ts) >= 3) continue;
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;

    // ── Precomputar dimensiones ──

    // OB count en 1h
    const bars1hSlice = bars1h.filter(b => b.ts <= ts).slice(-300).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    let obCount = 0;
    if (bars1hSlice.length >= 50) {
      const smc1h = calcSmc(bars1hSlice, 50, 5);
      obCount = smc1h.internalOrderBlocks.filter(ob =>
        ob.bias === 'BEARISH' && ob.distPct < 0 && Math.abs(ob.distPct) <= 8
      ).length;
    }

    // RSI peaks en 1h
    const rsiPeaks1h = detectRsiPeaks1h(bars1h, ts);

    // Vol ratio en 15m últimas 20 velas
    const volRatio = volPressureRatio(bars15m, i);

    // CHoCH bearish en 15m últimas 8h
    const smc15mSlice = bars15m.slice(Math.max(0, i - 500), i + 1).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    let chochCount = 0;
    if (smc15mSlice.length >= 50) {
      const smc15m = calcSmc(smc15mSlice, 50, 5);
      chochCount = countBearishChoch(smc15m, ts);
    }

    candidates.push({
      i15m: i, ts, rsi15m: rNow, dir: 'SHORT', bar: bars15m[i], ctx4h,
      obCount, rsiPeaks1h, volRatio, chochCount,
    });
  }

  return { candidates, bars15m };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  process.stdout.write('\nCargando datos para ' + SYMBOLS.join(', ') + '...\n');

  const allData: Record<string, { candidates: DistCandidate[]; bars15m: Bar[] }> = {};
  let totalBase = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    allData[sym] = await buildCandidates(sym);
    const n = allData[sym].candidates.length;
    totalBase += n;
    process.stdout.write(`${n} candidatos (base RSI[33,55))\n`);
  }
  process.stdout.write(`  Total base: ${totalBase}\n\n`);

  // ─── Sweep de combinaciones ──────────────────────────────────────────────

  type Row = {
    label: string;
    results: Record<string, ComboResult>;
    totalN: number;
    totalWR: number;
  };

  const rows: Row[] = [];

  // Baseline: solo OB (sin filtros extra)
  {
    const row: Row = { label: 'BASE (OB≥2@8% [35,50))                  ', results: {}, totalN: 0, totalWR: 0 };
    let tp = 0, n = 0;
    for (const sym of SYMBOLS) {
      const { candidates, bars15m } = allData[sym];
      let stp = 0, sn = 0;
      for (const c of candidates) {
        const sim = simulateTrade({ dir: c.dir, m1Idx: c.i15m, m1Bar: c.bar, ts: c.ts, ctx4h: c.ctx4h } as any, bars15m, {});
        if (sim.result === 'OPEN') continue;
        sn++; if (sim.result === 'TP') stp++;
      }
      row.results[sym] = { n: sn, tp: stp, wr: sn > 0 ? stp/sn*100 : 0 };
      tp += stp; n += sn;
    }
    row.totalN = n; row.totalWR = n > 0 ? tp/n*100 : 0;
    rows.push(row);
  }

  // Combinaciones: A only, B only, C only, A+B, A+C, B+C, A+B+C
  // Para A: iterar sobre peakDrop y peakCount
  // Para B: iterar sobre volRatio
  // Para C: iterar sobre chochCount

  const filterCombos = [
    // Solo A (multi-peak)
    ...PEAK_MIN_DROPS.flatMap(pd =>
      PEAK_MIN_COUNT.map(pc => ({
        label: `A  peak≥${pc} drop≥${pd}pp                        `,
        filterA: true, peakDrop: pd, peakCount: pc,
        filterB: false, volThresh: 99,
        filterC: false, chochMin: 0,
      }))
    ),
    // Solo B (vol ratio)
    ...VOL_RATIOS.map(vr => ({
      label: `B  vol<${vr}                                 `,
      filterA: false, peakDrop: 0, peakCount: 0,
      filterB: true, volThresh: vr,
      filterC: false, chochMin: 0,
    })),
    // Solo C (CHoCH)
    ...CHOCH_MIN_COUNTS.map(cm => ({
      label: `C  choch≥${cm}                               `,
      filterA: false, peakDrop: 0, peakCount: 0,
      filterB: false, volThresh: 99,
      filterC: true, chochMin: cm,
    })),
    // A+B (mejor combo A + mejor B)
    ...PEAK_MIN_DROPS.slice(0, 2).flatMap(pd =>
      [2].flatMap(pc =>
        [0.75].map(vr => ({
          label: `A+B peak≥${pc} drop≥${pd}pp + vol<${vr}          `,
          filterA: true, peakDrop: pd, peakCount: pc,
          filterB: true, volThresh: vr,
          filterC: false, chochMin: 0,
        }))
      )
    ),
    // A+C
    ...PEAK_MIN_DROPS.slice(0, 2).flatMap(pd =>
      [2].flatMap(pc =>
        [1].map(cm => ({
          label: `A+C peak≥${pc} drop≥${pd}pp + choch≥${cm}         `,
          filterA: true, peakDrop: pd, peakCount: pc,
          filterB: false, volThresh: 99,
          filterC: true, chochMin: cm,
        }))
      )
    ),
    // B+C
    ...[0.75].flatMap(vr =>
      [1, 2].map(cm => ({
        label: `B+C vol<${vr} + choch≥${cm}                    `,
        filterA: false, peakDrop: 0, peakCount: 0,
        filterB: true, volThresh: vr,
        filterC: true, chochMin: cm,
      }))
    ),
    // A+B+C
    ...[[4, 2, 0.75, 1], [3, 2, 0.75, 1], [4, 3, 0.75, 1]].map(([pd, pc, vr, cm]) => ({
      label: `A+B+C peak≥${pc} drop≥${pd}pp vol<${vr} choch≥${cm}  `,
      filterA: true, peakDrop: pd, peakCount: pc,
      filterB: true, volThresh: vr,
      filterC: true, chochMin: cm,
    })),
  ];

  for (const combo of filterCombos) {
    const row: Row = { label: combo.label, results: {}, totalN: 0, totalWR: 0 };
    let tp = 0, n = 0;

    for (const sym of SYMBOLS) {
      const { candidates, bars15m } = allData[sym];
      let stp = 0, sn = 0;

      for (const c of candidates) {
        // Filtro A: multi-peak RSI 1h declinante
        if (combo.filterA) {
          if (!hasDecliningPeaks(c.rsiPeaks1h, combo.peakCount, combo.peakDrop)) continue;
        }
        // Filtro B: vol ratio
        if (combo.filterB && c.volRatio >= combo.volThresh) continue;
        // Filtro C: CHoCH count
        if (combo.filterC && c.chochCount < combo.chochMin) continue;

        const sim = simulateTrade(
          { dir: c.dir, m1Idx: c.i15m, m1Bar: c.bar, ts: c.ts, ctx4h: c.ctx4h } as any,
          bars15m, {},
        );
        if (sim.result === 'OPEN') continue;
        sn++; if (sim.result === 'TP') stp++;
      }

      row.results[sym] = { n: sn, tp: stp, wr: sn > 0 ? stp/sn*100 : 0 };
      tp += stp; n += sn;
    }

    row.totalN = n;
    row.totalWR = n > 0 ? tp/n*100 : 0;
    rows.push(row);
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  const symShort = SYMBOLS.map(s => s.replace('USDT', '').padStart(5));
  const header = [
    'Filtro'.padEnd(45),
    ...symShort.map(s => `${s}N`.padStart(6)),
    ...symShort.map(s => `${s}WR`.padStart(7)),
    'totN'.padStart(5),
    'avgWR'.padStart(7),
  ].join(' │ ');

  console.log('\n' + '═'.repeat(header.length));
  console.log(' DISTRIBUCIÓN Score Matrix — Base: RSI[33,55) + extremo≥62 + c0+h3+fg — ' + SYMBOLS.join('+'));
  console.log('═'.repeat(header.length));
  console.log(header);
  console.log('─'.repeat(header.length));

  // Sort: baseline primero, luego por WR desc
  const [base, ...rest] = rows;
  rest.sort((a, b) => b.totalWR - a.totalWR);
  const sorted = [base, ...rest];

  for (const row of sorted) {
    const line = [
      row.label.padEnd(45),
      ...SYMBOLS.map(s => String(row.results[s]?.n ?? 0).padStart(6)),
      ...SYMBOLS.map(s => {
        const r = row.results[s];
        return (!r || r.n === 0) ? '    —  ' : (r.wr.toFixed(1)+'%').padStart(7);
      }),
      String(row.totalN).padStart(5),
      (row.totalN > 0 ? row.totalWR.toFixed(1)+'%' : '—').padStart(7),
    ].join(' │ ');
    console.log(line);
  }

  console.log('─'.repeat(header.length));

  console.log('\n── Resumen ejecutivo ─────────────────────────────────────────');
  const withN = sorted.filter(r => r.totalN >= 15);
  if (withN.length > 0) {
    const best = withN[0];
    console.log(`Mejor WR con N≥15: "${best.label.trim()}" → ${best.totalWR.toFixed(1)}% N=${best.totalN}`);
  }
  const with30 = sorted.filter(r => r.totalN >= 30);
  if (with30.length > 0) {
    const best30 = with30[0];
    console.log(`Mejor WR con N≥30: "${best30.label.trim()}" → ${best30.totalWR.toFixed(1)}% N=${best30.totalN}`);
  }

  // Gap: ¿qué dimensión más uplift?
  const baseWR = base.totalWR;
  console.log(`\nBaseline WR: ${baseWR.toFixed(1)}%`);
  const bestA = rest.filter(r => r.label.startsWith('A ') && r.totalN >= 10).sort((a,b)=>b.totalWR-a.totalWR)[0];
  const bestB = rest.filter(r => r.label.startsWith('B ') && r.totalN >= 10).sort((a,b)=>b.totalWR-a.totalWR)[0];
  const bestC = rest.filter(r => r.label.startsWith('C ') && r.totalN >= 10).sort((a,b)=>b.totalWR-a.totalWR)[0];
  if (bestA) console.log(`  A (multi-peak) mejor uplift: +${(bestA.totalWR-baseWR).toFixed(1)}pp → ${bestA.totalWR.toFixed(1)}% N=${bestA.totalN} [${bestA.label.trim()}]`);
  if (bestB) console.log(`  B (vol ratio)  mejor uplift: +${(bestB.totalWR-baseWR).toFixed(1)}pp → ${bestB.totalWR.toFixed(1)}% N=${bestB.totalN} [${bestB.label.trim()}]`);
  if (bestC) console.log(`  C (CHoCH)      mejor uplift: +${(bestC.totalWR-baseWR).toFixed(1)}pp → ${bestC.totalWR.toFixed(1)}% N=${bestC.totalN} [${bestC.label.trim()}]`);
}

main().catch(e => { console.error(e.message ?? e); process.exit(1); });
