/**
 * tests/ic-matrix-rsi1h-adjustments.ts
 *
 * Valida dos ajustes candidatos basados en el hallazgo RSI 1h:
 *
 * AJUSTE 1 — Score boost:
 *   Si RSI 1h < 55 (SHORT) o > 45 (LONG), score_efectivo = score + 1.
 *   Umbral de entrada sigue siendo score_efectivo ≥ 4.
 *   Efecto: señales tempranas con score=3 original pasan; algunas tardías con score=3 no.
 *   → Compara: baseline score≥4 vs boost score_eff≥4 (incluye score=3 si rsi1h bajo)
 *   → También: boost score_eff≥5 (equivale a score≥5 normal o score≥4 con rsi1h bajo)
 *
 * AJUSTE 2 — Score mínimo condicional:
 *   Si RSI 1h ≥ 60 (SHORT) / ≤ 40 (LONG): exigir score ≥ 5.
 *   Si RSI 1h en zona media/baja: mantener score ≥ 4.
 *   Efecto: elimina señales ALTA+score=4 (WR=66%) sin tocar el resto.
 *
 * BASELINE: score≥4, sin ajuste de RSI 1h (reproducción exacta del sistema actual).
 *
 * Métricas reportadas:
 *   - N total, WR, CI95, PnL@5x
 *   - Delta WR vs baseline
 *   - N eliminadas / N agregadas vs baseline
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

interface Bucket { n: number; wins: number }
const mk = (): Bucket => ({ n: 0, wins: 0 });
function add(b: Bucket, win: boolean) { b.n++; if (win) b.wins++; }

function fmt(b: Bucket, ref?: Bucket): string {
  if (b.n === 0) return '     0      —         —        —';
  const wrPct = b.wins / b.n * 100;
  const wr    = wrPct.toFixed(1) + '%';
  const ci    = (1.96 * Math.sqrt((b.wins/b.n)*(1-b.wins/b.n)/b.n)*100).toFixed(1);
  const pnl   = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dWr   = ref && ref.n > 0
    ? `  Δ=${((wrPct - ref.wins/ref.n*100) >= 0 ? '+' : '')}${(wrPct - ref.wins/ref.n*100).toFixed(1)}pp`
    : '';
  const dN    = ref ? `  ΔN=${b.n >= ref.n ? '+' : ''}${b.n - ref.n}` : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr} ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dWr}${dN}`;
}

// Clasificación de zona RSI 1h
function rsi1hZone(rsi1h: number, dir: 'SHORT' | 'LONG'): 'LOW' | 'MID' | 'HIGH' {
  if (dir === 'SHORT') {
    if (rsi1h < 55)  return 'LOW';   // pullback no extendido — mejor WR
    if (rsi1h < 60)  return 'MID';   // zona de transición
    return 'HIGH';                   // pullback extendido — peor WR
  } else {
    if (rsi1h > 45)  return 'LOW';   // espejo: pullback bajista no extendido
    if (rsi1h > 40)  return 'MID';
    return 'HIGH';
  }
}

async function main(): Promise<void> {
  // ── Baseline (sistema actual) ──────────────────────────────────────────────
  const base   = { short: mk(), long: mk() };

  // ── Ajuste 1A — score boost, umbral eff≥4 ─────────────────────────────────
  // Señales que pasan: score≥4 normal, O score=3 si rsi1h bajo
  // Señales que salen: ninguna del baseline (el boost solo agrega)
  const adj1a  = { short: mk(), long: mk() };
  // Añadidas: score=3 con rsi1h bajo — cuántas y con qué WR
  const added1a = { short: mk(), long: mk() };

  // ── Ajuste 1B — score boost, umbral eff≥5 ─────────────────────────────────
  // Señales que pasan: score≥5 normal, O score=4 si rsi1h bajo
  // Señales que salen: score=4 con rsi1h HIGH (zona extendida)
  const adj1b  = { short: mk(), long: mk() };
  // Eliminadas del baseline: score=4 con rsi1h HIGH
  const elim1b = { short: mk(), long: mk() };
  // Mantenidas: score=4 con rsi1h LOW/MID (permanecen porque eff=5)
  const kept1b = { short: mk(), long: mk() };

  // ── Ajuste 2 — score mínimo condicional ───────────────────────────────────
  // Si rsi1h HIGH: exigir score≥5. Resto: score≥4.
  const adj2   = { short: mk(), long: mk() };
  // Eliminadas: rsi1h HIGH + score=4
  const elim2  = { short: mk(), long: mk() };

  // ── Análisis de señales score=3 (para entender el potencial del boost) ────
  const score3_low  = { short: mk(), long: mk() };  // score=3, rsi1h LOW
  const score3_mid  = { short: mk(), long: mk() };
  const score3_high = { short: mk(), long: mk() };

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    // Scan con threshold bajo para capturar score=3 también
    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nSig = 0;
    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win   = sim.result === 'TP';
      const score = sig.score;
      const dir   = sig.dir;
      const rsi1h = sig.ctx1h.rsi;
      const zone  = rsi1hZone(rsi1h, dir);
      const isLow = zone === 'LOW';
      const isHigh= zone === 'HIGH';
      const bS    = dir === 'SHORT';

      // Baseline: score ≥ 4
      if (score >= 4) {
        add(bS ? base.short : base.long, win);

        // Ajuste 1B (eff≥5): pasa si score≥5 O (score=4 AND rsi1h bajo)
        const passAdj1b = score >= 5 || (score === 4 && isLow);
        if (passAdj1b) {
          add(bS ? adj1b.short : adj1b.long, win);
          if (score === 4 && isLow) add(bS ? kept1b.short : kept1b.long, win);
        } else {
          // score=4 con rsi1h HIGH — eliminadas
          add(bS ? elim1b.short : elim1b.long, win);
        }

        // Ajuste 2: pasa si (rsi1h HIGH → score≥5) o (rsi1h LOW/MID → score≥4)
        const passAdj2 = isHigh ? score >= 5 : score >= 4;
        if (passAdj2) {
          add(bS ? adj2.short : adj2.long, win);
        } else {
          add(bS ? elim2.short : elim2.long, win);
        }

        nSig++;
      }

      // Ajuste 1A (eff≥4): baseline + score=3 con rsi1h bajo
      if (score >= 4) {
        add(bS ? adj1a.short : adj1a.long, win);
      } else if (score === 3 && isLow) {
        add(bS ? adj1a.short : adj1a.long, win);
        add(bS ? added1a.short : added1a.long, win);
      }

      // Score=3 por zona (independiente del resto)
      if (score === 3) {
        const b3 = bS
          ? (zone === 'LOW' ? score3_low.short : zone === 'MID' ? score3_mid.short : score3_high.short)
          : (zone === 'LOW' ? score3_low.long  : zone === 'MID' ? score3_mid.long  : score3_high.long);
        add(b3, win);
      }
    }

    console.log(`${String(nSig).padStart(4)} señales (baseline)`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────

  const div = '  ' + '═'.repeat(90);
  const sep = '  ' + '─'.repeat(90);

  console.log('\n\n' + div);
  console.log('  RSI 1H ADJUSTMENTS — OOS 2024-06-01→hoy | 15 símbolos | c0+h3+fg');
  console.log(div);

  // ── Baseline ──
  console.log('\n  BASELINE (sistema actual, score≥4, sin ajuste 1h)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(base.short)}`);
  console.log(`  LONG:   ${fmt(base.long)}`);
  const baseAll = { n: base.short.n+base.long.n, wins: base.short.wins+base.long.wins };
  console.log(`  TOTAL:  ${fmt(baseAll)}`);

  // ── Ajuste 1A ──
  console.log('\n  AJUSTE 1A — Score boost: score_eff = score+1 si rsi1h bajo; umbral eff≥4');
  console.log('  (Agrega score=3 con rsi1h<55/SHORT o >45/LONG — no elimina ninguna del baseline)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(adj1a.short, base.short)}`);
  console.log(`  LONG:   ${fmt(adj1a.long, base.long)}`);
  const adj1aAll = { n: adj1a.short.n+adj1a.long.n, wins: adj1a.short.wins+adj1a.long.wins };
  console.log(`  TOTAL:  ${fmt(adj1aAll, baseAll)}`);
  console.log(`\n  Señales AGREGADAS por el boost (score=3 + rsi1h bajo):`);
  console.log(`  SHORT:  ${fmt(added1a.short)}`);
  console.log(`  LONG:   ${fmt(added1a.long)}`);
  const added1aAll = { n: added1a.short.n+added1a.long.n, wins: added1a.short.wins+added1a.long.wins };
  console.log(`  TOTAL:  ${fmt(added1aAll)}`);

  // ── Ajuste 1B ──
  console.log('\n  AJUSTE 1B — Score boost: score_eff = score+1 si rsi1h bajo; umbral eff≥5');
  console.log('  (Mantiene score=4 si rsi1h bajo, elimina score=4 si rsi1h alto)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(adj1b.short, base.short)}`);
  console.log(`  LONG:   ${fmt(adj1b.long, base.long)}`);
  const adj1bAll = { n: adj1b.short.n+adj1b.long.n, wins: adj1b.short.wins+adj1b.long.wins };
  console.log(`  TOTAL:  ${fmt(adj1bAll, baseAll)}`);
  console.log(`\n  Señales ELIMINADAS (score=4 + rsi1h HIGH):`);
  console.log(`  SHORT:  ${fmt(elim1b.short)}`);
  console.log(`  LONG:   ${fmt(elim1b.long)}`);
  const elim1bAll = { n: elim1b.short.n+elim1b.long.n, wins: elim1b.short.wins+elim1b.long.wins };
  console.log(`  TOTAL:  ${fmt(elim1bAll)}`);
  console.log(`\n  Señales MANTENIDAS que habrían caído con score≥5 puro (score=4 + rsi1h LOW):`);
  console.log(`  SHORT:  ${fmt(kept1b.short)}`);
  console.log(`  LONG:   ${fmt(kept1b.long)}`);
  const kept1bAll = { n: kept1b.short.n+kept1b.long.n, wins: kept1b.short.wins+kept1b.long.wins };
  console.log(`  TOTAL:  ${fmt(kept1bAll)}`);

  // ── Ajuste 2 ──
  console.log('\n  AJUSTE 2 — Score mínimo condicional: si rsi1h≥60/SHORT (≤40/LONG) → score≥5');
  console.log('  (Zona MEDIA y BAJA: score≥4 normal. Zona ALTA: score≥5.)');
  console.log(sep);
  console.log(`  SHORT:  ${fmt(adj2.short, base.short)}`);
  console.log(`  LONG:   ${fmt(adj2.long, base.long)}`);
  const adj2All = { n: adj2.short.n+adj2.long.n, wins: adj2.short.wins+adj2.long.wins };
  console.log(`  TOTAL:  ${fmt(adj2All, baseAll)}`);
  console.log(`\n  Señales ELIMINADAS (rsi1h ALTA + score=4):`);
  console.log(`  SHORT:  ${fmt(elim2.short)}`);
  console.log(`  LONG:   ${fmt(elim2.long)}`);
  const elim2All = { n: elim2.short.n+elim2.long.n, wins: elim2.short.wins+elim2.long.wins };
  console.log(`  TOTAL:  ${fmt(elim2All)}`);

  // ── Score=3 por zona (contexto del boost) ──
  console.log('\n  CONTEXTO BOOST — WR de señales score=3 por zona rsi1h (no están en baseline)');
  console.log(sep);
  console.log(`  score=3 rsi1h BAJA  (<55 SHORT/>45 LONG):`);
  console.log(`    SHORT: ${fmt(score3_low.short)}    LONG: ${fmt(score3_low.long)}`);
  const s3l = { n: score3_low.short.n+score3_low.long.n, wins: score3_low.short.wins+score3_low.long.wins };
  console.log(`    TOTAL: ${fmt(s3l)}`);
  console.log(`  score=3 rsi1h MEDIA (55-59 SHORT/41-45 LONG):`);
  console.log(`    SHORT: ${fmt(score3_mid.short)}    LONG: ${fmt(score3_mid.long)}`);
  const s3m = { n: score3_mid.short.n+score3_mid.long.n, wins: score3_mid.short.wins+score3_mid.long.wins };
  console.log(`    TOTAL: ${fmt(s3m)}`);
  console.log(`  score=3 rsi1h ALTA  (≥60 SHORT/≤40 LONG):`);
  console.log(`    SHORT: ${fmt(score3_high.short)}    LONG: ${fmt(score3_high.long)}`);
  const s3h = { n: score3_high.short.n+score3_high.long.n, wins: score3_high.short.wins+score3_high.long.wins };
  console.log(`    TOTAL: ${fmt(s3h)}`);

  // ── Resumen comparativo ──
  console.log('\n' + div);
  console.log('  RESUMEN COMPARATIVO (SHORT + LONG)');
  console.log(div);
  const rows = [
    { label: 'Baseline (score≥4, sin ajuste)',         b: baseAll  },
    { label: 'Ajuste 1A (boost eff≥4, +score3 bajo)',  b: adj1aAll },
    { label: 'Ajuste 1B (boost eff≥5, quita alto=4)',  b: adj1bAll },
    { label: 'Ajuste 2  (score≥5 si rsi1h alto)',      b: adj2All  },
  ];
  for (const r of rows) {
    const b = r.b;
    if (b.n === 0) continue;
    const wr  = (b.wins/b.n*100).toFixed(1);
    const ci  = (1.96*Math.sqrt((b.wins/b.n)*(1-b.wins/b.n)/b.n)*100).toFixed(1);
    const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
    const dWr = b === baseAll ? '' : `  Δ=${((b.wins/b.n - baseAll.wins/baseAll.n)*100 >= 0 ? '+' : '')}${((b.wins/b.n - baseAll.wins/baseAll.n)*100).toFixed(1)}pp`;
    const dN  = b === baseAll ? '' : `  ΔN=${b.n >= baseAll.n ? '+' : ''}${b.n - baseAll.n}`;
    console.log(`  ${r.label.padEnd(42)}  N=${String(b.n).padStart(5)}  WR=${wr}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dWr}${dN}`);
  }
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
