/**
 * h43-swapped-is-oos-sol.ts
 *
 * Experimento: invertir IS/OOS para SOLUSDT.
 *
 * Setup habitual (h42):
 *   IS  2020→2026 (todo el histórico) → tabla IC
 *   OOS 2025-06→2026-06 → validación WR%
 *
 * Este experimento:
 *   IS  2025-06-01 → 2026-06-13 (período bear/distributivo) → tabla IC
 *   OOS 2024-06-01 → 2025-06-01 (período bull) → validación WR%
 *
 * Hipótesis: el período bear tiene más valles RSI≤40 → más entries BULL.
 * Si el WR% en OOS (bull period) ≥ 84% → los patrones son cross-régimen
 * y se pueden combinar con la tabla original para mayor cobertura.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/h43-swapped-is-oos-sol.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray } from '../../framework/indicators/index';

// ─── Ventanas ─────────────────────────────────────────────────────────────────

const IS_START  = new Date('2025-06-01').getTime();
const IS_END    = new Date('2026-06-13').getTime();
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = new Date('2025-06-01').getTime();
const FETCH_FROM = new Date('2024-01-01').getTime(); // arrancar antes del OOS para warmup

const SYMBOL    = 'SOLUSDT';
const CTX_MS    = 90 * 86_400_000;
const MIN_N     = 20; // IS de 1 año → relajar umbral (vs 30 en h42)
const MIN_IC    = 0.08;
const MIN_ICIR  = 0.35; // también relajado ligeramente

// ─── Indicadores (copiados de h42) ───────────────────────────────────────────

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

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(70));
  console.log(' H43 — IS/OOS invertido — SOLUSDT');
  console.log(` IS  (tabla IC): 2025-06-01 → 2026-06-13 (bear period)`);
  console.log(` OOS (validación): 2024-06-01 → 2025-06-01 (bull period)`);
  console.log('═'.repeat(70) + '\n');

  // Fetch datos
  process.stdout.write('  Fetching SOLUSDT 1h... ');
  const bars1h = await fetchCandles(SYMBOL, '1h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars1h.length} velas`);

  process.stdout.write('  Fetching SOLUSDT 4h... ');
  const bars4h = await fetchCandles(SYMBOL, '4h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${bars4h.length} velas`);

  process.stdout.write('  Fetching BTCUSDT 4h... ');
  const barsBtc = await fetchCandles('BTCUSDT', '4h', FETCH_FROM - CTX_MS, Date.now(), false);
  console.log(`${barsBtc.length} velas\n`);

  // Indicadores
  const c1h  = bars1h.map(b => b.c);
  const h1h  = bars1h.map(b => b.h);
  const l1h  = bars1h.map(b => b.l);
  const rsi1h = calcWilderRsi(c1h);
  const ci1h  = calcCi(h1h, l1h, c1h);
  const adx1h = calcAdx(h1h, l1h, c1h);

  const s1SolArr = calcImpulseArray(bars4h.map(b => b.c));
  const solImpMap = new Map<number, string>();
  bars4h.forEach((b, i) => solImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1SolArr[i]));

  const btcImpArr = calcImpulseArray(barsBtc.map(b => b.c));
  const btcImpMap = new Map<number, string>();
  barsBtc.forEach((b, i) => btcImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, btcImpArr[i]));

  const getS1 = (ts: number, map: Map<number, string>): string => {
    const slot = Math.floor(ts / 14_400_000) * 14_400_000;
    let best = 'NEUTRAL', bt = -Infinity;
    for (const [t, s] of map) if (t <= slot && t > bt) { bt = t; best = s; }
    return best;
  };

  // Construir observaciones separadas por ventana
  const WARMUP = 50;
  const isShortObs: Obs[] = [], isLongObs: Obs[] = [];
  const oosShortObs: Obs[] = [], oosLongObs: Obs[] = [];

  let isBarCount = 0, oosBarCount = 0;

  for (let i = WARMUP; i < bars1h.length - 8; i++) {
    const bar = bars1h[i];
    const ts  = bar.ts;

    const inIS  = ts >= IS_START  && ts < IS_END;
    const inOOS = ts >= OOS_START && ts < OOS_END;
    if (!inIS && !inOOS) continue;

    const s2 = getCiRegime(ci1h[i], adx1h[i]);
    if (!s2) continue;

    const rz    = getRsiZone(rsi1h, i);
    const s1    = getS1(ts, solImpMap);
    const ret4  = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ret8  = (bars1h[Math.min(i + 8, bars1h.length - 1)].c - bar.c) / bar.c * 100;

    const keys = [
      `${s1}+${s2}+${rz}`,
      `${s1}+${rz}`,
      `${s2}+${rz}`,
      `${s1}+${s2}`,
    ];

    if (inIS) {
      isBarCount++;
      for (const k of keys) {
        isShortObs.push({ label: k, ret4: -ret4, ret8: -ret8, ts });
        isLongObs.push({ label: k, ret4, ret8, ts });
      }
    } else {
      oosBarCount++;
      for (const k of keys) {
        oosShortObs.push({ label: k, ret4: -ret4, ret8: -ret8, ts });
        oosLongObs.push({ label: k, ret4, ret8, ts });
      }
    }
  }

  console.log(`  IS  barras 1h en ventana: ${isBarCount}`);
  console.log(`  OOS barras 1h en ventana: ${oosBarCount}\n`);

  // Generar tabla IC desde IS
  const shortResults = analyzeIC(isShortObs).filter(r => r.ic4h > 0 && r.icir >= MIN_ICIR).slice(0, 15);
  const longResults  = analyzeIC(isLongObs).filter(r => r.ic4h > 0 && r.icir >= MIN_ICIR).slice(0, 10);

  const shortBear = shortResults.filter(r => r.key.startsWith('BEAR'));
  const shortNeu  = shortResults.filter(r => r.key.startsWith('NEUTRAL'));
  const longBull  = longResults.filter(r => r.key.startsWith('BULL'));
  const longNeu   = longResults.filter(r => r.key.startsWith('NEUTRAL'));

  const bearEntries = shortBear.length + shortNeu.length;
  const bullEntries = longBull.length + longNeu.length;

  console.log('─'.repeat(70));
  console.log(` TABLA IC generada desde IS (bear period)`);
  console.log(`   BEAR entries: ${bearEntries}  (SHORT setups)`);
  console.log(`   BULL entries: ${bullEntries}  (LONG setups)`);
  console.log(`   Total: ${bearEntries + bullEntries}`);
  console.log('─'.repeat(70) + '\n');

  // Validar en OOS (bull period)
  // Para cada entry IS → buscar observaciones OOS con ese label y medir WR
  const allIsEntries = [
    ...shortBear.map(e => ({ ...e, dir: 'SHORT' as const })),
    ...shortNeu.map(e => ({ ...e, dir: 'SHORT' as const })),
    ...longBull.map(e => ({ ...e, dir: 'LONG' as const })),
    ...longNeu.map(e => ({ ...e, dir: 'LONG' as const })),
  ];

  // Mapas OOS por label
  const oosShortMap = new Map<string, Obs[]>();
  for (const o of oosShortObs) {
    if (!oosShortMap.has(o.label)) oosShortMap.set(o.label, []);
    oosShortMap.get(o.label)!.push(o);
  }
  const oosLongMap = new Map<string, Obs[]>();
  for (const o of oosLongObs) {
    if (!oosLongMap.has(o.label)) oosLongMap.set(o.label, []);
    oosLongMap.get(o.label)!.push(o);
  }

  console.log('─'.repeat(70));
  console.log(' VALIDACIÓN OOS (bull period 2024-06 → 2025-06)');
  console.log('─'.repeat(70));
  console.log(` ${'KEY'.padEnd(38)} DIR    IS_IC   IS_N   OOS_WR%  OOS_N`);
  console.log('─'.repeat(70));

  let totalOosWins = 0, totalOosTotal = 0;
  let oosSkipped = 0;
  let bullOosTotal = 0, bullOosWins = 0;
  let bearOosTotal = 0, bearOosWins = 0;

  for (const entry of allIsEntries) {
    const map  = entry.dir === 'SHORT' ? oosShortMap : oosLongMap;
    const rows = map.get(entry.key) ?? [];

    if (rows.length < 5) {
      const dirLabel = entry.dir === 'LONG' ? 'BULL' : 'BEAR';
      console.log(` ${entry.key.padEnd(38)} ${entry.dir.padEnd(6)} ${entry.ic4h.toFixed(3).padStart(6)}  ${String(entry.n).padStart(5)}   [skip — N OOS=${rows.length}]`);
      oosSkipped++;
      continue;
    }

    const wins = rows.filter(r => r.ret4 > 0.3).length;
    const wr   = wins / rows.length * 100;

    totalOosWins  += wins;
    totalOosTotal += rows.length;
    if (entry.dir === 'LONG') { bullOosWins += wins; bullOosTotal += rows.length; }
    else                      { bearOosWins += wins; bearOosTotal += rows.length; }

    const ok = wr >= 84 ? '✅' : wr >= 75 ? '⚠️ ' : '❌';
    console.log(` ${entry.key.padEnd(38)} ${entry.dir.padEnd(6)} ${entry.ic4h.toFixed(3).padStart(6)}  ${String(entry.n).padStart(5)}   ${ok} ${wr.toFixed(1).padStart(5)}%  N=${rows.length}`);
  }

  console.log('─'.repeat(70));
  const combinedWr = totalOosTotal > 0 ? totalOosWins / totalOosTotal * 100 : 0;
  const bullWr     = bullOosTotal  > 0 ? bullOosWins  / bullOosTotal  * 100 : 0;
  const bearWr     = bearOosTotal  > 0 ? bearOosWins  / bearOosTotal  * 100 : 0;
  console.log(` OOS combinado: ${combinedWr.toFixed(1)}%  (N=${totalOosTotal}, ${oosSkipped} entries sin datos OOS suficientes)`);
  console.log(` OOS BULL:      ${bullWr.toFixed(1)}%  (N=${bullOosTotal})`);
  console.log(` OOS BEAR:      ${bearWr.toFixed(1)}%  (N=${bearOosTotal})`);
  console.log('═'.repeat(70));

  // Imprimir tabla TypeScript si hay entries con OOS ≥ 84%
  const goodEntries = allIsEntries.filter(entry => {
    const map  = entry.dir === 'SHORT' ? oosShortMap : oosLongMap;
    const rows = map.get(entry.key) ?? [];
    if (rows.length < 5) return false;
    return (rows.filter(r => r.ret4 > 0.3).length / rows.length) >= 0.84;
  });

  if (goodEntries.length > 0) {
    console.log('\n ENTRIES con OOS WR% ≥ 84% — candidatos para combinar con tabla existente:\n');
    console.log('const SOL_IC_TABLE_SWAPPED: IcLookupEntry[] = [');
    for (const e of goodEntries) {
      const sl   = Math.max(1.0, Math.min(4.0, +(e.magLoss * 1.2).toFixed(1)));
      const tp   = Math.max(0.5, Math.min(3.0, +(e.magWin  * 0.8).toFixed(1)));
      const kelly = Math.max(0.3, Math.min(1.0, +(e.dirRate - (1 - e.dirRate) / (e.magWin / Math.max(e.magLoss, 0.01))).toFixed(2)));
      const lev  = e.dir === 'LONG' ? 7 : 10;
      const dir  = e.dir === 'LONG' ? 'LONG' : 'SHORT';
      console.log(`  { key: '${e.key}', direction: '${dir}', ic4h: ${e.ic4h.toFixed(3)}, icir: ${e.icir.toFixed(2)}, n: ${e.n}, magWin: ${e.magWin.toFixed(2)}, magLoss: ${e.magLoss.toFixed(2)}, sl_pct: ${sl}, tp_pct: ${tp}, kelly_fraction: ${kelly}, leverage: ${lev}, entryMechanism: 'FAILURE_SWING' },`);
    }
    console.log('];');
  } else {
    console.log('\n ⚠️  Ningún entry alcanzó OOS WR% ≥ 84% en el período bull.');
    console.log('    → Los patrones calibrados en bear period no transfieren cross-régimen para SOLUSDT.');
  }

  console.log('\n' + '═'.repeat(70));
  console.log(' FIN H43');
  console.log('═'.repeat(70));
}

main().catch(console.error);
