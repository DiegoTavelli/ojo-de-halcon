/**
 * h58-ob1m-exit.ts
 *
 * ¿Salir en el primer CHoCH contrario en 1m mejora el PnL total?
 *
 * ── Contexto ──────────────────────────────────────────────────────────────────
 *
 * Caso WLD 2026-06-27 SHORT:
 *   - Entramos por CIMA, trade válido técnicamente
 *   - ~25 min post-entrada apareció un OB bullish + CHoCH BULLISH en 1m
 *   - En ese punto estábamos levemente en ganancia o en BE
 *   - Si hubiéramos salido → BE o pequeña ganancia en lugar del SL
 *
 * Pregunta: ¿salir en el primer CHoCH interno contrario en 1m
 *            mejora el PnL acumulado en 90 días?
 *
 * ── Mecanismo ─────────────────────────────────────────────────────────────────
 *
 * Después de la entrada, en cada cierre de vela 1m:
 *   - Corremos calcSmc(candles_1m_con_warmup, swingSize, internalSize=3)
 *   - Si el CHoCH más reciente es contrario a la dirección Y es posterior a la entrada
 *     → salida al cierre de esa vela 1m
 *   - Si el TP o SL se alcanza antes del CHoCH → mismo resultado que baseline
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   Eje X (swingSize 1m): [10, 20, 30]
 *     10 = micro (~10 min swing) → muy sensible, sale rápido
 *     30 = macro (~30 min swing) → solo CHoCH de estructuras mayores
 *
 *   Eje Y (minWaitMin): [0, 3, 5]
 *     Minutos mínimos post-entrada antes de monitorear
 *     Evita salidas inmediatas por ruido del primer tick
 *
 * Para cada celda:
 *   - Δ PnL vs baseline (PnL normalizado: TP=+1.0, SL=-1.0, exit_parcial=ganancia/slDist)
 *   - WR con exits anticipados (exit ≥ 0 = "ganado")
 *   - nExits: cuántos trades se cerraron por CHoCH antes de TP/SL
 *   - nCutTP: cuántos TP potenciales se cortaron (exit < +1.0)
 *   - nSavedSL: cuántos SL potenciales se salvaron (exit > -1.0)
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h58-ob1m-exit.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcSmc }                              from '../../framework/engine/smc-engine';
import type { Candle as FwCandle }              from '../../framework/indicators';
import type { Candle as SmcCandle }             from '../../framework/engine/smc-engine';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

const SYMBOLS      = ['SOLUSDT', 'ETHUSDT', 'APTUSDT', 'DOGEUSDT', 'XMRUSDT'];
const TO           = Date.now();
const FROM         = TO - 90 * 86_400_000;
const CTX          = 60 * 86_400_000;
const ATR_MULT     = 0.20;
const MAX_BARS     = 192;         // max velas 15m para TP/SL
const WARMUP_1M    = 300;         // velas 1m de warmup para SMC

// ── Parámetros de la matriz ───────────────────────────────────────────────────

const SWING_SIZES  = [10, 20, 30];
const MIN_WAIT_MIN = [0, 3, 5];
const INT_SIZE     = 3;            // internalSize fijo: micro pivots en 1m

// ── Helpers ───────────────────────────────────────────────────────────────────

function toSmcCandle(c: FwCandle): SmcCandle {
  const ts = c.ts < 1e12 ? c.ts * 1000 : c.ts;
  return { time: ts, open: c.o, high: c.h, low: c.l, close: c.c };
}

/** Normaliza PnL de un cierre anticipado */
function calcExitPnl(
  dir:   'SHORT' | 'LONG',
  entry: number,
  exitP: number,
  slDist: number,
): number {
  const move = dir === 'SHORT' ? (entry - exitP) : (exitP - entry);
  return move / slDist; // +1.0 = TP, -1.0 = SL, 0 = BE
}

// ── Estructura de resultado ───────────────────────────────────────────────────

interface Cell {
  pnl:      number;
  wins:     number;   // exit_pnl ≥ 0
  losses:   number;   // exit_pnl < 0
  nExits:   number;   // trades cerrados por CHoCH (antes de TP/SL natural)
  nCutTP:   number;   // exits que interrumpieron un TP potencial
  nSavedSL: number;   // exits que evitaron un SL
  nNoChoch: number;   // trades sin CHoCH → igual que baseline
}
const mkCell = (): Cell => ({ pnl:0, wins:0, losses:0, nExits:0, nCutTP:0, nSavedSL:0, nNoChoch:0 });

interface TradeResult {
  result:    'TP' | 'SL';
  baselinePnl: number;
}

// ── Encontrar primer CHoCH contrario en 1m post-entrada ───────────────────────
//
// Corre calcSmc en un slice creciente de velas 1m. Se detiene en el primer
// CHoCH contrario a la dirección que aparezca después de entryTs.
// Devuelve {barIdx, exitPrice} o null si no hay.
//
// Para minimizar el O(n²): se detiene en cuanto detecta el primer hit.
// En promedio con swingSize=20 y datos reales el CHoCH aparece en ~20-40 bars.

function findFirstContraryChoch(
  smcCandles: SmcCandle[],    // warmup + post-entrada, oldest first
  entryTs:    number,         // ms del cierre de la vela de entrada (trigger bar)
  tradeEndTs: number,         // ms cuando el trade se resuelve (TP o SL) — NO buscar más allá
  dir:        'SHORT' | 'LONG',
  swingSize:  number,
  minWaitMs:  number,
): { barIdx: number; exitPrice: number } | null {
  // Encontrar el índice de la vela de entrada en smcCandles
  const entryIdx = smcCandles.findIndex(c => c.time >= entryTs);
  if (entryIdx < 0) return null;

  const startSearchTs = entryTs + minWaitMs;
  // Solo buscar dentro del tiempo de vida del trade
  const endIdx = smcCandles.findIndex(c => c.time >= tradeEndTs);
  const searchEnd = endIdx > 0 ? endIdx : smcCandles.length - 1;

  for (let i = entryIdx + 1; i <= searchEnd; i++) {
    if (smcCandles[i].time < startSearchTs) continue;

    const slice = smcCandles.slice(0, i + 1);
    const smc   = calcSmc(slice, swingSize, INT_SIZE);

    if (
      smc.lastChoch !== null &&
      smc.lastChoch.time > entryTs &&
      ((dir === 'SHORT' && smc.lastChoch.bias === 'BULLISH') ||
       (dir === 'LONG'  && smc.lastChoch.bias === 'BEARISH'))
    ) {
      return { barIdx: i, exitPrice: smcCandles[i].close };
    }
  }
  return null;
}

// ── Correr un símbolo ─────────────────────────────────────────────────────────

async function runSymbol(sym: string): Promise<{
  sym: string; n: number; baseline: TradeResult[];
  matrix: Cell[][];
}> {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
    fetchCandles(sym, '1m',  FROM - CTX, TO),  // CTX warmup también para 1m
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // Preparar todas las velas 1m en formato SMC (ms)
  const smc1mAll: SmcCandle[] = b1m.map(toSmcCandle);

  // Indexar 1m por timestamp para lookup rápido
  const idx1mByTs = new Map<number, number>();
  smc1mAll.forEach((c, i) => idx1mByTs.set(c.time, i));

  const matrix: Cell[][] = SWING_SIZES.map(() => MIN_WAIT_MIN.map(() => mkCell()));
  const baselines: TradeResult[] = [];

  let n = 0;
  for (const sig of sigs) {
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
    }

    const triggerIdx = sig.m1Idx + 1;
    if (triggerIdx >= b15m.length) continue;

    const entry    = b15m[triggerIdx].c;
    const rawEntry = b15m[triggerIdx];
    const atr4h    = sig.ctx4h.atr;
    const slDist   = atr4h * ATR_MULT;

    const base = simulateTrade(sig, b15m, { atrMult: ATR_MULT, rrRatio: 1.0, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;
    n++;

    const baseWin = base.result === 'TP';
    baselines.push({
      result:      base.result as 'TP' | 'SL',
      baselinePnl: baseWin ? 1.0 : -1.0,
    });

    // Timestamp de apertura de la vela trigger (en ms)
    const triggerOpenMs = rawEntry.ts < 1e12 ? rawEntry.ts * 1000 : rawEntry.ts;
    // Cierre de la vela de entrada = apertura + 15min
    const entryTs15m   = triggerOpenMs + 15 * 60_000;
    // Cuando se resuelve el trade = cierre entrada + bars × 15min
    // base.bars = número de velas 15m DESPUÉS de la entrada hasta TP/SL (≥1)
    const tradeEndTs   = entryTs15m + base.bars * 15 * 60_000;

    // Ventana 1m: warmup antes de la entrada + duración real del trade
    const windowEndTs = tradeEndTs + 60_000; // +1 min por seguridad

    // Extraer slice de velas 1m para este trade
    const startSliceTs = entryTs15m - WARMUP_1M * 60_000;
    const sliceStart   = smc1mAll.findIndex(c => c.time >= startSliceTs);
    const sliceEnd     = smc1mAll.findIndex(c => c.time >= windowEndTs);
    if (sliceStart < 0) continue;
    const tradeSmcSlice = smc1mAll.slice(
      sliceStart,
      sliceEnd > 0 ? sliceEnd : undefined,
    );

    for (let si = 0; si < SWING_SIZES.length; si++) {
      for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
        const swingSize  = SWING_SIZES[si];
        const minWaitMs  = MIN_WAIT_MIN[wi] * 60_000;
        const cell       = matrix[si][wi];

        const hit = findFirstContraryChoch(
          tradeSmcSlice,
          entryTs15m,
          tradeEndTs,
          sig.dir,
          swingSize,
          minWaitMs,
        );

        if (!hit) {
          // Sin CHoCH → mismo resultado que baseline
          cell.pnl    += baseWin ? 1.0 : -1.0;
          cell.nNoChoch++;
          if (baseWin) cell.wins++; else cell.losses++;
          continue;
        }

        // Hay CHoCH antes del final del trade
        // ¿Llegó el precio antes de TP o SL?
        const exitPnl = calcExitPnl(sig.dir, entry, hit.exitPrice, slDist);

        // ¿El baseline hubiera llegado antes al TP o SL que el CHoCH?
        // Determinamos cuándo ocurrió el CHoCH vs cuándo se habría resuelto el trade.
        // Aproximación: si el baseline terminó en TP y el CHoCH hubiera salido antes
        // del TP → cortamos un TP (nCutTP). Si terminó en SL y el CHoCH salió antes → nSavedSL.
        // No tenemos el timestamp exacto del TP/SL en simulateTrade, así que
        // usamos el exitPnl como proxy: si exitPnl ∈ (-1, +1) → hubo CHoCH antes del evento final.

        cell.pnl += exitPnl;
        cell.nExits++;

        if (exitPnl >= 0) cell.wins++; else cell.losses++;
        if (baseWin && exitPnl < 1.0)  cell.nCutTP++;
        if (!baseWin && exitPnl > -1.0) cell.nSavedSL++;
      }
    }
  }

  console.log(` n=${n}`);
  return { sym, n, baseline: baselines, matrix };
}

// ── Reporte por símbolo ───────────────────────────────────────────────────────

function reportSymbol(sym: string, n: number, baselines: TradeResult[], matrix: Cell[][]) {
  const bPnl = baselines.reduce((acc, b) => acc + b.baselinePnl, 0);
  const bTP  = baselines.filter(b => b.result === 'TP').length;
  const bSL  = baselines.filter(b => b.result === 'SL').length;
  const bWR  = n ? bTP / n * 100 : NaN;

  console.log(`\n  ── ${sym} | n=${n} ──`);
  console.log(`  Baseline: WR=${bWR.toFixed(1)}% PnL=${bPnl.toFixed(0)} (TP=${bTP} SL=${bSL})\n`);

  const colW = 12;
  for (let si = 0; si < SWING_SIZES.length; si++) {
    console.log(`  swingSize=${SWING_SIZES[si]}`);
    process.stdout.write(`  ${'wait \\ metric'.padEnd(16)}`);
    for (const w of MIN_WAIT_MIN) process.stdout.write((`wait=${w}m`).padStart(colW));
    console.log();
    console.log(`  ${'─'.repeat(16 + MIN_WAIT_MIN.length * colW)}`);

    // WR
    process.stdout.write(`  ${'WR'.padEnd(16)}`);
    for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
      const c   = matrix[si][wi];
      const tot = c.wins + c.losses;
      const wr  = tot ? (c.wins / tot * 100).toFixed(1) + '%' : '─';
      process.stdout.write(wr.padStart(colW));
    }
    console.log();

    // Δ PnL
    process.stdout.write(`  ${'Δ PnL'.padEnd(16)}`);
    for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
      const delta = matrix[si][wi].pnl - bPnl;
      const s     = (delta >= 0 ? '+' : '') + delta.toFixed(0);
      process.stdout.write(s.padStart(colW));
    }
    console.log();

    // nExits
    process.stdout.write(`  ${'nExits'.padEnd(16)}`);
    for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
      process.stdout.write(matrix[si][wi].nExits.toString().padStart(colW));
    }
    console.log();

    // nSavedSL / nCutTP
    process.stdout.write(`  ${'saved/cut'.padEnd(16)}`);
    for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
      const c = matrix[si][wi];
      process.stdout.write((`${c.nSavedSL}/${c.nCutTP}`).padStart(colW));
    }
    console.log('\n');
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nOB 1m Exit — salida en CHoCH contrario post-entrada | 90 días`);
  console.log(`calcSmc en 1m: swingSize [${SWING_SIZES.join(',')}], internalSize=${INT_SIZE}`);
  console.log(`Warmup: ${WARMUP_1M} velas 1m antes de la entrada`);
  console.log(`\nPregunta: ¿el primer CHoCH interno contrario en 1m predice reversión?\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  for (const r of results) reportSymbol(r.sym, r.n, r.baseline, r.matrix);

  // ── Consolidado ───────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(70)}`);
  console.log(` CONSOLIDADO — 5 símbolos`);
  console.log(`${'═'.repeat(70)}`);

  const consBPnl = results.reduce((a, r) => a + r.baseline.reduce((s, b) => s + b.baselinePnl, 0), 0);
  const consN    = results.reduce((a, r) => a + r.n, 0);
  console.log(`  Baseline: n=${consN} PnL=${consBPnl.toFixed(0)}\n`);

  const colW = 12;
  console.log(`  Δ PnL consolidado (swingSize × minWait):\n`);
  process.stdout.write(`  ${'swing \\ wait'.padEnd(16)}`);
  for (const w of MIN_WAIT_MIN) process.stdout.write((`wait=${w}m`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(16 + MIN_WAIT_MIN.length * colW)}`);

  let bestDelta = -Infinity, bestConf = '';
  for (let si = 0; si < SWING_SIZES.length; si++) {
    process.stdout.write(`  ${('swing='+SWING_SIZES[si]).padEnd(16)}`);
    for (let wi = 0; wi < MIN_WAIT_MIN.length; wi++) {
      const consPnl = results.reduce((a, r) => a + r.matrix[si][wi].pnl, 0);
      const delta   = consPnl - consBPnl;
      const s       = (delta >= 0 ? '+' : '') + delta.toFixed(0);
      process.stdout.write(s.padStart(colW));
      if (delta > bestDelta) {
        bestDelta = delta;
        const consExits = results.reduce((a, r) => a + r.matrix[si][wi].nExits, 0);
        const consSaved = results.reduce((a, r) => a + r.matrix[si][wi].nSavedSL, 0);
        const consCut   = results.reduce((a, r) => a + r.matrix[si][wi].nCutTP, 0);
        bestConf = `swing=${SWING_SIZES[si]}, wait=${MIN_WAIT_MIN[wi]}m → exits=${consExits} saved=${consSaved} cutTP=${consCut}`;
      }
    }
    console.log();
  }

  console.log(`\n  LEER:`);
  console.log(`  Δ PnL > 0 → salir en CHoCH mejora rentabilidad total`);
  console.log(`  Δ PnL < 0 → salir en CHoCH daña rentabilidad (cortamos demasiados TPs)`);
  console.log(`  saved = SLs evitados, cut = TPs interrumpidos`);
  if (bestDelta > 0) {
    console.log(`\n  ★ Mejor configuración: ${bestConf}`);
    console.log(`  Δ PnL = ${bestDelta >= 0 ? '+' : ''}${bestDelta.toFixed(0)}`);
  } else {
    console.log(`\n  ✗ Ninguna configuración mejora el baseline (Δ PnL máximo: ${bestDelta.toFixed(0)})`);
  }
}

main().catch(console.error);
