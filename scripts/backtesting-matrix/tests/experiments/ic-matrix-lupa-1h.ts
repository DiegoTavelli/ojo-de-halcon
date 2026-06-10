/**
 * tests/ic-matrix-lupa-1h.ts
 *
 * MESA DE TRABAJO — Mecanismo B: Lupa aplicada al pico RSI 1h
 *
 * Hipótesis: si el RSI 1h forma un failure swing (pico ≥60, confirmado en vela siguiente),
 * aplicar Lupa al pico 1h directamente y entrar al cierre de la vela confirmadora.
 * Esto resuelve el problema de "llegar tarde" cuando el pico 15m ya ocurrió.
 *
 * Triple Screen de Elder correctamente aplicado:
 *   Pantalla 2 (1h): RSI 1h forma failure swing → dispara señal
 *   Pantalla 3 (15m): Trigger 1m afina precio (sin esperar RSI 15m ≥60)
 *
 * Mecanismo paralelo al actual:
 *   Mecanismo A (existente): IC_SIGNAL 1h → espera pico RSI 15m ≥60
 *   Mecanismo B (este test): pico RSI 1h ≥60 → Lupa 1h → entra directo
 *   Primer disparo gana — si B dispara, A no abre ventana.
 *
 * Tests:
 *   Test 1: Lupa 1h baseline — ¿cuántas señales? ¿WR?
 *   Test 2: Threshold heredado — si B no disparó pero 1h tuvo swing,
 *            ¿con qué RSI 15m mínimo sigue funcionando? Barrido 45/49/52/55/58.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from '../framework/data/context-builder';
import type { BarContext4h, BarContext1h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState, Candle } from '../framework/indicators/index';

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

// Thresholds para Test 2 (heredado 15m)
const INHERITED_THRESHOLDS = [45, 49, 52, 55, 58];

interface Bkt { n: number; wins: number; }
const mk = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, w: boolean) => { b.n++; if (w) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '       0       —        —';
  const p   = b.wins / b.n;
  const ci  = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const dn = ref ? '  ΔN='+(b.n>=ref.n?'+':'')+(b.n-ref.n) : '';
  return `N=${String(b.n).padStart(5)}  WR=${(p*100).toFixed(1)}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${dn}`;
}

const isLow = (rsi1h: number, dir: 'SHORT'|'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

// ─── Lupa v3 score para un pico dado ────────────────────────────────────────
// Traducción directa del scoring productivo, aplicable a cualquier TF.
function lupaScore1h(
  rsiPeak: number,
  peakCount: number,    // picos ≥55 en las 40 velas 1h anteriores
  hInWindow: number,    // hora dentro de la ventana 4h (0-3)
  rsi4h: number,
  macdHist4h: number,
  macdHistSlope4h: number,
  macdHist1h: number,
  macdHistSlope1h: number,
  wickRatio: number,
  dir: 'SHORT'|'LONG',
): number {
  let score = 0;

  // rsiScore (Cardwell — altura del pico)
  if (dir === 'SHORT') {
    if (rsiPeak >= 75) score += 3;
    else if (rsiPeak >= 70) score += 2;
    else if (rsiPeak >= 65) score += 1;
  } else {
    if (rsiPeak <= 25) score += 3;
    else if (rsiPeak <= 30) score += 2;
    else if (rsiPeak <= 35) score += 1;
  }

  // peakScore (distribución múltiple)
  if (peakCount >= 3) score += 2;
  else if (peakCount >= 2) score += 1;

  // timingScore (dentro de ventana 4h)
  if (hInWindow <= 1) score += 1;

  // rsi4hScore (sobrecomprado / sobrevendido en 4h)
  const rsi4hDir = dir === 'SHORT' ? rsi4h : 100 - rsi4h;
  if (rsi4hDir >= 70) score += 1;

  // macdComboA (ambos TF acelerando en la dirección)
  const macdOk = dir === 'SHORT'
    ? macdHistSlope4h < 0 && macdHistSlope1h < 0
    : macdHistSlope4h > 0 && macdHistSlope1h > 0;
  if (macdOk) score += 1;

  // wickScore (mecha de rechazo en vela del pico)
  if (dir === 'SHORT' && wickRatio > 0.4) score += 1;
  if (dir === 'LONG'  && wickRatio > 0.4) score += 1;

  return score;
}

// ─── Detecta picos failure swing en RSI 1h ──────────────────────────────────
interface Signal1h {
  ts: number;           // timestamp de la vela del pico (en ms)
  peakBarIdx: number;   // índice en bars1h
  confirmBarIdx: number;// índice de la vela confirmadora (i+1)
  dir: 'SHORT'|'LONG';
  rsiPeak: number;
  ctx4h: BarContext4h;
  ctx1h: BarContext1h;
}

function scan1hSignals(
  bars1h: Candle[],
  rsi1h: number[],
  map4h: Map<number, BarContext4h>,
  map1h: Map<number, BarContext1h>,
): Signal1h[] {
  const signals: Signal1h[] = [];
  const LOOKBACK = 40;
  const limit = bars1h.length - 3; // necesitamos i+1

  for (let i = LOOKBACK + 1; i < limit; i++) {
    const ts = bars1h[i].ts;  // ya en ms
    if (ts < FROM_OOS || ts > TO_OOS) continue;

    const rNow   = rsi1h[i];
    const rPrev  = rsi1h[i - 1];
    const rNext  = rsi1h[i + 1]; // cierre de confirmación (barra i+1)
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // Failure swing 1h: mismo patrón 3-candle del motor productivo
    const isShort = rNow >= 60 && rNow > rPrev && rNext < rNow;
    const isLong_ = rNow <= 40 && rNow < rPrev && rNext > rNow;
    if (!isShort && !isLong_) continue;

    const dir: 'SHORT'|'LONG' = isShort ? 'SHORT' : 'LONG';

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Filtros C0 y Fresh Gate — mismos que sistema actual
    const c0Ok = dir === 'SHORT'
      ? ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL'
      : ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL';
    if (!c0Ok) continue;

    signals.push({
      ts,
      peakBarIdx: i,
      confirmBarIdx: i + 1,
      dir,
      rsiPeak: rNow,
      ctx4h,
      ctx1h,
    });
  }

  return signals;
}

// ─── Simular entrada al cierre de la vela confirmadora en 15m ───────────────
// La vela 1h confirmadora (i+1 en 1h) equivale a un cierre 15m específico.
// Buscamos el bar 15m cuyo timestamp más se acerca al cierre de la confirmadora.
function findEntryBar15m(
  bars15m: Candle[],
  confirmTs: number, // timestamp en ms de la vela 1h confirmadora (cierre)
): number {
  // El timestamp de cierre de la vela 1h confirmadora
  // bars1h[i+1].ts + 3600 = ts del siguiente cierre 1h (= 4 velas 15m después)
  // Buscamos el bar 15m cuyo ts * 1000 sea el más cercano al cierre de la confirmatoria
  const closingTs = confirmTs; // ts de apertura de la vela confirmadora (en ms / 1000)

  // Buscar el primer bar 15m que abre EN o DESPUÉS de confirmTs
  for (let k = 0; k < bars15m.length; k++) {
    if (bars15m[k].ts * 1000 >= closingTs) return k;
  }
  return -1;
}

async function main(): Promise<void> {
  // ── Test 1: Lupa 1h baseline ─────────────────────────────────────────────
  const t1_all   = mk(); // todas las señales 1h (sin filtro score)
  const t1_s4    = mk(); // score≥4
  const t1_s5    = mk(); // score≥5
  const t1_s6    = mk(); // score≥6
  const t1_base  = mk(); // score≥7
  const t1_boost = mk(); // score≥5+bajo (Ajuste 1A)
  const t1_short = mk(); // score≥7, SHORT
  const t1_long  = mk(); // score≥7, LONG

  // ── Test 2: threshold heredado ───────────────────────────────────────────
  // Para señales donde 1h tuvo swing pero Lupa1h score<7,
  // ¿con qué RSI 15m mínimo siguen siendo rentables?
  const t2: Record<number, Bkt> = {};
  for (const thr of INHERITED_THRESHOLDS) t2[thr] = mk();
  const t2_current = mk(); // baseline 15m (score≥7, threshold=60) para comparar

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    // RSI 1h para scan de picos
    const closes1h   = bars1h.map(b => b.c);
    const rsi1hArr   = calcWilderRsi(closes1h);

    // Features 15m para Test 2
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── Test 2 baseline: señales 15m actuales ──────────────────────────────
    const signals15m = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });
    for (const sig of signals15m) {
      if (!sig.c0Ok || !sig.fgOk) continue;
      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;
      const low = isLow(sig.ctx1h.rsi, sig.dir);
      if (features.lupaScoreV3 < (low ? 5 : 7)) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      add(t2_current, sim.result === 'TP');
    }

    // ── Test 1: picos RSI 1h ───────────────────────────────────────────────
    const signals1h = scan1hSignals(bars1h, rsi1hArr, map4h, map1h);
    let n1h = 0;

    for (const sig of signals1h) {
      const i = sig.peakBarIdx;
      const dir = sig.dir;

      // peakCount en 1h (picos ≥55 en últimas 40 velas 1h)
      let peakCount = 0;
      for (let j = Math.max(0, i - 40); j < i - 1; j++) {
        const r = rsi1hArr[j];
        if (isNaN(r) || isNaN(rsi1hArr[j-1]) || isNaN(rsi1hArr[j+1])) continue;
        if (dir === 'SHORT' && r >= 55 && r > rsi1hArr[j-1] && r > rsi1hArr[j+1]) peakCount++;
        if (dir === 'LONG'  && r <= 45 && r < rsi1hArr[j-1] && r < rsi1hArr[j+1]) peakCount++;
      }

      // hInWindow: hora del pico dentro de la ventana 4h (0-3)
      const hourOfDay = new Date(sig.ts).getUTCHours();
      const hInWindow = hourOfDay % 4;

      // rsi4h, macd4h desde ctx4h
      const rsi4h          = sig.ctx4h.rsi ?? 50;
      const macdHist4h     = sig.ctx4h.macdHist ?? 0;
      const macdHistSlope4h = sig.ctx4h.macdHistSlope ?? 0;

      // macd1h desde ctx1h
      const macdHist1h      = sig.ctx1h.macdHist ?? 0;
      const macdHistSlope1h = sig.ctx1h.macdHistSlope ?? 0;

      // wickRatio de la vela 1h del pico
      const peakBar1h = bars1h[i];
      const totalRange = peakBar1h.h - peakBar1h.l;
      const wickRatio  = totalRange > 0
        ? dir === 'SHORT'
          ? (peakBar1h.h - Math.max(peakBar1h.o, peakBar1h.c)) / totalRange
          : (Math.min(peakBar1h.o, peakBar1h.c) - peakBar1h.l) / totalRange
        : 0;

      const score = lupaScore1h(
        sig.rsiPeak, peakCount, hInWindow,
        rsi4h, macdHist4h, macdHistSlope4h,
        macdHist1h, macdHistSlope1h,
        wickRatio, dir,
      );

      // Ajuste 1A: boost si rsi1h en zona baja
      const low = isLow(sig.ctx1h.rsi, dir);
      const scoreBoosted = low ? score + 2 : score;
      const threshold = low ? 5 : 7;

      // Entrada: buscar el bar 15m correspondiente al cierre de la vela confirmadora 1h
      const confirmBar1h = bars1h[sig.confirmBarIdx];
      if (!confirmBar1h) continue;
      const confirmTsMs = confirmBar1h.ts; // ya en ms

      // Encontrar el primer bar 15m en ese timestamp
      const entryIdx = bars15m.findIndex(b => b.ts * 1000 >= confirmTsMs);
      if (entryIdx < 0 || entryIdx >= bars15m.length - 10) continue;

      // Simular trade desde ese bar 15m
      // SL: desde el extremo de la VELA 1H del pico (más amplio, estructural)
      const m1Extreme1h = dir === 'SHORT' ? peakBar1h.h : peakBar1h.l;
      const entryBar    = bars15m[entryIdx];
      const entry       = entryBar.c;
      const slDist      = Math.abs(m1Extreme1h - entry) + sig.ctx4h.atr * 0.20;
      if (slDist <= 0) continue;
      const slPrice = dir === 'SHORT' ? entry + slDist : entry - slDist;
      const tpPrice = dir === 'SHORT' ? entry - slDist : entry + slDist;

      // Si el SL ya fue violado no es una entrada válida
      if (dir === 'SHORT' && entry >= slPrice) continue;
      if (dir === 'LONG'  && entry <= slPrice) continue;

      let result: 'TP'|'SL'|'OPEN' = 'OPEN';
      for (let k = 1; k <= 192 && entryIdx + k < bars15m.length; k++) {
        const b = bars15m[entryIdx + k];
        if (dir === 'SHORT') {
          if (b.h >= slPrice) { result = 'SL'; break; }
          if (b.l <= tpPrice) { result = 'TP'; break; }
        } else {
          if (b.l <= slPrice) { result = 'SL'; break; }
          if (b.h >= tpPrice) { result = 'TP'; break; }
        }
      }
      if (result === 'OPEN') continue;

      const win = result === 'TP';
      n1h++;

      // Test 1
      add(t1_all, win);
      if (scoreBoosted >= 4) add(t1_s4, win);
      if (scoreBoosted >= 5) add(t1_s5, win);
      if (scoreBoosted >= 6) add(t1_s6, win);
      if (scoreBoosted >= 7) {
        add(t1_base, win);
        if (dir === 'SHORT') add(t1_short, win);
        else                 add(t1_long,  win);
      }
      if (scoreBoosted >= threshold) add(t1_boost, win);

      // Test 2: si el score 1h NO disparó (score<7), abrir ventana heredada en 15m
      // con threshold reducido — buscar pico 15m en las próximas 8 velas (2h)
      if (scoreBoosted < 7) {
        for (const thr of INHERITED_THRESHOLDS) {
          // Buscar primer pico RSI 15m ≥ thr en las próximas 8 velas desde la confirmación 1h
          for (let k = 1; k < 8 && entryIdx + k + 2 < bars15m.length; k++) {
            const j = entryIdx + k;
            const rNow  = rsi15m[j];
            const rPrev = rsi15m[j - 1];
            const rNext = rsi15m[j + 1];
            if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

            // Pico local: sube y baja, y supera el threshold
            const isPeak = dir === 'SHORT'
              ? rNow >= thr && rNow > rPrev && rNext < rNow
              : rNow <= (100 - thr) && rNow < rPrev && rNext > rNow;

            if (!isPeak) continue;

            // Simular entrada en j+1 (vela confirmadora del pico 15m)
            const ej = j + 1;
            if (ej >= bars15m.length - 10) break;

            const entryJ  = bars15m[ej].c;
            const peakBarJ = bars15m[j];
            const extJ    = dir === 'SHORT' ? peakBarJ.h : peakBarJ.l;
            const distJ   = Math.abs(extJ - entryJ) + sig.ctx4h.atr * 0.20;
            if (distJ <= 0) break;
            const slJ = dir === 'SHORT' ? entryJ + distJ : entryJ - distJ;
            const tpJ = dir === 'SHORT' ? entryJ - distJ : entryJ + distJ;
            if (dir === 'SHORT' && entryJ >= slJ) break;
            if (dir === 'LONG'  && entryJ <= slJ) break;

            let resJ: 'TP'|'SL'|'OPEN' = 'OPEN';
            for (let m = 1; m <= 192 && ej + m < bars15m.length; m++) {
              const b = bars15m[ej + m];
              if (dir === 'SHORT') {
                if (b.h >= slJ) { resJ = 'SL'; break; }
                if (b.l <= tpJ) { resJ = 'TP'; break; }
              } else {
                if (b.l <= slJ) { resJ = 'SL'; break; }
                if (b.h >= tpJ) { resJ = 'TP'; break; }
              }
            }
            if (resJ !== 'OPEN') {
              add(t2[thr], resJ === 'TP');
            }
            break; // solo el primer pico heredado
          }
        }
      }
    }

    console.log(`  señales1h=${n1h}`);
  }

  const div = '  ' + '═'.repeat(96);
  const sep = '  ' + '─'.repeat(96);

  console.log('\n\n' + div);
  console.log('  MECANISMO B — LUPA EN RSI 1h (Triple Screen Elder)');
  console.log('  25 símbolos | OOS 2024-06-01→hoy | C0 + 3-candle 1h + Ajuste 1A');
  console.log(div);

  console.log('\n  TEST 1 — LUPA 1H BASELINE (desglose por score)');
  console.log(sep);
  console.log(`  Sin filtro score (todas)       ${fmt(t1_all)}`);
  console.log(`  score≥4                        ${fmt(t1_s4,   t1_all)}`);
  console.log(`  score≥5                        ${fmt(t1_s5,   t1_all)}`);
  console.log(`  score≥6                        ${fmt(t1_s6,   t1_all)}`);
  console.log(`  score≥7 (baseline Lupa)        ${fmt(t1_base, t1_all)}`);
  console.log(`  score≥5+bajo (Ajuste 1A)       ${fmt(t1_boost,t1_all)}`);
  console.log(`  SHORT score≥7                  ${fmt(t1_short)}`);
  console.log(`  LONG  score≥7                  ${fmt(t1_long)}`);
  console.log(`\n  REFERENCIA — Mecanismo A actual (15m, score≥7)   ${fmt(t2_current)}`);

  console.log('\n  TEST 2 — THRESHOLD HEREDADO 15m');
  console.log('  (cuando Lupa 1h score<7, ¿con qué RSI 15m mínimo sigue siendo rentable?)');
  console.log(sep);
  console.log(`  Baseline 15m actual (threshold=60)        ${fmt(t2_current)}`);
  for (const thr of INHERITED_THRESHOLDS) {
    const label = `  Threshold heredado RSI≥${thr}              `.slice(0, 44);
    console.log(`${label}${fmt(t2[thr], t2_current)}`);
  }

  console.log('\n  INTERPRETACIÓN');
  console.log(sep);
  if (t1_base.n > 0 && t2_current.n > 0) {
    const wrA = t2_current.wins / t2_current.n;
    const wrB = t1_base.wins / t1_base.n;
    const diff = (wrB - wrA) * 100;
    console.log(`  WR Mecanismo A (15m): ${(wrA*100).toFixed(1)}%`);
    console.log(`  WR Mecanismo B (1h):  ${(wrB*100).toFixed(1)}% (${diff>=0?'+':''}${diff.toFixed(1)}pp)`);
    console.log(`  Trades totales: A=${t2_current.n} + B=${t1_base.n} = ${t2_current.n+t1_base.n} (overlap por definición: 0)`);
  }

  console.log('\n' + div + '\n');
}

main().catch(console.error);
