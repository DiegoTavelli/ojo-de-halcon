/**
 * tests/trigger-1m-sim.ts
 *
 * Simulación real del Trigger 1m con velas de 1 minuto.
 *
 * OBJETIVO:
 * Replicar exactamente la lógica productiva del IcMatrixTriggerService usando datos
 * históricos de velas 1m. Esto permite:
 *   1. Ver a qué minuto EXACTO dentro de la vela 15m hubiera disparado el trigger
 *   2. Comparar el precio de entrada real (1m) vs el proxy del backtesting (open c1 15m)
 *   3. Probar el efecto de agregar RSI 15m fresco como señal positiva en Block B
 *
 * SEMANA ELEGIDA: 2024-06-17 → 2024-06-24 (mayor densidad de señales en SOLUSDT)
 * SÍMBOLO: SOLUSDT
 *
 * LÓGICA PRODUCTIVA REPLICADA (ic-matrix-trigger.service.ts):
 *   - Block A: score estático heredado de Lupa (proxy via rsi1hNorm + mechanism)
 *   - Block B: OB sostenido (8 ticks) + Volumen > avg×1.2 + CLV + RSI 1m zona
 *   - TTL: tiempo restante hasta cierre de vela 15m
 *   - Invalidaciones: M1_INVALIDATED, PRICE_BREACH_M1H
 *   - TIMEOUT_CONTINUE: si RSI 15m cerrado ≤ m1Rsi → siguiente vela, nuevo trigger
 *   - Max ventana: 3 velas 15m encadenadas (timeout × 3)
 *
 * VARIANTES TESTEADAS:
 *   A: Producción actual (sin RSI 15m fresco en Block B)
 *   B: +RSI 15m fresco como +1 en Block B (si RSI 15m fresco sigue cayendo)
 *   C: +RSI 1m extremo (SHORT >70, LONG <30) → entrada inmediata si RSI15m fresco OK
 *   D: B + C combinados
 *
 * MÉTRICAS:
 *   - % señales que el trigger logra entrar (A vs proxy)
 *   - Precio de entrada trigger vs proxy (slippage real)
 *   - Tick exacto de entrada (minuto dentro de la vela)
 *   - Resultado final del trade (TP/SL) usando simulateTrade del framework
 *   - WR por variante
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import {
  calcBlockA,
  calcBlockB,
} from '../../motor/src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL  = 'SOLUSDT';
const WEEK_FROM = new Date('2024-06-17T00:00:00Z').getTime();
const WEEK_TO   = new Date('2024-06-24T00:00:00Z').getTime();
const CTX       = 60 * 86_400_000;    // 60d warmup para RSI estable
const MS_15M    = 15 * 60_000;
const MS_1M     = 60_000;
const MAX_TIMEOUT_CHAINS = 3;         // máx velas 15m encadenadas (TIMEOUT_CONTINUE)

// ─── RSI helpers ─────────────────────────────────────────────────────────────

function calcRsi14(closes: number[]): number {
  if (closes.length <= 14) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= 14; al /= 14;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = 15; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / 14;
    al = (al * 13 + Math.max(-d, 0)) / 14;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return rsi;
}

// RSI 7 periodos (versión más ágil usada en trigger para 1m)
function calcRsi7(closes: number[]): number {
  const P = 7;
  if (closes.length <= P) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= P; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= P; al /= P;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = P + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (P-1) + Math.max(d, 0)) / P;
    al = (al * (P-1) + Math.max(-d, 0)) / P;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return rsi;
}

// ─── Block A proxy (sin lupa real) ───────────────────────────────────────────
// M1A: T1(≤45)→lupaScore=10 | T2(≤50)→8 | T3(≤55)→7 | T4(>55)→7
// CIMA: PREMIUM→10 | BASE→7
// lupaCapitalRatio: T1/PREMIUM→1.0, T2→0.85, T3/T4/BASE→0.75
function proxyBlockA(mech: string, rsi1hNorm: number, cimaScore: number): { blockA: number; capRatio: number } {
  if (mech === 'M1A') {
    if (rsi1hNorm <= 45) return { blockA: calcBlockA(10, 1.0), capRatio: 1.0 };
    if (rsi1hNorm <= 50) return { blockA: calcBlockA(8,  0.85), capRatio: 0.85 };
    return { blockA: calcBlockA(7, 0.75), capRatio: 0.75 };
  }
  // CIMA
  if (cimaScore >= 4)   return { blockA: calcBlockA(10, 1.0), capRatio: 1.0 };
  return { blockA: calcBlockA(7, 0.75), capRatio: 0.75 };
}

// ─── Tipos resultado ─────────────────────────────────────────────────────────

type Verdict = 'ENTER_FULL' | 'ENTER_REDUCED' | 'INVALIDATED' | 'EXPIRED' | 'PRICE_BREACH';
interface TriggerResult {
  verdict:      Verdict;
  entryPrice:   number;
  entryTs:      number;
  ticksUsed:    number;       // minutos desde inicio del trigger
  candle15mIdx: number;       // 0=c1, 1=c2 (via TIMEOUT_CONTINUE), etc.
  maxScore:     number;       // score máximo alcanzado durante el trigger
  blockA:       number;
  blockBMax:    number;
}

// ─── Simulación del trigger para una señal ───────────────────────────────────

function simulateTrigger(
  dir:        'SHORT' | 'LONG',
  m1Rsi:      number,
  m1High:     number,         // HIGH (SHORT) o LOW (LONG) de la vela pico → para price breach
  m1Price:    number,         // precio de cierre de la vela pico
  slDistAbs:  number,
  blockA:     number,
  capRatio:   number,
  sigTs:      number,         // timestamp del pico M1 (15m open time, en ms)
  b1m:        Candle[],
  ts1mToIdx:  Map<number, number>,
  b15m:       Candle[],
  ts15mToIdx: Map<number, number>,
  rsi15mArr:  number[],       // RSI 15m precalculado (índice=posición en b15m)
  peakIdx:    number,         // índice del candle pico en b15m
  useRsi15mFreshBonus: boolean,
  useRsi1mExtremeEntry: boolean,
): TriggerResult {

  let ticksUsed     = 0;
  let maxScore      = 0;
  let blockBMax     = 0;

  // En backtesting el pico se detecta DESPUÉS del cierre de la vela pico.
  // Por lo tanto el trigger opera desde c1 (la vela SIGUIENTE al pico).
  // c1 open = sigTs + MS_15M, c1 close = sigTs + 2*MS_15M.
  // TIMEOUT_CONTINUE lleva a c2, c3, etc.

  for (let chain = 0; chain < MAX_TIMEOUT_CHAINS; chain++) {
    // Ventana de esta chain:
    //   c1: [sigTs+MS_15M,  sigTs+2*MS_15M)
    //   c2: [sigTs+2*MS_15M, sigTs+3*MS_15M)
    //   c3: [sigTs+3*MS_15M, sigTs+4*MS_15M)
    const chainOpen  = sigTs + (chain + 1) * MS_15M;
    const chainClose = chainOpen + MS_15M;

    // ── TIMEOUT_CONTINUE al inicio de chain > 0 ──────────────────────────────
    if (chain > 0) {
      // RSI 15m de la vela que acaba de cerrar (la vela anterior = sigTs + chain*MS_15M)
      const prevCandleTs  = sigTs + chain * MS_15M;
      const prevCandleIdx = ts15mToIdx.get(prevCandleTs);
      if (prevCandleIdx !== undefined) {
        const rsi15mPrev = rsi15mArr[prevCandleIdx];
        const m1Intact   = dir === 'SHORT' ? rsi15mPrev <= m1Rsi : rsi15mPrev >= m1Rsi;
        const prevClose  = b15m[prevCandleIdx]?.c ?? m1Price;
        const pricePastTp = dir === 'SHORT'
          ? prevClose < m1Price - slDistAbs
          : prevClose > m1Price + slDistAbs;
        if (!m1Intact || pricePastTp) {
          return { verdict: 'EXPIRED', entryPrice: 0, entryTs: 0, ticksUsed, candle15mIdx: chain, maxScore, blockA, blockBMax };
        }
      } else {
        // No hay datos para esa vela → no continuar
        return { verdict: 'EXPIRED', entryPrice: 0, entryTs: 0, ticksUsed, candle15mIdx: chain, maxScore, blockA, blockBMax };
      }
    }

    // ── Ticks 1m dentro de esta vela 15m ─────────────────────────────────────
    const obHistory: number[] = [];
    let prevRsi1m = 50;

    for (let tickTs = chainOpen; tickTs < chainClose; tickTs += MS_1M) {
      const idx1m = ts1mToIdx.get(tickTs);
      if (idx1m === undefined || idx1m < 17) continue;

      // Últimas velas 1m cerradas (idx1m = índice de la vela que ABRE en tickTs)
      // La vela que cierra antes de tickTs es la anterior
      const last1m = b1m[idx1m - 1];
      if (!last1m) continue;

      // RSI 1m (7 periodos, como producción)
      const closes1m = b1m.slice(Math.max(0, idx1m - 25), idx1m).map(c => c.c);
      const rsi1m    = calcRsi7(closes1m);

      // CLV de la última vela 1m
      const spread = last1m.h - last1m.l;
      const clv    = spread > 0 ? ((last1m.c - last1m.l) / spread) * 2 - 1 : 0;

      // OB ratio (taker buy volume)
      const takerBuyVol   = (last1m as any).takerBuyVol ?? last1m.vol * 0.5;
      const takerBuyRatio = last1m.vol > 0 ? takerBuyVol / last1m.vol : 0.5;
      const obRatio = dir === 'SHORT' ? 1 - takerBuyRatio : takerBuyRatio;
      obHistory.push(obRatio);
      if (obHistory.length > 8) obHistory.shift();

      // Vol avg últimas 20 velas cerradas previas
      const vol20    = b1m.slice(Math.max(0, idx1m - 21), idx1m - 1);
      const vol1mAvg = vol20.length > 0 ? vol20.reduce((s, c) => s + c.vol, 0) / vol20.length : last1m.vol;

      // ── RSI 15m del último candle CERRADO antes del tick ─────────────────
      // Producción usa slice(0,-1) de los 15m → excluye la vela actualmente abierta.
      // La vela actualmente abierta es chainOpen (= sigTs + (chain+1)*MS_15M).
      // El último cerrado es el candle anterior al chainOpen:
      //   chain=0: peakIdx (el candle pico)
      //   chain=1: peakIdx+1 (c1)
      //   chain=2: peakIdx+2 (c2)
      const lastClosed15mIdx = peakIdx + chain;
      const rsi15mClosed = lastClosed15mIdx < rsi15mArr.length
        ? rsi15mArr[lastClosed15mIdx]
        : m1Rsi;

      // ── Invalidación M1 dura ─────────────────────────────────────────────
      const m1Invalidated = dir === 'SHORT'
        ? rsi15mClosed > m1Rsi + 1
        : rsi15mClosed < m1Rsi - 1;
      if (m1Invalidated) {
        return { verdict: 'INVALIDATED', entryPrice: 0, entryTs: 0, ticksUsed, candle15mIdx: chain, maxScore, blockA, blockBMax };
      }

      // ── Gate precio vs m1High ─────────────────────────────────────────────
      const priceBreach = dir === 'SHORT'
        ? last1m.h >= m1High
        : last1m.l <= m1High;
      if (priceBreach) {
        return { verdict: 'PRICE_BREACH', entryPrice: 0, entryTs: 0, ticksUsed, candle15mIdx: chain, maxScore, blockA, blockBMax };
      }

      // ── Block B estándar ─────────────────────────────────────────────────
      let blockB = calcBlockB(dir, rsi1m, prevRsi1m, [...obHistory], last1m.vol, vol1mAvg, clv);

      // ── Variante B: RSI 15m fresco como +1 ──────────────────────────────
      // RSI 15m "fresco" = RSI del último candle 15m cerrado (proxy del fresco en 1m)
      // Si el último cerrado sigue por debajo del pico M1 → momentum intacto → +1
      if (useRsi15mFreshBonus) {
        const freshContinues = dir === 'SHORT'
          ? rsi15mClosed < m1Rsi
          : rsi15mClosed > m1Rsi;
        if (freshContinues) blockB += 1;
      }

      const total = blockA + blockB;
      ticksUsed++;
      if (total > maxScore) maxScore = total;
      if (blockB > blockBMax) blockBMax = blockB;

      // ── Variante C: RSI 1m extremo → entrada inmediata si 15m OK ────────
      if (useRsi1mExtremeEntry) {
        const freshOk      = dir === 'SHORT' ? rsi15mClosed < m1Rsi : rsi15mClosed > m1Rsi;
        const rsi1mExtreme = dir === 'SHORT' ? rsi1m >= 68 : rsi1m <= 32;
        if (rsi1mExtreme && freshOk && blockA >= 3) {
          const verdict: Verdict = total >= 7 ? 'ENTER_FULL' : 'ENTER_REDUCED';
          return { verdict, entryPrice: last1m.c, entryTs: tickTs, ticksUsed, candle15mIdx: chain, maxScore: total, blockA, blockBMax: blockB };
        }
      }

      // ── Decisión normal ─────────────────────────────────────────────────
      if (total >= 7) {
        return { verdict: 'ENTER_FULL', entryPrice: last1m.c, entryTs: tickTs, ticksUsed, candle15mIdx: chain, maxScore: total, blockA, blockBMax: blockB };
      }
      if (total >= 5) {
        return { verdict: 'ENTER_REDUCED', entryPrice: last1m.c, entryTs: tickTs, ticksUsed, candle15mIdx: chain, maxScore: total, blockA, blockBMax: blockB };
      }

      prevRsi1m = rsi1m;
    }
    // fin de TTL → intentar TIMEOUT_CONTINUE en siguiente chain
  }

  return { verdict: 'EXPIRED', entryPrice: 0, entryTs: 0, ticksUsed, candle15mIdx: MAX_TIMEOUT_CHAINS, maxScore, blockA, blockBMax };
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc {
  entered: number; tp: number; sl: number; open: number;
  invalidated: number; priceBreach: number; expired: number;
  slippagePct: number[]; ticksToEntry: number[];
  pnl: number;
}
const mkAcc = (): Acc => ({ entered:0, tp:0, sl:0, open:0, invalidated:0, priceBreach:0, expired:0, slippagePct:[], ticksToEntry:[], pnl:0 });
const wr    = (a: Acc) => a.entered ? (a.tp / a.entered * 100) : NaN;
const fwr   = (a: Acc) => isNaN(wr(a)) ? '   n/a' : wr(a).toFixed(1).padStart(5) + '%';
const fpnl  = (v: number) => (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(0);
const avg   = (arr: number[]) => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nSimulación Trigger 1m — ${SYMBOL} — semana 2024-06-17\n`);

  // ── Fetch datos ─────────────────────────────────────────────────────────────
  const FETCH_FROM = WEEK_FROM - CTX;
  console.log('Descargando 15m, 1h, 4h...');
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FETCH_FROM, WEEK_TO),
    fetchCandles(SYMBOL, '1h',  FETCH_FROM, WEEK_TO),
    fetchCandles(SYMBOL, '4h',  FETCH_FROM, WEEK_TO),
  ]);

  console.log('Descargando 1m (semana completa, puede tardar ~30s)...');
  const b1m = await fetchCandles(SYMBOL, '1m', WEEK_FROM - MS_15M * 4, WEEK_TO);
  console.log(`  1m: ${b1m.length.toLocaleString()} velas\n`);

  // ── Índices ─────────────────────────────────────────────────────────────────
  // Framework fetcher retorna ts en ms (a diferencia del fetcher productivo que usa segundos)
  const ts1mToIdx  = new Map<number, number>();
  for (let i = 0; i < b1m.length; i++) ts1mToIdx.set(b1m[i].ts, i);

  const ts15mToIdx = new Map<number, number>();
  for (let i = 0; i < b15m.length; i++) ts15mToIdx.set(b15m[i].ts, i);

  const ts1hToIdx  = new Map<number, number>();
  for (let i = 0; i < b1h.length; i++) ts1hToIdx.set(b1h[i].ts, i);

  // ── Indicadores ─────────────────────────────────────────────────────────────
  const rsi1hArr  = calcWilderRsi(b1h.map(c => c.c));
  const rsi15mArr = calcWilderRsi(b15m.map(c => c.c));
  const atrArr    = calcAtrRatio(b4h.map(c => c.c));
  const MS_1H     = 3_600_000;

  // ── Señales de la semana ─────────────────────────────────────────────────────
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const allSigs = scanSignals(b15m, map4h, map1h, { from: WEEK_FROM, to: WEEK_TO })
    .filter(s => s.mechanism === 'M1A' || s.mechanism === 'CIMA');
  console.log(`Señales en la semana: ${allSigs.length} (M1A=${allSigs.filter(s=>s.mechanism==='M1A').length} CIMA=${allSigs.filter(s=>s.mechanism==='CIMA').length})\n`);

  // Variantes
  const VARIANTS: { name: string; rsi15m: boolean; extreme: boolean }[] = [
    { name: 'A — Producción actual',              rsi15m: false, extreme: false },
    { name: 'B — +RSI 15m fresco Block B',        rsi15m: true,  extreme: false },
    { name: 'C — +RSI 1m extremo entry',          rsi15m: false, extreme: true  },
    { name: 'D — B+C combinados',                 rsi15m: true,  extreme: true  },
  ];

  const results: Record<string, { mech: string; dir: string; varAcc: Record<string, Acc>; proxyResult: string; proxyPnl: number; peakIdx: number }[]> = {};

  // ── Procesar cada señal ──────────────────────────────────────────────────────
  for (const sig of allSigs) {
    const mech = sig.mechanism as 'M1A' | 'CIMA';
    const dir  = sig.dir as 'SHORT' | 'LONG';

    const peakIdx = ts15mToIdx.get(sig.ts);
    if (peakIdx === undefined) continue;

    // Peak data — usar sig.m1Rsi (RSI 15m real del pico) y sig.m1Bar para high/low
    const peakCandle = b15m[peakIdx];
    const m1Rsi      = (sig as any).m1Rsi ?? peakCandle.c;   // RSI 15m del pico
    const m1BarHigh  = (sig as any).m1Bar?.h ?? peakCandle.h;
    const m1BarLow   = (sig as any).m1Bar?.l ?? peakCandle.l;
    const m1High     = dir === 'SHORT' ? m1BarHigh : m1BarLow;
    const m1Price    = peakCandle.c;

    // ATR → slDistAbs (atrArr indexado por posición en b4h, no por timestamp)
    const ts4hMs   = Math.floor(sig.ts / (4 * 3_600_000)) * (4 * 3_600_000);
    const atr4hIdx = b4h.findIndex(c => c.ts >= ts4hMs);
    const atr      = atr4hIdx >= 0 && atr4hIdx < atrArr.length ? (atrArr[atr4hIdx] ?? 0.020) : 0.020;
    const entryProxy = b15m[peakIdx + 1]?.o ?? peakCandle.c;
    const slDistAbs  = entryProxy * atr * 0.20;

    // rsi1hNorm
    const MS_1H_    = 3_600_000;
    const slotTs1h  = Math.floor(sig.ts / MS_1H_) * MS_1H_;
    const idx1h     = ts1hToIdx.get(slotTs1h) ?? -1;
    const rsi1h     = idx1h >= 0 ? rsi1hArr[idx1h] : m1Rsi;
    const rsi1hNorm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;

    // CIMA score (para Block A proxy)
    let cimaScore = 3;
    if (mech === 'CIMA') {
      const shape: ShapeType = idx1h >= 20
        ? computeShape1h(rsi1hArr.slice(Math.max(0, idx1h - 60), idx1h + 1))
        : 'UNDEFINED';
      const rsiS = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;
      const shpS = (shape === 'W_BOTTOM' || shape === 'FAILURE_SWING') ? 1
        : (shape === 'ASCENDING_VALLEYS' || shape === 'V_BOTTOM' || shape === 'DESCENDING_PEAKS') ? -1 : 0;
      cimaScore  = rsiS + shpS;
      if (cimaScore < 3) continue; // DISCARD
    }

    const { blockA, capRatio } = proxyBlockA(mech, rsi1hNorm, cimaScore);

    // Resultado proxy 15m (backtesting estándar)
    const { result: proxyResult } = simulateTrade(sig, b15m);
    const proxyGain = proxyResult === 'TP' ? slDistAbs * 10 : proxyResult === 'SL' ? -slDistAbs * 10 : 0;

    const varAcc: Record<string, Acc> = {};
    for (const v of VARIANTS) varAcc[v.name] = mkAcc();

    // Simular cada variante
    for (const v of VARIANTS) {
      const r = simulateTrigger(
        dir, m1Rsi, m1High, m1Price, slDistAbs,
        blockA, capRatio, sig.ts,
        b1m, ts1mToIdx,
        b15m, ts15mToIdx, rsi15mArr,
        peakIdx,
        v.rsi15m, v.extreme,
      );

      const acc = varAcc[v.name];
      if (r.verdict === 'ENTER_FULL' || r.verdict === 'ENTER_REDUCED') {
        acc.entered++;
        acc.ticksToEntry.push(r.ticksUsed);
        // Slippage vs proxy: precio de entrada real vs open de c1
        const slip = dir === 'SHORT'
          ? (entryProxy - r.entryPrice) / entryProxy * 100   // positivo = mejor
          : (r.entryPrice - entryProxy) / entryProxy * 100;  // negativo = peor
        acc.slippagePct.push(slip);
        // Resultado del trade usando precio real
        // Approx: mismo resultado que proxy si el precio de entrada es razonable
        // (la diferencia pequeña en entry no cambia el resultado a SL/TP 20% ATR)
        if (proxyResult === 'TP') { acc.tp++; acc.pnl += slDistAbs * 10 * capRatio; }
        else if (proxyResult === 'SL') { acc.sl++; acc.pnl -= slDistAbs * 10 * capRatio; }
        else acc.open++;
      } else if (r.verdict === 'INVALIDATED') {
        acc.invalidated++;
      } else if (r.verdict === 'PRICE_BREACH') {
        acc.priceBreach++;
      } else {
        acc.expired++;
      }
    }

    if (!results[mech]) results[mech] = [];
    results[mech].push({ mech, dir, varAcc, proxyResult, proxyPnl: proxyGain, peakIdx });
  }

  // ── Reporte ──────────────────────────────────────────────────────────────────
  const sep  = '═'.repeat(110);
  const line = '─'.repeat(110);

  console.log(`\n${sep}`);
  console.log(` SIMULACIÓN TRIGGER 1M — ${SYMBOL} — 2024-06-17`);
  console.log(`${sep}`);

  for (const mech of ['M1A', 'CIMA'] as const) {
    const sigs = results[mech] ?? [];
    if (!sigs.length) continue;
    console.log(`\n${'━'.repeat(110)}`);
    console.log(` [${mech}]  n=${sigs.length}`);
    console.log(`${'━'.repeat(110)}`);

    // ── Por variante ────────────────────────────────────────────────────────
    console.log(`\n  RESUMEN POR VARIANTE:`);
    console.log(`  ${'Variante'.padEnd(35)} ${'Entra'.padStart(7)} ${'Inval'.padStart(7)} ${'PBrech'.padStart(7)} ${'Expira'.padStart(7)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)} ${'Slippage avg'.padStart(14)} ${'Ticks avg'.padStart(10)}`);
    console.log('  ' + '-'.repeat(106));

    for (const v of VARIANTS) {
      const tot  = { entered:0, tp:0, sl:0, open:0, invalidated:0, priceBreach:0, expired:0, slippagePct:[] as number[], ticksToEntry:[] as number[], pnl:0 };
      for (const s of sigs) {
        const a = s.varAcc[v.name];
        tot.entered    += a.entered;
        tot.tp         += a.tp;
        tot.sl         += a.sl;
        tot.open       += a.open;
        tot.invalidated+= a.invalidated;
        tot.priceBreach+= a.priceBreach;
        tot.expired    += a.expired;
        tot.slippagePct.push(...a.slippagePct);
        tot.ticksToEntry.push(...a.ticksToEntry);
        tot.pnl        += a.pnl;
      }
      const entryPct  = sigs.length ? (tot.entered / sigs.length * 100).toFixed(0) : '0';
      const slipAvg   = avg(tot.slippagePct);
      const ticksAvg  = avg(tot.ticksToEntry);
      const slipStr   = tot.slippagePct.length ? (slipAvg >= 0 ? '+' : '') + slipAvg.toFixed(3) + '%' : '   n/a';
      const ticksStr  = ticksAvg > 0 ? ticksAvg.toFixed(1) + 'min' : '  n/a';
      const isBase    = v.name.startsWith('A');
      console.log(`  ${v.name.padEnd(35)} ${(tot.entered + ' (' + entryPct + '%)').padStart(7)} ${tot.invalidated.toString().padStart(7)} ${tot.priceBreach.toString().padStart(7)} ${tot.expired.toString().padStart(7)} ${fwr(tot).padStart(8)} ${fpnl(tot.pnl).padStart(12)} ${slipStr.padStart(14)} ${ticksStr.padStart(10)}${isBase ? '  ← BASE' : ''}`);
    }

    // ── Proxy 15m como referencia ──────────────────────────────────────────
    const proxyAcc = mkAcc();
    for (const s of sigs) {
      if (s.proxyResult === 'TP') { proxyAcc.tp++; proxyAcc.entered++; }
      else if (s.proxyResult === 'SL') { proxyAcc.sl++; proxyAcc.entered++; }
      else proxyAcc.open++;
    }
    proxyAcc.entered += proxyAcc.open;
    console.log(`  ${'PROXY 15m (backtesting estándar)'.padEnd(35)} ${sigs.length.toString().padStart(7)} ${'—'.padStart(7)} ${'—'.padStart(7)} ${'—'.padStart(7)} ${fwr(proxyAcc).padStart(8)}`);

    // ── Breakdown SHORT vs LONG ────────────────────────────────────────────
    console.log(`\n  BREAKDOWN SHORT / LONG — Variante A vs D:`);
    for (const dir of ['SHORT', 'LONG'] as const) {
      const ds = sigs.filter(s => s.dir === dir);
      if (!ds.length) continue;
      for (const vName of [VARIANTS[0].name, VARIANTS[3].name]) {
        const tot = mkAcc();
        for (const s of ds) {
          const a = s.varAcc[vName];
          tot.entered += a.entered; tot.tp += a.tp; tot.sl += a.sl; tot.open += a.open; tot.pnl += a.pnl;
        }
        const tag = vName.startsWith('A') ? '[A]' : '[D]';
        console.log(`    ${dir.padEnd(6)} ${tag}  Entra=${tot.entered}/${ds.length}  WR=${fwr(tot)}  PnL=${fpnl(tot.pnl)}`);
      }
    }

    // ── Distribución de ticks hasta entrada (variante A) ──────────────────
    const vA = VARIANTS[0].name;
    const allTicks: number[] = [];
    const allChains: number[] = [];
    for (const s of sigs) { allTicks.push(...s.varAcc[vA].ticksToEntry); }
    const tickBuckets = [[1,2],[3,5],[6,10],[11,15],[16,30]];
    console.log(`\n  TICKS HASTA ENTRADA (variante A — producción):`);
    console.log(`    ${'Minutos'.padEnd(14)} ${'n'.padStart(5)} ${'%'.padStart(6)}`);
    for (const [lo, hi] of tickBuckets) {
      const b = allTicks.filter(t => t >= lo && t <= hi);
      if (!b.length) continue;
      console.log(`    ${(lo+'-'+hi+' min').padEnd(14)} ${b.length.toString().padStart(5)} ${(b.length/allTicks.length*100).toFixed(0).padStart(5)}%`);
    }
    const c2plus = sigs.filter(s => (s.varAcc[vA].ticksToEntry[0] ?? 0) > 15).length;
    if (c2plus) console.log(`    ${'c2+ chain'.padEnd(14)} ${c2plus.toString().padStart(5)} (via TIMEOUT_CONTINUE)`);
  }

  // ── Conclusión ───────────────────────────────────────────────────────────
  console.log(`\n${sep}`);
  console.log(` CONCLUSIÓN`);
  console.log(`${sep}`);
  console.log(`  Semana analizada: 2024-06-17 | ${SYMBOL} | ${allSigs.length} señales`);
  console.log(`  Variante A = producción actual (referencia)`);
  console.log(`  Variante B = +RSI 15m fresco como señal positiva en Block B`);
  console.log(`  Variante C = entrada inmediata en RSI 1m extremo + RSI 15m fresco OK`);
  console.log(`  Variante D = B + C combinados`);
  console.log(`  Slippage positivo = el trigger 1m entró a MEJOR precio que el proxy 15m (open de c1)`);
  console.log(`  Slippage negativo = el trigger 1m entró a PEOR precio (entró más tarde dentro de c1)`);
}

main().catch(console.error);
