/**
 * tests/vav-rescue/vav-feature-matrix.ts
 *
 * Matriz de features VAV — ¿cuáles señales VAV vetadas tienen edge real?
 *
 * Toma los 196.936 VAV descartados por el gate productivo (anchorFired=false,
 * rsi1hNorm>40) y construye una matriz cruzada de cada variable vs WR.
 *
 * Variables analizadas:
 *   1. RSI peak (m1Rsi)        — hipótesis: ≥75 puede tener edge aunque sea VAV
 *   2. RSI 1h                  — contexto macro en 1h
 *   3. rsiSlope3               — velocidad de subida al pico (3 velas previas)
 *   4. wickRatio               — wick superior del pico / rango total
 *   5. peakCount               — picos previos en las últimas 20 velas
 *   6. distanceToBB            — distancia del precio a la BB superior 15m
 *   7. S1 4h                   — alineación con tendencia estructural 4h
 *   8. hInWindow               — timing dentro de la ventana 4h
 *   9. Dirección               — SHORT vs LONG
 *  10. Cruce RSI peak × rsi1h  — combinación más prometedora al final
 *
 * Solo VAV vetados (anchorFired=false && rsi1hNorm > 40).
 * Los VAV rescue (rsi1hNorm≤40) ya están validados — no los incluimos aquí.
 *
 * Universo: 49 símbolos | OOS 2024-06-01 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/vav-rescue/vav-feature-matrix.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { extractFeatures }                      from '../../framework/engine/feature-extractor';
import { evaluateM1A }                          from '../../framework/engine/gates';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../../framework/indicators';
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

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number; tpS: number; slS: number; tpL: number; slL: number }
const mkB = (): B => ({ tp: 0, sl: 0, open: 0, tpS: 0, slS: 0, tpL: 0, slL: 0 });
function addB(b: B, result: string, dir: string) {
  if (result === 'TP') {
    b.tp++;
    if (dir === 'SHORT') b.tpS++; else b.tpL++;
  } else if (result === 'SL') {
    b.sl++;
    if (dir === 'SHORT') b.slS++; else b.slL++;
  } else {
    b.open++;
  }
}
const nB   = (b: B) => b.tp + b.sl + b.open;
const wrB  = (b: B) => nB(b) ? (b.tp / nB(b) * 100) : NaN;
const wrS  = (b: B) => (b.tpS + b.slS) ? (b.tpS / (b.tpS + b.slS) * 100) : NaN;
const wrL  = (b: B) => (b.tpL + b.slL) ? (b.tpL / (b.tpL + b.slL) * 100) : NaN;
const fmtB = (b: B, minN = 50) => {
  if (nB(b) < minN) return `─── n=${nB(b)} (insuf)`;
  const wt = wrB(b), ws = wrS(b), wl = wrL(b);
  return `n=${String(nB(b)).padStart(7)}  WR ${wt.toFixed(1)}%  S:${ws.toFixed(1)}%  L:${wl.toFixed(1)}%`;
};

type Grid = Map<string, B>;
const mkGrid = (): Grid => new Map();
function acc(g: Grid, key: string, result: string, dir: string) {
  if (!g.has(key)) g.set(key, mkB());
  addB(g.get(key)!, result, dir);
}

// Grids por variable
const gRsiPeak   = mkGrid();  // RSI peak buckets
const gRsi1h     = mkGrid();  // RSI 1h normalizado buckets
const gSlope3    = mkGrid();  // rsiSlope3 buckets
const gWick      = mkGrid();  // wickRatio buckets
const gPeakCnt   = mkGrid();  // peakCount
const gBBDist    = mkGrid();  // distanceToBBPct buckets
const gS1        = mkGrid();  // S1 4h
const gHinWin    = mkGrid();  // hInWindow
const gDir       = mkGrid();  // SHORT / LONG

// Cruce RSI peak × rsi1hNorm (grid 2D)
const gCross     = mkGrid();  // "rsiPeakBkt|rsi1hBkt"

// Totales
const base = mkB();

// ─── Helpers de buckets ───────────────────────────────────────────────────────

function rsiPeakBkt(v: number, dir: string): string {
  const n = dir === 'SHORT' ? v : 100 - v;
  if (n >= 80) return '≥80';
  if (n >= 75) return '75-80';
  if (n >= 70) return '70-75';
  if (n >= 65) return '65-70';
  return '60-65';
}

function rsi1hBkt(v: number, dir: string): string {
  const n = dir === 'SHORT' ? v : 100 - v;   // normalizado: SHORT=directo, LONG=invertido
  if (n <= 40) return '≤40';
  if (n <= 45) return '41-45';
  if (n <= 50) return '46-50';
  if (n <= 55) return '51-55';
  if (n <= 60) return '56-60';
  return '>60';
}

function slopeBkt(v: number): string {
  if (v >= 6) return '≥6 (muy empinado)';
  if (v >= 4) return '4-6 (empinado)';
  if (v >= 2) return '2-4 (moderado)';
  if (v >= 0) return '0-2 (suave)';
  return '<0 (bajando al pico)';
}

function wickBkt(v: number): string {
  if (v < 0.10) return '<0.10 (casi sin wick)';
  if (v < 0.20) return '0.10-0.20';
  if (v < 0.35) return '0.20-0.35';
  if (v < 0.50) return '0.35-0.50';
  return '≥0.50 (wick dominante)';
}

function bbDistBkt(v: number): string {
  if (v >= 3)  return '≥3% (muy extendido)';
  if (v >= 1)  return '1-3%';
  if (v >= 0)  return '0-1% (tocando BB)';
  return '<0 (por debajo de BB)';
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nVAV Feature Matrix — 49 símbolos — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);
  console.log('  Solo VAV VETADOS (anchorFired=false && rsi1hNorm > 40)\n');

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
    const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, anchorCap: 2 });

    // Pre-calcular arrays para extractFeatures
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = new Array(b4h.length).fill(1) as number[];
    const s1Arr4h   = b4h.map((_: Candle, i: number) => {
      return map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL';
    });
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    let cnt = 0;
    for (const sig of sigs) {
      if (sig.mechanism !== 'M1A') continue;
      if (sig.anchorFired) continue;  // solo VAV

      const ev      = evaluateM1A(sig);
      const rsi1hN  = ev.rsi1hNorm;
      if (rsi1hN <= 40) continue;  // excluir VAV rescue (ya validados)

      // Solo VAV vetados a partir de aquí
      const { result } = simulateTrade(sig, b15m);
      const dir = sig.dir as string;

      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);

      addB(base, result, dir);
      acc(gDir,    dir,                             result, dir);
      acc(gRsiPeak, rsiPeakBkt(sig.m1Rsi, dir),    result, dir);
      acc(gRsi1h,  rsi1hBkt(sig.ctx1h?.rsi ?? 50, dir), result, dir);
      acc(gPeakCnt, String(Math.min(sig.peakCount, 4)) + (sig.peakCount >= 4 ? '+' : ''), result, dir);
      acc(gHinWin, 'h' + sig.hInWindow,             result, dir);
      acc(gS1,     sig.ctx4h?.s1 ?? 'NEUTRAL',      result, dir);

      // Cross rsiPeak × rsi1h (más prometedor)
      acc(gCross,
        `${rsiPeakBkt(sig.m1Rsi, dir)} × rsi1h ${rsi1hBkt(sig.ctx1h?.rsi ?? 50, dir)}`,
        result, dir);

      if (ft) {
        acc(gSlope3, slopeBkt(ft.rsiSlope3 ?? 0),  result, dir);
        acc(gWick,   wickBkt(ft.wickRatio ?? 0.5),  result, dir);
        acc(gBBDist, bbDistBkt(ft.distanceToBBPct ?? 0), result, dir);
      }

      cnt++;
    }
    console.log(`${cnt} VAV vetados`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const bar  = '═'.repeat(78);
  const bar2 = '─'.repeat(78);

  console.log(`\n${bar}`);
  console.log(` VAV VETADOS — Feature Matrix | 49 síms | OOS 2024-06-01 → hoy`);
  console.log(` BASE: ${fmtB(base, 1)}`);
  console.log(bar);

  function printGrid(title: string, g: Grid, order?: string[]) {
    console.log(`\n── ${title} ${bar2.slice(title.length + 4)}`);
    const keys = order ?? [...g.keys()].sort();
    for (const k of keys) {
      const b = g.get(k);
      if (!b) continue;
      const delta = nB(b) >= 50 ? (wrB(b) - wrB(base)).toFixed(1) : '─';
      const sign  = nB(b) >= 50 ? (wrB(b) > wrB(base) ? '\x1b[32m▲' : '\x1b[31m▼') : ' ';
      const reset = '\x1b[0m';
      console.log(`  ${k.padEnd(30)}  ${fmtB(b)}  ${sign}${delta}pp${reset}`);
    }
  }

  printGrid('DIRECCIÓN', gDir, ['SHORT', 'LONG']);

  printGrid('RSI PEAK (normalizado — SHORT directo, LONG invertido)', gRsiPeak, [
    '60-65', '65-70', '70-75', '75-80', '≥80',
  ]);

  printGrid('RSI 1H (normalizado)', gRsi1h, [
    '41-45', '46-50', '51-55', '56-60', '>60',
  ]);

  printGrid('RSI SLOPE 3 (pendiente 3 velas al pico)', gSlope3, [
    '<0 (bajando al pico)', '0-2 (suave)', '2-4 (moderado)', '4-6 (empinado)', '≥6 (muy empinado)',
  ]);

  printGrid('WICK RATIO (wick / rango total)', gWick, [
    '<0.10 (casi sin wick)', '0.10-0.20', '0.20-0.35', '0.35-0.50', '≥0.50 (wick dominante)',
  ]);

  printGrid('PEAK COUNT (picos previos en 20 velas)', gPeakCnt, ['0', '1', '2', '3', '4+']);

  printGrid('DISTANCIA A BB SUPERIOR 15m', gBBDist, [
    '<0 (por debajo de BB)', '0-1% (tocando BB)', '1-3%', '≥3% (muy extendido)',
  ]);

  printGrid('S1 4H (tendencia estructural)', gS1, ['BEAR', 'NEUTRAL', 'BULL']);

  printGrid('H IN WINDOW (hora dentro de ventana 4h)', gHinWin, ['h0', 'h1', 'h2', 'h3']);

  // Cross RSI peak × rsi1h — ordenado por WR descendente (solo n≥200)
  console.log(`\n── CRUCE RSI PEAK × RSI 1H (solo combinaciones con n≥200) ${bar2.slice(55)}`);
  const crossEntries = [...gCross.entries()]
    .filter(([, b]) => nB(b) >= 200)
    .sort((a, b) => wrB(b[1]) - wrB(a[1]));
  for (const [k, b] of crossEntries) {
    const delta = (wrB(b) - wrB(base)).toFixed(1);
    const sign  = wrB(b) > wrB(base) ? '\x1b[32m▲' : '\x1b[31m▼';
    console.log(`  ${k.padEnd(40)}  ${fmtB(b)}  ${sign}${delta}pp\x1b[0m`);
  }

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
