/**
 * h150 — Gate S2: s1_1h=BULL + RPR 1h sobre el clasificador S1 validado
 *
 * MESA-CIENTIFICA-S1S2.md — Etapa C (primer test S1+S2 combinado)
 *
 * HIPÓTESIS (de h149 análisis de distribuciones):
 *   Las señales S1 validadas (regime≥3 + consec=2 + mrmContra≥2) se dividen
 *   en tres mundos 1h con perfiles completamente distintos:
 *
 *   BULL 1h (38%): RSI 1h en percentil 94, +9pp sobre RSI 4h → rebote temporal
 *                  dentro de corriente bajista 4h. Setup Elder clásico.
 *   NEUTRAL 1h (53%): RSI 1h en percentil 32, sin divergencia → sin rebote.
 *   BEAR 1h (8%): RSI 1h en percentil 14 → ola ya pasó, tarde para el SHORT.
 *
 *   Hipótesis: el subconjunto BULL 1h (ola en posición) tiene WR significativamente
 *   mayor que el promedio de 66.3%. NEUTRAL y BEAR son ruido o peores.
 *
 * BASELINE:
 *   h148: regime≥3 + consec=2 + mrmContra≥2 → SHORT 66.3% N=163 EV=0.458
 *
 * OUTPUT:
 *   T1: WR por s1_1h (BULL/NEUTRAL/BEAR) sobre el clasificador S1 completo
 *   T2: WR por rpr_1h_p20 bucket (quintiles) — gradiente del percentil RSI 1h
 *   T3: WR por rsi_1h_vs_4h divergencia (1h vs 4h RSI gap)
 *   T4: CONJUNCIÓN — h148_base + s1_1h=BULL + rpr≥X (la hipótesis central)
 *   T5: Gradiente rpr dentro del grupo BULL 1h (¿más alto es mejor?)
 *   T6: Simetría LONG — ¿hay equivalente con s1_1h=BEAR?
 *
 * Filtro base: anchorFired + regime≥3 + consec=2
 * Símbolos: SOL, ETH, BTC, ADA, XRP | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap, BarContext4h, BarContext1h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcMrm }             from '../presets/s1/price-momentum-multi-scale';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;
const SLOT_1H  = 1 * 60 * 60 * 1000;

// ── Helpers S1 (de h146/h148) ─────────────────────────────────────────────────

function calcRegimeScore(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): number {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return [c1,c2,c3,c4,c5].filter(Boolean).length;
}

function calcConsecImpulse4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

// ── Helpers S2 (1h) ───────────────────────────────────────────────────────────

/**
 * RPR 1h: percentil del RSI 1h actual en las últimas N barras 1h.
 * 100 = RSI en máximo reciente (zona extendida) | 0 = RSI en mínimo reciente.
 */
function calcRpr1h(
  map1h: Map<number, BarContext1h>,
  ctx1h: BarContext1h,
  barsBack: number,
): number | null {
  const values: number[] = [];
  for (let i = 1; i <= barsBack; i++) {
    const prev = map1h.get(ctx1h.ts - i * SLOT_1H);
    if (!prev) break;
    values.push(prev.rsi);
  }
  if (values.length < Math.floor(barsBack * 0.7)) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return 50;
  return ((ctx1h.rsi - min) / (max - min)) * 100;
}

function rprBucket(rpr: number | null): string {
  if (rpr === null) return 'N/A';
  if (rpr < 20) return '0-20';
  if (rpr < 40) return '20-40';
  if (rpr < 60) return '40-60';
  if (rpr < 80) return '60-80';
  return '80-100';
}

// ── Acumuladores ──────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, outcome: string) { c.n++; if (outcome === 'TP' || outcome === 'LOCK') c.win++; }

function fmt(c: Cell): string {
  if (c.n < 10) return `  n<10  N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`;
}

function makeStore() {
  return {
    // T1: WR por s1_1h — el estado del impulso 1h
    byS1_1h: {
      BULL:    nc(),
      NEUTRAL: nc(),
      BEAR:    nc(),
    } as Record<string, Cell>,

    // T2: WR por rpr_1h_p20 bucket
    byRpr20: {
      '0-20': nc(), '20-40': nc(), '40-60': nc(), '60-80': nc(), '80-100': nc(),
    } as Record<string, Cell>,

    // T3: WR por divergencia RSI 1h vs 4h
    byRsiDiv: {
      '1H_MUCHO_MAS_ALTO': nc(),  // rsi_1h - rsi_4h > +15
      '1H_MAS_ALTO':       nc(),  // +5 .. +15
      'ALINEADO':          nc(),  // -5 .. +5
      '4H_MAS_ALTO':       nc(),  // -15 .. -5
      '4H_MUCHO_MAS_ALTO': nc(),  // < -15
    } as Record<string, Cell>,

    // T4: conjunción completa — baseline h148 + gate S2
    t4: {
      // Referencia base (sin mrm_contra para tener más N y ver el efecto puro de S2)
      base_s1_only:     nc(),  // solo regime>=3 + consec=2
      // Clasificador h148
      h148_base:        nc(),  // regime>=3 + consec=2 + mrmContra>=2
      // + gate S2 individual
      h148_plus_bull:   nc(),  // h148 + s1_1h=BULL
      h148_plus_rpr70:  nc(),  // h148 + rpr_1h_p20>=70
      h148_plus_rpr80:  nc(),  // h148 + rpr_1h_p20>=80
      // Gate S2 completo
      h148_bull_rpr60:  nc(),  // h148 + BULL + rpr>=60
      h148_bull_rpr70:  nc(),  // h148 + BULL + rpr>=70
      h148_bull_rpr80:  nc(),  // h148 + BULL + rpr>=80
      // Sin mrm_contra — ¿S2 solo mejora el regime+consec baseline?
      base_bull_rpr70:  nc(),  // regime>=3 + consec=2 + BULL + rpr>=70
    } as Record<string, Cell>,

    // T5: gradiente rpr dentro del grupo BULL 1h
    byRprInBull: {
      '0-20': nc(), '20-40': nc(), '40-60': nc(), '60-80': nc(), '80-100': nc(),
    } as Record<string, Cell>,
  };
}

const stores = {
  SHORT: makeStore(),
  LONG:  makeStore(),
};
let nOos = 0, nAnchor = 0;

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
    nOos++;
    if (!sig.anchorFired) continue;
    nAnchor++;
    if (sig.ts < busyUntil) continue;

    const dir  = sig.dir as 'SHORT' | 'LONG';
    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    // ── S1 ────────────────────────────────────────────────────────────
    const regime   = calcRegimeScore(ctx4, dir);
    const consec4h = calcConsecImpulse4h(map4h, ctx4);
    const mrmOpp   = calcMrm(map4h, ctx4, dir === 'SHORT' ? 'LONG' : 'SHORT');
    const mrmContra = mrmOpp.valid ? mrmOpp.vote : 0;

    // ── S2 (1h) ───────────────────────────────────────────────────────
    const s1_1h  = ctx1.s1 as string;
    const rpr20  = calcRpr1h(map1h, ctx1, 20);
    const rsiDiv = ctx1.rsi - ctx4.rsi;

    // ── Simular trade ─────────────────────────────────────────────────
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const outcome = wf.outcome;
    const store   = stores[dir];

    // Flags compuestos
    const r3c2      = regime >= 3 && consec4h === 2;
    const mrm2      = mrmContra >= 2;
    const isBull1h  = s1_1h === 'BULL';
    const rprBkt    = rprBucket(rpr20);
    const rpr60     = rpr20 !== null && rpr20 >= 60;
    const rpr70     = rpr20 !== null && rpr20 >= 70;
    const rpr80     = rpr20 !== null && rpr20 >= 80;

    // T1: por s1_1h (filtro previo: regime>=3 + consec=2)
    if (r3c2 && store.byS1_1h[s1_1h]) {
      hit(store.byS1_1h[s1_1h], outcome);
    }

    // T2: por rpr bucket (filtro previo: regime>=3 + consec=2)
    if (r3c2) {
      hit(store.byRpr20[rprBkt], outcome);
    }

    // T3: por divergencia RSI (filtro previo: regime>=3 + consec=2)
    if (r3c2) {
      let divBkt: string;
      if      (rsiDiv >  15) divBkt = '1H_MUCHO_MAS_ALTO';
      else if (rsiDiv >   5) divBkt = '1H_MAS_ALTO';
      else if (rsiDiv >  -5) divBkt = 'ALINEADO';
      else if (rsiDiv > -15) divBkt = '4H_MAS_ALTO';
      else                   divBkt = '4H_MUCHO_MAS_ALTO';
      hit(store.byRsiDiv[divBkt], outcome);
    }

    // T4: conjunciones
    if (r3c2)                              hit(store.t4.base_s1_only,    outcome);
    if (r3c2 && mrm2)                      hit(store.t4.h148_base,       outcome);
    if (r3c2 && mrm2 && isBull1h)          hit(store.t4.h148_plus_bull,  outcome);
    if (r3c2 && mrm2 && rpr70)             hit(store.t4.h148_plus_rpr70, outcome);
    if (r3c2 && mrm2 && rpr80)             hit(store.t4.h148_plus_rpr80, outcome);
    if (r3c2 && mrm2 && isBull1h && rpr60) hit(store.t4.h148_bull_rpr60, outcome);
    if (r3c2 && mrm2 && isBull1h && rpr70) hit(store.t4.h148_bull_rpr70, outcome);
    if (r3c2 && mrm2 && isBull1h && rpr80) hit(store.t4.h148_bull_rpr80, outcome);
    if (r3c2 && isBull1h && rpr70)         hit(store.t4.base_bull_rpr70, outcome);

    // T5: gradiente rpr dentro de BULL 1h
    if (r3c2 && isBull1h) {
      hit(store.byRprInBull[rprBkt], outcome);
    }
  }

  console.log(`  ${symbol}: OOS=${nOos}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

const SEP = '═'.repeat(80);

async function main() {
  console.log('h150 — Gate S2: s1_1h=BULL + RPR 1h sobre clasificador S1 validado');
  console.log('MESA-CIENTIFICA-S1S2 — Etapa C | Baseline h148: SHORT 66.3% N=163');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  nOos = 0; nAnchor = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }
  console.log(`\nTotal OOS: ${nOos} | anchorFired: ${nAnchor}`);

  for (const dir of ['SHORT', 'LONG'] as const) {
    const store = stores[dir];
    const oppDir = dir === 'SHORT' ? 'BEAR' : 'BULL';

    console.log(`\n\n${'─'.repeat(80)}`);
    console.log(` ■■■ DIRECCIÓN: ${dir} ■■■`);
    console.log(`${'─'.repeat(80)}`);

    // T1
    console.log(`\n${SEP}`);
    console.log(` T1 — WR por estado impulso 1h (${dir})`);
    console.log(` Filtro previo: regime_score≥3 + consecImpulse=2`);
    console.log(` Baseline sin S2: h148=${dir==='SHORT'?'66.3%':'53.2%'} N=${dir==='SHORT'?'163':'184'}`);
    console.log(SEP);
    console.log(` s1_1h     │ WR     N        EV`);
    console.log(` ──────────┼─────────────────────────`);
    for (const [k, cell] of Object.entries(store.byS1_1h)) {
      console.log(` ${k.padEnd(10)} │ ${fmt(cell)}`);
    }

    // T2
    console.log(`\n${SEP}`);
    console.log(` T2 — WR por RPR 1h (percentil RSI 1h en últimas 20 barras) (${dir})`);
    console.log(` 80-100 = RSI 1h en zona alta reciente (el 1h rebotó)`);
    console.log(SEP);
    console.log(` RPR_1h    │ WR     N        EV`);
    console.log(` ──────────┼─────────────────────────`);
    for (const [k, cell] of Object.entries(store.byRpr20)) {
      console.log(` ${k.padEnd(10)} │ ${fmt(cell)}`);
    }

    // T3
    console.log(`\n${SEP}`);
    console.log(` T3 — WR por divergencia RSI 1h vs 4h (${dir})`);
    console.log(` "1H_MAS_ALTO" = RSI 1h > RSI 4h → rebote 1h dentro de 4h bajista`);
    console.log(SEP);
    console.log(` RSI div        │ WR     N        EV`);
    console.log(` ───────────────┼─────────────────────────`);
    for (const [k, cell] of Object.entries(store.byRsiDiv)) {
      console.log(` ${k.padEnd(15)} │ ${fmt(cell)}`);
    }

    // T4
    console.log(`\n${SEP}`);
    console.log(` T4 — CONJUNCIÓN S1+S2 (${dir}) — ¿el gate 1h mejora el 66.3%?`);
    console.log(SEP);
    console.log(` Conjunto                              │ WR     N        EV`);
    console.log(` ──────────────────────────────────────┼─────────────────────────`);
    const t4labels: Record<string, string> = {
      base_s1_only:    'regime≥3 + consec=2 (sin mrm)       ',
      h148_base:       'h148: +mrmContra≥2                  ',
      h148_plus_bull:  'h148 + s1_1h=BULL                   ',
      h148_plus_rpr70: 'h148 + rpr≥70                       ',
      h148_plus_rpr80: 'h148 + rpr≥80                       ',
      h148_bull_rpr60: 'h148 + BULL + rpr≥60                ',
      h148_bull_rpr70: 'h148 + BULL + rpr≥70  ← hipótesis   ',
      h148_bull_rpr80: 'h148 + BULL + rpr≥80                ',
      base_bull_rpr70: 'base + BULL + rpr≥70 (sin mrm)      ',
    };
    for (const [k, label] of Object.entries(t4labels)) {
      console.log(` ${label} │ ${fmt(store.t4[k])}`);
    }

    // T5
    console.log(`\n${SEP}`);
    console.log(` T5 — Gradiente RPR dentro del grupo BULL 1h (${dir})`);
    console.log(` ¿Más alto el percentil RSI 1h → mejor WR?`);
    console.log(SEP);
    console.log(` RPR (en BULL) │ WR     N        EV`);
    console.log(` ──────────────┼─────────────────────────`);
    for (const [k, cell] of Object.entries(store.byRprInBull)) {
      console.log(` ${k.padEnd(14)} │ ${fmt(cell)}`);
    }
  }

  console.log('\n\nFIN h150');
}

main().catch(console.error);
