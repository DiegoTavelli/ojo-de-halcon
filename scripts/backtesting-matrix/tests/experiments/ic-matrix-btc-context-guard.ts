/**
 * tests/ic-matrix-btc-context-guard.ts
 *
 * Pregunta central:
 *   ¿Tiene edge vetear señales cuando BTC 1h muestra Failure Swing
 *   en dirección contraria al trade?
 *
 * Motivación (2026-06-07):
 *   El scan de las 13:00 ART detectó BULL en varios símbolos.
 *   BTC hizo doble pico bajante en 1h (RSI ~80 → ~65) — Failure Swing SHORT.
 *   El mercado revertió y 24/26 símbolos pasaron a BEAR.
 *   El motor no tenía este contexto BTC en tiempo real.
 *
 * Hipótesis:
 *   - Señales LONG con BTC FS SHORT activo → WR notablemente menor
 *   - Señales SHORT con BTC FS LONG activo → WR notablemente menor
 *   - Señales alineadas con BTC FS → WR igual o mayor al baseline
 *
 * Metodología:
 *   - BTC 1h se fetchea UNA SOLA VEZ para todo el período
 *   - Por cada señal del universo se consulta el estado BTC en ese timestamp
 *   - BTC FS se calcula sobre una ventana de 12 barras 1h (~12h de contexto)
 *   - Pipeline de filtros igual al baseline: C0 + FG + rsiStrong + score≥4
 *   - OOS únicamente: 2024-06-01 → hoy
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-btc-context-guard.ts
 *
 *   SYMBOLS=SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT
 *
 * ─── RESULTADO (2026-06-07, OOS 2024-06-01→hoy, 10 símbolos) ─────────────────
 *
 * HIPÓTESIS INCORRECTA — el veto está invertido.
 *
 * Baseline (C0+FG+RSI≥65+score≥4):    WR=71.4%  N=4946
 * BTC sin FS activo (neutro):          WR=70.5%  N=4489  ← el contexto MÁS DÉBIL
 * BTC FS alineado con el trade:        WR=78.1%  N=269
 * BTC FS CONTRARIO al trade:           WR=81.9%  N=188   ← el contexto MÁS FUERTE
 *
 * Caso más notable:
 *   SHORT + BTC FS alcista (contrario): WR=84.8% N=99
 *   → BTC rebota, altcoin se sobrecalienta → fracaso del rally = señal más limpia
 *
 * El veto hubiera eliminado las 188 señales de mejor WR (-0.4pp al portfolio).
 *
 * CONCLUSIÓN:
 *   No implementar veto. La presencia de BTC FS en cualquier dirección
 *   es un contexto de MAYOR calidad, no de riesgo.
 *   Exploración futura: priorizar/subir sizing cuando BTC FS activo.
 *   El nivel de RSI de BTC (sin FS) no discrimina (70-72%, plano).
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';
import { calcWilderRsi, detectFailureSwing } from '../framework/indicators/index';
import type { Candle } from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = (
  process.env.SYMBOLS ??
  'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'
).split(',');

const LEVERAGE  = 10;
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// Cuántas barras 1h de BTC miramos hacia atrás para detectar FS
const BTC_FS_LOOKBACK = 12;   // 12h de contexto BTC
const SLOT_1H = 3_600_000;

// ─── BTC Context Map ──────────────────────────────────────────────────────────
// Para cada slot 1h: RSI de BTC y si hay FS SHORT o LONG activo

interface BtcCtx {
  rsi:       number;
  fsShort:   boolean;   // FS bajista activo (malo para LONG)
  fsLong:    boolean;   // FS alcista activo (malo para SHORT)
  fsShortPh: number;    // fase numérica SHORT (0-4)
  fsLongPh:  number;    // fase numérica LONG  (0-4)
}

const PHASE_MAP: Record<string, number> = {
  NONE: 0, PEAK1_FOUND: 1, PULLBACK_FOUND: 2, PEAK2_FOUND: 3, CONFIRMED: 4,
};

function buildBtcContextMap(bars1h: Candle[]): Map<number, BtcCtx> {
  const closes = bars1h.map((b) => b.c);
  const rsi    = calcWilderRsi(closes);
  const map    = new Map<number, BtcCtx>();

  for (let i = BTC_FS_LOOKBACK + 1; i < bars1h.length; i++) {
    const ts     = bars1h[i].ts;
    const window = rsi.slice(Math.max(0, i - BTC_FS_LOOKBACK), i + 1);

    const fsS = detectFailureSwing(window, 'SHORT', BTC_FS_LOOKBACK);
    const fsL = detectFailureSwing(window, 'LONG',  BTC_FS_LOOKBACK);

    map.set(ts, {
      rsi:       rsi[i] ?? NaN,
      fsShort:   fsS.detected || fsS.phase === 'PEAK2_FOUND',
      fsLong:    fsL.detected || fsL.phase === 'PEAK2_FOUND',
      fsShortPh: PHASE_MAP[fsS.phase] ?? 0,
      fsLongPh:  PHASE_MAP[fsL.phase] ?? 0,
    });
  }

  return map;
}

function lookupBtc(ts: number, btcMap: Map<number, BtcCtx>): BtcCtx | null {
  const slot = Math.floor(ts / SLOT_1H) * SLOT_1H;
  return btcMap.get(slot) ?? null;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

interface TradeStat {
  n:   number;
  wr:  number;
  pnl: number;
}

function calcStats(trades: { result: string }[]): TradeStat {
  const n    = trades.length;
  if (!n) return { n: 0, wr: 0, pnl: 0 };
  const wins = trades.filter((t) => t.result === 'TP').length;
  const wr   = wins / n * 100;
  const pnl  = (wins * 1.5 - (n - wins)) * LEVERAGE;
  return { n, wr, pnl };
}

function row(label: string, s: TradeStat, flag = ''): void {
  if (!s.n) { console.log(`  ${label.padEnd(48)} N=    0`); return; }
  const bar  = '█'.repeat(Math.round(s.wr / 5));
  const nflag = s.n < 30 ? ' (n<30)' : '';
  console.log(
    `  ${label.padEnd(48)} N=${String(s.n).padStart(5)}  WR=${s.wr.toFixed(1).padStart(5)}%  PnL${LEVERAGE}x=${s.pnl.toFixed(0).padStart(5)}%${nflag}${flag}`
  );
}

function sep(c = '═', n = 76): string { return c.repeat(n); }

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${sep()}`);
  console.log(' IC Matrix — BTC Context Guard');
  console.log(' ¿Vetear señales cuando BTC 1h muestra Failure Swing contrario tiene edge?');
  console.log(` OOS: 2024-06-01 → hoy  |  C0+FG+RSI≥65+score≥4  |  ${LEVERAGE}x`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(sep());

  // ── Fetch BTC 1h una sola vez ─────────────────────────────────────────────
  process.stdout.write('\n  Fetching BTC 1h... ');
  const btcBars1h = await fetchCandles('BTCUSDT', '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
  console.log(`${btcBars1h.length} barras`);

  const btcMap = buildBtcContextMap(btcBars1h);
  console.log(`  BTC context map: ${btcMap.size} slots 1h\n`);

  // ── Acumuladores por categoría ────────────────────────────────────────────
  // Baseline: todas las señales que pasan C0+FG+RSI+score≥4
  const all:          { result: string; dir: string }[] = [];

  // Split por contexto BTC en el momento de la señal
  const btcFsOpposite:  { result: string }[] = [];  // BTC FS contrario al trade → veto
  const btcFsAligned:   { result: string }[] = [];  // BTC FS alineado con el trade → refuerzo
  const btcFsNone:      { result: string }[] = [];  // BTC sin FS activo → neutro

  // Split LONG vs SHORT con BTC context
  const longBtcFsBear:  { result: string }[] = [];  // LONG con BTC FS SHORT → peor caso
  const longBtcFsBull:  { result: string }[] = [];  // LONG con BTC FS LONG  → mejor caso
  const longBtcNoFs:    { result: string }[] = [];

  const shortBtcFsBull: { result: string }[] = [];  // SHORT con BTC FS LONG → peor caso
  const shortBtcFsBear: { result: string }[] = [];  // SHORT con BTC FS SHORT → mejor caso
  const shortBtcNoFs:   { result: string }[] = [];

  // Por fase BTC (0=NONE … 4=CONFIRMED) — cuánto importa la intensidad
  const byPhaseOpposite: { result: string }[][] = [[], [], [], [], []];

  // BTC RSI buckets en el momento de la señal
  const btcRsiLow:  { result: string }[] = [];  // BTC RSI <45
  const btcRsiMid:  { result: string }[] = [];  // BTC RSI 45-55
  const btcRsiHigh: { result: string }[] = [];  // BTC RSI >55

  let noCtxCount = 0;

  // ── Procesar cada símbolo ─────────────────────────────────────────────────
  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);

    const ctxFrom = FROM_OOS - CTX_EXTRA;
    const bars4h  = await fetchCandles(symbol, '4h', ctxFrom, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', ctxFrom, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    // Pipeline estándar: C0+H3veto+RSI≥65+FG+score≥4
    const result = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL,
      scoreMin: 4,
      captureFeatures: false,
    });

    const resolved = result.resolved;
    console.log(`${resolved.length} trades resueltos`);

    for (const trade of resolved) {
      const btc = lookupBtc(trade.ts, btcMap);
      if (!btc || isNaN(btc.rsi)) { noCtxCount++; continue; }

      all.push({ result: trade.result, dir: trade.dir });

      const isLong  = trade.dir === 'LONG';
      const isShort = trade.dir === 'SHORT';

      // BTC FS contrario = btcFS en dirección opuesta al trade
      const btcOpposite = isLong  ? btc.fsShort : btc.fsLong;
      const btcAligned  = isLong  ? btc.fsLong  : btc.fsShort;
      const oppPhase    = isLong  ? btc.fsShortPh : btc.fsLongPh;

      if (btcOpposite) {
        btcFsOpposite.push({ result: trade.result });
        byPhaseOpposite[Math.min(oppPhase, 4)].push({ result: trade.result });
      } else if (btcAligned) {
        btcFsAligned.push({ result: trade.result });
      } else {
        btcFsNone.push({ result: trade.result });
      }

      // LONG split
      if (isLong) {
        if (btc.fsShort) longBtcFsBear.push({ result: trade.result });
        else if (btc.fsLong) longBtcFsBull.push({ result: trade.result });
        else longBtcNoFs.push({ result: trade.result });
      }

      // SHORT split
      if (isShort) {
        if (btc.fsLong)  shortBtcFsBull.push({ result: trade.result });
        else if (btc.fsShort) shortBtcFsBear.push({ result: trade.result });
        else shortBtcNoFs.push({ result: trade.result });
      }

      // BTC RSI bucket
      if (btc.rsi < 45)       btcRsiLow.push({ result: trade.result });
      else if (btc.rsi <= 55) btcRsiMid.push({ result: trade.result });
      else                    btcRsiHigh.push({ result: trade.result });
    }
  }

  const allLong  = all.filter((t) => t.dir === 'LONG');
  const allShort = all.filter((t) => t.dir === 'SHORT');

  // ── OUTPUT ────────────────────────────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' BASELINE — todas las señales (C0+FG+RSI≥65+score≥4)');
  console.log(sep());
  row('Todas', calcStats(all), '  ◄ referencia');
  row('LONG', calcStats(allLong));
  row('SHORT', calcStats(allShort));
  console.log(`  (sin contexto BTC: ${noCtxCount} trades descartados)`);

  console.log(`\n${sep()}`);
  console.log(' IMPACTO BTC FAILURE SWING — split principal');
  console.log(' Contrario = BTC FS en dirección opuesta al trade (hipótesis: peor WR)');
  console.log(sep());
  row('BTC sin FS activo (neutro)', calcStats(btcFsNone));
  row('BTC FS ALINEADO con el trade', calcStats(btcFsAligned), '  ← esperar mejor');
  row('BTC FS CONTRARIO al trade  ', calcStats(btcFsOpposite), '  ← esperar peor ⚠');

  console.log(`\n${sep('─')}`);
  console.log(' Δ WR si se vetean señales con BTC FS contrario:');
  const baseWr   = calcStats(all).wr;
  const sinVeto  = calcStats([...btcFsAligned, ...btcFsNone]);
  const deltaWr  = sinVeto.wr - baseWr;
  console.log(`  Baseline:                          WR=${baseWr.toFixed(1)}%`);
  console.log(`  Sin señales BTC FS contrario:      WR=${sinVeto.wr.toFixed(1)}%  Δ${deltaWr >= 0 ? '+' : ''}${deltaWr.toFixed(1)}pp`);
  const vetoPct = btcFsOpposite.length / (all.length || 1) * 100;
  console.log(`  Señales vetadas: ${btcFsOpposite.length}/${all.length} (${vetoPct.toFixed(1)}% del total)`);

  console.log(`\n${sep()}`);
  console.log(' DETALLE LONG — BTC context en el momento de la señal');
  console.log(sep());
  row('LONG + BTC neutro (sin FS)',   calcStats(longBtcNoFs));
  row('LONG + BTC FS alcista (LONG)', calcStats(longBtcFsBull), '  ← contexto favorable');
  row('LONG + BTC FS bajista (SHORT)',calcStats(longBtcFsBear), '  ← VETO candidato ⚠');

  console.log(`\n${sep()}`);
  console.log(' DETALLE SHORT — BTC context en el momento de la señal');
  console.log(sep());
  row('SHORT + BTC neutro (sin FS)',  calcStats(shortBtcNoFs));
  row('SHORT + BTC FS bajista (SHORT)',calcStats(shortBtcFsBear), '  ← contexto favorable');
  row('SHORT + BTC FS alcista (LONG)',calcStats(shortBtcFsBull), '  ← VETO candidato ⚠');

  console.log(`\n${sep()}`);
  console.log(' INTENSIDAD DEL FS BTC CONTRARIO — por fase (0=NONE … 4=CONFIRMED)');
  console.log(' ¿A partir de qué fase el veto tiene más impacto?');
  console.log(sep());
  const phaseLabels = ['NONE(0)', 'PEAK1(1)', 'PULLBACK(2)', 'PEAK2(3)', 'CONFIRMED(4)'];
  for (let ph = 1; ph <= 4; ph++) {
    row(`BTC FS contrario fase=${ph} ${phaseLabels[ph]}`, calcStats(byPhaseOpposite[ph]));
  }
  // Acumulado ≥ cada fase
  console.log(`\n  Acumulado ≥ fase N:`);
  for (let ph = 1; ph <= 4; ph++) {
    const subset = byPhaseOpposite.slice(ph).flat();
    row(`  BTC FS contrario ≥ fase ${ph}`, calcStats(subset));
  }

  console.log(`\n${sep()}`);
  console.log(' BTC RSI LEVEL en el momento de la señal');
  console.log(' (independiente del FS — ¿el nivel absoluto de BTC predice el outcome?)');
  console.log(sep());
  row('BTC RSI <45  (sobrevendido)',  calcStats(btcRsiLow));
  row('BTC RSI 45-55 (neutro)',       calcStats(btcRsiMid));
  row('BTC RSI >55  (sobrecomprado)', calcStats(btcRsiHigh));

  console.log(`\n${sep()}`);
  console.log(' CÓMO LEER ESTE OUTPUT:');
  console.log(sep());
  console.log('  Criterio de impacto del veto:');
  console.log('    ΔWR ≥ +3pp al eliminar señales BTC FS contrario → veto tiene edge real');
  console.log('    ΔWR <  2pp → BTC FS no discrimina, no agregar capa');
  console.log('    WR de señales vetadas < baseline -5pp → esas señales son las malas');
  console.log('');
  console.log('  Para implementar en producción:');
  console.log('    Si hay edge → activar veto desde fase ≥N (usar tabla de intensidad)');
  console.log('    No es un indicador de entrada — solo un filtro de contexto macro');
  console.log(sep());
}

main().catch((err) => {
  console.error('\n[ERROR]', err.message, '\n', err.stack);
  process.exit(1);
});
