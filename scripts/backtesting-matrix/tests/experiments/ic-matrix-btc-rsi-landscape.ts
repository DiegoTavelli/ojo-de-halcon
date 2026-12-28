/**
 * tests/ic-matrix-btc-rsi-landscape.ts
 *
 * Pregunta central:
 *   ¿Qué condición concreta del RSI 1h de BTC al momento de una señal
 *   predice mejor el outcome de la altcoin?
 *
 * El test anterior (btc-sizing) mostró que "BTC FS activo" mejora el PnL +4.1%.
 * Pero "FS activo" es un binario que no explica el mecanismo.
 * Este test mapea tres dimensiones del RSI BTC para encontrar qué variable manda:
 *
 *   1. NIVEL ABSOLUTO — dónde está el RSI BTC en el momento de la señal
 *      Buckets: <40 / 40-50 / 50-55 / 55-60 / 60-65 / 65-70 / >70
 *
 *   2. DIRECCIÓN RECIENTE — tendencia de las últimas 3 velas 1h cerradas
 *      SUBIENDO  (delta3h > +2)
 *      PLANO     (delta3h entre -2 y +2)
 *      BAJANDO   (delta3h < -2)
 *
 *   3. TIEMPO EN ZONA — velas consecutivas con RSI > 60 (o < 40)
 *      RECIÉN     (1-2 velas: acaba de entrar)
 *      SOSTENIDO  (3-5 velas: lleva 3-5h)
 *      EXTENDIDO  (6+ velas: lleva ≥6h)
 *      FUERA      (no está en zona extrema)
 *
 * Cross-tabulation principal: NIVEL × DIRECCIÓN → WR + PnL$
 * Secondary: tiempo en zona → ¿el "fresh entry" es mejor que el sostenido?
 *
 * Benchmark interno: baseline A (sizing fijo $38, score≥4) del test btc-sizing.
 *
 * Metodología:
 *   - Pipeline idéntico: C0+FG+RSI≥65+score≥4
 *   - OOS: 2024-06-01 → hoy
 *   - 10 símbolos representativos
 *   - Capital y leverage irrelevantes aquí — solo WR y PnL%
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-btc-rsi-landscape.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';
import { calcWilderRsi } from '../framework/indicators/index';
import type { Candle } from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = (
  process.env.SYMBOLS ??
  'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'
).split(',');

const FROM_OOS    = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS      = Date.now();
const CTX_EXTRA   = 60 * 86_400_000;
const SLOT_1H     = 3_600_000;
const LOOKBACK    = 14; // barras mínimas para RSI estable

// ─── BTC RSI context per 1h slot ─────────────────────────────────────────────

interface BtcRsiCtx {
  rsi:       number;    // valor RSI en la vela cerrada
  delta3h:   number;    // RSI[i] - RSI[i-3]  (dirección últimas 3h)
  streakHigh: number;   // velas consecutivas con RSI > 60 (0 si no aplica)
  streakLow:  number;   // velas consecutivas con RSI < 40 (0 si no aplica)
}

function buildBtcRsiMap(bars1h: Candle[]): Map<number, BtcRsiCtx> {
  const closes = bars1h.map((b) => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcRsiCtx>();

  for (let i = LOOKBACK + 3; i < bars1h.length; i++) {
    const r       = rsi[i];
    const delta3h = r - rsi[i - 3];

    // racha alta (RSI > 60 consecutivo hacia atrás desde i)
    let streakHigh = 0;
    for (let j = i; j >= 0 && rsi[j] > 60; j--) streakHigh++;

    // racha baja (RSI < 40 consecutivo hacia atrás desde i)
    let streakLow = 0;
    for (let j = i; j >= 0 && rsi[j] < 40; j--) streakLow++;

    map.set(bars1h[i].ts, { rsi: r, delta3h, streakHigh, streakLow });
  }
  return map;
}

function lookupBtcRsi(ts: number, map: Map<number, BtcRsiCtx>): BtcRsiCtx | null {
  return map.get(Math.floor(ts / SLOT_1H) * SLOT_1H) ?? null;
}

// ─── Clasificadores ───────────────────────────────────────────────────────────

type RsiLevel   = '<40' | '40-50' | '50-55' | '55-60' | '60-65' | '65-70' | '>70';
type RsiDir     = 'SUBIENDO' | 'PLANO' | 'BAJANDO';
type ZoneStreak = 'FUERA' | 'RECIEN' | 'SOSTENIDO' | 'EXTENDIDO';

function rsiLevel(r: number): RsiLevel {
  if (r < 40)  return '<40';
  if (r < 50)  return '40-50';
  if (r < 55)  return '50-55';
  if (r < 60)  return '55-60';
  if (r < 65)  return '60-65';
  if (r < 70)  return '65-70';
  return '>70';
}

function rsiDir(delta: number): RsiDir {
  if (delta >  2) return 'SUBIENDO';
  if (delta < -2) return 'BAJANDO';
  return 'PLANO';
}

function zoneStreak(ctx: BtcRsiCtx): ZoneStreak {
  const streak = Math.max(ctx.streakHigh, ctx.streakLow);
  if (streak === 0) return 'FUERA';
  if (streak <= 2)  return 'RECIEN';
  if (streak <= 5)  return 'SOSTENIDO';
  return 'EXTENDIDO';
}

// ─── Acumulador de stats ──────────────────────────────────────────────────────

interface Bucket {
  n:    number;
  wins: number;
  pnl:  number;  // suma de slDistPct con signo (+TP / -SL)
}

function emptyBucket(): Bucket { return { n: 0, wins: 0, pnl: 0 }; }

function addTrade(b: Bucket, isWin: boolean, slDistPct: number): void {
  b.n++;
  if (isWin) { b.wins++; b.pnl += slDistPct; }
  else        { b.pnl -= slDistPct; }
}

function wr(b: Bucket): string {
  return b.n === 0 ? '  —  ' : (b.wins / b.n * 100).toFixed(1) + '%';
}

function pnlStr(b: Bucket): string {
  return b.n === 0 ? '    —' : (b.pnl >= 0 ? '+' : '') + b.pnl.toFixed(1) + '%';
}

function nStr(b: Bucket): string {
  return String(b.n).padStart(5);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const sep = (c = '═', n = 80) => c.repeat(n);

  console.log(`\n${sep()}`);
  console.log(' IC Matrix — BTC RSI Landscape (nivel × dirección × zona)');
  console.log(' ¿Qué condición BTC 1h predice mejor el outcome de la altcoin?');
  console.log(` OOS: 2024-06-01 → hoy  |  C0+FG+RSI≥65+score≥4`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(sep());

  // BTC 1h
  process.stdout.write('\n  Fetching BTC 1h... ');
  const btcBars = await fetchCandles('BTCUSDT', '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
  const btcMap  = buildBtcRsiMap(btcBars);
  console.log(`${btcBars.length} barras → ${btcMap.size} slots con contexto`);

  const LEVELS: RsiLevel[] = ['<40','40-50','50-55','55-60','60-65','65-70','>70'];
  const DIRS:   RsiDir[]   = ['SUBIENDO','PLANO','BAJANDO'];
  type Dir2     = 'SHORT' | 'LONG';
  const DIRS2:  Dir2[]     = ['SHORT', 'LONG'];

  // Acumuladores globales
  const byLevel:   Record<RsiLevel,   Bucket> = {
    '<40': emptyBucket(), '40-50': emptyBucket(), '50-55': emptyBucket(),
    '55-60': emptyBucket(), '60-65': emptyBucket(), '65-70': emptyBucket(), '>70': emptyBucket(),
  };
  const byDir:     Record<RsiDir,     Bucket> = {
    SUBIENDO: emptyBucket(), PLANO: emptyBucket(), BAJANDO: emptyBucket(),
  };
  const byStreak:  Record<ZoneStreak, Bucket> = {
    FUERA: emptyBucket(), RECIEN: emptyBucket(), SOSTENIDO: emptyBucket(), EXTENDIDO: emptyBucket(),
  };

  // Cross NIVEL × DIRECCIÓN BTC (global)
  const cross: Record<string, Bucket> = {};
  for (const lv of LEVELS) for (const d of DIRS) cross[`${lv}|${d}`] = emptyBucket();

  // Cross NIVEL × DIRECCIÓN BTC — split por lado del trade (SHORT / LONG)
  const crossSide: Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };
  for (const side of DIRS2)
    for (const lv of LEVELS)
      for (const d of DIRS)
        crossSide[side][`${lv}|${d}`] = emptyBucket();

  // Por dirección BTC — split por lado
  const byDirSide: Record<Dir2, Record<RsiDir, Bucket>> = {
    SHORT: { SUBIENDO: emptyBucket(), PLANO: emptyBucket(), BAJANDO: emptyBucket() },
    LONG:  { SUBIENDO: emptyBucket(), PLANO: emptyBucket(), BAJANDO: emptyBucket() },
  };

  let totalTrades = 0;
  let noCtx       = 0;

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const result = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL,
      scoreMin: 4,
      captureFeatures: false,
    });

    let count = 0;
    for (const trade of result.resolved) {
      const btc  = lookupBtcRsi(trade.ts, btcMap);
      if (!btc) { noCtx++; continue; }

      const isWin = trade.result === 'TP';
      const pct   = trade.sim.slDistPct;
      const side  = trade.dir as Dir2;

      const lv  = rsiLevel(btc.rsi);
      const dir = rsiDir(btc.delta3h);
      const str = zoneStreak(btc);

      addTrade(byLevel[lv],            isWin, pct);
      addTrade(byDir[dir],             isWin, pct);
      addTrade(byStreak[str],          isWin, pct);
      addTrade(cross[`${lv}|${dir}`],  isWin, pct);
      addTrade(crossSide[side][`${lv}|${dir}`], isWin, pct);
      addTrade(byDirSide[side][dir],   isWin, pct);

      count++;
      totalTrades++;
    }
    console.log(`${count} trades`);
  }

  console.log(`\n  Total trades: ${totalTrades}  |  Sin contexto BTC: ${noCtx}`);

  // ── Tabla 1: Por nivel de RSI BTC ─────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' 1. NIVEL RSI BTC al momento de la señal');
  console.log(sep());
  console.log(`  ${'Nivel'.padEnd(8)} ${'N'.padStart(6)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(9)}  Δ WR vs baseline`);
  console.log(`  ${'─'.repeat(55)}`);

  const baseline = byLevel['40-50']; // zona neutra como referencia
  for (const lv of LEVELS) {
    const b = byLevel[lv];
    const dwrStr = b.n === 0 ? '' : ` (Δ${((b.wins / b.n * 100) - (baseline.wins / baseline.n * 100)).toFixed(1)}pp)`;
    const marker = (b.wins / b.n * 100) > 75 ? ' ◄ ALTO' : (b.wins / b.n * 100) < 65 ? ' ◄ BAJO' : '';
    console.log(`  ${lv.padEnd(8)} ${nStr(b)} ${wr(b).padStart(7)} ${pnlStr(b).padStart(9)} ${dwrStr}${marker}`);
  }

  // ── Tabla 2: Por dirección reciente ──────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' 2. DIRECCIÓN RSI BTC — últimas 3 velas 1h (delta >+2 / ±2 / <-2)');
  console.log(sep());
  console.log(`  ${'Dirección'.padEnd(10)} ${'N'.padStart(6)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(9)}`);
  console.log(`  ${'─'.repeat(38)}`);
  for (const d of DIRS) {
    const b = byDir[d];
    console.log(`  ${d.padEnd(10)} ${nStr(b)} ${wr(b).padStart(7)} ${pnlStr(b).padStart(9)}`);
  }

  // ── Tabla 3: Por tiempo en zona extrema ──────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' 3. TIEMPO EN ZONA EXTREMA (RSI >60 o <40 consecutivo)');
  console.log('    FUERA=no está  RECIÉN=1-2h  SOSTENIDO=3-5h  EXTENDIDO=6h+');
  console.log(sep());
  console.log(`  ${'Estado'.padEnd(12)} ${'N'.padStart(6)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(9)}`);
  console.log(`  ${'─'.repeat(40)}`);
  const STREAKS: ZoneStreak[] = ['FUERA', 'RECIEN', 'SOSTENIDO', 'EXTENDIDO'];
  for (const s of STREAKS) {
    const b = byStreak[s];
    console.log(`  ${s.padEnd(12)} ${nStr(b)} ${wr(b).padStart(7)} ${pnlStr(b).padStart(9)}`);
  }

  // ── Tabla 4: Cross NIVEL × DIRECCIÓN (todas las señales) ─────────────────

  console.log(`\n${sep()}`);
  console.log(' 4. CROSS — NIVEL × DIRECCIÓN BTC (todas las señales, SHORT+LONG mezclados) — WR%');
  console.log(sep());

  process.stdout.write(`  ${'Nivel'.padEnd(8)}`);
  for (const d of DIRS) process.stdout.write(` ${d.padStart(13)}`);
  console.log();
  console.log(`  ${'─'.repeat(8 + DIRS.length * 14)}`);

  for (const lv of LEVELS) {
    process.stdout.write(`  ${lv.padEnd(8)}`);
    for (const d of DIRS) {
      const b = cross[`${lv}|${d}`];
      const cell = b.n === 0 ? '  —       ' : `${wr(b).padStart(6)} N=${String(b.n).padEnd(4)}`;
      process.stdout.write(` ${cell.padStart(13)}`);
    }
    console.log();
  }

  // ── Tabla 5+6: Cross NIVEL × DIRECCIÓN BTC — split SHORT / LONG ──────────

  for (const side of DIRS2) {
    console.log(`\n${sep()}`);
    console.log(` ${side === 'SHORT' ? '5' : '6'}. CROSS — NIVEL × DIRECCIÓN BTC — solo operaciones ${side} en altcoin — WR%`);
    console.log(sep());

    process.stdout.write(`  ${'Nivel'.padEnd(8)}`);
    for (const d of DIRS) process.stdout.write(` ${d.padStart(13)}`);
    console.log();
    console.log(`  ${'─'.repeat(8 + DIRS.length * 14)}`);

    for (const lv of LEVELS) {
      process.stdout.write(`  ${lv.padEnd(8)}`);
      for (const d of DIRS) {
        const b = crossSide[side][`${lv}|${d}`];
        const cell = b.n === 0 ? '  —       ' : `${wr(b).padStart(6)} N=${String(b.n).padEnd(4)}`;
        process.stdout.write(` ${cell.padStart(13)}`);
      }
      console.log();
    }
  }

  // ── Tabla 7: Dirección BTC split SHORT / LONG ────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' 7. DIRECCIÓN BTC (últimas 3h) — split por lado del trade altcoin');
  console.log(sep());
  console.log(`  ${'Dirección BTC'.padEnd(14)} ${'SHORT WR%'.padStart(10)} ${'SHORT N'.padStart(8)} ${'LONG WR%'.padStart(10)} ${'LONG N'.padStart(8)}`);
  console.log(`  ${'─'.repeat(54)}`);
  for (const d of DIRS) {
    const s = byDirSide.SHORT[d];
    const l = byDirSide.LONG[d];
    console.log(`  ${d.padEnd(14)} ${wr(s).padStart(10)} ${nStr(s).padStart(8)} ${wr(l).padStart(10)} ${nStr(l).padStart(8)}`);
  }

  // ── Resumen de hallazgos ──────────────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' CÓMO LEER:');
  console.log('  - WR >75% con N≥30 = condición con edge real para subir capital');
  console.log('  - WR <65% con N≥30 = condición para NO subir capital (o reducir)');
  console.log('  - Tabla 4 = cuál combinación nivel+dir manda sobre el outcome');
  console.log('  - Tabla 5 = misma lectura pero filtrado solo cuando BTC está en zona extrema');
  console.log('  - Si RECIÉN > SOSTENIDO en tabla 3: lo que importa es la transición, no la permanencia');
  console.log('  - Si BAJANDO > SUBIENDO en tabla 2: BTC cediendo es mejor señal que BTC subiendo');
  console.log(sep());
}

main().catch((err) => {
  console.error('\n[ERROR]', err.message, '\n', err.stack);
  process.exit(1);
});
