/**
 * tests/cardwell-baseline.ts
 *
 * Valida el mecanismo CARDWELL (Negative Reversal):
 *   precio 15m alcanza HIGH ≥ HIGH previo (igual o más alto)
 *   + RSI en ese HIGH < RSI del HIGH previo - minRsiDivGap
 *
 * Andrew Cardwell: cuando el precio hace nuevo máximo pero el RSI no acompaña,
 * el momentum está agotado aunque el precio siga subiendo.
 *
 * Preguntas:
 *   1. ¿WR base de CARDWELL supera al baseline APEX-SINGLE?
 *   2. ¿El minRsiDivGap importa? (sweep 2 / 3 / 5 / 8 pp)
 *   3. ¿La ventana de búsqueda importa? (sweep 20 / 30 / 40 barras)
 *   4. ¿Se superpone con APEX-SINGLE o ZONE? (¿hay solapamiento real?)
 *
 * Símbolos: 5 para velocidad (SOL ETH BNB ADA XRP)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { scanCardwell }                         from '../framework/engine/new-mechanism-scanners';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'ADAUSDT', 'XRPUSDT'];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;

// Parámetros a sweepear
const WINDOWS:     number[] = [20, 30, 40];
const RSI_GAPS:    number[] = [2, 3, 5, 8];
const PRICE_GAP   = 0;   // fijo: precio debe ser ≥ prevHigh (0% = mismo nivel ok)
const MIN_PEAK_RSI = 55;  // RSI mínimo para ambos picos

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

interface Config { windowBars: number; minRsiDivGap: number; }
const configs: Config[] = [];
const results: Map<string, Acc> = new Map();

for (const w of WINDOWS)
  for (const g of RSI_GAPS) {
    const key = `w${w}_g${g}`;
    configs.push({ windowBars: w, minRsiDivGap: g });
    results.set(key, mkAcc());
  }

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

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const rsi15m = calcWilderRsi(b15m.map((c: Candle) => c.c), 14);

    // ── Baselines APEX-SINGLE y ZONE ──────────────────────────────────────
    const allSigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
    for (const sig of allSigs) {
      const { result } = simulateTrade(sig, b15m);
      if (sig.mechanism === 'M1A')  addR(apexBaseline, result);
      if (sig.mechanism === 'CIMA') addR(zoneBaseline, result);
    }

    // ── Sweep CARDWELL ────────────────────────────────────────────────────
    for (const cfg of configs) {
      const key  = `w${cfg.windowBars}_g${cfg.minRsiDivGap}`;
      const acc  = results.get(key)!;

      const sigs = scanCardwell(b15m, rsi15m, map4h, map1h, {
        from:            FROM,
        to:              TO,
        windowBars:      cfg.windowBars,
        minPeakRsi:      MIN_PEAK_RSI,
        minRsiDivGap:    cfg.minRsiDivGap,
        minPriceGapPct:  PRICE_GAP,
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
  const apexWr = wrA(apexBaseline);
  const zoneWr = wrA(zoneBaseline);

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` REFERENCIAS`);
  console.log(`${'═'.repeat(72)}`);
  console.log(` APEX-SINGLE (M1A):  WR ${apexWr.toFixed(1)}%  n=${nA(apexBaseline)}`);
  console.log(` ZONE (CIMA):        WR ${zoneWr.toFixed(1)}%  n=${nA(zoneBaseline)}`);

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` CARDWELL sweep (minPeakRsi=${MIN_PEAK_RSI}, priceGap≥${PRICE_GAP}%)`);
  console.log(`${'═'.repeat(72)}`);
  console.log(` win  gap  │    n  │   WR   │  delta vs APEX-SINGLE`);
  console.log(SEP);

  const sorted = configs
    .map(cfg => {
      const key = `w${cfg.windowBars}_g${cfg.minRsiDivGap}`;
      const acc = results.get(key)!;
      return { cfg, acc, wr: wrA(acc), n: nA(acc) };
    })
    .filter(r => r.n >= 20)
    .sort((a, b) => b.wr - a.wr);

  for (const { cfg, wr, n } of sorted) {
    const delta = wr - apexWr;
    const mark  = Math.abs(delta) >= 5 ? ' ◄' : Math.abs(delta) >= 3 ? ' ·' : '';
    console.log(
      ` ${String(cfg.windowBars).padStart(3)}   ${String(cfg.minRsiDivGap).padStart(3)}  │` +
      ` ${String(n).padStart(5)} │` +
      ` ${wr.toFixed(1)}%  │` +
      `  ${(delta >= 0 ? '+' : '')}${delta.toFixed(1)}pp${mark}`
    );
  }

  const lowN = configs
    .map(cfg => ({ cfg, n: nA(results.get(`w${cfg.windowBars}_g${cfg.minRsiDivGap}`)!) }))
    .filter(r => r.n > 0 && r.n < 20);

  if (lowN.length > 0) {
    console.log(`\n(configs con n<20):`);
    for (const { cfg, n } of lowN) {
      console.log(`  w=${cfg.windowBars} gap=${cfg.minRsiDivGap}pp  n=${n}`);
    }
  }

  console.log(`\n◄ delta ≥5pp  · delta ≥3pp`);
  console.log('');
}

main().catch(console.error);
