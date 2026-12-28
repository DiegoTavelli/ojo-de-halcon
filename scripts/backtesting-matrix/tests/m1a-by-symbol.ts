/**
 * tests/m1a-by-symbol.ts
 *
 * Breakdown por símbolo × dirección × tipo (ANCHOR / VAV).
 * Objetivo: detectar outliers donde VAV supera al ANCHOR,
 * o donde LONG y SHORT se comportan distinto por símbolo.
 *
 * Output:
 *   A. Tabla por símbolo: SHORT_ANC | SHORT_VAV | LONG_ANC | LONG_VAV
 *   B. Ranking de símbolos por WR ANCHOR (best → worst)
 *   C. Símbolos donde VAV ≥ ANCHOR (candidatos a excepción)
 *   D. Símbolos donde SHORT ≠ LONG en ≥5pp (asimetría por dirección)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';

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
const addR  = (a: Acc, r: string) => {
  if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++;
};
const nA  = (a: Acc) => a.tp + a.sl + a.open;
const wrA = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slA = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

interface SymRow {
  sym:    string;
  sAnc:   Acc; sVav: Acc;
  lAnc:   Acc; lVav: Acc;
}

const rows: SymRow[] = [];
const totSAnc = mkAcc(); const totSVav = mkAcc();
const totLAnc = mkAcc(); const totLVav = mkAcc();

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);

    const row: SymRow = { sym, sAnc: mkAcc(), sVav: mkAcc(), lAnc: mkAcc(), lVav: mkAcc() };

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      const isAnc = sig.anchorFired;
      const isShort = sig.dir === 'SHORT';

      if (isShort && isAnc)  { addR(row.sAnc, result); addR(totSAnc, result); }
      if (isShort && !isAnc) { addR(row.sVav, result); addR(totSVav, result); }
      if (!isShort && isAnc) { addR(row.lAnc, result); addR(totLAnc, result); }
      if (!isShort && !isAnc){ addR(row.lVav, result); addR(totLVav, result); }
    }

    rows.push(row);
    console.log(`ok (M1A sigs: ${sigs.length})`);
  }

  // ─── Output ─────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(100);
  const SEP2 = '═'.repeat(100);
  const MIN_N = 15; // mínimo para mostrar WR

  const fmt = (acc: Acc) => {
    if (nA(acc) < MIN_N) return `  —  (n=${nA(acc)})`.padEnd(20);
    return `${wrA(acc).toFixed(1)}% sl${slA(acc).toFixed(0)}% n=${String(nA(acc)).padStart(4)}`.padEnd(20);
  };

  const diff = (a: Acc, b: Acc) => {
    if (nA(a) < MIN_N || nA(b) < MIN_N) return '   ?';
    const d = wrA(a) - wrA(b);
    return `${d >= 0 ? '+' : ''}${d.toFixed(0)}pp`;
  };

  // ── Tabla principal ────────────────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` M1A — Breakdown por símbolo × dirección × tipo`);
  console.log(` TOTAL: SHORT_ANC WR ${wrA(totSAnc).toFixed(1)}% n=${nA(totSAnc)} | SHORT_VAV WR ${wrA(totSVav).toFixed(1)}% n=${nA(totSVav)}`);
  console.log(`        LONG_ANC  WR ${wrA(totLAnc).toFixed(1)}% n=${nA(totLAnc)} | LONG_VAV  WR ${wrA(totLVav).toFixed(1)}% n=${nA(totLVav)}`);
  console.log(`${SEP2}`);
  console.log(` ${'SYM'.padEnd(10)} │ ${'SHORT ANCHOR'.padEnd(20)} │ ${'SHORT VAV'.padEnd(20)} │ ${'LONG ANCHOR'.padEnd(20)} │ ${'LONG VAV'.padEnd(20)} │ ANC>VAV?`);
  console.log(SEP);

  for (const r of rows) {
    const ancBetter =
      (nA(r.sAnc) >= MIN_N && nA(r.sVav) >= MIN_N && wrA(r.sAnc) > wrA(r.sVav)) ||
      (nA(r.lAnc) >= MIN_N && nA(r.lVav) >= MIN_N && wrA(r.lAnc) > wrA(r.lVav));
    const ancWorse  =
      (nA(r.sAnc) >= MIN_N && nA(r.sVav) >= MIN_N && wrA(r.sAnc) < wrA(r.sVav)) ||
      (nA(r.lAnc) >= MIN_N && nA(r.lVav) >= MIN_N && wrA(r.lAnc) < wrA(r.lVav));

    const flag = ancWorse && !ancBetter ? ' ← VAV!' : '';
    console.log(
      ` ${r.sym.padEnd(10)} │ ${fmt(r.sAnc)} │ ${fmt(r.sVav)} │ ${fmt(r.lAnc)} │ ${fmt(r.lVav)} │${flag}`
    );
  }

  // ── Ranking ANCHOR por WR (SHORT) ─────────────────────────────────────────
  const ranked = [...rows]
    .filter(r => nA(r.sAnc) >= MIN_N)
    .sort((a, b) => wrA(b.sAnc) - wrA(a.sAnc));

  console.log(`\n${SEP2}`);
  console.log(` Ranking SHORT ANCHOR por WR (mejores primero)`);
  console.log(`${SEP2}`);
  for (const r of ranked) {
    const delta = diff(r.sAnc, r.sVav);
    const dL    = nA(r.sAnc) >= MIN_N && nA(r.lAnc) >= MIN_N
      ? `${(wrA(r.sAnc) - wrA(r.lAnc) >= 0 ? '+' : '')}${(wrA(r.sAnc) - wrA(r.lAnc)).toFixed(0)}pp S>L`
      : '?';
    console.log(
      `  ${r.sym.padEnd(10)}  SHORT_ANC ${wrA(r.sAnc).toFixed(1)}%  n=${String(nA(r.sAnc)).padStart(4)}` +
      `  │  ANC vs VAV: ${delta}  │  S vs L: ${dL}`
    );
  }

  // ── Outliers: VAV ≥ ANCHOR ─────────────────────────────────────────────────
  const outliers = rows.filter(r =>
    (nA(r.sAnc) >= MIN_N && nA(r.sVav) >= MIN_N && wrA(r.sVav) >= wrA(r.sAnc)) ||
    (nA(r.lAnc) >= MIN_N && nA(r.lVav) >= MIN_N && wrA(r.lVav) >= wrA(r.lAnc))
  );

  console.log(`\n${SEP2}`);
  if (outliers.length === 0) {
    console.log(` ✅  Sin outliers — ANCHOR supera a VAV en todos los símbolos con n suficiente`);
  } else {
    console.log(` ⚠️  Outliers donde VAV ≥ ANCHOR (candidatos a excepción)`);
    console.log(`${SEP2}`);
    for (const r of outliers) {
      const s = nA(r.sAnc) >= MIN_N && nA(r.sVav) >= MIN_N && wrA(r.sVav) >= wrA(r.sAnc)
        ? `SHORT VAV ${wrA(r.sVav).toFixed(1)}% vs ANC ${wrA(r.sAnc).toFixed(1)}% (n=${nA(r.sVav)} vs ${nA(r.sAnc)})`
        : '';
      const l = nA(r.lAnc) >= MIN_N && nA(r.lVav) >= MIN_N && wrA(r.lVav) >= wrA(r.lAnc)
        ? `LONG VAV ${wrA(r.lVav).toFixed(1)}% vs ANC ${wrA(r.lAnc).toFixed(1)}% (n=${nA(r.lVav)} vs ${nA(r.lAnc)})`
        : '';
      console.log(`  ${r.sym.padEnd(10)}  ${s}  ${l}`);
    }
  }

  // ── Asimetría SHORT ≠ LONG (≥5pp en ANCHOR) ───────────────────────────────
  const asymmetric = rows.filter(r =>
    nA(r.sAnc) >= MIN_N && nA(r.lAnc) >= MIN_N &&
    Math.abs(wrA(r.sAnc) - wrA(r.lAnc)) >= 5
  );

  console.log(`\n${SEP2}`);
  if (asymmetric.length === 0) {
    console.log(` ✅  Sin asimetría significativa SHORT/LONG por símbolo (todos dentro ±5pp en ANCHOR)`);
  } else {
    console.log(` ℹ️  Símbolos con asimetría SHORT/LONG ≥5pp en ANCHOR`);
    console.log(`${SEP2}`);
    for (const r of asymmetric) {
      const d = wrA(r.sAnc) - wrA(r.lAnc);
      console.log(
        `  ${r.sym.padEnd(10)}  SHORT_ANC ${wrA(r.sAnc).toFixed(1)}%  LONG_ANC ${wrA(r.lAnc).toFixed(1)}%` +
        `  delta ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp  (${d > 0 ? 'SHORT mejor' : 'LONG mejor'})`
      );
    }
  }

  console.log('');
}

main().catch(console.error);
