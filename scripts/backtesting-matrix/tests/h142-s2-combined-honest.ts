/**
 * h142 — S2 Score Ampliado: versión sin sesgos (corrección de h141)
 *
 * Identical a h141 con dos fixes de integridad de datos (ver INTEGRIDAD-DATOS.md):
 *
 * FIX 1 — S1 score:
 *   h141: map4h.get(alignTo4h(sig.ts))        ← vela 4h en formación (SESGO)
 *   h142: sig.ctx4h                            ← vela 4h cerrada, ya correcta en el scanner
 *
 * FIX 2 — índice 1h para S2_ciclo y S2_transicion:
 *   h141: alignTo1h(ts4h + hSlot * H1)        ← slot en formación (SESGO)
 *   h142: alignTo1h(sig.ts - H1)              ← última barra 1h cerrada (igual que h139)
 *
 * El resto es idéntico a h141. Los outputs son comparables directamente.
 * Inflación esperada en h141: ~10-20pp. h142 da los números honestos.
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const H4 = 14_400_000;
const H1 =  3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

// ── S1 scoring ────────────────────────────────────────────────────────────────

function calcS1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  const histDown  = ctx4h.macdHistSlope < 0;
  const emaDown   = ctx4h.ema4hSlope    < 0;
  let mv: number;
  if (dir === 'SHORT') {
    if (histDown && emaDown)        mv = +2;
    else if (histDown)              mv = +1;
    else if (!histDown && !emaDown) mv = -2;
    else mv = -1;
  } else {
    if (!histDown && !emaDown)      mv = +2;
    else if (!histDown)             mv = +1;
    else if (histDown && emaDown)   mv = -2;
    else mv = -1;
  }
  const distPct   = ctx4h.ema4hDistPct;
  const slopeDown = ctx4h.ema4hSlope < 0;
  const ev = dir === 'SHORT'
    ? (distPct < 0 ? 1 : -1) + (slopeDown ? 1 : -1)
    : (distPct > 0 ? 1 : -1) + (!slopeDown ? 1 : -1);
  return mv + ev;
}

// ── S2 ciclo (índice i = última 1h cerrada) ───────────────────────────────────

function calcS2Ciclo(dir: 'SHORT'|'LONG', rsi1hArr: number[], rprWeekly: number[], rprDaily: number[], i: number): number {
  if (i < 0) return 0;
  const rsi = rsi1hArr[i];
  if (isNaN(rsi)) return 0;
  let score = 0;

  if (dir === 'SHORT') {
    if (!isNaN(rprWeekly[i]) && rprWeekly[i] >= 60) score++;
    if (i >= 19) {
      const avg = rsi1hArr.slice(i-19, i+1).reduce((a,b) => a+b, 0) / 20;
      if (avg >= 50 && avg <= 60) score++;
    }
    if (i >= 12) {
      const window12 = rsi1hArr.slice(i-11, i+1);
      const dist = Math.max(...window12) - rsi;
      if (dist >= 25 && dist <= 30) score++;
    }
  } else {
    if (!isNaN(rprDaily[i]) && rprDaily[i] <= 10) score++;
    if (i >= 12) {
      const window12 = rsi1hArr.slice(i-11, i+1);
      const dist = rsi - Math.min(...window12);
      if (dist >= 20 && dist <= 25) score++;
    }
    if (i >= 5) {
      const slope5 = rsi - rsi1hArr[i-5];
      if (slope5 >= -20 && slope5 <= -15) score++;
    }
  }
  return score;
}

// ── Acumulador ────────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n:0, win:0 });
function hit(c: Cell, outcome: string) { c.n++; if (outcome==='TP'||outcome==='LOCK') c.win++; }
function fmtRow(c: Cell, rr=1.2): string {
  if (c.n < 5) return '      n<5      ';
  const w = c.win/c.n;
  return `${((w*100).toFixed(1)+'%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${(w*rr-(1-w)*1).toFixed(3)}`;
}

// ── Estructuras globales ──────────────────────────────────────────────────────

const gCicloS1S : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gCicloNoS1S: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gCicloS1L : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gCicloNoS1L: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];

const gTransS1S : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransNoS1S: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransS1L : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransNoS1L: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];

const gTotalS1S : Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalNoS1S: Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalS1L : Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalNoS1L: Cell[] = [0,1,2,3,4,5,6].map(nc);

const gVetoS: Cell = nc();
const gVetoL: Cell = nc();

const gCrossS: Cell[][] = [0,1,2,3].map(() => [0,1,2,3].map(nc));
const gCrossL: Cell[][] = [0,1,2,3].map(() => [0,1,2,3].map(nc));

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);

  const rsi1hArr  = calcWilderRsi(c1h.map(b => b.c));
  const rprWeekly = calcRsiPercentileRank(rsi1hArr, 120);
  const rprDaily  = calcRsiPercentileRank(rsi1hArr, 24);

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // barsInS1: streak de velas 4h consecutivas en el mismo régimen
  // Se computa sobre la vela 4h CERRADA anterior a la señal (lookup usa prev)
  // — el streak en sí usa ctx.s1 de la vela cerrada, sin acceso al futuro
  const barsInS1Map = new Map<number, number>();
  let streak = 0; let lastS1: string|null = null;
  for (const bar of c4h) {
    const ctx = map4h.get(bar.ts);
    if (!ctx) { barsInS1Map.set(bar.ts, 1); lastS1=null; streak=0; continue; }
    const s1 = ctx.s1 as string;
    if (s1 === lastS1) streak++; else { streak=1; lastS1=s1; }
    barsInS1Map.set(bar.ts, streak);
  }

  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (sig.ts < busyUntil) continue;

    // FIX 1: usar sig.ctx4h — vela 4h cerrada correcta del scanner
    const ctx4h = (sig as any).ctx4h;
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const s1Score = calcS1Score(ctx4h, sig.dir);
    const hasS1   = s1Score >= 2;

    // FIX 2: usar sig.ts - H1 — última barra 1h cerrada antes de la señal
    // (mismo patrón que h139, correcto según INTEGRIDAD-DATOS.md)
    const tsLast1h = alignTo1h(sig.ts - H1);
    const idxLast1h = ts1hToIdx.get(tsLast1h);

    const s2Ciclo = (idxLast1h !== undefined)
      ? calcS2Ciclo(sig.dir, rsi1hArr, rprWeekly, rprDaily, idxLast1h)
      : 0;

    // barsInS1_4h: usando la vela 4h cerrada anterior (ts4h de la señal)
    const ts4hClosed = alignTo4h(sig.ts) - H4; // vela 4h CERRADA (la anterior al bloque actual)
    const barsInS1 = barsInS1Map.get(ts4hClosed) ?? barsInS1Map.get(alignTo4h(sig.ts)) ?? 1;

    // ct: horas con s1 opuesto al S1 4h, usando solo horas YA CERRADAS antes de sig.ts
    // Solo consideramos las horas dentro de la ventana 4h activa con ts < sig.ts
    const ts4h = alignTo4h(sig.ts);
    const contrarDir = sig.dir === 'SHORT' ? 'BULL' : 'BEAR';
    let ct = 0;
    for (let h = 0; h < 4; h++) {
      const tsH = alignTo1h(ts4h + h * H1);
      if (tsH >= sig.ts) break; // solo horas cerradas antes de la señal
      const c1hCtx = map1h.get(tsH);
      if (c1hCtx && (c1hCtx.s1 as string) === contrarDir) ct++;
    }

    // tendenciaRsi: compara la última 1h cerrada vs la primera hora de la ventana 4h
    // Ambas son barras cerradas — causal
    const tsH0closed = alignTo1h(ts4h - H1); // hora antes del inicio de la ventana 4h
    const idxH0 = ts1hToIdx.get(tsH0closed);
    const rsiH0  = (idxH0 !== undefined) ? rsi1hArr[idxH0] : NaN;
    const rsiSig = (idxLast1h !== undefined) ? rsi1hArr[idxLast1h] : NaN;
    const tendenciaRsi = (!isNaN(rsiH0) && !isNaN(rsiSig)) ? rsiSig - rsiH0 : NaN;

    let transScore = 0;
    if (barsInS1 === 1) transScore++;
    if (ct <= 1) transScore++;
    if (!isNaN(tendenciaRsi)) {
      if (sig.dir === 'SHORT' && tendenciaRsi < 0) transScore++;
      if (sig.dir === 'LONG'  && tendenciaRsi > 0) transScore++;
    }

    const s2Total = s2Ciclo + transScore;

    // Simular
    const trigRes = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!trigRes || trigRes.result !== 'ENTERED') continue;
    const simRes  = walkForward1m(sig.dir, trigRes.fillPrice, trigRes.fillTs, trigRes.slPrice, trigRes.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!simRes || simRes.outcome === 'OPEN') continue;

    const outcome = simRes.outcome;
    busyUntil = simRes.exitTs ?? 0;

    const isShort = sig.dir === 'SHORT';

    if (isShort) { hit(hasS1 ? gCicloS1S[s2Ciclo] : gCicloNoS1S[s2Ciclo], outcome); }
    else         { hit(hasS1 ? gCicloS1L[s2Ciclo] : gCicloNoS1L[s2Ciclo], outcome); }

    if (isShort) { hit(hasS1 ? gTransS1S[transScore] : gTransNoS1S[transScore], outcome); }
    else         { hit(hasS1 ? gTransS1L[transScore] : gTransNoS1L[transScore], outcome); }

    if (isShort) { hit(hasS1 ? gTotalS1S[s2Total] : gTotalNoS1S[s2Total], outcome); }
    else         { hit(hasS1 ? gTotalS1L[s2Total] : gTotalNoS1L[s2Total], outcome); }

    if (hasS1 && s2Total <= 1) { hit(isShort ? gVetoS : gVetoL, outcome); }

    if (isShort) hit(gCrossS[s2Ciclo][transScore], outcome);
    else         hit(gCrossL[s2Ciclo][transScore], outcome);
  }

  const oosCount = signals.filter(s => s.ts >= OOS_FROM).length;
  console.log(`  ${symbol}: ${oosCount} señales OOS procesadas`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h142 — S2 Score Ampliado SIN SESGOS (corrección de h141)');
  console.log('Fix 1: sig.ctx4h (S1 con vela 4h cerrada)');
  console.log('Fix 2: alignTo1h(sig.ts - H1) (S2 con última 1h cerrada)');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  const sep = '═'.repeat(72);

  console.log(`\n\n${sep}`);
  console.log(' VISTA A — S2_ciclo (0-3) | con S1≥2 vs Sin S1');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 3; i++) {
    console.log(` S2c=${i}  │  ${fmtRow(gCicloS1S[i])}  │  ${fmtRow(gCicloNoS1S[i])}  │  ${fmtRow(gCicloS1L[i])}  │  ${fmtRow(gCicloNoS1L[i])}`);
  }

  console.log(`\n\n${sep}`);
  console.log(' VISTA B — S2_transicion (0-3) | +1 barsInS1=1 | +1 ct≤1 | +1 RSI cediendo');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 3; i++) {
    console.log(` S2t=${i}  │  ${fmtRow(gTransS1S[i])}  │  ${fmtRow(gTransNoS1S[i])}  │  ${fmtRow(gTransS1L[i])}  │  ${fmtRow(gTransNoS1L[i])}`);
  }

  console.log(`\n\n${sep}`);
  console.log(' VISTA C — S2_total (0-6): ciclo + transición combinados');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 6; i++) {
    console.log(` S2=${i}   │  ${fmtRow(gTotalS1S[i])}  │  ${fmtRow(gTotalNoS1S[i])}  │  ${fmtRow(gTotalS1L[i])}  │  ${fmtRow(gTotalNoS1L[i])}`);
  }

  console.log(`\n\n${sep}`);
  console.log(' VISTA D — Veto S2_total≤1 dentro de S1≥2 (WR sin el filtro)');
  console.log(sep);
  const fmtV = (c: Cell) => c.n<5 ? 'n<5' : `${(c.win/c.n*100).toFixed(1)}%  N=${c.n}`;
  console.log(` SHORT descartadas: ${fmtV(gVetoS)}`);
  console.log(` LONG  descartadas: ${fmtV(gVetoL)}`);

  console.log(`\n\n${sep}`);
  console.log(' VISTA E — SHORT: S2_ciclo × S2_transicion (todos los trades, con y sin S1)');
  console.log(sep);
  process.stdout.write(' ciclo\\trans  ');
  for (let t = 0; t <= 3; t++) process.stdout.write(`  trans=${t}       `);
  console.log();
  for (let c2 = 0; c2 <= 3; c2++) {
    process.stdout.write(` ciclo=${c2}      `);
    for (let t = 0; t <= 3; t++) {
      const cell = gCrossS[c2][t];
      process.stdout.write(cell.n < 5 ? '     n<5      ' : `  ${((cell.win/cell.n*100).toFixed(0)+'%N='+cell.n).padEnd(10)}`);
    }
    console.log();
  }

  console.log(`\n${sep}`);
  console.log(' VISTA E — LONG: S2_ciclo × S2_transicion');
  console.log(sep);
  process.stdout.write(' ciclo\\trans  ');
  for (let t = 0; t <= 3; t++) process.stdout.write(`  trans=${t}       `);
  console.log();
  for (let c2 = 0; c2 <= 3; c2++) {
    process.stdout.write(` ciclo=${c2}      `);
    for (let t = 0; t <= 3; t++) {
      const cell = gCrossL[c2][t];
      process.stdout.write(cell.n < 5 ? '     n<5      ' : `  ${((cell.win/cell.n*100).toFixed(0)+'%N='+cell.n).padEnd(10)}`);
    }
    console.log();
  }

  // Comparación directa con h141
  console.log(`\n\n${sep}`);
  console.log(' COMPARACIÓN h141 (sesgado) vs h142 (honesto) — con S1≥2');
  console.log(sep);
  console.log(' S2_total  │  h141 SHORT  │  h142 SHORT  │  h141 LONG   │  h142 LONG');
  console.log(' ──────────┼──────────────┼──────────────┼──────────────┼──────────────');
  const h141Short = ['56.5%N=92','66.1%N=909','70.5%N=616','83.2%N=220','86.4%N=88','90.9%N=11','n<5'];
  const h141Long  = ['58.5%N=94','64.7%N=903','76.9%N=541','82.7%N=127','78.6%N=14','n<5','n<5'];
  for (let i = 0; i <= 6; i++) {
    const h142S = gTotalS1S[i].n >= 5
      ? `${(gTotalS1S[i].win/gTotalS1S[i].n*100).toFixed(1)}%N=${gTotalS1S[i].n}`
      : 'n<5';
    const h142L = gTotalS1L[i].n >= 5
      ? `${(gTotalS1L[i].win/gTotalS1L[i].n*100).toFixed(1)}%N=${gTotalS1L[i].n}`
      : 'n<5';
    console.log(` S2=${i}       │  ${h141Short[i].padEnd(12)}  │  ${h142S.padEnd(12)}  │  ${h141Long[i].padEnd(12)}  │  ${h142L}`);
  }

  console.log('\nFIN h142');
}

main().catch(console.error);
