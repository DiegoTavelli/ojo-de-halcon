/**
 * h107 — Combos S1+S2 sobre Lupa filtrada — 49 símbolos
 *
 * DIFERENCIA CLAVE vs h106:
 *   h106 validó combos S1+S2 sobre el baseline desnudo (c0Ok+fgOk+score≥mín).
 *   h107 aplica primero el score gate de producción (CIMA score≥3, M1A score≥4)
 *   y luego mide cuánto aporta cada combo S1+S2 sobre ESA base filtrada.
 *
 * PREGUNTA CENTRAL:
 *   ¿Los combos S1+S2 mejoran el EV sobre la producción filtrada con Lupa,
 *   o la Lupa ya captura implícitamente esas condiciones?
 *
 * COMBOS (mismos de h106, los más robustos):
 *   CIMA: C1 (ema4hSlope+rsi1hSlope<-5), C3 (ema4hSlope+rsi1h≤50), C4 (s1_1h=BEAR+ema4hSlope)
 *   M1A:  M2 (s1_1h=BEAR+macdHist4h<0), M3 (tsiAbove=false+s1_1h=BEAR)
 *
 * PARÁMETROS: ATR=0.30, LOCK=60%→BE, RR=1.5 CIMA / RR=1.0 M1A
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h107-s1s2-sobre-lupa.ts
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Símbolos ─────────────────────────────────────────────────────────────────

const PARAMS_FILE = path.join(__dirname, '../../../motor/data/matrix-params.json');
const rawParams   = JSON.parse(fs.readFileSync(PARAMS_FILE, 'utf-8'));
const SYMBOLS     = Object.keys(rawParams.symbols).filter((s: string) => rawParams.symbols[s].enabled);

// ─── Fechas ───────────────────────────────────────────────────────────────────

const FROM   = new Date('2024-06-01').getTime();
const IS_END = new Date('2025-06-01').getTime();
const TO     = new Date('2026-06-30').getTime();
const CTX    = 90 * 86_400_000;

// ─── Parámetros ───────────────────────────────────────────────────────────────

const ATR_MULT       = 0.30;
const RR_CIMA        = 1.5;
const RR_M1A         = 1.0;
const LOCK_PCT       = 0.60;
const MAX_BARS_1M    = 96 * 15;
const M1A_MIN_SCORE  = 4;   // ← gate de producción M1A
const CIMA_MIN_SCORE = 3;   // ← gate de producción CIMA

// ─── Combos ───────────────────────────────────────────────────────────────────

interface ComboSpec {
  id:    string;
  mech:  'CIMA' | 'M1A';
  label: string;
  test:  (sig: RawSignal) => boolean;
}

const COMBOS: ComboSpec[] = [
  // CIMA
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
  // M1A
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
];

// ─── Simulador 1m con LOCK ────────────────────────────────────────────────────

type Outcome = 'TP' | 'SL' | 'BE' | 'OPEN';

function simulate1mLock(
  sig:     RawSignal,
  bars15m: Candle[],
  bars1m:  Candle[],
  atrMult: number,
  rrRatio: number,
  lockPct: number,
): Outcome {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar) return 'OPEN';

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + (ctx4h as any).atr * atrMult;
  if (slDist <= 0 || entry <= 0) return 'OPEN';

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const lockPrice = dir === 'SHORT' ? entry - slDist * rrRatio * lockPct : entry + slDist * rrRatio * lockPct;

  const start1m = bars1m.findIndex(b => b.ts >= entryBar.ts);
  if (start1m < 0) return 'OPEN';

  let beActive = false;
  const limit  = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];
    if (!beActive) {
      if (dir === 'SHORT' && b.l <= lockPrice) beActive = true;
      if (dir === 'LONG'  && b.h >= lockPrice) beActive = true;
    }
    if (dir === 'SHORT') {
      const sl = beActive ? entry : slPrice;
      if (b.h >= sl)   return beActive ? 'BE' : 'SL';
      if (b.l <= tpPrice) return 'TP';
    } else {
      const sl = beActive ? entry : slPrice;
      if (b.l <= sl)   return beActive ? 'BE' : 'SL';
      if (b.h >= tpPrice) return 'TP';
    }
  }
  return 'OPEN';
}

// ─── Estadística ──────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; be: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, be: 0 });
const nn  = (c: Cell) => c.tp + c.sl + c.be;
const wr  = (c: Cell) => { const n = nn(c); return n ? c.tp / n * 100 : NaN; };
const ev  = (c: Cell, rr: number) => {
  const n = nn(c); if (!n) return NaN;
  return +(c.tp / n * rr - c.sl / n).toFixed(3);
};
function add(c: Cell, o: Outcome) {
  if (o === 'TP') c.tp++;
  else if (o === 'SL') c.sl++;
  else if (o === 'BE') c.be++;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Accum {
  id:    string;
  mech:  'CIMA' | 'M1A';
  label: string;
  is:    Cell;
  oos:   Cell;
  bySymbol: Map<string, { is: Cell; oos: Cell }>;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(' h107 — Combos S1+S2 sobre Lupa filtrada — 49 símbolos');
  console.log(`${'═'.repeat(80)}`);
  console.log(` CIMA: score≥${CIMA_MIN_SCORE} + ATR=${ATR_MULT} RR=${RR_CIMA} LOCK=${LOCK_PCT*100}%→BE`);
  console.log(` M1A:  score≥${M1A_MIN_SCORE} + ATR=${ATR_MULT} RR=${RR_M1A}  LOCK=${LOCK_PCT*100}%→BE`);
  console.log(` Combos: ${COMBOS.map(c => c.id).join(', ')}\n`);

  const accums = new Map<string, Accum>();
  for (const combo of COMBOS) {
    accums.set(combo.id, { id: combo.id, mech: combo.mech, label: combo.label,
      is: mkCell(), oos: mkCell(), bySymbol: new Map() });
  }

  // Baseline = producción filtrada (score gate aplicado)
  const base = {
    CIMA: { is: mkCell(), oos: mkCell() },
    M1A:  { is: mkCell(), oos: mkCell() },
  };

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  [${symbol}]...`);

    try {
      const bars15m = await fetchCandles(symbol, '15m', FROM - CTX, TO);
      const bars4h  = await fetchCandles(symbol, '4h',  FROM - CTX, TO);
      const bars1h  = await fetchCandles(symbol, '1h',  FROM - CTX, TO);
      const map4h   = build4hContextMap(bars4h);
      const map1h   = build1hContextMap(bars1h);
      const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

      // Aplicar gates de producción
      const cima = signals.filter(s => s.mechanism === 'CIMA' && s.score >= CIMA_MIN_SCORE && s.c0Ok && s.fgOk);
      const m1a  = signals.filter(s => s.mechanism === 'M1A'  && s.score >= M1A_MIN_SCORE  && s.c0Ok && s.fgOk);

      if (cima.length + m1a.length < 5) {
        process.stdout.write(` ⚠ insuficiente\n`);
        continue;
      }

      // Datos 1m
      const allSigs  = [...cima, ...m1a];
      const firstTs  = Math.min(...allSigs.map(s => bars15m[s.entryIdx]?.ts ?? Infinity));
      const lastTs   = Math.max(...allSigs.map(s => bars15m[s.entryIdx]?.ts ?? 0));
      const bars1m   = firstTs < Infinity
        ? await fetch1mWindow(symbol, firstTs - 60_000, lastTs + MAX_BARS_1M * 60_000)
        : [];

      function processSigs(sigs: RawSignal[], mech: 'CIMA' | 'M1A', rr: number) {
        for (const sig of sigs) {
          const ts = bars15m[sig.entryIdx]?.ts;
          if (!ts) continue;
          const period: 'is' | 'oos' = ts < IS_END ? 'is' : 'oos';
          const outcome = simulate1mLock(sig, bars15m, bars1m, ATR_MULT, rr, LOCK_PCT);
          if (outcome === 'OPEN') continue;

          // Baseline
          add(base[mech][period], outcome);

          // Combos
          for (const combo of COMBOS) {
            if (combo.mech !== mech) continue;
            if (!combo.test(sig)) continue;
            const a = accums.get(combo.id)!;
            add(a[period], outcome);
            if (!a.bySymbol.has(symbol)) a.bySymbol.set(symbol, { is: mkCell(), oos: mkCell() });
            add(a.bySymbol.get(symbol)![period], outcome);
          }
        }
      }

      processSigs(cima, 'CIMA', RR_CIMA);
      processSigs(m1a,  'M1A',  RR_M1A);

      const cimaOos = cima.filter(s => bars15m[s.entryIdx]?.ts >= IS_END).length;
      const m1aOos  = m1a.filter(s => bars15m[s.entryIdx]?.ts >= IS_END).length;
      process.stdout.write(` ✓ CIMA=${cimaOos} M1A=${m1aOos}\n`);

    } catch (err: any) {
      process.stdout.write(` ✗ ${err.message}\n`);
    }
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(' RESUMEN AGGREGATE — con Lupa score aplicado');
  console.log(`${'═'.repeat(80)}`);

  for (const mech of ['CIMA', 'M1A'] as const) {
    const rr      = mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const bIs     = base[mech].is;
    const bOos    = base[mech].oos;

    console.log(`\n  ── ${mech} (score≥${mech === 'CIMA' ? CIMA_MIN_SCORE : M1A_MIN_SCORE} | ATR=${ATR_MULT} RR=${rr}) ──`);
    console.log(`  BASELINE LUPA — IS: N=${nn(bIs)} WR=${wr(bIs).toFixed(1)}% EV=${ev(bIs,rr).toFixed(3)}  |  OOS: N=${nn(bOos)} WR=${wr(bOos).toFixed(1)}% EV=${ev(bOos,rr).toFixed(3)}`);
    console.log();
    console.log(`  ${'Combo'.padEnd(6)} ${'Label'.padEnd(40)} ${'N_IS'.padStart(5)} ${'WR_IS'.padStart(6)} ${'EV_IS'.padStart(6)} | ${'N_OOS'.padStart(5)} ${'WR_OOS'.padStart(6)} ${'EV_OOS'.padStart(6)} ${'Gap'.padStart(6)} ${'Δ EV'.padStart(7)} ${'%Ret'.padStart(6)}`);
    console.log('  ' + '─'.repeat(110));

    for (const combo of COMBOS.filter(c => c.mech === mech)) {
      const a      = accums.get(combo.id)!;
      const evIs   = ev(a.is, rr);
      const evOos  = ev(a.oos, rr);
      const gap    = evOos - evIs;
      const dEv    = evOos - ev(bOos, rr);
      const ret    = nn(a.oos) / nn(bOos) * 100;
      const flag   = dEv > 0.02 ? ' ✅' : dEv < -0.02 ? ' ❌' : ' ~';

      console.log(
        `  ${combo.id.padEnd(6)} ` +
        `${combo.label.padEnd(40)} ` +
        `${nn(a.is).toString().padStart(5)} ` +
        `${isNaN(wr(a.is)) ? '  —' : wr(a.is).toFixed(1).padStart(5)}% ` +
        `${isNaN(evIs) ? '    —' : evIs.toFixed(3).padStart(6)} | ` +
        `${nn(a.oos).toString().padStart(5)} ` +
        `${isNaN(wr(a.oos)) ? '  —' : wr(a.oos).toFixed(1).padStart(5)}% ` +
        `${isNaN(evOos) ? '    —' : evOos.toFixed(3).padStart(6)} ` +
        `${isNaN(gap) ? '    —' : (gap>=0?'+':'')+gap.toFixed(3).padStart(5)} ` +
        `${isNaN(dEv) ? '    —' : (dEv>=0?'+':'')+dEv.toFixed(3).padStart(6)} ` +
        `${ret.toFixed(0).padStart(5)}%` +
        flag
      );
    }
  }

  // ─── Detalle por símbolo ──────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(' BREAKDOWN POR SÍMBOLO');
  console.log(`${'═'.repeat(80)}`);

  for (const combo of COMBOS) {
    const a   = accums.get(combo.id)!;
    const rr  = combo.mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const bOos = base[combo.mech].oos;
    const baseEvOos = ev(bOos, rr);

    console.log(`\n  [${combo.id}] ${combo.label} (${combo.mech})`);
    console.log(`  ${'Symbol'.padEnd(16)} ${'N_OOS'.padStart(5)} ${'WR_OOS'.padStart(6)} ${'EV_OOS'.padStart(6)} ${'Δ EV'.padStart(7)} ${'%Ret'.padStart(6)}`);
    console.log('  ' + '─'.repeat(55));

    const rows = [...a.bySymbol.entries()]
      .map(([sym, cells]) => ({
        sym,
        nOos:   nn(cells.oos),
        wrOos:  wr(cells.oos),
        evOos:  ev(cells.oos, rr),
        dEv:    ev(cells.oos, rr) - baseEvOos,
        ret:    nn(cells.oos) / nn(bOos) * 100,
      }))
      .filter(e => e.nOos >= 5)
      .sort((a, b) => b.evOos - a.evOos);

    for (const e of rows) {
      const flag = e.dEv > 0.05 ? ' ✅' : e.dEv < -0.05 ? ' ❌' : '';
      console.log(
        `  ${e.sym.padEnd(16)} ` +
        `${e.nOos.toString().padStart(5)} ` +
        `${isNaN(e.wrOos) ? '  —' : e.wrOos.toFixed(1).padStart(5)}% ` +
        `${isNaN(e.evOos) ? '    —' : e.evOos.toFixed(3).padStart(6)} ` +
        `${isNaN(e.dEv) ? '    —' : (e.dEv>=0?'+':'')+e.dEv.toFixed(3).padStart(6)} ` +
        `${e.ret.toFixed(0).padStart(5)}%` +
        flag
      );
    }

    const pos = rows.filter(e => e.dEv > 0).length;
    console.log(`\n  Consistencia OOS: ${pos}/${rows.length} símbolos con ΔEV positivo vs baseline Lupa`);
  }

  console.log(`\n${'═'.repeat(80)}`);
  console.log(' h107 completo.');
  console.log(`${'═'.repeat(80)}\n`);
}

main().catch(err => { console.error('ERROR:', err); process.exit(1); });
