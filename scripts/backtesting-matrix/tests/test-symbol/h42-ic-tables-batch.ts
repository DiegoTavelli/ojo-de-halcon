/**
 * h42-ic-tables-batch.ts
 *
 * Genera IC Tables para los 20 nuevos símbolos validados en h40/h41.
 * Batch 1: ADA, DOGE, BCH, LTC, UNI, GRT, VET, ALGO, SAND, MANA
 * Batch 2: AXS, ETC, COMP, SUSHI, EGLD, DASH, XMR, ZEC, KSM, FIL
 *
 * Modelo IDÉNTICO a compute-ic-lifetime.ts — solo el loop es distinto.
 * Output: bloques TypeScript listos para copiar en ic-matrix.config.ts.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/h42-ic-tables-batch.ts
 *
 * Los datos 15m/1h/4h ya están en cache de h40/h41 — descarga mínima.
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray } from '../../framework/indicators/index';

// ─── Símbolos a procesar ──────────────────────────────────────────────────────

const SYMBOLS_BATCH = [
  // Batch 1
  'ADAUSDT', 'DOGEUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT',
  'GRTUSDT', 'VETUSDT',  'ALGOUSDT','SANDUSDT', 'MANAUSDT',
  // Batch 2
  'AXSUSDT', 'ETCUSDT', 'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT',
  'DASHUSDT', 'XMRUSDT', 'ZECUSDT',  'KSMUSDT',   'FILUSDT',
];

const START_BY_SYMBOL: Record<string, string> = {
  ADAUSDT:   '2020-01-01',
  DOGEUSDT:  '2020-07-01',
  BCHUSDT:   '2020-01-01',
  LTCUSDT:   '2020-01-01',
  UNIUSDT:   '2020-09-01',
  GRTUSDT:   '2020-12-01',
  VETUSDT:   '2020-04-01',
  ALGOUSDT:  '2020-04-01',
  SANDUSDT:  '2020-08-01',
  MANAUSDT:  '2020-08-01',
  AXSUSDT:   '2021-08-01',
  ETCUSDT:   '2020-01-01',
  COMPUSDT:  '2020-06-01',
  SUSHIUSDT: '2020-09-01',
  EGLDUSDT:  '2020-09-01',
  DASHUSDT:  '2020-01-01',
  XMRUSDT:   '2020-01-01',
  ZECUSDT:   '2020-01-01',
  KSMUSDT:   '2020-08-01',
  FILUSDT:   '2021-02-01',
};

const CTX_MS  = 90 * 86_400_000;
const MIN_N   = 30;
const MIN_IC  = 0.08;

// ─── Indicadores (idéntico a compute-ic-lifetime.ts) ─────────────────────────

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

// ─── IC Analysis (idéntico a compute-ic-lifetime.ts) ─────────────────────────

interface Obs { label: string; ret4: number; ret8: number; ts: number }

function analyzeIC(obs: Obs[]): Array<{
  key: string; n: number; ic4h: number; icir: number;
  dirRate: number; magWin: number; magLoss: number;
}> {
  const byLabel = new Map<string, Obs[]>();
  for (const o of obs) {
    if (!byLabel.has(o.label)) byLabel.set(o.label, []);
    byLabel.get(o.label)!.push(o);
  }
  const results = [];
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

function buildEntry(r: ReturnType<typeof analyzeIC>[0], direction: 'SHORT' | 'LONG'): string {
  const sl      = +(r.magLoss * 1.2).toFixed(1);
  const tp      = +(r.magWin  * 0.8).toFixed(1);
  const slC     = Math.max(1.0, Math.min(4.0, sl));
  const tpC     = Math.max(0.5, Math.min(3.0, tp));
  const kelly   = Math.max(0.3, Math.min(1.0, +(r.dirRate - (1 - r.dirRate) / (r.magWin / Math.max(r.magLoss, 0.01))).toFixed(2)));
  const lev     = direction === 'LONG' ? 7 : 10;
  return [
    `  {`,
    `    key: '${r.key}',`,
    `    direction: '${direction}',`,
    `    ic4h: ${r.ic4h.toFixed(3)},`,
    `    icir: ${r.icir.toFixed(2)},`,
    `    n: ${r.n},`,
    `    magWin: ${r.magWin.toFixed(2)},`,
    `    magLoss: ${r.magLoss.toFixed(2)},`,
    `    sl_pct: ${slC},`,
    `    tp_pct: ${tpC},`,
    `    kelly_fraction: ${kelly},`,
    `    leverage: ${lev},`,
    `    entryMechanism: 'FAILURE_SWING',`,
    `  },`,
  ].join('\n');
}

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function processSymbol(sym: string, btcImpMap: Map<number, string>): Promise<void> {
  const startStr = START_BY_SYMBOL[sym] ?? '2021-01-01';
  const FROM     = new Date(startStr).getTime();
  const TO       = Date.now();

  const bars1h = await fetchCandles(sym, '1h', FROM - CTX_MS, TO, false);
  const bars4h = await fetchCandles(sym, '4h', FROM - CTX_MS, TO, false);

  if (bars1h.length < 200) {
    console.log(`\n⚠️  ${sym}: datos insuficientes — skip`);
    return;
  }

  const c1h  = bars1h.map(b => b.c);
  const h1h  = bars1h.map(b => b.h);
  const l1h  = bars1h.map(b => b.l);
  const rsi1h = calcWilderRsi(c1h);
  const ci1h  = calcCi(h1h, l1h, c1h);
  const adx1h = calcAdx(h1h, l1h, c1h);

  const s1SymArr = calcImpulseArray(bars4h.map(b => b.c));
  const symImpMap = new Map<number, string>();
  bars4h.forEach((b, i) => symImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1SymArr[i]));

  const getS1 = (ts: number, map: Map<number, string>): string => {
    const slot = Math.floor(ts / 14_400_000) * 14_400_000;
    let best = 'NEUTRAL', bt = -Infinity;
    for (const [t, s] of map) if (t <= slot && t > bt) { bt = t; best = s; }
    return best;
  };

  const WARMUP = 50;
  const shortObs: Obs[] = [];
  const longObs:  Obs[] = [];

  for (let i = WARMUP; i < bars1h.length - 8; i++) {
    const bar = bars1h[i];
    if (bar.ts < FROM) continue;
    const s2 = getCiRegime(ci1h[i], adx1h[i]);
    if (!s2) continue;

    const rz     = getRsiZone(rsi1h, i);
    const s1     = getS1(bar.ts, symImpMap);
    const s1Btc  = getS1(bar.ts, btcImpMap);
    const ret4   = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ret8   = (bars1h[Math.min(i + 8, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ts     = bar.ts;

    const keys = [
      `${s1}+${s2}+${rz}`,
      `${s1}+${rz}`,
      `${s2}+${rz}`,
      `${s1}+${s2}`,
    ];
    for (const k of keys) {
      shortObs.push({ label: k, ret4: -ret4, ret8: -ret8, ts });
      longObs.push({ label: k, ret4,         ret8,         ts });
    }
    void s1Btc; // usado para label context, igual que original
  }

  const shortResults = analyzeIC(shortObs).filter(r => r.ic4h > 0 && r.icir >= 0.4).slice(0, 15);
  const longResults  = analyzeIC(longObs).filter(r => r.ic4h > 0 && r.icir >= 0.4).slice(0, 8);

  const varName = sym.replace('1000', '').replace('USDT', '') + '_IC_TABLE';
  const years   = ((TO - FROM) / (365 * 86_400_000)).toFixed(1);

  console.log('\n' + '═'.repeat(70));
  console.log(`// ─── ${sym} — validado ${startStr} → hoy (${years} años) ─────────────────`);
  console.log(`const ${varName}: IcLookupEntry[] = [`);

  let emitted = 0;

  const shortBear = shortResults.filter(r => r.key.startsWith('BEAR'));
  const shortNeu  = shortResults.filter(r => r.key.startsWith('NEUTRAL'));
  if (shortBear.length > 0) {
    console.log('  // ── SHORT (S1=BEAR) ──────────────────────────────────────────────────');
    for (const r of shortBear.slice(0, 7)) { console.log(buildEntry(r, 'SHORT')); emitted++; }
  }
  if (shortNeu.length > 0) {
    console.log('  // ── SHORT (S1=NEUTRAL, RSI OB) ─────────────────────────────────────');
    for (const r of shortNeu.slice(0, 3)) { console.log(buildEntry(r, 'SHORT')); emitted++; }
  }

  const longBull = longResults.filter(r => r.key.startsWith('BULL'));
  if (longBull.length > 0) {
    console.log('  // ── LONG (S1=BULL) ───────────────────────────────────────────────────');
    for (const r of longBull.slice(0, 5)) { console.log(buildEntry(r, 'LONG')); emitted++; }
  }

  console.log('];');
  console.log(`// → IC_TABLES: ${sym}: ${varName},`);

  if (emitted === 0) {
    console.log(`⚠️  ${sym}: sin entradas con IC ≥ 0.08 e ICIR ≥ 0.4`);
  } else {
    console.log(`// ✅ ${emitted} entradas — ${bars1h.filter(b => b.ts >= FROM).length} barras 1h analizadas`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(70));
  console.log(' H42 — IC Tables batch: 20 símbolos nuevos');
  console.log(' Output listo para copiar en ic-matrix.config.ts');
  console.log('═'.repeat(70));

  // BTC 4h — cargado una sola vez, compartido entre todos los símbolos
  process.stdout.write('  Fetching BTCUSDT 4h (compartido)... ');
  const barsBtc = await fetchCandles('BTCUSDT', '4h', new Date('2020-01-01').getTime() - CTX_MS, Date.now(), false);
  console.log(`${barsBtc.length} velas\n`);

  const btcImpArr = calcImpulseArray(barsBtc.map(b => b.c));
  const btcImpMap = new Map<number, string>();
  barsBtc.forEach((b, i) => btcImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, btcImpArr[i]));

  for (const sym of SYMBOLS_BATCH) {
    process.stdout.write(`  Procesando ${sym}...\n`);
    await processSymbol(sym, btcImpMap);
  }

  console.log('\n' + '═'.repeat(70));
  console.log(' FIN H42 — copiar cada bloque en ic-matrix.config.ts');
  console.log(' Luego agregar cada símbolo en matrix-params.json');
  console.log('═'.repeat(70));
}

main().catch(console.error);
