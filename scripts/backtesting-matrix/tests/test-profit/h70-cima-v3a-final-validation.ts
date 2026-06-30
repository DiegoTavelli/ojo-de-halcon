/**
 * h70 — Validación IS/OOS/REC CIMA Score V3a — Framework hermético
 *
 * Objetivo: confirmar que la nueva función de scoring en producción
 * (ic-matrix-lupa-cima.service.ts) replica exactamente los resultados
 * del framework (gates.ts::evaluateCIMA + cima-lupa.ts V3a).
 *
 * Score V3a desplegado:
 *   rsi1hNorm ≤45→+2 | ≤50→+1
 *   drop≥8pp       →+1
 *   lower-high 1h  →+1  (prevPeakRsi via computeRsiShapeContext zigzag 1h)
 *   Gate: ≥4
 *
 * Períodos:
 *   IS:  2023-01-01 → 2024-06-01
 *   OOS: 2024-06-01 → 2025-12-31
 *   REC: 2026-01-01 → hoy
 *
 * 49 símbolos (universo productivo completo).
 * Rate limit Binance: fetch secuencial 1 símbolo a la vez, 2s sleep.
 *
 * Referencia h69 (10 símbolos, IS/OOS):
 *   V3a: IS 75.0% / OOS 73.4% / 2026 69.7%  drift 1.6pp ✅
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Universo productivo ──────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT', 'PENDLEUSDT',
  'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT', 'OPUSDT', 'ARBUSDT',
  'LDOUSDT', 'WLDUSDT', 'SEIUSDT', 'RUNEUSDT', 'TIAUSDT', 'ENAUSDT',
  'JUPUSDT', 'WIFUSDT', 'BNBUSDT', '1000PEPEUSDT', 'RENDERUSDT', 'STRKUSDT',
  'XRPUSDT', 'ETHUSDT', 'FETUSDT', 'AAVEUSDT', 'CRVUSDT',
  'ADAUSDT', 'DOGEUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT',
  'VETUSDT', 'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT',
  'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT', 'ZECUSDT',
  'IOTAUSDT', 'STXUSDT',
];

// ─── Config ───────────────────────────────────────────────────────────────────

const IS_FROM  = new Date('2023-01-01').getTime();
const IS_TO    = new Date('2024-06-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const REC_FROM = new Date('2026-01-01').getTime();
const REC_TO   = Date.now();
const CTX      = 90 * 86_400_000;   // contexto previo para RSI estable
const FETCH_FROM = IS_FROM - CTX;

const ATR      = 0.05;
const RR       = 1.2;
const MAX_BARS = 96;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });
function add(a: Cell, r: 'TP'|'SL') {
  if (r === 'TP') { a.tp++; a.pnl += RR; } else { a.sl++; a.pnl -= 1; }
}
function wr(c: Cell)  { const n = c.tp+c.sl; return n ? c.tp/n*100 : NaN; }
function ev_val(c: Cell) { const n = c.tp+c.sl; return n ? c.pnl/n : NaN; }
function nn(c: Cell)  { return c.tp+c.sl; }

// ─── Helper: prevPeakRsi 1h ───────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  const idx = bars1h.findIndex((b, i) =>
    b.ts <= sigTs && (i === bars1h.length - 1 || bars1h[i + 1].ts > sigTs),
  );
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

// ─── Acumuladores por período ─────────────────────────────────────────────────

// Por mecanismo
const is_m1a  = mkCell(); const oos_m1a  = mkCell(); const rec_m1a  = mkCell();
const is_cima_all  = mkCell(); const oos_cima_all  = mkCell(); const rec_cima_all  = mkCell();
const is_cima_gate = mkCell(); const oos_cima_gate = mkCell(); const rec_cima_gate = mkCell();

// CIMA por score (para verificar distribución)
const is_s3  = mkCell(); const oos_s3  = mkCell(); const rec_s3  = mkCell();
const is_s4  = mkCell(); const oos_s4  = mkCell(); const rec_s4  = mkCell();

// Combinado M1A(ANCHOR) + CIMA(gate)
const is_comb = mkCell(); const oos_comb = mkCell(); const rec_comb = mkCell();

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, REC_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, REC_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, REC_TO),
  ]);
  if (b15m.length < 200) return;

  const map4h      = build4hContextMap(b4h);
  const map1h      = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  // Rango completo = IS + OOS + REC
  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: REC_TO });

  for (const sig of sigs) {
    const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;
    const res = base.result as 'TP'|'SL';

    // Período
    const t = sig.ts;
    const isIS  = t >= IS_FROM  && t < IS_TO;
    const isOOS = t >= OOS_FROM && t < OOS_TO;
    const isREC = t >= REC_FROM && t <= REC_TO;
    if (!isIS && !isOOS && !isREC) continue;

    if (sig.mechanism === 'M1A') {
      if (isIS)  add(is_m1a,  res);
      if (isOOS) add(oos_m1a, res);
      if (isREC) add(rec_m1a, res);
      // M1A no tiene gate aquí — reportamos todo ANCHOR (anchorFired)
      // Para combinado usamos solo anchorFired
      if ((sig as any).anchorFired) {
        if (isIS)  add(is_comb,  res);
        if (isOOS) add(oos_comb, res);
        if (isREC) add(rec_comb, res);
      }
      continue;
    }

    if (sig.mechanism === 'CIMA') {
      const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
      const ev = evaluateCIMA(sig, prevPeak);

      if (isIS)  add(is_cima_all,  res);
      if (isOOS) add(oos_cima_all, res);
      if (isREC) add(rec_cima_all, res);

      if (ev.score === 3) {
        if (isIS)  add(is_s3,  res);
        if (isOOS) add(oos_s3, res);
        if (isREC) add(rec_s3, res);
      }
      if (ev.score >= 4) {
        if (isIS)  add(is_s4,  res);
        if (isOOS) add(oos_s4, res);
        if (isREC) add(rec_s4, res);
      }

      if (ev.gate) {
        if (isIS)  { add(is_cima_gate,  res); add(is_comb,  res); }
        if (isOOS) { add(oos_cima_gate, res); add(oos_comb, res); }
        if (isREC) { add(rec_cima_gate, res); add(rec_comb, res); }
      }
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh70 — CIMA Score V3a IS/OOS/REC — Framework hermético`);
  console.log(`  ${SYMBOLS.length} símbolos | ATR=${ATR} RR=${RR} | gate≥4\n`);

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}... `);
    await runSym(sym);
    console.log('ok');
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  const SEP  = '─'.repeat(76);
  const SEP2 = '═'.repeat(76);

  const row = (label: string, is: Cell, oos: Cell, rec: Cell) => {
    const fmt = (c: Cell) => `${isNaN(wr(c)) ? ' ---  ' : wr(c).toFixed(1)+'%'} n=${String(nn(c)).padStart(5)}`;
    const drift = (!isNaN(wr(is)) && !isNaN(wr(oos))) ? Math.abs(wr(is) - wr(oos)) : NaN;
    const driftS = isNaN(drift) ? '    ' : drift <= 2 ? '✅  ' : drift <= 4 ? '⚠️  ' : '❌  ';
    return `  ${label.padEnd(20)}  IS ${fmt(is)}  OOS ${fmt(oos)}  REC ${fmt(rec)}  ${driftS}`;
  };

  console.log(`\n${SEP2}`);
  console.log(` h70 — RESULTADOS  |  IS 2023-H1·2024  |  OOS H2·2024-2025  |  REC 2026`);
  console.log(`${SEP2}\n`);

  console.log(`── M1A (ANCHOR, sin filtro adicional) ──`);
  console.log(SEP);
  console.log(row('M1A total', is_m1a, oos_m1a, rec_m1a));
  console.log();

  console.log(`── CIMA Score V3a ──`);
  console.log(SEP);
  console.log(row('CIMA total (sin gate)', is_cima_all, oos_cima_all, rec_cima_all));
  console.log(row('CIMA score = 3',        is_s3,       oos_s3,       rec_s3));
  console.log(row('CIMA score ≥ 4 (gate)', is_s4,       oos_s4,       rec_s4));
  console.log();

  const ev_row = (label: string, is: Cell, oos: Cell, rec: Cell) => {
    const f = (c: Cell) => isNaN(ev_val(c)) ? '---  ' : ev_val(c).toFixed(3);
    return `  ${label.padEnd(20)}  IS EV=${f(is)}  OOS EV=${f(oos)}  REC EV=${f(rec)}`;
  };
  console.log(ev_row('EV (pnl/trade)', is_cima_gate, oos_cima_gate, rec_cima_gate));
  console.log();

  console.log(`── COMBINADO M1A(ANCHOR) + CIMA(gate≥4) ──`);
  console.log(SEP);
  console.log(row('Combinado', is_comb, oos_comb, rec_comb));
  console.log();

  console.log(` Drift IS→OOS: ✅ ≤2pp  ⚠️ 2-4pp  ❌ >4pp`);
  console.log(` Referencia h69 (10 syms): IS 75.0% / OOS 73.4% / 2026 69.7%`);
  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
