/**
 * tests/ic-matrix-1a-temporal-split.ts
 *
 * Validación de estabilidad temporal del Ajuste 1A.
 *
 * Ajuste 1A: agregar señales score=3 con rsi1h bajo (<55 SHORT / >45 LONG).
 * Pregunta: ¿el WR=73.8% de esas señales se sostiene en ambas mitades del OOS,
 * o es un artefacto del régimen 2024-2026?
 *
 * Splits:
 *   H1: 2024-06-01 → 2025-06-01  (primer año OOS)
 *   H2: 2025-06-01 → hoy          (segundo año OOS)
 *
 * Para cada mitad reporta:
 *   - Baseline (score≥4): referencia estable del sistema actual
 *   - Señales agregadas por 1A (score=3 + rsi1h bajo): las candidatas a agregar
 *   - Score=3 rsi1h medio/alto: control negativo — deben tener WR inferior
 *
 * Criterio de aprobación:
 *   - WR(score3+bajo) > WR(baseline) en ambas mitades con N suficiente
 *   - Diferencia entre H1 y H2 dentro de CI95 — no hay degradación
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

const H1_FROM = new Date('2024-06-01T00:00:00Z').getTime();
const H1_TO   = new Date('2025-06-01T00:00:00Z').getTime();
const H2_FROM = H1_TO;
const H2_TO   = Date.now();
const CTX_EXTRA = 60 * 86_400_000;
const FETCH_FROM = H1_FROM - CTX_EXTRA;

interface Bkt { n: number; wins: number }
const mk = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, win: boolean) => { b.n++; if (win) b.wins++; };

function fmt(b: Bkt, ref?: Bkt): string {
  if (b.n === 0) return '     0      —         —';
  const p   = b.wins / b.n;
  const wr  = (p * 100).toFixed(1) + '%';
  const ci  = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n > 0
    ? `  Δ=${((p - ref.wins/ref.n)*100 >= 0?'+':'')}${((p - ref.wins/ref.n)*100).toFixed(1)}pp`
    : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr} ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}`;
}

// Comprueba si dos WR son estadísticamente distintos (CI95 no se solapan)
function overlap(a: Bkt, b: Bkt): string {
  if (a.n === 0 || b.n === 0) return '—';
  const pA = a.wins/a.n; const pB = b.wins/b.n;
  const seA = 1.96*Math.sqrt(pA*(1-pA)/a.n);
  const seB = 1.96*Math.sqrt(pB*(1-pB)/b.n);
  const diff = Math.abs(pA - pB) * 100;
  const gap  = (seA + seB) * 100;
  return diff > gap
    ? `DISTINTOS (diff=${diff.toFixed(1)}pp > gap=${gap.toFixed(1)}pp)`
    : `solapan   (diff=${diff.toFixed(1)}pp < gap=${gap.toFixed(1)}pp)`;
}

interface Period {
  baseline: { short: Bkt; long: Bkt };
  added_low:  { short: Bkt; long: Bkt };  // score=3 + rsi1h bajo  ← candidatas 1A
  added_mid:  { short: Bkt; long: Bkt };  // score=3 + rsi1h medio (55-59 / 41-45)
  added_high: { short: Bkt; long: Bkt };  // score=3 + rsi1h alto  ← control negativo
}

function mkPeriod(): Period {
  return {
    baseline:   { short: mk(), long: mk() },
    added_low:  { short: mk(), long: mk() },
    added_mid:  { short: mk(), long: mk() },
    added_high: { short: mk(), long: mk() },
  };
}

function zone(rsi1h: number, dir: 'SHORT' | 'LONG'): 'LOW' | 'MID' | 'HIGH' {
  if (dir === 'SHORT') return rsi1h < 55 ? 'LOW' : rsi1h < 60 ? 'MID' : 'HIGH';
  return rsi1h > 45 ? 'LOW' : rsi1h > 40 ? 'MID' : 'HIGH';
}

async function main(): Promise<void> {
  const h1 = mkPeriod();
  const h2 = mkPeriod();

  console.log('\n  Cargando datos...\n');
  console.log(`  H1: ${new Date(H1_FROM).toISOString().slice(0,10)} → ${new Date(H1_TO).toISOString().slice(0,10)}`);
  console.log(`  H2: ${new Date(H2_FROM).toISOString().slice(0,10)} → hoy\n`);

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FETCH_FROM, H2_TO, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FETCH_FROM, H2_TO, false);
    const bars15m = await fetchCandles(symbol, '15m', H1_FROM - 8*3600_000, H2_TO, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: H1_FROM, to: H2_TO,
      thresholdShort: 60, thresholdLong: 40,
    });

    let n1 = 0, n2 = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win   = sim.result === 'TP';
      const score = sig.score;
      const dir   = sig.dir;
      const ts    = sig.ts;  // sig.ts ya está en ms
      const z     = zone(sig.ctx1h.rsi, dir);
      const bS    = dir === 'SHORT';
      const p     = ts < H1_TO ? h1 : h2;
      if (ts < H1_TO) n1++; else n2++;

      if (score >= 4) {
        add(bS ? p.baseline.short : p.baseline.long, win);
      } else if (score === 3) {
        if (z === 'LOW')  add(bS ? p.added_low.short  : p.added_low.long,  win);
        if (z === 'MID')  add(bS ? p.added_mid.short  : p.added_mid.long,  win);
        if (z === 'HIGH') add(bS ? p.added_high.short : p.added_high.long, win);
      }
    }

    console.log(`  H1=${String(n1).padStart(4)} | H2=${String(n2).padStart(4)}`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────

  const div = '  ' + '═'.repeat(88);
  const sep = '  ' + '─'.repeat(88);

  function printPeriod(label: string, p: Period) {
    const baseAll  = { n: p.baseline.short.n   + p.baseline.long.n,   wins: p.baseline.short.wins   + p.baseline.long.wins   };
    const lowAll   = { n: p.added_low.short.n  + p.added_low.long.n,  wins: p.added_low.short.wins  + p.added_low.long.wins  };
    const midAll   = { n: p.added_mid.short.n  + p.added_mid.long.n,  wins: p.added_mid.short.wins  + p.added_mid.long.wins  };
    const highAll  = { n: p.added_high.short.n + p.added_high.long.n, wins: p.added_high.short.wins + p.added_high.long.wins };

    console.log(`\n  ${label}`);
    console.log(sep);
    console.log(`  Baseline  (score≥4)           SHORT: ${fmt(p.baseline.short)}`);
    console.log(`                                  LONG: ${fmt(p.baseline.long)}`);
    console.log(`                                 TOTAL: ${fmt(baseAll)}`);
    console.log(sep);
    console.log(`  1A añade  (score=3, rsi1h LOW)  SHORT: ${fmt(p.added_low.short, p.baseline.short)}`);
    console.log(`                                  LONG:  ${fmt(p.added_low.long,  p.baseline.long)}`);
    console.log(`                                  TOTAL: ${fmt(lowAll, baseAll)}`);
    console.log(sep);
    console.log(`  Control   (score=3, rsi1h MID)  TOTAL: ${fmt(midAll)}`);
    console.log(`  Control   (score=3, rsi1h HIGH) TOTAL: ${fmt(highAll)}`);
  }

  console.log('\n\n' + div);
  console.log('  AJUSTE 1A — VALIDACIÓN TEMPORAL | 15 símbolos | c0+h3+fg');
  console.log(div);

  printPeriod('PRIMERA MITAD  H1: 2024-06-01 → 2025-06-01', h1);
  printPeriod('SEGUNDA MITAD  H2: 2025-06-01 → hoy',        h2);

  // ─── Comparación directa H1 vs H2 ────────────────────────────────────────

  const h1BaseAll = { n: h1.baseline.short.n  + h1.baseline.long.n,  wins: h1.baseline.short.wins  + h1.baseline.long.wins  };
  const h2BaseAll = { n: h2.baseline.short.n  + h2.baseline.long.n,  wins: h2.baseline.short.wins  + h2.baseline.long.wins  };
  const h1LowAll  = { n: h1.added_low.short.n + h1.added_low.long.n, wins: h1.added_low.short.wins + h1.added_low.long.wins };
  const h2LowAll  = { n: h2.added_low.short.n + h2.added_low.long.n, wins: h2.added_low.short.wins + h2.added_low.long.wins };

  console.log('\n\n' + div);
  console.log('  COMPARACIÓN H1 vs H2 — ¿Los números son estables?');
  console.log(div);
  console.log(`  Baseline  H1: ${fmt(h1BaseAll)}`);
  console.log(`  Baseline  H2: ${fmt(h2BaseAll)}`);
  console.log(`  → H1 vs H2 baseline:   ${overlap(h1BaseAll, h2BaseAll)}`);
  console.log('');
  console.log(`  1A (low)  H1: ${fmt(h1LowAll)}`);
  console.log(`  1A (low)  H2: ${fmt(h2LowAll)}`);
  console.log(`  → H1 vs H2 señales 1A: ${overlap(h1LowAll, h2LowAll)}`);
  console.log('');
  console.log(`  → 1A > baseline en H1: ${overlap(h1LowAll, h1BaseAll)}`);
  console.log(`  → 1A > baseline en H2: ${overlap(h2LowAll, h2BaseAll)}`);

  // ─── Veredicto ────────────────────────────────────────────────────────────

  console.log('\n' + div);
  console.log('  CRITERIOS DE APROBACIÓN');
  console.log(div);

  const h1Low_wr = h1LowAll.n > 0 ? h1LowAll.wins / h1LowAll.n : 0;
  const h2Low_wr = h2LowAll.n > 0 ? h2LowAll.wins / h2LowAll.n : 0;
  const h1Base_wr = h1BaseAll.n > 0 ? h1BaseAll.wins / h1BaseAll.n : 0;
  const h2Base_wr = h2BaseAll.n > 0 ? h2BaseAll.wins / h2BaseAll.n : 0;

  const c1 = h1Low_wr > h1Base_wr;
  const c2 = h2Low_wr > h2Base_wr;
  const c3 = Math.abs(h1Low_wr - h2Low_wr) < 0.08;  // degradación < 8pp entre mitades
  const c4 = h1LowAll.n >= 500 && h2LowAll.n >= 500; // N suficiente en ambas

  console.log(`  [${c1?'✓':'✗'}] 1A > baseline en H1  (${(h1Low_wr*100).toFixed(1)}% > ${(h1Base_wr*100).toFixed(1)}%)`);
  console.log(`  [${c2?'✓':'✗'}] 1A > baseline en H2  (${(h2Low_wr*100).toFixed(1)}% > ${(h2Base_wr*100).toFixed(1)}%)`);
  console.log(`  [${c3?'✓':'✗'}] Degradación H1→H2 < 8pp  (${(Math.abs(h1Low_wr-h2Low_wr)*100).toFixed(1)}pp)`);
  console.log(`  [${c4?'✓':'✗'}] N ≥ 500 en ambas mitades  (H1=${h1LowAll.n}, H2=${h2LowAll.n})`);
  console.log('');
  const pass = c1 && c2 && c3 && c4;
  console.log(`  VEREDICTO: ${pass ? '✅  APROBADO — 1A es estable a lo largo del tiempo' : '❌  RECHAZADO — revisar antes de implementar'}`);
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
