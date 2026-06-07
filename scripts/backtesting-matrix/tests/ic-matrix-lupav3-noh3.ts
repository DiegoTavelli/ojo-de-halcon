/**
 * tests/ic-matrix-lupav3-noh3.ts
 *
 * Backtest M1-only sin veto H3, con Lupa v3 (threshold ≥7).
 *
 * Preguntas:
 *   1. Sin H3: ¿cuántas señales adicionales capturamos?
 *   2. Lupa v3 ≥7: ¿WR y PnL por banda de score?
 *   3. ¿Qué calidad tienen las señales que H3 vetaba (noH3 extra)?
 *   4. Comparativa directa: H3+v1≥4 (viejo) vs noH3+v3≥7 (nuevo)
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   RESEARCH_SYMBOLS=SOLUSDT,LINKUSDT ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-lupav3-noh3.ts
 */

import { fetchCandles }                                    from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }            from '../framework/data/context-builder';
import { runBacktest, type LayerConfig }                    from '../framework/template/backtest-runner';
import { sep }                                             from '../framework/engine/stats';
import type { TradeRecord }                                from '../framework/template/backtest-runner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS   = (process.env.RESEARCH_SYMBOLS ?? 'SOLUSDT,LINKUSDT').split(',');
const LEVERAGE  = 5;
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pct(a: number, b: number): string {
  return b > 0 ? (a / b * 100).toFixed(1) + '%' : '—';
}

function stats(recs: TradeRecord[]): { n: number; wr: string; pnl: string } {
  const res  = recs.filter(r => r.result !== 'OPEN');
  if (res.length === 0) return { n: 0, wr: '—', pnl: '—' };
  const wins = res.filter(r => r.result === 'TP').length;
  const wrVal = wins / res.length * 100;
  const pnlVal = (wins * 1.5 - (res.length - wins)) * LEVERAGE;
  return {
    n:   res.length,
    wr:  wrVal.toFixed(1) + '%',
    pnl: pnlVal.toFixed(0) + '%',
  };
}

function bar(wrStr: string, scale = 5): string {
  const n = parseFloat(wrStr);
  if (isNaN(n)) return '';
  return '█'.repeat(Math.max(0, Math.round(n / scale)));
}

// ─── Run por símbolo ──────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  console.log(`\n${'═'.repeat(78)}`);
  console.log(` ${symbol}  —  Lupa v3 sin H3  |  OOS 2024-06 → hoy`);
  console.log(`${'═'.repeat(78)}`);

  const from = FROM_OOS - CTX_EXTRA;

  const [bars15m, bars4h, bars1h] = await Promise.all([
    fetchCandles(symbol, '15m', from, TO_OOS),
    fetchCandles(symbol, '4h',  from, TO_OOS),
    fetchCandles(symbol, '1h',  from, TO_OOS),
  ]);
  console.log(`  Datos: ${bars15m.length} velas 15m | ${bars4h.length} 4h | ${bars1h.length} 1h`);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  // ── 1. Producción vieja: H3 + v1 ≥4 ──────────────────────────────────────
  const cfgOld: LayerConfig = {
    c0: true, h3Veto: true, rsiStrong: true, freshGate: true,
    scoreMin: 4, captureFeatures: true,
  };
  const oldResult = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, cfgOld);

  // ── 2. Nuevo: sin H3, todas las señales con features ─────────────────────
  const cfgAll: LayerConfig = {
    c0: true, h3Veto: false, rsiStrong: true, freshGate: true,
    scoreMin: 0, captureFeatures: true,
  };
  const allResult = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, cfgAll);

  // Separar por h3Ok y por lupaScoreV3
  const allTrades = allResult.trades;
  const withH3    = allTrades.filter(r => r.signal.h3Ok);
  const noH3extra = allTrades.filter(r => !r.signal.h3Ok);

  // Filtros Lupa sobre el universo completo
  const v1th4     = allTrades.filter(r => r.signal.score >= 4);
  const v3th7     = allTrades.filter(r => (r.features?.lupaScoreV3 ?? 0) >= 7);
  const v3th7_h3  = v3th7.filter(r => r.signal.h3Ok);
  const v3th7_noh3 = v3th7.filter(r => !r.signal.h3Ok);

  // ── RESUMEN DE COBERTURA ────────────────────────────────────────────────

  console.log(`\n${'─'.repeat(78)}`);
  console.log('  COBERTURA');
  console.log(`${'─'.repeat(78)}`);
  console.log(`  Total señales c0+rsi+fg (sin H3):    ${allTrades.length}`);
  console.log(`    Con H3 (habrían pasado viejo):      ${withH3.length}  (${pct(withH3.length, allTrades.length)})`);
  console.log(`    Sin H3 (antes vetadas):             ${noH3extra.length}  (${pct(noH3extra.length, allTrades.length)})`);
  console.log('');
  console.log(`  Filtro v1 ≥4  (viejo):               ${v1th4.length} señales`);
  console.log(`  Filtro v3 ≥7  (nuevo):               ${v3th7.length} señales`);
  console.log(`    → Con H3:                           ${v3th7_h3.length}`);
  console.log(`    → Sin H3 (rescatadas):              ${v3th7_noh3.length}`);
  console.log('');
  const skOld = oldResult.skipped;
  console.log(`  Descartadas por H3 (config vieja):   ${skOld.noH3}`);

  // ── COMPARATIVA DIRECTA ─────────────────────────────────────────────────

  console.log(`\n${'─'.repeat(78)}`);
  console.log('  COMPARATIVA:  viejo H3+v1≥4  vs  nuevo noH3+v3≥7');
  console.log(`${'─'.repeat(78)}`);
  console.log(`  ${'config'.padEnd(24)} ${'señales'.padStart(8)} ${'resueltas'.padStart(10)} ${'WR'.padStart(7)} ${'PnL5x'.padStart(8)}`);
  console.log(`  ${'─'.repeat(62)}`);

  for (const [label, group] of [
    ['H3 + v1≥4  (viejo)', oldResult.trades],
    ['noH3 + v3≥7 (nuevo)', v3th7],
  ] as [string, TradeRecord[]][]) {
    const s = stats(group);
    console.log(
      `  ${label.padEnd(24)} ${String(group.length).padStart(8)} ${String(s.n).padStart(10)} ` +
      `${s.wr.padStart(7)} ${s.pnl.padStart(8)}  ${bar(s.wr)}`,
    );
  }

  // ── WR POR BANDA LUPA v3 (universo completo sin H3) ─────────────────────

  console.log(`\n${'─'.repeat(78)}`);
  console.log('  WR POR SCORE v3  (sin H3, M1-only, ATR SL/TP 5x)');
  console.log(`${'─'.repeat(78)}`);
  console.log(`  ${'score'.padEnd(9)} ${'señales'.padStart(8)} ${'resueltas'.padStart(10)} ${'WR'.padStart(7)} ${'PnL5x'.padStart(8)}  vis`);
  console.log(`  ${'─'.repeat(62)}`);

  const maxScore = 13;
  for (let sc = maxScore; sc >= 3; sc--) {
    const band = allTrades.filter(r => (r.features?.lupaScoreV3 ?? -99) === sc);
    if (band.length === 0) continue;
    const s = stats(band);
    const marker = sc >= 7 ? '✓' : '✗';
    console.log(
      `  ${marker} ${String(sc).padEnd(7)} ${String(band.length).padStart(8)} ${String(s.n).padStart(10)} ` +
      `${s.wr.padStart(7)} ${s.pnl.padStart(8)}  ${bar(s.wr)}`,
    );
  }
  // Bucket agregado <7
  const subth = allTrades.filter(r => (r.features?.lupaScoreV3 ?? -99) < 7 && (r.features?.lupaScoreV3 ?? -99) >= 0);
  if (subth.length > 0) {
    const s = stats(subth);
    console.log(
      `  ✗ ${'<7'.padEnd(7)} ${String(subth.length).padStart(8)} ${String(s.n).padStart(10)} ` +
      `${s.wr.padStart(7)} ${s.pnl.padStart(8)}  ${bar(s.wr)}`,
    );
  }

  // ── CALIDAD DE SEÑALES RESCATADAS (v3≥7 Y antes vetadas por H3) ─────────

  console.log(`\n${'─'.repeat(78)}`);
  console.log('  SEÑALES RESCATADAS  (v3≥7 + antes bloqueadas por H3)');
  console.log(`${'─'.repeat(78)}`);
  if (v3th7_noh3.length === 0) {
    console.log('  (ninguna — H3 no vetó ninguna señal v3≥7 en este período)');
  } else {
    const s = stats(v3th7_noh3);
    console.log(`  N=${v3th7_noh3.length}  resueltas=${s.n}  WR=${s.wr}  PnL5x=${s.pnl}  ${bar(s.wr)}`);
    console.log('');
    for (let sc = maxScore; sc >= 7; sc--) {
      const band = v3th7_noh3.filter(r => (r.features?.lupaScoreV3 ?? -99) === sc);
      if (band.length === 0) continue;
      const sb = stats(band);
      console.log(`    score=${sc}  N=${band.length}  WR=${sb.wr}  PnL5x=${sb.pnl}  ${bar(sb.wr)}`);
    }
  }

  // ── SHORT vs LONG ────────────────────────────────────────────────────────

  console.log(`\n${'─'.repeat(78)}`);
  console.log('  SHORT vs LONG  (noH3, v3≥7)');
  console.log(`${'─'.repeat(78)}`);
  for (const dir of ['SHORT', 'LONG'] as const) {
    const group = v3th7.filter(r => r.dir === dir);
    const s = stats(group);
    console.log(`  ${dir.padEnd(6)}  señales=${String(group.length).padStart(4)}  resueltas=${String(s.n).padStart(4)}  WR=${s.wr.padStart(6)}  PnL5x=${s.pnl.padStart(7)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n' + sep('═'));
  console.log('  IC MATRIX — Lupa v3 sin H3  |  OOS validation');
  console.log(sep('═'));
  console.log(`  Símbolos:  ${SYMBOLS.join(', ')}`);
  console.log(`  Período:   2024-06-01 → hoy`);
  console.log(`  Filtros:   C0 + RSI_STRONG + FreshGate  (H3 = OFF)`);
  console.log(`  Lupa:      v3 threshold ≥7`);
  console.log(`  Trade:     ATR-based SL/TP, 5x leverage`);

  for (const sym of SYMBOLS) {
    await runSymbol(sym);
  }

  console.log(`\n${'═'.repeat(78)}\n`);
}

main().catch(console.error);
