/**
 * h140 — Lenguaje de transición 1h dentro del contexto 4h
 *
 * Pregunta: ¿el estado interno de las 4 velas 1h dentro de la ventana 4h activa
 *           predice la calidad del trade? ¿importa si el S1 4h es reciente (flip) o establecido?
 *
 * Variables capturadas por señal (sin tocar el framework):
 *
 *   barsInS1_4h — velas 4h consecutivas con el mismo estado s1 al momento de la señal
 *     1 = flip reciente | 2 = un período | ≥3 = régimen establecido
 *
 *   Para cada slot H0/H1/H2/H3 de la ventana 4h activa:
 *     s1_1h[H]  — estado MACD impulso en 1h (disponible en map1h)
 *     rsi1h[H]  — valor RSI 1h (disponible en rsi1hArr)
 *     rpr24[H]  — RPR(24b) del RSI 1h — posición en ciclo diario
 *     rpr48[H]  — RPR(48b) del RSI 1h — posición en ciclo 2 días
 *
 *   Métricas de secuencia (derivadas de las 4 horas):
 *     horasContratrend — cuántas de las 4 velas 1h tienen s1_1h opuesto al S1 4h
 *       (Elder: el mejor SHORT en 4h BEAR ocurre cuando el 1h rebota BULL)
 *     tendenciaRsi1h  — rsi1h[H_señal] - rsi1h[H0]  (¿el RSI 1h subió en la ventana?)
 *     rprTendencia    — rpr24[H_señal] - rpr24[H0]   (¿el RPR escaló o llegó de golpe?)
 *     secuencia       — "BEAR/BULL/BULL/BEAR" etc. para análisis de patrones
 *
 * Outputs:
 *   A) barsInS1_4h × WR (¿flip reciente deteriora WR?)
 *   B) horasContratrend × WR (¿más contra-tendencia en 1h = mejor entrada?)
 *   C) tendenciaRsi1h bins × WR
 *   D) rprTendencia bins × WR
 *   E) Secuencias más frecuentes con WR ≥ 10 trades
 *   F) Combinado: barsInS1 × horasContratrend (tabla cruzada)
 *
 * 5 símbolos, OOS 2024-12-01 → hoy. S1≥2 aplicado (gate validado en h139).
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const H4 = 14_400_000;
const H1 =  3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

// ── S1 scoring (mismo que h139) ───────────────────────────────────────────────

function calcS1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  const histDown = ctx4h.macdHistSlope < 0;
  const emaDown  = ctx4h.ema4hSlope    < 0;
  let mv: number;
  if (dir === 'SHORT') {
    if (histDown && emaDown)   mv = +2;
    else if (histDown)         mv = +1;
    else if (!histDown && !emaDown) mv = -2;
    else mv = -1;
  } else {
    if (!histDown && !emaDown) mv = +2;
    else if (!histDown)        mv = +1;
    else if (histDown && emaDown) mv = -2;
    else mv = -1;
  }
  const distPct  = ctx4h.ema4hDistPct;
  const slopeDown = ctx4h.ema4hSlope < 0;
  const ev = dir === 'SHORT'
    ? (distPct < 0 ? 1 : -1) + (slopeDown ? 1 : -1)
    : (distPct > 0 ? 1 : -1) + (!slopeDown ? 1 : -1);
  return mv + ev;
}

// ── Acumulador ────────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n:0, win:0 });
function hit(c: Cell, outcome: string) {
  c.n++;
  if (outcome === 'TP' || outcome === 'LOCK') c.win++;
}
function fmtWR(c: Cell): string {
  if (c.n < 5) return '  n<5  ';
  return `${((c.win/c.n)*100).toFixed(1).padStart(5)}% N=${String(c.n).padStart(4)}`;
}
function fmtEV(c: Cell, rr = 1.2): string {
  if (c.n < 5) return ' --- ';
  const w = c.win/c.n;
  return (w*rr - (1-w)*1).toFixed(3);
}

// ── Estructuras globales ──────────────────────────────────────────────────────

// A) barsInS1 buckets: [1, 2, 3-4, 5-8, 9+]
const bucketLabel = ['=1','=2','3-4','5-8','9+'];
function barsToIdx(b: number): number {
  if (b <= 1) return 0; if (b === 2) return 1;
  if (b <= 4) return 2; if (b <= 8) return 3; return 4;
}
const gBarsS: Cell[] = bucketLabel.map(nc);
const gBarsL: Cell[] = bucketLabel.map(nc);

// B) horasContratrend: 0..4
const gCtS: Cell[] = [0,1,2,3,4].map(nc);
const gCtL: Cell[] = [0,1,2,3,4].map(nc);

// C) tendenciaRsi1h bins: <-15, -15,-5, -5,+5, +5,+15, >+15
const tendLabels = ['<-15','[-15,-5)','[-5,+5)','[+5,+15)','≥+15'];
function tendIdx(v: number): number {
  if (v < -15) return 0; if (v < -5) return 1; if (v < 5) return 2; if (v < 15) return 3; return 4;
}
const gTendS: Cell[] = tendLabels.map(nc);
const gTendL: Cell[] = tendLabels.map(nc);

// D) rprTendencia bins: misma escala
const gRprTS: Cell[] = tendLabels.map(nc);
const gRprTL: Cell[] = tendLabels.map(nc);

// E) secuencias frecuentes
const seqMap = new Map<string, Cell>();

// F) cruzada barsInS1 × horasContratrend (SHORT y LONG separados)
// [barsIdx][ct] = Cell
const gCrossS: Cell[][] = bucketLabel.map(() => [0,1,2,3,4].map(nc));
const gCrossL: Cell[][] = bucketLabel.map(() => [0,1,2,3,4].map(nc));

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) {
    console.log(`  ${symbol}: sin datos`);
    return;
  }

  const map4h = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);

  // RPR arrays sobre RSI 1h
  const rsi1hArr  = calcWilderRsi(c1h.map(b => b.c));
  const rpr24Arr  = calcRsiPercentileRank(rsi1hArr, 24);
  const rpr48Arr  = calcRsiPercentileRank(rsi1hArr, 48);

  // lookup timestamp → índice en array 1h (c1h.ts en ms)
  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // barsInS1: para cada ts4h, cuántas velas consecutivas previas tienen mismo s1
  // Itero c4h en orden y acumulo hacia adelante
  const barsInS1Map = new Map<number, number>();
  let streak = 0;
  let lastS1: string | null = null;
  for (const bar of c4h) {
    const ctx = map4h.get(bar.ts);
    if (!ctx) { barsInS1Map.set(bar.ts, 1); lastS1 = null; streak = 0; continue; }
    const s1 = ctx.s1 as string;
    if (s1 === lastS1) streak++;
    else { streak = 1; lastS1 = s1; }
    barsInS1Map.set(bar.ts, streak);
  }

  const signals = scanSignals(c15m, map4h, map1h);
  let processed = 0;
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (sig.ts < busyUntil) continue;

    const ts4h  = alignTo4h(sig.ts);
    const ctx4h = map4h.get(ts4h);
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    // Gate S1≥2 (validado en h139)
    const s1 = calcS1Score(ctx4h, sig.dir);
    if (s1 < 2) continue;

    // barsInS1_4h
    const barsInS1 = barsInS1Map.get(ts4h) ?? 1;

    // Las 4 velas 1h de la ventana 4h activa: H0=ts4h, H1=ts4h+H1, H2, H3
    // El slot de la señal es hInWindow (0-3), viene en el objeto de señal del scanner
    const hSlot = sig.hInWindow; // posición 0-3 dentro de la ventana

    const s1_1h: (string|null)[] = [];
    const rsi1h: (number|null)[]  = [];
    const rpr24h: (number|null)[] = [];
    const rpr48h: (number|null)[] = [];

    for (let h = 0; h < 4; h++) {
      const tsH = ts4h + h * H1;
      const ctx1h = map1h.get(alignTo1h(tsH));
      const idxH  = ts1hToIdx.get(alignTo1h(tsH));

      s1_1h.push(ctx1h ? (ctx1h.s1 as string) : null);
      rsi1h.push((idxH !== undefined && !isNaN(rsi1hArr[idxH])) ? rsi1hArr[idxH] : null);
      rpr24h.push((idxH !== undefined && !isNaN(rpr24Arr[idxH])) ? rpr24Arr[idxH] : null);
      rpr48h.push((idxH !== undefined && !isNaN(rpr48Arr[idxH])) ? rpr48Arr[idxH] : null);
    }

    // horasContratrend: horas donde s1_1h es OPUESTO al S1 4h
    // Elder: en un 4h BEAR, el mejor SHORT llega cuando el 1h rebota BULL (contra-tendencia)
    // "contra" = 1h en dirección opuesta al S1 4h
    const s1Dir = sig.dir === 'SHORT' ? 'BEAR' : 'BULL'; // la dirección que esperamos en S1 4h
    const contrarDir = sig.dir === 'SHORT' ? 'BULL' : 'BEAR'; // el rebote 1h ideal
    let horasContratrend = 0;
    for (let h = 0; h < 4; h++) {
      if (s1_1h[h] === contrarDir) horasContratrend++;
    }

    // tendenciaRsi1h: valor RSI en el slot de la señal vs H0
    const rsiH0  = rsi1h[0];
    const rsiSig = rsi1h[hSlot];
    const tendenciaRsi = (rsiSig !== null && rsiH0 !== null) ? rsiSig - rsiH0 : NaN;

    // rprTendencia: RPR24 en el slot de la señal vs H0
    const rprH0  = rpr24h[0];
    const rprSig = rpr24h[hSlot];
    const rprTend = (rprSig !== null && rprH0 !== null) ? rprSig - rprH0 : NaN;

    // secuencia: "BEAR/BULL/NEUTRAL/BEAR" (solo H0..H_señal)
    const seqParts = s1_1h.slice(0, hSlot + 1).map(v => v ?? '?');
    const seqKey   = sig.dir + ':' + seqParts.join('/');

    // Simular
    const trigRes = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!trigRes || trigRes.result !== 'ENTERED') continue;
    const simRes  = walkForward1m(sig.dir, trigRes.fillPrice, trigRes.fillTs, trigRes.slPrice, trigRes.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!simRes || simRes.outcome === 'OPEN') continue;

    const outcome  = simRes.outcome;
    busyUntil = simRes.exitTs ?? 0;
    processed++;

    const isShort = sig.dir === 'SHORT';
    const gBars   = isShort ? gBarsS : gBarsL;
    const gCt     = isShort ? gCtS   : gCtL;
    const gTend   = isShort ? gTendS : gTendL;
    const gRprT   = isShort ? gRprTS : gRprTL;
    const gCross  = isShort ? gCrossS : gCrossL;

    // A) barsInS1
    const bIdx = barsToIdx(barsInS1);
    hit(gBars[bIdx], outcome);

    // B) horasContratrend
    hit(gCt[horasContratrend], outcome);

    // C) tendenciaRsi1h
    if (!isNaN(tendenciaRsi)) hit(gTend[tendIdx(tendenciaRsi)], outcome);

    // D) rprTendencia
    if (!isNaN(rprTend)) hit(gRprT[tendIdx(rprTend)], outcome);

    // E) secuencias
    if (!seqMap.has(seqKey)) seqMap.set(seqKey, nc());
    hit(seqMap.get(seqKey)!, outcome);

    // F) cruzada barsInS1 × horasContratrend
    hit(gCross[bIdx][horasContratrend], outcome);
  }

  const oosCount = signals.filter(s => s.ts >= OOS_FROM).length;
  console.log(`  ${symbol}: ${oosCount} señales OOS → ${processed} simuladas (S1≥2)`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h140 — Lenguaje de transición 1h dentro del contexto 4h');
  console.log(`Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(`Gate: S1≥2 | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // A — barsInS1_4h
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(68));
  console.log(' VISTA A — barsInS1_4h (velas consecutivas en el régimen S1 activo)');
  console.log('═'.repeat(68));
  console.log(' Barras │          SHORT                      │          LONG');
  console.log(' ───────┼─────────────────────────────────────┼──────────────────────────');
  for (let i = 0; i < bucketLabel.length; i++) {
    console.log(` ${bucketLabel[i].padEnd(6)}  │  ${fmtWR(gBarsS[i])}  EV=${fmtEV(gBarsS[i])}  │  ${fmtWR(gBarsL[i])}  EV=${fmtEV(gBarsL[i])}`);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // B — horasContratrend
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(68));
  console.log(' VISTA B — horasContratrend (velas 1h opuestas al S1 4h = Elder ideal)');
  console.log('═'.repeat(68));
  console.log(' Horas  │          SHORT                      │          LONG');
  console.log(' ───────┼─────────────────────────────────────┼──────────────────────────');
  for (let ct = 0; ct <= 4; ct++) {
    console.log(` ct=${ct}    │  ${fmtWR(gCtS[ct])}  EV=${fmtEV(gCtS[ct])}  │  ${fmtWR(gCtL[ct])}  EV=${fmtEV(gCtL[ct])}`);
  }
  console.log('\nct=N: N de las 4 velas 1h de la ventana tienen s1_1h opuesto al S1 4h');
  console.log('SHORT: contra = 1h BULL dentro de 4h BEAR | LONG: contra = 1h BEAR dentro de 4h BULL');

  // ══════════════════════════════════════════════════════════════════════════
  // C — tendenciaRsi1h
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(68));
  console.log(' VISTA C — tendenciaRsi1h (RSI 1h en slot señal − RSI 1h en H0)');
  console.log('═'.repeat(68));
  console.log(' Tendencia │     SHORT                        │     LONG');
  console.log(' ──────────┼──────────────────────────────────┼──────────────────────────');
  for (let i = 0; i < tendLabels.length; i++) {
    console.log(` ${tendLabels[i].padEnd(9)}  │  ${fmtWR(gTendS[i])}  EV=${fmtEV(gTendS[i])}  │  ${fmtWR(gTendL[i])}  EV=${fmtEV(gTendL[i])}`);
  }
  console.log('\nPositivo SHORT = RSI 1h subió en la ventana (rebote activo = Elder ideal)');
  console.log('Negativo LONG  = RSI 1h bajó en la ventana (pullback activo = Elder ideal)');

  // ══════════════════════════════════════════════════════════════════════════
  // D — rprTendencia
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(68));
  console.log(' VISTA D — rprTendencia (RPR24 en slot señal − RPR24 en H0)');
  console.log('═'.repeat(68));
  console.log(' Tendencia │     SHORT                        │     LONG');
  console.log(' ──────────┼──────────────────────────────────┼──────────────────────────');
  for (let i = 0; i < tendLabels.length; i++) {
    console.log(` ${tendLabels[i].padEnd(9)}  │  ${fmtWR(gRprTS[i])}  EV=${fmtEV(gRprTS[i])}  │  ${fmtWR(gRprTL[i])}  EV=${fmtEV(gRprTL[i])}`);
  }
  console.log('\nRPR subiendo SHORT = percentil del RSI 1h escalando → techo construyéndose');

  // ══════════════════════════════════════════════════════════════════════════
  // E — secuencias frecuentes
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(60));
  console.log(' VISTA E — Secuencias s1_1h más frecuentes (N≥10)');
  console.log('═'.repeat(60));
  const seqEntries = [...seqMap.entries()]
    .filter(([,c]) => c.n >= 10)
    .sort((a,b) => b[1].n - a[1].n);
  console.log(` ${'Secuencia'.padEnd(30)} WR       EV      N`);
  console.log(` ${'-'.repeat(57)}`);
  for (const [key, cell] of seqEntries.slice(0, 20)) {
    const w = cell.win/cell.n;
    const evVal = (w*1.2 - (1-w)*1).toFixed(3);
    console.log(` ${key.padEnd(30)} ${((w*100).toFixed(1)+'%').padStart(6)}  ${evVal}  N=${cell.n}`);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // F — cruzada barsInS1 × horasContratrend
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n');
  console.log('═'.repeat(72));
  console.log(' VISTA F — SHORT: barsInS1 × horasContratrend (WR%)');
  console.log('═'.repeat(72));
  process.stdout.write(' bars\\ct  ');
  for (let ct = 0; ct <= 4; ct++) process.stdout.write(`   ct=${ct}   `);
  console.log();
  for (let i = 0; i < bucketLabel.length; i++) {
    process.stdout.write(` ${bucketLabel[i].padEnd(8)} `);
    for (let ct = 0; ct <= 4; ct++) {
      const c = gCrossS[i][ct];
      process.stdout.write(c.n < 5 ? '   n<5   ' : `${((c.win/c.n*100).toFixed(0)+'%N='+c.n).padEnd(9)}`);
    }
    console.log();
  }
  console.log('\n');
  console.log('═'.repeat(72));
  console.log(' VISTA F — LONG: barsInS1 × horasContratrend (WR%)');
  console.log('═'.repeat(72));
  process.stdout.write(' bars\\ct  ');
  for (let ct = 0; ct <= 4; ct++) process.stdout.write(`   ct=${ct}   `);
  console.log();
  for (let i = 0; i < bucketLabel.length; i++) {
    process.stdout.write(` ${bucketLabel[i].padEnd(8)} `);
    for (let ct = 0; ct <= 4; ct++) {
      const c = gCrossL[i][ct];
      process.stdout.write(c.n < 5 ? '   n<5   ' : `${((c.win/c.n*100).toFixed(0)+'%N='+c.n).padEnd(9)}`);
    }
    console.log();
  }

  console.log('\nFIN h140');
}

main().catch(console.error);
