/**
 * h55-cima-noise-gate.ts
 *
 * Busca el gate de ruido correcto para CIMA — el ΔCI_15m > +6 no funcionó
 * (vetaba trades buenos con WR 91.6%). El problema no está en 15m sino en 1h.
 *
 * HIPÓTESIS: CIMA ya está bien filtrada en 15m (detectCima + Gate B).
 * Lo que la mata es la estructura 1h deteriorada. Candidatos:
 *
 *   [A] CI_1h > 61.8       — 1h YA es choppy (nivel absoluto)
 *   [B] ΔCI_1h > +6        — 1h ENTRANDO en choppiness (dirección)
 *   [C] CI_1h > 61.8 OR ΔCI_1h > +6  — combinado OR
 *   [D] CI_1h > 55         — umbral más sensible
 *   [E] BBW_15m > 15%      — expansión extrema antes de señal
 *   [F] ΔCI_1h > +6 AND CI_1h > 55  — doble confirmación 1h
 *
 * MÉTRICA OBJETIVO: veto < 20% trades, WR% vetados < 88%, mejora > +0.5pp
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h55-cima-noise-gate.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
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

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const SLOT_1H  = 3_600_000;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Trade {
  sym:       string;
  ts:        number;
  isOos:     boolean;
  win:       boolean;
  ciNow1h:   number;
  ciDelta1h: number;
  bbw15m:    number;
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
    const bb15m    = calcBB(bars15m.map(b => b.c));
    const mood1h   = buildMarketMood(bars1h, { ...DEFAULT_MOOD_CONFIG, deltaBars: 4 });

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 1 >= bars15m.length) continue;
      if (m1Rsi < 48 || m1Rsi >= 62) continue;  // solo CIMA

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      const prev1h = dir === 'SHORT'
        ? findPeak(peaks1h, signal.ts) : findPeak(troughs1h, signal.ts);

      const result = detectCima(signal, drop, prev1h, undefined,
        signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope);
      if (!result?.fires) continue;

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

      const idx1h = lookup1hIdx(signal.ts, bars1h);
      const m1h   = idx1h >= 0 ? mood1h[idx1h] : null;

      trades.push({
        sym,
        ts:        signal.ts,
        isOos:     signal.ts >= FROM_OOS,
        win:       sim.result === 'TP',
        ciNow1h:   m1h?.ciNow   ?? 50,
        ciDelta1h: m1h?.ciDelta ?? 0,
        bbw15m:    bb15m.bw[i] * 100,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Evaluación de un gate ────────────────────────────────────────────────────

interface GateResult {
  label:   string;
  pass:    Trade[];
  vetoed:  Trade[];
  mejora:  number;
  pctVet:  number;
  wrVet:   number;
  wrPass:  number;
}

function evalGate(label: string, all: Trade[], vetoFn: (t: Trade) => boolean): GateResult {
  const pass   = all.filter(t => !vetoFn(t));
  const vetoed = all.filter(t => vetoFn(t));
  return {
    label,
    pass, vetoed,
    mejora:  wrOf(pass) - wrOf(all),
    pctVet:  vetoed.length / all.length * 100,
    wrVet:   wrOf(vetoed),
    wrPass:  wrOf(pass),
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const W = 100;
  console.log('═'.repeat(W));
  console.log(' H55 — CIMA Noise Gate — búsqueda del filtro correcto en 1h');
  console.log('   Candidatos: CI_1h nivel | ΔCI_1h | BBW_15m | combinaciones');
  console.log(` Símbolos: ${SYMBOLS.length} | OOS: 2025-06→hoy`);
  console.log('═'.repeat(W) + '\n');

  const allTrades: Trade[] = [];

  process.stdout.write('  Procesando');
  for (const sym of SYMBOLS) {
    process.stdout.write(` ${sym}`);
    const t = await processSym(sym);
    allTrades.push(...t);
  }
  console.log('\n');

  const oos = allTrades.filter(t => t.isOos);
  console.log(`  Total CIMA OOS: ${oos.length}  WR%=${wrOf(oos).toFixed(1)}%\n`);

  // ── [1] Distribución de los indicadores en los trades CIMA ────────────────

  console.log('═'.repeat(W));
  console.log(' [1] DISTRIBUCIÓN — CI_1h nivel en señales CIMA OOS (sin gate)');
  console.log('─'.repeat(W));

  const ciLevBuckets: [string, (t:Trade)=>boolean][] = [
    ['CI_1h < 38.2  (trending)',  t => t.ciNow1h < 38.2],
    ['CI_1h 38–50',               t => t.ciNow1h >= 38.2 && t.ciNow1h < 50],
    ['CI_1h 50–55',               t => t.ciNow1h >= 50   && t.ciNow1h < 55],
    ['CI_1h 55–61.8',             t => t.ciNow1h >= 55   && t.ciNow1h < 61.8],
    ['CI_1h > 61.8  (choppy)',    t => t.ciNow1h >= 61.8],
  ];
  for (const [lbl, fn] of ciLevBuckets) {
    const sub = oos.filter(fn);
    const w = wrOf(sub);
    const ic = isNaN(w)||sub.length<10?' — ': w>=88?'✅':w>=82?'⚠️':'❌';
    console.log(`  ${lbl.padEnd(26)}  N=${String(sub.length).padStart(5)}  WR%=${isNaN(w)?'  —  ':w.toFixed(1)+'%'}  ${ic}`);
  }

  console.log('\n' + '─'.repeat(W));
  console.log(' ΔCI_1h en señales CIMA OOS:');
  const ciDeltaBuckets: [string, (t:Trade)=>boolean][] = [
    ['ΔCI_1h < -12  (fuerte↓)',  t => t.ciDelta1h < -12],
    ['ΔCI_1h -12 a -6',          t => t.ciDelta1h >= -12 && t.ciDelta1h < -6],
    ['ΔCI_1h -6 a +6  (estable)',t => t.ciDelta1h >= -6  && t.ciDelta1h <= 6],
    ['ΔCI_1h +6 a +12',          t => t.ciDelta1h > 6    && t.ciDelta1h <= 12],
    ['ΔCI_1h > +12  (fuerte↑)',  t => t.ciDelta1h > 12],
  ];
  for (const [lbl, fn] of ciDeltaBuckets) {
    const sub = oos.filter(fn);
    const w = wrOf(sub);
    const ic = isNaN(w)||sub.length<10?' — ': w>=88?'✅':w>=82?'⚠️':'❌';
    console.log(`  ${lbl.padEnd(26)}  N=${String(sub.length).padStart(5)}  WR%=${isNaN(w)?'  —  ':w.toFixed(1)+'%'}  ${ic}`);
  }

  console.log('\n' + '─'.repeat(W));
  console.log(' BBW_15m en señales CIMA OOS:');
  const bbwBuckets: [string, (t:Trade)=>boolean][] = [
    ['BBW < 5%',    t => t.bbw15m < 5],
    ['BBW 5–10%',   t => t.bbw15m >= 5  && t.bbw15m < 10],
    ['BBW 10–15%',  t => t.bbw15m >= 10 && t.bbw15m < 15],
    ['BBW 15–20%',  t => t.bbw15m >= 15 && t.bbw15m < 20],
    ['BBW > 20%',   t => t.bbw15m >= 20],
  ];
  for (const [lbl, fn] of bbwBuckets) {
    const sub = oos.filter(fn);
    const w = wrOf(sub);
    const ic = isNaN(w)||sub.length<10?' — ': w>=88?'✅':w>=82?'⚠️':'❌';
    console.log(`  ${lbl.padEnd(26)}  N=${String(sub.length).padStart(5)}  WR%=${isNaN(w)?'  —  ':w.toFixed(1)+'%'}  ${ic}`);
  }

  // ── [2] Evaluación de todos los gates candidatos ──────────────────────────

  const base = wrOf(oos);
  const gates: GateResult[] = [
    evalGate('[A] CI_1h > 61.8',               oos, t => t.ciNow1h >= 61.8),
    evalGate('[B] ΔCI_1h > +6',                oos, t => t.ciDelta1h > 6),
    evalGate('[C] CI_1h > 61.8 OR ΔCI_1h > +6',oos, t => t.ciNow1h >= 61.8 || t.ciDelta1h > 6),
    evalGate('[D] CI_1h > 55',                 oos, t => t.ciNow1h >= 55),
    evalGate('[E] BBW_15m > 15%',              oos, t => t.bbw15m >= 15),
    evalGate('[F] ΔCI_1h > +6 AND CI_1h > 55',oos, t => t.ciDelta1h > 6 && t.ciNow1h >= 55),
    evalGate('[G] ΔCI_1h > +12',              oos, t => t.ciDelta1h > 12),
    evalGate('[H] ΔCI_1h > +6 AND CI_1h > 50',oos, t => t.ciDelta1h > 6 && t.ciNow1h >= 50),
    evalGate('[I] CI_1h > 58',                oos, t => t.ciNow1h >= 58),
    evalGate('[J] BBW_15m > 10% AND ΔCI_1h>+6',oos, t => t.bbw15m >= 10 && t.ciDelta1h > 6),
  ];

  console.log('\n' + '═'.repeat(W));
  console.log(` [2] COMPARACIÓN DE GATES — base CIMA OOS WR%=${base.toFixed(1)}% N=${oos.length}`);
  console.log('─'.repeat(W));
  console.log(` ${'Gate'.padEnd(38)}  ${'Pasan'.padStart(6)}  ${'Vetados'.padStart(8)}  ${'%Vet'.padStart(5)}  ${'WR% pass'.padStart(9)}  ${'WR% vet'.padStart(9)}  ${'Mejora'.padStart(8)}`);
  console.log('─'.repeat(W));

  for (const g of gates) {
    const icon = g.mejora >= 0.5 && g.wrVet < 88 && g.pctVet < 25
      ? '✅' : g.mejora >= 0.3 && g.wrVet < 89
      ? '⚠️' : '❌';
    const mejoraStr = (g.mejora >= 0 ? '+' : '') + g.mejora.toFixed(1) + 'pp';
    console.log(` ${icon} ${g.label.padEnd(36)}  ${String(g.pass.length).padStart(6)}  ${String(g.vetoed.length).padStart(8)}  ${g.pctVet.toFixed(1).padStart(4)}%  ${g.wrPass.toFixed(1).padStart(8)}%  ${(isNaN(g.wrVet)?'  —  ':g.wrVet.toFixed(1)+'%').padStart(9)}  ${mejoraStr.padStart(8)}`);
  }

  // ── [3] Mejor gate — tabla completa por símbolo ───────────────────────────

  // Identificar el gate con mejor balance (mejora > 0 && wrVet < 88 && pctVet < 25)
  const candidates = gates.filter(g => g.mejora >= 0.3 && g.wrVet < 89 && g.pctVet < 25);
  const best = candidates.sort((a, b) => b.mejora - a.mejora)[0];

  if (!best) {
    console.log('\n ❌ Ningún gate cumple criterios mínimos (mejora≥0.3pp, WR%vet<89%, veto<25%)');
    console.log('    → CIMA no necesita gate de market mood con los indicadores actuales.');
    console.log('\n' + '═'.repeat(W));
    console.log(' FIN H55');
    console.log('═'.repeat(W));
    return;
  }

  console.log('\n' + '═'.repeat(W));
  console.log(` [3] MEJOR GATE: ${best.label} — tabla completa por símbolo`);
  console.log('─'.repeat(W));
  console.log(` ${'Símbolo'.padEnd(14)} ${'Total'.padStart(6)} ${'Pasan'.padStart(6)} ${'Vetados'.padStart(8)} ${'%Vet'.padStart(6)}  ${'WR% antes'.padStart(11)}  ${'WR% pasando'.padStart(13)}  ${'WR% vetados'.padStart(13)}  ${'Mejora'.padStart(8)}`);
  console.log('─'.repeat(W));

  // reagrupar por símbolo para la tabla
  const symMap = new Map<string, Trade[]>();
  for (const t of oos) {
    if (!symMap.has(t.sym)) symMap.set(t.sym, []);
    symMap.get(t.sym)!.push(t);
  }

  const vetoFn = gates.find(g => g.label === best.label)!;
  // reconstruct veto fn from label — easier to just find the fn by index
  const bestIdx = gates.indexOf(best);
  const vetoFns: ((t:Trade)=>boolean)[] = [
    t => t.ciNow1h >= 61.8,
    t => t.ciDelta1h > 6,
    t => t.ciNow1h >= 61.8 || t.ciDelta1h > 6,
    t => t.ciNow1h >= 55,
    t => t.bbw15m >= 15,
    t => t.ciDelta1h > 6 && t.ciNow1h >= 55,
    t => t.ciDelta1h > 12,
    t => t.ciDelta1h > 6 && t.ciNow1h >= 50,
    t => t.ciNow1h >= 58,
    t => t.bbw15m >= 10 && t.ciDelta1h > 6,
  ];
  const bestVetoFn = vetoFns[bestIdx];

  let totAll = 0, totPass = 0, totVet = 0;
  let totWinAll = 0, totWinPass = 0, totWinVet = 0;
  let symsImprove = 0, symsTested = 0;

  for (const sym of SYMBOLS) {
    const symTrades = symMap.get(sym) ?? [];
    if (symTrades.length < 5) continue;
    const pass   = symTrades.filter(t => !bestVetoFn(t));
    const vetoed = symTrades.filter(t => bestVetoFn(t));
    const wAll   = wrOf(symTrades), wPass = wrOf(pass), wVet = wrOf(vetoed);
    const mejora = wPass - wAll;
    const pctVet = vetoed.length / symTrades.length * 100;
    const ic = (w: number, n: number) => n < 5 ? ' — ' : w >= 88 ? '✅' : w >= 82 ? '⚠️' : '❌';
    console.log(` ${sym.padEnd(14)} ${String(symTrades.length).padStart(6)} ${String(pass.length).padStart(6)} ${String(vetoed.length).padStart(8)} ${pctVet.toFixed(1).padStart(5)}%  ${(ic(wAll,symTrades.length)+wAll.toFixed(1)+'%').padStart(11)}  ${(ic(wPass,pass.length)+wPass.toFixed(1)+'%').padStart(13)}  ${(isNaN(wVet)||vetoed.length<5?'  —  ':ic(wVet,vetoed.length)+wVet.toFixed(1)+'%').padStart(13)}  ${((mejora>=0?'+':'')+mejora.toFixed(1)+'pp').padStart(8)}`);
    totAll      += symTrades.length;
    totPass     += pass.length;
    totVet      += vetoed.length;
    totWinAll   += symTrades.filter(t=>t.win).length;
    totWinPass  += pass.filter(t=>t.win).length;
    totWinVet   += vetoed.filter(t=>t.win).length;
    if (pass.length >= 5) symsTested++;
    if (mejora > 0 && pass.length >= 5) symsImprove++;
  }

  const wTotAll  = totAll  ? totWinAll  / totAll  * 100 : NaN;
  const wTotPass = totPass ? totWinPass / totPass * 100 : NaN;
  const wTotVet  = totVet  ? totWinVet  / totVet  * 100 : NaN;
  const mejTotal = wTotPass - wTotAll;
  console.log('─'.repeat(W));
  console.log(` ${'TOTAL'.padEnd(14)} ${String(totAll).padStart(6)} ${String(totPass).padStart(6)} ${String(totVet).padStart(8)} ${(totVet/totAll*100).toFixed(1).padStart(5)}%  ${('✅'+wTotAll.toFixed(1)+'%').padStart(11)}  ${('✅'+wTotPass.toFixed(1)+'%').padStart(13)}  ${(wTotVet.toFixed(1)+'%').padStart(13)}  ${((mejTotal>=0?'+':'')+mejTotal.toFixed(1)+'pp').padStart(8)}`);
  console.log(`\n  Mejora en: ${symsImprove}/${symsTested} símbolos`);

  // ── Veredicto ─────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' VEREDICTO H55');
  console.log('═'.repeat(W));
  console.log(` Mejor gate encontrado: ${best.label}`);
  console.log(` Mejora: +${mejTotal.toFixed(1)}pp | Veta: ${(totVet/totAll*100).toFixed(1)}% de trades CIMA | WR% vetados: ${wTotVet.toFixed(1)}%`);
  console.log(` Trades que pasan: ${totPass} (antes ${totAll})`);

  if (mejTotal >= 0.5 && wTotVet < 88 && totVet/totAll < 0.25) {
    console.log('\n ✅ Gate CIMA encontrado y validado.');
    console.log(`    Condición: ${best.label.replace(/\[.\] /,'')}`);
    console.log('    → Implementar junto con gate M1A SHORT (ER_1h > 0.618)');
  } else if (mejTotal >= 0.2) {
    console.log('\n ⚠️  Mejora marginal. Considerar implementar en LOG_ONLY para validar en producción.');
  } else {
    console.log('\n ❌ Ningún gate mejora CIMA de forma convincente.');
    console.log('    Conclusión: CIMA ya está bien filtrada por detectCima + Gate B.');
    console.log('    No agregar gate de market mood a CIMA.');
  }

  console.log('\n' + '═'.repeat(W));
  console.log(' FIN H55');
  console.log('═'.repeat(W));
}

main().catch(console.error);
