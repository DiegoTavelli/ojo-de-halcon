/**
 * h169 — Feature importance analysis sobre dataset h168
 *
 * MÉTODOS:
 *   1. Point-biserial correlation  — relación lineal variable → outcome
 *   2. Kruskal-Wallis test         — ¿la distribución de X difiere entre ganadores y perdedores?
 *   3. WoE / IV por brackets       — monotonic bucketing manual (10 deciles igual-frecuencia)
 *
 * ANTI-OVERFITTING:
 *   - Bonferroni: con 30 variables, umbral de significancia p < 0.05/30 = 0.00167
 *   - Solo variables con |r| > 0.02 Y p < 0.00167 se consideran con señal real
 *   - WoE solo se calcula para las variables que pasaron el screening
 *
 * SEPARACIÓN SHORT/LONG:
 *   El análisis se corre por separado para SHORT y LONG ya que son mercados
 *   estructuralmente distintos (SHORT: momentum bajista / LONG: mean reversion)
 */

import * as fs   from 'fs';
import * as path from 'path';

const CSV_FILE = path.join(__dirname, '../../../motor/data/h168-dataset.csv');

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Trade {
  symbol:          string;
  dir:             'SHORT' | 'LONG';
  mechanism:       string;
  anchor_fired:    number;
  // 4h
  s1_4h:           string;
  rsi_4h:          number;
  ema_dist_pct:    number;
  ema_slope:       number;
  macd_hist:       number;
  macd_hist_slope: number;
  atr_4h:          number;
  consec_4h:       number;
  regime_score:    number;
  // 1h
  s1_1h:           string;
  rsi_1h:          number;
  ci:              number;
  adx:             number;
  rsi_shape_1h:    string;
  last_peak_rsi_1h: number;
  prev_peak_rsi_1h: number;
  rpr20:           number;
  rsi_div:         number;
  // 15m
  m1_rsi:          number;
  lupa_score:      number;
  peak_count:      number;
  h_in_window:     number;
  ob_dist_pct:     number;
  cima_slope_ok:   number;
  effective_drop:  number;
  // macro
  s1_daily:        string;
  fng:             number;
  // outcome
  outcome:         string;
  time_1m:         number;
  win:             number; // 1 = TP/LOCK, 0 = SL
}

// ─── Variables numéricas para análisis ────────────────────────────────────────

const NUMERIC_VARS = [
  'rsi_4h', 'ema_dist_pct', 'ema_slope', 'macd_hist', 'macd_hist_slope',
  'atr_4h', 'consec_4h', 'regime_score',
  'rsi_1h', 'ci', 'adx', 'last_peak_rsi_1h', 'prev_peak_rsi_1h', 'rpr20', 'rsi_div',
  'm1_rsi', 'lupa_score', 'peak_count', 'h_in_window', 'ob_dist_pct', 'effective_drop',
  'fng', 'time_1m',
] as const;

const CATEGORICAL_VARS = ['s1_4h', 's1_1h', 's1_daily', 'mechanism', 'rsi_shape_1h'] as const;

// ─── Parser CSV ───────────────────────────────────────────────────────────────

function parseCsv(filePath: string): Trade[] {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines   = content.split('\n').filter(l => l.trim());
  const headers = lines[0].split(',');

  const trades: Trade[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    if (cols.length < headers.length - 1) continue;

    const r: Record<string, string> = {};
    headers.forEach((h, idx) => { r[h] = cols[idx] ?? ''; });

    const outcome = r['outcome'] ?? '';
    if (!outcome || outcome === 'OPEN') continue;

    const num = (k: string) => { const v = parseFloat(r[k]); return isNaN(v) ? NaN : v; };

    trades.push({
      symbol:           r['symbol'],
      dir:              r['dir'] as 'SHORT' | 'LONG',
      mechanism:        r['mechanism'],
      anchor_fired:     num('anchor_fired'),
      s1_4h:            r['s1_4h'],
      rsi_4h:           num('rsi_4h'),
      ema_dist_pct:     num('ema_dist_pct'),
      ema_slope:        num('ema_slope'),
      macd_hist:        num('macd_hist'),
      macd_hist_slope:  num('macd_hist_slope'),
      atr_4h:           num('atr_4h'),
      consec_4h:        num('consec_4h'),
      regime_score:     num('regime_score'),
      s1_1h:            r['s1_1h'],
      rsi_1h:           num('rsi_1h'),
      ci:               num('ci'),
      adx:              num('adx'),
      rsi_shape_1h:     r['rsi_shape_1h'],
      last_peak_rsi_1h: num('last_peak_rsi_1h'),
      prev_peak_rsi_1h: num('prev_peak_rsi_1h'),
      rpr20:            num('rpr20'),
      rsi_div:          num('rsi_div'),
      m1_rsi:           num('m1_rsi'),
      lupa_score:       num('lupa_score'),
      peak_count:       num('peak_count'),
      h_in_window:      num('h_in_window'),
      ob_dist_pct:      num('ob_dist_pct'),
      cima_slope_ok:    num('cima_slope_ok'),
      effective_drop:   num('effective_drop'),
      s1_daily:         r['s1_daily'],
      fng:              num('fng'),
      outcome,
      time_1m:          num('time_1m'),
      win:              (outcome === 'TP' || outcome === 'LOCK') ? 1 : 0,
    });
  }
  return trades;
}

// ─── Estadística ──────────────────────────────────────────────────────────────

function mean(arr: number[]): number {
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function std(arr: number[], m?: number): number {
  const mu = m ?? mean(arr);
  return Math.sqrt(arr.reduce((a, b) => a + (b - mu) ** 2, 0) / arr.length);
}

/** Point-biserial correlation entre variable continua X y outcome binario Y (0/1) */
function pointBiserial(x: number[], y: number[]): { r: number; p: number } {
  const valid: [number, number][] = x.map((v, i) => [v, y[i]]).filter(([v]) => !isNaN(v));
  if (valid.length < 10) return { r: 0, p: 1 };

  const xArr  = valid.map(([v]) => v);
  const yArr  = valid.map(([, w]) => w);
  const n     = xArr.length;
  const n1    = yArr.filter(v => v === 1).length;
  const n0    = n - n1;
  if (n1 === 0 || n0 === 0) return { r: 0, p: 1 };

  const m1 = mean(xArr.filter((_, i) => yArr[i] === 1));
  const m0 = mean(xArr.filter((_, i) => yArr[i] === 0));
  const s  = std(xArr);
  if (s === 0) return { r: 0, p: 1 };

  const r = ((m1 - m0) / s) * Math.sqrt((n1 * n0) / (n * n));
  // t-statistic para p-value aproximado
  const t = r * Math.sqrt((n - 2) / (1 - r * r));
  // Aproximación normal para n grande (n > 200): p ≈ 2 * (1 - Φ(|t|))
  const p = 2 * (1 - normalCdf(Math.abs(t)));
  return { r, p };
}

/** CDF normal estándar — aproximación de Hart (1968), error < 1e-7 */
function normalCdf(z: number): number {
  if (z < 0) return 1 - normalCdf(-z);
  const t = 1 / (1 + 0.2316419 * z);
  const d = 0.3989422820 * Math.exp(-0.5 * z * z);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.7814780 + t * (-1.8212560 + t * 1.3302745))));
  return 1 - p;
}

/** Kruskal-Wallis test (2 grupos: win vs loss) — usa aproximación chi-square */
function kruskalWallis(x: number[], y: number[]): { H: number; p: number } {
  const valid: [number, number][] = x.map((v, i) => [v, y[i]]).filter(([v]) => !isNaN(v));
  if (valid.length < 10) return { H: 0, p: 1 };

  const n = valid.length;
  // Ranks
  const sorted = [...valid].sort((a, b) => a[0] - b[0]);
  const ranks  = new Array(n).fill(0);
  // Asignar ranks con tie-handling
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n - 1 && sorted[j][0] === sorted[j + 1][0]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = avgRank;
    i = j + 1;
  }

  // Mapear ranks de vuelta a grupos
  const rankByGroup: number[][] = [[], []];
  for (let k = 0; k < n; k++) {
    rankByGroup[sorted[k][1]][k] = ranks[k]; // acumulamos por group
  }

  // Reorganizar: rankByGroup[g] = array de ranks del grupo g
  const r0: number[] = [], r1: number[] = [];
  for (let k = 0; k < n; k++) {
    if (sorted[k][1] === 1) r1.push(ranks[k]);
    else                    r0.push(ranks[k]);
  }

  const n0 = r0.length, n1 = r1.length;
  if (n0 === 0 || n1 === 0) return { H: 0, p: 1 };

  const R0 = r0.reduce((a, b) => a + b, 0);
  const R1 = r1.reduce((a, b) => a + b, 0);

  const H = (12 / (n * (n + 1))) * (R0 * R0 / n0 + R1 * R1 / n1) - 3 * (n + 1);
  // H sigue chi-square con df=1 para 2 grupos
  const p = 1 - chi2Cdf(Math.abs(H), 1);
  return { H, p };
}

/** Chi-square CDF (df=1) — usando regularized incomplete gamma */
function chi2Cdf(x: number, df: number): number {
  if (x <= 0) return 0;
  return regularizedGamma(df / 2, x / 2);
}

/** Regularized incomplete gamma P(a, x) — serie de Taylor */
function regularizedGamma(a: number, x: number): number {
  if (x < 0) return 0;
  if (x === 0) return 0;
  let sum = 1 / a, term = 1 / a;
  for (let n = 1; n < 200; n++) {
    term *= x / (a + n);
    sum += term;
    if (Math.abs(term) < 1e-10) break;
  }
  return Math.min(1, sum * Math.exp(-x + a * Math.log(x) - lgamma(a)));
}

function lgamma(x: number): number {
  // Stirling approximation
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091,
             -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) { y++; ser += c[j] / y; }
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

/** IV/WoE usando 10 deciles de igual frecuencia */
function calcIV(x: number[], y: number[]): { iv: number; bins: Array<{ range: string; wr: number; n: number; woe: number }> } {
  const valid: [number, number][] = x.map((v, i) => [v, y[i]]).filter(([v]) => !isNaN(v));
  if (valid.length < 50) return { iv: 0, bins: [] };

  const sorted = [...valid].sort((a, b) => a[0] - b[0]);
  const nBins  = 10;
  const binSize = Math.ceil(sorted.length / nBins);
  const totalWin  = valid.filter(([, w]) => w === 1).length;
  const totalLoss = valid.filter(([, w]) => w === 0).length;
  if (totalWin === 0 || totalLoss === 0) return { iv: 0, bins: [] };

  let iv = 0;
  const bins: Array<{ range: string; wr: number; n: number; woe: number }> = [];

  for (let b = 0; b < nBins; b++) {
    const slice = sorted.slice(b * binSize, (b + 1) * binSize);
    if (slice.length === 0) continue;
    const wins  = slice.filter(([, w]) => w === 1).length;
    const loss  = slice.length - wins;
    const lo    = slice[0][0];
    const hi    = slice[slice.length - 1][0];
    const wr    = wins / slice.length;

    const pWin  = (wins + 0.5) / totalWin;    // suavizado Laplace
    const pLoss = (loss + 0.5) / totalLoss;
    const woe   = Math.log(pWin / pLoss);
    iv += (pWin - pLoss) * woe;

    bins.push({ range: `${lo.toFixed(2)}–${hi.toFixed(2)}`, wr, n: slice.length, woe });
  }

  return { iv, bins };
}

/** WR por categoría para variables categóricas */
function catAnalysis(x: string[], y: number[]): Array<{ cat: string; wr: number; n: number; delta: number }> {
  const groups = new Map<string, { win: number; n: number }>();
  const baseWin = y.filter(v => v === 1).length / y.length;

  x.forEach((cat, i) => {
    if (!cat) return;
    if (!groups.has(cat)) groups.set(cat, { win: 0, n: 0 });
    const g = groups.get(cat)!;
    g.n++;
    if (y[i] === 1) g.win++;
  });

  return Array.from(groups.entries())
    .map(([cat, { win, n }]) => ({ cat, wr: win / n, n, delta: (win / n) - baseWin }))
    .sort((a, b) => b.delta - a.delta);
}

// ─── Formato output ───────────────────────────────────────────────────────────

function pStr(p: number): string {
  if (p < 0.0001) return '<.0001 ***';
  if (p < 0.001)  return `${p.toFixed(4)} **`;
  if (p < 0.0167) return `${p.toFixed(4)} *`;   // Bonferroni 0.05/30
  return `${p.toFixed(4)}`;
}

function bar(v: number, scale = 40): string {
  const n = Math.round(Math.abs(v) * scale);
  const ch = v >= 0 ? '█' : '░';
  return ch.repeat(Math.min(n, scale));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function analyzeGroup(trades: Trade[], label: string): void {
  const n    = trades.length;
  const base = trades.filter(t => t.win === 1).length / n;

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` ${label}  —  N=${n}  baseline WR=${(base * 100).toFixed(1)}%`);
  console.log('═'.repeat(70));

  // ── 1. Screening: correlación + Kruskal-Wallis ──────────────────────────────
  console.log('\n── SCREENING — Point-biserial r + Kruskal-Wallis (Bonferroni p<0.00167) ──');
  console.log(`${'Variable'.padEnd(22)} ${'r'.padStart(7)} ${'|r|'.padStart(5)}  ${'p-value'.padEnd(12)} ${'H (KW)'.padStart(8)}  ${'p-KW'.padEnd(12)} Visual`);
  console.log('─'.repeat(100));

  const results: Array<{ name: string; r: number; absR: number; p: number; H: number; pKW: number }> = [];

  for (const varName of NUMERIC_VARS) {
    const xArr = trades.map(t => (t as any)[varName] as number);
    const yArr = trades.map(t => t.win);
    const { r, p }   = pointBiserial(xArr, yArr);
    const { H, p: pKW } = kruskalWallis(xArr, yArr);
    results.push({ name: varName, r, absR: Math.abs(r), p, H, pKW });
  }

  results.sort((a, b) => b.absR - a.absR);

  const ALPHA_BONF = 0.05 / NUMERIC_VARS.length;
  for (const res of results) {
    const sig = res.p < ALPHA_BONF ? ' ◄' : '';
    console.log(
      `${res.name.padEnd(22)} ${res.r >= 0 ? '+' : ''}${res.r.toFixed(4).padStart(6)}  ${res.absR.toFixed(4).padStart(5)}  ${pStr(res.p).padEnd(12)} ${res.H.toFixed(2).padStart(8)}  ${pStr(res.pKW).padEnd(12)} ${bar(res.r, 30)}${sig}`
    );
  }

  // ── 2. IV/WoE para las top variables que pasaron Bonferroni ────────────────
  const topVars = results.filter(r => r.p < ALPHA_BONF && r.absR > 0.01).slice(0, 10);

  if (topVars.length === 0) {
    console.log('\n⚠ Ninguna variable pasó el filtro Bonferroni.');
    return;
  }

  console.log(`\n── IV / WoE por deciles (variables con p < ${ALPHA_BONF.toFixed(5)}) ──`);

  for (const { name } of topVars) {
    const xArr = trades.map(t => (t as any)[name] as number);
    const yArr = trades.map(t => t.win);
    const { iv, bins } = calcIV(xArr, yArr);

    console.log(`\n  ${name}  IV=${iv.toFixed(4)} ${iv > 0.3 ? '★★★' : iv > 0.1 ? '★★' : iv > 0.02 ? '★' : '—'}`);
    console.log(`  ${'Rango'.padEnd(22)} ${'WR'.padStart(6)}  ${'N'.padStart(5)}  ${'WoE'.padStart(7)}  Bar`);
    for (const bin of bins) {
      console.log(
        `  ${bin.range.padEnd(22)} ${(bin.wr * 100).toFixed(1).padStart(5)}%  ${String(bin.n).padStart(5)}  ${bin.woe >= 0 ? '+' : ''}${bin.woe.toFixed(3).padStart(6)}  ${bar(bin.woe, 20)}`
      );
    }
  }

  // ── 3. Variables categóricas ─────────────────────────────────────────────────
  console.log('\n── CATEGÓRICAS ─────────────────────────────────────────────────────────');
  for (const varName of CATEGORICAL_VARS) {
    const xArr = trades.map(t => (t as any)[varName] as string);
    const yArr = trades.map(t => t.win);
    const rows = catAnalysis(xArr, yArr).filter(r => r.n >= 20);
    console.log(`\n  ${varName} (baseline ${(base * 100).toFixed(1)}%)`);
    for (const row of rows) {
      const sign = row.delta >= 0 ? '+' : '';
      console.log(`    ${row.cat.padEnd(18)} ${(row.wr * 100).toFixed(1).padStart(5)}%  N=${String(row.n).padStart(5)}  Δ=${sign}${(row.delta * 100).toFixed(1)}pp  ${bar(row.delta, 25)}`);
    }
  }
}

function main(): void {
  console.log('h169 — Feature importance analysis');
  console.log(`  Cargando ${CSV_FILE}...`);

  const all = parseCsv(CSV_FILE);
  console.log(`  Trades cargados: ${all.length}`);

  const shorts = all.filter(t => t.dir === 'SHORT');
  const longs  = all.filter(t => t.dir === 'LONG');

  analyzeGroup(shorts, 'SHORT');
  analyzeGroup(longs,  'LONG');

  // ── Resumen ejecutivo ────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(70)}`);
  console.log(' RESUMEN — Variables con señal real (Bonferroni)');
  console.log('═'.repeat(70));
  console.log('  SHORT y LONG por separado arriba. Buscar:');
  console.log('  ★★★ IV > 0.3  → variable fuerte (candidata a gate)');
  console.log('  ★★  IV > 0.1  → variable útil (combinar con otra)');
  console.log('  ★   IV > 0.02 → señal débil (contexto, no gate)');
  console.log('  ◄   p < Bonferroni → estadísticamente no es ruido');
}

main();
