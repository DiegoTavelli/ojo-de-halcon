/**
 * tests/ic-matrix-threshold-heredado.ts
 *
 * Hipótesis: cuando el RSI 1h muestra lower highs (distribución estructural),
 * el sistema puede aceptar picos RSI 15m por debajo de 60 y seguir siendo rentable.
 *
 * Insight clave: RSI 1h = Wilder calculado sobre cada 4ta vela 15m.
 * No necesitamos datos 1h separados — los computamos exactos desde los 15m.
 *
 * Lógica:
 *   1. Calcular RSI 1h exacto desde bars15m (every 4th bar = cierre de hora)
 *   2. Para cada señal 15m válida (c0+fg+score≥7), verificar contexto 1h:
 *      ¿El último pico RSI 1h fue un lower high? ¿RSI 1h actual < 50?
 *   3. Si SÍ → "contexto 1h bajista heredado" → testear si el pico 15m
 *      hubiera podido entrar con threshold reducido (barrido 45/49/52/55/58)
 *   4. Si NO → threshold normal 60 (baseline actual)
 *
 * Output:
 *   - Baseline: WR actual (threshold=60, sin importar contexto 1h)
 *   - Por threshold reducido: ¿cuántas señales extra? ¿WR?
 *   - Comparativa: ¿vale la pena bajar el threshold cuando el contexto 1h valida?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

const THRESHOLDS = [45, 49, 52, 55, 58, 60];

interface Bkt { n: number; wins: number; }
const mk = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, w: boolean) => { b.n++; if (w) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '       0       —        —';
  const p   = b.wins / b.n;
  const ci  = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref?.n
    ? '  Δ='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const dn = ref ? '  ΔN='+(b.n>=ref.n?'+':'')+(b.n-ref.n) : '';
  return `N=${String(b.n).padStart(5)}  WR=${(p*100).toFixed(1)}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${dn}`;
}

const isLow1h = (rsi1h: number, dir: 'SHORT'|'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

/**
 * Calcula RSI 1h exacto desde bars15m muestreando cada 4ta vela.
 * Devuelve array paralelo a bars15m donde solo las posiciones múltiplo de 4
 * tienen valor (las demás son NaN) — representa el RSI al cierre de cada hora.
 */
function calc1hRsiFrom15m(closes15m: number[]): number[] {
  // Extraer cierres de 1h (cada 4ta vela 15m)
  const closes1h: number[] = [];
  const idx1h: number[] = [];   // índice en bars15m de cada cierre 1h
  for (let i = 3; i < closes15m.length; i += 4) {
    closes1h.push(closes15m[i]);
    idx1h.push(i);
  }

  const rsi1h = calcWilderRsi(closes1h);

  // Mapear de vuelta al array de 15m
  const out = new Array(closes15m.length).fill(NaN);
  for (let k = 0; k < idx1h.length; k++) {
    out[idx1h[k]] = rsi1h[k];
  }
  return out;
}

/**
 * Detecta si el último pico RSI 1h antes del índice dado es un lower high.
 * Un "pico" = máximo local en la secuencia de RSI 1h (solo posiciones con valor).
 * Retorna: { lowerHigh, lastPeakRsi, prevPeakRsi, rsi1hNow }
 */
function get1hContext(
  rsi1hArr: number[],   // array paralelo a bars15m, NaN excepto en cierres 1h
  m1Idx: number,        // índice del pico 15m actual
  dir: 'SHORT'|'LONG',
): {
  lowerHigh: boolean;
  rsi1hNow: number;
  lastPeakRsi: number;
  prevPeakRsi: number;
} {
  // Recopilar los últimos valores RSI 1h conocidos antes del pico
  const known: Array<{ idx: number; rsi: number }> = [];
  for (let i = 0; i <= m1Idx; i++) {
    if (!isNaN(rsi1hArr[i])) known.push({ idx: i, rsi: rsi1hArr[i] });
  }

  if (known.length < 3) {
    return { lowerHigh: false, rsi1hNow: NaN, lastPeakRsi: NaN, prevPeakRsi: NaN };
  }

  const rsi1hNow = known[known.length - 1].rsi;

  // Detectar picos en la secuencia 1h (máximos locales)
  const peaks: number[] = [];
  for (let k = 1; k < known.length - 1; k++) {
    const r = known[k].rsi;
    const isPeak = dir === 'SHORT'
      ? r >= 55 && r > known[k-1].rsi && r > known[k+1].rsi
      : r <= 45 && r < known[k-1].rsi && r < known[k+1].rsi;
    if (isPeak) peaks.push(r);
  }

  if (peaks.length < 2) {
    return { lowerHigh: false, rsi1hNow, lastPeakRsi: NaN, prevPeakRsi: NaN };
  }

  const lastPeakRsi = peaks[peaks.length - 1];
  const prevPeakRsi = peaks[peaks.length - 2];

  // Lower high SHORT: pico más reciente < pico anterior (cada rebote es más débil)
  const lowerHigh = dir === 'SHORT'
    ? lastPeakRsi < prevPeakRsi
    : lastPeakRsi > prevPeakRsi;

  return { lowerHigh, rsi1hNow, lastPeakRsi, prevPeakRsi };
}

async function main(): Promise<void> {
  // Baseline: señales actuales con threshold=60, sin contexto 1h
  const baseline = mk();

  // Con contexto 1h activo (lower high + RSI<50): señales que hoy se pierden
  // porque el pico 15m no llegó a 60 pero con threshold reducido sí entrarían
  const withCtx: Record<number, Bkt> = {};
  for (const t of THRESHOLDS) withCtx[t] = mk();

  // Sin contexto 1h: señales normales que NO tienen lower high
  // (para ver que no degradamos cuando el contexto no aplica)
  const noCtx: Record<number, Bkt> = {};
  for (const t of THRESHOLDS) noCtx[t] = mk();

  // Contador de cuántas señales tienen contexto 1h activo
  let totalWithCtx = 0;
  let totalNoCtx   = 0;

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // RSI 1h exacto computado desde los 15m (el insight clave)
    const rsi1hFrom15m = calc1hRsiFrom15m(closes15m);

    // Señales 15m base (threshold=60)
    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nCtx = 0, nNoCtx = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.fgOk) continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const low = isLow1h(sig.ctx1h.rsi, sig.dir);
      const threshold = low ? 5 : 7;
      if (features.lupaScoreV3 < threshold) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win = sim.result === 'TP';
      add(baseline, win);

      // Verificar contexto 1h (lower high + RSI < 50)
      const ctx = get1hContext(rsi1hFrom15m, sig.m1Idx, sig.dir);
      const rsi1hNeutral = sig.dir === 'SHORT' ? ctx.rsi1hNow < 50 : ctx.rsi1hNow > 50;
      const hasCtx = ctx.lowerHigh && rsi1hNeutral && !isNaN(ctx.rsi1hNow);

      if (hasCtx) {
        nCtx++;
        for (const t of THRESHOLDS) add(withCtx[t], win);
      } else {
        nNoCtx++;
        for (const t of THRESHOLDS) add(noCtx[t], win);
      }
    }

    // Ahora: buscar señales EXTRA que hoy se pierden porque RSI 15m < 60
    // pero que con threshold reducido + contexto 1h activo hubieran entrado
    const signalsLow = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 45, thresholdLong: 55, // threshold mínimo para capturar todo
    });

    for (const sig of signalsLow) {
      // Solo señales que el baseline NO captura (RSI < 60 SHORT / > 40 LONG)
      const alreadyCaptured = sig.dir === 'SHORT'
        ? sig.m1Rsi >= 60
        : sig.m1Rsi <= 40;
      if (alreadyCaptured) continue;
      if (!sig.c0Ok || !sig.fgOk) continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const low = isLow1h(sig.ctx1h.rsi, sig.dir);
      const scoreThreshold = low ? 5 : 7;
      if (features.lupaScoreV3 < scoreThreshold) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      // Solo las que tienen contexto 1h activo
      const ctx = get1hContext(rsi1hFrom15m, sig.m1Idx, sig.dir);
      const rsi1hNeutral = sig.dir === 'SHORT' ? ctx.rsi1hNow < 50 : ctx.rsi1hNow > 50;
      if (!ctx.lowerHigh || !rsi1hNeutral || isNaN(ctx.rsi1hNow)) continue;

      const win = sim.result === 'TP';

      // Agregar solo a los thresholds que capturarían esta señal
      for (const t of THRESHOLDS) {
        const captured = sig.dir === 'SHORT'
          ? sig.m1Rsi >= t
          : sig.m1Rsi <= (100 - t);
        if (captured) add(withCtx[t], win);
      }
    }

    totalWithCtx += nCtx;
    totalNoCtx   += nNoCtx;
    console.log(`  conCtx=${nCtx}  sinCtx=${nNoCtx}`);
  }

  const div = '  ' + '═'.repeat(104);
  const sep = '  ' + '─'.repeat(104);

  console.log('\n\n' + div);
  console.log('  THRESHOLD HEREDADO — RSI 1h lower highs → threshold 15m reducido');
  console.log('  RSI 1h exacto calculado desde bars15m (cada 4ta vela)');
  console.log('  25 símbolos | OOS 2024-06-01→hoy | c0+fg+score≥7');
  console.log(div);

  console.log(`\n  Señales con contexto 1h activo (lower high + RSI<50): ${totalWithCtx}`);
  console.log(`  Señales sin contexto 1h (threshold normal):            ${totalNoCtx}`);

  console.log('\n  BASELINE — Sistema actual (threshold=60, sin contexto 1h)');
  console.log(sep);
  console.log(`  Todas las señales                          ${fmt(baseline)}`);

  console.log('\n  CON CONTEXTO 1H ACTIVO (lower high + RSI 1h < 50)');
  console.log('  ¿Qué WR tienen las señales de baseline que caen en este contexto?');
  console.log('  + ¿Qué WR tienen las señales EXTRA que hoy se pierden por threshold=60?');
  console.log(sep);
  for (const t of THRESHOLDS) {
    const label = t === 60
      ? `  Threshold=60 (baseline, solo comparación) `
      : `  Threshold≥${t} (acepta picos más bajos)      `.slice(0, 44);
    console.log(`${label}  ${fmt(withCtx[t], t === 60 ? undefined : withCtx[60])}`);
  }

  console.log('\n  SIN CONTEXTO 1H (picos normales, lower high NO activo)');
  console.log('  Verificar que bajar threshold sin contexto degrada el WR');
  console.log(sep);
  for (const t of THRESHOLDS) {
    const label = `  Threshold≥${t}                              `.slice(0, 44);
    console.log(`${label}  ${fmt(noCtx[t], noCtx[60])}`);
  }

  console.log('\n  INTERPRETACIÓN');
  console.log(sep);
  if (baseline.n > 0 && withCtx[60].n > 0) {
    const wrBase  = (baseline.wins / baseline.n * 100).toFixed(1);
    const wrCtx60 = (withCtx[60].wins / withCtx[60].n * 100).toFixed(1);
    console.log(`  Baseline total:             WR ${wrBase}%  N=${baseline.n}`);
    console.log(`  Señales CON contexto 1h:    WR ${wrCtx60}%  N=${withCtx[60].n}`);

    // Encontrar el mejor threshold con contexto
    let bestT = 60, bestWr = 0;
    for (const t of THRESHOLDS) {
      if (!withCtx[t].n) continue;
      const wr = withCtx[t].wins / withCtx[t].n;
      if (wr > bestWr) { bestWr = wr; bestT = t; }
    }
    console.log(`  Mejor threshold con contexto: ≥${bestT}  WR=${(bestWr*100).toFixed(1)}%  N=${withCtx[bestT].n}`);

    // ¿Las señales con contexto 1h son mejores que sin contexto?
    if (withCtx[60].n > 0 && noCtx[60].n > 0) {
      const wrWith    = withCtx[60].wins / withCtx[60].n;
      const wrWithout = noCtx[60].wins   / noCtx[60].n;
      const diff = (wrWith - wrWithout) * 100;
      console.log(`  Señales CON vs SIN contexto 1h (threshold=60): ${diff>=0?'+':''}${diff.toFixed(1)}pp`);
      if (diff > 0) {
        console.log('  → El contexto 1h (lower high) selecciona señales de mayor calidad');
      } else {
        console.log('  → El contexto 1h no discrimina calidad — revisar definición');
      }
    }
  }
  console.log('\n' + div + '\n');
}

main().catch(console.error);
