/**
 * tests/test-profit/h10-post-peak-quality.ts
 *
 * Post-Peak Candle Observer (PPCO) — primera medición de correlación.
 *
 * Pregunta: ¿las velas 15m que cierran DESPUÉS del pico M1 (mientras la ventana
 * sigue activa) tienen estructura bajista que predice el outcome del trade?
 *
 * Métricas capturadas para cada una de las 4 velas post-pico:
 *   - CLV  = (2×close - low - high) / (high - low)   [-1, +1]
 *             -1 = cierre en el low (presión vendedora total)
 *             +1 = cierre en el high (comprador de vuelta)
 *   - RVol = vol_vela / avgVol20 (relativo al promedio)
 *   - dRSI = RSI[M1] - RSI[M1+k]  (cuánto bajó el RSI desde el pico)
 *
 * Features resumen:
 *   - avgClvPost2    : promedio CLV velas 1 y 2 post-pico
 *   - rvol_decay     : RVol[+2] / RVol[+1]  (<1 = volumen decrece = confirma)
 *   - rsiDropPost2   : RSI[M1] - RSI[M1+2]
 *   - clvNegCount    : cuántas de las 4 velas tienen CLV < -0.3  (0-4)
 *   - clvPost1       : CLV de la primera vela post-pico (más inmediata)
 *
 * Tabla de resultados: cada feature dividida en buckets → WR por bucket.
 * Si WR_bucket_bajo < WR_base → PPCO tiene edge predictivo.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h10-post-peak-quality.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import {
  build4hContextMap, build1hContextMap,
} from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, calcAtrRatio,
} from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM       = new Date('2024-06-01T00:00:00Z').getTime();
const TO         = Date.now();
const CTX        = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;
const POST_PEAK_N  = 4;   // velas 15m post-pico a analizar

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const ev  = (b: Bucket) => {
  if (b.n === 0) return '  -  ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

// ─── Post-peak features ───────────────────────────────────────────────────────

interface PostPeakFeatures {
  clvPost1: number;      // CLV vela M1+1
  clvPost2: number;      // CLV vela M1+2
  avgClvPost2: number;   // promedio CLV velas 1 y 2
  rvolPost1: number;     // RVol vela M1+1
  rvolPost2: number;     // RVol vela M1+2
  rvolDecay: number;     // rvolPost2 / rvolPost1 (<1 = volumen decrece)
  rsiDropPost1: number;  // RSI[M1] - RSI[M1+1]
  rsiDropPost2: number;  // RSI[M1] - RSI[M1+2]
  clvNegCount: number;   // cuántas de 4 velas con CLV < -0.3
  allCandlesAvailable: boolean;
}

function calcClv(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  if (range === 0) return 0;
  return (2 * bar.c - bar.l - bar.h) / range;
}

function extractPostPeakFeatures(
  m1Idx: number,
  bars15m: { h: number; l: number; c: number; v: number }[],
  rsi15m: number[],
): PostPeakFeatures | null {
  const maxIdx = bars15m.length - 1;
  // Necesitamos al menos POST_PEAK_N velas después del pico
  if (m1Idx + POST_PEAK_N > maxIdx) return null;

  // Promedio volumen 20 barras previas al pico
  if (m1Idx < 20) return null;
  const vol20 = bars15m.slice(m1Idx - 20, m1Idx).map(b => b.v);
  const avgVol20 = vol20.reduce((a, b) => a + b, 0) / 20;
  if (avgVol20 === 0) return null;

  const m1Rsi = rsi15m[m1Idx];

  const bars = [
    bars15m[m1Idx + 1],
    bars15m[m1Idx + 2],
    bars15m[m1Idx + 3],
    bars15m[m1Idx + 4],
  ];
  const rsis = [
    rsi15m[m1Idx + 1],
    rsi15m[m1Idx + 2],
    rsi15m[m1Idx + 3],
    rsi15m[m1Idx + 4],
  ];

  if (bars.some(b => !b) || rsis.some(r => isNaN(r))) return null;

  const clvs = bars.map(calcClv);
  const rvols = bars.map(b => b.v / avgVol20);

  const clvPost1 = clvs[0];
  const clvPost2 = clvs[1];
  const avgClvPost2 = (clvPost1 + clvPost2) / 2;

  const rvolPost1 = rvols[0];
  const rvolPost2 = rvols[1];
  const rvolDecay = rvolPost1 > 0 ? rvolPost2 / rvolPost1 : 1;

  const rsiDropPost1 = m1Rsi - rsis[0];
  const rsiDropPost2 = m1Rsi - rsis[1];

  // Para SHORT: CLV negativo = bajista = bueno; para simplificar usamos SHORT como referencia
  // (en LONGs el CLV favorable es positivo, pero el universo es mayoritariamente SHORT)
  const clvNegCount = clvs.filter(c => c < -0.3).length;

  return {
    clvPost1, clvPost2, avgClvPost2,
    rvolPost1, rvolPost2, rvolDecay,
    rsiDropPost1, rsiDropPost2,
    clvNegCount,
    allCandlesAvailable: true,
  };
}

// ─── Estructura de datos por trade ────────────────────────────────────────────

interface TradeRecord {
  win: boolean;
  sl: number;
  pp: PostPeakFeatures;
  dir: 'SHORT' | 'LONG';
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H10 — Post-Peak Candle Observer (PPCO)');
  console.log(' Pregunta: ¿la estructura de las velas post-pico predice el outcome?');
  console.log(' Métricas: CLV, RVol relativo, RSI drop (velas M1+1 a M1+4)');
  console.log(' Baseline: Mec A+B con FreshGate + Lupa v3');
  console.log(' Período: 2024-06-01 → hoy');
  console.log('═'.repeat(72) + '\n');

  const trades: TradeRecord[] = [];
  const base = mk();

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? r1h <= 55 : r1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    let symN = 0;
    let symPpN = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const slPct = Math.max(sim.slDistPct, SL_FLOOR);
      const win   = sim.result === 'TP';

      add(base, slPct, win);
      symN++;

      // Extraer features post-pico
      const pp = extractPostPeakFeatures(sig.m1Idx, bars15m, rsi15m);
      if (pp) {
        trades.push({ win, sl: slPct, pp, dir: sig.dir });
        symPpN++;
      }
    }

    console.log(`n=${symN} ppco=${symPpN}`);
  }

  console.log(`\n  Total trades: ${base.n} | Con PPCO: ${trades.length}\n`);

  // ─── Análisis de correlación ──────────────────────────────────────────────

  // Para SHORT: CLV negativo es favorable (cierre en el low = presión vendedora)
  //             RVol decreciente es favorable
  //             RSI drop positivo es favorable
  // El universo es ~95% SHORT así que analizamos sin separar por dirección primero.

  // 1. avgClvPost2 — segmentar en 3 buckets
  const clvLow  = mk(); // avgCLV < -0.3  (bajista limpio)
  const clvMid  = mk(); // -0.3 a +0.1
  const clvHigh = mk(); // > +0.1         (comprador volvió)

  // 2. rvolDecay — <0.8 (volumen cae) vs >0.8
  const rvolFall = mk();
  const rvolRise = mk();

  // 3. rsiDropPost2 — >3pp vs <3pp
  const rsiCont  = mk(); // RSI siguió bajando >3pp
  const rsiStall = mk(); // RSI paró o recuperó

  // 4. clvNegCount — 0-1 vs 2-3 vs 4
  const clvCnt0 = mk();
  const clvCnt2 = mk();
  const clvCnt4 = mk();

  // 5. clvPost1 (primera vela — más inmediata)
  const clv1Neg = mk(); // < -0.3
  const clv1Neu = mk(); // -0.3 a +0.2
  const clv1Pos = mk(); // > +0.2

  // 6. Combinado: CLV bajo + RSI continúa
  const comboGood = mk(); // avgClvPost2 < -0.2 AND rsiDropPost2 > 2
  const comboMid  = mk(); // uno de los dos
  const comboBad  = mk(); // ninguno

  for (const t of trades) {
    const { pp, win, sl } = t;

    // --- avgClvPost2
    if (pp.avgClvPost2 < -0.3)     add(clvLow,  sl, win);
    else if (pp.avgClvPost2 < 0.1)  add(clvMid,  sl, win);
    else                             add(clvHigh, sl, win);

    // --- rvolDecay
    if (pp.rvolDecay < 0.8) add(rvolFall, sl, win);
    else                     add(rvolRise, sl, win);

    // --- rsiDropPost2
    if (pp.rsiDropPost2 > 3)  add(rsiCont,  sl, win);
    else                       add(rsiStall, sl, win);

    // --- clvNegCount
    if (pp.clvNegCount <= 1)      add(clvCnt0, sl, win);
    else if (pp.clvNegCount <= 3) add(clvCnt2, sl, win);
    else                           add(clvCnt4, sl, win);

    // --- clvPost1
    if (pp.clvPost1 < -0.3)      add(clv1Neg, sl, win);
    else if (pp.clvPost1 < 0.2)  add(clv1Neu, sl, win);
    else                          add(clv1Pos, sl, win);

    // --- combo
    const goodClv = pp.avgClvPost2 < -0.2;
    const goodRsi = pp.rsiDropPost2 > 2;
    if (goodClv && goodRsi)        add(comboGood, sl, win);
    else if (goodClv || goodRsi)   add(comboMid,  sl, win);
    else                            add(comboBad,  sl, win);
  }

  // ─── Tablas ────────────────────────────────────────────────────────────────

  function row(label: string, b: Bucket, delta?: number) {
    const d = delta != null ? ` (${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp)` : '';
    console.log(`  ${label.padEnd(28)} ${String(b.n).padStart(5)}   ${wr(b).padStart(6)}   ${ev(b)}${d}`);
  }

  const baseWr = base.n > 0 ? base.wins / base.n * 100 : 0;

  function delta(b: Bucket): number {
    return b.n > 0 ? b.wins / b.n * 100 - baseWr : 0;
  }

  console.log('═'.repeat(72));
  console.log(` BASE: n=${base.n}  WR=${wr(base)}  EV=${ev(base)}`);
  console.log('═'.repeat(72));

  console.log('\n── 1. avgClvPost2 (estructura media velas 1-2 post-pico)\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('CLV < -0.3  (bajista limpio)',  clvLow,  delta(clvLow));
  row('CLV -0.3…+0.1  (neutro)',       clvMid,  delta(clvMid));
  row('CLV > +0.1  (comprador volvió)', clvHigh, delta(clvHigh));

  console.log('\n── 2. clvPost1 (primera vela post-pico)\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('CLV1 < -0.3  (rechazo fuerte)', clv1Neg, delta(clv1Neg));
  row('CLV1 -0.3…+0.2  (neutro)',      clv1Neu, delta(clv1Neu));
  row('CLV1 > +0.2  (comprador)',       clv1Pos, delta(clv1Pos));

  console.log('\n── 3. RSI drop post-2 velas\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('RSI bajó >3pp  (continúa)',     rsiCont,  delta(rsiCont));
  row('RSI paró/recuperó  (≤3pp)',     rsiStall, delta(rsiStall));

  console.log('\n── 4. Volumen post-pico (rvolDecay)\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('RVol decae (<0.8)  (confirma)', rvolFall, delta(rvolFall));
  row('RVol sube/plano (≥0.8)',        rvolRise, delta(rvolRise));

  console.log('\n── 5. clvNegCount (velas con CLV < -0.3 de las 4)\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('0-1 velas bajistas',            clvCnt0, delta(clvCnt0));
  row('2-3 velas bajistas',            clvCnt2, delta(clvCnt2));
  row('4 velas bajistas',              clvCnt4, delta(clvCnt4));

  console.log('\n── 6. COMBO (avgCLV + RSI drop)\n');
  console.log('  Label                          N      WR       EV');
  console.log('  ' + '─'.repeat(58));
  row('Ambos favorables',              comboGood, delta(comboGood));
  row('Uno favorable',                 comboMid,  delta(comboMid));
  row('Ninguno favorable',             comboBad,  delta(comboBad));

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESUMEN EJECUTIVO\n');

  const findings: string[] = [];

  if (clvLow.n > 20 && delta(clvLow) > 2)
    findings.push(`CLV<-0.3: +${delta(clvLow).toFixed(1)}pp WR vs base (n=${clvLow.n})`);
  if (clvHigh.n > 20 && delta(clvHigh) < -2)
    findings.push(`CLV>+0.1: ${delta(clvHigh).toFixed(1)}pp WR (señal de alarma) (n=${clvHigh.n})`);
  if (rsiCont.n > 20 && delta(rsiCont) > 2)
    findings.push(`RSI drop>3pp: +${delta(rsiCont).toFixed(1)}pp WR vs base (n=${rsiCont.n})`);
  if (rvolFall.n > 20 && delta(rvolFall) > 1.5)
    findings.push(`RVol decae: +${delta(rvolFall).toFixed(1)}pp WR vs base (n=${rvolFall.n})`);
  if (comboGood.n > 20 && delta(comboGood) > 3)
    findings.push(`COMBO (CLV+RSI): +${delta(comboGood).toFixed(1)}pp WR (n=${comboGood.n})`);
  if (comboBad.n > 20 && delta(comboBad) < -3)
    findings.push(`COMBO malo: ${delta(comboBad).toFixed(1)}pp WR — candidato a veto (n=${comboBad.n})`);

  if (findings.length === 0) {
    console.log('  Sin correlaciones fuertes (>2pp). Las métricas post-pico no predicen el outcome.');
    console.log('  Conclusión: PPCO no agrega edge como filtro. Mantener como observador pasivo.');
  } else {
    findings.forEach(f => console.log(`  → ${f}`));
    const bestCombo = delta(comboGood);
    if (bestCombo > 3 && comboGood.n > 30) {
      console.log('\n  ✅ PPCO TIENE EDGE — implementar como filtro post-M1:');
      console.log('     Esperar vela M1+1 con avgCLV < -0.2 AND rsiDrop > 2 antes de activar Trigger.');
    } else {
      console.log('\n  ⚠️  CORRELACIÓN DÉBIL — continuar acumulando datos en producción.');
      console.log('     Activar PPCO como observador pasivo. Revisar con 50 trades reales.');
    }
  }

  console.log('\n' + '═'.repeat(72) + '\n');
}

run().catch(console.error);
