/**
 * tests/btc-gate-delay.ts
 *
 * Hipótesis: cuando BTC RSI 15m (dir-adjusted) > THRESHOLD al momento del trigger,
 * en lugar de entrar inmediatamente (y arriesgarse a que BTC siga empujando),
 * ESPERAMOS hasta que BTC RSI baje de THRESHOLD dentro de la ventana activa.
 *
 * Lógica clave:
 *   - SL level = high del M1 + ATR*0.20 (FIJO — nivel de invalidación no se mueve)
 *   - Entry price = close de la barra retrasada (precio generalmente MEJOR para el SHORT)
 *   - slDist = abs(slLevel - entry_delayed)  ← puede ser MAYOR que el original
 *   - TP = entry ± slDist (R:R 1:1 simétrico, mismo que producción)
 *
 * Casos:
 *   A) BTC RSI no supera threshold → entrada normal (sin cambios)
 *   B) BTC RSI > threshold → delay hasta que baje
 *      B1) Baja en el plazo → entrada retrasada (simular desde delay_idx)
 *      B2) Señal ya invalidada (precio cruza SL antes de entrar) → SKIP_INVALIDATED
 *      B3) BTC nunca baja en la ventana → SKIP_EXPIRED
 *
 * Reporta:
 *   - WR sin gate vs con gate (delay)
 *   - Desglose de qué pasa con los trades que se gatan
 *   - Cuántos SLs históricos se habrían convertido en TP por esperar
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { RawSignal }                        from '../framework/engine/signal-scanner';
import type { Candle }                           from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

// ─── Config ──────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const ATR_MULT     = 0.20;
const RR_RATIO     = 1.0;
const LOCK_TRIGGER = 0.70;
const LOCK_FLOOR   = 0.60;
const MAX_BARS     = 192;   // 48h — igual que el simulator estándar

const BTC_THRESHOLD = 65;   // RSI 15m dir-adjusted por encima de esto → gate
const MAX_DELAY     = 32;   // máx barras de espera ≈ 8h (ventana CIMA 6h + buffer)

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── BTC 15m RSI map ─────────────────────────────────────────────────────────

interface BtcBar { ts: number; rsi: number }

function buildBtcRsiMap(bars: Candle[]): Map<number, number> {
  const closes = bars.map(b => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) {
    if (rsi[i] != null) map.set(bars[i].ts, rsi[i]);
  }
  return map;
}

// Índice en bars15m de BTC para un timestamp dado (sincronizado 15m→15m)
function buildBtcIdxMap(btcBars: Candle[]): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < btcBars.length; i++) map.set(btcBars[i].ts, i);
  return map;
}

// ─── Simulación con entrada retrasada ────────────────────────────────────────

type DelayResult = 'TP' | 'SL' | 'LOCK' | 'OPEN' | 'SKIP_INVALIDATED' | 'SKIP_EXPIRED';

function simulateDelayedEntry(
  signal:   RawSignal,
  bars15m:  Candle[],
  delayIdx: number,   // índice donde BTC RSI bajó — es la nueva entrada
): 'TP' | 'SL' | 'LOCK' | 'SKIP_INVALIDATED' {
  const { m1Idx, dir, ctx4h } = signal;
  const m1Bar = bars15m[m1Idx];

  // SL level: FIJO en el extremo del pico M1 + ATR buffer
  const m1Extreme = dir === 'SHORT' ? m1Bar.h : m1Bar.l;
  const slLevel   = dir === 'SHORT'
    ? m1Extreme + ctx4h.atr * ATR_MULT
    : m1Extreme - ctx4h.atr * ATR_MULT;

  // Validar que durante el delay el precio no haya ya cruzado el SL level
  // (si cruzó, la señal ya fue invalidada antes de que pudiéramos entrar)
  for (let k = m1Idx + 1; k <= delayIdx; k++) {
    const b = bars15m[k];
    if (dir === 'SHORT' && b.h >= slLevel) return 'SKIP_INVALIDATED';
    if (dir === 'LONG'  && b.l <= slLevel) return 'SKIP_INVALIDATED';
  }

  // Entrada en la barra retrasada
  const entryBar = bars15m[delayIdx];
  const entry    = entryBar.c;

  const slDist = Math.abs(slLevel - entry);
  if (slDist <= 0) return 'SKIP_INVALIDATED';

  const tpPrice   = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const tpDist    = Math.abs(tpPrice - entry);

  let currentSL = slLevel;
  let lockSent  = false;

  for (let k = 1; k <= MAX_BARS && delayIdx + k < bars15m.length; k++) {
    const b = bars15m[delayIdx + k];

    if (dir === 'SHORT') {
      if (b.h >= currentSL) {
        if (lockSent) return 'LOCK';
        return 'SL';
      }
      if (b.l <= tpPrice) return 'TP';
    } else {
      if (b.l <= currentSL) {
        if (lockSent) return 'LOCK';
        return 'SL';
      }
      if (b.h >= tpPrice) return 'TP';
    }

    // Lock: si el precio avanzó ≥70% hacia TP, mover SL a floor
    if (!lockSent) {
      const best     = dir === 'SHORT' ? b.l : b.h;
      const progress = dir === 'SHORT' ? (entry - best) / tpDist : (best - entry) / tpDist;
      if (progress >= LOCK_TRIGGER) {
        const lockSL = dir === 'SHORT'
          ? entry - tpDist * LOCK_FLOOR
          : entry + tpDist * LOCK_FLOOR;
        if (dir === 'SHORT' && lockSL < currentSL) currentSL = lockSL;
        if (dir === 'LONG'  && lockSL > currentSL) currentSL = lockSL;
        lockSent = true;
      }
    }
  }

  return 'OPEN' as any;
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr    = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const wrS   = (b: Bucket) => wr(b).toFixed(1);
const n     = (b: Bucket) => b.tp+b.sl+b.lock;

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars  = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcRsiMap = buildBtcRsiMap(btcBars);
  const btcIdxMap = buildBtcIdxMap(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // Acumuladores globales
  const baseline = empty();           // sin ningún filtro
  const withDelay = empty();          // con gate + delay

  // Breakdown de los gated trades
  let gatedTotal       = 0;
  let gatedEntered     = 0;  // lograron entrar después del delay
  let gatedInvalidated = 0;  // precio cruzó SL antes de poder entrar
  let gatedExpired     = 0;  // BTC nunca bajó en la ventana

  // Conversiones: qué pasa con los trades gated después del delay
  const gatedBaseline  = empty();  // cómo hubieran terminado SIN gate
  const gatedAfter     = empty();  // cómo terminan CON gate (solo los que entraron)

  // Desglose específico: conversión de SL → TP
  let slToTp   = 0;  // era SL sin gate, TP con delay
  let slToSl   = 0;  // era SL sin gate, SL con delay
  let slToLock = 0;  // era SL sin gate, LOCK con delay
  let tpToTp   = 0;  // era TP sin gate, TP con delay
  let tpToSl   = 0;  // era TP sin gate, SL con delay (daño colateral)

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Mapear ts del símbolo → índice BTC 15m (sincronizados)
    const symTsToBtcIdx = (ts: number): number | undefined => btcIdxMap.get(ts);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    let symCount = 0;
    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      // Gate Lupa
      let passes: boolean;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima && cima.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      // Resultado base (sin gate)
      const simBase = simulateTrade(sig, bars15m, {
        atrMult: ATR_MULT, rrRatio: RR_RATIO, maxBars: MAX_BARS,
        lockTriggerFrac: LOCK_TRIGGER, lockFloorFrac: LOCK_FLOOR,
      });
      if (simBase.result === 'OPEN') continue;

      const baseResult = simBase.result;
      add(baseline, baseResult);
      symCount++;

      // BTC RSI en el momento del peak
      const btcIdx0 = symTsToBtcIdx(sig.ts);
      if (btcIdx0 == null) {
        // sin datos BTC → entrada normal
        add(withDelay, baseResult);
        continue;
      }

      const btcRsiAtEntry = btcRsiMap.get(btcBars[btcIdx0].ts) ?? 50;
      // dir-adjusted: SHORT → BTC subiendo = malo; LONG → BTC bajando = malo
      const btcRsiDir = sig.dir === 'SHORT' ? btcRsiAtEntry : (100 - btcRsiAtEntry);

      if (btcRsiDir <= BTC_THRESHOLD) {
        // No gated — entrada normal
        add(withDelay, baseResult);
        continue;
      }

      // GATED: BTC RSI por encima del threshold
      gatedTotal++;
      add(gatedBaseline, baseResult);

      // Buscar el primer bar donde BTC RSI baje del threshold
      let delayIdx = -1;
      for (let d = 1; d <= MAX_DELAY; d++) {
        const btcIdxD = btcIdx0 + d;
        if (btcIdxD >= btcBars.length) break;
        const rsiD = btcRsiMap.get(btcBars[btcIdxD].ts) ?? 100;
        const rsiDDir = sig.dir === 'SHORT' ? rsiD : (100 - rsiD);
        if (rsiDDir <= BTC_THRESHOLD) {
          // También verificar que corresponde a un bar 15m del símbolo
          const symIdxD = sig.m1Idx + d;
          if (symIdxD < bars15m.length) {
            delayIdx = symIdxD;
          }
          break;
        }
      }

      if (delayIdx < 0) {
        // BTC no bajó en la ventana → skip
        gatedExpired++;
        // No sumamos a withDelay (trade skipped)
        continue;
      }

      // Simular con entrada retrasada
      const delayedResult = simulateDelayedEntry(sig, bars15m, delayIdx);

      if (delayedResult === 'SKIP_INVALIDATED') {
        gatedInvalidated++;
        // Trade invalidado antes de entrar → skip
        continue;
      }

      gatedEntered++;
      add(gatedAfter, delayedResult as string);
      add(withDelay, delayedResult as string);

      // Conversión
      if (baseResult === 'SL') {
        if (delayedResult === 'TP')   slToTp++;
        else if (delayedResult === 'SL')   slToSl++;
        else if (delayedResult === 'LOCK') slToLock++;
      } else if (baseResult === 'TP') {
        if (delayedResult === 'TP')   tpToTp++;
        else if (delayedResult === 'SL')   tpToSl++;
      }
    }

    process.stdout.write(`${symCount} trades\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(72)}`);
  console.log(`  GATE: BTC RSI 15m dir-adjusted > ${BTC_THRESHOLD} → delay hasta que baje`);
  console.log(`  MAX_DELAY: ${MAX_DELAY} barras (${MAX_DELAY*15/60}h)`);
  console.log(`${'═'.repeat(72)}\n`);

  console.log('  ─── Comparativa global ───');
  const baseN  = n(baseline);
  const delayN = n(withDelay);
  console.log(`  Sin gate:   ${baseN} trades  WR ${wrS(baseline)}%  TP ${baseline.tp}  LOCK ${baseline.lock}  SL ${baseline.sl}`);
  console.log(`  Con delay:  ${delayN} trades  WR ${wrS(withDelay)}%  TP ${withDelay.tp}  LOCK ${withDelay.lock}  SL ${withDelay.sl}`);
  console.log(`  Trades skipped (no entran): ${baseN - delayN}`);
  console.log(`  Delta WR: ${(wr(withDelay) - wr(baseline)).toFixed(2)}%`);

  console.log(`\n  ─── Destino de los ${gatedTotal} trades gated ───`);
  console.log(`  Gated total:         ${gatedTotal}`);
  console.log(`  → Entraron (delay):  ${gatedEntered} (${(gatedEntered/gatedTotal*100).toFixed(1)}%)`);
  console.log(`  → Skip invalidado:   ${gatedInvalidated} (${(gatedInvalidated/gatedTotal*100).toFixed(1)}%)  ← precio cruzó SL antes de entrar`);
  console.log(`  → Skip expirado:     ${gatedExpired}   (${(gatedExpired/gatedTotal*100).toFixed(1)}%)  ← BTC no bajó en ${MAX_DELAY} barras`);

  console.log(`\n  ─── WR de los gated: sin delay vs con delay (solo los que entraron) ───`);
  console.log(`  Sin delay:  n=${n(gatedBaseline)}  WR ${wrS(gatedBaseline)}%  TP ${gatedBaseline.tp}  LOCK ${gatedBaseline.lock}  SL ${gatedBaseline.sl}`);
  console.log(`  Con delay:  n=${n(gatedAfter)}   WR ${wrS(gatedAfter)}%  TP ${gatedAfter.tp}  LOCK ${gatedAfter.lock}  SL ${gatedAfter.sl}`);

  console.log(`\n  ─── Conversiones dentro del grupo gated (los que entraron) ───`);
  console.log(`  SL → TP:    ${slToTp}  ← SLs que se habrían evitado y ganado`);
  console.log(`  SL → LOCK:  ${slToLock}  ← SLs que pasaron a lock (break even)`);
  console.log(`  SL → SL:    ${slToSl}  ← SLs que siguen siendo SL con delay`);
  console.log(`  TP → TP:    ${tpToTp}  ← TPs que se mantienen`);
  console.log(`  TP → SL:    ${tpToSl}  ← daño colateral (TP que se perdió por esperar)`);

  console.log(`\n  ─── Ratio clave ───`);
  const totalSaved  = slToTp + slToLock;
  const totalDamage = tpToSl;
  console.log(`  SLs mejorados (→TP/LOCK): ${totalSaved}`);
  console.log(`  TPs dañados (→SL):         ${totalDamage}`);
  console.log(`  Ratio beneficio/daño:       ${totalDamage > 0 ? (totalSaved/totalDamage).toFixed(1) : '∞'}:1`);

  console.log(`\n${'═'.repeat(72)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
