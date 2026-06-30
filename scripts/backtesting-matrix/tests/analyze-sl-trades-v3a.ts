/**
 * analyze-sl-trades-v3a.ts
 *
 * Re-evalúa los 5 trades SL del 28-29 jun 2026 con CIMA V3a actual.
 *
 * Estrategia:
 *   - rsi1h: usa lupa_rsi1h del history (lo que producción vio — ground truth)
 *   - effectiveDrop: drop desde m1_rsi al RSI 15m de la vela trigger (fetcheado)
 *   - prevPeakRsi1h: fetcheado con CTX de 30 días para warmup Wilder estable
 *
 * Pregunta: ¿Habría entrado V3a? ¿Con qué score/capital?
 */

import { fetchCandles }            from '../framework/data/fetcher';
import { calcWilderRsi }           from '../framework/indicators/index';
import { computeRsiShapeContext }  from '../framework/indicators/rsi-shape';
import { computeCimaLupa }         from '../framework/engine/cima-lupa';

// ─── Trades a analizar (datos directos del history) ──────────────────────────

const TRADES = [
  {
    id:          'MTX-20260627-1000PEPE',
    symbol:      '1000PEPEUSDT',
    dir:         'SHORT' as const,
    m1Ts:        new Date('2026-06-28T07:00:00.000Z').getTime(),
    prodScore:   3,
    prodRsi1h:   40.476,   // lupa_rsi1h — ground truth
    m1Rsi:       51.377,   // RSI 15m en el pico M1
    entry:       0.0023711,
    sl:          0.0023887,
    tp:          0.0023553,
    pnl:         -21.19,
  },
  {
    id:          'MTX-20260628-WLD',
    symbol:      'WLDUSDT',
    dir:         'SHORT' as const,
    m1Ts:        new Date('2026-06-28T20:45:00.000Z').getTime(),
    prodScore:   3,
    prodRsi1h:   44.327,
    m1Rsi:       56.062,
    entry:       0.436,
    sl:          0.4408,
    tp:          0.4322,
    pnl:         -30.37,
  },
  {
    id:          'MTX-20260628-LDO',
    symbol:      'LDOUSDT',
    dir:         'SHORT' as const,
    m1Ts:        new Date('2026-06-29T00:00:00.000Z').getTime(),
    prodScore:   3,
    prodRsi1h:   42.355,
    m1Rsi:       56.904,
    entry:       0.2431,
    sl:          0.2444,
    tp:          0.2406,
    pnl:         -17.69,
  },
  {
    id:          'MTX-20260628-SOL',
    symbol:      'SOLUSDT',
    dir:         'SHORT' as const,
    m1Ts:        new Date('2026-06-29T00:00:00.000Z').getTime(),
    prodScore:   3,
    prodRsi1h:   42.219,
    m1Rsi:       56.173,
    entry:       70.34,
    sl:          70.94,
    tp:          69.84,
    pnl:         -23.71,
  },
  {
    id:          'MTX-20260628-BNB',
    symbol:      'BNBUSDT',
    dir:         'SHORT' as const,
    m1Ts:        new Date('2026-06-29T00:00:00.000Z').getTime(),
    prodScore:   3,
    prodRsi1h:   44.005,
    m1Rsi:       53.044,
    entry:       547.62,
    sl:          551.09,
    tp:          545.61,
    pnl:         -18.06,
  },
];

// ─── Análisis de un trade ─────────────────────────────────────────────────────

async function analyzeTrade(t: typeof TRADES[0]) {
  // 30 días de contexto para warmup Wilder RSI estable
  const CTX_MS    = 30 * 24 * 60 * 60 * 1000;
  const fetchFrom = t.m1Ts - CTX_MS;
  const fetchTo   = t.m1Ts + 2 * 60 * 60 * 1000;  // +2h para capturar trigger

  const [b15m, b1h] = await Promise.all([
    fetchCandles(t.symbol, '15m', fetchFrom, fetchTo),
    fetchCandles(t.symbol, '1h',  fetchFrom, fetchTo),
  ]);

  // ── prevPeakRsi1h: RSI 1h series con 30 días de warmup ───────────────────
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  // Vela 1h más cercana al m1Ts (sin pasarlo)
  let idx1h = 0;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= t.m1Ts) idx1h = i;
    else break;
  }

  const shapeCtx      = computeRsiShapeContext(rsi1hSeries, idx1h);
  const prevPeakRsi1h = shapeCtx.prevPeakRsi ?? null;

  // ── effectiveDrop: drop RSI 15m del pico al trigger ──────────────────────
  const rsi15mSeries = calcWilderRsi(b15m.map(c => c.c), 14);

  // Vela 15m del pico M1
  let idxM1 = 0;
  for (let i = 0; i < b15m.length; i++) {
    if (b15m[i].ts <= t.m1Ts) idxM1 = i;
    else break;
  }

  const peakRsi15m    = rsi15mSeries[idxM1]     ?? t.m1Rsi;
  const triggerRsi15m = rsi15mSeries[idxM1 + 1] ?? (peakRsi15m - 5);
  const effectiveDrop = Math.abs(peakRsi15m - triggerRsi15m);

  // ── CIMA V3a con rsi1h de producción (ground truth) ──────────────────────
  const v3a = computeCimaLupa(t.prodRsi1h, effectiveDrop, t.dir, prevPeakRsi1h);

  const tier    = v3a.score >= 4 ? 'PREMIUM (1.00)' : v3a.score === 3 ? 'BASE (0.70)' : 'DISCARD (0.00)';
  const entered = v3a.score >= 3;

  let verdict: string;
  if (!entered)            verdict = '🚫 NO entraría — DISCARD';
  else if (v3a.score > t.prodScore) verdict = '⬆️  PREMIUM — más capital que en producción';
  else if (v3a.score < t.prodScore) verdict = '⬇️  Menos score (no debería pasar con ground truth)';
  else                     verdict = '✅  Mismo score — hubiera entrado igual';

  const rsi1hNorm   = t.dir === 'SHORT' ? t.prodRsi1h : 100 - t.prodRsi1h;
  const prevNorm    = prevPeakRsi1h !== null
    ? (t.dir === 'SHORT' ? prevPeakRsi1h : 100 - prevPeakRsi1h)
    : null;
  const lhScore     = prevNorm !== null ? (rsi1hNorm < prevNorm ? 1 : 0) : 0;
  const rsiScore    = rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;
  const dropScore   = effectiveDrop >= 8 ? 1 : 0;

  const SEP  = '─'.repeat(72);
  const SEP2 = '═'.repeat(72);
  console.log(`\n${SEP2}`);
  console.log(` ${t.symbol} | ${t.dir} | ${t.id}`);
  console.log(`${SEP2}`);
  console.log(` Entry $${t.entry}  SL $${t.sl}  TP $${t.tp}  PnL $${t.pnl}`);
  console.log(SEP);
  console.log(` RSI 1h (producción):  ${t.prodRsi1h.toFixed(2)}  →  norm = ${rsi1hNorm.toFixed(2)}`);
  console.log(` prevPeakRsi1h (1h):   ${prevPeakRsi1h !== null ? prevPeakRsi1h.toFixed(2) + '  →  prevNorm = ' + prevNorm!.toFixed(2) : 'null (sin pico previo suficiente)'}`);
  console.log(` RSI 15m pico M1:      ${peakRsi15m.toFixed(2)}  (producción: ${t.m1Rsi.toFixed(2)})`);
  console.log(` RSI 15m trigger:      ${triggerRsi15m.toFixed(2)}`);
  console.log(` effectiveDrop:        ${effectiveDrop.toFixed(2)}pp`);
  console.log(SEP);
  console.log(` CIMA V3a score breakdown:`);
  console.log(`   rsi1hScore  = ${rsiScore}   (norm=${rsi1hNorm.toFixed(1)} → ${rsi1hNorm <= 45 ? '≤45 +2' : rsi1hNorm <= 50 ? '≤50 +1' : '>50 +0'})`);
  console.log(`   dropScore   = ${dropScore}   (${effectiveDrop.toFixed(1)}pp ${effectiveDrop >= 8 ? '≥8pp ✓' : '<8pp ✗'})`);
  console.log(`   lhScore     = ${lhScore}   (${prevNorm !== null ? `prevNorm=${prevNorm.toFixed(1)} vs norm=${rsi1hNorm.toFixed(1)} → lower-high ${lhScore ? 'SÍ ✓' : 'NO ✗'}` : 'sin prevPeak → 0'})`);
  console.log(`   ─────────────`);
  console.log(`   SCORE V3a   = ${v3a.score}  →  ${tier}`);
  console.log(SEP);
  console.log(` Score producción: ${t.prodScore} (BASE)`);
  console.log(` Veredicto V3a:    ${verdict}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n════════════════════════════════════════════════════════════════════════');
  console.log(' POST-MORTEM: 5 SL del 28-29 jun 2026 evaluados con CIMA V3a actual');
  console.log(' RSI 1h: ground truth de producción | prevPeak + drop: recalculados');
  console.log('════════════════════════════════════════════════════════════════════════');

  for (const t of TRADES) {
    process.stdout.write(`\nFetcheando ${t.symbol}...`);
    try {
      await analyzeTrade(t);
    } catch(e: any) {
      console.log(` ERROR: ${e?.message ?? e}`);
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  console.log('\n════════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
