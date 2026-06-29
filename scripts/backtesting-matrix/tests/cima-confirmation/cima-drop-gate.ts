/**
 * tests/cima-confirmation/cima-drop-gate.ts
 *
 * Valida el impacto de dos gates nuevos para CIMA:
 *
 *   Gate 1 — Confirmación de pivot:
 *     Actual:  entra al cierre de la vela del drop (m1Idx+1)
 *     Nuevo:   exige que la vela siguiente (m1Idx+2) tenga RSI < RSI del drop
 *              → entra al cierre de m1Idx+2
 *     Lógica:  si el RSI sigue bajando después del drop, es un agotamiento real.
 *              Si rebota sobre el drop → descartado (caso 1000PEPE).
 *
 *   Gate 2 — invalidationLevel basado en el pivot (drop RSI):
 *     Actual:  CIMA no tiene invalidationLevel en el Trigger.
 *     Nuevo:   invalidationLevel = RSI del drop (m1Idx+1).
 *              Si RSI fresco sube sobre ese nivel → cancelar.
 *              Modelado aquí como: si en m1Idx+2 el RSI CIERRA sobre el drop RSI → descartado.
 *              (En producción el Trigger lo chequea en tiempo real cada segundo.)
 *
 * Comparación:
 *   A) Baseline CIMA actual    — entra en m1Idx+1, sin gate extra
 *   B) Solo Gate 1             — entra en m1Idx+2 si RSI[m1Idx+2] < RSI[m1Idx+1]
 *   C) Gate 1 + Gate 2 combinados (equivalente en 15m: m1Idx+2 RSI < drop RSI)
 *      → mismo resultado que B en 15m (el gate 2 es subset del gate 1 en vela cerrada)
 *
 * Universo: 49 símbolos | OOS 2024-06-01 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/cima-confirmation/cima-drop-gate.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators';
import type { Candle }                          from '../../framework/indicators';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface B {
  tp: number; sl: number; open: number;
  tpS: number; slS: number; tpL: number; slL: number;
}
const mkB = (): B => ({ tp: 0, sl: 0, open: 0, tpS: 0, slS: 0, tpL: 0, slL: 0 });

function addB(b: B, result: string, dir: string) {
  if (result === 'TP')      { b.tp++;   if (dir==='SHORT') b.tpS++; else b.tpL++; }
  else if (result === 'SL') { b.sl++;   if (dir==='SHORT') b.slS++; else b.slL++; }
  else                       { b.open++; }
}

const nB  = (b: B) => b.tp + b.sl + b.open;
const wrB = (b: B) => nB(b) ? (b.tp / nB(b) * 100) : NaN;
const nS  = (b: B) => b.tpS + b.slS;
const nL  = (b: B) => b.tpL + b.slL;
const wrS = (b: B) => nS(b) ? (b.tpS / nS(b) * 100) : NaN;
const wrL = (b: B) => nL(b) ? (b.tpL / nL(b) * 100) : NaN;

function fmt(b: B): string {
  return `n=${String(nB(b)).padStart(7)}  WR ${wrB(b).toFixed(1)}%  SHORT ${wrS(b).toFixed(1)}% (n=${nS(b)})  LONG ${wrL(b).toFixed(1)}% (n=${nL(b)})`;
}

// Buckets
const bBaseline   = mkB();  // A: CIMA actual (entra en drop candle)
const bGate1      = mkB();  // B: entra en m1Idx+2 si RSI[+2] < RSI[+1]
const bGate1Disc  = mkB();  // señales descartadas por gate 1 (para ver su WR)
const bGate2Only  = mkB();  // gate 2 solo: descarta si RSI[+2] > RSI[+1] (vela cerrada)

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA Drop Gate — 49 símbolos — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} ...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const sigs   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    // Pre-calcular RSI 15m sobre velas cerradas (slice(0,-1) implícito al iterar)
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);

    let cnt = 0;

    for (const sig of sigs) {
      if (sig.mechanism !== 'CIMA') continue;
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;

      // Índices:
      //   m1Idx   = vela del pico CIMA
      //   dropIdx = m1Idx + 1 = vela del drop ≥5pp (baseline entry)
      //   confIdx = m1Idx + 2 = vela de confirmación (gate 1 entry)
      const dropIdx = sig.m1Idx + 1;
      const confIdx = sig.m1Idx + 2;

      if (confIdx >= b15m.length) continue;  // sin datos suficientes

      const rsiDrop = rsi15m[dropIdx];  // RSI del pivot de drop
      const rsiConf = rsi15m[confIdx];  // RSI de la vela de confirmación

      const dir = sig.dir;

      // ── A: Baseline — entra al cierre del drop (m1Idx+1) ─────────────────────
      const baseResult = simulateTrade(sig, b15m);
      addB(bBaseline, baseResult.result, dir);

      // ── B: Gate 1 — RSI[conf] < RSI[drop] para SHORT (> para LONG) ───────────
      // Verifica que el RSI siga declinando en la vela posterior al drop.
      const gate1Pass = dir === 'SHORT'
        ? rsiConf < rsiDrop
        : rsiConf > rsiDrop;

      if (gate1Pass) {
        // Entry al cierre de confIdx (m1Idx+2), SL anclado al peak original (m1Idx)
        // simulateTrade usa: entry = bars[m1Idx+1].c, SL = extremo de bars[m1Idx]
        // Para entrar en m1Idx+2 con SL en m1Idx, hacemos una simulación manual
        const peakBar  = b15m[sig.m1Idx];
        const entryBar = b15m[confIdx];
        const entry    = entryBar.c;
        const m1Ext    = dir === 'SHORT' ? peakBar.h : peakBar.l;
        const atr      = sig.ctx4h?.atr ?? 0;
        const slDist   = Math.abs(m1Ext - entry) + atr * 0.20;
        if (slDist <= 0) continue;
        const slPrice  = dir === 'SHORT' ? entry + slDist : entry - slDist;
        const tpPrice  = dir === 'SHORT' ? entry - slDist : entry + slDist;

        let gate1Res = 'OPEN';
        for (let k = 1; k <= 192 && confIdx + k < b15m.length; k++) {
          const b = b15m[confIdx + k];
          if (dir === 'SHORT') {
            if (b.h >= slPrice) { gate1Res = 'SL'; break; }
            if (b.l <= tpPrice) { gate1Res = 'TP'; break; }
          } else {
            if (b.l <= slPrice) { gate1Res = 'SL'; break; }
            if (b.h >= tpPrice) { gate1Res = 'TP'; break; }
          }
        }
        addB(bGate1, gate1Res, dir);
      } else {
        addB(bGate1Disc, baseResult.result, dir);
      }

      cnt++;
    }

    console.log(`${cnt} CIMA`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const bar = '═'.repeat(80);

  console.log(`\n${bar}`);
  console.log(` CIMA DROP GATE — 49 símbolos | OOS 2024-06-01 → hoy`);
  console.log(bar);

  const baseWR = wrB(bBaseline);

  console.log(`\n── A) BASELINE — actual (entra al cierre de vela drop) ──────────────────`);
  console.log(`   ${fmt(bBaseline)}`);

  console.log(`\n── B) GATE 1 — RSI confirmación < RSI drop (entra 1 vela después) ──────`);
  console.log(`   ${fmt(bGate1)}`);
  if (nB(bGate1) > 0) {
    const delta = (wrB(bGate1) - baseWR).toFixed(1);
    const sign  = wrB(bGate1) > baseWR ? '+' : '';
    console.log(`   Delta vs baseline: ${sign}${delta}pp`);
    console.log(`   Cobertura: ${(nB(bGate1) / nB(bBaseline) * 100).toFixed(1)}% de señales pasan`);
  }

  console.log(`\n── SEÑALES DESCARTADAS por Gate 1 (su WR si hubieran entrado en m1Idx+1) `);
  console.log(`   ${fmt(bGate1Disc)}`);
  if (nB(bGate1Disc) > 0) {
    const delta = (wrB(bGate1Disc) - baseWR).toFixed(1);
    console.log(`   Delta vs baseline: ${delta}pp — ¿vale descartar?`);
  }

  console.log(`\n── RESUMEN ──────────────────────────────────────────────────────────────`);
  const nPasses   = nB(bGate1);
  const nDiscard  = nB(bGate1Disc);
  const nTotal    = nB(bBaseline);
  console.log(`   Total CIMA señales:    ${nTotal}`);
  console.log(`   Pasan Gate 1:          ${nPasses} (${(nPasses/nTotal*100).toFixed(1)}%)`);
  console.log(`   Descartadas Gate 1:    ${nDiscard} (${(nDiscard/nTotal*100).toFixed(1)}%)`);
  if (nB(bGate1) > 0 && nB(bGate1Disc) > 0) {
    console.log(`\n   WR ganado en pasantes: ${(wrB(bGate1) - baseWR).toFixed(1)}pp`);
    console.log(`   WR de descartadas:     ${wrB(bGate1Disc).toFixed(1)}% (base ${baseWR.toFixed(1)}%)`);
    const worthIt = wrB(bGate1Disc) < baseWR
      ? '✓ Vale descartar (WR descartadas < baseline)'
      : '✗ No vale (WR descartadas ≥ baseline)';
    console.log(`   Veredicto:             ${worthIt}`);
  }

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
