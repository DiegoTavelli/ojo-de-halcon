/**
 * h148 — Sobreextensión 4h: EMA Z-score + MRM contrarian + PPP estructural
 *
 * MESA-CIENTIFICA-S1S2.md — Etapa B
 *
 * HIPÓTESIS (de h147):
 *   Los instrumentos de precio no predicen la DIRECCIÓN de la siguiente vela 4h
 *   (el mercado es mean-reverting al nivel de vela individual — ~50/50).
 *   Pero cuando el precio está ESTADÍSTICAMENTE SOBREEXTENDIDO y el impulso
 *   se acaba de voltear (consecImpulse=2), el WR de los trades debería mejorar
 *   más allá del 60.7% encontrado en h146.
 *
 * INSTRUMENTOS REORIENTADOS (post-h147):
 *
 *   EMA Z-score (nuevo):
 *     zscore = ema4hDistPct / (atr / close × 100) → unidades de volatilidad
 *     SHORT favorable: zscore > 0 (precio sobre EMA) → ya subió demasiado
 *     LONG favorable:  zscore < 0 (precio bajo EMA)  → ya bajó demasiado
 *
 *   MRM CONTRARIAN:
 *     HIGH MRM_LONG cuando señal es SHORT = precio subió mucho = sobreextensión alcista
 *     HIGH MRM_SHORT cuando señal es LONG  = precio bajó mucho = sobreextensión bajista
 *     → usar mrmVote(dir_OPUESTA) como detector de overextension
 *
 *   PPP estructural:
 *     pppMultiVote(dir_SEÑAL) = precio en techo/base del rango histórico
 *     Ya es contrarian por diseño: price near HIGH = SHORT setup. No cambio de orientación.
 *
 *   Régimen (de h146):
 *     calcRegime(ctx, dir).score ≥ 3 → condiciones macro alineadas
 *
 *   consecImpulse = 2 (de h145/h146):
 *     El impulso acaba de cambiar de estado (1 barra) → timing
 *
 * OUTPUT:
 *   T1: WR por bucket EMA Z-score × dirección
 *   T2: WR por voto MRM contrarian (0-4) × dirección
 *   T3: WR por voto PPP multi-escala (0-3) × dirección
 *   T4: WR por Z-score + PPP conjuntos (ez≥1 + ppp≥1)
 *   T5: CONJUNCIÓN COMPLETA: regime≥3 + consec=2 + ez≥X + mrmContra≥Y + pppVote≥Z
 *   T6: Simetría SHORT vs LONG en cada hallazgo
 *
 * Filtro base: anchorFired === true
 * Símbolos: SOL, ETH, BTC, ADA, XRP | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap, BarContext4h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcEmaZscore, zscoreBucket } from '../presets/s1/ema-zscore';
import { calcMrm } from '../presets/s1/price-momentum-multi-scale';
import { calcPpp, pppMultiVote, percBucket } from '../presets/s1/price-percentile';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── Reutilizados de h145/h146 ─────────────────────────────────────────────────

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

function calcRegime(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): number {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return [c1,c2,c3,c4,c5].filter(Boolean).length;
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

// ── Stores separados por dirección ────────────────────────────────────────────

function makeStore() {
  return {
    // T1: por Z-score bucket
    byZscore: { STRONG_OB: nc(), OB: nc(), NEUTRAL: nc(), OS: nc(), STRONG_OS: nc() } as Record<string, Cell>,

    // T2: MRM contrarian vote (0-4) — el voto de la dirección OPUESTA
    byMrmContra: [0,1,2,3,4].map(() => nc()),

    // T3: PPP multi-vote (0-3) en dirección de la señal
    byPpp: [0,1,2,3].map(() => nc()),

    // T4: Z-score + PPP conjuntos
    // ez_ok: zscore confirma sobreextensión (cualquier grado) | ppp_ok: pppMultiVote≥1
    t4: {
      ez1_ppp0: nc(), ez1_ppp1: nc(), ez1_ppp2: nc(), ez1_ppp3: nc(),
      ez0_ppp0: nc(), ez0_ppp1: nc(), ez0_ppp2: nc(), ez0_ppp3: nc(),
    } as Record<string, Cell>,

    // T5: conjunción completa (regime≥3 + consec=2 + diferentes umbrales de ez + mrm + ppp)
    t5: {
      base_h146:    nc(),  // solo regime≥3 + consec=2 (baseline h146)
      plus_ez1:     nc(),  // + ez≥1.0
      plus_ez15:    nc(),  // + ez≥1.5
      plus_mrm2:    nc(),  // + mrmContra≥2
      plus_ppp1:    nc(),  // + pppMultiVote≥1
      full_ez1:     nc(),  // regime≥3 + consec=2 + ez≥1 + mrmContra≥2 + ppp≥1
      full_ez15:    nc(),  // regime≥3 + consec=2 + ez≥1.5 + mrmContra≥2 + ppp≥1
      full_ez1_ppp0: nc(), // full_ez1 sin exigir ppp (más permisivo)
    } as Record<string, Cell>,

    // T6: por consec × ez_bucket para ver interacción
    byConsecEz: {} as Record<string, Cell>,
  };
}

const stores = {
  SHORT: makeStore(),
  LONG:  makeStore(),
  ALL:   { n: 0, withAnchor: 0 },
};

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, allC1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    stores.ALL.n++;
    if (!sig.anchorFired) continue;
    stores.ALL.withAnchor++;
    if (sig.ts < busyUntil) continue;

    const dir = sig.dir as 'SHORT' | 'LONG';
    const ctx = (sig as any).ctx4h as BarContext4h | undefined;
    if (!ctx || isNaN(ctx.macdHist) || isNaN(ctx.rsi) || !ctx.atr || !ctx.c) continue;
    const store = stores[dir];

    // Calcular todos los instrumentos
    const ez      = calcEmaZscore(ctx);
    const mrmOpp  = calcMrm(map4h, ctx, dir === 'SHORT' ? 'LONG' : 'SHORT');  // contrarian
    const ppp     = calcPpp(map4h, ctx);
    const regime  = calcRegime(ctx, dir);
    const consec  = calcConsecImpulse(map4h, ctx);
    const pppVote = pppMultiVote(ppp, dir);
    const mrmContraVote = mrmOpp.valid ? mrmOpp.vote : 0;

    // Definir si el Z-score confirma sobreextensión en la dirección de la señal
    // SHORT: precio sobre EMA (zscore > 0), LONG: precio bajo EMA (zscore < 0)
    const ezVal   = ez.valid ? (dir === 'SHORT' ? ez.zscore : -ez.zscore) : 0;
    const zBucket = ez.valid ? zscoreBucket(dir === 'SHORT' ? ez.zscore : -ez.zscore) : 'NEUTRAL';

    // Simular resultado del trade
    const tr = runTrigger(sig, c15m, allC1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, allC1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const outcome = wf.outcome;

    // T1: por Z-score bucket
    hit(store.byZscore[zBucket], outcome);

    // T2: MRM contrarian vote
    if (mrmContraVote >= 0 && mrmContraVote <= 4) {
      hit(store.byMrmContra[mrmContraVote], outcome);
    }

    // T3: PPP vote
    if (pppVote >= 0 && pppVote <= 3) {
      hit(store.byPpp[pppVote], outcome);
    }

    // T4: Z-score × PPP
    const ezOk  = ezVal >= 1.0;
    const t4Key = `${ezOk ? 'ez1' : 'ez0'}_ppp${pppVote}`;
    if (store.t4[t4Key]) hit(store.t4[t4Key], outcome);

    // T5: conjunciones
    const consec2    = consec === 2;
    const regime3    = regime >= 3;
    const ez1        = ezVal >= 1.0;
    const ez15       = ezVal >= 1.5;
    const mrmContra2 = mrmContraVote >= 2;
    const ppp1       = pppVote >= 1;

    if (regime3 && consec2)                            hit(store.t5.base_h146,    outcome);
    if (regime3 && consec2 && ez1)                     hit(store.t5.plus_ez1,     outcome);
    if (regime3 && consec2 && ez15)                    hit(store.t5.plus_ez15,    outcome);
    if (regime3 && consec2 && mrmContra2)              hit(store.t5.plus_mrm2,    outcome);
    if (regime3 && consec2 && ppp1)                    hit(store.t5.plus_ppp1,    outcome);
    if (regime3 && consec2 && ez1  && mrmContra2 && ppp1) hit(store.t5.full_ez1,  outcome);
    if (regime3 && consec2 && ez15 && mrmContra2 && ppp1) hit(store.t5.full_ez15, outcome);
    if (regime3 && consec2 && ez1  && mrmContra2)      hit(store.t5.full_ez1_ppp0, outcome);

    // T6: consec × ez_bucket
    const ck = `c${consec >= 3 ? '3+' : consec}_${zBucket}`;
    if (!store.byConsecEz[ck]) store.byConsecEz[ck] = nc();
    hit(store.byConsecEz[ck], outcome);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const SEP = '═'.repeat(80);

async function main() {
  console.log('h148 — Sobreextensión 4h: EMA Z-score + MRM contrarian + PPP estructural');
  console.log('MESA-CIENTIFICA-S1S2 — Etapa B | Hipótesis: price overextension → WR > 60.7%');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
    console.log('ok');
  }

  console.log(`\nTotal señales OOS: ${stores.ALL.n} | Con anchorFired: ${stores.ALL.withAnchor}`);

  for (const dir of ['SHORT', 'LONG'] as const) {
    const store = stores[dir];
    console.log(`\n\n${'─'.repeat(80)}`);
    console.log(` ■■■ DIRECCIÓN: ${dir} ■■■`);
    console.log(`${'─'.repeat(80)}`);

    // T1
    console.log(`\n${SEP}`);
    console.log(` T1 — WR por EMA Z-score bucket (${dir})`);
    console.log(` Positivo = precio sobreextendido en dirección FAVORABLE para ${dir}`);
    console.log(` Baseline h146: 60.7% SHORT (regime≥3 + consec=2) | 54.5% sin filtros`);
    console.log(SEP);
    console.log(` Z-score bucket  │ WR     N        EV`);
    console.log(` ────────────────┼─────────────────────────`);
    for (const [bk, cell] of Object.entries(store.byZscore)) {
      console.log(` ${bk.padEnd(16)} │ ${fmt(cell)}`);
    }

    // T2
    console.log(`\n${SEP}`);
    console.log(` T2 — WR por MRM contrarian vote (${dir})`);
    console.log(` Alto voto MRM opuesto = precio subió/bajó mucho = sobreextensión`);
    console.log(SEP);
    console.log(` MRM_contra vote │ WR     N        EV`);
    console.log(` ────────────────┼─────────────────────────`);
    for (let v = 0; v <= 4; v++) {
      console.log(` ${v}/4             │ ${fmt(store.byMrmContra[v])}`);
    }

    // T3
    console.log(`\n${SEP}`);
    console.log(` T3 — WR por PPP multi-vote en dirección de señal (${dir})`);
    console.log(` PPP SHORT alto = precio en techo del rango histórico`);
    console.log(SEP);
    console.log(` PPP vote        │ WR     N        EV`);
    console.log(` ────────────────┼─────────────────────────`);
    for (let v = 0; v <= 3; v++) {
      console.log(` ${v}/3             │ ${fmt(store.byPpp[v])}`);
    }

    // T4
    console.log(`\n${SEP}`);
    console.log(` T4 — WR por conjunción EMA Z-score × PPP (${dir})`);
    console.log(` ez1=zscore≥1.0 confirma sobreextensión | ppp=escales estructurales`);
    console.log(SEP);
    console.log(` EZ  × PPP       │ WR     N        EV`);
    console.log(` ────────────────┼─────────────────────────`);
    for (const [k, cell] of Object.entries(store.t4)) {
      console.log(` ${k.padEnd(16)} │ ${fmt(cell)}`);
    }

    // T5
    console.log(`\n${SEP}`);
    console.log(` T5 — CONJUNCIÓN COMPLETA (${dir}) — baseline + nuevos instrumentos`);
    console.log(` ¿Agregar sobreextensión mejora el 60.7% de h146?`);
    console.log(SEP);
    console.log(` Conjunto                            │ WR     N        EV`);
    console.log(` ────────────────────────────────────┼─────────────────────────`);
    const labels: Record<string, string> = {
      base_h146:     'h146 baseline (regime≥3+consec=2)  ',
      plus_ez1:      '+ ez≥1.0                           ',
      plus_ez15:     '+ ez≥1.5                           ',
      plus_mrm2:     '+ mrmContra≥2                      ',
      plus_ppp1:     '+ pppVote≥1                        ',
      full_ez1:      'FULL: ez≥1  mrm≥2 ppp≥1            ',
      full_ez15:     'FULL: ez≥1.5 mrm≥2 ppp≥1           ',
      full_ez1_ppp0: 'FULL sin ppp: ez≥1 mrm≥2           ',
    };
    for (const [k, label] of Object.entries(labels)) {
      const cell = store.t5[k];
      console.log(` ${label} │ ${fmt(cell)}`);
    }

    // T6: consec × ez (top entries por N)
    console.log(`\n${SEP}`);
    console.log(` T6 — Interacción consecImpulse × Z-score bucket (${dir})`);
    console.log(SEP);
    const t6entries = Object.entries(store.byConsecEz)
      .filter(([, c]) => c.n >= 10)
      .sort((a, b) => b[1].win/b[1].n - a[1].win/a[1].n);
    console.log(` consec×Z-score         │ WR     N        EV`);
    console.log(` ───────────────────────┼─────────────────────────`);
    for (const [k, cell] of t6entries.slice(0, 20)) {
      console.log(` ${k.padEnd(23)} │ ${fmt(cell)}`);
    }
  }

  console.log('\n\nFIN h148');
}

main().catch(console.error);
