/**
 * h106 — Validación OOS de combos S1+S2 — todos los símbolos
 *
 * PROPÓSITO:
 *   h102 encontró los mejores pares S1+S2 en IS (5 símbolos).
 *   h106 valida esos combos en OOS puro, cross-símbolo (49 símbolos).
 *   Un combo que sobrevive OOS con gap pequeño → entra al nuevo ic-matrix.config.ts.
 *
 * PREGUNTA CENTRAL:
 *   ¿Cuáles condiciones S1+S2 mejoran consistentemente WR/EV en OOS
 *   para CIMA y M1A, sobre todos los símbolos?
 *
 * COMBOS A VALIDAR:
 *   CIMA:
 *     C1: ema4hSlope=baja + rsi1hSlope<-5           (top IS combo h102)
 *     C2: s1_1h=BEAR + rsi1hSlope<-5                (S1+S2 momentum alineado)
 *     C3: ema4hSlope=baja + rsi1h≤50                (precio cediendo S1 + RSI 1h bajo)
 *     C4: s1_1h=BEAR + ema4hSlope=baja              (doble confirmación tendencia)
 *
 *   M1A:
 *     M1: ema4hDist=0.5-1% + s1_1h=BEAR            (top IS combo h102, N=31 IS)
 *     M2: s1_1h=BEAR + macdHist4h<0                 (alineación + momentum cediendo)
 *     M3: tsiAbove=false + s1_1h=BEAR               (TSI+S1 — h102 individual +6pp)
 *     M4: ema4hDist=0.5-1% + tsiAbove=false         (estructura S1+S2 independiente)
 *
 * PARÁMETROS:
 *   ATR=0.30, LOCK=60%→BE para ambos mecanismos
 *   RR=1.5 para CIMA (Config B h103)
 *   RR=1.0 para M1A (conservador — baseline negativo, validar si mejora)
 *
 * OUTPUT:
 *   Por combo: IS WR / OOS WR / gap / N — resumen aggregate + por símbolo
 *   Decisión arquitectónica: GATE (gate binario) / SCORE (+1 punto Lupa) / DESCARTA
 *
 * TIMING: ~49 símbolos × descarga 1m → puede tardar 15-30min la primera vez
 *         Con caché ya existente de h102/h103/h104 → ~5-10min
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h106-s1s2-combo-validation.ts
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Símbolos — todos los activos ─────────────────────────────────────────────

const PARAMS_FILE = path.join(__dirname, '../../../motor/data/matrix-params.json');
const rawParams   = JSON.parse(fs.readFileSync(PARAMS_FILE, 'utf-8'));
const SYMBOLS     = Object.keys(rawParams.symbols).filter((s: string) => rawParams.symbols[s].enabled);

// ─── Fechas ───────────────────────────────────────────────────────────────────

const FROM   = new Date('2024-06-01').getTime();
const IS_END = new Date('2025-06-01').getTime();
const TO     = new Date('2026-06-30').getTime();
const CTX    = 90 * 86_400_000;

// ─── Parámetros ───────────────────────────────────────────────────────────────

const ATR_MULT        = 0.30;
const RR_CIMA         = 1.5;
const RR_M1A          = 1.0;
const LOCK_PCT        = 0.60;  // 60% del camino al TP → mover SL a entry (breakeven)
const MAX_BARS_1M     = 96 * 15;
const M1A_MIN_SCORE   = 4;
const CIMA_MIN_SCORE  = 3;

// ─── Definición de combos ─────────────────────────────────────────────────────

interface ComboSpec {
  id:   string;
  mech: 'CIMA' | 'M1A';
  label: string;
  test: (sig: RawSignal) => boolean;
}

const COMBOS: ComboSpec[] = [
  // ── CIMA ──────────────────────────────────────────────────────────────────
  {
    id:    'C1',
    mech:  'CIMA',
    label: 'ema4hSlope=baja + rsi1hSlope<-5',
    test:  (s) => {
      const c4 = s.ctx4h as any;
      const c1 = s.ctx1h as any;
      return c4.ema4hSlope < 0 && !isNaN(c1.rsi1hSlope4h) && c1.rsi1hSlope4h < -5;
    },
  },
  {
    id:    'C2',
    mech:  'CIMA',
    label: 's1_1h=BEAR + rsi1hSlope<-5',
    test:  (s) => {
      const c1 = s.ctx1h as any;
      return c1.s1 === 'BEAR' && !isNaN(c1.rsi1hSlope4h) && c1.rsi1hSlope4h < -5;
    },
  },
  {
    id:    'C3',
    mech:  'CIMA',
    label: 'ema4hSlope=baja + rsi1h≤50',
    test:  (s) => {
      const c4 = s.ctx4h as any;
      const c1 = s.ctx1h as any;
      return c4.ema4hSlope < 0 && c1.rsi <= 50;
    },
  },
  {
    id:    'C4',
    mech:  'CIMA',
    label: 's1_1h=BEAR + ema4hSlope=baja',
    test:  (s) => {
      const c4 = s.ctx4h as any;
      const c1 = s.ctx1h as any;
      return c1.s1 === 'BEAR' && c4.ema4hSlope < 0;
    },
  },
  // ── M1A ───────────────────────────────────────────────────────────────────
  {
    id:    'M1',
    mech:  'M1A',
    label: 'ema4hDist=0.5-1% + s1_1h=BEAR',
    test:  (s) => {
      const c4  = s.ctx4h as any;
      const c1  = s.ctx1h as any;
      const d   = Math.abs(c4.ema4hDistPct);
      return d >= 0.5 && d < 1.0 && c1.s1 === 'BEAR';
    },
  },
  {
    id:    'M2',
    mech:  'M1A',
    label: 's1_1h=BEAR + macdHist4h<0',
    test:  (s) => {
      const c4 = s.ctx4h as any;
      const c1 = s.ctx1h as any;
      return c1.s1 === 'BEAR' && c4.macdHist < 0;
    },
  },
  {
    id:    'M3',
    mech:  'M1A',
    label: 'tsiAbove=false + s1_1h=BEAR',
    test:  (s) => {
      const c1 = s.ctx1h as any;
      return c1.s1 === 'BEAR' && c1.tsiAboveSignal === false;
    },
  },
  {
    id:    'M4',
    mech:  'M1A',
    label: 'ema4hDist=0.5-1% + tsiAbove=false',
    test:  (s) => {
      const c4 = s.ctx4h as any;
      const c1 = s.ctx1h as any;
      const d  = Math.abs(c4.ema4hDistPct);
      return d >= 0.5 && d < 1.0 && c1.tsiAboveSignal === false;
    },
  },
];

// ─── Simulador 1m con LOCK ────────────────────────────────────────────────────

type Outcome = 'TP' | 'SL' | 'BE' | 'OPEN';

interface Sim1mResult {
  outcome:    Outcome;
  barsToExit: number;
  entryPrice: number;
  slDistPct:  number;
}

function simulate1mLock(
  sig:     RawSignal,
  bars15m: Candle[],
  bars1m:  Candle[],
  atrMult: number,
  rrRatio: number,
  lockPct: number,
): Sim1mResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar) return { outcome: 'OPEN', barsToExit: 0, entryPrice: 0, slDistPct: 0 };

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + (ctx4h as any).atr * atrMult;

  if (slDist <= 0 || entry <= 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slDistPct: 0 };

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const lockPrice = dir === 'SHORT' ? entry - slDist * rrRatio * lockPct : entry + slDist * rrRatio * lockPct;
  const slDistPct = slDist / entry * 100;

  const start1m = bars1m.findIndex(b => b.ts >= entryBar.ts);
  if (start1m < 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slDistPct };

  let beActive   = false;
  const limit    = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];

    // Activar breakeven al llegar al 60% del camino al TP
    if (!beActive) {
      if (dir === 'SHORT' && b.l <= lockPrice) beActive = true;
      if (dir === 'LONG'  && b.h >= lockPrice) beActive = true;
    }

    if (dir === 'SHORT') {
      const effectiveSl = beActive ? entry : slPrice;
      if (b.h >= effectiveSl) return { outcome: beActive ? 'BE' : 'SL', barsToExit: i - start1m, entryPrice: entry, slDistPct };
      if (b.l <= tpPrice)     return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slDistPct };
    } else {
      const effectiveSl = beActive ? entry : slPrice;
      if (b.l <= effectiveSl) return { outcome: beActive ? 'BE' : 'SL', barsToExit: i - start1m, entryPrice: entry, slDistPct };
      if (b.h >= tpPrice)     return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slDistPct };
    }
  }
  return { outcome: 'OPEN', barsToExit: MAX_BARS_1M, entryPrice: entry, slDistPct };
}

// ─── Estadística ──────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; be: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, be: 0 });
const nn     = (c: Cell)  => c.tp + c.sl + c.be;
const wr     = (c: Cell)  => { const n = nn(c); return n ? c.tp / n * 100 : NaN; };
const ev     = (c: Cell, rr: number) => {
  const n = nn(c); if (!n) return NaN;
  const w = c.tp / n;
  const b = c.be / n;
  const l = c.sl / n;
  return +(w * rr + b * 0 - l).toFixed(3);
};
function addOutcome(c: Cell, o: Outcome) {
  if (o === 'TP') c.tp++;
  else if (o === 'SL') c.sl++;
  else if (o === 'BE') c.be++;
}

// ─── Acumuladores globales ─────────────────────────────────────────────────────

interface ComboAccum {
  id:    string;
  mech:  'CIMA' | 'M1A';
  label: string;
  is:    Cell;
  oos:   Cell;
  // resumen por símbolo
  bySymbol: Map<string, { is: Cell; oos: Cell; baseIs: Cell; baseOos: Cell }>;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(' h106 — Validación OOS combos S1+S2 — todos los símbolos');
  console.log(`${'═'.repeat(80)}`);
  console.log(` Símbolos: ${SYMBOLS.length} | IS: 2024-06 → 2025-06 | OOS: 2025-06 → 2026-06`);
  console.log(` CIMA: ATR=${ATR_MULT} RR=${RR_CIMA} LOCK=${LOCK_PCT*100}%→BE`);
  console.log(` M1A:  ATR=${ATR_MULT} RR=${RR_M1A}  LOCK=${LOCK_PCT*100}%→BE`);
  console.log(` Combos: ${COMBOS.map(c => c.id).join(', ')}\n`);

  // Inicializar acumuladores
  const accums = new Map<string, ComboAccum>();
  for (const combo of COMBOS) {
    accums.set(combo.id, {
      id:       combo.id,
      mech:     combo.mech,
      label:    combo.label,
      is:       mkCell(),
      oos:      mkCell(),
      bySymbol: new Map(),
    });
  }

  // Baseline global
  const baseAll = {
    CIMA: { is: mkCell(), oos: mkCell() },
    M1A:  { is: mkCell(), oos: mkCell() },
  };

  let symbolsDone = 0;

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  [${symbol}] descargando...`);

    try {
      // ── Datos 15m / 4h / 1h ──────────────────────────────────────────────
      const bars15m = await fetchCandles(symbol, '15m', FROM - CTX, TO);
      const bars4h  = await fetchCandles(symbol, '4h',  FROM - CTX, TO);
      const bars1h  = await fetchCandles(symbol, '1h',  FROM - CTX, TO);
      const map4h   = build4hContextMap(bars4h);
      const map1h   = build1hContextMap(bars1h);

      // ── Señales ───────────────────────────────────────────────────────────
      const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

      // Filtrar por mecanismo y score mínimo
      const cimaSignals = signals.filter(s =>
        s.mechanism === 'CIMA' && s.score >= CIMA_MIN_SCORE && s.c0Ok && s.fgOk
      );
      const m1aSignals  = signals.filter(s =>
        s.mechanism === 'M1A' && s.score >= M1A_MIN_SCORE && s.c0Ok && s.fgOk
      );

      if (cimaSignals.length + m1aSignals.length < 5) {
        process.stdout.write(` ⚠ señales insuficientes (${cimaSignals.length + m1aSignals.length}) — saltando\n`);
        symbolsDone++;
        continue;
      }

      // ── Datos 1m ──────────────────────────────────────────────────────────
      const firstTs = Math.min(...[...cimaSignals, ...m1aSignals].map(s => bars15m[s.entryIdx]?.ts ?? Infinity));
      const lastTs  = Math.max(...[...cimaSignals, ...m1aSignals].map(s => bars15m[s.entryIdx]?.ts ?? 0));
      const bars1m  = firstTs < Infinity
        ? await fetch1mWindow(symbol, firstTs - 60_000, lastTs + MAX_BARS_1M * 60_000)
        : [];

      // ── Simular y clasificar ───────────────────────────────────────────────
      function processSignals(
        sigs: RawSignal[],
        mech: 'CIMA' | 'M1A',
        rr:   number,
      ) {
        for (const sig of sigs) {
          const entryTs = bars15m[sig.entryIdx]?.ts;
          if (!entryTs) continue;

          const period: 'is' | 'oos' = entryTs < IS_END ? 'is' : 'oos';
          const sim = simulate1mLock(sig, bars15m, bars1m, ATR_MULT, rr, LOCK_PCT);
          if (sim.outcome === 'OPEN') continue;

          const o = sim.outcome;

          // Baseline global
          addOutcome(baseAll[mech][period], o);

          // Por combo
          for (const combo of COMBOS) {
            if (combo.mech !== mech) continue;
            if (!combo.test(sig)) continue;

            const accum = accums.get(combo.id)!;
            addOutcome(accum[period], o);

            // Por símbolo
            if (!accum.bySymbol.has(symbol)) {
              accum.bySymbol.set(symbol, {
                is: mkCell(), oos: mkCell(), baseIs: mkCell(), baseOos: mkCell()
              });
            }
            const sym = accum.bySymbol.get(symbol)!;
            addOutcome(sym[period], o);
          }

          // Base por símbolo (para comparar)
          for (const combo of COMBOS) {
            if (combo.mech !== mech) continue;
            const accum = accums.get(combo.id)!;
            if (!accum.bySymbol.has(symbol)) {
              accum.bySymbol.set(symbol, {
                is: mkCell(), oos: mkCell(), baseIs: mkCell(), baseOos: mkCell()
              });
            }
            addOutcome(accum.bySymbol.get(symbol)![`base${period === 'is' ? 'Is' : 'Oos'}` as 'baseIs' | 'baseOos'], o);
          }
        }
      }

      processSignals(cimaSignals, 'CIMA', RR_CIMA);
      processSignals(m1aSignals,  'M1A',  RR_M1A);

      symbolsDone++;
      const cimaOos = cimaSignals.filter(s => bars15m[s.entryIdx]?.ts >= IS_END).length;
      const m1aOos  = m1aSignals.filter(s => bars15m[s.entryIdx]?.ts >= IS_END).length;
      process.stdout.write(` ✓ CIMA-OOS=${cimaOos} M1A-OOS=${m1aOos}\n`);

    } catch (err: any) {
      process.stdout.write(` ✗ error: ${err.message}\n`);
      symbolsDone++;
    }
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` RESUMEN AGGREGATE — ${symbolsDone} símbolos procesados`);
  console.log(`${'═'.repeat(80)}`);

  for (const mech of ['CIMA', 'M1A'] as const) {
    const rr      = mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const baseIs  = baseAll[mech].is;
    const baseOos = baseAll[mech].oos;

    console.log(`\n  ── ${mech} (ATR=${ATR_MULT} RR=${rr}) ─────────────────────────────────────`);
    console.log(`  BASELINE — IS: N=${nn(baseIs)} WR=${wr(baseIs).toFixed(1)}% EV=${ev(baseIs,rr).toFixed(3)}  |  OOS: N=${nn(baseOos)} WR=${wr(baseOos).toFixed(1)}% EV=${ev(baseOos,rr).toFixed(3)}`);
    console.log();
    console.log(`  ${'Combo'.padEnd(6)} ${'Label'.padEnd(40)} ${'N_IS'.padStart(5)} ${'WR_IS'.padStart(6)} ${'EV_IS'.padStart(6)} | ${'N_OOS'.padStart(5)} ${'WR_OOS'.padStart(6)} ${'EV_OOS'.padStart(6)} ${'Gap'.padStart(6)} ${'Δvs BASE'.padStart(8)}`);
    console.log('  ' + '─'.repeat(105));

    const combosForMech = COMBOS.filter(c => c.mech === mech);
    for (const combo of combosForMech) {
      const a       = accums.get(combo.id)!;
      const wrIs    = wr(a.is);
      const wrOos   = wr(a.oos);
      const evIs    = ev(a.is, rr);
      const evOos   = ev(a.oos, rr);
      const gap     = evOos - evIs;
      const delta   = wrOos - wr(baseOos);

      const flag = evOos > ev(baseOos, rr) + 0.02 ? ' ✅' : evOos < ev(baseOos, rr) - 0.02 ? ' ❌' : ' ~';

      console.log(
        `  ${combo.id.padEnd(6)} ` +
        `${combo.label.padEnd(40)} ` +
        `${nn(a.is).toString().padStart(5)} ` +
        `${isNaN(wrIs) ? '  —' : wrIs.toFixed(1).padStart(5)}% ` +
        `${isNaN(evIs) ? '    —' : evIs.toFixed(3).padStart(6)} | ` +
        `${nn(a.oos).toString().padStart(5)} ` +
        `${isNaN(wrOos) ? '  —' : wrOos.toFixed(1).padStart(5)}% ` +
        `${isNaN(evOos) ? '    —' : evOos.toFixed(3).padStart(6)} ` +
        `${isNaN(gap) ? '    —' : (gap >= 0 ? '+' : '') + gap.toFixed(3).padStart(5)} ` +
        `${isNaN(delta) ? '    —' : (delta >= 0 ? '+' : '') + delta.toFixed(1).padStart(5)}pp` +
        flag
      );
    }
  }

  // ─── Detalle por símbolo para los mejores combos ──────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` BREAKDOWN POR SÍMBOLO — top combos`);
  console.log(`${'═'.repeat(80)}`);

  const topCombos = COMBOS; // todos — filtramos en el output

  for (const combo of topCombos) {
    const a   = accums.get(combo.id)!;
    const rr  = combo.mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const evOosAgg = ev(a.oos, rr);
    if (isNaN(evOosAgg)) continue;

    console.log(`\n  [${combo.id}] ${combo.label} (${combo.mech})`);
    console.log(`  ${'Symbol'.padEnd(16)} ${'N_OOS'.padStart(5)} ${'WR_OOS'.padStart(6)} ${'EV_OOS'.padStart(6)} ${'BaseOOS'.padStart(7)} ${'Δ'.padStart(6)}`);
    console.log('  ' + '─'.repeat(60));

    const symEntries = [...a.bySymbol.entries()]
      .map(([sym, cells]) => ({
        sym,
        nOos:    nn(cells.oos),
        wrOos:   wr(cells.oos),
        evOos:   ev(cells.oos, rr),
        baseWr:  wr(cells.baseOos),
        delta:   wr(cells.oos) - wr(cells.baseOos),
      }))
      .filter(e => e.nOos >= 5)
      .sort((a, b) => b.evOos - a.evOos);

    for (const e of symEntries) {
      const dSign = e.delta >= 0 ? '+' : '';
      const flag  = e.delta >= 5 ? ' ✅' : e.delta <= -5 ? ' ❌' : '';
      console.log(
        `  ${e.sym.padEnd(16)} ` +
        `${e.nOos.toString().padStart(5)} ` +
        `${isNaN(e.wrOos) ? '  —' : e.wrOos.toFixed(1).padStart(5)}% ` +
        `${isNaN(e.evOos) ? '    —' : e.evOos.toFixed(3).padStart(6)} ` +
        `${isNaN(e.baseWr) ? '    —' : e.baseWr.toFixed(1).padStart(6)}% ` +
        `${isNaN(e.delta) ? '    —' : dSign + e.delta.toFixed(1).padStart(5)}pp` +
        flag
      );
    }

    // Resumen de consistencia: cuántos símbolos tienen Δ>0 en OOS
    const pos   = symEntries.filter(e => e.delta > 0).length;
    const total = symEntries.length;
    console.log(`\n  Consistencia OOS: ${pos}/${total} símbolos con WR positivo vs baseline`);
  }

  // ─── Decisión arquitectónica ──────────────────────────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` RECOMENDACIÓN ARQUITECTÓNICA`);
  console.log(`${'═'.repeat(80)}`);
  console.log();

  for (const mech of ['CIMA', 'M1A'] as const) {
    const rr      = mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const baseEv  = ev(baseAll[mech].oos, rr);

    console.log(`  ${mech}:`);
    for (const combo of COMBOS.filter(c => c.mech === mech)) {
      const a      = accums.get(combo.id)!;
      const comboEv = ev(a.oos, rr);
      const gap    = comboEv - ev(a.is, rr);
      const nOos   = nn(a.oos);

      let decision: string;
      if (isNaN(comboEv) || nOos < 30) {
        decision = 'N INSUFICIENTE — no decidir';
      } else if (comboEv > baseEv + 0.05 && Math.abs(gap) <= 0.10) {
        decision = '→ GATE (veto binario en nueva config)';
      } else if (comboEv > baseEv + 0.02) {
        decision = '→ SCORE (+1 punto Lupa si aplica)';
      } else if (comboEv < baseEv - 0.02) {
        decision = '→ DESCARTA (no aporta o daña)';
      } else {
        decision = '→ NEUTRAL (no gate, no penalizar)';
      }

      console.log(`    [${combo.id}] ${combo.label.padEnd(42)} EV_OOS=${isNaN(comboEv) ? '  —' : comboEv.toFixed(3)} gap=${isNaN(gap) ? '—' : (gap>=0?'+':'')+gap.toFixed(3)} ${decision}`);
    }
    console.log();
  }

  console.log(`${'═'.repeat(80)}`);
  console.log(' h106 completo.');
  console.log(`${'═'.repeat(80)}\n`);
}

main().catch(err => {
  console.error('ERROR:', err);
  process.exit(1);
});
