/**
 * tests/anchor-extension/anchor-cap-by-candle.ts
 *
 * ¿Qué WR tiene el drop de 5pp que confirma en vela 3, 4, 5, 6, 7, 8?
 *
 * Contexto:
 *   En producción anchorCap=2: el drop puede acumularse en hasta 2 velas 15m
 *   después del pico M1. Las velas 3+ no se consideran.
 *
 *   Este test extiende el cap hasta 8 y aísla las señales que SOLO aparecen
 *   en cada cap incremental — es decir, señales que el drop confirmó exactamente
 *   en esa vela y no antes. Así el WR por vela es puro, no acumulado.
 *
 * Metodología:
 *   cap=2 → señales base (velas 1-2)
 *   cap=3 → señales nuevas = cap3 minus cap2 (exactamente vela 3)
 *   cap=4 → señales nuevas = cap4 minus cap3 (exactamente vela 4)
 *   ...hasta cap=8
 *
 *   Las señales se identifican por (symbol + ts + dir) para hacer la diferencia.
 *
 * Gate: evaluateM1A(sig).gate — idéntico al productivo (anchorFired o VAV rescue)
 * Universo: 49 símbolos | OOS 2024-06-01 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/anchor-extension/anchor-cap-by-candle.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A }                          from '../../framework/engine/gates';
import type { Candle }                          from '../../framework/indicators';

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

const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const MAX_CAP = 8;

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number; tpS: number; slS: number; tpL: number; slL: number }
const mkB  = (): B => ({ tp: 0, sl: 0, open: 0, tpS: 0, slS: 0, tpL: 0, slL: 0 });
function addB(b: B, result: string, dir: string) {
  if (result === 'TP')       { b.tp++;   if (dir==='SHORT') b.tpS++; else b.tpL++; }
  else if (result === 'SL')  { b.sl++;   if (dir==='SHORT') b.slS++; else b.slL++; }
  else                       { b.open++; }
}
const nB  = (b: B) => b.tp + b.sl + b.open;
const wrB = (b: B) => nB(b)  ? (b.tp / nB(b)  * 100) : NaN;
const wrS = (b: B) => (b.tpS+b.slS) ? (b.tpS / (b.tpS+b.slS) * 100) : NaN;
const wrL = (b: B) => (b.tpL+b.slL) ? (b.tpL / (b.tpL+b.slL) * 100) : NaN;
const nS  = (b: B) => b.tpS + b.slS;
const nL  = (b: B) => b.tpL + b.slL;

// Buckets por vela exacta: índice 0=base(cap2), 1=vela3, 2=vela4, ..., 6=vela8
// caps[i] = acumulado del cap (2+i). delta[i] = señales nuevas en cap(3+i).
const capBuckets: B[] = Array.from({ length: MAX_CAP - 1 }, () => mkB()); // cap2..cap8
const candleBuckets: B[] = Array.from({ length: MAX_CAP - 2 }, () => mkB()); // vela3..vela8

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nAnchor Cap por Vela — 49 símbolos — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} ...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);

    // Colectar señales para cada cap con su key única (ts+dir)
    // Estructura: capSets[i] = Set de keys para cap(2+i)
    const capSets: Map<string, { result: string; dir: string }>[] = [];

    for (let capIdx = 0; capIdx < MAX_CAP - 1; capIdx++) {
      const cap  = 2 + capIdx;
      const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, anchorCap: cap });
      const m    = new Map<string, { result: string; dir: string }>();

      for (const sig of sigs) {
        if (sig.mechanism !== 'M1A') continue;
        const ev = evaluateM1A(sig);
        if (!ev.gate || !sig.anchorFired) continue;  // solo ANCHOR que pasa gate

        const key    = `${b15m[sig.m1Idx].ts}_${sig.dir}`;
        const result = simulateTrade(sig, b15m).result;
        m.set(key, { result, dir: sig.dir });
      }

      capSets.push(m);
    }

    // Acumular cap2 (base)
    for (const [, v] of capSets[0]) addB(capBuckets[0], v.result, v.dir);

    // Para cada cap adicional, encontrar las señales NUEVAS (delta)
    for (let i = 1; i < MAX_CAP - 1; i++) {
      const prev = capSets[i - 1];
      const curr = capSets[i];
      let symCnt = 0;
      for (const [key, v] of curr) {
        if (!prev.has(key)) {
          addB(capBuckets[i], v.result, v.dir);
          addB(candleBuckets[i - 1], v.result, v.dir);  // vela (i+2)
          symCnt++;
        }
      }
      // También añadir previas al bucket acumulado del cap
      for (const [, v] of prev) addB(capBuckets[i], v.result, v.dir);
    }

    const totalSym = nB(capBuckets[MAX_CAP - 2]);
    console.log(`${nB(capBuckets[0])} base | +${nB(capBuckets[MAX_CAP-2]) - nB(capBuckets[0])} extensión`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const bar = '═'.repeat(80);

  console.log(`\n${bar}`);
  console.log(` ANCHOR POR VELA EXACTA — M1A | 49 símbolos | OOS 2024-06-01 → hoy`);
  console.log(bar);

  // Formato con n, WR total, SHORT, LONG
  function fmtRow(b: B, minN = 30): string {
    if (nB(b) < minN) return `─── n=${nB(b)} (insuf)`;
    const wt = wrB(b).toFixed(1);
    const ws = nS(b) >= 10 ? wrS(b).toFixed(1)+'%' : '─';
    const wl = nL(b) >= 10 ? wrL(b).toFixed(1)+'%' : '─';
    return `n=${String(nB(b)).padStart(7)}  WR ${wt}%  SHORT ${ws} (n=${nS(b)})  LONG ${wl} (n=${nL(b)})`;
  }

  console.log(`\n── ACUMULADO POR CAP (base + todas las velas hasta ese cap) ──────────────`);
  console.log(`  cap=2 (producción actual)  : ${fmtRow(capBuckets[0])}`);
  for (let i = 1; i < MAX_CAP - 1; i++) {
    const cap = 2 + i;
    console.log(`  cap=${cap}                      : ${fmtRow(capBuckets[i])}`);
  }

  console.log(`\n── VELA EXACTA (señales que SOLO entraron en esa vela, no en cap anterior) `);
  console.log(`  vela 1-2  (cap=2 base)     : ${fmtRow(capBuckets[0])}`);
  for (let i = 0; i < MAX_CAP - 2; i++) {
    const candle = 3 + i;
    const b      = candleBuckets[i];
    const delta  = nB(b) >= 30
      ? ` [${(wrB(b) - wrB(capBuckets[0])).toFixed(1)}pp vs base]`
      : '';
    console.log(`  vela ${candle} exacta              : ${fmtRow(b)}${delta}`);
  }

  console.log(`\n── RESUMEN DE TENDENCIA ──────────────────────────────────────────────────`);
  console.log(`  Cada vela adicional agrega señales con WR más bajo?`);
  const base = wrB(capBuckets[0]);
  for (let i = 0; i < MAX_CAP - 2; i++) {
    const b = candleBuckets[i];
    if (nB(b) < 30) { console.log(`  vela ${3+i}: n insuficiente`); continue; }
    const arrow = wrB(b) >= base ? '▲' : '▼';
    console.log(`  vela ${3+i}: WR ${wrB(b).toFixed(1)}%  ${arrow}${Math.abs(wrB(b)-base).toFixed(1)}pp vs base`);
  }

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
