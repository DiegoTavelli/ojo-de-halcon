/**
 * tests/ic-matrix-trades-recientes.ts
 *
 * Muestra trade por trade (entrada, salida, precio, resultado) para un símbolo
 * en el período reciente — ideal para validar visualmente en el gráfico.
 *
 * Sistema: Lupa v3 + Ajuste 1A boost+2 (producción actual desde 2026-06-08)
 * Período: 2026-05-25 → hoy (incluye el spike que mencionó Diego)
 * Símbolo: SOLUSDT (configurable abajo)
 *
 * Cada trade muestra:
 *   Fecha entrada | Precio entrada | Dirección | Score Lupa | rsi1h | boost?
 *   Fecha salida  | Precio salida  | Resultado (TP/SL) | Barras | PnL estimado
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

// ── Config ───────────────────────────────────────────────────────────────────

const SYMBOL  = 'SOLUSDT';
const FROM    = new Date('2026-05-25T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 30 * 86_400_000;  // 30 días de contexto previo para indicadores

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function pnl(result: 'TP' | 'SL', sl: number, tp: number, entry: number): string {
  const tpPct = Math.abs(tp - entry) / entry * 100;
  const slPct = Math.abs(sl - entry) / entry * 100;
  if (result === 'TP') return `+${tpPct.toFixed(2)}%`;
  return `-${slPct.toFixed(2)}%`;
}

const isLow = (rsi1h: number, dir: 'SHORT' | 'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

const enterThreshold = (score: number, rsi1h: number, dir: 'SHORT' | 'LONG', hasV3: boolean): boolean => {
  if (!hasV3) return score >= 4;
  const low = isLow(rsi1h, dir);
  const thr = low ? 5 : 7;
  return score >= thr;
};

// ── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n  Cargando datos ${SYMBOL} ${fmtTs(FROM)} → ${fmtTs(TO)}...\n`);

  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, true);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const closes15m  = bars15m.map(b => b.c);
  const rsi15m     = calcWilderRsi(closes15m);
  const bb15m      = calcBB(closes15m);
  const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatio4h = calcAtrRatio(atr4hArr);
  const bars4hTs   = bars4h.map(b => b.ts);
  const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const signals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  interface TradeRow {
    entryTs: number;
    exitTs: number;
    dir: string;
    entryPrice: number;
    slPrice: number;
    tpPrice: number;
    result: string;
    bars: number;
    score: number;
    rsi1h: number;
    boosted: boolean;
    breakdown: string;
    key: string;
  }

  const trades: TradeRow[] = [];
  let skippedScore = 0;
  let skippedOpen  = 0;

  for (const sig of signals) {
    if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

    const sim = simulateTrade(sig, bars15m, {});
    if (sim.result === 'OPEN') { skippedOpen++; continue; }

    const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!features) continue;

    const v3    = features.lupaScoreV3;
    const rsi1h = sig.ctx1h.rsi;
    const dir   = sig.dir;

    const hasV3 = features.wickRatio != null || features.rsiSlope3 != null || features.rsi4hDirectional != null;
    const enters = enterThreshold(v3, rsi1h, dir, hasV3);

    if (!enters) { skippedScore++; continue; }

    const boosted = v3 < 7 && isLow(rsi1h, dir);

    // Calcular timestamp de salida (entry + bars * 15m)
    const entryIdx = bars15m.findIndex(b => b.ts >= sig.ts);
    const exitIdx  = Math.min(entryIdx + sim.bars, bars15m.length - 1);
    const exitTs   = bars15m[exitIdx]?.ts ?? sig.ts + sim.bars * 15 * 60_000;

    const breakdown = `rsi1hV=${rsi1h.toFixed(1)} slope=${features.rsiSlope3?.toFixed(1)??'?'} wick=${features.wickRatio?.toFixed(2)??'?'} rsi4h=${features.rsi4hDirectional?.toFixed(0)??'?'}`;

    trades.push({
      entryTs: sig.ts,
      exitTs,
      dir,
      entryPrice: sim.entryPrice,
      slPrice:    sim.slPrice,
      tpPrice:    sim.tpPrice,
      result:     sim.result,
      bars:       sim.bars,
      score:      v3,
      rsi1h,
      boosted,
      breakdown,
      key: `${sig.ctx4h.s1} rsi4h=${sig.ctx4h.rsi.toFixed(0)}`,
    });
  }

  // ── Reporte ──────────────────────────────────────────────────────────────

  const div = '  ' + '═'.repeat(110);
  const sep = '  ' + '─'.repeat(110);

  console.log(div);
  console.log(`  TRADES ${SYMBOL} | ${fmtTs(FROM)} → ${fmtTs(TO)} | Sistema: Lupa v3 + boost+2 rsi1h`);
  console.log(div);
  console.log(`  Total entradas: ${trades.length}  |  Descartados score bajo: ${skippedScore}  |  OPEN (sin cerrar): ${skippedOpen}`);
  console.log(sep);

  if (!trades.length) {
    console.log('  Sin trades en este período con el threshold actual.');
    console.log(div);
    return;
  }

  const header = [
    'Entrada (UTC)'.padEnd(17),
    'Dir  ',
    'Precio Ent ',
    'TP Precio  ',
    'SL Precio  ',
    'Salida (UTC)'.padEnd(17),
    'Res ',
    'Bars',
    'PnL   ',
    'Sc',
    'rsi1h',
    'Boost',
  ].join('  ');
  console.log('  ' + header);
  console.log(sep);

  let wins = 0;
  for (const t of trades) {
    const res   = t.result === 'TP' ? '✅ TP' : '❌ SL';
    const boost = t.boosted ? '⚡ sí' : '    ';
    const pnlStr = pnl(t.result as 'TP'|'SL', t.slPrice, t.tpPrice, t.entryPrice);
    if (t.result === 'TP') wins++;

    const row = [
      fmtTs(t.entryTs).slice(0,16).padEnd(17),
      t.dir.padEnd(5),
      String(t.entryPrice.toFixed(4)).padEnd(11),
      String(t.tpPrice.toFixed(4)).padEnd(11),
      String(t.slPrice.toFixed(4)).padEnd(11),
      fmtTs(t.exitTs).slice(0,16).padEnd(17),
      res.padEnd(5),
      String(t.bars).padStart(4),
      pnlStr.padEnd(7),
      String(t.score).padStart(2),
      t.rsi1h.toFixed(1).padStart(5),
      boost,
    ].join('  ');
    console.log('  ' + row);
    console.log(`      └─ key=${t.key}  breakdown: ${t.breakdown}`);
  }

  console.log(sep);
  const wr = (wins / trades.length * 100).toFixed(1);
  console.log(`  RESUMEN: ${trades.length} trades | ${wins} TP | ${trades.length - wins} SL | WR=${wr}%`);

  const boostedTrades = trades.filter(t => t.boosted);
  if (boostedTrades.length) {
    const bWins = boostedTrades.filter(t => t.result === 'TP').length;
    console.log(`  boost+2 activado: ${boostedTrades.length} trades | WR=${(bWins/boostedTrades.length*100).toFixed(1)}% (${bWins} TP)`);
  } else {
    console.log(`  boost+2: sin trades con boost en este período`);
  }
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
