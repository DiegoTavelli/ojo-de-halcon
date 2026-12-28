/**
 * h71 — Simulación realista: una posición por símbolo a la vez
 *
 * Diferencia con h70: agrega la restricción productiva de que mientras hay
 * una operación abierta en un símbolo, cualquier señal nueva se descarta.
 * Esto replica el comportamiento del motor (activeWindows en entry-executor).
 *
 * La mecánica:
 *   - Señales procesadas en orden cronológico (ya garantizado por scanSignals).
 *   - Al ejecutar una señal se calcula su timestamp de cierre:
 *       closeTs = sig.ts + (sim.bars + 1) × 15min
 *     (+1 por la vela trigger que no está incluida en sim.bars)
 *   - Toda señal siguiente con ts < closeTs se descarta (bloqueada).
 *   - Si sim.result === 'OPEN' se usa maxBars como duración del bloqueo.
 *
 * Reporte:
 *   - N señales raw vs N ejecutadas vs N bloqueadas (por mecanismo)
 *   - WR / EV / drift IS→OOS para cada tramo
 *   - Combinado M1A(anchor) + CIMA≥3 (productivo actual)
 *   - Combinado M1A(anchor) + CIMA≥4 (para comparación con h70)
 *
 * Config productiva:
 *   ATR = 0.05  RR = 1.2  MAX_BARS = 96
 *   CIMA gate: score ≥ 3 (BASE=0.70 / PREMIUM=1.00)
 *
 * Períodos:
 *   IS:  2023-01-01 → 2024-06-01
 *   OOS: 2024-06-01 → 2025-12-31
 *   REC: 2026-01-01 → hoy
 *
 * 49 símbolos (universo productivo completo).
 * Rate limit Binance: fetch secuencial 1 símbolo a la vez, 2s sleep.
 *
 * Referencia h70 (sin bloqueo): Combinado M1A+CIMA≥4 OOS 74.0% n=96,907
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h71-one-position-realistic.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A }            from '../../framework/engine/gates';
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

const IS_FROM    = new Date('2023-01-01').getTime();
const IS_TO      = new Date('2024-06-01').getTime();
const OOS_FROM   = new Date('2024-06-01').getTime();
const OOS_TO     = new Date('2025-12-31').getTime();
const REC_FROM   = new Date('2026-01-01').getTime();
const REC_TO     = Date.now();
const CTX        = 90 * 86_400_000;
const FETCH_FROM = IS_FROM - CTX;

const ATR      = 0.05;
const RR       = 1.2;
const MAX_BARS = 96;
const BAR_MS   = 15 * 60 * 1000;  // 15 minutos en ms

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell {
  tp: number;
  sl: number;
  pnl: number;
  blocked: number;   // señales descartadas por posición abierta
  raw: number;       // señales totales antes del filtro
}

const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0, blocked: 0, raw: 0 });

function add(a: Cell, r: 'TP' | 'SL') {
  if (r === 'TP') { a.tp++; a.pnl += RR; } else { a.sl++; a.pnl -= 1; }
}

function wr(c: Cell)     { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; }
function ev_val(c: Cell) { const n = c.tp + c.sl; return n ? c.pnl / n : NaN; }
function nn(c: Cell)     { return c.tp + c.sl; }
function blockPct(c: Cell) {
  return c.raw > 0 ? (c.blocked / c.raw * 100) : NaN;
}

// ─── Helper: prevPeakRsi 1h ───────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  const idx = bars1h.findIndex((b, i) =>
    b.ts <= sigTs && (i === bars1h.length - 1 || bars1h[i + 1].ts > sigTs),
  );
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

// ─── Acumuladores globales (suman todos los símbolos) ────────────────────────

// M1A con bloqueo (solo anchorFired — misma condición que el combinado productivo)
const is_m1a  = mkCell(); const oos_m1a  = mkCell(); const rec_m1a  = mkCell();

// CIMA breakdown por score
const is_s3   = mkCell(); const oos_s3   = mkCell(); const rec_s3   = mkCell();
const is_s4   = mkCell(); const oos_s4   = mkCell(); const rec_s4   = mkCell();
const is_cima = mkCell(); const oos_cima = mkCell(); const rec_cima = mkCell(); // ≥3

// Combinado productivo: M1A(anchor) + CIMA≥3
const is_c3   = mkCell(); const oos_c3   = mkCell(); const rec_c3   = mkCell();

// Combinado referencia: M1A(anchor) + CIMA≥4 (para comparar con h70)
const is_c4   = mkCell(); const oos_c4   = mkCell(); const rec_c4   = mkCell();

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, REC_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, REC_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, REC_TO),
  ]);
  if (b15m.length < 200) return;

  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: REC_TO });

  // Bloqueo por mecanismo: una posición abierta bloquea solo su propio canal
  // (M1A y CIMA operan como canales independientes en producción)
  let blockedUntilM1a  = 0;
  let blockedUntilCima = 0;

  for (const sig of sigs) {
    const t     = sig.ts;
    const isIS  = t >= IS_FROM  && t < IS_TO;
    const isOOS = t >= OOS_FROM && t < OOS_TO;
    const isREC = t >= REC_FROM && t <= REC_TO;
    if (!isIS && !isOOS && !isREC) continue;

    // ── M1A ──────────────────────────────────────────────────────────────────
    if (sig.mechanism === 'M1A') {
      const m1aGate = evaluateM1A(sig);
      if (!m1aGate.gate) continue;
      // Solo anchorFired para el combinado (VAV_RESCUE queda fuera del combinado)
      const isAnchor = (sig as any).anchorFired === true;

      if (isIS)  is_m1a.raw++;
      if (isOOS) oos_m1a.raw++;
      if (isREC) rec_m1a.raw++;

      // Chequeo bloqueo
      if (t < blockedUntilM1a) {
        if (isIS)  is_m1a.blocked++;
        if (isOOS) oos_m1a.blocked++;
        if (isREC) rec_m1a.blocked++;
        // También contabilizar como bloqueado en el combinado
        if (isAnchor) {
          if (isIS)  { is_c3.raw++;  is_c3.blocked++;  is_c4.raw++;  is_c4.blocked++;  }
          if (isOOS) { oos_c3.raw++; oos_c3.blocked++; oos_c4.raw++; oos_c4.blocked++; }
          if (isREC) { rec_c3.raw++; rec_c3.blocked++; rec_c4.raw++; rec_c4.blocked++; }
        }
        continue;
      }

      // Simular
      const sim = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
      if (sim.result === 'OPEN') {
        blockedUntilM1a = t + (MAX_BARS + 1) * BAR_MS;
        continue;
      }
      const res = sim.result as 'TP' | 'SL';

      // Actualizar bloqueo: sig.ts es la vela M1, trigger es +1, resolución es +bars más
      blockedUntilM1a = t + (sim.bars + 1) * BAR_MS;

      if (isIS)  add(is_m1a,  res);
      if (isOOS) add(oos_m1a, res);
      if (isREC) add(rec_m1a, res);

      if (isAnchor) {
        if (isIS)  { is_c3.raw++;  add(is_c3,  res); is_c4.raw++;  add(is_c4,  res); }
        if (isOOS) { oos_c3.raw++; add(oos_c3, res); oos_c4.raw++; add(oos_c4, res); }
        if (isREC) { rec_c3.raw++; add(rec_c3, res); rec_c4.raw++; add(rec_c4, res); }
      }
      continue;
    }

    // ── CIMA ─────────────────────────────────────────────────────────────────
    if (sig.mechanism === 'CIMA') {
      const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
      const ev = evaluateCIMA(sig, prevPeak);
      if (!ev.gate) continue;  // gate: score ≥ 3

      const isScore3 = ev.score === 3;
      const isScore4 = ev.score >= 4;

      // Contabilizar raw antes del bloqueo
      if (isIS)  { is_cima.raw++; if (isScore3) is_s3.raw++; if (isScore4) is_s4.raw++; }
      if (isOOS) { oos_cima.raw++; if (isScore3) oos_s3.raw++; if (isScore4) oos_s4.raw++; }
      if (isREC) { rec_cima.raw++; if (isScore3) rec_s3.raw++; if (isScore4) rec_s4.raw++; }

      if (isIS)  { is_c3.raw++;  if (isScore4) is_c4.raw++;  }
      if (isOOS) { oos_c3.raw++; if (isScore4) oos_c4.raw++; }
      if (isREC) { rec_c3.raw++; if (isScore4) rec_c4.raw++; }

      // Chequeo bloqueo
      if (t < blockedUntilCima) {
        if (isIS)  { is_cima.blocked++; if (isScore3) is_s3.blocked++; if (isScore4) is_s4.blocked++; is_c3.blocked++; if (isScore4) is_c4.blocked++; }
        if (isOOS) { oos_cima.blocked++; if (isScore3) oos_s3.blocked++; if (isScore4) oos_s4.blocked++; oos_c3.blocked++; if (isScore4) oos_c4.blocked++; }
        if (isREC) { rec_cima.blocked++; if (isScore3) rec_s3.blocked++; if (isScore4) rec_s4.blocked++; rec_c3.blocked++; if (isScore4) rec_c4.blocked++; }
        continue;
      }

      // Simular
      const sim = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
      if (sim.result === 'OPEN') {
        blockedUntilCima = t + (MAX_BARS + 1) * BAR_MS;
        continue;
      }
      const res = sim.result as 'TP' | 'SL';

      blockedUntilCima = t + (sim.bars + 1) * BAR_MS;

      if (isIS)  { add(is_cima,  res); if (isScore3) add(is_s3,  res); if (isScore4) add(is_s4,  res); }
      if (isOOS) { add(oos_cima, res); if (isScore3) add(oos_s3, res); if (isScore4) add(oos_s4, res); }
      if (isREC) { add(rec_cima, res); if (isScore3) add(rec_s3, res); if (isScore4) add(rec_s4, res); }

      if (isIS)  { add(is_c3,  res); if (isScore4) add(is_c4,  res); }
      if (isOOS) { add(oos_c3, res); if (isScore4) add(oos_c4, res); }
      if (isREC) { add(rec_c3, res); if (isScore4) add(rec_c4, res); }
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh71 — Simulación realista: una posición por símbolo/canal`);
  console.log(`  ${SYMBOLS.length} símbolos | ATR=${ATR} RR=${RR} MAX_BARS=${MAX_BARS}`);
  console.log(`  Config productiva: CIMA gate≥3 | M1A anchorFired`);
  console.log(`  Bloqueo: M1A y CIMA como canales independientes\n`);

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i + 1}/${SYMBOLS.length}] ${sym}... `);
    await runSym(sym);
    console.log('ok');
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  const SEP  = '─'.repeat(82);
  const SEP2 = '═'.repeat(82);

  const fmt = (c: Cell) => {
    const wrS = isNaN(wr(c)) ? ' ---  ' : wr(c).toFixed(1) + '%';
    const nS  = String(nn(c)).padStart(6);
    const bS  = isNaN(blockPct(c)) ? '  ---' : blockPct(c).toFixed(0).padStart(3) + '%↓';
    return `${wrS} n=${nS} (${bS})`;
  };

  const row = (label: string, is: Cell, oos: Cell, rec: Cell) => {
    const drift    = (!isNaN(wr(is)) && !isNaN(wr(oos))) ? Math.abs(wr(is) - wr(oos)) : NaN;
    const driftS   = isNaN(drift) ? '    ' : drift <= 2 ? '✅' : drift <= 4 ? '⚠️' : '❌';
    return `  ${label.padEnd(22)}  IS ${fmt(is)}  OOS ${fmt(oos)}  REC ${fmt(rec)}  ${driftS}`;
  };

  const evRow = (label: string, is: Cell, oos: Cell, rec: Cell) => {
    const f = (c: Cell) => isNaN(ev_val(c)) ? ' ---  ' : ev_val(c).toFixed(3);
    return `  ${label.padEnd(22)}  IS EV=${f(is)}  OOS EV=${f(oos)}  REC EV=${f(rec)}`;
  };

  console.log(`\n${SEP2}`);
  console.log(` h71 — RESULTADOS REALISTAS  |  IS 2023-H1·2024  |  OOS H2·2024-2025  |  REC 2026`);
  console.log(` Una posición activa por canal (M1A / CIMA) — señales bloqueadas descartadas`);
  console.log(`${SEP2}\n`);

  console.log(`── M1A (anchorFired, con bloqueo) ──`);
  console.log(SEP);
  console.log(row('M1A anchor', is_m1a, oos_m1a, rec_m1a));
  console.log(evRow('EV M1A', is_m1a, oos_m1a, rec_m1a));
  console.log();

  console.log(`── CIMA Score V3a (gate≥3, con bloqueo) ──`);
  console.log(SEP);
  console.log(row('CIMA ≥3 total', is_cima, oos_cima, rec_cima));
  console.log(row('  score = 3  (BASE)',    is_s3, oos_s3, rec_s3));
  console.log(row('  score ≥ 4  (PREMIUM)', is_s4, oos_s4, rec_s4));
  console.log(evRow('EV CIMA ≥3', is_cima, oos_cima, rec_cima));
  console.log();

  console.log(`── COMBINADO productivo: M1A(anchor) + CIMA≥3 ──`);
  console.log(SEP);
  console.log(row('Combinado ≥3', is_c3, oos_c3, rec_c3));
  console.log(evRow('EV Combinado ≥3', is_c3, oos_c3, rec_c3));
  console.log();

  console.log(`── COMBINADO referencia: M1A(anchor) + CIMA≥4 ──`);
  console.log(SEP);
  console.log(row('Combinado ≥4', is_c4, oos_c4, rec_c4));
  console.log(evRow('EV Combinado ≥4', is_c4, oos_c4, rec_c4));
  console.log();

  // Tabla comparativa h70 vs h71
  console.log(`── Comparativa con h70 (sin bloqueo) ──`);
  console.log(SEP);
  console.log(`  ${'Métrica'.padEnd(28)} ${'h70 (sin bloqueo)'.padEnd(22)} ${'h71 (con bloqueo)'.padEnd(22)}`);
  console.log(`  ${'─'.repeat(74)}`);

  const h70_c4_oos = { wr: 74.0, n: 96907 };
  const h71_c4_oos_wr  = isNaN(wr(oos_c4)) ? '---' : wr(oos_c4).toFixed(1) + '%';
  const h71_c4_oos_n   = nn(oos_c4);
  const h71_c3_oos_wr  = isNaN(wr(oos_c3)) ? '---' : wr(oos_c3).toFixed(1) + '%';
  const h71_c3_oos_n   = nn(oos_c3);

  console.log(`  ${'Comb≥4 OOS WR'.padEnd(28)} ${(h70_c4_oos.wr.toFixed(1)+'%').padEnd(22)} ${h71_c4_oos_wr}`);
  console.log(`  ${'Comb≥4 OOS N'.padEnd(28)} ${String(h70_c4_oos.n).padEnd(22)} ${h71_c4_oos_n}`);
  console.log(`  ${'Comb≥4 OOS reducción N'.padEnd(28)} ${'─'.padEnd(22)} ${h71_c4_oos_n > 0 ? ((1 - h71_c4_oos_n / h70_c4_oos.n) * 100).toFixed(1) + '%' : '---'}`);
  console.log(`  ${'Comb≥3 OOS N'.padEnd(28)} ${'~127,929 (derivado)'.padEnd(22)} ${h71_c3_oos_n}`);
  console.log(`  ${'Comb≥3 OOS WR'.padEnd(28)} ${'~72.2% (derivado)'.padEnd(22)} ${h71_c3_oos_wr}`);
  console.log();

  console.log(` Drift IS→OOS: ✅ ≤2pp  ⚠️ 2-4pp  ❌ >4pp`);
  console.log(` (n) = operaciones ejecutadas | (%↓) = % señales bloqueadas por posición abierta`);
  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
