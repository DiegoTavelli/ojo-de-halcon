/**
 * tests/ic-matrix-1a-v3.ts
 *
 * Ajuste 1A sobre el baseline real de producción (Lupa v3, threshold ≥7).
 *
 * BASELINE CORRECTO: lupaScoreV3 ≥ 7  (motor desde 2026-06-06, commit 05a3e46)
 * AJUSTE 1A:         lupaScoreV3 = 6 + ctx1h.rsi < 55 (SHORT) / > 45 (LONG)
 *
 * El equivalente en v3 del "score=3 con rsi1h bajo" de los tests v1 es score=6
 * con rsi1h bajo — una vela que estuvo cerca del umbral pero no lo alcanzó,
 * y donde la 1h todavía está en fase temprana del pullback.
 *
 * Grupos:
 *   BASELINE    lupaScoreV3 ≥ 7              (producción actual)
 *   SCORE6_LOW  lupaScoreV3 = 6, rsi1h bajo  (candidatas 1A)
 *   SCORE6_HIGH lupaScoreV3 = 6, rsi1h alto  (control — no deben entrar)
 *   SCORE5_LOW  lupaScoreV3 = 5, rsi1h bajo  (exploración — ¿dónde cae el límite?)
 *
 * 25 símbolos, OOS 2024-06-01 → hoy, c0 + h3 + freshGate.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

interface Bkt { n: number; wins: number }
const mk = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, win: boolean) => { b.n++; if (win) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '     0      —         —';
  const p = b.wins / b.n;
  const wr = (p * 100).toFixed(1) + '%';
  const ci = (1.96 * Math.sqrt(p * (1-p) / b.n) * 100).toFixed(1);
  const pnl = ((b.wins*1.5 - (b.n-b.wins)) * 5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ=' + ((p - ref.wins/ref.n)*100 >= 0 ? '+' : '') + ((p - ref.wins/ref.n)*100).toFixed(1) + 'pp'
    : '';
  const dn = ref ? '  ΔN=' + (b.n >= ref.n ? '+' : '') + (b.n - ref.n) : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr} ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${dn}`;
}

function rsi1hLow(rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  return dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
}

async function main(): Promise<void> {
  // Grupos principales
  const baseline   = { s: mk(), l: mk() };  // v3 ≥ 7
  const sc6_low    = { s: mk(), l: mk() };  // v3 = 6, rsi1h bajo ← 1A candidatas
  const sc6_high   = { s: mk(), l: mk() };  // v3 = 6, rsi1h alto ← control
  const sc5_low    = { s: mk(), l: mk() };  // v3 = 5, rsi1h bajo ← exploración
  const sc5_high   = { s: mk(), l: mk() };  // v3 = 5, rsi1h alto ← control

  // Breakdown del baseline por score exacto (7,8,9,10+)
  const byScore: Record<number, { s: Bkt; l: Bkt }> = {};
  for (let sc = 7; sc <= 13; sc++) byScore[sc] = { s: mk(), l: mk() };

  console.log('\n  Cargando datos...\n');
  console.log('  BASELINE: lupaScoreV3 ≥ 7  (producción actual)\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nBase = 0, n6 = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const win  = sim.result === 'TP';
      const v3   = features.lupaScoreV3;
      const dir  = sig.dir;
      const bS   = dir === 'SHORT';
      const low  = rsi1hLow(sig.ctx1h.rsi, dir);

      if (v3 >= 7) {
        add(bS ? baseline.s : baseline.l, win);
        const sc = Math.min(v3, 13);
        if (byScore[sc]) add(bS ? byScore[sc].s : byScore[sc].l, win);
        nBase++;
      } else if (v3 === 6) {
        if (low)  add(bS ? sc6_low.s  : sc6_low.l,  win);
        else      add(bS ? sc6_high.s : sc6_high.l, win);
        n6++;
      } else if (v3 === 5) {
        if (low)  add(bS ? sc5_low.s  : sc5_low.l,  win);
        else      add(bS ? sc5_high.s : sc5_high.l, win);
      }
    }

    console.log(`  baseline(v3≥7)=${String(nBase).padStart(4)} | score=6: ${String(n6).padStart(3)}`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────

  const div = '  ' + '═'.repeat(90);
  const sep = '  ' + '─'.repeat(90);

  const baseAll  = { n: baseline.s.n + baseline.l.n,  wins: baseline.s.wins + baseline.l.wins  };
  const sc6lAll  = { n: sc6_low.s.n  + sc6_low.l.n,   wins: sc6_low.s.wins  + sc6_low.l.wins   };
  const sc6hAll  = { n: sc6_high.s.n + sc6_high.l.n,  wins: sc6_high.s.wins + sc6_high.l.wins  };
  const sc5lAll  = { n: sc5_low.s.n  + sc5_low.l.n,   wins: sc5_low.s.wins  + sc5_low.l.wins   };
  const sc5hAll  = { n: sc5_high.s.n + sc5_high.l.n,  wins: sc5_high.s.wins + sc5_high.l.wins  };

  // 1A total = baseline + sc6_low
  const adj1aAll = { n: baseAll.n + sc6lAll.n, wins: baseAll.wins + sc6lAll.wins };

  console.log('\n\n' + div);
  console.log('  AJUSTE 1A — LUPA v3 CORRECTO | 25 símbolos | OOS 2024-06-01→hoy | c0+h3+fg');
  console.log(div);

  console.log('\n  BASELINE PRODUCCIÓN (lupaScoreV3 ≥ 7)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(baseline.s)}`);
  console.log(`  LONG:   ${fmt(baseline.l)}`);
  console.log(`  TOTAL:  ${fmt(baseAll)}`);

  console.log('\n  BREAKDOWN BASELINE POR SCORE EXACTO');
  console.log(sep);
  for (let sc = 13; sc >= 7; sc--) {
    const b = byScore[sc];
    if (!b) continue;
    const tot = { n: b.s.n + b.l.n, wins: b.s.wins + b.l.wins };
    if (!tot.n) continue;
    console.log(`  score=${sc}  ${fmt(tot)}`);
  }

  console.log('\n  CANDIDATAS 1A (lupaScoreV3 = 6, rsi1h bajo)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(sc6_low.s, baseline.s)}`);
  console.log(`  LONG:   ${fmt(sc6_low.l, baseline.l)}`);
  console.log(`  TOTAL:  ${fmt(sc6lAll, baseAll)}`);

  console.log('\n  CONTROL (lupaScoreV3 = 6, rsi1h alto — NO deben entrar)');
  console.log(sep);
  console.log(`  TOTAL:  ${fmt(sc6hAll)}`);

  console.log('\n  EXPLORACIÓN (lupaScoreV3 = 5, rsi1h bajo — ¿hasta dónde baja el límite?)');
  console.log(sep);
  console.log(`  TOTAL:  ${fmt(sc5lAll)}`);
  console.log(`  Control (score=5, rsi1h alto): ${fmt(sc5hAll)}`);

  console.log('\n' + div);
  console.log('  RESUMEN COMPARATIVO');
  console.log(div);
  console.log(`  Baseline v3 ≥7           ${fmt(baseAll)}`);
  console.log(`  1A (v3≥7 + sc6+rsi1hLow) ${fmt(adj1aAll, baseAll)}`);
  console.log(`  Score=6 rsi1h bajo        ${fmt(sc6lAll,  baseAll)}  ← impacto marginal`);
  console.log(`  Score=6 rsi1h alto        ${fmt(sc6hAll)}             ← control`);
  console.log(div);

  // Veredicto
  const c1 = sc6lAll.n > 0 && sc6lAll.wins/sc6lAll.n >= baseAll.wins/baseAll.n - 0.03;
  const c2 = sc6hAll.n > 0 && sc6hAll.wins/sc6hAll.n < sc6lAll.wins/sc6lAll.n;
  const c3 = sc6lAll.n >= 100;
  console.log('\n  CRITERIOS:');
  console.log(`  [${c1?'✓':'✗'}] WR(sc6+bajo) ≥ baseline−3%`);
  console.log(`  [${c2?'✓':'✗'}] WR(sc6+bajo) > WR(sc6+alto)  — rsi1h discrimina`);
  console.log(`  [${c3?'✓':'✗'}] N(sc6+bajo) ≥ 100`);
  const pass = c1 && c2 && c3;
  console.log(`\n  VEREDICTO: ${pass ? '✅  1A VÁLIDO sobre v3 — implementar threshold 6 con rsi1h bajo' : '❌  Revisar — 1A no se sostiene en v3'}`);
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
