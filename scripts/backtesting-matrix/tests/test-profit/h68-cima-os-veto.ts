/**
 * h68-cima-os-veto.ts
 *
 * Gate: vetar CIMA si el precio venía rebotando desde OS (extremo OPUESTO reciente).
 *
 * Para SHORT: vetar si RSI 1h estuvo ≤40 en las últimas Xh (vino subiendo desde OS)
 * Para LONG:  vetar si RSI 1h estuvo ≥60 en las últimas Xh (vino bajando desde OB)
 *
 * También probamos RSI 15m como alternativa.
 * Base: modelo h57 (slope gate + Lupa V1).
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h68-cima-os-veto.ts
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

interface Trade {
  sym:    string;
  ts:     number;
  win:    boolean;
  dir:    'SHORT' | 'LONG';
  period: 'IS' | 'OOS' | 'OOS_FRESH';
  // RSI 1h mínimo/máximo en ventanas previas
  rsi1hMinLast12h: number;  // para SHORT: ¿estuvo bajo?
  rsi1hMinLast24h: number;
  rsi1hMinLast48h: number;
  rsi1hMaxLast12h: number;  // para LONG: ¿estuvo alto?
  rsi1hMaxLast24h: number;
  rsi1hMaxLast48h: number;
  // RSI 15m
  rsi15mOppLast24h: boolean; // hubo extremo opuesto en 15m últimas 24h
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

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 3 >= bars15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      // Gate slope 1h (igual a h57)
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow === -1 && bars1h[j].ts <= signal.ts)             idxNow  = j;
        if (idxNow !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      // Lupa V1
      const prev1h  = dir === 'SHORT' ? findPrev1h(peaks1h, signal.ts) : findPrev1h(troughs1h, signal.ts);
      const bar     = bars15m[i];
      const range   = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;

      const lupa = evaluateLupaCima({
        rsiPeak: m1Rsi, direction: dir, prev1hExtreme: prev1h,
        rsi1h: signal.ctx1h.rsi, wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });
      if (!lupa.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // ── Calcular RSI 1h mín/máx en ventanas previas (usando barras cerradas) ──
      // idxNow-1 = última barra 1h cerrada antes del signal
      const i1h = idxNow - 1;
      function rsi1hStatInWindow(bars: number): { min: number; max: number } {
        let min = Infinity, max = -Infinity;
        for (let k = Math.max(0, i1h - bars + 1); k <= i1h; k++) {
          const r = rsi1hArr[k];
          if (!isNaN(r)) { min = Math.min(min, r); max = Math.max(max, r); }
        }
        return { min: isFinite(min) ? min : NaN, max: isFinite(max) ? max : NaN };
      }
      const w12h = rsi1hStatInWindow(12);
      const w24h = rsi1hStatInWindow(24);
      const w48h = rsi1hStatInWindow(48);

      // RSI 15m: ¿hubo extremo opuesto en últimas 24h (96 velas)?
      let rsi15mOppLast24h = false;
      for (let k = Math.max(0, i - 96); k < i; k++) {
        const r = rsi15m[k];
        if (isNaN(r)) continue;
        if (dir === 'SHORT' && r <= 40) { rsi15mOppLast24h = true; break; }
        if (dir === 'LONG'  && r >= 60) { rsi15mOppLast24h = true; break; }
      }

      out.push({
        sym, ts: signal.ts, win: sim.result === 'TP',
        dir, period: period(signal.ts),
        rsi1hMinLast12h: w12h.min,
        rsi1hMinLast24h: w24h.min,
        rsi1hMinLast48h: w48h.min,
        rsi1hMaxLast12h: w12h.max,
        rsi1hMaxLast24h: w24h.max,
        rsi1hMaxLast48h: w48h.max,
        rsi15mOppLast24h,
      });
    }

    return out;
  } catch {
    return [];
  }
}

async function main() {
  console.log('\nCargando (49 símbolos) — veto extremo opuesto RSI 1h...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }
  console.log('\n');

  // Para SHORT el "extremo opuesto" es RSI 1h ≤ threshold (vino de OS)
  // Para LONG  el "extremo opuesto" es RSI 1h ≥ threshold (vino de OB)
  const thresholds = [35, 40, 45] as const;
  const windows    = [
    { label: '12h', minKey: 'rsi1hMinLast12h' as const, maxKey: 'rsi1hMaxLast12h' as const },
    { label: '24h', minKey: 'rsi1hMinLast24h' as const, maxKey: 'rsi1hMaxLast24h' as const },
    { label: '48h', minKey: 'rsi1hMinLast48h' as const, maxKey: 'rsi1hMaxLast48h' as const },
  ];

  const periods: Array<{ label: string; fn: (t: Trade) => boolean }> = [
    { label: 'IS',     fn: t => t.period === 'IS' },
    { label: 'OOS',    fn: t => t.period === 'OOS' },
    { label: 'FRESH',  fn: t => t.period === 'OOS_FRESH' },
    { label: 'TOTAL',  fn: _ => true },
  ];

  console.log('═'.repeat(80));
  console.log(' h68 — Veto extremo opuesto RSI 1h — 49 símbolos');
  console.log('═'.repeat(80));
  console.log(`\nBase (h57): n=${all.length}  IS=${wr(all.filter(t=>t.period==='IS'))}  OOS=${wr(all.filter(t=>t.period==='OOS'))}  FRESH=${wr(all.filter(t=>t.period==='OOS_FRESH'))}`);

  for (const win of windows) {
    for (const thr of thresholds) {
      // Veto: SHORT si RSI 1h min en ventana <= thr (vino de OS)
      //       LONG  si RSI 1h max en ventana >= (100-thr) (vino de OB)
      const oppThr = 100 - thr;
      const gated = all.filter(t => {
        if (t.dir === 'SHORT') return t[win.minKey] > thr;   // no hubo OS reciente
        else                   return t[win.maxKey] < oppThr; // no hubo OB reciente
      });

      const base = all.length;
      const veto = ((base - gated.length) / base * 100).toFixed(0);
      const oosWr = wr(gated.filter(t => t.period === 'OOS'));
      const freshWr = wr(gated.filter(t => t.period === 'OOS_FRESH'));
      console.log(`  RSI1h opp ≤${thr} | ventana ${win.label} | n=${String(gated.length).padStart(6)} veto=${veto}%  OOS=${oosWr}  FRESH=${freshWr}`);
    }
  }

  // ── RSI 15m veto ───────────────────────────────────────────────────────────
  console.log('\n── RSI 15m: extremo opuesto en últimas 24h ─────────────────────────');
  const gated15m = all.filter(t => !t.rsi15mOppLast24h);
  const veto15m  = ((all.length - gated15m.length) / all.length * 100).toFixed(0);
  console.log(`  Sin extremo opuesto 15m (24h) | n=${gated15m.length} veto=${veto15m}%  OOS=${wr(gated15m.filter(t=>t.period==='OOS'))}  FRESH=${wr(gated15m.filter(t=>t.period==='OOS_FRESH'))}`);

  // ── Mejor combinación: detalle por período ──────────────────────────────────
  console.log('\n── Detalle por período — mejor gate (RSI1h ≤40 veto, 24h) ──────────');
  const best = all.filter(t =>
    t.dir === 'SHORT' ? t.rsi1hMinLast24h > 40 : t.rsi1hMaxLast24h < 60
  );
  console.log(`${'Período'.padEnd(26)} ${'n'.padStart(6)} ${'WR'.padStart(8)} ${'veto%'.padStart(7)}`);
  console.log('─'.repeat(52));
  for (const { label, fn } of periods) {
    const b = all.filter(fn);
    const g = best.filter(fn);
    const v = b.length ? ((b.length - g.length) / b.length * 100).toFixed(0) + '%' : '';
    console.log(`${label.padEnd(26)} ${n(g)} ${wr(g).padStart(8)} ${v.padStart(7)}`);
  }

  console.log('\n' + '═'.repeat(80) + '\n');
}

main().catch(console.error);
