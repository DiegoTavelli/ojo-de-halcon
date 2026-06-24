/**
 * h71-m1a-score-breakdown.ts
 *
 * ¿Qué WR tienen los scores Lupa M1A 4, 5, 6 que HOY no entran (gate ≥7)?
 *
 * Metodología idéntica a h65 (el test productivo validado):
 *   - Framework real: detectM1A → evaluateLupaM1A (sin volumeRatio = idéntico a producción)
 *   - Gates productivos: c0Ok + h3Ok + fgOk + drop ≥5pp + zona ≥60
 *   - Universo completo: 49 símbolos
 *   - Período OOS: 2024-06-01 → hoy
 *
 * Lo que agrega vs h65:
 *   - Captura TODAS las señales M1A (fires=true Y fires=false)
 *   - Agrupa por score individual y muestra WR de cada banda
 *   - Compara "entran hoy" vs "no entran hoy" vs "score específico 4/5/6"
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h71-m1a-score-breakdown.ts
 */

import { fetchCandles }                          from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB }                 from '../../framework/indicators/index';
import { scanSignals }                           from '../../framework/engine/signal-scanner';
import { simulateTrade }                         from '../../framework/engine/trade-simulator';
import { evaluateLupaM1A }                       from '../../framework/model/lupa-m1a';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const OOS_START = new Date('2025-06-01T00:00:00Z').getTime();
const OOS_FRESH = new Date('2026-03-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const ATR_MULT  = 0.20;

interface Trade {
  sym:     string;
  ts:      number;
  win:     boolean;
  score:   number;
  fires:   boolean;  // true = entra hoy (score ≥7 o ≥5 con rsi1h<55)
  period:  'IS' | 'OOS' | 'OOS_FRESH';
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h  = build4hContextMap(bars4h);
    const map1h  = build1hContextMap(bars1h);
    const rsi15m = calcWilderRsi(bars15m.map(b => b.c));
    const bb15m  = calcBB(bars15m.map(b => b.c));

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 60, thresholdLong: 40, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 3 >= bars15m.length) continue;

      // Gates productivos idénticos a h65
      if (!signal.c0Ok) continue;
      if (!signal.h3Ok) continue;
      if (!signal.fgOk) continue;

      const rsiNext  = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;

      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      if (drop1 < 5) continue; // drop mínimo M1A = 5pp

      const bar      = bars15m[i];
      const range    = bar.h - bar.l;
      const wickRatio   = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;
      const rsiSlope3   = i >= 3 ? Math.abs(rsi15m[i] - rsi15m[i-3]) / 3 : undefined;
      const drop3       = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;

      const lupa = evaluateLupaM1A({
        rsiPeak:          m1Rsi,
        direction:        dir,
        peakCount:        signal.peakCount,
        hInWindow:        signal.hInWindow,
        rsiSlope3,
        wickRatio,
        rsi4hDirectional: signal.ctx4h.rsiDirectional,
        macdHistSlope4h:  signal.ctx4h.macdHistSlope,
        macdHistSlope1h:  signal.ctx1h.macdHistSlope,
        barsSinceFlip4h:  signal.ctx4h.barsSinceFlip,
        rsi1h:            signal.ctx1h.rsi,
        // volumeRatio omitido intencionalmente → idéntico a producción
      });

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      out.push({
        sym,
        ts:     signal.ts,
        win:    sim.result === 'TP',
        score:  lupa.score,
        fires:  lupa.enterOnM1,
        period: period(signal.ts),
      });
    }

    return out;
  } catch (e) {
    console.error(`  [${sym}] error:`, (e as Error).message.slice(0, 60));
    return [];
  }
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function row(label: string, trades: Trade[], pad = 30) {
  if (!trades.length) { console.log(`  ${label.padEnd(pad)} n=   0  WR=   N/A`); return; }
  const wins = trades.filter(t => t.win).length;
  const wr   = (wins / trades.length * 100).toFixed(1);
  console.log(`  ${label.padEnd(pad)} n=${String(trades.length).padStart(5)}  WR=${String(wr+'%').padStart(6)}`);
}

async function main() {
  console.log(`\n⏬  Procesando ${SYMBOLS.length} símbolos...`);

  const allTrades: Trade[] = [];
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);
    const trades = await processSym(sym);
    allTrades.push(...trades);
    process.stdout.write(` ${trades.length} señales\n`);
  }

  const oosAll   = allTrades.filter(t => t.period !== 'IS');
  const oosFresh = allTrades.filter(t => t.period === 'OOS_FRESH');

  for (const [label, base] of [['OOS 2024-06 → hoy', oosAll], ['OOS FRESCO 2026-03 → hoy', oosFresh]] as [string, Trade[]][]) {
    console.log(`\n${'═'.repeat(65)}`);
    console.log(` ${label}`);
    console.log('═'.repeat(65));
    console.log();

    console.log('── ENTRAN HOY (score ≥7 o ≥5 con rsi1h<55) ──────────────────────');
    row('TOTAL ENTRAN',    base.filter(t => t.fires));
    row('  score ≥10',     base.filter(t => t.fires && t.score >= 10));
    row('  score 7-9',     base.filter(t => t.fires && t.score >= 7 && t.score <= 9));
    row('  score 5-6 boost', base.filter(t => t.fires && t.score >= 5 && t.score < 7));
    console.log();

    console.log('── NO ENTRAN (BELOW_THRESHOLD) ──────────────────────────────────');
    row('TOTAL BELOW',     base.filter(t => !t.fires));
    row('  score 6',       base.filter(t => !t.fires && t.score === 6));
    row('  score 5',       base.filter(t => !t.fires && t.score === 5));
    row('  score 4',       base.filter(t => !t.fires && t.score === 4));
    row('  score 3',       base.filter(t => !t.fires && t.score === 3));
    row('  score ≤2',      base.filter(t => !t.fires && t.score <= 2));
    console.log();

    console.log('── DISTRIBUCIÓN COMPLETA (todos los scores) ─────────────────────');
    const scores = [...new Set(base.map(t => t.score))].sort((a, b) => a - b);
    for (const sc of scores) {
      const enters = base.filter(t => t.score === sc && t.fires).length;
      const total  = base.filter(t => t.score === sc).length;
      const tag    = enters === total ? '✓ entra' : enters > 0 ? '~ boost' : '✗ below';
      row(`  score ${sc}  [${tag}]`, base.filter(t => t.score === sc));
    }
    console.log();

    // Delta: si bajáramos el gate a 6
    const gate6 = base.filter(t => t.score >= 6);
    const gate7 = base.filter(t => t.fires);
    console.log('── IMPACTO DE BAJAR GATE A ≥6 ──────────────────────────────────');
    row('Con gate ≥6 (hipotético)', gate6);
    row('Con gate actual ≥7',      gate7);
    const newSignals = base.filter(t => !t.fires && t.score === 6);
    row('  señales nuevas (solo sc=6)', newSignals);
  }
}

main().catch(console.error);
