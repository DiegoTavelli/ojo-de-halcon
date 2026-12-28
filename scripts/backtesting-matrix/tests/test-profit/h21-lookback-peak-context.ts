/**
 * tests/test-profit/h21-lookback-peak-context.ts
 *
 * Pregunta central: ¿usar peaks del lookback PREVIO a la señal como contexto
 * para RELAJAR condiciones de entrada en Mec B mejora el resultado?
 *
 * PROBLEMA ACTUAL:
 *   Mec B requiere score≥7 (o ≥5 si rsi1h<55), rsi1h≤55, S1=BEAR.
 *   Si el activo tuvo múltiples peaks en las últimas 40 velas antes del M1,
 *   ese historial de agotamiento se ignora — el sistema exige las mismas condiciones
 *   como si no hubiera contexto previo.
 *
 * HIPÓTESIS:
 *   Peaks previos en el lookback son evidencia de agotamiento repetido.
 *   Con ese contexto, algunas condiciones restrictivas deberían relajarse:
 *
 *   baseline — modelo actual sin cambios
 *   v1       — si peaksExt≥2: bajar score threshold a 5 siempre (no solo rsi1h<55)
 *   v2       — si peaksExt≥2: ampliar rango Mec B a rsiM1∈[52,60) — señales que hoy no entran
 *   v3       — si peaksExt≥3: activar sin requerir rsi1h≤55 (contexto reemplaza ese filtro)
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h21-lookback-peak-context.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, calcAtrRatio, freshGateOk, hourIn4hWindow } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle, ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

const SCANNER_WARMUP    = 40;
const LOOKBACK_EXTENDED = 40;   // ventana de contexto histórico
const PEAK_THRESHOLD    = 55;
const ATR_MULT          = 0.20;
const SL_FLOOR          = 0.5;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

type Variant = 'baseline' | 'v1' | 'v2' | 'v3';
const VARIANTS: Variant[] = ['baseline', 'v1', 'v2', 'v3'];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function countPeaks(rsi15m: number[], upTo: number, lookback: number): number {
  let count = 0;
  const start = Math.max(0, upTo - lookback);
  for (let j = start; j < upTo - 1; j++) {
    const r = rsi15m[j];
    if (isNaN(r) || isNaN(rsi15m[j - 1]) || isNaN(rsi15m[j + 1])) continue;
    if (r >= PEAK_THRESHOLD && r > rsi15m[j - 1] && r > rsi15m[j + 1]) count++;
  }
  return count;
}

interface Signal {
  ts: number;
  dir: 'SHORT';
  m1Idx: number;
  m1Bar: Candle;
  m1Rsi: number;
  ctx4h: any;
  ctx1h: any;
  c0Ok: boolean;
  h3Ok: boolean;
  rsiStrong: boolean;
  fgOk: boolean;
  hInWindow: number;
  peakCount: number;   // estándar 20v
  peaksExt: number;    // extendido 40v
  score: number;
}

function buildSignals(
  bars15m: Candle[],
  map4h: Map<number, any>,
  map1h: Map<number, any>,
  rsi15m: number[],
  scanFrom: number,  // umbral mínimo RSI para detección (52 para v2, 55 resto)
): Signal[] {
  const results: Signal[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    const isM1Short = rNow >= scanFrom && rNow > rPrev && rNow > rNext;
    if (!isM1Short) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const hInWindow = hourIn4hWindow(ts);
    const c0Ok      = ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL';
    const h3Ok      = hInWindow < 3;
    const rsiStrong = rNow >= 65;
    const fgOk      = freshGateOk(ts, map1h, 'SHORT');

    // peakCount standard (20v) para score base
    const peakCount = countPeaks(rsi15m, i, 20);
    const peaksExt  = countPeaks(rsi15m, i, LOOKBACK_EXTENDED);

    let score = 0;
    if (rNow >= 75) score += 3;
    else if (rNow >= 70) score += 2;
    else if (rNow >= 65) score += 1;
    score += Math.min(peakCount, 2);
    if (hInWindow <= 1) score += 1;

    results.push({
      ts, dir: 'SHORT', m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow,
      ctx4h, ctx1h,
      c0Ok, h3Ok, rsiStrong, fgOk, hInWindow,
      peakCount, peaksExt, score,
    });
  }

  return results;
}

// ─── Lógica de activación por variante ────────────────────────────────────────

function activates(sig: Signal, variant: Variant): boolean {
  const { m1Rsi, ctx4h, ctx1h, c0Ok, fgOk, score, peaksExt } = sig;
  const rsi1h  = ctx1h.rsi;
  const isMecA = m1Rsi >= 60;
  const isMecB = m1Rsi >= 55 && m1Rsi < 60;
  const isBelowMecB = m1Rsi >= 52 && m1Rsi < 55;  // zona sub-umbral (solo v2)

  if (!c0Ok || !fgOk) return false;

  // Mec A — igual en todas las variantes
  if (isMecA) {
    const thresh = rsi1h < 55 ? 5 : 7;
    return score >= thresh;
  }

  if (variant === 'baseline') {
    if (!isMecB) return false;
    if (rsi1h > 55) return false;
    if (ctx4h.s1 !== 'BEAR') return false;
    return score >= (rsi1h < 55 ? 5 : 7);
  }

  if (variant === 'v1') {
    // Mec B normal + si peaksExt≥2 → score threshold baja a 5 siempre
    if (!isMecB) return false;
    if (rsi1h > 55) return false;
    if (ctx4h.s1 !== 'BEAR') return false;
    const thresh = peaksExt >= 2 ? 5 : (rsi1h < 55 ? 5 : 7);
    return score >= thresh;
  }

  if (variant === 'v2') {
    // Mec B extendido: si peaksExt≥2 acepta rsiM1 en [52,60)
    const inRange = isMecB || (isBelowMecB && peaksExt >= 2);
    if (!inRange) return false;
    if (rsi1h > 55) return false;
    if (ctx4h.s1 !== 'BEAR') return false;
    const thresh = rsi1h < 55 ? 5 : 7;
    return score >= thresh;
  }

  if (variant === 'v3') {
    // Mec B: si peaksExt≥3 → no requiere rsi1h≤55 (el contexto histórico lo justifica)
    if (!isMecB) return false;
    if (ctx4h.s1 !== 'BEAR') return false;
    if (peaksExt < 3 && rsi1h > 55) return false;  // sin contexto sigue requiriendo rsi1h≤55
    const thresh = rsi1h < 55 ? 5 : 7;
    return score >= thresh;
  }

  return false;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number;
}

const mkB = (): Bucket => ({ n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0, sumPnl: 0 });

function addB(b: Bucket, win: boolean, slPct: number, isOos: boolean) {
  b.n++;
  if (win) b.wins++;
  b.sumPnl += win ? slPct : -slPct;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function stab(b: Bucket)  {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(92));
  console.log(' H21 — Lookback Peak Context: peaks previos relajan condiciones de Mec B');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log(' baseline: modelo actual');
  console.log(' v1: peaksExt≥2 → score threshold 5 siempre (no solo rsi1h<55)');
  console.log(' v2: peaksExt≥2 → amplía rango Mec B a rsiM1∈[52,60)');
  console.log(' v3: peaksExt≥3 → sin requerir rsi1h≤55');
  console.log('═'.repeat(92) + '\n');

  const buckets: Record<Variant, Bucket> = {
    baseline: mkB(), v1: mkB(), v2: mkB(), v3: mkB(),
  };
  const newEntries: Record<Variant, number> = { baseline: 0, v1: 0, v2: 0, v3: 0 };

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const { bb15m }  = buildBar15mIndicators(bars15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Escanear desde 52 para capturar señales sub-umbral que v2 podría usar
    const signals = buildSignals(bars15m, map4h, map1h, rsi15m, 52);

    const counts: Record<Variant, number> = { baseline: 0, v1: 0, v2: 0, v3: 0 };

    for (const sig of signals) {
      const rawSig = {
        ts: sig.ts, dir: sig.dir as 'SHORT', m1Idx: sig.m1Idx,
        m1Bar: sig.m1Bar, m1Rsi: sig.m1Rsi,
        ctx4h: sig.ctx4h, ctx1h: sig.ctx1h,
        c0Ok: sig.c0Ok, h3Ok: sig.h3Ok, rsiStrong: sig.rsiStrong,
        fgOk: sig.fgOk, hInWindow: sig.hInWindow,
        peakCount: sig.peakCount, score: sig.score,
      };

      const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const win   = sim.result === 'TP';
      const slPct = Math.max(sim.slDistPct, SL_FLOOR);
      const isOos = sig.ts >= FROM_OOS;

      const baselineEnters = activates(sig, 'baseline');

      for (const v of VARIANTS) {
        if (!activates(sig, v)) continue;
        addB(buckets[v], win, slPct, isOos);
        counts[v]++;
        if (v !== 'baseline' && !baselineEnters) newEntries[v]++;
      }
    }

    const line = VARIANTS.map(v => `${v}:${counts[v]}`).join('  ');
    console.log(line);
  }

  // ─── TABLA PRINCIPAL ──────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(92));
  console.log(' RESULTADOS POR VARIANTE');
  console.log('═'.repeat(92));
  console.log(
    ' Variante    │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ Nuevas (vs baseline)'
  );
  console.log('─'.repeat(92));

  for (const v of VARIANTS) {
    const b  = buckets[v];
    const ne = v === 'baseline' ? '—' : `+${newEntries[v]}`;
    console.log(
      ` ${v.padEnd(12)}│ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}   │` +
      ` ${evPct(b).toFixed(2).padStart(5)} │ ${ne}`
    );
  }
  console.log('─'.repeat(92));

  // ─── DETALLE SEÑALES NUEVAS ───────────────────────────────────────────────────

  console.log('\n SEÑALES EXTRA habilitadas por contexto lookback (no estaban en baseline):');
  for (const v of VARIANTS) {
    if (v === 'baseline') continue;
    const b  = buckets[v];
    const ne = newEntries[v];
    if (ne === 0) {
      console.log(`   ${v}: sin señales nuevas (solo relajó threshold en señales ya existentes)`);
    } else {
      // WR de las señales nuevas = no podemos separar fácil, solo reportar count
      console.log(`   ${v}: +${ne} señales nuevas habilitadas`);
    }
  }

  console.log('\n INTERPRETACIÓN:');
  console.log('   Si WR se mantiene ≥80% con más N → el contexto lookback agrega valor real.');
  console.log('   Si WR cae → las señales extra o relajadas son ruido.');
  console.log('   Stab ✓ = IS/OOS difieren <5pp (generaliza bien fuera de muestra).');
  console.log('═'.repeat(92) + '\n');
}

run().catch(console.error);
