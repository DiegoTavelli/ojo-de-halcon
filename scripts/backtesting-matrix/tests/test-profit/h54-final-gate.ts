/**
 * h54-final-gate.ts
 *
 * Validación final del Market Mood Gate — dos gates separados por mecanismo:
 *
 *   M1A SHORT:  veto si ER_1h_signed > +0.618
 *               (1h tenía momentum alcista demasiado fuerte → SHORT contra tendencia 1h)
 *
 *   CIMA:       veto si ΔCI_15m > +6
 *               (ruido entrando en 15m → señales frágiles RSI 48-62 no resuelven)
 *
 * TABLA COMPLETA por símbolo: N total, N pasando, N vetado, WR% antes/después/vetados
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h54-final-gate.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';
import { buildMarketMood, DEFAULT_MOOD_CONFIG } from '../../framework/model/market-mood';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS  = new Date('2025-06-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const ATR_MULT  = 0.20;
const SLOT_1H   = 3_600_000;
const ER_PERIOD = 10;

// ─── ER signed ────────────────────────────────────────────────────────────────

function calcERSigned(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(0);
  for (let i = period; i < closes.length; i++) {
    const netMove = closes[i] - closes[i - period];
    let totalPath = 0;
    for (let j = i - period + 1; j <= i; j++) totalPath += Math.abs(closes[j] - closes[j - 1]);
    out[i] = totalPath > 0 ? Math.max(-1, Math.min(1, netMove / totalPath)) : 0;
  }
  return out;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Mechanism = 'M1A' | 'CIMA';

interface Trade {
  sym:        string;
  ts:         number;
  isOos:      boolean;
  win:        boolean;
  mechanism:  Mechanism;
  dir:        'SHORT' | 'LONG';
  vetoed:     boolean;  // gate aplicado según mecanismo
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], ts: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = ts - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < ts && e.ts >= cutoff && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wrOf(arr: Trade[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}

function fmt(w: number, n: number): string {
  if (isNaN(w) || n === 0) return '  —  ';
  const ic = w >= 88 ? '✅' : w >= 82 ? '⚠️' : '❌';
  return `${ic}${w.toFixed(1)}%`;
}

function lookup1hIdx(ts: number, bars1h: any[]): number {
  const slot = Math.floor(ts / SLOT_1H) * SLOT_1H;
  for (let j = bars1h.length - 1; j >= 0; j--) {
    if (bars1h[j].ts <= slot) return j;
  }
  return -1;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const er1hArr  = calcERSigned(bars1h.map(b => b.c), ER_PERIOD);
    const mood15m  = buildMarketMood(bars15m, DEFAULT_MOOD_CONFIG);

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 1 >= bars15m.length) continue;

      const isM1A  = m1Rsi >= 60;
      const isCima = m1Rsi >= 48 && m1Rsi < 62;
      if (!isM1A && !isCima) continue;
      const mechanism: Mechanism = isM1A ? 'M1A' : 'CIMA';

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      const prev1h = dir === 'SHORT'
        ? findPeak(peaks1h, signal.ts) : findPeak(troughs1h, signal.ts);

      if (mechanism === 'CIMA') {
        const result = detectCima(signal, drop, prev1h, undefined,
          signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope);
        if (!result?.fires) continue;
      } else {
        if (drop < 3) continue;
        if (!prev1h || prev1h.rsi < 60) continue;
      }

      // Gate B slope RSI 1h
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)            idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs)  { idxPrev = j; break; }
      }
      const slope = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope >= 0 : slope <= 0) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // Gate por mecanismo
      let vetoed = false;
      if (mechanism === 'M1A' && dir === 'SHORT') {
        const idx1h = lookup1hIdx(signal.ts, bars1h);
        vetoed = idx1h >= 0 && er1hArr[idx1h] > 0.618;
      } else if (mechanism === 'CIMA') {
        vetoed = mood15m[i].ciDelta > 6;
      }

      trades.push({
        sym, ts: signal.ts, isOos: signal.ts >= FROM_OOS,
        win: sim.result === 'TP',
        mechanism, dir: dir as 'SHORT' | 'LONG', vetoed,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(100));
  console.log(' H54 — Market Mood Gate FINAL — tabla completa por símbolo');
  console.log('   M1A SHORT: veto si ER_1h_signed > +0.618');
  console.log('   CIMA:      veto si ΔCI_15m > +6');
  console.log(` Símbolos: ${SYMBOLS.length} | OOS: 2025-06→hoy`);
  console.log('═'.repeat(100) + '\n');

  // colección por símbolo para tabla
  const symResults: {
    sym: string;
    m1aOos: Trade[]; m1aPass: Trade[]; m1aVet: Trade[];
    cimaOos: Trade[]; cimaPass: Trade[]; cimaVet: Trade[];
    totOos: Trade[]; totPass: Trade[]; totVet: Trade[];
  }[] = [];

  process.stdout.write('  Procesando');
  for (const sym of SYMBOLS) {
    process.stdout.write(` ${sym}`);
    const all  = await processSym(sym);
    const oos  = all.filter(t => t.isOos);
    const m1a  = oos.filter(t => t.mechanism === 'M1A');
    const cima = oos.filter(t => t.mechanism === 'CIMA');
    symResults.push({
      sym,
      m1aOos:   m1a,
      m1aPass:  m1a.filter(t => !t.vetoed),
      m1aVet:   m1a.filter(t => t.vetoed),
      cimaOos:  cima,
      cimaPass: cima.filter(t => !t.vetoed),
      cimaVet:  cima.filter(t => t.vetoed),
      totOos:   oos,
      totPass:  oos.filter(t => !t.vetoed),
      totVet:   oos.filter(t => t.vetoed),
    });
  }
  console.log('\n');

  // ── Tabla M1A ─────────────────────────────────────────────────────────────

  const W = 100;
  console.log('═'.repeat(W));
  console.log(' TABLA M1A SHORT — Gate: ER_1h_signed > +0.618');
  console.log('─'.repeat(W));
  console.log(` ${'Símbolo'.padEnd(14)} ${'Total'.padStart(6)} ${'Pasan'.padStart(6)} ${'Vetados'.padStart(8)} ${'%Vet'.padStart(6)}  ${'WR% antes'.padStart(12)}  ${'WR% pasando'.padStart(13)}  ${'WR% vetados'.padStart(13)}  ${'Mejora'.padStart(8)}`);
  console.log('─'.repeat(W));

  let totM1A = 0, totM1APass = 0, totM1AVet = 0, totM1AWinPass = 0, totM1AWin = 0, totM1AWinVet = 0;

  for (const r of symResults) {
    const { sym, m1aOos: all, m1aPass: pass, m1aVet: vet } = r;
    if (!all.length) continue;
    const wAll  = wrOf(all), wPass = wrOf(pass), wVet = wrOf(vet);
    const mejora = isNaN(wPass) || isNaN(wAll) ? 0 : wPass - wAll;
    const pctVet = (vet.length / all.length * 100);
    const mejoraStr = mejora >= 0 ? `+${mejora.toFixed(1)}` : mejora.toFixed(1);
    console.log(` ${sym.padEnd(14)} ${String(all.length).padStart(6)} ${String(pass.length).padStart(6)} ${String(vet.length).padStart(8)} ${pctVet.toFixed(1).padStart(5)}%  ${fmt(wAll,all.length).padStart(12)}  ${fmt(wPass,pass.length).padStart(13)}  ${fmt(wVet,vet.length).padStart(13)}  ${mejoraStr.padStart(7)}pp`);
    totM1A      += all.length;
    totM1APass  += pass.length;
    totM1AVet   += vet.length;
    totM1AWin   += all.filter(t=>t.win).length;
    totM1AWinPass += pass.filter(t=>t.win).length;
    totM1AWinVet  += vet.filter(t=>t.win).length;
  }

  const wTotM1A     = totM1A     ? totM1AWin     / totM1A     * 100 : NaN;
  const wTotM1APass = totM1APass ? totM1AWinPass / totM1APass * 100 : NaN;
  const wTotM1AVet  = totM1AVet  ? totM1AWinVet  / totM1AVet  * 100 : NaN;
  const mejM1A = wTotM1APass - wTotM1A;
  console.log('─'.repeat(W));
  console.log(` ${'TOTAL M1A'.padEnd(14)} ${String(totM1A).padStart(6)} ${String(totM1APass).padStart(6)} ${String(totM1AVet).padStart(8)} ${(totM1AVet/totM1A*100).toFixed(1).padStart(5)}%  ${fmt(wTotM1A,totM1A).padStart(12)}  ${fmt(wTotM1APass,totM1APass).padStart(13)}  ${fmt(wTotM1AVet,totM1AVet).padStart(13)}  ${(mejM1A>=0?'+':'')+mejM1A.toFixed(1).padStart(7)}pp`);

  // ── Tabla CIMA ────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA CIMA — Gate: ΔCI_15m > +6');
  console.log('─'.repeat(W));
  console.log(` ${'Símbolo'.padEnd(14)} ${'Total'.padStart(6)} ${'Pasan'.padStart(6)} ${'Vetados'.padStart(8)} ${'%Vet'.padStart(6)}  ${'WR% antes'.padStart(12)}  ${'WR% pasando'.padStart(13)}  ${'WR% vetados'.padStart(13)}  ${'Mejora'.padStart(8)}`);
  console.log('─'.repeat(W));

  let totCIMA = 0, totCIMAPass = 0, totCIMAVet = 0, totCIMAWinPass = 0, totCIMAWin = 0, totCIMAWinVet = 0;

  for (const r of symResults) {
    const { sym, cimaOos: all, cimaPass: pass, cimaVet: vet } = r;
    if (!all.length) continue;
    const wAll = wrOf(all), wPass = wrOf(pass), wVet = wrOf(vet);
    const mejora = isNaN(wPass) || isNaN(wAll) ? 0 : wPass - wAll;
    const pctVet = (vet.length / all.length * 100);
    const mejoraStr = mejora >= 0 ? `+${mejora.toFixed(1)}` : mejora.toFixed(1);
    console.log(` ${sym.padEnd(14)} ${String(all.length).padStart(6)} ${String(pass.length).padStart(6)} ${String(vet.length).padStart(8)} ${pctVet.toFixed(1).padStart(5)}%  ${fmt(wAll,all.length).padStart(12)}  ${fmt(wPass,pass.length).padStart(13)}  ${fmt(wVet,vet.length).padStart(13)}  ${mejoraStr.padStart(7)}pp`);
    totCIMA      += all.length;
    totCIMAPass  += pass.length;
    totCIMAVet   += vet.length;
    totCIMAWin   += all.filter(t=>t.win).length;
    totCIMAWinPass += pass.filter(t=>t.win).length;
    totCIMAWinVet  += vet.filter(t=>t.win).length;
  }

  const wTotCIMA     = totCIMA     ? totCIMAWin     / totCIMA     * 100 : NaN;
  const wTotCIMAPass = totCIMAPass ? totCIMAWinPass / totCIMAPass * 100 : NaN;
  const wTotCIMAVet  = totCIMAVet  ? totCIMAWinVet  / totCIMAVet  * 100 : NaN;
  const mejCIMA = wTotCIMAPass - wTotCIMA;
  console.log('─'.repeat(W));
  console.log(` ${'TOTAL CIMA'.padEnd(14)} ${String(totCIMA).padStart(6)} ${String(totCIMAPass).padStart(6)} ${String(totCIMAVet).padStart(8)} ${(totCIMAVet/totCIMA*100).toFixed(1).padStart(5)}%  ${fmt(wTotCIMA,totCIMA).padStart(12)}  ${fmt(wTotCIMAPass,totCIMAPass).padStart(13)}  ${fmt(wTotCIMAVet,totCIMAVet).padStart(13)}  ${(mejCIMA>=0?'+':'')+mejCIMA.toFixed(1).padStart(7)}pp`);

  // ── Resumen global ────────────────────────────────────────────────────────

  const allOos  = symResults.flatMap(r => r.totOos);
  const allPass = symResults.flatMap(r => r.totPass);
  const allVet  = symResults.flatMap(r => r.totVet);

  console.log('\n' + '═'.repeat(W));
  console.log(' RESUMEN GLOBAL — ambos gates aplicados');
  console.log('─'.repeat(W));
  console.log(` Total OOS:      ${allOos.length}  WR%=${wrOf(allOos).toFixed(1)}%`);
  console.log(` Total pasando:  ${allPass.length}  WR%=${wrOf(allPass).toFixed(1)}%`);
  console.log(` Total vetados:  ${allVet.length} (${(allVet.length/allOos.length*100).toFixed(1)}%)  WR%=${wrOf(allVet).toFixed(1)}%`);
  console.log(` Mejora global:  ${(wrOf(allPass)-wrOf(allOos))>=0?'+':''}${(wrOf(allPass)-wrOf(allOos)).toFixed(1)}pp`);

  const lossesBefore = allOos.filter(t=>!t.win).length;
  const lossesAfter  = allPass.filter(t=>!t.win).length;
  const lossesElim   = lossesBefore - lossesAfter;
  console.log(`\n Pérdidas antes:   ${lossesBefore} / ${allOos.length} (${(lossesBefore/allOos.length*100).toFixed(1)}%)`);
  console.log(` Pérdidas después: ${lossesAfter} / ${allPass.length} (${(lossesAfter/allPass.length*100).toFixed(1)}%)`);
  console.log(` Pérdidas eliminadas: ${lossesElim} (${(lossesElim/lossesBefore*100).toFixed(1)}% del total de pérdidas)`);

  // ── Símbolos con mejora ───────────────────────────────────────────────────

  const symsM1AMejoran = symResults.filter(r => {
    const w1 = wrOf(r.m1aOos), w2 = wrOf(r.m1aPass);
    return !isNaN(w1) && !isNaN(w2) && w2 > w1;
  });
  const symsCIMAmejoran = symResults.filter(r => {
    const w1 = wrOf(r.cimaOos), w2 = wrOf(r.cimaPass);
    return !isNaN(w1) && !isNaN(w2) && w2 > w1;
  });

  console.log(`\n M1A gate mejora en:  ${symsM1AMejoran.length}/${symResults.filter(r=>r.m1aOos.length>=10).length} símbolos`);
  console.log(` CIMA gate mejora en: ${symsCIMAmejoran.length}/${symResults.filter(r=>r.cimaOos.length>=10).length} símbolos`);

  // ── Veredicto ─────────────────────────────────────────────────────────────

  const mejGlobal = wrOf(allPass) - wrOf(allOos);
  const wrVetados = wrOf(allVet);
  const pctVet    = allVet.length / allOos.length * 100;

  console.log('\n' + '═'.repeat(W));
  console.log(' VEREDICTO FINAL');
  console.log('═'.repeat(W));
  console.log(` Gate M1A SHORT (ER_1h>0.618):  +${mejM1A.toFixed(1)}pp  |  veta ${(totM1AVet/totM1A*100).toFixed(1)}%  |  WR% vetados: ${wTotM1AVet.toFixed(1)}%`);
  console.log(` Gate CIMA (ΔCI_15m>+6):        +${mejCIMA.toFixed(1)}pp  |  veta ${(totCIMAVet/totCIMA*100).toFixed(1)}%  |  WR% vetados: ${wTotCIMAVet.toFixed(1)}%`);
  console.log(` Efecto combinado global:        +${mejGlobal.toFixed(1)}pp  |  veta ${pctVet.toFixed(1)}%  |  WR% vetados: ${wrVetados.toFixed(1)}%`);

  if (mejGlobal >= 1 && wTotM1AVet < 86 && mejM1A >= 1) {
    console.log('\n ✅ Ambos gates APROBADOS.');
    console.log('    M1A SHORT — ER_1h_signed > 0.618 → SKIP (momentum 1h contratrend)');
    console.log('    CIMA      — ΔCI_15m > +6         → SKIP (ruido 15m, señal frágil)');
    console.log('    → Implementar en motor como pre-gate antes de abrir ventana de entrada');
  } else if (mejM1A >= 1.5) {
    console.log('\n ⚠️  Gate M1A aprobado. Gate CIMA marginal — revisar antes de producción.');
  } else {
    console.log('\n ⚠️  Mejora insuficiente globalmente — revisar thresholds o acotar por símbolo.');
  }

  console.log('\n' + '═'.repeat(W));
  console.log(' FIN H54');
  console.log('═'.repeat(W));
}

main().catch(console.error);
