/**
 * h67-cima-prior-extreme.ts
 *
 * Gate nuevo: ¿hubo un RSI extremo (≥60 SHORT / ≤40 LONG) en las últimas 24h?
 *
 * Hipótesis: CIMA válido = lower high post-distribución (Cardwell NRev).
 *            Si RSI nunca llegó a extremo ≥60 recientemente, el CIMA es un
 *            rebote desde OS, no una distribución. → vetar.
 *
 * Base: modelo h57 validado (slope gate + Lupa V1, sin c0/h3/fg).
 * Comparación: con gate vs sin gate en IS / OOS / OOS_FRESH.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h67-cima-prior-extreme.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { evaluateLupaCima } from '../../framework/model/lupa-cima';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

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

// Ventanas a probar para el lookback del extremo previo
const LOOKBACK_WINDOWS = [48, 96, 192] as const; // velas 15m = 12h, 24h, 48h

interface Trade {
  sym:    string;
  ts:     number;
  win:    boolean;
  dir:    'SHORT' | 'LONG';
  period: 'IS' | 'OOS' | 'OOS_FRESH';
  // ¿hubo extremo previo en cada ventana?
  hadExtreme48:  boolean;
  hadExtreme96:  boolean;
  hadExtreme192: boolean;
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16*3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms; let best: Rsi1hExtreme | null = null;
  for (const e of ex) if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  return best;
}

function wr(arr: Trade[]): string {
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}
function n(arr: Trade[]): string { return String(arr.length).padStart(6); }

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

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    // Modelo h57: threshold amplio para capturar zona CIMA, sin c0/h3/fg
    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      // Zona CIMA
      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 3 >= bars15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      // Gate slope 1h (h57 — usa idxNow sin corrección, igual que h57 original)
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow === -1 && bars1h[j].ts <= signal.ts)             idxNow  = j;
        if (idxNow !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      // Lupa V1 (modelo h57)
      const prev1h  = dir === 'SHORT'
        ? findPrev1h(peaks1h, signal.ts)
        : findPrev1h(troughs1h, signal.ts);
      const bar   = bars15m[i];
      const range = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;

      const lupa = evaluateLupaCima({
        rsiPeak:         m1Rsi,
        direction:       dir,
        prev1hExtreme:   prev1h,
        rsi1h:           signal.ctx1h.rsi,
        wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });
      if (!lupa.enterOnCima) continue;

      // Gate nuevo: ¿hubo RSI extremo en las últimas N velas?
      // SHORT: ¿hubo algún rsi15m[i-N..i-1] >= 60?
      // LONG:  ¿hubo algún rsi15m[i-N..i-1] <= 40?
      function hadExtremeInWindow(lookback: number): boolean {
        const start = Math.max(0, i - lookback);
        for (let k = start; k < i; k++) {
          const r = rsi15m[k];
          if (isNaN(r)) continue;
          if (dir === 'SHORT' && r >= 60) return true;
          if (dir === 'LONG'  && r <= 40) return true;
        }
        return false;
      }

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      out.push({
        sym, ts: signal.ts, win: sim.result === 'TP',
        dir, period: period(signal.ts),
        hadExtreme48:  hadExtremeInWindow(48),
        hadExtreme96:  hadExtremeInWindow(96),
        hadExtreme192: hadExtremeInWindow(192),
      });
    }

    return out;
  } catch {
    return [];
  }
}

async function main() {
  console.log('\nCargando (49 símbolos) — gate extremo RSI previo...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }
  console.log('\n');

  const periods: Array<{ label: string; fn: (t: Trade) => boolean }> = [
    { label: 'IS     (jun24→jun25)', fn: t => t.period === 'IS' },
    { label: 'OOS    (jun25→mar26)', fn: t => t.period === 'OOS' },
    { label: 'FRESCO (mar26→hoy)',   fn: t => t.period === 'OOS_FRESH' },
    { label: 'TOTAL',                fn: _ => true },
  ];

  const gates: Array<{
    label:  string;
    filter: (t: Trade) => boolean;
  }> = [
    { label: 'Sin gate (base h57)',   filter: _ => true },
    { label: 'Con extremo ≤12h',      filter: t => t.hadExtreme48  },
    { label: 'Con extremo ≤24h',      filter: t => t.hadExtreme96  },
    { label: 'Con extremo ≤48h',      filter: t => t.hadExtreme192 },
    { label: 'SIN extremo ≤24h',      filter: t => !t.hadExtreme96  },
  ];

  console.log('═'.repeat(78));
  console.log(' h67 — Gate: RSI extremo previo — 49 símbolos');
  console.log('═'.repeat(78));

  for (const gate of gates) {
    const sub = all.filter(gate.filter);
    console.log(`\n── ${gate.label} ──`);
    console.log(`${'Período'.padEnd(26)} ${'n'.padStart(6)} ${'WR'.padStart(8)} ${'veto%'.padStart(7)}`);
    console.log('─'.repeat(52));
    for (const { label, fn } of periods) {
      const base  = all.filter(fn);
      const gated = sub.filter(fn);
      const veto  = base.length ? ((base.length - gated.length) / base.length * 100).toFixed(0) + '%' : '';
      console.log(`${label.padEnd(26)} ${n(gated)} ${wr(gated).padStart(8)} ${veto.padStart(7)}`);
    }
  }

  // ── Detalle: sin gate vs con extremo ≤24h por dirección ──────────────────
  console.log('\n═'.repeat(78));
  console.log(' Por dirección — base vs con extremo ≤24h');
  console.log('─'.repeat(60));
  for (const dir of ['SHORT', 'LONG'] as const) {
    console.log(`\n  ${dir}:`);
    for (const { label, fn } of periods) {
      const base  = all.filter(t => t.dir === dir).filter(fn);
      const gated = base.filter(t => t.hadExtreme96);
      const veto  = base.length ? ((base.length - gated.length) / base.length * 100).toFixed(0) + '%' : '';
      console.log(`    ${label.padEnd(26)} base ${n(base)} ${wr(base).padStart(8)} │ gated ${n(gated)} ${wr(gated).padStart(8)} veto ${veto}`);
    }
  }

  console.log('\n' + '═'.repeat(78) + '\n');
}

main().catch(console.error);
