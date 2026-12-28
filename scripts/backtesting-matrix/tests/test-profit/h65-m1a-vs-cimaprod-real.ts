/**
 * h65-m1a-vs-cimaprod-real.ts
 *
 * Misma comparación M1A vs CIMA pero usando detectCimaProd — réplica exacta
 * del código productivo (failure-swing-entry.service.ts + lupa-cima V2).
 *
 * Diferencias vs h64:
 *   - Usa detectCimaProd en lugar de detectCima (V1 legacy score≥5)
 *   - Slope RSI 1h calculado sobre vela cerrada (idxNow-1) para evitar look-ahead
 *   - La S1 gate se delega a detectCimaProd (usa signal.ctx4h.s1, idéntico a producción)
 *
 * Períodos:
 *   IS:         2024-06-01 → 2025-06-01
 *   OOS:        2025-06-01 → 2026-03-01
 *   OOS FRESCO: 2026-03-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h65-m1a-vs-cimaprod-real.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectM1A, detectCimaProd } from '../../framework/model/detector';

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
  sym:    string;
  ts:     number;
  win:    boolean;
  mech:   'M1A' | 'CIMA';
  dir:    'SHORT' | 'LONG';
  period: 'IS' | 'OOS' | 'OOS_FRESH';
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

function wr(arr: Trade[]): string {
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}
function n(arr: Trade[]): string { return String(arr.length).padStart(5); }

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const bb15m    = calcBB(bars15m.map(b => b.c));

    // threshold amplio: captura M1A (≥60) y CIMA (48-62)
    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 35, thresholdLong: 65, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 3 >= bars15m.length) continue;

      // Gates comunes productivos
      if (!signal.c0Ok) continue;
      if (!signal.h3Ok) continue;
      if (!signal.fgOk) continue;

      const rsiNext = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;

      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      const drop3 = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;

      const bar   = bars15m[i];
      const range = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;

      const rsiSlope3 = i >= 3 ? Math.abs(rsi15m[i] - rsi15m[i-3]) / 3 : undefined;

      // ── M1A ──────────────────────────────────────────────────────────────────
      const m1aResult = detectM1A(signal, {
        drop1, drop3,
        rsiSlope3,
        wickRatio,
        rsi4hDirectional: signal.ctx4h.rsiDirectional,
        macdHistSlope4h:  signal.ctx4h.macdHistSlope,
        macdHistSlope1h:  signal.ctx1h.macdHistSlope,
        barsSinceFlip4h:  signal.ctx4h.barsSinceFlip,
        bb15m:            bb15m[i],
        rsi1h:            signal.ctx1h.rsi,
      }, drop1);

      if (m1aResult?.fires) {
        const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
        if (sim.result !== 'OPEN') {
          out.push({ sym, ts: signal.ts, win: sim.result === 'TP',
                     mech: 'M1A', dir, period: period(signal.ts) });
        }
      }

      // ── CIMA — detectCimaProd (réplica exacta de producción) ─────────────────
      // Zona: [48,62) SHORT / (38,52] LONG
      const inZoneCima = dir === 'SHORT'
        ? m1Rsi >= 48 && m1Rsi < 62
        : m1Rsi > 38 && m1Rsi <= 52;
      if (!inZoneCima) continue;

      // Slope RSI 1h — usar vela CERRADA (idxNow-1) para evitar look-ahead.
      // Encuentra la última 1h bar cuyo ts <= signal.ts, luego retrocede 4 barras.
      // idxNow-1 es la última vela cerrada; idxNow-5 es 4h antes de ella.
      let idxNow = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (bars1h[j].ts <= signal.ts) { idxNow = j; break; }
      }
      let rsi1hSlope4h: number | undefined;
      if (idxNow >= 5) {
        // idxNow puede ser la vela parcialmente abierta → usar idxNow-1 (cerrada)
        rsi1hSlope4h = rsi1hArr[idxNow - 1] - rsi1hArr[idxNow - 5];
      }

      const cimaResult = detectCimaProd(signal, drop1, rsi1hSlope4h);

      if (cimaResult?.fires) {
        const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
        if (sim.result !== 'OPEN') {
          out.push({ sym, ts: signal.ts, win: sim.result === 'TP',
                     mech: 'CIMA', dir, period: period(signal.ts) });
        }
      }
    }

    return out;
  } catch (e) {
    return [];
  }
}

async function main() {
  console.log('\nCargando datos (49 símbolos productivos) — CIMA v2 prod...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }
  console.log('\n');

  const m1a  = all.filter(t => t.mech === 'M1A');
  const cima = all.filter(t => t.mech === 'CIMA');

  const periods: Array<{ label: string; fn: (t: Trade) => boolean }> = [
    { label: 'IS     (jun24→jun25)', fn: t => t.period === 'IS' },
    { label: 'OOS    (jun25→mar26)', fn: t => t.period === 'OOS' },
    { label: 'FRESCO (mar26→hoy)',   fn: t => t.period === 'OOS_FRESH' },
  ];

  console.log('═'.repeat(74));
  console.log(' M1A vs CIMA-PROD — Modelo productivo exacto — 49 símbolos');
  console.log('═'.repeat(74));
  console.log(`${'Período'.padEnd(26)} ${'M1A n'.padStart(6)} ${'M1A WR'.padStart(8)} ${'CIMA n'.padStart(7)} ${'CIMA WR'.padStart(8)}`);
  console.log('─'.repeat(60));

  for (const { label, fn } of periods) {
    const m = m1a.filter(fn);
    const c = cima.filter(fn);
    console.log(`${label.padEnd(26)} ${n(m)} ${wr(m).padStart(8)} ${n(c)} ${wr(c).padStart(8)}`);
  }

  console.log('─'.repeat(60));
  console.log(`${'TOTAL'.padEnd(26)} ${n(m1a)} ${wr(m1a).padStart(8)} ${n(cima)} ${wr(cima).padStart(8)}`);

  // ── Por dirección ───────────────────────────────────────────────────────────
  console.log('\n── Por dirección ────────────────────────────────────────────────────');
  console.log(`${''.padEnd(26)} ${'M1A n'.padStart(6)} ${'M1A WR'.padStart(8)} ${'CIMA n'.padStart(7)} ${'CIMA WR'.padStart(8)}`);
  console.log('─'.repeat(60));
  for (const dir of ['SHORT', 'LONG'] as const) {
    for (const { label, fn } of periods) {
      const m = m1a.filter(t => t.dir === dir).filter(fn);
      const c = cima.filter(t => t.dir === dir).filter(fn);
      console.log(`${(dir+' '+label).padEnd(26)} ${n(m)} ${wr(m).padStart(8)} ${n(c)} ${wr(c).padStart(8)}`);
    }
  }

  // ── CIMA por símbolo OOS FRESCO ─────────────────────────────────────────────
  console.log('\n── CIMA: por símbolo en período FRESCO (mar26→hoy) ─────────────────');
  console.log(`${'Símbolo'.padEnd(16)} ${'n'.padStart(4)} ${'WR'.padStart(7)}`);
  console.log('─'.repeat(30));
  const cimaFresh = cima.filter(t => t.period === 'OOS_FRESH');
  const bySym = SYMBOLS.map(sym => {
    const g = cimaFresh.filter(t => t.sym === sym);
    return { sym, n: g.length, wr: g.length ? g.filter(t => t.win).length / g.length * 100 : NaN };
  }).filter(s => s.n >= 3).sort((a, b) => b.wr - a.wr);

  for (const s of bySym) {
    const bar = s.wr >= 80 ? '✓' : s.wr < 60 ? '✗' : ' ';
    console.log(`${bar} ${s.sym.padEnd(14)} ${String(s.n).padStart(4)} ${s.wr.toFixed(1).padStart(6)}%`);
  }

  // ── Resumen de convicción CIMA ──────────────────────────────────────────────
  console.log('\n── CIMA OOS FRESCO — distribución total SHORT/LONG ─────────────────');
  for (const dir of ['SHORT', 'LONG'] as const) {
    const g = cimaFresh.filter(t => t.dir === dir);
    console.log(`  ${dir}: n=${g.length}  WR=${g.length ? (g.filter(t=>t.win).length/g.length*100).toFixed(1)+'%' : 'N/A'}`);
  }

  console.log('\n' + '═'.repeat(74) + '\n');
}

main().catch(console.error);
