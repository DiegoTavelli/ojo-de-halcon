/**
 * h68-cima-2026-full.ts
 *
 * Análisis 2026 completo: todos los símbolos del universo productivo.
 *
 * ── Objetivos ─────────────────────────────────────────────────────────────────
 *
 *  1. WR/EV total M1A y CIMA en 2026 (baseline real)
 *  2. CIMA: WR por score (3 vs 4) para cuantificar el gap
 *  3. Dentro de score=3: ¿qué variable rescata trades de mejor calidad?
 *     Variables candidatas a cruzar con score=3:
 *       a) drop ≥8pp  (componente B — ya sabemos que +4pp WR en IS/OOS)
 *       b) rsi1hNorm ≤40 vs ≤45  (el más extremo vs moderado)
 *       c) lower-high 1h (SÍ/NO — h66/h67 mostró resultado mixto en 2026)
 *
 *  4. Propuesta: gate híbrido — score=4 siempre + score=3 solo si drop≥8pp
 *     Validar WR/n de esa combinación vs gate puro ≥3 y ≥4
 *
 * ── Universo ──────────────────────────────────────────────────────────────────
 *
 * 49 símbolos de matrix-params.json.
 * Para 2026 el fetch es corto (~180 días) así que corre rápido.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h68-cima-2026-full.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A }                          from '../../framework/engine/gates';
import { computeCimaLupa }                      from '../../framework/engine/cima-lupa';

import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Universo productivo completo ─────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT', 'PENDLEUSDT',
  'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT', 'OPUSDT', 'ARBUSDT',
  'LDOUSDT', 'WLDUSDT', 'SEIUSDT', 'RUNEUSDT', 'TIAUSDT', 'ENAUSDT',
  'JUPUSDT', 'WIFUSDT', 'BNBUSDT', '1000PEPEUSDT', 'RENDERUSDT', 'STRKUSDT',
  'XRPUSDT', 'ETHUSDT', 'FETUSDT', 'AAVEUSDT', 'CRVUSDT',
  'ADAUSDT', 'DOGEUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT',
  'VETUSDT', 'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT',
  'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT', 'ZECUSDT',
  'KSMUSDT', 'FILUSDT',
];

const REC_FROM = new Date('2026-01-01').getTime();
const REC_TO   = Date.now();
const CTX      = 90 * 86_400_000;

const ATR  = 0.05;
const RR   = 1.2;
const MAX_BARS = 192;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });
function addC(a: Cell, b: Cell): Cell { return { tp: a.tp+b.tp, sl: a.sl+b.sl, pnl: a.pnl+b.pnl }; }
function wr(c: Cell) { const n = c.tp+c.sl; return n ? c.tp/n*100 : 0; }
function ev(c: Cell) { const n = c.tp+c.sl; return n ? c.pnl/n : 0; }
function n(c: Cell)  { return c.tp+c.sl; }
function fmt(c: Cell, bl?: Cell) {
  if (!n(c)) return '   —';
  const s = `n=${n(c).toString().padStart(5)} WR=${wr(c).toFixed(1).padStart(5)}% EV=${ev(c).toFixed(3)}`;
  if (!bl || !n(bl)) return s;
  const dw = wr(c)-wr(bl);
  return s + `  Δ${dw>=0?'+':''}${dw.toFixed(1)}pp`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPrevPeakRsi1h(bars1h: Candle[], rsi1hSeries: number[], ts: number): number | null {
  const idx = bars1h.findIndex((b, i) => b.ts <= ts && (i === bars1h.length-1 || bars1h[i+1].ts > ts));
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1hSeries, idx).prevPeakRsi;
}

function hitTrade(c: Cell, result: 'TP'|'SL') {
  if (result === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

const m1a    = mkCell();

// CIMA por score
const cima3  = mkCell();  // score = 3
const cima4  = mkCell();  // score = 4
const cimaAll = mkCell(); // todos (≥3)

// Score=3 cruzado con variables
const s3_dropYes = mkCell();   // score=3 + drop≥8pp
const s3_dropNo  = mkCell();   // score=3 + drop<8pp
const s3_rsi40   = mkCell();   // score=3 + rsi1hNorm≤40
const s3_rsi4550 = mkCell();   // score=3 + rsi1hNorm 45-50
const s3_lhYes   = mkCell();   // score=3 + lower-high
const s3_lhNo    = mkCell();   // score=3 + higher-high

// Gates híbridos
const hybrid_drop = mkCell();  // score=4 ∪ (score=3 ∧ drop≥8pp)
const hybrid_lh   = mkCell();  // score=4 ∪ (score=3 ∧ lower-high)

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const FETCH_FROM = REC_FROM - CTX;
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, REC_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, REC_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, REC_TO),
  ]);

  const map4h      = build4hContextMap(b4h);
  const map1h      = build1hContextMap(b1h);
  const sigs       = scanSignals(b15m, map4h, map1h, { from: REC_FROM, to: REC_TO });
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  for (const sig of sigs) {
    const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;
    const res = base.result as 'TP'|'SL';

    if (sig.mechanism === 'M1A') {
      if (!evaluateM1A(sig).gate) continue;
      hitTrade(m1a, res);
      continue;
    }

    // CIMA
    const rsi1h     = (sig.ctx1h as any)?.rsi ?? 50;
    const drop      = sig.effectiveDrop ?? 0;
    const prevPeak  = getPrevPeakRsi1h(b1h, rsi1hSeries, sig.ts);
    const lupa      = computeCimaLupa(rsi1h, drop, sig.dir, prevPeak);
    if (lupa.score < 3) continue;

    const score     = lupa.score;
    const norm      = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
    const dropYes   = drop >= 8;
    const lhYes     = prevPeak != null && (sig.dir === 'SHORT' ? prevPeak > sig.m1Rsi : prevPeak < sig.m1Rsi);
    const lhKnown   = prevPeak != null;

    hitTrade(cimaAll, res);
    if (score === 3) hitTrade(cima3, res);
    if (score === 4) hitTrade(cima4, res);

    if (score === 3) {
      if (dropYes)      hitTrade(s3_dropYes, res); else hitTrade(s3_dropNo, res);
      if (norm <= 40)   hitTrade(s3_rsi40, res);
      if (norm > 45)    hitTrade(s3_rsi4550, res);
      if (lhKnown) {
        if (lhYes)      hitTrade(s3_lhYes, res); else hitTrade(s3_lhNo, res);
      }
    }

    // Gates híbridos
    const inHybridDrop = score === 4 || (score === 3 && dropYes);
    const inHybridLh   = score === 4 || (score === 3 && lhYes);
    if (inHybridDrop) hitTrade(hybrid_drop, res);
    if (inHybridLh)   hitTrade(hybrid_lh,   res);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh68 — CIMA 2026 full | ${SYMBOLS.length} símbolos | ATR=${ATR} RR=${RR}`);
  console.log(`  Período: 2026-01-01 → hoy\n`);

  // Secuencial con pausa — 3 fetches por símbolo puede saturar con lotes paralelos
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}...`);
    await runSym(sym);
    console.log(' ok');
    if (i + 1 < SYMBOLS.length) await sleep(2000);
  }

  const sep = '─'.repeat(70);
  console.log(`\n${'═'.repeat(70)}`);
  console.log(` RESULTADOS 2026 — ${SYMBOLS.length} símbolos`);
  console.log(`${'═'.repeat(70)}`);

  console.log(`\n  ── M1A ──────────────────────────────────────────────────────────────`);
  console.log(`  Total:      ${fmt(m1a)}`);

  console.log(`\n  ── CIMA — por score ─────────────────────────────────────────────────`);
  console.log(`  Gate ≥3:    ${fmt(cimaAll)}`);
  console.log(`  Score = 3:  ${fmt(cima3, cimaAll)}`);
  console.log(`  Score = 4:  ${fmt(cima4, cimaAll)}`);

  console.log(`\n  ${sep}`);
  console.log(`  CIMA score=3 desglosado:`);
  console.log(`  ${sep}`);
  console.log(`  drop ≥8pp:       ${fmt(s3_dropYes, cima3)}`);
  console.log(`  drop  <8pp:      ${fmt(s3_dropNo,  cima3)}`);
  console.log(`  rsi1hNorm ≤40:   ${fmt(s3_rsi40,   cima3)}`);
  console.log(`  rsi1hNorm 45-50: ${fmt(s3_rsi4550, cima3)}`);
  console.log(`  lower-high=SÍ:   ${fmt(s3_lhYes,   cima3)}`);
  console.log(`  lower-high=NO:   ${fmt(s3_lhNo,    cima3)}`);

  console.log(`\n  ${sep}`);
  console.log(`  Gates híbridos (comparar vs gate puro ≥3 y ≥4):`);
  console.log(`  ${sep}`);
  console.log(`  gate puro ≥3:                ${fmt(cimaAll)}`);
  console.log(`  gate puro ≥4:                ${fmt(cima4, cimaAll)}`);
  console.log(`  híbrido (≥4 ∪ s3+drop≥8pp): ${fmt(hybrid_drop, cimaAll)}`);
  console.log(`  híbrido (≥4 ∪ s3+lh):       ${fmt(hybrid_lh,   cimaAll)}`);
}

main().catch(console.error);
