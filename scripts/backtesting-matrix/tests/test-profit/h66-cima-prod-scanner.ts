/**
 * h66-cima-prod-scanner.ts
 *
 * CIMA con scanner productivo exacto (scanCimaSignalsProd):
 *   - S1 4h capturado al entrar en zona (stale), igual que producción
 *   - Peaks buscados dentro de ventana activa de 6h (24 velas 15m)
 *   - Gates h3Ok, fgOk, detectCimaProd aplicados sobre cada peak
 *
 * Comparación M1A (scanSignals) vs CIMA (scanCimaSignalsProd).
 * 49 símbolos productivos.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h66-cima-prod-scanner.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
import { scanSignals, scanCimaSignalsProd } from '../../framework/engine/signal-scanner';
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

    const out: Trade[] = [];

    // ── M1A — scanner estándar ────────────────────────────────────────────────
    const m1aSignals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    for (const signal of m1aSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 3 >= bars15m.length) continue;
      if (!signal.c0Ok) continue;
      if (!signal.h3Ok) continue;
      if (!signal.fgOk) continue;

      const rsiNext  = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;

      const drop1     = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      const drop3     = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;
      const bar       = bars15m[i];
      const range     = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;
      const rsiSlope3 = i >= 3 ? Math.abs(rsi15m[i] - rsi15m[i-3]) / 3 : undefined;

      const result = detectM1A(signal, {
        drop1, drop3, rsiSlope3, wickRatio,
        rsi4hDirectional: signal.ctx4h.rsiDirectional,
        macdHistSlope4h:  signal.ctx4h.macdHistSlope,
        macdHistSlope1h:  signal.ctx1h.macdHistSlope,
        barsSinceFlip4h:  signal.ctx4h.barsSinceFlip,
        bb15m:            bb15m[i],
        rsi1h:            signal.ctx1h.rsi,
      }, drop1);

      if (result?.fires) {
        const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
        if (sim.result !== 'OPEN') {
          out.push({ sym, ts: signal.ts, win: sim.result === 'TP',
                     mech: 'M1A', dir, period: period(signal.ts) });
        }
      }
    }

    // ── CIMA — scanner productivo (S1 stale) ─────────────────────────────────
    const cimaSignals = scanCimaSignalsProd(bars15m, map4h, map1h, { from: FROM, to: TO });

    for (const signal of cimaSignals) {
      const { m1Idx: j, dir } = signal;
      if (j + 3 >= bars15m.length) continue;
      if (!signal.h3Ok) continue;
      if (!signal.fgOk) continue;

      const rsiNext = rsi15m[j + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? signal.m1Rsi - rsiNext : rsiNext - signal.m1Rsi;

      // Slope RSI 1h: última vela cerrada (idxNow-1) vs 4h antes (idxNow-5)
      let idxNow = -1;
      for (let k = bars1h.length - 1; k >= 0; k--) {
        if (bars1h[k].ts <= signal.ts) { idxNow = k; break; }
      }
      const rsi1hSlope4h = idxNow >= 5
        ? rsi1hArr[idxNow - 1] - rsi1hArr[idxNow - 5]
        : undefined;

      const result = detectCimaProd(signal, drop1, rsi1hSlope4h);

      if (result?.fires) {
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
  console.log('\nCargando (49 símbolos) — CIMA con scanner productivo (S1 stale)...');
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
  console.log(' M1A vs CIMA-PROD-SCANNER — S1 stale — 49 símbolos activos');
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
  const bySym = SYMBOLS
    .map(sym => {
      const g = cimaFresh.filter(t => t.sym === sym);
      return { sym, n: g.length, wr: g.length ? g.filter(t => t.win).length / g.length * 100 : NaN };
    })
    .filter(s => s.n >= 2)
    .sort((a, b) => b.wr - a.wr);

  for (const s of bySym) {
    const bar = s.wr >= 80 ? '✓' : s.wr < 60 ? '✗' : ' ';
    console.log(`${bar} ${s.sym.padEnd(14)} ${String(s.n).padStart(4)} ${s.wr.toFixed(1).padStart(6)}%`);
  }

  console.log('\n── CIMA OOS FRESCO — SHORT vs LONG ─────────────────────────────────');
  for (const dir of ['SHORT', 'LONG'] as const) {
    const g = cimaFresh.filter(t => t.dir === dir);
    const w = g.filter(t => t.win).length;
    console.log(`  ${dir}: n=${g.length}  WR=${g.length ? (w/g.length*100).toFixed(1)+'%' : 'N/A'}`);
  }

  console.log('\n' + '═'.repeat(74) + '\n');
}

main().catch(console.error);
