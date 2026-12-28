/**
 * tests/btc-gate-swing.ts
 *
 * Gate de timing basado en mini-failure-swing del BTC RSI 15m.
 *
 * Lógica:
 *   1. En el momento del peak del altcoin (sig.ts), si BTC RSI 15m > ENTRY_THR → modo espera
 *   2. Rastrear el LOCAL PEAK de BTC RSI desde ese momento hacia adelante
 *   3. Esperar hasta que BTC RSI caiga ≥ DROP_MIN pts desde ese local peak
 *      Y se mantenga allí ≥ HOLD_BARS barras consecutivas (confirmación)
 *   4. Esa barra de confirmación = entrada retrasada
 *
 * Si BTC RSI < ENTRY_THR al momento del peak → entrada normal, sin gate.
 *
 * Parámetros a testear:
 *   ENTRY_THR:  62, 65, 68  — umbral para activar el gate
 *   DROP_MIN:   3, 5, 8     — puntos de caída requeridos desde el local peak
 *   HOLD_BARS:  1, 2        — barras de confirmación
 *
 * Por qué es más fino que el delay gate anterior:
 *   - No esperamos a que RSI baje a un nivel fijo (que puede estar lejos)
 *   - Esperamos a que BTC RSI confirme una vuelta desde su propio peak
 *   - Si BTC RSI estaba en 78 y cae 5pts → 73: entrada. No necesitamos RSI < 65.
 *   - El "hold" evita entrar en un wick momentáneo que se recupera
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
const MAX_BARS     = 192;
const MAX_DELAY    = 32;   // 8h máximo de espera

// Combinaciones a testear
const ENTRY_THRS = [62, 65, 68];
const DROP_MINS  = [3, 5, 8];
const HOLD_BARS_LIST = [1, 2];

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── BTC RSI map ─────────────────────────────────────────────────────────────

function buildBtcRsiArr(bars: Candle[]): number[] {
  return calcWilderRsi(bars.map(b => b.c));
}

// Índice BTC 15m sincronizado con símbolo (mismo timestamp)
function buildBtcIdxMap(btcBars: Candle[]): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < btcBars.length; i++) map.set(btcBars[i].ts, i);
  return map;
}

// ─── Función central: encontrar el delay_idx por mini-swing ──────────────────

/**
 * Retorna el índice (en btcRsi) de la primera barra donde:
 *   btcRsiDir[i] <= localPeak - dropMin
 *   Y se mantiene así por holdBars barras consecutivas
 *
 * btcRsiDir = RSI ajustado por dirección:
 *   SHORT → btcRsi directo (buscamos que BTC RSI caiga)
 *   LONG  → 100 - btcRsi  (buscamos que BTC RSI suba, equivalente a "caída" invertida)
 */
function findSwingEntry(
  btcRsiDir: number[],  // array de RSI dir-adjusted
  startIdx:  number,    // btcIdx en el peak del altcoin
  entryThr:  number,
  dropMin:   number,
  holdBars:  number,
): number {
  if (btcRsiDir[startIdx] <= entryThr) return -1; // no gated

  // Rastrear el local peak de BTC RSI desde startIdx
  let localPeak = btcRsiDir[startIdx];
  let holdCount = 0;
  let holdStart = -1;

  for (let d = 1; d <= MAX_DELAY; d++) {
    const idx = startIdx + d;
    if (idx >= btcRsiDir.length) break;

    const r = btcRsiDir[idx];

    // Actualizar local peak si sigue subiendo
    if (r > localPeak) {
      localPeak = r;
      holdCount = 0;  // reset — el peak se movió
      holdStart = -1;
    }

    // ¿Cayó ≥ dropMin desde el local peak?
    if (r <= localPeak - dropMin) {
      if (holdCount === 0) holdStart = idx;
      holdCount++;
      if (holdCount >= holdBars) {
        // Confirmado: retornar la barra de INICIO del hold (no la final)
        return holdStart;
      }
    } else {
      // No alcanza el drop, o rebotó dentro del hold → reset
      holdCount = 0;
      holdStart = -1;
    }
  }

  return -2; // expirado sin encontrar swing
}

// ─── Simular trade con entrada retrasada (igual que btc-gate-delay.ts) ───────

function simulateDelayedEntry(
  signal:   RawSignal,
  bars15m:  Candle[],
  delaySymIdx: number,
): 'TP' | 'SL' | 'LOCK' | 'SKIP_INVALIDATED' {
  const { m1Idx, dir, ctx4h } = signal;
  const m1Bar     = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? m1Bar.h : m1Bar.l;
  const slLevel   = dir === 'SHORT'
    ? m1Extreme + ctx4h.atr * ATR_MULT
    : m1Extreme - ctx4h.atr * ATR_MULT;

  // Verificar que durante el delay el precio no cruzó el SL level
  for (let k = m1Idx + 1; k <= delaySymIdx; k++) {
    const b = bars15m[k];
    if (dir === 'SHORT' && b.h >= slLevel) return 'SKIP_INVALIDATED';
    if (dir === 'LONG'  && b.l <= slLevel) return 'SKIP_INVALIDATED';
  }

  const entry  = bars15m[delaySymIdx].c;
  const slDist = Math.abs(slLevel - entry);
  if (slDist <= 0) return 'SKIP_INVALIDATED';

  const tpPrice = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const tpDist  = Math.abs(tpPrice - entry);

  let currentSL = slLevel;
  let lockSent  = false;

  for (let k = 1; k <= MAX_BARS && delaySymIdx + k < bars15m.length; k++) {
    const b = bars15m[delaySymIdx + k];

    if (dir === 'SHORT') {
      if (b.h >= currentSL) return lockSent ? 'LOCK' : 'SL';
      if (b.l <= tpPrice)   return 'TP';
    } else {
      if (b.l <= currentSL) return lockSent ? 'LOCK' : 'SL';
      if (b.h >= tpPrice)   return 'TP';
    }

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
  return 'SKIP_INVALIDATED'; // timeout = tratar como skip
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr    = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const wrS   = (b: Bucket) => wr(b).toFixed(1);
const n     = (b: Bucket) => b.tp+b.sl+b.lock;

interface ParamResult {
  entry_thr: number; drop_min: number; hold_bars: number;
  total: number; wr: number;
  sl_to_tp: number; sl_to_sl: number; tp_to_sl: number;
  skipped: number;
  gated_wr_before: number; gated_wr_after: number;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars   = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcIdxMap = buildBtcIdxMap(btcBars);
  const btcRsiRaw = buildBtcRsiArr(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // RSI dir-adjusted para SHORT (usamos directo; LONG = 100-rsi)
  // Guardamos ambos arrays
  const btcRsiShort = btcRsiRaw;
  const btcRsiLong  = btcRsiRaw.map(r => 100 - r);

  // Preparar todos los trades una sola vez
  console.log('  Preparando trades...');
  interface TradeRecord {
    dir: 'SHORT' | 'LONG';
    sig: RawSignal;
    bars15m: Candle[];
    baseResult: 'TP' | 'SL' | 'LOCK';
    btcIdx0: number;   // índice en btcBars para el peak del altcoin
  }
  const allTrades: TradeRecord[] = [];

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

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let symCount = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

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

      const sim = simulateTrade(sig, bars15m, {
        atrMult: ATR_MULT, rrRatio: RR_RATIO, maxBars: MAX_BARS,
        lockTriggerFrac: LOCK_TRIGGER, lockFloorFrac: LOCK_FLOOR,
      });
      if (sim.result === 'OPEN') continue;

      const btcIdx0 = btcIdxMap.get(sig.ts);
      if (btcIdx0 == null) continue;

      allTrades.push({
        dir: sig.dir as 'SHORT' | 'LONG',
        sig,
        bars15m,
        baseResult: sim.result as 'TP' | 'SL' | 'LOCK',
        btcIdx0,
      });
      symCount++;
    }
    process.stdout.write(`${symCount}\n`);
  }

  console.log(`\n  Total trades: ${allTrades.length}\n`);
  const baseWr = allTrades.filter(t => t.baseResult !== 'SL').length / allTrades.length * 100;
  console.log(`  Baseline WR: ${baseWr.toFixed(1)}%\n`);

  // ─── Probar todas las combinaciones ───────────────────────────────────────
  const results: ParamResult[] = [];

  for (const entryThr of ENTRY_THRS) {
    for (const dropMin of DROP_MINS) {
      for (const holdBars of HOLD_BARS_LIST) {
        const withGate = empty();
        let slToTp = 0, slToSl = 0, tpToSl = 0, skipped = 0;
        const gatedBefore = empty();
        const gatedAfter  = empty();

        for (const t of allTrades) {
          const btcRsiDir = t.dir === 'SHORT' ? btcRsiShort : btcRsiLong;
          const btcRsiAtEntry = btcRsiDir[t.btcIdx0] ?? 50;

          if (btcRsiAtEntry <= entryThr) {
            // No gated → resultado normal
            add(withGate, t.baseResult);
            continue;
          }

          // Gated: buscar el swing entry
          add(gatedBefore, t.baseResult);

          const swingBtcIdx = findSwingEntry(btcRsiDir, t.btcIdx0, entryThr, dropMin, holdBars);

          if (swingBtcIdx < 0) {
            // -1 = no gated (no debería pasar aquí), -2 = expirado
            skipped++;
            continue;
          }

          // Offset: el delay es relativo al m1Idx del símbolo
          const delay = swingBtcIdx - t.btcIdx0;
          const delaySymIdx = t.sig.m1Idx + delay;

          if (delaySymIdx >= t.bars15m.length) { skipped++; continue; }

          const delayed = simulateDelayedEntry(t.sig, t.bars15m, delaySymIdx);

          if (delayed === 'SKIP_INVALIDATED') {
            skipped++;
            continue;
          }

          add(withGate, delayed);
          add(gatedAfter, delayed);

          // Conversiones
          if (t.baseResult === 'SL') {
            if (delayed === 'TP' || delayed === 'LOCK') slToTp++;
            else slToSl++;
          } else if (t.baseResult === 'TP' || t.baseResult === 'LOCK') {
            if (delayed === 'SL') tpToSl++;
          }
        }

        results.push({
          entry_thr: entryThr,
          drop_min: dropMin,
          hold_bars: holdBars,
          total: n(withGate),
          wr: wr(withGate),
          sl_to_tp: slToTp,
          sl_to_sl: slToSl,
          tp_to_sl: tpToSl,
          skipped,
          gated_wr_before: wr(gatedBefore),
          gated_wr_after: wr(gatedAfter),
        });
      }
    }
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  console.log(`${'═'.repeat(90)}`);
  console.log(`  MINI-SWING BTC RSI 15m GATE — comparativa de parámetros`);
  console.log(`  Baseline: WR ${baseWr.toFixed(1)}% | ${allTrades.length} trades`);
  console.log(`${'═'.repeat(90)}\n`);

  console.log('  EntryThr  DropMin  Hold   Total    WR%    ΔWR    SL→TP  SL→SL  TP→SL  Skipped  GatedWR_antes GatedWR_dps');
  console.log('  ' + '─'.repeat(88));

  // Ordenar por ΔWR descendente
  results.sort((a, b) => (b.wr - b.wr) || (a.tp_to_sl - b.tp_to_sl));

  for (const r of results) {
    const delta = (r.wr - baseWr).toFixed(2);
    const sign  = parseFloat(delta) >= 0 ? '+' : '';
    console.log(
      `  ${String(r.entry_thr).padEnd(10)}${String(r.drop_min).padEnd(9)}${String(r.hold_bars).padEnd(7)}` +
      `${String(r.total).padStart(6)}   ${r.wr.toFixed(1).padStart(5)}%  ${sign}${delta}%` +
      `  ${String(r.sl_to_tp).padStart(6)} ${String(r.sl_to_sl).padStart(6)} ${String(r.tp_to_sl).padStart(6)}` +
      `  ${String(r.skipped).padStart(7)}` +
      `  ${r.gated_wr_before.toFixed(1)}%       ${r.gated_wr_after.toFixed(1)}%`
    );
  }

  // Destacar la mejor combinación (mayor ΔWR con menor daño)
  const best = results.reduce((a, b) => {
    // Score: WR improvement - (tp_to_sl penalty) / total
    const scoreA = (a.wr - baseWr) - (a.tp_to_sl / a.total * 100);
    const scoreB = (b.wr - baseWr) - (b.tp_to_sl / b.total * 100);
    return scoreA > scoreB ? a : b;
  });

  console.log(`\n  ★ Mejor combinación (mayor ΔWR - daño):`);
  console.log(`    entry_thr=${best.entry_thr}, drop_min=${best.drop_min}, hold_bars=${best.hold_bars}`);
  console.log(`    WR: ${baseWr.toFixed(1)}% → ${best.wr.toFixed(1)}% (${(best.wr - baseWr) >= 0 ? '+' : ''}${(best.wr - baseWr).toFixed(2)}%)`);
  console.log(`    SL→TP: ${best.sl_to_tp}  |  SL→SL: ${best.sl_to_sl}  |  TP→SL: ${best.tp_to_sl}  |  Skipped: ${best.skipped}`);
  console.log(`    Gated WR: antes ${best.gated_wr_before.toFixed(1)}% → después ${best.gated_wr_after.toFixed(1)}%`);

  console.log(`\n${'═'.repeat(90)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
