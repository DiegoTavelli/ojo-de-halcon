/**
 * h146 — Clasificador de régimen 4h por conjunción de condiciones
 *
 * MESA-CIENTIFICA-S1S2.md — Etapa A
 *
 * Pregunta: cuando se cumplen N/5 condiciones que un trader ve como
 * "régimen SHORT claro" o "régimen LONG claro", ¿el WR mejora hacia 60%+?
 *
 * Condiciones SHORT (cada una es 1 voto):
 *   C1: ema4hDistPct < 0       → precio BAJO el EMA13 (territorio bajista)
 *   C2: ema4hSlope   < 0       → EMA13 CAYENDO (la marea misma va hacia abajo)
 *   C3: macdHist     < 0       → momentum bajista
 *   C4: macdHistSlope < 0      → momentum acelerando a la baja
 *   C5: rsi > 35               → no sobreventa extrema (queda recorrido)
 *
 * Condiciones LONG (simétricas):
 *   C1: ema4hDistPct > 0
 *   C2: ema4hSlope   > 0
 *   C3: macdHist     > 0
 *   C4: macdHistSlope > 0
 *   C5: rsi < 65
 *
 * Todos los campos vienen de sig.ctx4h (vela 4h CERRADA anterior). Sin lookforward.
 *
 * Output:
 *   T1: WR por score de conjunción (0-5 condiciones cumplidas)
 *   T2: WR por cada condición individual (contribución aislada)
 *   T3: Cruce conjunción 4h (≥3 vs <3) × consecImpulse (hallazgo h145)
 *   T4: Distribución — cuántas señales caen en cada bucket de conjunción
 *
 * Filtro: anchorFired === true
 * Símbolos: SOL, ETH, BTC, ADA, XRP | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap, BarContext4h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── Clasificador de régimen 4h ────────────────────────────────────────────────

interface RegimeScore {
  score:  number;   // 0-5 condiciones cumplidas
  c1:     boolean;  // ema4hDistPct en dirección
  c2:     boolean;  // ema4hSlope en dirección
  c3:     boolean;  // macdHist en dirección
  c4:     boolean;  // macdHistSlope en dirección
  c5:     boolean;  // RSI no en extremo
}

function calcRegime(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): RegimeScore {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return { score: [c1,c2,c3,c4,c5].filter(Boolean).length, c1, c2, c3, c4, c5 };
}

// consecImpulse desde map4h (reutilizado de h145)
function calcConsecImpulse(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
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

function fmt(c: Cell, pad = 22): string {
  if (c.n < 10) return `  n<10  N=${String(c.n).padStart(4)}      `.padEnd(pad);
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`.padEnd(pad);
}

function makeStore() {
  return {
    // T1: por score 0-5
    byScore: [0,1,2,3,4,5].map(() => nc()),

    // T2: por condición individual (en dirección favorable)
    c1yes: nc(), c1no: nc(),
    c2yes: nc(), c2no: nc(),
    c3yes: nc(), c3no: nc(),
    c4yes: nc(), c4no: nc(),
    c5yes: nc(), c5no: nc(),

    // T3: cruce conjunción (≥3 vs <3) × consecImpulse (=2 vs resto)
    highConsec2: nc(),   // score≥3 AND consec=2
    highOther:   nc(),   // score≥3 AND consec≠2
    lowConsec2:  nc(),   // score<3  AND consec=2
    lowOther:    nc(),   // score<3  AND consec≠2

    total: nc(),
  };
}

const SHORT = makeStore();
const LONG  = makeStore();

function record(
  dir: 'SHORT' | 'LONG',
  outcome: string,
  regime: RegimeScore,
  consec: number,
) {
  const s = dir === 'SHORT' ? SHORT : LONG;
  hit(s.total, outcome);
  hit(s.byScore[regime.score], outcome);

  if (regime.c1) hit(s.c1yes, outcome); else hit(s.c1no, outcome);
  if (regime.c2) hit(s.c2yes, outcome); else hit(s.c2no, outcome);
  if (regime.c3) hit(s.c3yes, outcome); else hit(s.c3no, outcome);
  if (regime.c4) hit(s.c4yes, outcome); else hit(s.c4no, outcome);
  if (regime.c5) hit(s.c5yes, outcome); else hit(s.c5no, outcome);

  const highScore = regime.score >= 3;
  const is2 = consec === 2;
  if ( highScore &&  is2) hit(s.highConsec2, outcome);
  if ( highScore && !is2) hit(s.highOther,   outcome);
  if (!highScore &&  is2) hit(s.lowConsec2,  outcome);
  if (!highScore && !is2) hit(s.lowOther,    outcome);
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

let nOos = 0, nAnchor = 0, nSim = 0;

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntil = 0;
  let sOos = 0, sAnc = 0, sSim = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    sOos++; nOos++;

    if (!sig.anchorFired) continue;
    sAnc++; nAnchor++;

    if (sig.ts < busyUntil) continue;

    const ctx4h = (sig as any).ctx4h as BarContext4h | undefined;
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.rsi)) continue;

    const regime = calcRegime(ctx4h, sig.dir);
    const consec = calcConsecImpulse(map4h, ctx4h);

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;
    sSim++; nSim++;

    record(sig.dir, wf.outcome, regime, consec);
  }

  console.log(`  ${symbol}: OOS=${sOos} → anchor=${sAnc} → sim=${sSim}`);
}

// ── Print ─────────────────────────────────────────────────────────────────────

const SEP = '═'.repeat(80);

async function main() {
  console.log('h146 — Clasificador de régimen 4h por conjunción (5 condiciones)');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  console.log(`\n\n${SEP}`);
  console.log(' EMBUDO');
  console.log(SEP);
  console.log(` OOS: ${nOos} | anchorFired: ${nAnchor} (${(nAnchor/nOos*100).toFixed(1)}%) | Simuladas: ${nSim} (${(nSim/nOos*100).toFixed(1)}%)`);
  console.log(` TOTAL SHORT: ${fmt(SHORT.total)} | TOTAL LONG: ${fmt(LONG.total)}`);

  // ── T1: Score de conjunción 0-5 ──────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T1 — WR por score de conjunción (0 = ninguna condición cumplida, 5 = todas)');
  console.log(` Condiciones SHORT: C1=dist<0, C2=slope<0, C3=hist<0, C4=histSlope<0, C5=RSI>35`);
  console.log(` Condiciones LONG:  C1=dist>0, C2=slope>0, C3=hist>0, C4=histSlope>0, C5=RSI<65`);
  console.log(SEP);
  console.log(` Score │  SHORT                              │  LONG`);
  console.log(` ──────┼─────────────────────────────────────┼────────────────────────────────────`);
  for (let s = 0; s <= 5; s++) {
    console.log(`   ${s}/5   │  ${fmt(SHORT.byScore[s])}  │  ${fmt(LONG.byScore[s])}`);
  }

  // ── T2: condiciones individuales ─────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T2 — Contribución individual de cada condición');
  console.log(SEP);
  const conds: Array<{ label: string; descS: string; descL: string; sy: Cell; sn: Cell; ly: Cell; ln: Cell }> = [
    { label: 'C1 ema4hDistPct', descS: 'dist<0 (bajo EMA)', descL: 'dist>0 (sobre EMA)',
      sy: SHORT.c1yes, sn: SHORT.c1no, ly: LONG.c1yes, ln: LONG.c1no },
    { label: 'C2 ema4hSlope  ', descS: 'slope<0 (EMA bajando)', descL: 'slope>0 (EMA subiendo)',
      sy: SHORT.c2yes, sn: SHORT.c2no, ly: LONG.c2yes, ln: LONG.c2no },
    { label: 'C3 macdHist    ', descS: 'hist<0', descL: 'hist>0',
      sy: SHORT.c3yes, sn: SHORT.c3no, ly: LONG.c3yes, ln: LONG.c3no },
    { label: 'C4 macdHistSlp ', descS: 'slope<0 (acelerando)', descL: 'slope>0 (acelerando)',
      sy: SHORT.c4yes, sn: SHORT.c4no, ly: LONG.c4yes, ln: LONG.c4no },
    { label: 'C5 RSI extremo ', descS: 'RSI>35 (ok)', descL: 'RSI<65 (ok)',
      sy: SHORT.c5yes, sn: SHORT.c5no, ly: LONG.c5yes, ln: LONG.c5no },
  ];
  console.log(` Cond.          │  SHORT favor.               │  SHORT contra           │  LONG favor.                │  LONG contra`);
  console.log(` ${'─'.repeat(15)}┼${'─'.repeat(29)}┼${'─'.repeat(25)}┼${'─'.repeat(29)}┼${'─'.repeat(24)}`);
  for (const c of conds) {
    console.log(` ${c.label} │  ${fmt(c.sy)}│  ${fmt(c.sn)}│  ${fmt(c.ly)}│  ${fmt(c.ln)}`);
  }

  // ── T3: cruce conjunción × consecImpulse ─────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T3 — Cruce: conjunción ≥3 condiciones × consecImpulse=2 (hallazgo h145)');
  console.log(SEP);
  console.log(` Combinación           │  SHORT                              │  LONG`);
  console.log(` ──────────────────────┼─────────────────────────────────────┼────────────────────────────────────`);
  const crossRows = [
    { label: 'score≥3 + consec=2', sy: SHORT.highConsec2, ly: LONG.highConsec2 },
    { label: 'score≥3 + consec≠2', sy: SHORT.highOther,   ly: LONG.highOther   },
    { label: 'score<3  + consec=2', sy: SHORT.lowConsec2,  ly: LONG.lowConsec2  },
    { label: 'score<3  + consec≠2', sy: SHORT.lowOther,    ly: LONG.lowOther    },
  ];
  for (const r of crossRows) {
    console.log(` ${r.label.padEnd(22)} │  ${fmt(r.sy)}  │  ${fmt(r.ly)}`);
  }

  console.log('\n\nFIN h146');
}

main().catch(console.error);
