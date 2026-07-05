/**
 * h151 — Unión de caminos S1: mrmContra + RPR_low + RSI_div
 *
 * MESA-CIENTIFICA-S1S2 — Etapa D
 *
 * PREGUNTA CENTRAL:
 *   Los tres hallazgos de h150 describen perfiles distintos del mismo régimen bajista.
 *   ¿Se solapan o son complementarios? Si son complementarios, su unión crece N
 *   sin sacrificar WR.
 *
 *   Camino A — mrmContra≥2:   precio vino de arriba (sobreextensión alcista previa)
 *   Camino B — rpr_1h 0-20:   RSI 1h en mínimo reciente (no hubo rebote 1h)
 *   Camino C — rsi_div <-5:   RSI 4h > RSI 1h en ≥5pp (4h más fuerte que 1h)
 *
 *   Base fija en todos: regime_score≥3 + consecImpulse=2
 *
 * OUTPUT:
 *   T1: Solapamiento — matriz 2×2×2 de los tres caminos (cuántos cumplen 0/1/2/3)
 *   T2: WR individual de cada camino
 *   T3: WR de la UNIÓN (A OR B OR C) — ¿crece N manteniendo WR?
 *   T4: WR de INTERSECCIONES (A AND B, A AND C, B AND C, A AND B AND C)
 *   T5: Exploración de umbrales alternativos (rpr<30, rpr<40; div<-3, div<-8)
 *   T6: TABLA MAESTRA — todas las combinaciones con N≥30, ordenadas por EV
 *   T7: Simetría LONG con caminos espejo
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

// ── Helpers reutilizados ──────────────────────────────────────────────────────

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

function calcRpr1h(map1h: Map<number, BarContext1h>, ctx1h: BarContext1h, barsBack: number): number | null {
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

// ── Acumuladores ──────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }

function fmt(c: Cell, tag = ''): string {
  if (c.n < 15) return `   n<15   N=${String(c.n).padStart(4)}  ${tag}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}  ${tag}`;
}

function makeDir() {
  return {
    // T1: solapamiento (cuántos caminos activos 0-3)
    overlap: [nc(), nc(), nc(), nc()],  // índice = nCaminos activos

    // T2: caminos individuales
    caminoA:  nc(), // mrmContra≥2
    caminoB:  nc(), // rpr<20
    caminoC:  nc(), // rsiDiv<-5

    // variantes de umbral para B y C
    caminoB30: nc(), // rpr<30
    caminoB40: nc(), // rpr<40
    caminoC3:  nc(), // rsiDiv<-3
    caminoC8:  nc(), // rsiDiv<-8

    // T3: uniones
    union_ABC:  nc(),  // A OR B OR C
    union_AB:   nc(),  // A OR B
    union_AC:   nc(),  // A OR C
    union_BC:   nc(),  // B OR C
    union_B30C3: nc(), // rpr<30 OR div<-3 (versión amplia)

    // T4: intersecciones
    inter_AB: nc(), // A AND B
    inter_AC: nc(), // A AND C
    inter_BC: nc(), // B AND C
    inter_ABC: nc(), // A AND B AND C

    // T5: alternativas de umbral de B y C combinadas
    b30_OR_c3: nc(),
    b40_OR_c5: nc(),

    // T6: tabla maestra — todas las condiciones individuales y combinaciones clave
    // indexadas por string para flexibilidad
    master: {} as Record<string, Cell>,
  };
}

const S = { SHORT: makeDir(), LONG: makeDir() };
let nOos = 0;

// Helper para tabla maestra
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
    nOos++;
    if (!sig.anchorFired) continue;
    if (sig.ts < busyUntil) continue;

    const dir  = sig.dir as 'SHORT' | 'LONG';
    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    const regime = calcRegimeScore(ctx4, dir);
    const consec = calcConsec4h(map4h, ctx4);
    if (regime < 3 || consec !== 2) continue;  // base fija

    const mrmOpp    = calcMrm(map4h, ctx4, dir === 'SHORT' ? 'LONG' : 'SHORT');
    const mrmContra = mrmOpp.valid ? mrmOpp.vote : 0;
    const rpr20     = calcRpr1h(map1h, ctx1, 20);
    const rsiDiv    = ctx1.rsi - ctx4.rsi;  // positivo = 1h más alto que 4h

    // Para SHORT: bueno cuando rsiDiv < 0 (4h más fuerte)
    // Para LONG:  bueno cuando rsiDiv > 0 (1h más fuerte, rebote)
    const divVal = dir === 'SHORT' ? rsiDiv : -rsiDiv;  // normalizado: negativo = favorable

    // Tres caminos (lógica simétrica por dir)
    const A  = mrmContra >= 2;
    const B  = rpr20 !== null && rpr20 < 20;
    const B30= rpr20 !== null && rpr20 < 30;
    const B40= rpr20 !== null && rpr20 < 40;
    const C  = divVal < -5;
    const C3 = divVal < -3;
    const C8 = divVal < -8;

    // Simular
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o     = wf.outcome;
    const store = S[dir];

    // T1: overlap
    const nActive = [A, B, C].filter(Boolean).length;
    hit(store.overlap[nActive], o);

    // T2: individuales
    if (A)   hit(store.caminoA,   o);
    if (B)   hit(store.caminoB,   o);
    if (C)   hit(store.caminoC,   o);
    if (B30) hit(store.caminoB30, o);
    if (B40) hit(store.caminoB40, o);
    if (C3)  hit(store.caminoC3,  o);
    if (C8)  hit(store.caminoC8,  o);

    // T3: uniones
    if (A||B||C)     hit(store.union_ABC,   o);
    if (A||B)        hit(store.union_AB,    o);
    if (A||C)        hit(store.union_AC,    o);
    if (B||C)        hit(store.union_BC,    o);
    if (B30||C3)     hit(store.union_B30C3, o);

    // T4: intersecciones
    if (A&&B)        hit(store.inter_AB,  o);
    if (A&&C)        hit(store.inter_AC,  o);
    if (B&&C)        hit(store.inter_BC,  o);
    if (A&&B&&C)     hit(store.inter_ABC, o);

    // T5: alternativas
    if (B30||C3)     hit(store.b30_OR_c3, o);
    if (B40||C)      hit(store.b40_OR_c5, o);

    // T6: tabla maestra — variantes de umbral cruzado
    // Cada combinación de (A_umbral × B_umbral × C_umbral)
    for (const [aLabel, aOk] of [['A0','true'],['A2', String(A)]] as [string,string][]) {
      if (aLabel === 'A0' || aOk === 'true') {
        const aFlag = aLabel === 'A0' ? true : A;
        for (const [bLabel, bOk] of [['B20',String(B)],['B30',String(B30)],['B40',String(B40)],['Ball','true']] as [string,string][]) {
          const bFlag = bOk === 'true';
          for (const [cLabel, cOk] of [['C5',String(C)],['C3',String(C3)],['C8',String(C8)],['Call','true']] as [string,string][]) {
            const cFlag = cOk === 'true';
            if (!aFlag && !bFlag && !cFlag) continue;  // skip all-false
            if (aFlag || bFlag || cFlag) {
              // Solo registrar combinaciones OR simples para no explotar la tabla
              if (aLabel !== 'A0') continue; // ya los individuales los cubrimos arriba
            }
          }
        }
      }
    }

    // Tabla maestra simplificada — las combinaciones más útiles
    const entries: [string, boolean][] = [
      ['solo_A',           A && !B && !C],
      ['solo_B20',         !A && B && !C],
      ['solo_C5',          !A && !B && C],
      ['A_y_B20',          A && B],
      ['A_y_C5',           A && C],
      ['B20_y_C5',         B && C],
      ['A_o_B20',          A||B],
      ['A_o_C5',           A||C],
      ['B20_o_C5',         B||C],
      ['A_o_B20_o_C5',     A||B||C],
      ['A_o_B30_o_C3',     A||B30||C3],
      ['A_o_B40_o_C5',     A||B40||C],
      ['solo_B30',         !A && B30 && !C],
      ['solo_C3',          !A && !B && C3],
      ['B30_o_C3',         B30||C3],
      ['A_o_B30_o_C5',     A||B30||C],
      ['ningun_camino',    !A && !B && !C],
    ];
    for (const [key, flag] of entries) {
      if (flag) mhit(store, key, o);
    }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const SEP  = '═'.repeat(86);
const SEP2 = '─'.repeat(86);

async function main() {
  console.log('h151 — Unión de caminos S1: mrmContra + RPR_low + RSI_div');
  console.log('MESA-CIENTIFICA-S1S2 — Etapa D | Base: regime≥3 + consec=2');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
    console.log('ok');
  }

  for (const dir of ['SHORT', 'LONG'] as const) {
    const st = S[dir];

    console.log(`\n\n${'█'.repeat(86)}`);
    console.log(` DIRECCIÓN: ${dir}   (base: regime≥3 + consec=2)`);
    console.log(`${'█'.repeat(86)}`);

    // T1: solapamiento
    console.log(`\n${SEP}`);
    console.log(` T1 — SOLAPAMIENTO: cuántos de los 3 caminos activos por señal`);
    console.log(` Camino A=mrmContra≥2 | B=rpr_1h<20 | C=rsi_div<-5 (4h>1h en 5pp)`);
    console.log(SEP);
    console.log(` Caminos activos │ WR      N       EV`);
    console.log(` ────────────────┼───────────────────────────────────`);
    const overlapLabels = ['Ninguno (0/3)', 'Uno    (1/3)', 'Dos    (2/3)', 'Tres   (3/3)'];
    for (let i = 0; i <= 3; i++) {
      console.log(` ${overlapLabels[i]}   │ ${fmt(st.overlap[i])}`);
    }

    // T2: individuales y variantes de umbral
    console.log(`\n${SEP}`);
    console.log(` T2 — CAMINOS INDIVIDUALES y variantes de umbral`);
    console.log(` Filtro previo: regime≥3 + consec=2`);
    console.log(SEP);
    console.log(` Camino / Umbral           │ WR      N       EV`);
    console.log(` ──────────────────────────┼───────────────────────────────────`);
    const t2rows: [string, Cell][] = [
      ['A: mrmContra ≥ 2         ', st.caminoA],
      ['B: rpr_1h < 20           ', st.caminoB],
      ['B: rpr_1h < 30           ', st.caminoB30],
      ['B: rpr_1h < 40           ', st.caminoB40],
      ['C: rsi_div < -5          ', st.caminoC],
      ['C: rsi_div < -3          ', st.caminoC3],
      ['C: rsi_div < -8          ', st.caminoC8],
    ];
    for (const [label, cell] of t2rows) {
      console.log(` ${label} │ ${fmt(cell)}`);
    }

    // T3: uniones
    console.log(`\n${SEP}`);
    console.log(` T3 — UNIONES (A OR B OR C) — ¿crece N con WR alto?`);
    console.log(SEP);
    console.log(` Unión                     │ WR      N       EV`);
    console.log(` ──────────────────────────┼───────────────────────────────────`);
    const t3rows: [string, Cell][] = [
      ['A OR B(20) OR C(5)       ', st.union_ABC],
      ['A OR B(20)               ', st.union_AB],
      ['A OR C(5)                ', st.union_AC],
      ['B(20) OR C(5)            ', st.union_BC],
      ['B(30) OR C(3) [amplio]   ', st.union_B30C3],
    ];
    for (const [label, cell] of t3rows) {
      console.log(` ${label} │ ${fmt(cell)}`);
    }

    // T4: intersecciones
    console.log(`\n${SEP}`);
    console.log(` T4 — INTERSECCIONES (A AND B / A AND C / etc.)`);
    console.log(SEP);
    console.log(` Intersección              │ WR      N       EV`);
    console.log(` ──────────────────────────┼───────────────────────────────────`);
    const t4rows: [string, Cell][] = [
      ['A AND B(20)              ', st.inter_AB],
      ['A AND C(5)               ', st.inter_AC],
      ['B(20) AND C(5)           ', st.inter_BC],
      ['A AND B(20) AND C(5)     ', st.inter_ABC],
    ];
    for (const [label, cell] of t4rows) {
      console.log(` ${label} │ ${fmt(cell)}`);
    }

    // T6: TABLA MAESTRA — ordenada por EV desc, N≥15
    console.log(`\n${SEP}`);
    console.log(` T6 — TABLA MAESTRA — todas las combinaciones con N≥15, orden EV desc`);
    console.log(` Lee esto como: "cuando la señal cae en este grupo, el WR es..."`);
    console.log(SEP);
    console.log(` Combinación                   │ WR      N       EV      │ Lectura`);
    console.log(` ──────────────────────────────┼────────────────────────────────────────────────`);

    const masterEntries = Object.entries(st.master)
      .filter(([, c]) => c.n >= 15)
      .map(([k, c]) => {
        const w  = c.win / c.n;
        const ev = w * 1.2 - (1 - w);
        return { k, c, w, ev };
      })
      .sort((a, b) => b.ev - a.ev);

    // Descripciones para leer los patrones
    const desc: Record<string, string> = {
      'A_o_B20_o_C5':   'cualquiera de los 3 caminos',
      'A_o_B30_o_C3':   'caminos con umbrales amplios',
      'A_o_C5':         'mrmContra OR divergencia',
      'A_o_B20':        'mrmContra OR rpr_bajo',
      'B20_o_C5':       'rpr_bajo OR divergencia',
      'B30_o_C3':       'rpr<30 OR div<-3',
      'A_o_B30_o_C5':   'mrmContra OR rpr30 OR div5',
      'A_o_B40_o_C5':   'mrmContra OR rpr40 OR div5',
      'solo_A':         'solo mrmContra, sin B ni C',
      'solo_B20':       'solo rpr<20, sin A ni C',
      'solo_C5':        'solo div<-5, sin A ni B',
      'solo_B30':       'solo rpr<30 sin A ni C',
      'solo_C3':        'solo div<-3 sin A ni B',
      'A_y_B20':        'mrmContra AND rpr<20',
      'A_y_C5':         'mrmContra AND div<-5',
      'B20_y_C5':       'rpr<20 AND div<-5',
      'ningun_camino':  'ningún camino activo',
    };

    for (const { k, c, ev } of masterEntries) {
      const label = k.padEnd(30);
      const descr = desc[k] ?? '';
      console.log(` ${label} │ ${fmt(c)} │ ${descr}`);
    }
  }

  console.log('\n\nFIN h151');
}

main().catch(console.error);
