/**
 * tests/trigger-1m-matrix.ts
 *
 * Matriz comparativa completa del Trigger 1m — 2 meses, SOLUSDT.
 *
 * PREGUNTAS A RESPONDER:
 *   1. ¿El PRICE_BREACH es un buen filtro? (WR de breached vs no-breached)
 *   2. ¿Qué blockA efectivo maximiza WR? (proxy para distintos niveles de lupa)
 *   3. ¿Qué WR tienen las señales según destino (ENTER/BREACH/EXPIRED)?
 *   4. ¿El RSI 15m fresco como bonus cambia el perfil de WR o solo el volumen?
 *   5. ¿Qué variables 1m predicen mejor el resultado del trade?
 *
 * ENFOQUE "ROMPECABEZAS":
 *   Para CADA señal simulamos el trigger tick a tick y registramos:
 *     - blockB máximo alcanzado en la ventana
 *     - Si hubo PRICE_BREACH y en qué minuto
 *     - Si el trigger hubiera entrado con distinto blockA (2/3/4/5)
 *     - RSI 15m al momento de entrada (o expiración)
 *     - Resultado del trade (simulado con backtesting proxy)
 *   Esto permite construir una matriz multidimensional post-hoc.
 *
 * PERÍODO: 2024-08-01 → 2024-10-01 (2 meses, mercado mixto)
 * SÍMBOLO: SOLUSDT
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import { calcBlockB } from '../../motor/src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL   = 'SOLUSDT';
const FROM     = new Date('2024-08-01T00:00:00Z').getTime();
const TO       = new Date('2024-10-01T00:00:00Z').getTime();
const CTX      = 60 * 86_400_000;
const MS_15M   = 15 * 60_000;
const MS_1M    = 60_000;
const MS_1H    = 3_600_000;
const MAX_CHAINS = 3;

// blockA efectivos para testear (proxy de distintos niveles de lupa)
// En producción: T1+lupaScore12 → blockA=5, T1+score10 → blockA=4, T2/T3+score8 → blockA=2
const BLOCKA_LEVELS = [2, 3, 4, 5] as const;

// ─── RSI 7 periodos (producción usa 7 para 1m) ────────────────────────────────

function rsi7(closes: number[]): number {
  const P = 7;
  if (closes.length <= P) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= P; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= P; al /= P;
  let r = al === 0 ? 100 : 100 - 100/(1+ag/al);
  for (let i = P+1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag*(P-1) + Math.max(d,0)) / P;
    al = (al*(P-1) + Math.max(-d,0)) / P;
    r = al === 0 ? 100 : 100 - 100/(1+ag/al);
  }
  return r;
}

// ─── Registro completo por señal ──────────────────────────────────────────────

interface SigRecord {
  mech:         'M1A' | 'CIMA';
  dir:          'SHORT' | 'LONG';
  rsi1hNorm:    number;
  m1Rsi:        number;
  rsi15mAtC1:   number;           // RSI 15m del candle pico (=m1Rsi)
  rsi15mAtC2:   number;           // RSI 15m de c1 cerrado (contexto TIMEOUT_CONTINUE)

  // Destino del trigger
  firstBreachMinute: number;      // minuto dentro de c1 en que ocurrió PRICE_BREACH (0=no)
  priceBreached:     boolean;
  blockBMaxC1:       number;      // blockB máximo alcanzado en c1 (sin bonus)
  blockBMaxC1Bonus:  number;      // blockB máximo con RSI 15m bonus
  blockBMaxAll:      number;      // blockB máximo en todas las chains (sin bonus)
  blockBMaxAllBonus: number;      // blockB máximo en todas las chains (con bonus)

  // Entrada por nivel de blockA (sin breach como gate)
  // Para cada blockA: ¿en qué minuto entraría si total >= 5?
  entryMinByBlockA: Record<number, number>;  // blockA → minuto (0=no entra)
  entryBreachByBlockA: Record<number, boolean>; // blockA → ¿entró antes del breach?

  // RSI 1m extremo: ¿hubo tick con RSI >= 68 (SHORT) / ≤ 32 (LONG)?
  rsi1mExtremeMinute: number;     // minuto del primer extremo 1m (0=no hubo)
  rsi1mExtremeBeforeBreach: boolean;

  // Resultado del trade (proxy 15m — independiente del trigger)
  proxyResult:   string;
  proxyWin:      boolean;
}

// ─── Simulación tick a tick ──────────────────────────────────────────────────

function simulateSignal(
  dir:        'SHORT' | 'LONG',
  m1Rsi:      number,
  m1High:     number,
  m1Price:    number,
  slDistAbs:  number,
  sigTs:      number,
  peakIdx:    number,
  b1m:        Candle[],
  ts1mToIdx:  Map<number,number>,
  b15m:       Candle[],
  rsi15mArr:  number[],
): Omit<SigRecord, 'mech'|'dir'|'rsi1hNorm'|'m1Rsi'|'rsi15mAtC1'|'rsi15mAtC2'|'proxyResult'|'proxyWin'> {

  let priceBreached      = false;
  let firstBreachMinute  = 0;
  let blockBMaxC1        = 0;
  let blockBMaxC1Bonus   = 0;
  let blockBMaxAll       = 0;
  let blockBMaxAllBonus  = 0;
  let rsi1mExtremeMinute = 0;
  let rsi1mExtremeBeforeBreach = false;
  const entryMinByBlockA: Record<number, number>   = { 2:0, 3:0, 4:0, 5:0 };
  const entryBreachByBlockA: Record<number, boolean> = { 2:false, 3:false, 4:false, 5:false };

  let globalMinute = 0;

  for (let chain = 0; chain < MAX_CHAINS; chain++) {
    // TIMEOUT_CONTINUE check
    if (chain > 0) {
      const prevCandleIdx = peakIdx + chain;
      if (prevCandleIdx >= rsi15mArr.length) break;
      const rsiPrev  = rsi15mArr[prevCandleIdx];
      const intact   = dir === 'SHORT' ? rsiPrev <= m1Rsi : rsiPrev >= m1Rsi;
      const prevClose = b15m[prevCandleIdx]?.c ?? m1Price;
      const pastTp   = dir === 'SHORT' ? prevClose < m1Price - slDistAbs : prevClose > m1Price + slDistAbs;
      if (!intact || pastTp) break;
    }

    const chainOpen  = sigTs + (chain + 1) * MS_15M;
    const chainClose = chainOpen + MS_15M;
    const obHistory: number[] = [];
    let prevRsi1m = 50;
    let chainMinute = 0;

    for (let tickTs = chainOpen; tickTs < chainClose; tickTs += MS_1M) {
      const idx1m = ts1mToIdx.get(tickTs);
      if (idx1m === undefined || idx1m < 17) { chainMinute++; globalMinute++; continue; }

      const last1m    = b1m[idx1m - 1];
      if (!last1m) continue;
      chainMinute++;
      globalMinute++;

      // RSI 15m cerrado (último cerrado = peakIdx + chain)
      const lastClosed15m = peakIdx + chain;
      const rsi15mClosed  = lastClosed15m < rsi15mArr.length ? rsi15mArr[lastClosed15m] : m1Rsi;
      const rsi15mBonus   = dir === 'SHORT' ? rsi15mClosed < m1Rsi : rsi15mClosed > m1Rsi;

      // RSI 1m
      const closes1m = b1m.slice(Math.max(0, idx1m-25), idx1m).map(c => c.c);
      const rsi1m    = rsi7(closes1m);

      // CLV
      const spread = last1m.h - last1m.l;
      const clv    = spread > 0 ? ((last1m.c - last1m.l) / spread) * 2 - 1 : 0;

      // OB
      const tbv         = (last1m as any).takerBuyVol ?? last1m.vol * 0.5;
      const tbr         = last1m.vol > 0 ? tbv / last1m.vol : 0.5;
      const obRatio     = dir === 'SHORT' ? 1 - tbr : tbr;
      obHistory.push(obRatio);
      if (obHistory.length > 8) obHistory.shift();

      // Vol avg
      const vol20    = b1m.slice(Math.max(0, idx1m-21), idx1m-1);
      const vol1mAvg = vol20.length ? vol20.reduce((s,c) => s+c.vol, 0)/vol20.length : last1m.vol;

      // PRICE_BREACH
      const breach = dir === 'SHORT' ? last1m.h >= m1High : last1m.l <= m1High;
      if (breach && !priceBreached) {
        priceBreached     = true;
        firstBreachMinute = globalMinute;
      }

      // BlockB
      const bB      = calcBlockB(dir, rsi1m, prevRsi1m, [...obHistory], last1m.vol, vol1mAvg, clv);
      const bBbonus = bB + (rsi15mBonus ? 1 : 0);

      if (chain === 0) {
        if (bB      > blockBMaxC1)      blockBMaxC1      = bB;
        if (bBbonus > blockBMaxC1Bonus) blockBMaxC1Bonus = bBbonus;
      }
      if (bB      > blockBMaxAll)      blockBMaxAll      = bB;
      if (bBbonus > blockBMaxAllBonus) blockBMaxAllBonus = bBbonus;

      // RSI 1m extremo
      const extreme = dir === 'SHORT' ? rsi1m >= 68 : rsi1m <= 32;
      if (extreme && !rsi1mExtremeMinute) {
        rsi1mExtremeMinute      = globalMinute;
        rsi1mExtremeBeforeBreach = !priceBreached;
      }

      // Entrada por nivel de blockA (sin bloquear por breach — para analizar la calidad)
      for (const bA of BLOCKA_LEVELS) {
        if (!entryMinByBlockA[bA]) {
          const total = bA + bB;
          if (total >= 5) {
            entryMinByBlockA[bA]   = globalMinute;
            entryBreachByBlockA[bA] = priceBreached;
          }
        }
      }

      prevRsi1m = rsi1m;
    }
  }

  return {
    rsi15mAtC1: rsi15mArr[peakIdx] ?? m1Rsi,
    rsi15mAtC2: rsi15mArr[peakIdx + 1] ?? m1Rsi,
    firstBreachMinute,
    priceBreached,
    blockBMaxC1, blockBMaxC1Bonus,
    blockBMaxAll, blockBMaxAllBonus,
    entryMinByBlockA, entryBreachByBlockA,
    rsi1mExtremeMinute, rsi1mExtremeBeforeBreach,
  } as any;
}

// ─── Helpers reporte ─────────────────────────────────────────────────────────

const pct  = (n: number, d: number) => d ? (n/d*100).toFixed(1)+'%' : '  n/a';
const wr   = (tp: number, tot: number) => tot ? (tp/tot*100).toFixed(1)+'%' : '  n/a';
function sub(t: string) { console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 100-t.length))}`); }
function hdr(t: string) { console.log(`\n${'═'.repeat(106)}\n ${t}\n${'═'.repeat(106)}`); }

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nTrigger 1m Matrix — ${SYMBOL} — 2024-08-01 → 2024-10-01\n`);

  // ── Datos ─────────────────────────────────────────────────────────────────────
  console.log('Descargando 15m, 1h, 4h...');
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM-CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM-CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM-CTX, TO),
  ]);

  console.log('Descargando 1m (2 meses ≈ ~90K velas, ~60s)...');
  const b1m = await fetchCandles(SYMBOL, '1m', FROM - MS_15M*4, TO);
  console.log(`  1m: ${b1m.length.toLocaleString()} velas\n`);

  // ── Índices ───────────────────────────────────────────────────────────────────
  const ts1mToIdx  = new Map<number,number>(); b1m.forEach((c,i)  => ts1mToIdx.set(c.ts, i));
  const ts15mToIdx = new Map<number,number>(); b15m.forEach((c,i) => ts15mToIdx.set(c.ts, i));
  const ts1hToIdx  = new Map<number,number>(); b1h.forEach((c,i)  => ts1hToIdx.set(c.ts, i));

  const rsi1hArr  = calcWilderRsi(b1h.map(c => c.c));
  const rsi15mArr = calcWilderRsi(b15m.map(c => c.c));
  const atrArr    = calcAtrRatio(b4h.map(c => c.c));

  // ── Señales ──────────────────────────────────────────────────────────────────
  const map4h  = build4hContextMap(b4h);
  const map1h  = build1hContextMap(b1h);
  const allSigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
    .filter(s => s.mechanism === 'M1A' || s.mechanism === 'CIMA');
  console.log(`Señales totales: ${allSigs.length} (M1A=${allSigs.filter(s=>s.mechanism==='M1A').length} CIMA=${allSigs.filter(s=>s.mechanism==='CIMA').length})\n`);

  // ── Procesar ─────────────────────────────────────────────────────────────────
  const records: SigRecord[] = [];

  for (const sig of allSigs) {
    const mech = sig.mechanism as 'M1A' | 'CIMA';
    const dir  = sig.dir as 'SHORT' | 'LONG';

    const peakIdx = ts15mToIdx.get(sig.ts);
    if (peakIdx === undefined) continue;

    const peakCandle = b15m[peakIdx];
    const m1Rsi     = (sig as any).m1Rsi ?? (rsi15mArr[peakIdx] ?? 60);
    const m1High    = dir === 'SHORT' ? ((sig as any).m1Bar?.h ?? peakCandle.h) : ((sig as any).m1Bar?.l ?? peakCandle.l);
    const m1Price   = peakCandle.c;

    const ts4hMs   = Math.floor(sig.ts / (4*3_600_000)) * (4*3_600_000);
    const atr4hIdx = b4h.findIndex(c => c.ts >= ts4hMs);
    const atr      = atr4hIdx >= 0 ? (atrArr[atr4hIdx] ?? 0.020) : 0.020;
    const entryProxy = b15m[peakIdx+1]?.o ?? m1Price;
    const slDistAbs  = entryProxy * atr * 0.20;

    const slotTs1h = Math.floor(sig.ts / MS_1H) * MS_1H;
    const idx1h    = ts1hToIdx.get(slotTs1h) ?? -1;
    const rsi1h    = idx1h >= 0 ? rsi1hArr[idx1h] : 60;
    const rsi1hNorm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;

    // CIMA score filter
    if (mech === 'CIMA') {
      const shape: ShapeType = idx1h >= 20
        ? computeShape1h(rsi1hArr.slice(Math.max(0, idx1h-60), idx1h+1))
        : 'UNDEFINED';
      const rsiS = rsi1hNorm<=40?3:rsi1hNorm<=45?2:rsi1hNorm<=50?1:0;
      const shpS = (shape==='W_BOTTOM'||shape==='FAILURE_SWING')?1
        :(shape==='ASCENDING_VALLEYS'||shape==='V_BOTTOM'||shape==='DESCENDING_PEAKS')?-1:0;
      if (rsiS + shpS < 3) continue;
    }

    const { result: proxyResult } = simulateTrade(sig, b15m);

    const sim = simulateSignal(
      dir, m1Rsi, m1High, m1Price, slDistAbs,
      sig.ts, peakIdx,
      b1m, ts1mToIdx, b15m, rsi15mArr,
    );

    records.push({
      mech, dir, rsi1hNorm, m1Rsi,
      rsi15mAtC1: sim.rsi15mAtC1,
      rsi15mAtC2: sim.rsi15mAtC2,
      firstBreachMinute: sim.firstBreachMinute,
      priceBreached: sim.priceBreached,
      blockBMaxC1: sim.blockBMaxC1,
      blockBMaxC1Bonus: sim.blockBMaxC1Bonus,
      blockBMaxAll: sim.blockBMaxAll,
      blockBMaxAllBonus: sim.blockBMaxAllBonus,
      entryMinByBlockA: sim.entryMinByBlockA,
      entryBreachByBlockA: sim.entryBreachByBlockA,
      rsi1mExtremeMinute: sim.rsi1mExtremeMinute,
      rsi1mExtremeBeforeBreach: sim.rsi1mExtremeBeforeBreach,
      proxyResult,
      proxyWin: proxyResult === 'TP',
    });
  }

  console.log(`Procesadas: ${records.length} señales\n`);

  const m1a  = records.filter(r => r.mech === 'M1A');
  const cima = records.filter(r => r.mech === 'CIMA');

  // ═══════════════════════════════════════════════════════════════════════════
  hdr(`TRIGGER 1M MATRIX — ${SYMBOL} — 2024-08-01 → 2024-10-01`);

  for (const [mechName, recs] of [['M1A', m1a], ['CIMA', cima]] as const) {
    if (!recs.length) continue;
    console.log(`\n${'━'.repeat(106)}`);
    console.log(` [${mechName}]  n=${recs.length}  proxy_WR=${wr(recs.filter(r=>r.proxyWin).length, recs.length)}`);
    console.log(`${'━'.repeat(106)}`);

    // ── 1. PRICE_BREACH — ¿filtra bien? ──────────────────────────────────────
    sub('1. PRICE_BREACH — ¿es un buen filtro?');
    const breach  = recs.filter(r => r.priceBreached);
    const noBreach= recs.filter(r => !r.priceBreached);
    const bTP = breach.filter(r=>r.proxyWin).length;
    const nTP = noBreach.filter(r=>r.proxyWin).length;
    console.log(`  Total:            n=${recs.length.toString().padStart(5)}   WR=${wr(recs.filter(r=>r.proxyWin).length, recs.length).padStart(6)}`);
    console.log(`  Con breach:       n=${breach.length.toString().padStart(5)}  (${pct(breach.length,recs.length).padStart(5)})  WR=${wr(bTP,breach.length).padStart(6)}  ← trade igualmente al open c1`);
    console.log(`  Sin breach:       n=${noBreach.length.toString().padStart(5)}  (${pct(noBreach.length,recs.length).padStart(5)})  WR=${wr(nTP,noBreach.length).padStart(6)}  ← candidatos trigger`);
    console.log(`  Gap WR (sin-con): ${(noBreach.length&&breach.length)?(nTP/noBreach.length*100-bTP/breach.length*100).toFixed(1)+'pp':'  n/a'}`);

    // ── 2. Distribución por minuto del breach ─────────────────────────────────
    sub('2. CUÁNDO ocurre el PRICE_BREACH (minuto de c1)');
    const bMinBuckets = [[1,2],[3,5],[6,10],[11,15],[16,30],[31,99]];
    console.log(`  ${'Minuto breach'.padEnd(16)} ${'n'.padStart(6)} ${'%'.padStart(6)} ${'WR proxy'.padStart(9)}`);
    for (const [lo, hi] of bMinBuckets) {
      const sub_ = breach.filter(r => r.firstBreachMinute>=lo && r.firstBreachMinute<=hi);
      if (!sub_.length) continue;
      console.log(`  ${'min '+lo+'-'+hi.toString().padEnd(13)} ${sub_.length.toString().padStart(6)} ${pct(sub_.length,breach.length).padStart(6)} ${wr(sub_.filter(r=>r.proxyWin).length,sub_.length).padStart(9)}`);
    }
    const neverBreach = recs.filter(r => !r.priceBreached);
    console.log(`  ${'sin breach'.padEnd(16)} ${neverBreach.length.toString().padStart(6)} ${pct(neverBreach.length,recs.length).padStart(6)} ${wr(neverBreach.filter(r=>r.proxyWin).length,neverBreach.length).padStart(9)}`);

    // ── 3. BlockB máximo alcanzado ────────────────────────────────────────────
    sub('3. BLOCKB MÁXIMO alcanzado en ventana completa (0-4 sin bonus, 0-5 con RSI 15m)');
    console.log(`  ${'blockBMax'.padEnd(10)} ${'n (sin bon)'.padStart(12)} ${'WR'.padStart(8)} ${'n (con bon)'.padStart(12)} ${'WR'.padStart(8)} ${'% breach'.padStart(9)}`);
    for (let b = 0; b <= 5; b++) {
      const sb  = recs.filter(r => r.blockBMaxAll      === b);
      const sbb = recs.filter(r => r.blockBMaxAllBonus === b);
      if (!sb.length && !sbb.length) continue;
      const wrS  = wr(sb.filter(r=>r.proxyWin).length, sb.length);
      const wrSB = wr(sbb.filter(r=>r.proxyWin).length, sbb.length);
      const bPct = pct(sb.filter(r=>r.priceBreached).length, sb.length);
      console.log(`  ${'= '+b.toString().padEnd(9)} ${sb.length.toString().padStart(12)} ${wrS.padStart(8)} ${sbb.length.toString().padStart(12)} ${wrSB.padStart(8)} ${bPct.padStart(9)}`);
    }

    // ── 4. Entrada por nivel de blockA — sin breach como gate ─────────────────
    sub('4. ENTRADA por nivel de blockA (total≥5) — independiente del PRICE_BREACH');
    console.log(`  ${'blockA'.padEnd(8)} ${'Entra'.padStart(7)} ${'%'.padStart(6)} ${'WR entrando'.padStart(12)} ${'WR NO entra'.padStart(12)} ${'Entra antes breach'.padStart(20)} ${'Gap WR'.padStart(8)}`);
    for (const bA of BLOCKA_LEVELS) {
      const entered   = recs.filter(r => r.entryMinByBlockA[bA] > 0);
      const notEntered= recs.filter(r => r.entryMinByBlockA[bA] === 0);
      const eWr = wr(entered.filter(r=>r.proxyWin).length, entered.length);
      const nWr = wr(notEntered.filter(r=>r.proxyWin).length, notEntered.length);
      const beforeBr = entered.filter(r => !r.entryBreachByBlockA[bA]).length;
      const gapStr = (entered.length && notEntered.length)
        ? ((entered.filter(r=>r.proxyWin).length/entered.length - notEntered.filter(r=>r.proxyWin).length/notEntered.length)*100).toFixed(1)+'pp'
        : '  n/a';
      console.log(`  ${'bA='+bA.toString().padEnd(7)} ${entered.length.toString().padStart(7)} ${pct(entered.length,recs.length).padStart(6)} ${eWr.padStart(12)} ${nWr.padStart(12)} ${(beforeBr+'/'+entered.length).padStart(20)} ${gapStr.padStart(8)}`);
    }

    // ── 5. RSI 1m extremo ────────────────────────────────────────────────────
    sub('5. RSI 1m EXTREMO (≥68 SHORT / ≤32 LONG) — ¿entrada de precisión?');
    const extreme = recs.filter(r => r.rsi1mExtremeMinute > 0);
    const extBefore = extreme.filter(r => r.rsi1mExtremeBeforeBreach);
    const noExtreme = recs.filter(r => r.rsi1mExtremeMinute === 0);
    console.log(`  Con extremo 1m:          n=${extreme.length.toString().padStart(5)}  WR=${wr(extreme.filter(r=>r.proxyWin).length, extreme.length).padStart(6)}`);
    console.log(`  Extremo ANTES del breach: n=${extBefore.length.toString().padStart(5)}  WR=${wr(extBefore.filter(r=>r.proxyWin).length, extBefore.length).padStart(6)}  ← los útiles`);
    console.log(`  Sin extremo 1m:           n=${noExtreme.length.toString().padStart(5)}  WR=${wr(noExtreme.filter(r=>r.proxyWin).length, noExtreme.length).padStart(6)}`);

    // ── 6. Matriz: breach × blockBMax → WR ───────────────────────────────────
    sub('6. MATRIZ breach × blockBMax → WR (sin bonus)');
    console.log(`  ${''.padEnd(16)} ${'bBMax=0'.padStart(14)} ${'bBMax=1'.padStart(14)} ${'bBMax=2'.padStart(14)} ${'bBMax=3'.padStart(14)} ${'bBMax=4'.padStart(14)}`);
    for (const [label, flag] of [['breach', true], ['no breach', false]] as const) {
      const row = recs.filter(r => r.priceBreached === flag);
      const cells = [0,1,2,3,4].map(b => {
        const sub_ = row.filter(r => r.blockBMaxAll === b);
        return sub_.length ? `${wr(sub_.filter(r=>r.proxyWin).length, sub_.length)} n=${sub_.length}` : '   —';
      });
      console.log(`  ${label.padEnd(16)} ${cells.map(c => c.padStart(14)).join('')}`);
    }

    // ── 7. Comparativa SHORT vs LONG ─────────────────────────────────────────
    sub('7. SHORT vs LONG — diferencias en breach rate y WR');
    for (const d of ['SHORT', 'LONG'] as const) {
      const dr = recs.filter(r => r.dir === d);
      const br = dr.filter(r => r.priceBreached);
      console.log(`  ${d.padEnd(6)}: n=${dr.length.toString().padStart(5)}  proxy_WR=${wr(dr.filter(r=>r.proxyWin).length, dr.length).padStart(6)}  breach=${pct(br.length,dr.length).padStart(6)}  no_breach_WR=${wr(dr.filter(r=>!r.priceBreached&&r.proxyWin).length, dr.filter(r=>!r.priceBreached).length).padStart(6)}`);
    }

    // ── 8. Combinación óptima: sin breach + blockBMax ≥ X ───────────────────
    sub('8. COMBINACIÓN ÓPTIMA — sin breach + blockBMax ≥ X (con y sin RSI 15m bonus)');
    console.log(`  ${'Condición'.padEnd(34)} ${'n'.padStart(6)} ${'%tot'.padStart(7)} ${'WR'.padStart(8)} ${'Gap vs base'.padStart(12)}`);
    const baseWr = recs.filter(r=>r.proxyWin).length / recs.length * 100;
    const combos = [
      { label: 'No breach (base)',            filter: (r: SigRecord) => !r.priceBreached },
      { label: 'No breach + bBMax≥1',         filter: (r: SigRecord) => !r.priceBreached && r.blockBMaxAll >= 1 },
      { label: 'No breach + bBMax≥2',         filter: (r: SigRecord) => !r.priceBreached && r.blockBMaxAll >= 2 },
      { label: 'No breach + bBMax≥3',         filter: (r: SigRecord) => !r.priceBreached && r.blockBMaxAll >= 3 },
      { label: 'No breach + bBMaxBonus≥3',    filter: (r: SigRecord) => !r.priceBreached && r.blockBMaxAllBonus >= 3 },
      { label: 'No breach + extremo1m antes', filter: (r: SigRecord) => !r.priceBreached && r.rsi1mExtremeBeforeBreach },
      { label: 'No breach + bBMax≥2 + ext1m', filter: (r: SigRecord) => !r.priceBreached && r.blockBMaxAll >= 2 && r.rsi1mExtremeBeforeBreach },
    ];
    for (const c of combos) {
      const sub_ = recs.filter(c.filter);
      const wrV  = sub_.length ? sub_.filter(r=>r.proxyWin).length / sub_.length * 100 : NaN;
      const gap  = isNaN(wrV) ? '      n/a' : ((wrV-baseWr).toFixed(1)+'pp').padStart(9);
      console.log(`  ${c.label.padEnd(34)} ${sub_.length.toString().padStart(6)} ${pct(sub_.length,recs.length).padStart(7)} ${(isNaN(wrV)?'  n/a':wrV.toFixed(1)+'%').padStart(8)} ${gap.padStart(12)}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  hdr('CONCLUSIÓN — VARIABLES CLAVE PARA EL TRIGGER');
  console.log(`  Total señales procesadas: ${records.length}`);
  console.log(`  M1A: ${m1a.length} | CIMA: ${cima.length}`);
  console.log(`\n  Variables que predicen resultado:`);
  console.log(`  → priceBreached: ¿el precio superó m1High en c1? (67% vs ~33% en prev test)`);
  console.log(`  → blockBMaxAll: máximo blockB en ventana 3 chains (0-4)`);
  console.log(`  → rsi1mExtremeBeforeBreach: RSI 1m llega a extremo antes del breach`);
  console.log(`  → blockBMaxAllBonus: mismo + RSI 15m fresco`);
  console.log(`\n  Sección 8 muestra la combinación óptima de condiciones de entrada.`);
}

main().catch(console.error);
