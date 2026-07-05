/**
 * h141 — S2 Score Ampliado: ciclo + transición combinados
 *
 * Pregunta central: ¿la combinación de las dos capas S2 discrimina mejor que cada una sola?
 *
 * S2_ciclo (0-3) — señales de posición en ciclo (validadas h137/h138/h139):
 *   SHORT: +1 si RPR(120b)≥60 | +1 si AvgRSI(20h)∈[50,60] | +1 si PeakDist(12h)∈[25,30]
 *   LONG:  +1 si RPR(24b)≤10  | +1 si PeakDist(12h)∈[20,25] | +1 si Slope(5h)∈[-20,-15]
 *
 * S2_transicion (0-3) — calidad de la ventana 1h (validadas h140):
 *   +1 si barsInS1_4h = 1  (flip reciente — mejor momentum)
 *   +1 si ct ≤ 1           (0 o 1 hora contra-tendencia — ventana Elder)
 *   +1 si RSI_trayectoria cede en la dirección correcta:
 *        SHORT: tendenciaRsi1h < 0 (el rebote 1h ya bajó de su pico)
 *        LONG:  tendenciaRsi1h > 0 (el pullback 1h ya terminó y rebota)
 *
 * S2_total = S2_ciclo + S2_transicion (0-6)
 *
 * Outputs:
 *   A) S2_ciclo solo × WR (con y sin S1≥2) — baseline de referencia
 *   B) S2_transicion solo × WR (con y sin S1≥2)
 *   C) S2_total × WR (con y sin S1≥2) — la pregunta principal
 *   D) Veto: señales con S2_total≤1 dentro de S1≥2 — ¿qué WR tenían sin el filtro?
 *   E) Cross: S2_ciclo × S2_transicion (tabla 4×4) — ¿son orthogonales?
 *
 * 5 símbolos, OOS 2024-12-01 → hoy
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

// ── S1 scoring (idéntico h139/h140) ──────────────────────────────────────────

function calcS1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  const histDown  = ctx4h.macdHistSlope < 0;
  const emaDown   = ctx4h.ema4hSlope    < 0;
  let mv: number;
  if (dir === 'SHORT') {
    if (histDown && emaDown)       mv = +2;
    else if (histDown)             mv = +1;
    else if (!histDown && !emaDown) mv = -2;
    else mv = -1;
  } else {
    if (!histDown && !emaDown)     mv = +2;
    else if (!histDown)            mv = +1;
    else if (histDown && emaDown)  mv = -2;
    else mv = -1;
  }
  const distPct   = ctx4h.ema4hDistPct;
  const slopeDown = ctx4h.ema4hSlope < 0;
  const ev = dir === 'SHORT'
    ? (distPct < 0 ? 1 : -1) + (slopeDown ? 1 : -1)
    : (distPct > 0 ? 1 : -1) + (!slopeDown ? 1 : -1);
  return mv + ev;
}

// ── S2 ciclo (idéntico h139) ──────────────────────────────────────────────────

function calcS2Ciclo(dir: 'SHORT'|'LONG', rsi1hArr: number[], rprWeekly: number[], rprDaily: number[], i: number): number {
  if (i < 0) return 0;
  const rsi = rsi1hArr[i];
  if (isNaN(rsi)) return 0;
  let score = 0;

  if (dir === 'SHORT') {
    // RPR semanal ≥ 60
    if (!isNaN(rprWeekly[i]) && rprWeekly[i] >= 60) score++;
    // AvgRSI últimas 20h ∈ [50,60]
    if (i >= 19) {
      const avg = rsi1hArr.slice(i-19, i+1).reduce((a,b) => a+b, 0) / 20;
      if (avg >= 50 && avg <= 60) score++;
    }
    // PeakDist ∈ [25,30]: distancia al último pico RSI en ventana 12h
    if (i >= 12) {
      const window12 = rsi1hArr.slice(i-11, i+1);
      const peakRsi  = Math.max(...window12);
      const dist     = peakRsi - rsi;
      if (dist >= 25 && dist <= 30) score++;
    }
  } else {
    // RPR diario ≤ 10
    if (!isNaN(rprDaily[i]) && rprDaily[i] <= 10) score++;
    // PeakDist ∈ [20,25]
    if (i >= 12) {
      const window12 = rsi1hArr.slice(i-11, i+1);
      const troughRsi = Math.min(...window12);
      const dist = rsi - troughRsi;
      if (dist >= 20 && dist <= 25) score++;
    }
    // Slope(5h) ∈ [-20,-15]: el RSI cayó entre 15 y 20pp en las últimas 5h (pullback activo)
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
  const ev = (w*rr - (1-w)*1).toFixed(3);
  return `${((w*100).toFixed(1)+'%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev}`;
}

// ── Estructuras globales ──────────────────────────────────────────────────────

// A) S2_ciclo × S1 (0-3 × con/sin S1)
const gCicloS1S : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()]; // con S1≥2
const gCicloNoS1S: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gCicloS1L : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gCicloNoS1L: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];

// B) S2_transicion × S1 (0-3 × con/sin S1)
const gTransS1S : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransNoS1S: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransS1L : [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];
const gTransNoS1L: [Cell,Cell,Cell,Cell] = [nc(),nc(),nc(),nc()];

// C) S2_total × S1 (0-6 × con/sin S1)
const gTotalS1S : Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalNoS1S: Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalS1L : Cell[] = [0,1,2,3,4,5,6].map(nc);
const gTotalNoS1L: Cell[] = [0,1,2,3,4,5,6].map(nc);

// D) Veto: S2_total≤1 dentro de S1≥2 (cuánto WR tendría sin filtro)
const gVetoS: Cell = nc();
const gVetoL: Cell = nc();

// E) Cross S2_ciclo × S2_transicion (SHORT y LONG)
// [ciclo 0-3][trans 0-3]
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

  // barsInS1 map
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

    const ts4h  = alignTo4h(sig.ts);
    const ctx4h = map4h.get(ts4h);
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const s1Score = calcS1Score(ctx4h, sig.dir);
    const hasS1   = s1Score >= 2;

    // Lookup 1h del slot de la señal
    const hSlot  = sig.hInWindow;
    const tsSlot = alignTo1h(ts4h + hSlot * H1);
    const idxSlot = ts1hToIdx.get(tsSlot);

    // S2 ciclo
    const s2Ciclo = (idxSlot !== undefined)
      ? calcS2Ciclo(sig.dir, rsi1hArr, rprWeekly, rprDaily, idxSlot)
      : 0;

    // S2 transicion
    const barsInS1 = barsInS1Map.get(ts4h) ?? 1;

    // ct: horas con s1 opuesto al S1 4h
    const s1Dir4h  = sig.dir === 'SHORT' ? 'BEAR' : 'BULL';
    const contrarDir = sig.dir === 'SHORT' ? 'BULL' : 'BEAR';
    let ct = 0;
    for (let h = 0; h < 4; h++) {
      const tsH = alignTo1h(ts4h + h * H1);
      const c1hCtx = map1h.get(tsH);
      if (c1hCtx && (c1hCtx.s1 as string) === contrarDir) ct++;
    }

    // trayectoria RSI: compara slot señal vs H0
    const tsH0   = alignTo1h(ts4h);
    const idxH0  = ts1hToIdx.get(tsH0);
    const rsiH0  = (idxH0 !== undefined) ? rsi1hArr[idxH0] : NaN;
    const rsiSig = (idxSlot !== undefined) ? rsi1hArr[idxSlot] : NaN;
    const tendenciaRsi = (!isNaN(rsiH0) && !isNaN(rsiSig)) ? rsiSig - rsiH0 : NaN;

    let transScore = 0;
    if (barsInS1 === 1) transScore++;
    if (ct <= 1) transScore++;
    if (!isNaN(tendenciaRsi)) {
      // SHORT: rebote cedió = RSI bajando (tendencia negativa)
      // LONG:  pullback cedió = RSI subiendo (tendencia positiva)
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

    // A) ciclo
    if (isShort) {
      hit(hasS1 ? gCicloS1S[s2Ciclo] : gCicloNoS1S[s2Ciclo], outcome);
    } else {
      hit(hasS1 ? gCicloS1L[s2Ciclo] : gCicloNoS1L[s2Ciclo], outcome);
    }

    // B) transicion
    if (isShort) {
      hit(hasS1 ? gTransS1S[transScore] : gTransNoS1S[transScore], outcome);
    } else {
      hit(hasS1 ? gTransS1L[transScore] : gTransNoS1L[transScore], outcome);
    }

    // C) total
    if (isShort) {
      hit(hasS1 ? gTotalS1S[s2Total] : gTotalNoS1S[s2Total], outcome);
    } else {
      hit(hasS1 ? gTotalS1L[s2Total] : gTotalNoS1L[s2Total], outcome);
    }

    // D) veto — señales que serían filtradas (S2_total≤1) dentro de S1≥2
    if (hasS1 && s2Total <= 1) {
      hit(isShort ? gVetoS : gVetoL, outcome);
    }

    // E) cross ciclo × trans
    if (isShort) hit(gCrossS[s2Ciclo][transScore], outcome);
    else         hit(gCrossL[s2Ciclo][transScore], outcome);
  }

  const oosCount = signals.filter(s => s.ts >= OOS_FROM).length;
  console.log(`  ${symbol}: ${oosCount} señales OOS procesadas`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h141 — S2 Score Ampliado: ciclo + transición');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  const sep = '═'.repeat(72);

  // ── A) S2 ciclo ────────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' VISTA A — S2_ciclo (0-3): señales de posición en ciclo');
  console.log(' Con S1≥2 vs Sin S1');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 3; i++) {
    console.log(` S2c=${i}  │  ${fmtRow(gCicloS1S[i])}  │  ${fmtRow(gCicloNoS1S[i])}  │  ${fmtRow(gCicloS1L[i])}  │  ${fmtRow(gCicloNoS1L[i])}`);
  }

  // ── B) S2 transicion ───────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' VISTA B — S2_transicion (0-3): calidad de ventana 1h');
  console.log(' +1 barsInS1=1 | +1 ct≤1 | +1 RSI trayectoria cediendo');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 3; i++) {
    console.log(` S2t=${i}  │  ${fmtRow(gTransS1S[i])}  │  ${fmtRow(gTransNoS1S[i])}  │  ${fmtRow(gTransS1L[i])}  │  ${fmtRow(gTransNoS1L[i])}`);
  }
  console.log('\n S2t=3: barsInS1=1 + ct≤1 + RSI cedió = triple confluencia transición');

  // ── C) S2 total ────────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' VISTA C — S2_total (0-6): ciclo + transición combinados');
  console.log(sep);
  console.log(` Score │  con S1≥2 SHORT            │  sin S1 SHORT          │  con S1≥2 LONG             │  sin S1 LONG`);
  console.log(` ──────┼────────────────────────────┼────────────────────────┼────────────────────────────┼──────────────────────`);
  for (let i = 0; i <= 6; i++) {
    console.log(` S2=${i}   │  ${fmtRow(gTotalS1S[i])}  │  ${fmtRow(gTotalNoS1S[i])}  │  ${fmtRow(gTotalS1L[i])}  │  ${fmtRow(gTotalNoS1L[i])}`);
  }

  // ── D) Veto ────────────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' VISTA D — Impacto del veto S2_total≤1 dentro de S1≥2');
  console.log(' (señales que S2 descartaría — ¿qué WR tenían sin el filtro?)');
  console.log(sep);
  console.log(` Dirección │  WR sin filtro S2  │  N descartadas`);
  console.log(` ──────────┼────────────────────┼───────────────`);
  const fmtV = (c: Cell) => c.n<5 ? '      n<5      ' : `${((c.win/c.n*100).toFixed(1)+'%').padStart(6)}  N=${c.n}`;
  console.log(` SHORT     │  ${fmtV(gVetoS)}  │`);
  console.log(` LONG      │  ${fmtV(gVetoL)}  │`);
  console.log('\n Si WR < 65%: veto tiene sentido (esas señales perdían dinero dentro de S1≥2)');

  // ── E) Cross ciclo × transicion ────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' VISTA E — SHORT: S2_ciclo × S2_transicion (WR%)');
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
  console.log(' VISTA E — LONG: S2_ciclo × S2_transicion (WR%)');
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

  console.log('\nFIN h141');
}

main().catch(console.error);
