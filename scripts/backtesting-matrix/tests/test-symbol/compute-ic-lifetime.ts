/**
 * tests/test-symbol/compute-ic-lifetime.ts
 *
 * Calcula estadísticas IC lifetime para un símbolo candidato.
 * Output: entradas TypeScript listas para pegar en ic-matrix.config.ts.
 *
 * USO:
 *   SYMBOL=FETUSDT ts-node --transpile-only tests/test-symbol/compute-ic-lifetime.ts
 *
 * Usa el fetcher del framework → datos quedan en cache (.cache/) para reuso.
 * Primera vez descarga; subsiguientes: instantáneo.
 *
 * Fechas de inicio por símbolo (Binance Futures):
 *   FETUSDT   2021-06-01
 *   AAVEUSDT  2020-10-01
 *   CRVUSDT   2020-08-01
 *   (otros)   ajustar START_BY_SYMBOL abajo
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray, calcAtr } from '../../framework/indicators/index';

// ─── Config ──────────────────────────────────────────────────────────────────

const START_BY_SYMBOL: Record<string, string> = {
  FETUSDT:  '2021-06-01',
  AAVEUSDT: '2020-10-01',
  CRVUSDT:  '2020-08-01',
  LTCUSDT:  '2020-01-01',
  ADAUSDT:  '2020-01-01',
};

const DEFAULT_START = '2021-01-01';
const CTX_MS = 90 * 86_400_000; // 90 días de warmup antes del FROM
const MIN_N  = 30;
const MIN_IC = 0.08;

// ─── Clasificadores (replica exacta de ic-matrix.service.ts) ─────────────────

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
    if (dx.length < p) { /* warmup */ }
    else if (dx.length === p) adx[i] = dx.reduce((a, b) => a + b, 0) / p;
    else adx[i] = (adx[i-1] * (p-1) + d) / p;
  }
  return adx;
}

// ─── IC analysis ─────────────────────────────────────────────────────────────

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
    const rets = rows.map(r => r.ret4);
    const pos = rets.filter(r => r > 0.3);
    const neg = rets.filter(r => r < -0.3);
    const dirRate = pos.length / rets.length;
    const ic4h = (dirRate - 0.5) * 2;
    if (Math.abs(ic4h) < MIN_IC) continue;

    const magWin  = pos.length ? pos.reduce((s, v) => s + v, 0) / pos.length : 0;
    const magLoss = neg.length ? Math.abs(neg.reduce((s, v) => s + v, 0) / neg.length) : 0;

    // ICIR — estabilidad mensual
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

// ─── IC table entry builder ───────────────────────────────────────────────────

function buildEntry(r: ReturnType<typeof analyzeIC>[0], direction: 'SHORT' | 'LONG'): string {
  const sl = +(r.magLoss * 1.2).toFixed(1);
  const tp = +(r.magWin  * 0.8).toFixed(1);
  const slClamped = Math.max(1.0, Math.min(4.0, sl));
  const tpClamped = Math.max(0.5, Math.min(3.0, tp));
  const kelly = Math.max(0.3, Math.min(1.0, +(r.dirRate - (1 - r.dirRate) / (r.magWin / Math.max(r.magLoss, 0.01))).toFixed(2)));
  const lev = direction === 'LONG' ? 7 : 10;
  return [
    `  {`,
    `    key: '${r.key}',`,
    `    direction: '${direction}',`,
    `    ic4h: ${r.ic4h.toFixed(3)},`,
    `    icir: ${r.icir.toFixed(2)},`,
    `    n: ${r.n},`,
    `    magWin: ${r.magWin.toFixed(2)},`,
    `    magLoss: ${r.magLoss.toFixed(2)},`,
    `    sl_pct: ${slClamped},`,
    `    tp_pct: ${tpClamped},`,
    `    kelly_fraction: ${kelly},`,
    `    leverage: ${lev},`,
    `    entryMechanism: 'FAILURE_SWING',`,
    `  },`,
  ].join('\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const sym = (process.env['SYMBOL'] ?? '').toUpperCase();
  if (!sym) { console.error('Falta SYMBOL env var. Ejemplo: SYMBOL=FETUSDT ts-node ...'); process.exit(1); }

  const startStr = START_BY_SYMBOL[sym] ?? DEFAULT_START;
  const FROM = new Date(startStr).getTime();
  const TO   = Date.now();

  console.log(`\nIC Lifetime — ${sym}  (${startStr} → hoy)`);
  console.log(`Usando framework fetcher — cache automático\n`);

  process.stdout.write(`  Fetching ${sym} 1h... `);
  const bars1h = await fetchCandles(sym, '1h', FROM - CTX_MS, TO, false);
  console.log(`${bars1h.length} velas`);

  process.stdout.write(`  Fetching ${sym} 4h... `);
  const bars4h = await fetchCandles(sym, '4h', FROM - CTX_MS, TO, false);
  console.log(`${bars4h.length} velas`);

  process.stdout.write(`  Fetching BTCUSDT 4h... `);
  const barsBtc4h = await fetchCandles('BTCUSDT', '4h', FROM - CTX_MS, TO, false);
  console.log(`${barsBtc4h.length} velas`);

  // Indicadores 1h
  const c1h  = bars1h.map(b => b.c);
  const h1h  = bars1h.map(b => b.h);
  const l1h  = bars1h.map(b => b.l);
  const rsi1h = calcWilderRsi(c1h);
  const ci1h  = calcCi(h1h, l1h, c1h);
  const adx1h = calcAdx(h1h, l1h, c1h);

  // S1 símbolo — calculado sobre 4h (igual que el motor), lookup para cada barra 1h
  const c4hSym   = bars4h.map(b => b.c);
  const s1SymArr = calcImpulseArray(c4hSym);
  const symImpMap = new Map<number, string>();
  bars4h.forEach((b, i) => symImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1SymArr[i]));

  // S1 BTC 4h — lookup por ts
  const c4hBtc   = barsBtc4h.map(b => b.c);
  const s1BtcArr = calcImpulseArray(c4hBtc);
  const btcImpMap = new Map<number, string>();
  barsBtc4h.forEach((b, i) => btcImpMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1BtcArr[i]));

  const getS1 = (ts: number, map: Map<number, string>): string => {
    const slot = Math.floor(ts / 14_400_000) * 14_400_000;
    let best = 'NEUTRAL', bt = -Infinity;
    for (const [t, s] of map) if (t <= slot && t > bt) { bt = t; best = s; }
    return best;
  };

  // Recolectar observaciones
  console.log('\n  Procesando observaciones...');
  const WARMUP = 50;
  const HORIZONS = [4, 8]; // horas forward
  const shortObs: Obs[] = [];
  const longObs:  Obs[] = [];

  for (let i = WARMUP; i < bars1h.length - HORIZONS[HORIZONS.length - 1]; i++) {
    const bar = bars1h[i];
    if (bar.ts < FROM) continue;

    const ci  = ci1h[i];
    const adx = adx1h[i];
    const s2  = getCiRegime(ci, adx);
    if (!s2) continue;

    const rz   = getRsiZone(rsi1h, i);
    const s1    = getS1(bar.ts, symImpMap);
    const s1Btc = getS1(bar.ts, btcImpMap);

    const ret4 = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ret8 = (bars1h[Math.min(i + 8, bars1h.length - 1)].c - bar.c) / bar.c * 100;
    const ts   = bar.ts;

    const keys = [
      `${s1}+${s2}+${rz}`,
      `${s1}+${rz}`,
      `${s2}+${rz}`,
      `${s1}+${s2}`,
    ];

    // SHORT: ret negativo = win
    const shortRet4 = -ret4;
    const shortRet8 = -ret8;
    for (const k of keys) {
      shortObs.push({ label: k, ret4: shortRet4, ret8: shortRet8, ts });
    }
    // LONG: ret positivo = win
    for (const k of keys) {
      longObs.push({ label: k, ret4, ret8, ts });
    }
  }

  console.log(`  Observaciones: ${bars1h.filter(b => b.ts >= FROM).length} barras 1h\n`);

  // Analizar IC
  const shortResults = analyzeIC(shortObs)
    .filter(r => r.ic4h > 0 && r.icir >= 0.4) // SHORT: queremos IC positivo (bajada = win)
    .slice(0, 15);
  const longResults = analyzeIC(longObs)
    .filter(r => r.ic4h > 0 && r.icir >= 0.4) // LONG: IC positivo (subida = win)
    .slice(0, 8);

  // ── Output ────────────────────────────────────────────────────────────────────
  const varName = sym.replace('1000', '').replace('USDT', '') + '_IC_TABLE';
  const years = ((TO - FROM) / (365 * 86_400_000)).toFixed(1);

  console.log('═'.repeat(70));
  console.log(` RESULTADO — ${sym} — IC Table lista para ic-matrix.config.ts`);
  console.log(` Período: ${startStr} → hoy (${years} años)  |  N obs: ${shortObs.length / 4}`);
  console.log('═'.repeat(70));
  console.log();
  console.log(`// ─── ${sym} — validado ${startStr} → hoy (${years} años) ─────────────────`);
  console.log();
  console.log(`const ${varName}: IcLookupEntry[] = [`);

  let emitted = 0;

  // SHORT entries (BEAR/NEUTRAL context con IC direccional SHORT)
  const shortBear = shortResults.filter(r => r.key.startsWith('BEAR'));
  const shortNeu  = shortResults.filter(r => r.key.startsWith('NEUTRAL'));
  if (shortBear.length > 0) {
    console.log('  // ── SHORT (S1=BEAR) ──────────────────────────────────────────────────');
    for (const r of shortBear.slice(0, 7)) {
      console.log(buildEntry(r, 'SHORT'));
      emitted++;
    }
  }
  if (shortNeu.length > 0) {
    console.log('  // ── SHORT (S1=NEUTRAL, RSI OB) ─────────────────────────────────────');
    for (const r of shortNeu.slice(0, 3)) {
      console.log(buildEntry(r, 'SHORT'));
      emitted++;
    }
  }

  // LONG entries
  const longBull = longResults.filter(r => r.key.startsWith('BULL'));
  if (longBull.length > 0) {
    console.log('  // ── LONG (S1=BULL) ───────────────────────────────────────────────────');
    for (const r of longBull.slice(0, 5)) {
      console.log(buildEntry(r, 'LONG'));
      emitted++;
    }
  }

  console.log('];');
  console.log();
  console.log(`// Agregar en IC_TABLES: ${sym}: ${varName},`);
  console.log();

  if (emitted === 0) {
    console.log('⚠️  Sin entradas con IC ≥ 0.08 e ICIR ≥ 0.4 — revisar datos o relajar filtros.');
  } else {
    console.log(`✅  ${emitted} entradas generadas. Copiar el bloque de arriba en ic-matrix.config.ts.`);
  }

  // Stats resumen para referencia
  console.log('\n── Top señales SHORT (referencia) ─────────────────────────────────────');
  console.log('  Key                                | N    | IC4h  | ICIR | Dir%  | +mov  | -mov');
  for (const r of shortResults.slice(0, 8)) {
    console.log(`  ${r.key.padEnd(35)}| ${String(r.n).padStart(4)} | ${r.ic4h.toFixed(3).padStart(5)} | ${r.icir.toFixed(2).padStart(4)} | ${(r.dirRate*100).toFixed(0).padStart(4)}% | +${r.magWin.toFixed(2)}% | -${r.magLoss.toFixed(2)}%`);
  }
}

main().catch(console.error);
