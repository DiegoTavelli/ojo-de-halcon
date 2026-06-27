/**
 * tests/cascade-baseline.ts
 *
 * Valida el mecanismo CASCADE:
 *   shape1h === DESCENDING_PEAKS activo + pico RSI 15m ≥ minPeakRsi + drop ≥ minDrop
 *
 * Preguntas a responder:
 *   1. ¿El shape1h DESCENDING_PEAKS por sí solo discrimina? (WR CASCADE vs todos los picos ≥48)
 *   2. ¿El RSI mínimo del pico importa? (sweep 48 / 50 / 53 / 55)
 *   3. ¿Cómo se superpone con APEX-SINGLE y ZONE? (¿hay solapamiento?)
 *
 * Símbolos: 5 para velocidad (SOL ETH BNB ADA XRP)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { scanCascade }                          from '../framework/engine/new-mechanism-scanners';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'ADAUSDT', 'XRPUSDT'];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const SLOT_1H = 3_600_000;

// RSI peak mínimos a sweepear para CASCADE
const MIN_PEAK_RSI_OPTIONS = [48, 50, 53, 55];

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

// Acumuladores
const cascadeByThresh: Map<number, Acc> = new Map(
  MIN_PEAK_RSI_OPTIONS.map(t => [t, mkAcc()])
);
// Baseline: todos los picos ≥48 con drop ≥5pp (sin filtro shape1h)
const allPeaksBaseline = mkAcc();
// Comparación con APEX-SINGLE (M1A) y ZONE (CIMA) del mismo universo
const apexBaseline = mkAcc();
const zoneBaseline = mkAcc();

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h   = build4hContextMap(b4h);
    const map1h   = build1hContextMap(b1h);
    const rsi15m  = calcWilderRsi(b15m.map((c: Candle) => c.c), 14);
    const rsi1hArr = calcWilderRsi(b1h.map((c: Candle) => c.c), 14);

    // ── Precomputar shape 1h UNA VEZ ─────────────────────────────────────
    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal:  5.0,
      zigzagMinBars:      2,
      overboughtThresh:   60,
      oversoldThresh:     40,
      trajectoryLookback: 20,
    });

    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    // ── Baseline APEX-SINGLE y ZONE ───────────────────────────────────────
    const allSigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
    for (const sig of allSigs) {
      const { result } = simulateTrade(sig, b15m);
      if (sig.mechanism === 'M1A')  addR(apexBaseline, result);
      if (sig.mechanism === 'CIMA') addR(zoneBaseline, result);
    }

    // ── Baseline: todos los picos 15m ≥48 con drop ≥5pp (sin shape1h) ───
    // Reutilizamos CASCADE con minPeakRsi=48 pero sin filtro de shape
    // Lo hacemos manualmente para no modificar el scanner
    const baselineSigs = scanCascade(b15m, rsi15m, map4h, map1h, {
      from:        FROM,
      to:          TO,
      minPeakRsi:  48,
      minDrop:     5,
      shapeIdx1h:  (_idx) => ({ shape: 'DESCENDING_PEAKS' as const, trajectory: 'FROM_ABOVE' as const, pivotCount: 2 }), // siempre true — baseline sin filtro shape
      ts1hToIdx,
    });
    for (const sig of baselineSigs) {
      const { result } = simulateTrade(sig as any, b15m);
      addR(allPeaksBaseline, result);
    }

    // ── CASCADE con filtro shape1h DESCENDING_PEAKS ───────────────────────
    for (const minPeakRsi of MIN_PEAK_RSI_OPTIONS) {
      const acc  = cascadeByThresh.get(minPeakRsi)!;
      const sigs = scanCascade(b15m, rsi15m, map4h, map1h, {
        from:       FROM,
        to:         TO,
        minPeakRsi,
        minDrop:    5,
        shapeIdx1h,
        ts1hToIdx,
      });
      for (const sig of sigs) {
        const { result } = simulateTrade(sig as any, b15m);
        addR(acc, result);
      }
    }

    console.log(`ok`);
  }

  // ── Output ────────────────────────────────────────────────────────────────
  const SEP = '─'.repeat(72);
  console.log(`\n${'═'.repeat(72)}`);
  console.log(` REFERENCIAS`);
  console.log(`${'═'.repeat(72)}`);
  console.log(` APEX-SINGLE (M1A):         WR ${wrA(apexBaseline).toFixed(1)}%  n=${nA(apexBaseline)}`);
  console.log(` ZONE (CIMA):               WR ${wrA(zoneBaseline).toFixed(1)}%  n=${nA(zoneBaseline)}`);
  console.log(` Todos los picos 15m ≥48:   WR ${wrA(allPeaksBaseline).toFixed(1)}%  n=${nA(allPeaksBaseline)}  (sin filtro shape1h)`);

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` CASCADE — sweep minPeakRsi (shape1h = DESCENDING_PEAKS + drop ≥5pp)`);
  console.log(`${'═'.repeat(72)}`);
  console.log(` minPeak  │    n  │   WR   │  delta vs todos picos ≥48  │  delta vs APEX`);
  console.log(SEP);

  const baseWr  = wrA(allPeaksBaseline);
  const apexWr  = wrA(apexBaseline);

  for (const minPeakRsi of MIN_PEAK_RSI_OPTIONS) {
    const acc    = cascadeByThresh.get(minPeakRsi)!;
    const n      = nA(acc);
    const wr     = wrA(acc);
    if (n < 10) {
      console.log(` ≥${String(minPeakRsi).padStart(3)}      │ ${String(n).padStart(5)} │   —    │  (insuficiente n)`);
      continue;
    }
    const d1 = wr - baseWr;
    const d2 = wr - apexWr;
    const mk = (d: number) => Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    console.log(
      ` ≥${String(minPeakRsi).padStart(3)}      │ ${String(n).padStart(5)} │ ${wr.toFixed(1)}%  │` +
      `  ${(d1 >= 0 ? '+' : '')}${d1.toFixed(1)}pp${mk(d1)}                    │` +
      `  ${(d2 >= 0 ? '+' : '')}${d2.toFixed(1)}pp${mk(d2)}`
    );
  }

  console.log(`\n◄ delta ≥5pp  · delta ≥3pp`);
  console.log('');
}

main().catch(console.error);
