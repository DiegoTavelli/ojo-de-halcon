/**
 * backtest-mood-score.ts — Valida si el Market Mood Score predice pérdidas en Colibrí.
 *
 * Cruza trades históricos (pressure-data) con dos fuentes de contexto:
 *   - Fear & Greed Index diario (alternative.me)  → componente macro
 *   - BTC Trend Score 4h (klines Binance)         → componente intradiario
 *
 * Calcula Mood Total = FearGreed_score + BTC_Trend_score
 * y analiza si los trades en días de Mood alto/bajo tienen peor WR.
 *
 * Responde las preguntas del doc arquitectura/market-mood-colibri.md:
 *   1. ¿El F&G tiene correlación con el WR de SHORTs?
 *   2. ¿El BTC Trend Score 4h predice pérdidas mejor que el RSI 1h?
 *   3. ¿Cuántos días habrían sido "pausados"?
 *   4. ¿El Mood combinado supera a cada componente por separado?
 *
 * Uso:
 *   npx tsx backtest-mood-score.ts
 *   npx tsx backtest-mood-score.ts --symbol=SOLUSDT
 *   npx tsx backtest-mood-score.ts --threshold=3
 *   npx tsx backtest-mood-score.ts --symbol=AVAXUSDT --threshold=2
 */

import * as fs   from 'fs';
import * as https from 'https';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI    = 'https://fapi.binance.com';
const BASE_FNG     = 'https://api.alternative.me';
const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const ALL_SYMBOLS  = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=')];
  }),
);

const SYMBOL_ARG = args.symbol?.toUpperCase() ?? 'ALL';
const THRESHOLD  = parseFloat(args.threshold ?? '2');
const SYMBOLS    = SYMBOL_ARG === 'ALL' ? ALL_SYMBOLS : [SYMBOL_ARG];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface FearGreedEntry {
  date:           string; // YYYY-MM-DD
  value:          number; // 0-100
  classification: string;
}

interface BtcTrend4h {
  slope:      number; // % change sobre últimas 4 velas 4h cerradas (=16h)
  streak:     number; // signed: + bull, - bear (velas consecutivas al final)
  trendScore: number; // -3 .. +3
}

interface MoodSnapshot {
  date:          string;
  fearGreed:     number;
  fgClass:       string;
  fgScore:       number; // -2 .. +2
  btcSlope:      number;
  btcStreak:     number;
  btcTrendScore: number; // -3 .. +3
  moodTotal:     number; // fgScore + btcTrendScore
  bias:          'BULL_STRONG' | 'BULL' | 'NEUTRAL' | 'BEAR' | 'BEAR_STRONG';
}

interface RawTrade {
  symbol:     string;
  direction:  'SHORT' | 'LONG';
  entryPrice: number;
  openTs:     string;
  candles:    Array<{ price: number; exitScore?: number }>;
}

interface SimResult {
  pnlPct: number;
}

interface TradeMood extends RawTrade, SimResult {
  pnlUsd:  number;
  mood:    MoodSnapshot | null;
  blocked: boolean;
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

function fetchJSON<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    https
      .get(url, res => {
        let raw = '';
        res.on('data', (d: Buffer) => (raw += d.toString()));
        res.on('end', () => {
          try { resolve(JSON.parse(raw) as T); }
          catch (e) { reject(new Error(`JSON parse error [${url}]: ${String(e)}`)); }
        });
      })
      .on('error', e => reject(new Error(`HTTP error [${url}]: ${e.message}`)));
  });
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// ─── Fear & Greed ─────────────────────────────────────────────────────────────

interface FngApiResponse {
  data: Array<{ value: string; value_classification: string; timestamp: string }>;
}

async function fetchFearGreed(days = 730): Promise<Map<string, FearGreedEntry>> {
  const url  = `${BASE_FNG}/fng/?limit=${days}&format=json`;
  const resp = await fetchJSON<FngApiResponse>(url);
  const map  = new Map<string, FearGreedEntry>();
  for (const d of resp.data) {
    const date = new Date(parseInt(d.timestamp) * 1000).toISOString().slice(0, 10);
    map.set(date, { date, value: parseInt(d.value), classification: d.value_classification });
  }
  return map;
}

function fearGreedScore(value: number): number {
  if (value < 25) return -2;
  if (value < 45) return -1;
  if (value < 55) return  0;
  if (value < 75) return  1;
  return 2;
}

// ─── BTC Trend Score 4h ───────────────────────────────────────────────────────

type KlineRow = [number, string, string, string, string, string, number, ...unknown[]];

async function fetchBtcTrend4h(timestampMs: number): Promise<BtcTrend4h | null> {
  try {
    const url  = `${BASE_FAPI}/fapi/v1/klines?symbol=BTCUSDT&interval=4h&endTime=${timestampMs}&limit=16`;
    const rows = await fetchJSON<KlineRow[]>(url);

    // Solo velas cerradas antes del timestamp (closeTime < timestampMs)
    const closed = rows.filter(r => r[6] < timestampMs);
    if (closed.length < 8) return null;

    const closes = closed.map(r => parseFloat(r[4]));
    const opens  = closed.map(r => parseFloat(r[1]));

    // Slope: cambio % entre primera y última de las últimas 4 velas cerradas (≈16h)
    const tail  = closes.slice(-4);
    const slope = (tail[tail.length - 1] - tail[0]) / tail[0] * 100;

    // Streak: velas consecutivas en la misma dirección al final (signed)
    const dirs    = closed.map((_, i) => closes[i] >= opens[i] ? 1 : -1);
    const lastDir = dirs[dirs.length - 1];
    let streak = 0;
    for (let i = dirs.length - 1; i >= 0; i--) {
      if (dirs[i] === lastDir) streak++;
      else break;
    }
    const signedStreak = streak * lastDir; // + bull, - bear

    // Slope score (-2..+2)
    let slopeScore = 0;
    if      (slope >  1.5) slopeScore =  2;
    else if (slope >  0.5) slopeScore =  1;
    else if (slope < -1.5) slopeScore = -2;
    else if (slope < -0.5) slopeScore = -1;

    // Streak bonus (±1 si ≥3 velas consecutivas)
    const streakBonus = Math.abs(signedStreak) >= 3
      ? (signedStreak > 0 ? 1 : -1)
      : 0;

    return { slope, streak: signedStreak, trendScore: slopeScore + streakBonus };
  } catch {
    return null;
  }
}

function moodBias(total: number): MoodSnapshot['bias'] {
  if (total >=  3) return 'BULL_STRONG';
  if (total >=  1) return 'BULL';
  if (total <= -3) return 'BEAR_STRONG';
  if (total <= -1) return 'BEAR';
  return 'NEUTRAL';
}

function buildMoodSnapshot(
  date: string,
  fg:   FearGreedEntry | undefined,
  btc:  BtcTrend4h    | null,
): MoodSnapshot | null {
  if (!fg && !btc) return null;
  const fgVal    = fg?.value ?? 50;
  const fgScore  = fearGreedScore(fgVal);
  const btcScore = btc?.trendScore ?? 0;
  const total    = fgScore + btcScore;
  return {
    date,
    fearGreed:     fgVal,
    fgClass:       fg?.classification ?? 'Neutral',
    fgScore,
    btcSlope:      btc?.slope  ?? 0,
    btcStreak:     btc?.streak ?? 0,
    btcTrendScore: btcScore,
    moodTotal:     total,
    bias:          moodBias(total),
  };
}

// ─── Trades ───────────────────────────────────────────────────────────────────

function readTrade(filePath: string): RawTrade | null {
  try {
    const lines = fs
      .readFileSync(filePath, 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l) as Record<string, unknown>);

    const open  = lines.find(l => l.type === 'OPEN');
    const close = lines.find(l => l.type === 'CLOSE');
    if (!open || !close) return null;

    const candles = lines
      .filter(l => l.t !== undefined && l.price !== undefined)
      .map(l => ({ price: l.price as number, exitScore: l.exitScore as number | undefined }));

    const tsRaw = (open.ts ?? open.openTs) as string | undefined;
    let openTs: string;
    if (tsRaw) {
      openTs = tsRaw;
    } else {
      const m = path.basename(filePath).match(/^(\d{4}-\d{2}-\d{2})/);
      openTs = m ? `${m[1]}T12:00:00.000Z` : '';
    }
    if (!openTs) return null;

    return {
      symbol:     open.symbol     as string,
      direction:  open.direction  as 'SHORT' | 'LONG',
      entryPrice: open.entryPrice as number,
      openTs,
      candles,
    };
  } catch {
    return null;
  }
}

function loadTrades(symbols: string[]): RawTrade[] {
  const trades: RawTrade[] = [];
  for (const sym of symbols) {
    const dir = path.join(PRESSURE_DIR, sym);
    if (!fs.existsSync(dir)) continue;
    fs.readdirSync(dir)
      .filter(f => f.endsWith('.jsonl'))
      .sort()
      .forEach(f => {
        const t = readTrade(path.join(dir, f));
        if (t) trades.push(t);
      });
  }
  return trades;
}

// ─── Simulación ───────────────────────────────────────────────────────────────

function simulate(
  candles:    Array<{ price: number; exitScore?: number }>,
  entryPrice: number,
  direction:  'SHORT' | 'LONG',
): SimResult {
  const fav =
    direction === 'LONG'
      ? (p: number) => (p - entryPrice) / entryPrice
      : (p: number) => (entryPrice - p) / entryPrice;

  const TP = 0.010, SL = 0.010;
  const LOCK_TRIGGER = 0.008, LOCK_FLOOR = 0.007;
  const PRESSURE_MIN = 0.003, PRESSURE_TH = 5;
  let slFloor = -SL, locked = false;

  for (const c of candles) {
    const m = fav(c.price);
    if (!locked && m >= LOCK_TRIGGER) { locked = true; slFloor = LOCK_FLOOR; }
    if (m <= -SL)                                          return { pnlPct: -SL };
    if (locked && m < slFloor)                             return { pnlPct: slFloor };
    if (m >= TP)                                           return { pnlPct: TP };
    if (m <= -PRESSURE_MIN && (c.exitScore ?? 0) >= PRESSURE_TH) return { pnlPct: m };
  }
  const last = candles[candles.length - 1];
  return { pnlPct: last ? fav(last.price) : 0 };
}

// ─── Estadísticas ─────────────────────────────────────────────────────────────

interface Stats { n: number; pnl: number; wr: number; avg: number; }

function stats(trades: Pick<TradeMood, 'pnlPct'>[]): Stats {
  const n   = trades.length;
  const pnl = trades.reduce((s, t) => s + MARGIN * LEVERAGE * t.pnlPct, 0);
  const wr  = n ? trades.filter(t => t.pnlPct > 0).length / n * 100 : 0;
  return { n, pnl, wr: parseFloat(wr.toFixed(1)), avg: n ? pnl / n : 0 };
}

function fmtStats(s: Stats): string {
  return (
    `N=${String(s.n).padStart(4)}  ` +
    `WR=${String(s.wr).padStart(5)}%  ` +
    `PnL=${`$${s.pnl.toFixed(0)}`.padStart(8)}  ` +
    `avg=${`$${s.avg.toFixed(2)}`.padStart(7)}`
  );
}

function fmtDelta(delta: number): string {
  const sign    = delta >= 0 ? '+' : '';
  const verdict =
    delta >=  100 ? '✅ mejora significativa' :
    delta >=    1 ? '✅ mejora leve'          :
    delta >= -100 ? '⚠️  marginal'            :
                   '❌ empeora';
  return `${sign}$${delta.toFixed(0).padStart(7)}  ${verdict}`;
}

// ─── Formato de output ────────────────────────────────────────────────────────

const SEP  = '═'.repeat(78);
const SEP2 = '─'.repeat(78);

function section(title: string): void {
  console.log(`\n${SEP}\n ${title}\n${SEP}`);
}

function subsection(title: string): void {
  console.log(`\n  ── ${title}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log(`\n${SEP}`);
  console.log(' Colibrí — Market Mood Score Backtest');
  console.log(` Símbolos : ${SYMBOLS.join(', ')}`);
  console.log(` Threshold: ±${THRESHOLD}  (bloquear SHORT si moodTotal ≥ +${THRESHOLD}, LONG si ≤ -${THRESHOLD})`);
  console.log(SEP);

  // ── 1. Cargar y simular trades ─────────────────────────────────────────────
  process.stdout.write('\n  Cargando trades pressure-data...');
  const rawTrades = loadTrades(SYMBOLS);
  console.log(` ${rawTrades.length} trades`);

  const simulated: TradeMood[] = rawTrades.map(t => {
    const sim = simulate(t.candles, t.entryPrice, t.direction);
    return { ...t, ...sim, pnlUsd: MARGIN * LEVERAGE * sim.pnlPct, mood: null, blocked: false };
  });

  // ── 2. Fechas únicas → un fetch BTC por fecha ─────────────────────────────
  const uniqueDates = [...new Set(simulated.map(t => t.openTs.slice(0, 10)))].sort();
  console.log(`  Fechas únicas: ${uniqueDates.length}  (proxy 12:00 UTC cuando no hay timestamp exacto)`);

  // ── 3. Fear & Greed histórico (una sola llamada) ──────────────────────────
  process.stdout.write(`  Fetching Fear & Greed (hasta 730 días)...`);
  let fgMap = new Map<string, FearGreedEntry>();
  try {
    fgMap = await fetchFearGreed(730);
    const matched = [...fgMap.keys()].filter(d => uniqueDates.includes(d)).length;
    console.log(` ${fgMap.size} registros  (${matched}/${uniqueDates.length} fechas cubiertas)`);
  } catch (e) {
    console.log(` ⚠️  Error: ${(e as Error).message} — continuando sin F&G`);
  }

  // ── 4. BTC 4h klines por fecha (batch) ────────────────────────────────────
  console.log(`  Fetching BTC 4h klines (${uniqueDates.length} fechas)...`);
  const btcCache = new Map<string, BtcTrend4h | null>();
  const BATCH = 8;
  for (let i = 0; i < uniqueDates.length; i += BATCH) {
    const batch = uniqueDates.slice(i, i + BATCH);
    await Promise.allSettled(
      batch.map(async date => {
        const ts    = new Date(`${date}T12:00:00.000Z`).getTime();
        const trend = await fetchBtcTrend4h(ts);
        btcCache.set(date, trend);
      }),
    );
    process.stdout.write(
      `\r  BTC 4h: ${Math.min(i + BATCH, uniqueDates.length)}/${uniqueDates.length}...`,
    );
    if (i + BATCH < uniqueDates.length) await sleep(250);
  }
  console.log('');

  // ── 5. Construir MoodSnapshot por trade ───────────────────────────────────
  const moodCache = new Map<string, MoodSnapshot | null>();
  for (const date of uniqueDates) {
    moodCache.set(date, buildMoodSnapshot(date, fgMap.get(date), btcCache.get(date) ?? null));
  }

  for (const t of simulated) {
    t.mood    = moodCache.get(t.openTs.slice(0, 10)) ?? null;
    t.blocked = (t.mood?.moodTotal ?? 0) >= (t.direction === 'SHORT' ? THRESHOLD : -THRESHOLD + 1) &&
                t.direction === 'SHORT';
  }

  const withMood    = simulated.filter(t => t.mood !== null);
  const withoutMood = simulated.filter(t => t.mood === null);
  console.log(`  Con mood: ${withMood.length}  |  Sin datos (omitidos): ${withoutMood.length}`);

  const allShorts = withMood.filter(t => t.direction === 'SHORT');
  const allLongs  = withMood.filter(t => t.direction === 'LONG');

  // ── 6. Stats base ─────────────────────────────────────────────────────────
  section('BASE — sin filtro Mood');
  console.log(`  Total    ${fmtStats(stats(withMood))}`);
  console.log(`  SHORTs   ${fmtStats(stats(allShorts))}`);
  console.log(`  LONGs    ${fmtStats(stats(allLongs))}`);

  // ── 7. Distribución por Fear & Greed ──────────────────────────────────────
  section('COMPONENTE A — Fear & Greed Index (resolución diaria)');
  const fgBuckets = [
    { label: 'Extreme Fear   0–24',  lo:   0, hi:  25 },
    { label: 'Fear          25–44',  lo:  25, hi:  45 },
    { label: 'Neutral       45–54',  lo:  45, hi:  55 },
    { label: 'Greed         55–74',  lo:  55, hi:  75 },
    { label: 'Extreme Greed 75–100', lo:  75, hi: 101 },
  ];
  console.log(`  ${'Bucket'.padEnd(22)}  ${'─── SHORTS ───────────────────────'.padEnd(36)} ${'─── LONGS ───────────────────────'}`);
  for (const b of fgBuckets) {
    const fg  = (t: TradeMood) => { const v = t.mood?.fearGreed ?? 50; return v >= b.lo && v < b.hi; };
    const ss  = stats(allShorts.filter(fg));
    const sl  = stats(allLongs.filter(fg));
    const sStr = ss.n ? `N=${String(ss.n).padStart(3)} WR=${String(ss.wr).padStart(5)}% PnL=$${ss.pnl.toFixed(0).padStart(6)} avg=$${ss.avg.toFixed(2)}` : '—';
    const lStr = sl.n ? `N=${String(sl.n).padStart(3)} WR=${String(sl.wr).padStart(5)}% PnL=$${sl.pnl.toFixed(0).padStart(6)} avg=$${sl.avg.toFixed(2)}` : '—';
    console.log(`  ${b.label.padEnd(22)}  S: ${sStr.padEnd(44)}  L: ${lStr}`);
  }

  subsection('Corte: bloquear SHORTs por F&G solo');
  for (const th of [55, 65, 70, 75]) {
    const blocked = allShorts.filter(t => (t.mood?.fearGreed ?? 50) >= th);
    const pass    = allShorts.filter(t => (t.mood?.fearGreed ?? 50) <  th);
    const delta   = stats(pass).pnl - stats(allShorts).pnl;
    const bWr     = stats(blocked).wr;
    console.log(`  F&G ≥ ${th}  bloqueados=${String(blocked.length).padStart(3)} (WR ${bWr}%)  pasan: ${fmtStats(stats(pass))}  Δ ${fmtDelta(delta)}`);
  }

  // ── 8. Distribución por BTC Trend Score 4h ────────────────────────────────
  section('COMPONENTE B — BTC Trend Score 4h (resolución intradiaria)');
  const btcBuckets = [
    { label: 'TRENDING_DOWN ≤-2', lo: -99, hi:  -2 },
    { label: 'BIAS_DOWN      -1', lo:  -1, hi:  -1 },
    { label: 'LATERAL         0', lo:   0, hi:   0 },
    { label: 'BIAS_UP        +1', lo:   1, hi:   1 },
    { label: 'TRENDING_UP   ≥+2', lo:   2, hi:  99 },
  ];
  console.log(`  ${'Bucket'.padEnd(22)}  ${'─── SHORTS ───────────────────────'.padEnd(36)} ${'─── LONGS ───────────────────────'}`);
  for (const b of btcBuckets) {
    const fn  = (t: TradeMood) => { const v = t.mood?.btcTrendScore ?? 0; return v >= b.lo && v <= b.hi; };
    const ss  = stats(allShorts.filter(fn));
    const sl  = stats(allLongs.filter(fn));
    const sStr = ss.n ? `N=${String(ss.n).padStart(3)} WR=${String(ss.wr).padStart(5)}% PnL=$${ss.pnl.toFixed(0).padStart(6)} avg=$${ss.avg.toFixed(2)}` : '—';
    const lStr = sl.n ? `N=${String(sl.n).padStart(3)} WR=${String(sl.wr).padStart(5)}% PnL=$${sl.pnl.toFixed(0).padStart(6)} avg=$${sl.avg.toFixed(2)}` : '—';
    console.log(`  ${b.label.padEnd(22)}  S: ${sStr.padEnd(44)}  L: ${lStr}`);
  }

  subsection('Corte: bloquear SHORTs por BTC Trend Score solo');
  for (const th of [1, 2, 3]) {
    const blocked = allShorts.filter(t => (t.mood?.btcTrendScore ?? 0) >= th);
    const pass    = allShorts.filter(t => (t.mood?.btcTrendScore ?? 0) <  th);
    const delta   = stats(pass).pnl - stats(allShorts).pnl;
    const bWr     = stats(blocked).wr;
    console.log(`  BTC4h ≥ +${th}  bloqueados=${String(blocked.length).padStart(3)} (WR ${bWr}%)  pasan: ${fmtStats(stats(pass))}  Δ ${fmtDelta(delta)}`);
  }

  subsection('Corte: bloquear LONGs por BTC Trend Score solo');
  for (const th of [-1, -2, -3]) {
    const blocked = allLongs.filter(t => (t.mood?.btcTrendScore ?? 0) <= th);
    const pass    = allLongs.filter(t => (t.mood?.btcTrendScore ?? 0) >  th);
    const delta   = stats(pass).pnl - stats(allLongs).pnl;
    const bWr     = stats(blocked).wr;
    console.log(`  BTC4h ≤ ${th}  bloqueados=${String(blocked.length).padStart(3)} (WR ${bWr}%)  pasan: ${fmtStats(stats(pass))}  Δ ${fmtDelta(delta)}`);
  }

  // ── 9. Mood Total combinado ────────────────────────────────────────────────
  section('MOOD TOTAL COMBINADO — F&G score + BTC Trend Score');
  const biasBuckets: Array<{ label: string; lo: number; hi: number }> = [
    { label: 'BEAR_STRONG  ≤-3', lo: -99, hi:  -3 },
    { label: 'BEAR       -2/-1', lo:  -2, hi:  -1 },
    { label: 'NEUTRAL       0',  lo:   0, hi:   0 },
    { label: 'BULL       +1/+2', lo:   1, hi:   2 },
    { label: 'BULL_STRONG  ≥+3', lo:   3, hi:  99 },
  ];
  console.log(`  ${'Bias'.padEnd(22)}  ${'─── SHORTS ───────────────────────'.padEnd(36)} ${'─── LONGS ───────────────────────'}`);
  for (const b of biasBuckets) {
    const fn  = (t: TradeMood) => { const v = t.mood?.moodTotal ?? 0; return v >= b.lo && v <= b.hi; };
    const ss  = stats(allShorts.filter(fn));
    const sl  = stats(allLongs.filter(fn));
    const sStr = ss.n ? `N=${String(ss.n).padStart(3)} WR=${String(ss.wr).padStart(5)}% PnL=$${ss.pnl.toFixed(0).padStart(6)} avg=$${ss.avg.toFixed(2)}` : '—';
    const lStr = sl.n ? `N=${String(sl.n).padStart(3)} WR=${String(sl.wr).padStart(5)}% PnL=$${sl.pnl.toFixed(0).padStart(6)} avg=$${sl.avg.toFixed(2)}` : '—';
    console.log(`  ${b.label.padEnd(22)}  S: ${sStr.padEnd(44)}  L: ${lStr}`);
  }

  // ── 10. Análisis de corte — thresholds múltiples ──────────────────────────
  section(`ANÁLISIS DE CORTE — thresholds de bloqueo`);

  subsection('SHORTs bloqueados si moodTotal ≥ X');
  console.log(`  ${'Umbral'.padEnd(8)} ${'Bloqueados (WR%)'.padEnd(20)} Pasan → ${' '.repeat(38)} Δ PnL`);
  console.log(`  ${SEP2.slice(0, 76)}`);
  for (const th of [1, 2, 3, 4]) {
    const blocked = allShorts.filter(t => (t.mood?.moodTotal ?? 0) >= th);
    const pass    = allShorts.filter(t => (t.mood?.moodTotal ?? 0) <  th);
    const delta   = stats(pass).pnl - stats(allShorts).pnl;
    const bSt     = stats(blocked);
    console.log(
      `  ≥ ${String(th).padEnd(5)} ` +
      `${`${bSt.n} trades (WR ${bSt.wr}%)`.padEnd(22)}` +
      `${fmtStats(stats(pass))}  ` +
      fmtDelta(delta),
    );
  }

  subsection('LONGs bloqueados si moodTotal ≤ X');
  console.log(`  ${'Umbral'.padEnd(8)} ${'Bloqueados (WR%)'.padEnd(20)} Pasan → ${' '.repeat(38)} Δ PnL`);
  console.log(`  ${SEP2.slice(0, 76)}`);
  for (const th of [-1, -2, -3, -4]) {
    const blocked = allLongs.filter(t => (t.mood?.moodTotal ?? 0) <= th);
    const pass    = allLongs.filter(t => (t.mood?.moodTotal ?? 0) >  th);
    const delta   = stats(pass).pnl - stats(allLongs).pnl;
    const bSt     = stats(blocked);
    console.log(
      `  ≤ ${String(th).padEnd(5)} ` +
      `${`${bSt.n} trades (WR ${bSt.wr}%)`.padEnd(22)}` +
      `${fmtStats(stats(pass))}  ` +
      fmtDelta(delta),
    );
  }

  // ── 11. Días que habrían sido pausados ────────────────────────────────────
  section('DÍAS DE PAUSA — frecuencia de cada estado de mercado');

  // Map de fecha → moodTotal (promedio por día si hay múltiples trades)
  const dayMoods = new Map<string, number[]>();
  for (const t of withMood) {
    const d = t.openTs.slice(0, 10);
    if (!dayMoods.has(d)) dayMoods.set(d, []);
    dayMoods.get(d)!.push(t.mood!.moodTotal);
  }
  const dayAvgMood = new Map([...dayMoods.entries()].map(([d, vals]) => [d, vals.reduce((a, b) => a + b) / vals.length]));

  const totalDays         = dayAvgMood.size;
  const daysBullStrong    = [...dayAvgMood.values()].filter(v => v >= 3).length;
  const daysBull          = [...dayAvgMood.values()].filter(v => v >= 2 && v < 3).length;
  const daysNeutral       = [...dayAvgMood.values()].filter(v => v > -2 && v < 2).length;
  const daysBear          = [...dayAvgMood.values()].filter(v => v <= -2 && v > -3).length;
  const daysBearStrong    = [...dayAvgMood.values()].filter(v => v <= -3).length;

  const pct = (n: number) => `${(n / totalDays * 100).toFixed(1)}%`;

  console.log(`  Total días con trades: ${totalDays}`);
  console.log(`\n  Estado              Días    % del tiempo`);
  console.log(`  ${SEP2.slice(0, 45)}`);
  console.log(`  BULL_STRONG (≥+3)   ${String(daysBullStrong).padEnd(8)} ${pct(daysBullStrong).padStart(6)}  ← SHORTs habrían sido bloqueados (th≥3)`);
  console.log(`  BULL        (≥+2)   ${String(daysBull + daysBullStrong).padEnd(8)} ${pct(daysBull + daysBullStrong).padStart(6)}  ← SHORTs habrían sido bloqueados (th≥2)`);
  console.log(`  NEUTRAL     (±1)    ${String(daysNeutral).padEnd(8)} ${pct(daysNeutral).padStart(6)}  ← zona óptima Colibrí`);
  console.log(`  BEAR        (≤-2)   ${String(daysBear + daysBearStrong).padEnd(8)} ${pct(daysBear + daysBearStrong).padStart(6)}  ← LONGs habrían sido bloqueados (th≤-2)`);
  console.log(`  BEAR_STRONG (≤-3)   ${String(daysBearStrong).padEnd(8)} ${pct(daysBearStrong).padStart(6)}  ← LONGs habrían sido bloqueados (th≤-3)`);

  // ── 12. Peores días SHORT + su mood ───────────────────────────────────────
  section('PEORES DÍAS SHORT — top 12 por PnL + Mood Score del día');

  interface DaySummary {
    date: string; pnl: number; count: number;
    mood: MoodSnapshot; wouldBlock: boolean;
  }

  const dayShortSummary = new Map<string, DaySummary>();
  for (const t of allShorts) {
    if (!t.mood) continue;
    const d   = t.openTs.slice(0, 10);
    const cur = dayShortSummary.get(d) ?? { date: d, pnl: 0, count: 0, mood: t.mood, wouldBlock: false };
    cur.pnl        += t.pnlUsd;
    cur.count       += 1;
    cur.wouldBlock   = t.mood.moodTotal >= THRESHOLD;
    dayShortSummary.set(d, cur);
  }

  const worst12 = [...dayShortSummary.values()]
    .sort((a, b) => a.pnl - b.pnl)
    .slice(0, 12);

  console.log(`  ${'Fecha'.padEnd(12)} ${'PnL'.padStart(8)}  ${'N'.padEnd(3)} ${'F&G'.padEnd(5)} ${'FG sc'.padEnd(6)} ${'BTC4h'.padEnd(6)} ${'Total'.padEnd(6)} ${'Bias'.padEnd(14)} Bloqueado?`);
  console.log(`  ${SEP2}`);
  for (const d of worst12) {
    const m = d.mood;
    const block = d.wouldBlock ? `✅ sí (th≥${THRESHOLD})` : '❌ no';
    console.log(
      `  ${d.date.padEnd(12)}` +
      `${'$' + d.pnl.toFixed(0)}`.padStart(8) + '  ' +
      `${String(d.count).padEnd(3)}` +
      `${String(m.fearGreed).padEnd(5)}` +
      `${(m.fgScore >= 0 ? '+' : '') + m.fgScore}`.padEnd(6) +
      `${(m.btcTrendScore >= 0 ? '+' : '') + m.btcTrendScore}`.padEnd(6) +
      `${(m.moodTotal >= 0 ? '+' : '') + m.moodTotal}`.padEnd(6) +
      `${m.bias.padEnd(14)}` +
      block,
    );
  }

  // ── 13. Conclusión ────────────────────────────────────────────────────────
  section(`CONCLUSIÓN — threshold activo: ±${THRESHOLD}`);

  const shortBlockedFinal = allShorts.filter(t => (t.mood?.moodTotal ?? 0) >= THRESHOLD);
  const shortPassFinal    = allShorts.filter(t => (t.mood?.moodTotal ?? 0) <  THRESHOLD);
  const longBlockedFinal  = allLongs.filter(t  => (t.mood?.moodTotal ?? 0) <= -THRESHOLD);
  const longPassFinal     = allLongs.filter(t  => (t.mood?.moodTotal ?? 0) >  -THRESHOLD);
  const deltaShortFinal   = stats(shortPassFinal).pnl - stats(allShorts).pnl;
  const deltaLongFinal    = stats(longPassFinal).pnl  - stats(allLongs).pnl;

  const fgMatchedDays = [...fgMap.keys()].filter(d => uniqueDates.includes(d)).length;
  const fgCoverage    = `${fgMatchedDays}/${uniqueDates.length} fechas con F&G (${(fgMatchedDays / uniqueDates.length * 100).toFixed(0)}%)`;
  const btcCoverage   = `${[...btcCache.values()].filter(Boolean).length}/${uniqueDates.length} fechas con BTC 4h`;

  console.log(`  Cobertura datos:`);
  console.log(`    Fear & Greed: ${fgCoverage}`);
  console.log(`    BTC 4h:       ${btcCoverage}`);

  console.log(`\n  SHORTs con moodTotal ≥ +${THRESHOLD}:`);
  console.log(`    Bloqueados: ${shortBlockedFinal.length}/${allShorts.length} (${(shortBlockedFinal.length / allShorts.length * 100).toFixed(1)}%)  WR bloqueados: ${stats(shortBlockedFinal).wr}%`);
  console.log(`    Δ PnL SHORTs: ${fmtDelta(deltaShortFinal)}`);

  console.log(`\n  LONGs con moodTotal ≤ -${THRESHOLD}:`);
  console.log(`    Bloqueados: ${longBlockedFinal.length}/${allLongs.length} (${(longBlockedFinal.length / allLongs.length * 100).toFixed(1)}%)  WR bloqueados: ${stats(longBlockedFinal).wr}%`);
  console.log(`    Δ PnL LONGs: ${fmtDelta(deltaLongFinal)}`);

  // Veredicto final
  const shortImproves = deltaShortFinal > 0;
  const longImproves  = deltaLongFinal  > 0;

  console.log(`\n  ${'─'.repeat(60)}`);
  if (shortImproves && longImproves) {
    console.log('  ✅ IMPLEMENTAR — Mood Score mejora ambas direcciones');
    console.log(`     → Crear MoodService en motor con threshold ${THRESHOLD}`);
  } else if (shortImproves) {
    console.log('  ✅ IMPLEMENTAR PARA SHORTs — mejora SHORTs, neutral en LONGs');
    console.log(`     → Crear MoodFilter con bloqueo SHORT si moodTotal ≥ ${THRESHOLD}`);
  } else if (longImproves) {
    console.log('  ✅ IMPLEMENTAR PARA LONGs — mejora LONGs, revisar SHORTs');
  } else {
    console.log('  ⚠️  Resultado mixto — revisar secciones individuales (A y B)');
    console.log(`     Probar --threshold=${THRESHOLD + 1} o analizar componentes por separado`);
  }

  // Nota sobre limitación de proxy timestamp
  console.log(`\n  ⚠️  Nota metodológica:`);
  console.log('     Los trades sin timestamp exacto usan proxy T12:00:00 UTC.');
  console.log('     El BTC Trend Score puede no reflejar el momentum exacto de la entrada.');
  console.log('     El F&G diario es menos sensible a este sesgo — es el componente más confiable.');
  console.log('     Validación definitiva: cruzar con ob_ratio_entry real (~30 trades con timestamp exacto).');

  console.log(`\n${SEP}\n`);
})();
