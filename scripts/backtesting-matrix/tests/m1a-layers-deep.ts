/**
 * tests/m1a-layers-deep.ts
 *
 * Exploración profunda de layers adicionales para M1A.
 * Base confirmada: rsi1hNorm ≤50 = +6pp, ≤40 = +15pp.
 * Pregunta: ¿qué otras capas mejoran WR sin destruir N?
 *
 * Dimensiones exploradas:
 *   A. VAV vs anchor     — ¿el drop acumulado tiene peor WR? ¿interactúa con rsi1h?
 *   B. wickRatio         — predictor más fuerte de lupaV3 individualmente
 *   C. c0Ok (S1=BEAR)    — las señales contra-tendencia S1, ¿cuánto pesan?
 *   D. Combinaciones     — VAV + rsi1h≤50, VAV + rsi1h≤50 + wickRatio bajo
 *
 * Referencia fija: rsi1hNorm ≤50, lupaV3 ≥5 → WR 61.6% n=5311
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

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slrA  = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// ── A: VAV vs anchor ────────────────────────
const vav        = mkAcc(); // anchorFired=false
const anchor     = mkAcc(); // anchorFired=true
const vav50      = mkAcc(); // VAV + rsi1h≤50
const anchor50   = mkAcc(); // anchor + rsi1h≤50
const vav40      = mkAcc(); // VAV + rsi1h≤40
const anchor40   = mkAcc(); // anchor + rsi1h≤40

// ── B: wickRatio (sin rsi1h gate, con rsi1h≤50) ─
// wickRatio < 0.20 → fuerte (wick corta respecto a rango)
// wickRatio < 0.35 → medio
// wickRatio ≥ 0.35 → débil
const wickStrong      = mkAcc();
const wickMid         = mkAcc();
const wickWeak        = mkAcc();
const wickStrong50    = mkAcc(); // + rsi1h≤50
const wickMid50       = mkAcc();
const wickWeak50      = mkAcc();

// ── C: c0Ok (S1 BEAR/BULL alineado) ─────────
const c0Yes       = mkAcc(); // c0Ok=true (S1 alineado)
const c0No        = mkAcc(); // c0Ok=false (contra-tendencia S1)
const c0Yes50     = mkAcc(); // c0Ok + rsi1h≤50
const c0No50      = mkAcc();

// ── D: Combinaciones selectas ────────────────
// VAV + rsi1h≤50 + wickStrong
const combo_vav50wick  = mkAcc();
// VAV + rsi1h≤50 + c0Ok
const combo_vav50c0    = mkAcc();
// VAV + rsi1h≤50 + wickStrong + c0Ok
const combo_vav50both  = mkAcc();
// rsi1h≤50 + wickStrong (solo, sin VAV gate)
const combo_50wick     = mkAcc();
// rsi1h≤50 + c0Ok
const combo_50c0       = mkAcc();
// rsi1h≤50 + wickStrong + c0Ok
const combo_50wc0      = mkAcc();

const allM1a = mkAcc();
const ref50  = mkAcc(); // referencia: rsi1h≤50 (nuestro gate base)

// ─── Main ─────────────────────────────────────────────────────────────────────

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
    const s1Arr4h = b4h.map((_: Candle, i: number) => map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs= b4h.map((c: Candle) => c.ts);

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(allM1a, result);

      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4h, s1Arr4h, bars4hTs);
      if (!ft) continue;

      const ctx1h     = sig.ctx1h as any;
      const rsi1h     = ctx1h?.rsi ?? 50;
      const rsi1hNorm = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;

      const isAnchor = sig.anchorFired;
      const wick     = ft.wickRatio;
      const isC0     = sig.c0Ok;

      const r50  = rsi1hNorm <= 50;
      const r40  = rsi1hNorm <= 40;
      const wS   = wick < 0.20;
      const wM   = wick >= 0.20 && wick < 0.35;
      const wW   = wick >= 0.35;

      // Referencia base ≤50
      if (r50) addR(ref50, result);

      // A — VAV vs anchor
      if (!isAnchor) addR(vav, result);
      else           addR(anchor, result);
      if (!isAnchor && r50) addR(vav50, result);
      if ( isAnchor && r50) addR(anchor50, result);
      if (!isAnchor && r40) addR(vav40, result);
      if ( isAnchor && r40) addR(anchor40, result);

      // B — wickRatio
      if (wS) addR(wickStrong, result);
      if (wM) addR(wickMid, result);
      if (wW) addR(wickWeak, result);
      if (wS && r50) addR(wickStrong50, result);
      if (wM && r50) addR(wickMid50, result);
      if (wW && r50) addR(wickWeak50, result);

      // C — c0Ok
      if ( isC0) addR(c0Yes, result);
      if (!isC0) addR(c0No, result);
      if ( isC0 && r50) addR(c0Yes50, result);
      if (!isC0 && r50) addR(c0No50, result);

      // D — combinaciones
      if (!isAnchor && r50 && wS)          addR(combo_vav50wick, result);
      if (!isAnchor && r50 && isC0)        addR(combo_vav50c0, result);
      if (!isAnchor && r50 && wS && isC0)  addR(combo_vav50both, result);
      if (r50 && wS)                       addR(combo_50wick, result);
      if (r50 && isC0)                     addR(combo_50c0, result);
      if (r50 && wS && isC0)               addR(combo_50wc0, result);
    }
    console.log(`ok`);
  }

  // ─── Output ───────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(74);
  const SEP2 = '═'.repeat(74);
  const base  = wrA(allM1a);
  const ref   = wrA(ref50);

  const row = (label: string, acc: Acc, refWr = base) => {
    if (nA(acc) < 20) return `  ${label.padEnd(38)} n=${String(nA(acc)).padStart(5)}  (insuf.)`;
    const wr = wrA(acc);
    const d  = wr - refWr;
    const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    return (
      `  ${label.padEnd(38)}` +
      ` n=${String(nA(acc)).padStart(6)} │` +
      ` WR ${wr.toFixed(1)}%  SL ${slrA(acc).toFixed(1)}%` +
      ` │ ${(d >= 0 ? '+' : '')}${d.toFixed(1)}pp${mk}`
    );
  };

  console.log(`\n${SEP2}`);
  console.log(` M1A — Exploración de layers adicionales`);
  console.log(` Base total:       WR ${base.toFixed(1)}%  n=${nA(allM1a)}`);
  console.log(` Ref rsi1h≤50:     WR ${ref.toFixed(1)}%   n=${nA(ref50)}  (delta vs base = ${(ref-base).toFixed(1)}pp)`);
  console.log(`${SEP2}`);

  // ── A: VAV vs anchor ──────────────────────────────────────────────────────
  console.log(`\n── A: VAV vs ANCHOR  (delta vs base ${base.toFixed(0)}%) ──────────────────────────`);
  console.log(SEP);
  console.log(row('VAV  (drop en 1 vela)',        vav));
  console.log(row('ANCHOR (drop acumulado ≤2)',   anchor));
  console.log(row('VAV  + rsi1h≤50',              vav50));
  console.log(row('ANCHOR + rsi1h≤50',            anchor50));
  console.log(row('VAV  + rsi1h≤40',              vav40));
  console.log(row('ANCHOR + rsi1h≤40',            anchor40));

  // ── B: wickRatio ──────────────────────────────────────────────────────────
  console.log(`\n── B: WICK RATIO  (delta vs base ${base.toFixed(0)}%) ──────────────────────────────`);
  console.log(SEP);
  console.log(row('wickRatio < 0.20  (fuerte)',     wickStrong));
  console.log(row('wickRatio 0.20-0.35 (medio)',    wickMid));
  console.log(row('wickRatio ≥ 0.35  (débil)',      wickWeak));
  console.log(row('wickStrong + rsi1h≤50',          wickStrong50));
  console.log(row('wickMid    + rsi1h≤50',          wickMid50));
  console.log(row('wickWeak   + rsi1h≤50',          wickWeak50));

  // ── C: c0Ok ───────────────────────────────────────────────────────────────
  console.log(`\n── C: S1 BEAR gate (c0Ok)  (delta vs base ${base.toFixed(0)}%) ──────────────────`);
  console.log(SEP);
  console.log(row('c0Ok = true  (S1 alineado)',     c0Yes));
  console.log(row('c0Ok = false (contra S1)',       c0No));
  console.log(row('c0Ok=true + rsi1h≤50',           c0Yes50));
  console.log(row('c0Ok=false + rsi1h≤50',          c0No50));

  // ── D: Combinaciones (delta vs ref rsi1h≤50) ──────────────────────────────
  console.log(`\n── D: COMBINACIONES  (delta vs ref rsi1h≤50  WR ${ref.toFixed(1)}%) ──────────────`);
  console.log(SEP);
  console.log(row('VAV + rsi1h≤50 + wickStrong',    combo_vav50wick, ref));
  console.log(row('VAV + rsi1h≤50 + c0Ok',          combo_vav50c0,   ref));
  console.log(row('VAV + rsi1h≤50 + wick + c0Ok',   combo_vav50both, ref));
  console.log(row('rsi1h≤50 + wickStrong',           combo_50wick,    ref));
  console.log(row('rsi1h≤50 + c0Ok',                combo_50c0,      ref));
  console.log(row('rsi1h≤50 + wickStrong + c0Ok',   combo_50wc0,     ref));

  console.log(`\n ◄ delta ≥5pp  · delta ≥3pp\n`);
}

main().catch(console.error);
