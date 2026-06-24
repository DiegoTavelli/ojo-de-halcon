/**
 * LPSY Parameter Matrix
 *
 * Barre combinaciones de: TF SMC, tipo OB, count OB, distancia OB, zona RSI
 * y muestra WR + N trades para SOL y NEAR.
 *
 * Ejecución:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/lpsy-matrix.ts
 */

import { fetchCandles }                          from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../framework/indicators/index';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { calcSmc }                               from '../framework/engine/smc-engine';
import { lookup4h, lookup1h }                    from '../framework/data/context-builder';
import type { Bar }                              from '../framework/data/fetcher';

// ─── Config ──────────────────────────────────────────────────────────────────

const SYMBOLS  = ['SOLUSDT', 'NEARUSDT'] as const;
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

// Extremo previo: RSI ≥ este valor en las últimas EXTREME_LOOKBACK velas 15m
const EXTREME_THRESHOLD  = 62;
const EXTREME_LOOKBACK   = 32;   // 8h en 15m
const EXTREME_DROP_MIN   = 12;   // caída mínima desde el pico al RSI actual

// ─── Parámetros a explorar ───────────────────────────────────────────────────

const SMC_TFS   = ['15m', '1h'] as const;
type SmcTf = typeof SMC_TFS[number];

const OB_TYPES  = ['internal', 'swing'] as const;
type ObType = typeof OB_TYPES[number];

const OB_COUNTS = [1, 2, 3] as const;
// distPct en calcSmc ya está en % (ej: -1.5 = OB 1.5% encima del precio)
const OB_DISTS  = [3, 5, 8] as const;   // en %

// [minRsi, maxRsi) — zona de rebote débil LPSY
const RSI_ZONES: [number, number][] = [
  [35, 50],
  [38, 53],
  [40, 55],
];

// ─── Tipos ───────────────────────────────────────────────────────────────────

interface LpsyCandidate {
  i15m:     number;          // índice en bars15m
  ts:       number;
  rsi:      number;
  dir:      'SHORT' | 'LONG';
  bar:      Bar;
  extremeRsi: number;
  ctx4h:    import('../framework/data/context-builder').BarContext4h;
}

interface ComboResult {
  n:    number;
  tp:   number;
  wr:   number;
}

interface MatrixRow {
  smcTf:   SmcTf;
  obType:  ObType;
  obCount: number;
  obDist:  number;
  rsiZone: [number, number];
  results: Record<string, ComboResult>;   // keyed by symbol
  avgWR:   number;
  totalN:  number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function localPeak(rsi: number[], i: number, dir: 'SHORT' | 'LONG'): boolean {
  if (i < 1 || i + 1 >= rsi.length) return false;
  if (isNaN(rsi[i]) || isNaN(rsi[i - 1]) || isNaN(rsi[i + 1])) return false;
  return dir === 'SHORT'
    ? rsi[i] > rsi[i - 1] && rsi[i] > rsi[i + 1]
    : rsi[i] < rsi[i - 1] && rsi[i] < rsi[i + 1];
}

/** Prior extreme en ventana [i-EXTREME_LOOKBACK, i-1] */
function findPriorExtreme(rsi: number[], i: number, dir: 'SHORT' | 'LONG'): number | null {
  const start = Math.max(0, i - EXTREME_LOOKBACK);
  let best: number | null = null;
  for (let j = start; j < i; j++) {
    if (isNaN(rsi[j])) continue;
    if (dir === 'SHORT') {
      if (rsi[j] >= EXTREME_THRESHOLD) {
        if (best === null || rsi[j] > best) best = rsi[j];
      }
    } else {
      if (rsi[j] <= (100 - EXTREME_THRESHOLD)) {
        if (best === null || rsi[j] < best) best = rsi[j];
      }
    }
  }
  return best;
}

/** Cuenta OBs bajistas (SHORT) o alcistas (LONG) arriba/abajo del precio dentro de distMax */
function countOBsNear(
  smcResult: ReturnType<typeof calcSmc>,
  dir: 'SHORT' | 'LONG',
  obType: ObType,
  distMax: number,   // en % (ej: 5 = 5%). distPct de calcSmc ya está en %
): number {
  const obs = obType === 'internal'
    ? smcResult.internalOrderBlocks
    : smcResult.swingOrderBlocks;

  return obs.filter(ob => {
    if (dir === 'SHORT') {
      // OBs bajistas por encima del precio → distPct negativo (above price)
      return ob.bias === 'BEARISH' && ob.distPct <= 0 && Math.abs(ob.distPct) <= distMax;
    } else {
      // OBs alcistas por debajo del precio → distPct positivo (below price)
      return ob.bias === 'BULLISH' && ob.distPct >= 0 && ob.distPct <= distMax;
    }
  }).length;
}

function zoneLabel(z: [number, number]): string {
  return `[${z[0]},${z[1]})`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function runSymbol(symbol: string) {
  const bars4h  = await fetchCandles(symbol, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(symbol, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(symbol, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));

  // Precompute RSI 1h (para el SMC en 1h usamos bars1h directamente)
  // No se necesita RSI 1h para la detección, sí los bars

  // ─── Paso 1: detectar candidatos LPSY en toda zona [30, 60) ───────────────
  // Zona amplia — luego filtramos por rsiZone en el sweep
  const BROAD_MIN_SHORT = 30;
  const BROAD_MAX_SHORT = 60;
  const BROAD_MIN_LONG  = 40;
  const BROAD_MAX_LONG  = 70;

  const candidates: LpsyCandidate[] = [];

  for (let i = EXTREME_LOOKBACK + 1; i < bars15m.length - 1; i++) {
    const ts  = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow = rsi15m[i];
    if (isNaN(rNow)) continue;

    // Detectar peak local en zona broad para SHORT o LONG
    const isLpsyShort = rNow >= BROAD_MIN_SHORT && rNow < BROAD_MAX_SHORT && localPeak(rsi15m, i, 'SHORT');
    const isLpsyLong  = rNow <= BROAD_MAX_LONG   && rNow > BROAD_MIN_LONG  && localPeak(rsi15m, i, 'LONG');
    if (!isLpsyShort && !isLpsyLong) continue;

    const dir: 'SHORT' | 'LONG' = isLpsyShort ? 'SHORT' : 'LONG';

    // Extremo previo obligatorio
    const extreme = findPriorExtreme(rsi15m, i, dir);
    if (extreme === null) continue;

    const drop = dir === 'SHORT' ? extreme - rNow : rNow - extreme;
    if (drop < EXTREME_DROP_MIN) continue;

    // Contexto macro
    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const c0Ok = dir === 'SHORT'
      ? (ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL')
      : (ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL');
    if (!c0Ok) continue;

    const hInWindow = hourIn4hWindow(ts);
    if (hInWindow >= 3) continue;   // H3 veto

    const fgOk = freshGateOk(ts, map1h, dir);
    if (!fgOk) continue;

    // No debe solaparse con M1A (RSI ≥ 60): ya lo excluye BROAD_MAX_SHORT < 60
    candidates.push({ i15m: i, ts, rsi: rNow, dir, bar: bars15m[i], extremeRsi: extreme, ctx4h });
  }

  // ─── Paso 2: para cada candidato, calcular SMC en 15m y 1h ──────────────
  // Evitamos recalcular SMC duplicado: un candidato puede aparecer en múltiples combos
  // Cacheamos SMC15m y SMC1h por índice de candidato

  const smc15mCache = new Map<number, ReturnType<typeof calcSmc>>();
  const smc1hCache  = new Map<number, ReturnType<typeof calcSmc>>();

  for (const c of candidates) {
    // SMC 15m — 500 velas de historia (125h) para tener OBs bien formados
    const candles15m = bars15m.slice(Math.max(0, c.i15m - 500), c.i15m + 1).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    if (candles15m.length >= 50) {
      smc15mCache.set(c.i15m, calcSmc(candles15m, 50, 5));
    }

    // SMC 1h — 300 velas (12.5 días) para suficiente contexto
    const bars1hSlice = bars1h.filter(b => b.ts <= c.ts).slice(-300).map(b => ({
      time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    if (bars1hSlice.length >= 50) {
      smc1hCache.set(c.i15m, calcSmc(bars1hSlice, 50, 5));
    }
  }

  return { candidates, smc15mCache, smc1hCache, bars15m };
}

async function main() {
  process.stdout.write('\nCargando datos para SOL y NEAR...\n');

  const symbolData: Record<string, Awaited<ReturnType<typeof runSymbol>>> = {};
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    symbolData[sym] = await runSymbol(sym);
    const c = symbolData[sym].candidates.length;
    process.stdout.write(`${c} candidatos base\n`);
  }

  // ─── Paso 3: sweep de parámetros ──────────────────────────────────────────
  const rows: MatrixRow[] = [];

  for (const smcTf of SMC_TFS) {
    for (const obType of OB_TYPES) {
      for (const obCount of OB_COUNTS) {
        for (const obDist of OB_DISTS) {
          for (const rsiZone of RSI_ZONES) {
            const row: MatrixRow = {
              smcTf, obType, obCount, obDist, rsiZone,
              results: {},
              avgWR: 0, totalN: 0,
            };

            let totalTp = 0, totalN = 0;

            for (const sym of SYMBOLS) {
              const { candidates, smc15mCache, smc1hCache, bars15m } = symbolData[sym];

              let tp = 0, n = 0;

              for (const c of candidates) {
                // Filtro zona RSI
                const [minRsi, maxRsi] = rsiZone;
                if (c.dir === 'SHORT' && (c.rsi < minRsi || c.rsi >= maxRsi)) continue;
                if (c.dir === 'LONG'  && (c.rsi > (100 - minRsi) || c.rsi <= (100 - maxRsi))) continue;

                // OB check según TF
                const smcResult = smcTf === '15m'
                  ? smc15mCache.get(c.i15m)
                  : smc1hCache.get(c.i15m);

                if (!smcResult) continue;

                const obsFound = countOBsNear(smcResult, c.dir, obType, obDist);
                if (obsFound < obCount) continue;

                // Simular trade
                const sim = simulateTrade(
                  { dir: c.dir, m1Idx: c.i15m, m1Bar: c.bar, ts: c.ts, ctx4h: c.ctx4h } as any,
                  bars15m,
                  {},
                );
                if (sim.result === 'OPEN') continue;

                n++;
                if (sim.result === 'TP') tp++;
              }

              row.results[sym] = {
                n,
                tp,
                wr: n > 0 ? (tp / n) * 100 : 0,
              };
              totalTp += tp;
              totalN  += n;
            }

            row.totalN  = totalN;
            row.avgWR   = totalN > 0 ? (totalTp / totalN) * 100 : 0;
            rows.push(row);
          }
        }
      }
    }
  }

  // ─── Output ───────────────────────────────────────────────────────────────
  rows.sort((a, b) => b.avgWR - a.avgWR);

  const symCols = SYMBOLS.map(s => s.replace('USDT', ''));

  // Header
  const header = [
    'TF '.padEnd(4),
    'OBtype  '.padEnd(9),
    'N≥'.padEnd(3),
    'dist'.padEnd(5),
    'zone    '.padEnd(9),
    ...symCols.map(s => `${s} N`.padStart(6)),
    ...symCols.map(s => `${s} WR%`.padStart(8)),
    'avgWR%'.padStart(8),
    'totN'.padStart(5),
  ].join(' │ ');

  console.log('\n' + '═'.repeat(header.length));
  console.log(' LPSY PARAMETER MATRIX — SOL + NEAR (2024-06 → presente)');
  console.log('═'.repeat(header.length));
  console.log(header);
  console.log('─'.repeat(header.length));

  for (const row of rows) {
    const line = [
      row.smcTf.padEnd(4),
      row.obType.padEnd(9),
      `≥${row.obCount}`.padEnd(3),
      `${row.obDist}%`.padEnd(5),
      zoneLabel(row.rsiZone).padEnd(9),
      ...SYMBOLS.map(s => String(row.results[s]?.n ?? 0).padStart(6)),
      ...SYMBOLS.map(s => {
        const r = row.results[s];
        if (!r || r.n === 0) return '    —   ';
        return (r.wr.toFixed(1) + '%').padStart(8);
      }),
      (row.totalN > 0 ? row.avgWR.toFixed(1) + '%' : '—').padStart(8),
      String(row.totalN).padStart(5),
    ].join(' │ ');
    console.log(line);
  }

  console.log('─'.repeat(header.length));
  console.log('\nTop 5 configs por avgWR (mínimo 10 trades totales):');
  const top5 = rows.filter(r => r.totalN >= 10).slice(0, 5);
  for (const r of top5) {
    console.log(
      `  TF=${r.smcTf} ${r.obType} ≥${r.obCount}OB @${r.obDist}% RSI${zoneLabel(r.rsiZone)}` +
      ` → WR ${r.avgWR.toFixed(1)}% N=${r.totalN}`
    );
  }

  console.log('\nTop 5 configs por totalN (mínimo WR 60%):');
  const top5n = rows.filter(r => r.avgWR >= 60).sort((a,b) => b.totalN - a.totalN).slice(0, 5);
  for (const r of top5n) {
    console.log(
      `  TF=${r.smcTf} ${r.obType} ≥${r.obCount}OB @${r.obDist}% RSI${zoneLabel(r.rsiZone)}` +
      ` → N=${r.totalN} WR ${r.avgWR.toFixed(1)}%`
    );
  }
}

main().catch(e => { console.error(e.message ?? e); process.exit(1); });
