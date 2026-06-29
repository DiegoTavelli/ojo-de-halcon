/**
 * h59-choch15m-exit.ts
 *
 * ¿Un CHoCH contrario en 15m post-entrada mejora el PnL total?
 *
 * ── Diferencia con h58 (1m) ───────────────────────────────────────────────────
 *
 * En 1m el CHoCH es ruido casi constante. En 15m es un evento estructural
 * poco frecuente — el mismo mecanismo que ya usamos en producción como gate
 * CHOCH_INVALIDATION pre-entrada. Aquí lo evaluamos POST-entrada para salida anticipada.
 *
 * ── Lógica ────────────────────────────────────────────────────────────────────
 *
 * Después de la entrada, en cada cierre de vela 15m:
 *   - calcSmc(b15m[0..k], swingSize, intSize)
 *   - Si el CHoCH más reciente posterior a la entrada es contrario → salir al cierre
 *   - Si TP/SL ocurre antes → mismo resultado que baseline
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   swingSize: [10, 20, 30, 50]
 *     10 → micro (~2.5h de lookback), 50 → macro (LuxAlgo default = producción)
 *
 *   internalSize: [3, 5]
 *     3 → más sensible, 5 → producción
 *
 *   minWait: [0, 1, 2, 3] velas 15m post-entrada
 *     Evita salidas por CHoCH instantáneo al cierre de la vela de entrada
 *
 * Para cada celda: Δ PnL vs baseline, WR, nExits, saved/cut.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h59-choch15m-exit.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcSmc }                              from '../../framework/engine/smc-engine';
import type { Candle as FwCandle }              from '../../framework/indicators';
import type { Candle as SmcCandle }             from '../../framework/engine/smc-engine';

// ── Universo ──────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'XRPUSDT', 'ADAUSDT',
  'APTUSDT', 'DOGEUSDT', 'XMRUSDT', 'BNBUSDT',
  'LINKUSDT', 'AVAXUSDT', 'NEARUSDT', 'INJUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'DOTUSDT',
];

const TO      = Date.now();
const FROM    = TO - 90 * 86_400_000;
const CTX     = 60 * 86_400_000;
const ATR_MULT = 0.20;
const MAX_BARS = 192;

// ── Parámetros de la matriz ───────────────────────────────────────────────────

const SWING_SIZES  = [10, 20, 30, 50];
const INT_SIZES    = [3, 5];
const MIN_WAIT_BARS = [0, 1, 2, 3]; // velas 15m post-entrada

// ── Helpers ───────────────────────────────────────────────────────────────────

function toSmcCandle(c: FwCandle): SmcCandle {
  return {
    time:  c.ts < 1e12 ? c.ts * 1000 : c.ts,
    open:  c.o,
    high:  c.h,
    low:   c.l,
    close: c.c,
  };
}

function calcExitPnl(
  dir:    'SHORT' | 'LONG',
  entry:  number,
  exitP:  number,
  slDist: number,
): number {
  const move = dir === 'SHORT' ? entry - exitP : exitP - entry;
  return move / slDist; // +1.0=TP, -1.0=SL, 0=BE
}

// ── Estructura celda ──────────────────────────────────────────────────────────

interface Cell {
  pnl:      number;
  wins:     number;
  losses:   number;
  nExits:   number;
  nCutTP:   number;
  nSavedSL: number;
}
const mkCell = (): Cell => ({ pnl:0, wins:0, losses:0, nExits:0, nCutTP:0, nSavedSL:0 });

// ── Buscar primer CHoCH contrario en 15m dentro de la vida del trade ──────────
//
// Corre calcSmc UNA VEZ sobre el slice total del trade. Inspecciona
// recentStructure (últimos 10 eventos) para encontrar el más antiguo
// que sea contrario y posterior a la entrada.
//
// En 15m, un trade de 20-50 bars genera pocos eventos estructurales —
// los 10 más recientes cubren la ventana del trade con alta probabilidad.

function findContraryChoch15m(
  smcCandles: SmcCandle[],  // b15m[0..triggerIdx+base.bars+1] en formato SMC
  entryTs:    number,       // ms del cierre de la vela de entrada
  tradeEndTs: number,       // ms de resolución del trade (TP/SL)
  dir:        'SHORT' | 'LONG',
  swingSize:  number,
  intSize:    number,
  minWaitMs:  number,
): { ts: number; exitPrice: number } | null {
  const smc = calcSmc(smcCandles, swingSize, intSize);

  // recentStructure = últimos 10 eventos cronológicamente
  const firstContrary = smc.recentStructure
    .filter(e =>
      e.time > entryTs + minWaitMs &&
      e.time <= tradeEndTs &&
      ((dir === 'SHORT' && e.bias === 'BULLISH') ||
       (dir === 'LONG'  && e.bias === 'BEARISH'))
    )
    .sort((a, b) => a.time - b.time)[0] ?? null;

  if (!firstContrary) return null;

  // Precio de salida = cierre de la vela 15m donde ocurrió el CHoCH
  // La vela de cierre es la que tiene ese timestamp
  const exitCandle = smcCandles.find(c => c.time === firstContrary.time);
  if (!exitCandle) return null;

  return { ts: firstContrary.ts ?? firstContrary.time, exitPrice: exitCandle.close };
}

// ── Correr un símbolo ─────────────────────────────────────────────────────────

async function runSymbol(sym: string) {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // Convertir todo b15m a formato SMC una sola vez
  const b15mSmc: SmcCandle[] = b15m.map(toSmcCandle);

  // Índice de combinaciones: [swingIdx][intIdx][waitIdx]
  const matrix: Cell[][][] = SWING_SIZES.map(() =>
    INT_SIZES.map(() => MIN_WAIT_BARS.map(() => mkCell()))
  );

  let n = 0, bPnl = 0, bTP = 0, bSL = 0;

  for (const sig of sigs) {
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
    }

    const triggerIdx = sig.m1Idx + 1;
    if (triggerIdx >= b15m.length) continue;

    const entry    = b15m[triggerIdx].c;
    const slDist   = sig.ctx4h.atr * ATR_MULT;
    const base     = simulateTrade(sig, b15m, { atrMult: ATR_MULT, rrRatio: 1.0, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;
    n++;

    const baseWin  = base.result === 'TP';
    const basePnl  = baseWin ? 1.0 : -1.0;
    bPnl += basePnl;
    if (baseWin) bTP++; else bSL++;

    // Timestamps en ms
    const entryTs    = (b15m[triggerIdx].ts < 1e12
      ? b15m[triggerIdx].ts * 1000
      : b15m[triggerIdx].ts) + 15 * 60_000;   // cierre de la vela de entrada
    const tradeEndTs = entryTs + base.bars * 15 * 60_000;

    // Slice de velas SMC: desde el inicio hasta el cierre del trade (+1 para incluirla)
    const endIdx = Math.min(b15mSmc.length, triggerIdx + base.bars + 2);
    const tradeSlice = b15mSmc.slice(0, endIdx);

    for (let si = 0; si < SWING_SIZES.length; si++) {
      for (let ii = 0; ii < INT_SIZES.length; ii++) {
        // Correr calcSmc una sola vez para este (swingSize, intSize) y este trade
        const smc = calcSmc(tradeSlice, SWING_SIZES[si], INT_SIZES[ii]);

        // Extraer todos los eventos contrarios post-entrada, ordenados cronológicamente
        const contraryEvents = smc.recentStructure
          .filter(e =>
            e.time > entryTs &&
            e.time <= tradeEndTs &&
            ((sig.dir === 'SHORT' && e.bias === 'BULLISH') ||
             (sig.dir === 'LONG'  && e.bias === 'BEARISH'))
          )
          .sort((a, b) => a.time - b.time);

        for (let wi = 0; wi < MIN_WAIT_BARS.length; wi++) {
          const minWaitMs = MIN_WAIT_BARS[wi] * 15 * 60_000;
          const cell      = matrix[si][ii][wi];

          const hit = contraryEvents.find(e => e.time > entryTs + minWaitMs) ?? null;

          if (!hit) {
            cell.pnl += basePnl;
            if (baseWin) cell.wins++; else cell.losses++;
            continue;
          }

          // Encontrar precio de salida = cierre de la vela del CHoCH
          const exitCandle = tradeSlice.find(c => c.time === hit.time);
          if (!exitCandle) {
            cell.pnl += basePnl;
            if (baseWin) cell.wins++; else cell.losses++;
            continue;
          }

          const exitPnl = calcExitPnl(sig.dir, entry, exitCandle.close, slDist);
          cell.pnl    += exitPnl;
          cell.nExits++;
          if (exitPnl >= 0) cell.wins++; else cell.losses++;
          if (baseWin && exitPnl < 1.0)  cell.nCutTP++;
          if (!baseWin && exitPnl > -1.0) cell.nSavedSL++;
        }
      }
    }
  }

  console.log(` n=${n} WR=${n ? (bTP/n*100).toFixed(1) : '─'}% PnL=${bPnl.toFixed(0)}`);
  return { sym, n, bPnl, bTP, bSL, matrix };
}

// ── Reporte ───────────────────────────────────────────────────────────────────

function reportSym(r: Awaited<ReturnType<typeof runSymbol>>) {
  const { sym, n, bPnl, bTP, bSL, matrix } = r;
  console.log(`\n  ── ${sym} | n=${n} WR=${n?(bTP/n*100).toFixed(1):'─'}% PnL=${bPnl.toFixed(0)} ──`);

  const colW = 9;
  for (let si = 0; si < SWING_SIZES.length; si++) {
    for (let ii = 0; ii < INT_SIZES.length; ii++) {
      process.stdout.write(`  sw=${SWING_SIZES[si]} int=${INT_SIZES[ii]}  `);
      process.stdout.write('wait:'.padEnd(8));
      for (const w of MIN_WAIT_BARS) process.stdout.write((`${w}b`).padStart(colW));
      console.log();

      process.stdout.write(`  ${''.padEnd(14)}ΔPnL:`);
      for (let wi = 0; wi < MIN_WAIT_BARS.length; wi++) {
        const delta = matrix[si][ii][wi].pnl - bPnl;
        process.stdout.write(((delta>=0?'+':'')+delta.toFixed(0)).padStart(colW));
      }
      console.log();

      process.stdout.write(`  ${''.padEnd(14)}exits:`);
      for (let wi = 0; wi < MIN_WAIT_BARS.length; wi++) {
        process.stdout.write(matrix[si][ii][wi].nExits.toString().padStart(colW));
      }
      console.log();

      process.stdout.write(`  ${''.padEnd(14)}sv/ct:`);
      for (let wi = 0; wi < MIN_WAIT_BARS.length; wi++) {
        const c = matrix[si][ii][wi];
        process.stdout.write((`${c.nSavedSL}/${c.nCutTP}`).padStart(colW));
      }
      console.log();
    }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCHoCH 15m Exit — salida anticipada en CHoCH contrario | 90 días | ${SYMBOLS.length} símbolos`);
  console.log(`Mismo mecanismo que CHOCH_INVALIDATION producción, aplicado post-entrada`);
  console.log(`swingSize: [${SWING_SIZES}] | intSize: [${INT_SIZES}] | minWait: [${MIN_WAIT_BARS}] velas\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  // ── Detalles por símbolo ──────────────────────────────────────────────────
  for (const r of results) reportSym(r);

  // ── Consolidado ───────────────────────────────────────────────────────────
  const consN    = results.reduce((a, r) => a + r.n, 0);
  const consBPnl = results.reduce((a, r) => a + r.bPnl, 0);
  const consTP   = results.reduce((a, r) => a + r.bTP, 0);

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` CONSOLIDADO — ${SYMBOLS.length} símbolos`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  Baseline: n=${consN} WR=${(consTP/consN*100).toFixed(1)}% PnL=${consBPnl.toFixed(0)}\n`);

  // Tabla consolidada: mejor Δ PnL por (swingSize, intSize)
  const colW = 10;
  console.log(`  Δ PnL consolidado — mejor minWait por celda:\n`);
  process.stdout.write(`  ${'sw \\ int'.padEnd(12)}`);
  for (const is of INT_SIZES) process.stdout.write((`int=${is}`).padStart(colW*2+2));
  console.log();

  // Sub-header: minWait
  process.stdout.write(`  ${''.padEnd(12)}`);
  for (const _ of INT_SIZES) {
    for (const w of MIN_WAIT_BARS) process.stdout.write((`w=${w}b`).padStart(colW));
  }
  console.log();
  console.log(`  ${'─'.repeat(12 + INT_SIZES.length * MIN_WAIT_BARS.length * colW)}`);

  let bestDelta = -Infinity, bestConf = '';
  for (let si = 0; si < SWING_SIZES.length; si++) {
    process.stdout.write(`  ${('sw='+SWING_SIZES[si]).padEnd(12)}`);
    for (let ii = 0; ii < INT_SIZES.length; ii++) {
      for (let wi = 0; wi < MIN_WAIT_BARS.length; wi++) {
        const consPnl = results.reduce((a, r) => a + r.matrix[si][ii][wi].pnl, 0);
        const delta   = consPnl - consBPnl;
        const s       = (delta>=0?'+':'')+delta.toFixed(0);
        process.stdout.write(s.padStart(colW));
        if (delta > bestDelta) {
          bestDelta = delta;
          const exits  = results.reduce((a, r) => a + r.matrix[si][ii][wi].nExits, 0);
          const saved  = results.reduce((a, r) => a + r.matrix[si][ii][wi].nSavedSL, 0);
          const cut    = results.reduce((a, r) => a + r.matrix[si][ii][wi].nCutTP, 0);
          bestConf = `sw=${SWING_SIZES[si]} int=${INT_SIZES[ii]} wait=${MIN_WAIT_BARS[wi]}b → exits=${exits} saved=${saved} cut=${cut}`;
        }
      }
    }
    console.log();
  }

  console.log(`\n  LEER:`);
  console.log(`  Δ PnL > 0 → CHoCH 15m como salida mejora la rentabilidad total`);
  console.log(`  saved > cut → mecanismo protege más de lo que corta TPs`);
  console.log(`  exits bajo (<10% de n) → señal muy selectiva (potencialmente útil)`);
  console.log(`  exits alto (>60% de n) → CHoCH es frecuente, no discrimina`);

  if (bestDelta > 0) {
    console.log(`\n  ★ MEJORA EL BASELINE: ${bestConf}`);
    console.log(`  Δ PnL = +${bestDelta.toFixed(0)} sobre baseline ${consBPnl.toFixed(0)}`);
  } else {
    console.log(`\n  ✗ Ninguna config mejora el baseline. Mejor caso: Δ${bestDelta.toFixed(0)}`);
    console.log(`  El CHoCH 15m post-entrada no es una señal de salida estadísticamente válida.`);
  }
}

main().catch(console.error);
