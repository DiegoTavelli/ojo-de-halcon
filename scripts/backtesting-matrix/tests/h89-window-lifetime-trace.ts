/**
 * tests/h89-window-lifetime-trace.ts
 *
 * Traza, vela a vela (1h y 4h), el "tiempo de vida" del régimen que originó
 * cada señal gateada, desde el pico M1 hasta el cierre real del trade
 * (TP/SL/LOCK/OPEN vía sim-1m.ts). No modifica el framework de fondo —
 * usa lookup4h/lookup1h ya existentes en context-builder.ts, que devuelven
 * el contexto vigente en cualquier ts dado. Es 100% diagnóstico.
 *
 * Objetivo del trader: el sistema productivo arma la señal con el régimen
 * 4h/1h del momento del pico, y luego deja la ventana abierta sin volver a
 * chequear ese régimen mientras espera M2/Trigger (confirmado en
 * docs/backtesting-matrix/AUDITORIA-GATES-PRODUCCION-VS-FRAMEWORK.md, sección 2).
 * Esto mide cuán seguido el régimen 4h u 1h ya flipeó en contra ANTES de que
 * el trade cierre, y si esos trades tienen peor WR/EV que los que nunca flipean.
 *
 * Para cada señal imprime, en cada cierre de vela 1h y 4h entre el pico y el
 * cierre del trade:
 *   - ts, S1 (régimen impulse), RSI, slope 1h (si aplica)
 *   - si ese régimen sigue alineado con la dirección del trade (✓/✗ FLIP)
 * Al final: outcome real del trade, primer ts de flip 4h (si hubo), primer
 * ts de flip 1h (si hubo), y lag flip→cierre en minutos.
 *
 * Luego agrega: WR/EV separado entre "nunca flipeó" / "flipeó 1h" / "flipeó 4h"
 * (4h pesa más: si flipeó 4h, se cuenta ahí aunque también haya flipeado 1h).
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import {
  build4hContextMap, build1hContextMap, lookup4h, lookup1h,
  type BarContext4h, type BarContext1h,
} from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

const VERBOSE_SAMPLE = 6; // cuántos trades imprimir vela-a-vela completos

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

/** Régimen 4h alineado con la dirección del trade. */
function regime4hAligned(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): boolean {
  return dir === 'SHORT'
    ? (ctx.s1 === 'BEAR' || ctx.s1 === 'NEUTRAL')
    : (ctx.s1 === 'BULL' || ctx.s1 === 'NEUTRAL');
}

/**
 * Régimen 1h alineado: solo S1, igual que el criterio c0Ok del scanner.
 * El slope (rsi1hSlope4h) es un gate exclusivo de CIMA en producción
 * (checkCimaGateBSlope) — NO aplica a M1A. Se chequea aparte, solo para
 * mechanism==='CIMA', en regime1hSlopeAligned().
 */
function regime1hAligned(ctx: BarContext1h, dir: 'SHORT' | 'LONG'): boolean {
  return dir === 'SHORT'
    ? (ctx.s1 === 'BEAR' || ctx.s1 === 'NEUTRAL')
    : (ctx.s1 === 'BULL' || ctx.s1 === 'NEUTRAL');
}

const SLOT_1H = 3_600_000;
const SLOT_4H = 14_400_000;

function ticksBetween(from: number, to: number, slot: number): number[] {
  const out: number[] = [];
  let t = Math.ceil(from / slot) * slot;
  for (; t <= to; t += slot) out.push(t);
  return out;
}

interface TradeFlipStats {
  outcome: 'TP' | 'SL' | 'LOCK' | 'OPEN';
  pct: number;
  flip4hTs: number | null;
  flip1hTs: number | null;
  exitTs: number;
}

async function main() {
  console.log(`Descargando 4h/1h/15m para ${SYMBOL}...`);
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  console.log(`Descargando velas 1m (caché mensual)...`);
  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  type Tagged = { sig: typeof signals[number]; mechanism: 'M1A' | 'CIMA' };
  const tagged: Tagged[] = [];
  for (const s of signals) {
    if (s.mechanism === 'M1A') {
      if (evaluateM1A(s).gate) tagged.push({ sig: s, mechanism: 'M1A' });
    } else {
      if (evaluateCIMA(s).gate) tagged.push({ sig: s, mechanism: 'CIMA' });
    }
  }
  tagged.sort((a, b) => a.sig.m1Bar.ts - b.sig.m1Bar.ts);
  console.log(`Señales gate-aprobadas: ${tagged.length}\n`);

  const results: TradeFlipStats[] = [];
  let busyUntil = 0;
  let printed = 0;

  for (const { sig } of tagged) {
    if (sig.m1Bar.ts < busyUntil) continue;

    const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS);
    if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') continue;

    const wf = walkForward1m(
      sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
      allBars1m, DEFAULT_SIM_PARAMS,
    );
    const exitTs = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);

    const originTs = sig.m1Bar.ts;
    const dir = sig.dir;

    const ticks1h = ticksBetween(originTs, exitTs, SLOT_1H);
    const ticks4h = ticksBetween(originTs, exitTs, SLOT_4H);

    let flip4hTs: number | null = null;
    let flip1hTs: number | null = null;

    const doPrint = printed < VERBOSE_SAMPLE;
    if (doPrint) {
      console.log(`${'═'.repeat(95)}`);
      console.log(` SEÑAL ${sig.mechanism} ${dir}  origen=${fmtTs(originTs)}  fill=${fmtTs(result.fillTs)}`);
      console.log(`${'═'.repeat(95)}`);
    }

    // Merge cronológico de ticks 1h/4h para imprimir en orden
    const allTicks = [
      ...ticks1h.map((ts) => ({ ts, layer: '1h' as const })),
      ...ticks4h.map((ts) => ({ ts, layer: '4h' as const })),
    ].sort((a, b) => a.ts - b.ts);

    for (const { ts, layer } of allTicks) {
      if (layer === '1h') {
        const ctx = lookup1h(ts, map1h);
        if (!ctx) continue;
        const aligned = regime1hAligned(ctx, dir);
        if (!aligned && flip1hTs === null) flip1hTs = ts;
        if (doPrint) {
          console.log(
            `  [1h] ${fmtTs(ts)}  S1=${ctx.s1.padEnd(8)} RSI=${ctx.rsi.toFixed(1).padStart(5)} ` +
            `slope4h=${isNaN(ctx.rsi1hSlope4h) ? 'NaN' : ctx.rsi1hSlope4h.toFixed(2).padStart(6)}  ` +
            `${aligned ? '✓ alineado' : '✗ FLIP'}`,
          );
        }
      } else {
        const ctx = lookup4h(ts, map4h);
        if (!ctx) continue;
        const aligned = regime4hAligned(ctx, dir);
        if (!aligned && flip4hTs === null) flip4hTs = ts;
        if (doPrint) {
          console.log(
            `  [4h] ${fmtTs(ts)}  S1=${ctx.s1.padEnd(8)} RSI=${ctx.rsi.toFixed(1).padStart(5)}  ` +
            `${aligned ? '✓ alineado' : '✗✗ FLIP 4h'}`,
          );
        }
      }
    }

    const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
    const tpPct = Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100;
    let pct = 0;
    if (wf.outcome === 'TP') pct = tpPct;
    else if (wf.outcome === 'LOCK') pct = tpPct * DEFAULT_SIM_PARAMS.lockFloorFrac;
    else if (wf.outcome === 'SL') pct = -slPct;

    if (doPrint) {
      const lag4h = flip4hTs ? ((exitTs - flip4hTs) / 60000).toFixed(0) : '-';
      const lag1h = flip1hTs ? ((exitTs - flip1hTs) / 60000).toFixed(0) : '-';
      console.log(
        `\n  RESULTADO: ${wf.outcome}  pct=${pct.toFixed(3)}%  ` +
        `cierre=${fmtTs(exitTs)}  flip4h=${flip4hTs ? fmtTs(flip4hTs) : 'nunca'} (lag ${lag4h}min)  ` +
        `flip1h=${flip1hTs ? fmtTs(flip1hTs) : 'nunca'} (lag ${lag1h}min)\n`,
      );
      printed++;
    }

    if (wf.outcome !== 'OPEN') {
      results.push({ outcome: wf.outcome, pct, flip4hTs, flip1hTs, exitTs });
    }

    busyUntil = exitTs;
  }

  // ── Agregado ────────────────────────────────────────────────────────────
  const groups: Record<string, TradeFlipStats[]> = {
    'NUNCA_FLIPEO':  results.filter((r) => !r.flip4hTs && !r.flip1hTs),
    'FLIPEO_SOLO_1H': results.filter((r) => !r.flip4hTs && r.flip1hTs),
    'FLIPEO_4H':      results.filter((r) => !!r.flip4hTs),
  };

  console.log(`\n${'═'.repeat(95)}`);
  console.log(` AGREGADO — ${SYMBOL} — WR/EV según si el régimen 4h/1h flipeó antes del cierre`);
  console.log(`${'═'.repeat(95)}`);
  for (const [label, arr] of Object.entries(groups)) {
    const n = arr.length;
    const wins = arr.filter((r) => r.outcome === 'TP' || r.outcome === 'LOCK').length;
    const wr = n > 0 ? (wins / n * 100).toFixed(1) : 'N/A';
    const ev = n > 0 ? (arr.reduce((s, r) => s + r.pct, 0) / n).toFixed(3) : 'N/A';
    console.log(`  ${label.padEnd(18)} N=${String(n).padEnd(5)} WR=${wr.padStart(5)}%  EV/trade=${ev}%`);
  }
  console.log(`\n  TOTAL trades cerrados analizados: ${results.length}`);
  console.log(`${'═'.repeat(95)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
