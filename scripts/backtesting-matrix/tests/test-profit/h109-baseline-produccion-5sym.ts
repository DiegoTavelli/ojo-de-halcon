/**
 * h109 — Baseline honesto de producción — 5 símbolos
 *
 * OBJETIVO: establecer la referencia base real del sistema actual para poder
 * medir el impacto de mejoras futuras (FS 1h como S2, ADX/CI 4h como S1, etc.)
 *
 * DIFERENCIAS CLAVE vs h108:
 *   1. ATR_MULT = 0.20 (producción real del plan deep-popping-hanrahan, no 0.30)
 *   2. RR = 1.0 para AMBOS mecanismos (alineado con producción real, CIMA era 1.5)
 *   3. c0Ok chequeado explícitamente para M1A (bug corregido: h108 lo omitía)
 *   4. 5 símbolos: SOL, ETH, LINK, AVAX, NEAR (mismos que h100-h103)
 *   5. CSV de salida por trade para post-análisis capa por capa
 *
 * GATES (sin cambio vs h108):
 *   PROD:            evaluateM1A(sig) + evaluateCIMA(sig, prevPeak)  ← engine/gates.ts
 *   NO_ANCHOR_VETO:  mismo sin veto anchorFired
 *   c0Ok para M1A:   sig.dir=SHORT → ctx4h.s1=BEAR (nuevo gate, corrige omisión h108)
 *
 * COMBOS (mejores de h107, validados como aditivos sobre Lupa):
 *   CIMA C4: s1_1h=BEAR + ema4hSlope=baja  (ΔEV +0.093 en h107)
 *   M1A  M3: tsiAboveSignal=false + s1_1h=BEAR  (ΔEV +0.080 en h107)
 *
 * CSV DE SALIDA: .cache/h109-baseline-trades.csv
 *   Una fila por trade ejecutado — includes todos los campos de contexto S1+S2+S3
 *   para post-análisis: identificar qué variables discriminan sobre la base real.
 *
 * cd scripts/backtesting-matrix
 * $env:NODE_OPTIONS="--max-old-space-size=4096"
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h109-baseline-produccion-5sym.ts
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import type { Candle as Candle1m }              from '../../framework/indicators/index';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA }            from '../../framework/engine/gates';
import { computeCimaLupa }                      from '../../framework/engine/cima-lupa';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Configuración ────────────────────────────────────────────────────────────

const SYMBOLS   = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];
const FROM      = new Date('2024-06-01').getTime();
const IS_END    = new Date('2025-06-01').getTime();
const TO        = new Date('2026-06-30').getTime();
const CTX       = 90 * 86_400_000;

const ATR_MULT    = 0.20;   // producción real (deep-popping-hanrahan plan)
const RR          = 1.0;    // break-even WR=50% para ambos mecanismos
const LOCK_PCT    = 0.60;
const MAX_BARS_1M = 96 * 15;

const CSV_PATH = path.join(__dirname, '../../.cache/h109-baseline-trades.csv');

// ─── Helper: pico previo RSI 1h para gate CIMA ───────────────────────────────

function findPrevPeakRsi1h(
  b1h:   { ts: number }[],
  rsi1h: number[],
  sigTs: number,
  dir:   'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= sigTs) idx = i;
    else break;
  }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

// ─── Gate CIMA sin veto anchor ────────────────────────────────────────────────

function evaluateCIMA_noAnchorVeto(
  sig:          RawSignal,
  prevPeakRsi1h?: number | null,
): { gate: boolean; score: number } {
  if (sig.cimaSlopeOk === false) return { gate: false, score: 0 };
  const rsi1h  = (sig.ctx1h as any)?.rsi ?? 50;
  const drop   = sig.effectiveDrop ?? 0;
  const lupa   = computeCimaLupa(rsi1h, drop, sig.dir, prevPeakRsi1h);
  return { gate: lupa.score >= 3, score: lupa.score };
}

// ─── Gate M1A sin veto VAV ────────────────────────────────────────────────────

function evaluateM1A_noAnchorVeto(sig: RawSignal): { gate: boolean } {
  const rsi1h  = (sig.ctx1h as any)?.rsi ?? 50;
  const rsi1hN = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  if (sig.obDistPct !== undefined && sig.obDistPct < 0.5) return { gate: false };
  return { gate: true };
}

// ─── Combos S1+S2 ────────────────────────────────────────────────────────────

const C4 = (s: RawSignal): boolean =>
  (s.ctx1h as any).s1 === 'BEAR' && (s.ctx4h as any).ema4hSlope < 0;

const M3 = (s: RawSignal): boolean =>
  (s.ctx1h as any).tsiAboveSignal === false && (s.ctx1h as any).s1 === 'BEAR';

// ─── Simulador 1m con LOCK ────────────────────────────────────────────────────

function simulate1m(
  all1m:      Candle1m[],
  entryTs:    number,
  entryPrice: number,
  dir:        'SHORT' | 'LONG',
  slPct:      number,
  tpPct:      number,
): 'TP' | 'SL' | 'BE' | 'OPEN' {
  const toTs    = entryTs + MAX_BARS_1M * 60_000;
  const slAbs   = entryPrice * slPct / 100;
  const tpAbs   = entryPrice * tpPct / 100;
  const slPrice = dir === 'SHORT' ? entryPrice + slAbs : entryPrice - slAbs;
  const tpPrice = dir === 'SHORT' ? entryPrice - tpAbs : entryPrice + tpAbs;
  const lockPr  = dir === 'SHORT'
    ? entryPrice - tpAbs * LOCK_PCT
    : entryPrice + tpAbs * LOCK_PCT;

  const bars = all1m.filter(b => b.ts >= entryTs && b.ts <= toTs);
  if (!bars.length) return 'OPEN';

  let be = false;
  for (const bar of bars) {
    if (!be) {
      const lockHit = dir === 'SHORT' ? bar.l <= lockPr : bar.h >= lockPr;
      if (lockHit) be = true;
    }
    const slNow = be ? entryPrice : slPrice;
    const tpHit = dir === 'SHORT' ? bar.l <= tpPrice : bar.h >= tpPrice;
    const slHit = dir === 'SHORT' ? bar.h >= slNow   : bar.l <= slNow;
    if (tpHit) return 'TP';
    if (slHit) return be ? 'BE' : 'SL';
  }
  return 'OPEN';
}

// ─── Acumulador ───────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; be: number; }
const newB  = (): Bucket => ({ tp: 0, sl: 0, be: 0 });
const count = (b: Bucket) => b.tp + b.sl + b.be;
const fmtWr = (b: Bucket) => count(b) ? ((b.tp / count(b)) * 100).toFixed(1) + '%' : '-';
const fmtEv = (b: Bucket) =>
  count(b) ? (b.tp / count(b) * RR - b.sl / count(b)).toFixed(3) : '-';

function addResult(b: Bucket, r: 'TP' | 'SL' | 'BE' | 'OPEN') {
  if (r === 'TP') b.tp++;
  else if (r === 'SL') b.sl++;
  else if (r === 'BE') b.be++;
}

interface VariantBuckets { IS: Bucket; OOS: Bucket; }
const newV = (): VariantBuckets => ({ IS: newB(), OOS: newB() });

interface MechResults {
  prod:            VariantBuckets;
  noAnchorVeto:    VariantBuckets;
  comboOnProd:     VariantBuckets;
  comboOnNoAnchor: VariantBuckets;
}
const newMech = (): MechResults => ({
  prod: newV(), noAnchorVeto: newV(),
  comboOnProd: newV(), comboOnNoAnchor: newV(),
});

// ─── CSV ─────────────────────────────────────────────────────────────────────

const CSV_HEADERS = [
  'symbol', 'ts', 'dir', 'mechanism', 'period',
  'gateProd', 'gateNoAnchor',
  'comboC4', 'comboM3',
  'outcome_prod', 'outcome_noAnchor',
  'slPct', 'tpPct', 'entryPrice',
  // S1 (4h)
  's1_4h', 'ema4hSlope', 'macdHist4h', 'rsi4h',
  // S2 (1h)
  's1_1h', 'ciRegime', 'rsi1h', 'rsi1hSlope', 'tsi1h', 'tsiAboveSignal', 'tsa1h', 'ema1hSlope',
  // S3 (15m)
  'score', 'peakCount', 'm1Rsi', 'effectiveDrop', 'anchorFired', 'obDistPct',
].join(',');

const csvRows: string[] = [CSV_HEADERS];

function pushCsvRow(
  sym:        string,
  sig:        RawSignal,
  period:     'IS' | 'OOS',
  gateProd:   boolean,
  gateNoAnch: boolean,
  slPct:      number,
  tpPct:      number,
  entryPrice: number,
  outProd:    string,
  outNoAnch:  string,
) {
  const c4 = C4(sig);
  const m3 = M3(sig);
  const ctx4 = sig.ctx4h as any;
  const ctx1 = sig.ctx1h as any;
  const row = [
    sym, sig.ts, sig.dir, sig.mechanism, period,
    gateProd ? 1 : 0,
    gateNoAnch ? 1 : 0,
    c4 ? 1 : 0,
    m3 ? 1 : 0,
    outProd,
    outNoAnch,
    slPct.toFixed(4), tpPct.toFixed(4), entryPrice.toFixed(6),
    // S1
    ctx4?.s1 ?? '',
    (ctx4?.ema4hSlope ?? 0).toFixed(6),
    (ctx4?.macdHistSlope ?? 0).toFixed(6),
    (ctx4?.rsi ?? 0).toFixed(2),
    // S2
    ctx1?.s1 ?? '',
    ctx1?.ciRegime ?? '',
    (ctx1?.rsi ?? 0).toFixed(2),
    (ctx1?.rsi1hSlope4h ?? 0).toFixed(4),
    (ctx1?.tsi ?? 0).toFixed(4),
    ctx1?.tsiAboveSignal ? 1 : 0,
    (ctx1?.tsa ?? 0).toFixed(4),
    (ctx1?.ema1hSlope ?? 0).toFixed(6),
    // S3
    sig.score ?? 0,
    sig.peakCount ?? 0,
    (sig.m1Rsi ?? 0).toFixed(2),
    (sig.effectiveDrop ?? 0).toFixed(2),
    sig.anchorFired ? 1 : 0,
    (sig.obDistPct ?? 0).toFixed(4),
  ];
  csvRows.push(row.join(','));
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('═'.repeat(80));
  console.log(' h109 — Baseline honesto de producción — 5 símbolos');
  console.log('═'.repeat(80));
  console.log(` IS: 2024-06→2025-06 | OOS: 2025-06→2026-06`);
  console.log(` ATR=${ATR_MULT} | LOCK=${LOCK_PCT*100}%→BE | RR=${RR} (ambos mecanismos)`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(` FIX vs h108: c0Ok explícito para M1A | ATR=0.20 | RR unificado`);
  console.log('');

  const aggregate: Record<'CIMA' | 'M1A', MechResults> = {
    CIMA: newMech(),
    M1A:  newMech(),
  };

  for (const sym of SYMBOLS) {
    console.log(`\n── ${sym} ──`);
    process.stdout.write('  cargando 15m/4h/1h...');

    const bars15m = await fetchCandles(sym, '15m', FROM - CTX, TO);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);
    const rsi1hArr = calcWilderRsi(bars1h.map((b: Candle) => b.c));
    process.stdout.write(' ✓\n');

    process.stdout.write('  precargando 1m...');
    const all1m = await fetch1mWindow(sym, FROM, TO + MAX_BARS_1M * 60_000);
    all1m.sort((a, b) => a.ts - b.ts);
    process.stdout.write(` ✓ (${all1m.length.toLocaleString()} barras)\n`);

    const allSigs = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    process.stdout.write(`  señales: ${allSigs.length}`);

    let nOpen = 0;
    let nExec = 0;

    for (const sig of allSigs) {
      const mech   = sig.mechanism as 'CIMA' | 'M1A';
      const period = sig.ts < IS_END ? 'IS' : 'OOS';

      // ── Gate S1 explícito para M1A (FIX vs h108) ──────────────────────────
      // CIMA ya tiene S1 embebido en cimaStaleS1. M1A no — bug en h108.
      if (mech === 'M1A' && !sig.c0Ok) continue;

      // ── Gates de producción ────────────────────────────────────────────────
      const prevPeak = mech === 'CIMA'
        ? findPrevPeakRsi1h(bars1h, rsi1hArr, sig.ts, sig.dir)
        : null;

      const gateProd   = mech === 'CIMA'
        ? evaluateCIMA(sig, prevPeak).gate
        : evaluateM1A(sig).gate;

      const gateNoAnch = mech === 'CIMA'
        ? evaluateCIMA_noAnchorVeto(sig, prevPeak).gate
        : evaluateM1A_noAnchorVeto(sig).gate;

      if (!gateProd && !gateNoAnch) continue;

      // ── SL / TP ────────────────────────────────────────────────────────────
      const entryBar = bars15m[sig.entryIdx];
      if (!entryBar) { nOpen++; continue; }
      const entryPrice = entryBar.c;

      const prevSlice = bars15m.slice(Math.max(0, sig.entryIdx - 15), sig.entryIdx);
      const trs = prevSlice.map((b, i) => {
        const prev = prevSlice[i - 1];
        return prev
          ? Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c))
          : b.h - b.l;
      });
      const atr = trs.reduce((s, v) => s + v, 0) / (trs.length || 1);

      const m1Price   = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
      const slDistAbs = Math.abs(m1Price - entryPrice) + atr * ATR_MULT;
      const slPct     = Math.max((slDistAbs / entryPrice) * 100, 0.3);
      const tpPct     = slPct * RR;

      // ── Simulación ─────────────────────────────────────────────────────────
      const outProd    = gateProd    ? simulate1m(all1m, entryBar.ts, entryPrice, sig.dir, slPct, tpPct) : 'SKIP';
      const outNoAnch  = gateNoAnch ? simulate1m(all1m, entryBar.ts, entryPrice, sig.dir, slPct, tpPct) : 'SKIP';

      if (outProd   === 'OPEN') { nOpen++; continue; }
      if (outNoAnch === 'OPEN') { nOpen++; continue; }

      nExec++;

      // ── Acumular en aggregate ──────────────────────────────────────────────
      const r = aggregate[mech];

      if (gateProd && outProd !== 'SKIP' && outProd !== 'OPEN') {
        addResult(r.prod[period], outProd as any);
        if (mech === 'CIMA' && C4(sig)) addResult(r.comboOnProd[period], outProd as any);
        if (mech === 'M1A'  && M3(sig)) addResult(r.comboOnProd[period], outProd as any);
      }

      if (gateNoAnch && outNoAnch !== 'SKIP' && outNoAnch !== 'OPEN') {
        addResult(r.noAnchorVeto[period], outNoAnch as any);
        if (mech === 'CIMA' && C4(sig)) addResult(r.comboOnNoAnchor[period], outNoAnch as any);
        if (mech === 'M1A'  && M3(sig)) addResult(r.comboOnNoAnchor[period], outNoAnch as any);
      }

      // ── CSV row ────────────────────────────────────────────────────────────
      if (gateProd || gateNoAnch) {
        pushCsvRow(sym, sig, period, gateProd, gateNoAnch, slPct, tpPct, entryPrice, outProd, outNoAnch);
      }
    }

    process.stdout.write(` → ejecutados: ${nExec} | open: ${nOpen}\n`);
  }

  // ── Tabla de resultados aggregate ─────────────────────────────────────────
  console.log('\n' + '═'.repeat(80));
  console.log(' RESULTADOS CONSOLIDADOS — 5 símbolos');
  console.log('═'.repeat(80));
  console.log(` RR=${RR} | break-even WR=${(1/(1+RR)*100).toFixed(0)}%`);
  console.log('');

  for (const mech of ['CIMA', 'M1A'] as const) {
    const r = aggregate[mech];
    const combo = mech === 'CIMA' ? 'C4 (s1_1h=BEAR+ema4hSlope<0)' : 'M3 (tsiAbove=false+s1_1h=BEAR)';

    const row = (label: string, v: VariantBuckets) => {
      const iN = count(v.IS); const oN = count(v.OOS);
      console.log(
        ` ${label.padEnd(36)}` +
        ` IS  n=${String(iN).padStart(4)} WR=${fmtWr(v.IS).padStart(5)} EV=${fmtEv(v.IS).padStart(6)}` +
        `   OOS n=${String(oN).padStart(4)} WR=${fmtWr(v.OOS).padStart(5)} EV=${fmtEv(v.OOS).padStart(6)}`
      );
    };

    console.log(`══ ${mech} (combo: ${combo})`);
    row('PROD (c0Ok + anchor + gates)', r.prod);
    row(`  +combo sobre PROD`,           r.comboOnProd);
    console.log(` ${'·'.repeat(78)}`);
    row('NO_ANCHOR_VETO',                r.noAnchorVeto);
    row(`  +combo sobre NO_ANCHOR`,      r.comboOnNoAnchor);
    console.log('');
  }

  console.log('─── Guía de interpretación ──────────────────────────────────────────────────');
  console.log(` ATR=${ATR_MULT} = producción real (plan deep-popping-hanrahan)`);
  console.log(` RR=${RR} = break-even WR=50%. EV>0 → operable. EV<0 → necesita filtros.`);
  console.log(' c0Ok en M1A = gate S1 4h explícito (corrige omisión h108)');
  console.log(' ESTA ES LA BASE desde la que se miden mejoras futuras (FS 1h, ADX/CI 4h, etc.)');

  // ── CSV ────────────────────────────────────────────────────────────────────
  fs.mkdirSync(path.dirname(CSV_PATH), { recursive: true });
  fs.writeFileSync(CSV_PATH, csvRows.join('\n'), 'utf8');
  console.log(`\n CSV guardado: ${CSV_PATH} (${csvRows.length - 1} trades)`);
  console.log(' Columnas: symbol, ts, dir, mechanism, period, gateProd, gateNoAnchor,');
  console.log('           comboC4, comboM3, outcome_prod, outcome_noAnchor, slPct, tpPct,');
  console.log('           S1(s1_4h,ema4hSlope,macdHist4h,rsi4h),');
  console.log('           S2(s1_1h,ciRegime,rsi1h,rsi1hSlope,tsi1h,tsiAboveSignal,tsa1h,ema1hSlope),');
  console.log('           S3(score,peakCount,m1Rsi,effectiveDrop,anchorFired,obDistPct)');
})();
