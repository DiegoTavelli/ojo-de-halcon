/**
 * tests/ic-matrix-1a-boost2-v3.ts
 *
 * Hipótesis: rsi1h bajo compensa 2 puntos de score (no 1).
 * Si score=5 + rsi1h_bajo ≈ WR de score=6 + rsi1h_bajo ≈ WR baseline,
 * entonces el threshold efectivo con boost debería bajar a 5, no a 6.
 *
 * Comparación directa:
 *   BASELINE    lupaScoreV3 ≥ 7                           (producción actual)
 *   BOOST+1     lupaScoreV3 ≥ 7  OR  (=6 AND rsi1h bajo)  (Ajuste 1A aprobado)
 *   BOOST+2     lupaScoreV3 ≥ 7  OR  (≥5 AND rsi1h bajo)  (hipótesis nueva)
 *
 * Split temporal incluido (H1/H2) para validar estabilidad de boost+2.
 * 25 símbolos, OOS 2024-06-01 → hoy, c0+h3+fg.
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
const H_MID     = new Date('2025-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

interface Bkt { n: number; wins: number }
const mk = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, w: boolean) => { b.n++; if (w) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '     0      —         —';
  const p = b.wins / b.n;
  const wr = (p * 100).toFixed(1) + '%';
  const ci = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const dn = ref ? '  ΔN='+(b.n>=ref.n?'+':'')+(b.n-ref.n) : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr} ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${dn}`;
}

const isLow = (rsi1h: number, dir: 'SHORT'|'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

// Estructura para split temporal
interface Split { base: Bkt; b1: Bkt; b2_sc6: Bkt; b2_sc5: Bkt; ctrl_sc6: Bkt; ctrl_sc5: Bkt }
const mkSplit = (): Split => ({
  base: mk(), b1: mk(), b2_sc6: mk(), b2_sc5: mk(), ctrl_sc6: mk(), ctrl_sc5: mk(),
});

async function main(): Promise<void> {
  const full = mkSplit();
  const h1   = mkSplit();  // 2024-06 → 2025-06
  const h2   = mkSplit();  // 2025-06 → hoy

  console.log('\n  Cargando datos...\n');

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

    let nb = 0, n6 = 0, n5 = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const win  = sim.result === 'TP';
      const v3   = features.lupaScoreV3;
      const dir  = sig.dir;
      const low  = isLow(sig.ctx1h.rsi, dir);
      const ts   = sig.ts;
      const sp   = ts < H_MID ? h1 : h2;

      if (v3 >= 7) {
        add(full.base, win); add(sp.base, win);
        add(full.b1,   win); add(sp.b1,  win);  // boost+1 incluye baseline
        add(full.b2_sc6, win); add(sp.b2_sc6, win);  // boost+2 también (como marcador de "en ambos")
        nb++;
      } else if (v3 === 6) {
        if (low) {
          add(full.b1, win); add(sp.b1, win);        // boost+1 agrega sc6+bajo
          add(full.b2_sc6, win); add(sp.b2_sc6, win);// boost+2 también agrega sc6+bajo
          n6++;
        } else {
          add(full.ctrl_sc6, win); add(sp.ctrl_sc6, win);
        }
      } else if (v3 === 5) {
        if (low) {
          add(full.b2_sc5, win); add(sp.b2_sc5, win); // boost+2 agrega sc5+bajo
          n5++;
        } else {
          add(full.ctrl_sc5, win); add(sp.ctrl_sc5, win);
        }
      }
    }

    console.log(`  base=${String(nb).padStart(4)}  sc6+bajo=${String(n6).padStart(3)}  sc5+bajo=${String(n5).padStart(3)}`);
  }

  // ─── Construir totales de cada variante ──────────────────────────────────

  // boost+2 total = base + sc6_low + sc5_low
  const boost2 = (sp: Split): Bkt => ({
    n: sp.b2_sc6.n + sp.b2_sc5.n,
    wins: sp.b2_sc6.wins + sp.b2_sc5.wins,
  });
  // señales sc5+bajo puras
  const sc5only = (sp: Split): Bkt => sp.b2_sc5;

  const div = '  ' + '═'.repeat(90);
  const sep = '  ' + '─'.repeat(90);

  console.log('\n\n' + div);
  console.log('  BOOST +1 vs +2 — Lupa v3 | 25 símbolos | OOS 2024-06-01→hoy | c0+h3+fg');
  console.log(div);

  console.log('\n  COMPARACIÓN DIRECTA (SHORT + LONG, período completo)');
  console.log(sep);
  console.log(`  Baseline    (v3≥7)              ${fmt(full.base)}`);
  console.log(`  Boost+1     (v3≥7 | sc6+bajo)   ${fmt(full.b1,     full.base)}`);
  console.log(`  Boost+2     (v3≥7 | ≥5+bajo)    ${fmt(boost2(full), full.base)}`);

  console.log('\n  SEÑALES MARGINALES AÑADIDAS POR CADA BOOST');
  console.log(sep);
  const sc6low_full: Bkt = { n: full.b1.n - full.base.n, wins: full.b1.wins - full.base.wins };
  console.log(`  sc6 + rsi1h bajo (boost+1 agrega): ${fmt(sc6low_full, full.base)}`);
  console.log(`  sc5 + rsi1h bajo (boost+2 agrega): ${fmt(sc5only(full), full.base)}`);
  console.log(`  sc6 + rsi1h alto (control):         ${fmt(full.ctrl_sc6)}`);
  console.log(`  sc5 + rsi1h alto (control):         ${fmt(full.ctrl_sc5)}`);

  // ─── Split temporal ───────────────────────────────────────────────────────

  console.log('\n  SPLIT TEMPORAL — estabilidad boost+2');
  console.log(sep);
  console.log(`  ${'Variante'.padEnd(34)}  H1 (24-06→25-06)                    H2 (25-06→hoy)`);
  console.log(sep);

  function fmtRow(label: string, bH1: Bkt, bH2: Bkt) {
    const f1 = bH1.n ? `N=${String(bH1.n).padStart(5)}  WR=${(bH1.wins/bH1.n*100).toFixed(1)}% ±${(1.96*Math.sqrt((bH1.wins/bH1.n)*(1-bH1.wins/bH1.n)/bH1.n)*100).toFixed(1)}%` : '     —';
    const f2 = bH2.n ? `N=${String(bH2.n).padStart(5)}  WR=${(bH2.wins/bH2.n*100).toFixed(1)}% ±${(1.96*Math.sqrt((bH2.wins/bH2.n)*(1-bH2.wins/bH2.n)/bH2.n)*100).toFixed(1)}%` : '     —';
    const deg = (bH1.n && bH2.n)
      ? `  Δ=${((bH2.wins/bH2.n - bH1.wins/bH1.n)*100>=0?'+':'')+ ((bH2.wins/bH2.n - bH1.wins/bH1.n)*100).toFixed(1)}pp`
      : '';
    console.log(`  ${label.padEnd(34)}  ${f1.padEnd(32)}  ${f2}${deg}`);
  }

  fmtRow('Baseline (v3≥7)',              h1.base,    h2.base);
  fmtRow('Boost+1 (v3≥7|sc6+bajo)',      h1.b1,      h2.b1);
  fmtRow('Boost+2 (v3≥7|≥5+bajo)',       boost2(h1), boost2(h2));
  fmtRow('  → sc5+bajo añadidos',         sc5only(h1),sc5only(h2));
  fmtRow('  → sc5+bajo control (alto)',   h1.ctrl_sc5,h2.ctrl_sc5);

  // ─── Veredicto ────────────────────────────────────────────────────────────

  console.log('\n' + div);
  console.log('  VEREDICTO');
  console.log(div);

  const sc5l = sc5only(full);
  const sc6l = sc6low_full;
  const base = full.base;

  const wr_base = base.wins / base.n;
  const wr_sc6l = sc6l.n ? sc6l.wins / sc6l.n : 0;
  const wr_sc5l = sc5l.n ? sc5l.wins / sc5l.n : 0;
  const wr_ctrl5 = full.ctrl_sc5.n ? full.ctrl_sc5.wins / full.ctrl_sc5.n : 0;

  const c1 = wr_sc5l >= wr_base - 0.03;
  const c2 = wr_sc5l > wr_ctrl5;
  const c3 = sc5l.n >= 200;
  const c4 = Math.abs(sc5only(h1).n > 0 && sc5only(h2).n > 0
    ? sc5only(h1).wins/sc5only(h1).n - sc5only(h2).wins/sc5only(h2).n
    : 1) < 0.08;

  console.log(`  sc6+bajo WR: ${(wr_sc6l*100).toFixed(1)}%   sc5+bajo WR: ${(wr_sc5l*100).toFixed(1)}%   control sc5+alto WR: ${(wr_ctrl5*100).toFixed(1)}%`);
  console.log('');
  console.log(`  [${c1?'✓':'✗'}] WR(sc5+bajo) ≥ baseline−3%  (${(wr_sc5l*100).toFixed(1)}% ≥ ${((wr_base-0.03)*100).toFixed(1)}%)`);
  console.log(`  [${c2?'✓':'✗'}] WR(sc5+bajo) > WR(sc5+alto)  — rsi1h discrimina en score=5`);
  console.log(`  [${c3?'✓':'✗'}] N(sc5+bajo) ≥ 200`);
  console.log(`  [${c4?'✓':'✗'}] Degradación temporal < 8pp`);
  console.log('');

  const verdict = c1 && c2 && c3 && c4
    ? '✅  BOOST+2 VÁLIDO — threshold efectivo 5 con rsi1h bajo'
    : (c1 && c2 && c3)
    ? '⚠️   BOOST+2 PROMETEDOR pero inestable temporalmente — ampliar OOS'
    : '❌  BOOST+2 NO VÁLIDO — mantener boost+1 (threshold 6)';

  console.log(`  ${verdict}`);
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
