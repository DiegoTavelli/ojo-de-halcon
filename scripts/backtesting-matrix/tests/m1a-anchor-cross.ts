/**
 * tests/m1a-anchor-cross.ts
 *
 * Cross-matrix ANCHOR × rsi1hNorm × lupaV3 para M1A.
 *
 * Hallazgo previo:
 *   VAV  (drop en 1 vela):      WR 47.8%  ← ruido
 *   ANCHOR (acumulado en ≤2):   WR 69.7%  ← señal real
 *
 * Preguntas:
 *   1. ¿El ANCHOR mantiene su ventaja en todos los buckets de rsi1hNorm?
 *   2. ¿Cuál es el umbral óptimo de lupaV3 para ANCHOR? (¿sigue siendo ≥7 o puede bajarse?)
 *   3. ¿VAV tiene algún sub-segmento rescatable (rsi1h muy bajo)?
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slrA  = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// Dimensiones
const RSI1H_LEVELS = [40, 45, 50, 55, 999] as const; // 999 = sin filtro
const LUPA_LEVELS  = [3, 5, 7, 9]          as const;

type RsiKey  = typeof RSI1H_LEVELS[number];
type LupaKey = typeof LUPA_LEVELS[number];

// Grid: [anchor|vav][lupaLevel][rsiLevel]
const grid: Record<'anc' | 'vav', Map<string, Acc>> = {
  anc: new Map(),
  vav: new Map(),
};

for (const l of LUPA_LEVELS)
  for (const r of RSI1H_LEVELS) {
    grid.anc.set(`${l}_${r}`, mkAcc());
    grid.vav.set(`${l}_${r}`, mkAcc());
  }

const totals = { anc: mkAcc(), vav: mkAcc(), all: mkAcc() };

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h   = build4hContextMap(b4h);
    const map1h   = build1hContextMap(b1h);
    const closes  = b15m.map((c: Candle) => c.c);
    const rsi15m  = calcWilderRsi(closes, 14);
    const bb15m   = calcBB(closes);
    const atr4h   = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr   = b4h.map((_: Candle, i: number) => map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const ts4h    = b4h.map((c: Candle) => c.ts);

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(totals.all, result);

      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4h, s1Arr, ts4h);
      if (!ft) continue;

      const rsi1hNorm = sig.dir === 'SHORT'
        ? (sig.ctx1h as any)?.rsi ?? 50
        : 100 - ((sig.ctx1h as any)?.rsi ?? 50);

      const bucket  = sig.anchorFired ? 'anc' : 'vav';
      const lupaV3  = ft.lupaScoreV3;

      addR(totals[bucket], result);

      for (const lTh of LUPA_LEVELS) {
        if (lupaV3 < lTh) continue;
        for (const rTh of RSI1H_LEVELS) {
          if (rsi1hNorm > rTh) continue;
          grid[bucket].get(`${lTh}_${rTh}`)!.tp  += result === 'TP'   ? 1 : 0;
          grid[bucket].get(`${lTh}_${rTh}`)!.sl  += result === 'SL'   ? 1 : 0;
          grid[bucket].get(`${lTh}_${rTh}`)!.open+= result === 'OPEN' ? 1 : 0;
        }
      }
    }
    console.log('ok');
  }

  // ─── Output ───────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(82);
  const SEP2 = '═'.repeat(82);
  const base = wrA(totals.all);

  const rsiLabels: Record<RsiKey, string> = {
    40: 'rsi≤40', 45: 'rsi≤45', 50: 'rsi≤50', 55: 'rsi≤55', 999: 'sin rsi'
  };

  const cell = (acc: Acc) => {
    if (nA(acc) < 25) return '    —      ';
    const wr = wrA(acc);
    const d  = wr - base;
    const mk = d >= 10 ? '◄◄' : d >= 5 ? '◄ ' : d >= 3 ? '· ' : '  ';
    return `${wr.toFixed(0)}%(${(d >= 0 ? '+' : '')}${d.toFixed(0)})${mk} ${String(nA(acc)).padStart(5)}`;
  };

  const colW = 16;
  const header = `           │ ` + RSI1H_LEVELS.map(r => rsiLabels[r].padEnd(colW)).join(' │ ');

  // ── Sección 1: ANCHOR grid ────────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` ANCHOR (drop acumulado ≤2 velas) — WR total ANCHOR: ${wrA(totals.anc).toFixed(1)}%  n=${nA(totals.anc)}`);
  console.log(` Base total M1A: ${base.toFixed(1)}%  n=${nA(totals.all)}`);
  console.log(` Formato: WR%(delta) ◄ n`);
  console.log(`${SEP2}`);
  console.log(header);
  console.log(SEP);
  for (const lTh of LUPA_LEVELS) {
    const cols = RSI1H_LEVELS.map(r => cell(grid.anc.get(`${lTh}_${r}`)!).padEnd(colW)).join(' │ ');
    console.log(` lupaV3≥${lTh}  │ ${cols}`);
  }

  // ── Sección 2: VAV grid ───────────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` VAV (drop en 1 vela sola) — WR total VAV: ${wrA(totals.vav).toFixed(1)}%  n=${nA(totals.vav)}`);
  console.log(`${SEP2}`);
  console.log(header);
  console.log(SEP);
  for (const lTh of LUPA_LEVELS) {
    const cols = RSI1H_LEVELS.map(r => cell(grid.vav.get(`${lTh}_${r}`)!).padEnd(colW)).join(' │ ');
    console.log(` lupaV3≥${lTh}  │ ${cols}`);
  }

  // ── Sección 3: ventaja ANCHOR sobre VAV por celda ────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` VENTAJA ANCHOR sobre VAV (WR_anchor − WR_vav) por combinación`);
  console.log(`${SEP2}`);
  console.log(header);
  console.log(SEP);
  for (const lTh of LUPA_LEVELS) {
    const cols = RSI1H_LEVELS.map(r => {
      const a = grid.anc.get(`${lTh}_${r}`)!;
      const v = grid.vav.get(`${lTh}_${r}`)!;
      if (nA(a) < 25 || nA(v) < 25) return '    —      '.padEnd(colW);
      const diff = wrA(a) - wrA(v);
      const mk = diff >= 15 ? '◄◄' : diff >= 10 ? '◄ ' : diff >= 5 ? '· ' : '  ';
      return `${(diff >= 0 ? '+' : '')}${diff.toFixed(0)}pp ${mk}`.padEnd(colW);
    }).join(' │ ');
    console.log(` lupaV3≥${lTh}  │ ${cols}`);
  }

  // ── Sección 4: top candidatos ANCHOR (n ≥ 100) ───────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` TOP candidatos ANCHOR (n ≥ 100, ordenados por WR)`);
  console.log(`${SEP2}`);
  console.log(` combinación                     │    n    │   WR   │  SL%  │  delta vs base`);
  console.log(SEP);

  type Entry = { label: string; wr: number; sl: number; n: number; d: number };
  const entries: Entry[] = [];
  for (const lTh of LUPA_LEVELS) {
    for (const rTh of RSI1H_LEVELS) {
      const acc = grid.anc.get(`${lTh}_${rTh}`)!;
      if (nA(acc) < 100) continue;
      entries.push({
        label: `ANCHOR lupaV3≥${lTh} + rsi1h≤${rTh === 999 ? '∞' : rTh}`,
        wr: wrA(acc), sl: slrA(acc), n: nA(acc), d: wrA(acc) - base,
      });
    }
  }
  entries.sort((a, b) => b.wr - a.wr);
  for (const e of entries) {
    const mk = e.d >= 10 ? ' ◄◄' : e.d >= 5 ? ' ◄ ' : e.d >= 3 ? ' ·  ' : '    ';
    console.log(
      ` ${e.label.padEnd(32)} │ ${String(e.n).padStart(7)} │ ${e.wr.toFixed(1)}%  │ ${e.sl.toFixed(1)}%  │  +${e.d.toFixed(1)}pp${mk}`
    );
  }

  console.log(`\n ◄◄ delta ≥10pp  ◄ delta ≥5pp  · delta ≥3pp\n`);
}

main().catch(console.error);
