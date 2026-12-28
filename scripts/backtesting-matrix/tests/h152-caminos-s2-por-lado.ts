/**
 * h152 — Caminos S2 correctamente configurados por lado
 *
 * MESA-CIENTIFICA-S1S2 — Etapa E
 *
 * CORRECCIÓN RESPECTO A h151:
 *   h151 aplicó los mismos umbrales (rpr<30, div<-5) para SHORT y LONG.
 *   Los umbrales para LONG nunca fueron calibrados — midieron LONG con
 *   instrumentos optimizados para SHORT. Resultado: LONG parecía débil.
 *
 *   h152 usa instrumentos diferenciados (presets/s2/):
 *
 *   SHORT:
 *     A = mrmContra(LONG) >= 2    → precio vino de arriba
 *     B = voteShort(rpr)          → rpr < 30 (RSI 1h en piso)
 *     C = voteShort(rsidiv)       → div < -5 (4h cae más fuerte)
 *
 *   LONG:
 *     A = mrmContra(SHORT) >= 2   → precio vino de abajo
 *     B = voteLong(rpr)           → 40 ≤ rpr ≤ 70 (pullback moderado)
 *     C = voteLong(rsidiv)        → div > +3 (1h sube más que 4h)
 *
 * BASE FIJA: regime_score≥3 + consecImpulse=2
 *
 * OUTPUT — misma estructura que h151 para comparación directa:
 *   T1: Solapamiento (0/1/2/3 caminos activos)
 *   T2: Caminos individuales con variantes de umbral
 *   T3: Uniones
 *   T4: Intersecciones
 *   T6: Tabla maestra ordenada por EV (N≥15)
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap, BarContext4h, BarContext1h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcMrm }             from '../presets/s1/price-momentum-multi-scale';
import { calcRpr1h, voteShort as rprVoteShort, voteLong as rprVoteLong } from '../presets/s2/rpr-1h';
import { calcRsiDiv, voteShort as divVoteShort, voteLong as divVoteLong } from '../presets/s2/rsidiv-1h';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── Helpers S1 ────────────────────────────────────────────────────────────────

function calcRegimeScore(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): number {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return [c1,c2,c3,c4,c5].filter(Boolean).length;
}

function calcConsec4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

// ── Acumuladores ──────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }

function fmt(c: Cell): string {
  if (c.n < 15) return `   n<15   N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`;
}

function makeDir() {
  return {
    overlap:  [nc(), nc(), nc(), nc()],
    caminoA:  nc(),
    caminoB:  nc(),
    caminoC:  nc(),
    // variantes de umbral B
    caminoB_lo: nc(),   // SHORT: rpr<20 | LONG: rpr 50-70
    caminoB_hi: nc(),   // SHORT: rpr<40 | LONG: rpr 35-65
    // variantes de umbral C
    caminoC_tight: nc(), // SHORT: div<-8 | LONG: div>+5
    caminoC_loose: nc(), // SHORT: div<-3 | LONG: div>+1
    // uniones
    union_ABC:  nc(),
    union_AB:   nc(),
    union_AC:   nc(),
    union_BC:   nc(),
    // intersecciones
    inter_AB:   nc(),
    inter_AC:   nc(),
    inter_BC:   nc(),
    inter_ABC:  nc(),
    // tabla maestra
    master: {} as Record<string, Cell>,
  };
}

const S = { SHORT: makeDir(), LONG: makeDir() };

function mhit(store: ReturnType<typeof makeDir>, key: string, o: string) {
  if (!store.master[key]) store.master[key] = nc();
  hit(store.master[key], o);
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;
    if (sig.ts < busyUntil) continue;

    const dir  = sig.dir as 'SHORT' | 'LONG';
    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    const regime = calcRegimeScore(ctx4, dir);
    const consec = calcConsec4h(map4h, ctx4);
    if (regime < 3 || consec !== 2) continue;

    // ── Calcular los 3 instrumentos S2 con votos por lado ────────────────────
    const mrmOpp = calcMrm(map4h, ctx4, dir === 'SHORT' ? 'LONG' : 'SHORT');
    const rpr    = calcRpr1h(map1h, ctx1);
    const rsidiv = calcRsiDiv(ctx1.rsi, ctx4.rsi);

    // Camino A — MRM (simétrico, ya estaba bien)
    const A = (mrmOpp.valid ? mrmOpp.vote : 0) >= 2;

    // Camino B — RPR: voteShort vs voteLong
    const B      = dir === 'SHORT' ? (rprVoteShort(rpr, 30) === true)     : (rprVoteLong(rpr, 40, 70) === true);
    const B_lo   = dir === 'SHORT' ? (rprVoteShort(rpr, 20) === true)     : (rprVoteLong(rpr, 50, 70) === true);
    const B_hi   = dir === 'SHORT' ? (rprVoteShort(rpr, 40) === true)     : (rprVoteLong(rpr, 35, 65) === true);

    // Camino C — RSI div: voteShort vs voteLong
    const C       = dir === 'SHORT' ? (divVoteShort(rsidiv, 5) === true)  : (divVoteLong(rsidiv, 3) === true);
    const C_tight = dir === 'SHORT' ? (divVoteShort(rsidiv, 8) === true)  : (divVoteLong(rsidiv, 5) === true);
    const C_loose = dir === 'SHORT' ? (divVoteShort(rsidiv, 3) === true)  : (divVoteLong(rsidiv, 1) === true);

    // Simular
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o     = wf.outcome;
    const store = S[dir];

    const nActive = [A, B, C].filter(Boolean).length;
    hit(store.overlap[nActive], o);

    if (A)   hit(store.caminoA, o);
    if (B)   hit(store.caminoB, o);
    if (C)   hit(store.caminoC, o);
    if (B_lo) hit(store.caminoB_lo, o);
    if (B_hi) hit(store.caminoB_hi, o);
    if (C_tight) hit(store.caminoC_tight, o);
    if (C_loose) hit(store.caminoC_loose, o);

    if (A||B||C)  hit(store.union_ABC, o);
    if (A||B)     hit(store.union_AB,  o);
    if (A||C)     hit(store.union_AC,  o);
    if (B||C)     hit(store.union_BC,  o);

    if (A&&B)     hit(store.inter_AB,  o);
    if (A&&C)     hit(store.inter_AC,  o);
    if (B&&C)     hit(store.inter_BC,  o);
    if (A&&B&&C)  hit(store.inter_ABC, o);

    // Tabla maestra
    for (const [k, flag] of [
      ['solo_A',         A && !B && !C],
      ['solo_B',         !A && B && !C],
      ['solo_C',         !A && !B && C],
      ['A_y_B',          A && B],
      ['A_y_C',          A && C],
      ['B_y_C',          B && C],
      ['A_o_B',          A||B],
      ['A_o_C',          A||C],
      ['B_o_C',          B||C],
      ['A_o_B_o_C',      A||B||C],
      ['ninguno',        !A && !B && !C],
    ] as [string, boolean][]) {
      if (flag) mhit(store, k, o);
    }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const SEP = '═'.repeat(84);

async function main() {
  console.log('h152 — Caminos S2 correctamente configurados por lado (SHORT ≠ LONG)');
  console.log('MESA-CIENTIFICA-S1S2 — Etapa E | Base: regime≥3 + consec=2');
  console.log('SHORT: rpr<30, div<-5 | LONG: rpr 40-70, div>+3');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
    console.log('ok');
  }

  for (const dir of ['SHORT', 'LONG'] as const) {
    const st = S[dir];

    console.log(`\n\n${'█'.repeat(84)}`);
    console.log(` DIRECCIÓN: ${dir}`);
    console.log(` Instrumentos: A=mrmContra≥2 | B=${dir==='SHORT'?'rpr<30':'rpr 40-70'} | C=${dir==='SHORT'?'div<-5':'div>+3'}`);
    console.log(`${'█'.repeat(84)}`);

    console.log(`\n${SEP}`);
    console.log(` T1 — Solapamiento (caminos activos por señal)`);
    console.log(SEP);
    const ovLabels = ['Ninguno (0/3)', 'Uno    (1/3)', 'Dos    (2/3)', 'Tres   (3/3)'];
    for (let i = 0; i <= 3; i++) console.log(` ${ovLabels[i]}   │ ${fmt(st.overlap[i])}`);

    console.log(`\n${SEP}`);
    console.log(` T2 — Caminos individuales y variantes de umbral`);
    console.log(SEP);
    const t2: [string, Cell][] = [
      ['A: mrmContra ≥ 2 (sin cambio)    ', st.caminoA],
      [dir==='SHORT'
        ? 'B: rpr < 30   (default)          '
        : 'B: rpr 40-70  (pullback)         ', st.caminoB],
      [dir==='SHORT'
        ? 'B: rpr < 20   (estricto)         '
        : 'B: rpr 50-70  (estricto)         ', st.caminoB_lo],
      [dir==='SHORT'
        ? 'B: rpr < 40   (amplio)           '
        : 'B: rpr 35-65  (amplio)           ', st.caminoB_hi],
      [dir==='SHORT'
        ? 'C: div < -5   (default)          '
        : 'C: div > +3   (default)          ', st.caminoC],
      [dir==='SHORT'
        ? 'C: div < -8   (estricto)         '
        : 'C: div > +5   (estricto)         ', st.caminoC_tight],
      [dir==='SHORT'
        ? 'C: div < -3   (amplio)           '
        : 'C: div > +1   (amplio)           ', st.caminoC_loose],
    ];
    for (const [label, cell] of t2) console.log(` ${label} │ ${fmt(cell)}`);

    console.log(`\n${SEP}`);
    console.log(` T3 — Uniones`);
    console.log(SEP);
    const t3: [string, Cell][] = [
      ['A OR B OR C                      ', st.union_ABC],
      ['A OR B                           ', st.union_AB],
      ['A OR C                           ', st.union_AC],
      ['B OR C                           ', st.union_BC],
    ];
    for (const [label, cell] of t3) console.log(` ${label} │ ${fmt(cell)}`);

    console.log(`\n${SEP}`);
    console.log(` T4 — Intersecciones`);
    console.log(SEP);
    const t4: [string, Cell][] = [
      ['A AND B                          ', st.inter_AB],
      ['A AND C                          ', st.inter_AC],
      ['B AND C                          ', st.inter_BC],
      ['A AND B AND C                    ', st.inter_ABC],
    ];
    for (const [label, cell] of t4) console.log(` ${label} │ ${fmt(cell)}`);

    console.log(`\n${SEP}`);
    console.log(` T6 — Tabla maestra (N≥15, orden EV desc)`);
    console.log(SEP);
    const entries = Object.entries(st.master)
      .filter(([, c]) => c.n >= 15)
      .map(([k, c]) => ({ k, c, ev: c.win/c.n * 1.2 - (1 - c.win/c.n) }))
      .sort((a, b) => b.ev - a.ev);
    console.log(` Combinación                       │ WR      N       EV`);
    console.log(` ──────────────────────────────────┼────────────────────────`);
    for (const { k, c } of entries) console.log(` ${k.padEnd(34)} │ ${fmt(c)}`);
  }

  console.log('\n\nFIN h152');
}

main().catch(console.error);
