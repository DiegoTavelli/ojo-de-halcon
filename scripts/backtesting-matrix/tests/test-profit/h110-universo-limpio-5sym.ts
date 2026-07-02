/**
 * h110 — Universo limpio — Failure Swing sin vetos externos
 *
 * OBJETIVO: entender qué variables realmente discriminan con N suficiente.
 * h109 tenía N=207 OOS para CIMA — insuficiente para cualquier análisis.
 * La causa: múltiples gates vetando señales sin evidencia de que cada uno aporte.
 *
 * FILOSOFÍA: el Failure Swing RSI actúa solo.
 * Gates mínimos (solo lo que define la señal estructuralmente):
 *   ✅ Zona RSI 15m (define M1A vs CIMA — es la señal misma)
 *   ✅ effectiveDrop ≥ 5pp (el drop del failure swing — sin esto no hay señal)
 *   ✅ fgOk (FreshGate — único gate con validación empírica clara de edge)
 *
 * Todo lo demás capturado como VARIABLE en CSV, sin vetar:
 *   📊 c0Ok           — S1 4h alineado (dirección macro)
 *   📊 anchorFired     — acumulación anchor vs VAV single-bar
 *   📊 cimaSlopeOk     — slope RSI 1h (para CIMA)
 *   📊 obGateOk        — orderblock distance > 0.5%
 *   📊 prodGateOk      — ¿habría pasado el gate de producción completo?
 *   📊 + todas las variables S1/S2/S3 de h109
 *
 * PREGUNTA CENTRAL:
 *   ¿Cuáles de estas variables discriminan outcome en OOS con N suficiente?
 *   ¿c0Ok aporta? ¿anchorFired aporta? ¿O son ruido que reduce N sin ganar WR?
 *   → El análisis del CSV responde esto. El script solo simula honestamente.
 *
 * PARÁMETROS: ATR=0.20 | RR=1.0 | LOCK=60%→BE (mismo que h109)
 * SÍMBOLOS: SOL, ETH, LINK, AVAX, NEAR
 * CSV: .cache/h110-universo-limpio-trades.csv
 *
 * cd scripts/backtesting-matrix
 * $env:NODE_OPTIONS="--max-old-space-size=4096"
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h110-universo-limpio-5sym.ts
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

const SYMBOLS     = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];
const FROM        = new Date('2024-06-01').getTime();
const IS_END      = new Date('2025-06-01').getTime();
const TO          = new Date('2026-06-30').getTime();
const CTX         = 90 * 86_400_000;

const ATR_MULT    = 0.20;
const RR          = 1.0;
const LOCK_PCT    = 0.60;
const MAX_BARS_1M = 96 * 15;   // ventana máxima 24h en 1m

const CSV_PATH = path.join(__dirname, '../../.cache/h110-universo-limpio-trades.csv');

// ─── Helper: pico previo RSI 1h (para capturar prevPeakRsi1h como variable) ──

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

// ─── Evaluador de "¿habría pasado producción?" (solo para capturar como var) ─

function wouldPassProd(sig: RawSignal, prevPeak: number | null): boolean {
  try {
    if (sig.mechanism === 'CIMA') {
      return evaluateCIMA(sig, prevPeak).gate;
    } else {
      return sig.c0Ok === true && evaluateM1A(sig).gate;
    }
  } catch { return false; }
}

function wouldPassCimaScore(sig: RawSignal, prevPeak: number | null): number {
  try {
    const rsi1h = (sig.ctx1h as any)?.rsi ?? 50;
    const drop  = sig.effectiveDrop ?? 0;
    const lupa  = computeCimaLupa(rsi1h, drop, sig.dir, prevPeak);
    return lupa.score;
  } catch { return 0; }
}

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
    if (!be && (dir === 'SHORT' ? bar.l <= lockPr : bar.h >= lockPr)) be = true;
    const slNow = be ? entryPrice : slPrice;
    if (dir === 'SHORT' ? bar.l <= tpPrice : bar.h >= tpPrice) return 'TP';
    if (dir === 'SHORT' ? bar.h >= slNow   : bar.l <= slNow)   return be ? 'BE' : 'SL';
  }
  return 'OPEN';
}

// ─── Acumulador inline ────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; be: number; }
const newB  = (): Bucket => ({ tp: 0, sl: 0, be: 0 });
const count = (b: Bucket) => b.tp + b.sl + b.be;
const fmtWr = (b: Bucket) => count(b) ? ((b.tp / count(b)) * 100).toFixed(1) + '%' : '-';
const fmtEv = (b: Bucket) =>
  count(b) ? (b.tp / count(b) * RR - b.sl / count(b)).toFixed(3) : '-';
function addR(b: Bucket, r: string) {
  if (r === 'TP') b.tp++; else if (r === 'SL') b.sl++; else if (r === 'BE') b.be++;
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

const CSV_HEADERS = [
  // Identificadores
  'symbol', 'ts', 'dir', 'mechanism', 'period',
  // Outcome
  'outcome', 'slPct', 'tpPct', 'entryPrice',
  // Gates como variables (0/1) — NO vetan, informan
  'c0Ok',         // S1 4h alineado
  'anchorFired',  // drop acumulado multi-barra (vs VAV single-bar)
  'cimaSlopeOk',  // slope RSI 1h favorable (CIMA)
  'obGateOk',     // orderblock distance > 0.5%
  'fgOk',         // FreshGate (único gate aplicado)
  'prodGateOk',   // ¿habría pasado producción completa? (referencia)
  // Score
  'score_generic',   // computeScore() 0-6 (rsiHeight+peakCount+timing)
  'cimaScore_v3a',   // computeCimaLupa score 0-4 (solo para CIMA)
  // S1 (4h)
  's1_4h', 'ema4hSlope', 'macdHist4h', 'rsi4h', 'ema4hDistPct',
  // S2 (1h)
  's1_1h', 'ciRegime', 'adx1h', 'rsi1h', 'rsi1hSlope',
  'tsi1h', 'tsiSignal', 'tsiAboveSignal', 'tsiSlope',
  'tsa1h', 'tsaSlope', 'ema1hSlope', 'ema1hDistPct',
  // S3 (15m)
  'score', 'peakCount', 'm1Rsi', 'effectiveDrop', 'obDistPct',
  'hInWindow',
].join(',');

const csvRows: string[] = [CSV_HEADERS];

function pushRow(
  sym:        string,
  sig:        RawSignal,
  period:     'IS' | 'OOS',
  outcome:    string,
  slPct:      number,
  tpPct:      number,
  entryPrice: number,
  prodOk:     boolean,
  cimaScore:  number,
) {
  const c4  = sig.ctx4h as any;
  const c1  = sig.ctx1h as any;
  const row = [
    sym, sig.ts, sig.dir, sig.mechanism, period,
    outcome,
    slPct.toFixed(4), tpPct.toFixed(4), entryPrice.toFixed(6),
    // Gates como variables
    sig.c0Ok       ? 1 : 0,
    sig.anchorFired ? 1 : 0,
    sig.cimaSlopeOk !== false ? 1 : 0,
    (sig.obDistPct ?? 0) >= 0.5 ? 1 : 0,
    sig.fgOk       ? 1 : 0,
    prodOk         ? 1 : 0,
    // Scores
    sig.score ?? 0,
    cimaScore,
    // S1
    c4?.s1 ?? '',
    (c4?.ema4hSlope ?? 0).toFixed(6),
    (c4?.macdHistSlope ?? 0).toFixed(6),
    (c4?.rsi ?? 0).toFixed(2),
    (c4?.ema4hDistPct ?? 0).toFixed(4),
    // S2
    c1?.s1 ?? '',
    c1?.ciRegime ?? '',
    (c1?.adx ?? 0).toFixed(2),
    (c1?.rsi ?? 0).toFixed(2),
    (c1?.rsi1hSlope4h ?? 0).toFixed(4),
    (c1?.tsi ?? 0).toFixed(4),
    (c1?.tsiSignal ?? 0).toFixed(4),
    c1?.tsiAboveSignal ? 1 : 0,
    (c1?.tsiSlope ?? 0).toFixed(4),
    (c1?.tsa ?? 0).toFixed(4),
    (c1?.tsaSlope ?? 0).toFixed(4),
    (c1?.ema1hSlope ?? 0).toFixed(6),
    (c1?.ema1hDistPct ?? 0).toFixed(4),
    // S3
    sig.score ?? 0,
    sig.peakCount ?? 0,
    (sig.m1Rsi ?? 0).toFixed(2),
    (sig.effectiveDrop ?? 0).toFixed(2),
    (sig.obDistPct ?? 0).toFixed(4),
    sig.hInWindow ?? 0,
  ];
  csvRows.push(row.join(','));
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('═'.repeat(80));
  console.log(' h110 — Universo limpio — FS actúa solo — 5 símbolos');
  console.log('═'.repeat(80));
  console.log(` IS: 2024-06→2025-06 | OOS: 2025-06→2026-06`);
  console.log(` ATR=${ATR_MULT} | LOCK=${LOCK_PCT*100}%→BE | RR=${RR}`);
  console.log(` Gate activo: CIMA effectiveDrop≥5 | M1A sin gate adicional`);
  console.log(` Variables CSV (no vetan): c0Ok, anchorFired, cimaSlopeOk, OBgate, fgOk`);
  console.log('');

  // Acumuladores para resumen por mecanismo
  const agg: Record<'CIMA' | 'M1A', { all: { IS: Bucket; OOS: Bucket }; withC0: { IS: Bucket; OOS: Bucket }; withAnchor: { IS: Bucket; OOS: Bucket }; withProd: { IS: Bucket; OOS: Bucket } }> = {
    CIMA: { all: { IS: newB(), OOS: newB() }, withC0: { IS: newB(), OOS: newB() }, withAnchor: { IS: newB(), OOS: newB() }, withProd: { IS: newB(), OOS: newB() } },
    M1A:  { all: { IS: newB(), OOS: newB() }, withC0: { IS: newB(), OOS: newB() }, withAnchor: { IS: newB(), OOS: newB() }, withProd: { IS: newB(), OOS: newB() } },
  };

  for (const sym of SYMBOLS) {
    console.log(`\n── ${sym} ──`);
    process.stdout.write('  cargando 15m/4h/1h...');

    const bars15m  = await fetchCandles(sym, '15m', FROM - CTX, TO);
    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO);
    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi1hArr = calcWilderRsi(bars1h.map((b: Candle) => b.c));
    process.stdout.write(' ✓\n');

    process.stdout.write('  precargando 1m...');
    const all1m = await fetch1mWindow(sym, FROM, TO + MAX_BARS_1M * 60_000);
    all1m.sort((a, b) => a.ts - b.ts);
    process.stdout.write(` ✓ (${all1m.length.toLocaleString()} barras)\n`);

    const allSigs = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    process.stdout.write(`  señales: ${allSigs.length}`);

    let nExec = 0;
    let nOpen = 0;
    let nSkip = 0;

    for (const sig of allSigs) {
      // ── Gate mínimo: solo drop CIMA ≥ 5pp (para CIMA) ────────────────────
      // effectiveDrop es CIMA-específico: drop RSI dentro de zona [48,62).
      // Para M1A ese campo es 0/NaN — el scanner ya garantiza RSI≥60+trough+breach.
      // fgOk tampoco se usa como gate: es asimétrico (mata M1A, permisivo con CIMA).
      // Capturamos ambos como VARIABLES en el CSV.
      if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) { nSkip++; continue; }

      // ── SL / TP ──────────────────────────────────────────────────────────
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
      const atr       = trs.reduce((s, v) => s + v, 0) / (trs.length || 1);
      const m1Price   = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
      const slDistAbs = Math.abs(m1Price - entryPrice) + atr * ATR_MULT;
      const slPct     = Math.max((slDistAbs / entryPrice) * 100, 0.3);
      const tpPct     = slPct * RR;

      // ── Simulación ────────────────────────────────────────────────────────
      const outcome = simulate1m(all1m, entryBar.ts, entryPrice, sig.dir, slPct, tpPct);
      if (outcome === 'OPEN') { nOpen++; continue; }

      nExec++;
      const period  = sig.ts < IS_END ? 'IS' : 'OOS';
      const mech    = sig.mechanism as 'CIMA' | 'M1A';
      const prevPk  = findPrevPeakRsi1h(bars1h, rsi1hArr, sig.ts, sig.dir);
      const prodOk  = wouldPassProd(sig, prevPk);
      const cimaScr = mech === 'CIMA' ? wouldPassCimaScore(sig, prevPk) : 0;

      // ── Acumular ─────────────────────────────────────────────────────────
      const r = agg[mech];
      addR(r.all[period], outcome);
      if (sig.c0Ok)       addR(r.withC0[period], outcome);
      if (sig.anchorFired) addR(r.withAnchor[period], outcome);
      if (prodOk)         addR(r.withProd[period], outcome);

      // ── CSV ───────────────────────────────────────────────────────────────
      pushRow(sym, sig, period, outcome, slPct, tpPct, entryPrice, prodOk, cimaScr);
    }

    process.stdout.write(` → ejecutados: ${nExec} | skip: ${nSkip} | open: ${nOpen}\n`);
  }

  // ── Tabla de resultados ────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(80));
  console.log(' RESUMEN — ¿qué aporta cada gate?');
  console.log('═'.repeat(80));
  console.log(` RR=${RR} | break-even WR=50%`);
  console.log(' Leer columna por columna: ¿filtrar con ese gate sube el WR?');
  console.log('');

  for (const mech of ['CIMA', 'M1A'] as const) {
    const r = agg[mech];
    const row = (label: string, IS: Bucket, OOS: Bucket) => {
      console.log(
        ` ${label.padEnd(32)}` +
        ` IS  n=${String(count(IS)).padStart(5)} WR=${fmtWr(IS).padStart(5)} EV=${fmtEv(IS).padStart(6)}` +
        `   OOS n=${String(count(OOS)).padStart(5)} WR=${fmtWr(OOS).padStart(5)} EV=${fmtEv(OOS).padStart(6)}`
      );
    };

    console.log(`══ ${mech}`);
    row('universo (fgOk+drop≥5)',     r.all.IS,     r.all.OOS);
    row('  + c0Ok',                   r.withC0.IS,  r.withC0.OOS);
    row('  + anchorFired',            r.withAnchor.IS, r.withAnchor.OOS);
    row('  + prod completo',          r.withProd.IS, r.withProd.OOS);
    console.log('');
  }

  console.log('─── Interpretación ──────────────────────────────────────────────────────────');
  console.log(' Si "universo" y "+ c0Ok" tienen WR similar → c0Ok no discrimina, reduce N en vano');
  console.log(' Si "+ c0Ok" sube WR → el filtro justifica la reducción de N');
  console.log(' "+ prod completo" = lo que producción ejecuta hoy → referencia contra el universo');
  console.log(' El CSV tiene TODOS los trades para análisis de combinaciones capa por capa');

  // ── Guardar CSV ───────────────────────────────────────────────────────────
  fs.mkdirSync(path.dirname(CSV_PATH), { recursive: true });
  fs.writeFileSync(CSV_PATH, csvRows.join('\n'), 'utf8');
  const nTrades = csvRows.length - 1;
  console.log(`\n CSV: ${CSV_PATH}`);
  console.log(` Trades: ${nTrades.toLocaleString()} | Columnas: ${CSV_HEADERS.split(',').length}`);
})();
