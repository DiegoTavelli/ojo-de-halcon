/**
 * h44-long-neutral-sol.ts
 *
 * Experimento: ¿Podemos agregar entries LONG con S1=NEUTRAL cuando RSI está
 * en zona oversold (PLATEAU_OS, OS_APPROACH, EXTREME_OS) para SOLUSDT?
 *
 * Setup actual (h42): LONGs solo con S1=BULL → 0 disparos desde jun 2025
 * porque el mercado raramente combina S1=BULL + RSI oversold.
 *
 * Hipótesis: correcciones bruscas en régimen NEUTRAL pueden dar buenos LONGs
 * si el RSI baja a zona extrema. Validar con IS/OOS estándar.
 *
 * IS  2024-06-01 → 2025-06-01 (misma que h40/h41)
 * OOS 2025-06-01 → 2026-06-13 (misma que h40/h41)
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/h44-long-neutral-sol.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray } from '../../framework/indicators/index';

const SYMBOL    = 'SOLUSDT';
const IS_START  = new Date('2024-06-01').getTime();
const IS_END    = new Date('2025-06-01').getTime();
const OOS_START = new Date('2025-06-01').getTime();
const OOS_END   = Date.now();
const FETCH_FROM = new Date('2022-01-01').getTime();
const CTX_MS    = 90 * 86_400_000;
const MIN_N     = 25;
const MIN_IC    = 0.08;
const MIN_ICIR  = 0.35;

// Zonas oversold que queremos probar para LONG con S1=NEUTRAL
const OVERSOLD_ZONES = new Set(['EXTREME_OS', 'PLATEAU_OS', 'OS_APPROACH']);

// ─── Indicadores ──────────────────────────────────────────────────────────────

type S2 = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING';
type RsiZone = 'EXTREME_OB' | 'EXTREME_OS' | 'PLATEAU_OB' | 'PLATEAU_OS' | 'OB_APPROACH' | 'OS_APPROACH' | 'NEUTRAL';

function getCiRegime(ci: number, adx: number): S2 | null {
  if (ci > 62 && adx < 25) return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20) return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

function getRsiZone(rsiArr: number[], i: number): RsiZone {
  const r = rsiArr[i];
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';
  let obStreak = 0, osStreak = 0;
  for (let j = i; j >= 0 && rsiArr[j] >= 58 && rsiArr[j] <= 72; j--) obStreak++;
  for (let j = i; j >= 0 && rsiArr[j] >= 28 && rsiArr[j] <= 42; j--) osStreak++;
  if (obStreak >= 3) return 'PLATEAU_OB';
  if (osStreak >= 3) return 'PLATEAU_OS';
  if (r > 60 && r <= 72) return 'OB_APPROACH';
  if (r >= 28 && r < 40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

function calcCi(h: number[], l: number[], c: number[], p = 14): number[] {
  const ci = new Array(c.length).fill(55);
  for (let i = p; i < c.length; i++) {
    let s = 0, mxH = -Infinity, mnL = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      const pv = j === 0 ? c[j] : c[j - 1];
      s += Math.max(h[j] - l[j], Math.abs(h[j] - pv), Math.abs(l[j] - pv));
      if (h[j] > mxH) mxH = h[j];
      if (l[j] < mnL) mnL = l[j];
    }
    const r = mxH - mnL;
    ci[i] = r > 0 ? Math.max(0, Math.min(100, 100 * Math.log10(s / r) / Math.log10(p))) : 55;
  }
  return ci;
}

function calcAdx(h: number[], l: number[], c: number[], p = 14): number[] {
  const adx = new Array(c.length).fill(15);
  if (c.length < p * 2 + 2) return adx;
  const tr  = c.map((v, i) => i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i-1]), Math.abs(l[i] - c[i-1])));
  const dmP = h.map((v, i) => { if (i === 0) return 0; const u = v - h[i-1], d = l[i-1] - l[i]; return u > d && u > 0 ? u : 0; });
  const dmM = l.map((v, i) => { if (i === 0) return 0; const u = h[i] - h[i-1], d = l[i-1] - v; return d > u && d > 0 ? d : 0; });
  let a14 = tr.slice(1, p+1).reduce((s, v) => s + v, 0);
  let p14 = dmP.slice(1, p+1).reduce((s, v) => s + v, 0);
  let m14 = dmM.slice(1, p+1).reduce((s, v) => s + v, 0);
  const dx: number[] = [];
  for (let i = p + 1; i < c.length; i++) {
    a14 = a14 - a14/p + tr[i]; p14 = p14 - p14/p + dmP[i]; m14 = m14 - m14/p + dmM[i];
    const dp = a14 > 0 ? p14/a14*100 : 0, dm = a14 > 0 ? m14/a14*100 : 0;
    const s = dp + dm, d = s > 0 ? Math.abs(dp - dm) / s * 100 : 0;
    dx.push(d);
    if (dx.length === p) adx[i] = dx.reduce((a, b) => a + b, 0) / p;
    else if (dx.length > p) adx[i] = (adx[i-1] * (p-1) + d) / p;
  }
  return adx;
}

// ─── IC Analysis ──────────────────────────────────────────────────────────────

interface Obs { label: string; ret4: number; ret8: number; ts: number }
interface IcEntry {
  key: string; n: number; ic4h: number; icir: number;
  dirRate: number; magWin: number; magLoss: number;
}

function analyzeIC(obs: Obs[]): IcEntry[] {
  const byLabel = new Map<string, Obs[]>();
  for (const o of obs) {
    if (!byLabel.has(o.label)) byLabel.set(o.label, []);
    byLabel.get(o.label)!.push(o);
  }
  const results: IcEntry[] = [];
  for (const [key, rows] of byLabel) {
    if (rows.length < MIN_N) continue;
    const rets    = rows.map(r => r.ret4);
    const pos     = rets.filter(r => r > 0.3);
    const neg     = rets.filter(r => r < -0.3);
    const dirRate = pos.length / rets.length;
    const ic4h    = (dirRate - 0.5) * 2;
    if (Math.abs(ic4h) < MIN_IC) continue;

    const magWin  = pos.length ? pos.reduce((s, v) => s + v, 0) / pos.length : 0;
    const magLoss = neg.length ? Math.abs(neg.reduce((s, v) => s + v, 0) / neg.length) : 0;

    const byMonth = new Map<string, number[]>();
    for (const r of rows) {
      const m = new Date(r.ts).toISOString().slice(0, 7);
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m)!.push(r.ret4);
    }
    const monthlyIC = [...byMonth.values()].map(mrs => {
      const p = mrs.filter(r => r > 0.3).length;
      return (p / mrs.length - 0.5) * 2;
    });
    const icMean = monthlyIC.reduce((s, v) => s + v, 0) / Math.max(monthlyIC.length, 1);
    const icStd  = Math.sqrt(monthlyIC.reduce((s, v) => s + (v - icMean) ** 2, 0) / Math.max(monthlyIC.length, 1));
    const icir   = icStd > 0 ? Math.abs(icMean) / icStd : 0;

    results.push({ key, n: rows.length, ic4h, icir, dirRate, magWin, magLoss });
  }
  return results.sort((a, b) => Math.abs(b.ic4h) - Math.abs(a.ic4h));
}

function buildTsEntry(e: IcEntry, dir: 'LONG' | 'SHORT'): string {
  const sl  = Math.max(1.0, Math.min(4.0, +(e.magLoss * 1.2).toFixed(1)));
  const tp  = Math.max(0.5, Math.min(3.0, +(e.magWin  * 0.8).toFixed(1)));
  const k   = Math.max(0.3, Math.min(1.0, +(e.dirRate - (1 - e.dirRate) / (e.magWin / Math.max(e.magLoss, 0.01))).toFixed(2)));
  const lev = dir === 'LONG' ? 7 : 10;
  return `  { key: '${e.key}', direction: '${dir}', ic4h: ${e.ic4h.toFixed(3)}, icir: ${e.icir.toFixed(2)}, n: ${e.n}, magWin: ${e.magWin.toFixed(2)}, magLoss: ${e.magLoss.toFixed(2)}, sl_pct: ${sl}, tp_pct: ${tp}, kelly_fraction: ${k}, leverage: ${lev}, entryMechanism: 'FAILURE_SWING' },`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(70));
  console.log(' H44 — LONG con S1=NEUTRAL oversold — SOLUSDT');
  console.log(` IS  2024-06-01 → 2025-06-01`);
  console.log(` OOS 2025-06-01 → 2026-06-13`);
  console.log('═'.repeat(70) + '\n');

  process.stdout.write('  Fetching SOLUSDT 1h... ');
  const bars1h = await fetchCandles(SYMBOL, '1h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars1h.length} velas`);

  process.stdout.write('  Fetching SOLUSDT 4h... ');
  const bars4h = await fetchCandles(SYMBOL, '4h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars4h.length} velas\n`);

  const c1h   = bars1h.map(b => b.c);
  const h1h   = bars1h.map(b => b.h);
  const l1h   = bars1h.map(b => b.l);
  const rsi1h = calcWilderRsi(c1h);
  const ci1h  = calcCi(h1h, l1h, c1h);
  const adx1h = calcAdx(h1h, l1h, c1h);

  const s1Arr = calcImpulseArray(bars4h.map(b => b.c));
  const impMap = new Map<number, string>();
  bars4h.forEach((b, i) => impMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1Arr[i]));

  const getS1 = (ts: number): string => {
    const slot = Math.floor(ts / 14_400_000) * 14_400_000;
    let best = 'NEUTRAL', bt = -Infinity;
    for (const [t, s] of impMap) if (t <= slot && t > bt) { bt = t; best = s; }
    return best;
  };

  const WARMUP = 50;

  // Obs separadas por ventana Y por tipo de entry
  // LONG candidatos: S1=BULL (existente) + S1=NEUTRAL con RSI oversold (nuevo)
  const isLongBull:    Obs[] = [];  // S1=BULL cualquier zona — control
  const isLongNeuOS:   Obs[] = [];  // S1=NEUTRAL RSI oversold — nuevo
  const oosLongBull:   Obs[] = [];
  const oosLongNeuOS:  Obs[] = [];

  let isCount = 0, oosCount = 0;

  for (let i = WARMUP; i < bars1h.length - 8; i++) {
    const bar = bars1h[i];
    const ts  = bar.ts;

    const inIS  = ts >= IS_START  && ts < IS_END;
    const inOOS = ts >= OOS_START && ts < OOS_END;
    if (!inIS && !inOOS) continue;

    const s2 = getCiRegime(ci1h[i], adx1h[i]);
    if (!s2) continue;

    const rz   = getRsiZone(rsi1h, i);
    const s1   = getS1(ts);
    const ret4 = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ret8 = (bars1h[Math.min(i + 8, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ts2  = ts;

    // Keys para S1=BULL (control)
    const bullKeys = [`BULL+${s2}+${rz}`, `BULL+${rz}`, `BULL+${s2}`];
    // Keys para S1=NEUTRAL oversold (experimento)
    const neuOsKeys = OVERSOLD_ZONES.has(rz)
      ? [`NEUTRAL+${s2}+${rz}`, `NEUTRAL+${rz}`, `NEUTRAL+${s2}+${rz}`]
      : [];

    if (inIS) {
      isCount++;
      if (s1 === 'BULL') for (const k of bullKeys) isLongBull.push({ label: k, ret4, ret8, ts: ts2 });
      if (s1 === 'NEUTRAL' && OVERSOLD_ZONES.has(rz)) for (const k of neuOsKeys) isLongNeuOS.push({ label: k, ret4, ret8, ts: ts2 });
    } else {
      oosCount++;
      if (s1 === 'BULL') for (const k of bullKeys) oosLongBull.push({ label: k, ret4, ret8, ts: ts2 });
      if (s1 === 'NEUTRAL' && OVERSOLD_ZONES.has(rz)) for (const k of neuOsKeys) oosLongNeuOS.push({ label: k, ret4, ret8, ts: ts2 });
    }
  }

  console.log(`  IS  barras: ${isCount}  |  OOS barras: ${oosCount}\n`);

  // ── Análisis IS ────────────────────────────────────────────────────────────

  const bullEntries  = analyzeIC(isLongBull).filter(r => r.ic4h > 0 && r.icir >= MIN_ICIR).slice(0, 8);
  const neuOsEntries = analyzeIC(isLongNeuOS).filter(r => r.ic4h > 0 && r.icir >= MIN_ICIR).slice(0, 8);

  // ── Validación OOS ─────────────────────────────────────────────────────────

  const oosLongBullMap  = new Map<string, Obs[]>();
  const oosLongNeuOsMap = new Map<string, Obs[]>();
  for (const o of oosLongBull)  { if (!oosLongBullMap.has(o.label))  oosLongBullMap.set(o.label, []);  oosLongBullMap.get(o.label)!.push(o);  }
  for (const o of oosLongNeuOS) { if (!oosLongNeuOsMap.has(o.label)) oosLongNeuOsMap.set(o.label, []); oosLongNeuOsMap.get(o.label)!.push(o); }

  function printValidation(entries: IcEntry[], oosMap: Map<string, Obs[]>, label: string) {
    console.log(`\n${'─'.repeat(70)}`);
    console.log(` ${label}`);
    console.log(`${'─'.repeat(70)}`);
    if (entries.length === 0) { console.log('  (sin entries IS con IC/ICIR suficiente)'); return; }
    console.log(` ${'KEY'.padEnd(36)} IS_IC   IS_N   OOS_WR%  OOS_N`);
    console.log('─'.repeat(70));

    let totalW = 0, totalN = 0;
    for (const e of entries) {
      const rows = oosMap.get(e.key) ?? [];
      if (rows.length < 5) {
        console.log(` ${e.key.padEnd(36)} ${e.ic4h.toFixed(3).padStart(6)}  ${String(e.n).padStart(5)}   [N OOS=${rows.length} — skip]`);
        continue;
      }
      const wins = rows.filter(r => r.ret4 > 0.3).length;
      const wr   = wins / rows.length * 100;
      totalW += wins; totalN += rows.length;
      const ok = wr >= 84 ? '✅' : wr >= 75 ? '⚠️ ' : '❌';
      console.log(` ${e.key.padEnd(36)} ${e.ic4h.toFixed(3).padStart(6)}  ${String(e.n).padStart(5)}   ${ok} ${wr.toFixed(1).padStart(5)}%  N=${rows.length}`);
    }
    if (totalN > 0) {
      console.log('─'.repeat(70));
      console.log(` Combinado: ${(totalW/totalN*100).toFixed(1)}%  N=${totalN}`);
    }
  }

  printValidation(bullEntries,  oosLongBullMap,  'LONG S1=BULL (control — setup actual)');
  printValidation(neuOsEntries, oosLongNeuOsMap, 'LONG S1=NEUTRAL + RSI oversold (nuevo)');

  // ── Frecuencia: ¿cuántas veces dispararía en OOS? ─────────────────────────

  console.log('\n' + '─'.repeat(70));
  console.log(' FRECUENCIA en OOS (¿cuántos disparos reales tendríamos?)');
  console.log('─'.repeat(70));

  const goodNeuOs = neuOsEntries.filter(e => {
    const rows = oosLongNeuOsMap.get(e.key) ?? [];
    return rows.length >= 5 && rows.filter(r => r.ret4 > 0.3).length / rows.length >= 0.84;
  });
  const goodBull = bullEntries.filter(e => {
    const rows = oosLongBullMap.get(e.key) ?? [];
    return rows.length >= 5 && rows.filter(r => r.ret4 > 0.3).length / rows.length >= 0.84;
  });

  const oosMonths = (OOS_END - OOS_START) / (30 * 86_400_000);

  let totalBullFires = 0, totalNeuOsFires = 0;
  for (const e of goodBull)  totalBullFires  += (oosLongBullMap.get(e.key)  ?? []).length;
  for (const e of goodNeuOs) totalNeuOsFires += (oosLongNeuOsMap.get(e.key) ?? []).length;

  console.log(`  BULL entries con OOS≥84%:     ${goodBull.length} entries  → ~${(totalBullFires/oosMonths).toFixed(1)} señales/mes`);
  console.log(`  NEUTRAL+OS entries con OOS≥84%: ${goodNeuOs.length} entries → ~${(totalNeuOsFires/oosMonths).toFixed(1)} señales/mes`);

  // ── TypeScript listo para copiar ───────────────────────────────────────────

  if (goodNeuOs.length > 0) {
    console.log('\n' + '═'.repeat(70));
    console.log(' ENTRIES NUEVOS para agregar a SOL_IC_TABLE (NEUTRAL+OS validados):');
    console.log('═'.repeat(70));
    console.log('  // ── LONG (S1=NEUTRAL, RSI oversold) — validado h44 ────────────────');
    for (const e of goodNeuOs) console.log(buildTsEntry(e, 'LONG'));
  } else {
    console.log('\n ⚠️  Ningún entry NEUTRAL+OS pasó OOS ≥ 84%.');
    console.log('    La condición S1=BULL sigue siendo necesaria para LONGs en SOL.');

    // Mostrar los mejores aunque no pasen el umbral para tener contexto
    const best = neuOsEntries.filter(e => (oosLongNeuOsMap.get(e.key) ?? []).length >= 5)
      .sort((a, b) => {
        const wrA = (() => { const r = oosLongNeuOsMap.get(a.key) ?? []; return r.length ? r.filter(x => x.ret4 > 0.3).length / r.length : 0; })();
        const wrB = (() => { const r = oosLongNeuOsMap.get(b.key) ?? []; return r.length ? r.filter(x => x.ret4 > 0.3).length / r.length : 0; })();
        return wrB - wrA;
      }).slice(0, 5);
    if (best.length > 0) {
      console.log('\n  Los mejores NEUTRAL+OS (sin llegar a 84%):');
      for (const e of best) {
        const rows = oosLongNeuOsMap.get(e.key) ?? [];
        const wr = rows.length ? rows.filter(r => r.ret4 > 0.3).length / rows.length * 100 : 0;
        console.log(`    ${e.key.padEnd(36)} OOS WR=${wr.toFixed(1)}%  N=${rows.length}`);
      }
    }
  }

  console.log('\n' + '═'.repeat(70));
  console.log(' FIN H44');
  console.log('═'.repeat(70));
}

main().catch(console.error);
