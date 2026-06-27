/**
 * tests/apex-double-sweep.ts
 *
 * Valida APEX-DOUBLE (Wilder failure swing real: dos picos + neckline V1 break)
 * contra el baseline APEX-SINGLE en los mismos símbolos.
 *
 * Sweep de parámetros:
 *   windowBars:  20 / 30 / 40 / 60  ← cuántas barras hacia atrás buscar P1
 *   minP1Rsi:    60 / 65             ← P1 debe ser más extremo
 *   minP2Rsi:    55 / 58             ← P2 puede ser más moderado
 *
 * Para cada combinación muestra:
 *   n | WR | WR APEX-SINGLE (baseline) | delta | necklineDistance promedio
 *
 * Símbolos: 5 para velocidad (SOL ETH BNB ADA XRP)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { scanApexDouble }                       from '../framework/engine/new-mechanism-scanners';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'ADAUSDT', 'XRPUSDT'];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;

// Parámetros a sweepear
const WINDOWS:     number[] = [20, 30, 40, 60];
const MIN_P1_RSI:  number[] = [60, 65];
const MIN_P2_RSI:  number[] = [55, 58];
const BREAK_LOOK  = 10;   // barras máximas para detectar el break de V1 tras P2

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

interface Config { windowBars: number; minP1Rsi: number; minP2Rsi: number; }
const results: Map<string, Acc> = new Map();
const configs: Config[] = [];

// Generar todas las combinaciones
for (const w of WINDOWS)
  for (const p1 of MIN_P1_RSI)
    for (const p2 of MIN_P2_RSI) {
      const key = `w${w}_p1${p1}_p2${p2}`;
      configs.push({ windowBars: w, minP1Rsi: p1, minP2Rsi: p2 });
      results.set(key, mkAcc());
    }

// Baseline APEX-SINGLE
const apexBaseline = mkAcc();

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const rsi15m = calcWilderRsi(b15m.map((c: Candle) => c.c), 14);

    // ── Baseline APEX-SINGLE (M1A) ────────────────────────────────────────
    const apexSigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of apexSigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(apexBaseline, result);
    }

    // ── Sweep APEX-DOUBLE ─────────────────────────────────────────────────
    for (const cfg of configs) {
      const key  = `w${cfg.windowBars}_p1${cfg.minP1Rsi}_p2${cfg.minP2Rsi}`;
      const acc  = results.get(key)!;

      const sigs = scanApexDouble(b15m, rsi15m, map4h, map1h, {
        from:             FROM,
        to:               TO,
        windowBars:       cfg.windowBars,
        minP1Rsi:         cfg.minP1Rsi,
        minP2Rsi:         cfg.minP2Rsi,
        breakLookforward: BREAK_LOOK,
      });

      for (const sig of sigs) {
        const { result } = simulateTrade(sig as any, b15m);
        addR(acc, result);
      }
    }

    console.log(`ok (${apexSigs.length} APEX-SINGLE)`);
  }

  // ── Output ────────────────────────────────────────────────────────────────
  const SEP = '─'.repeat(72);
  const baseWr = wrA(apexBaseline);
  console.log(`\n${'═'.repeat(72)}`);
  console.log(` APEX-SINGLE baseline: WR ${baseWr.toFixed(1)}%  n=${nA(apexBaseline)}`);
  console.log(`${'═'.repeat(72)}`);

  console.log(`\nSWEEP APEX-DOUBLE (breakLookforward=${BREAK_LOOK})\n`);
  console.log(` win  p1   p2  │    n  │   WR   │  delta vs APEX-SINGLE`);
  console.log(SEP);

  // Ordenar por WR descendente
  const sorted = configs
    .map(cfg => {
      const key = `w${cfg.windowBars}_p1${cfg.minP1Rsi}_p2${cfg.minP2Rsi}`;
      const acc = results.get(key)!;
      return { cfg, acc, wr: wrA(acc), n: nA(acc) };
    })
    .filter(r => r.n >= 30)
    .sort((a, b) => b.wr - a.wr);

  for (const { cfg, acc, wr, n } of sorted) {
    const delta = wr - baseWr;
    const mark  = Math.abs(delta) >= 5 ? ' ◄' : Math.abs(delta) >= 3 ? ' ·' : '';
    console.log(
      ` ${String(cfg.windowBars).padStart(3)}  ${cfg.minP1Rsi}  ${cfg.minP2Rsi}  │` +
      ` ${String(n).padStart(5)} │` +
      ` ${wr.toFixed(1)}%  │` +
      `  ${(delta >= 0 ? '+' : '')}${delta.toFixed(1)}pp${mark}`
    );
  }

  // También mostrar configs con n<30 como informativas
  const lowN = configs
    .map(cfg => {
      const key = `w${cfg.windowBars}_p1${cfg.minP1Rsi}_p2${cfg.minP2Rsi}`;
      const acc = results.get(key)!;
      return { cfg, acc, n: nA(acc) };
    })
    .filter(r => r.n > 0 && r.n < 30);

  if (lowN.length > 0) {
    console.log(`\n(configs con n<30 — sin WR estadístico):`);
    for (const { cfg, n } of lowN) {
      console.log(`  w=${cfg.windowBars} p1=${cfg.minP1Rsi} p2=${cfg.minP2Rsi}  n=${n}`);
    }
  }

  console.log(`\n◄ delta ≥5pp  · delta ≥3pp`);
  console.log('');
}

main().catch(console.error);
