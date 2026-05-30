'use strict';
/**
 * peak1-quality-backtest-v1-2026-05.cjs
 *
 * Backtest peak1 quality — todas las combinaciones disponibles sin obRatio.
 *
 * Por cada señal PULLBACK_FOUND calcula:
 *   clvScore  : +1 / 0 / -1  (CLV del candle peak1)
 *   volScore  : +1 / 0 / -1  (volRatio del candle peak1 vs avg 20)
 *   combined  : clvScore + volScore  (-2 a +2)
 *
 * Testea múltiples filtros independientes y combinados para ver cuál (si alguno)
 * tiene edge real antes de agregar obRatio histórico.
 *
 * obRatio=1.0 neutral — vol-ob-aggressive y bid-withdrawal no aportan score.
 *
 * Uso:
 *   node peak1-quality-backtest-v1-2026-05.cjs --symbol=APTUSDT --days=60
 *   node peak1-quality-backtest-v1-2026-05.cjs --symbol=SUIUSDT --days=45 --dir=SHORT
 *   node peak1-quality-backtest-v1-2026-05.cjs --all --days=60
 */

const https = require('https');

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);
const ALL_SYMBOLS = ['APTUSDT', 'SUIUSDT', 'SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const SYMBOLS  = 'all' in args ? ALL_SYMBOLS : [(args.symbol || 'APTUSDT').toUpperCase()];
const DAYS     = parseInt(args.days || 60);
const DIR_ARG  = (args.dir || 'BOTH').toUpperCase();

// ─── Parámetros (idénticos a producción) ─────────────────────────────────────
const RSI_PERIOD     = 14;
const LOOKBACK       = 20;
const PEAK_THR_SHORT = 60;
const PEAK_THR_LONG  = 40;
const MIN_PIVOT_DROP = 7;
const MIN_REBOUND    = 5;
const VOL_PEAK2_MIN  = 1.5;
const OUTCOME_WINDOW = 20;  // velas 15m → ~5h

const SYMBOL_PARAMS = {
  SOLUSDT:  { tp: 1.0, sl: 1.0 },
  NEARUSDT: { tp: 1.3, sl: 1.0 },
  AVAXUSDT: { tp: 1.1, sl: 1.0 },
  DOTUSDT:  { tp: 1.1, sl: 1.0 },
  LINKUSDT: { tp: 1.0, sl: 1.0 },
  APTUSDT:  { tp: 1.0, sl: 1.0 },
  SUIUSDT:  { tp: 1.0, sl: 1.0 },
};

// ─── Thresholds analizados ────────────────────────────────────────────────────
// CLV
const CLV_STRONG = -0.2;   // < -0.2 SHORT → sellers confirmaron cierre → +1
const CLV_WEAK   =  0.3;   // > +0.3 SHORT → compradores recuperaron cierre → -1

// Vol — umbrales para score vol independiente (sin OB)
// LOW:  < 0.8x  → volumen muy bajo, posible bid withdrawal O simple lateralización → -1
// HIGH: ≥ 1.5x  → volumen elevado, sellers activos candidato Mec.A → +1
// MID:  0.8–1.5x → neutro → 0
const VOL_LOW  = 0.8;
const VOL_HIGH = 1.5;

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchKlines(symbol, interval, limit, endTime) {
  return new Promise((resolve, reject) => {
    let p = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    if (endTime) p += `&endTime=${endTime}`;
    https.get({ hostname: 'fapi.binance.com', path: p },
      res => { let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, days) {
  const totalNeeded = days * 24 * 4;
  const batchSize = 1000;
  let allRows = [], endTime = Date.now();
  for (let b = 0; b < Math.ceil(totalNeeded / batchSize); b++) {
    const raw = await fetchKlines(symbol, '15m', batchSize, endTime);
    if (!Array.isArray(raw) || raw.length === 0) break;
    allRows = [...raw, ...allRows];
    endTime = parseInt(raw[0][0]) - 1;
    if (raw.length < batchSize) break;
    await new Promise(r => setTimeout(r, 120));
  }
  return allRows.map(r => ({
    openTime: parseInt(r[0]),
    high: parseFloat(r[2]), low: parseFloat(r[3]),
    close: parseFloat(r[4]), volume: parseFloat(r[5]),
  }));
}

// ─── RSI Wilder ───────────────────────────────────────────────────────────────
function calcWilderRsi(closes, period = 14) {
  const n = closes.length, rsi = new Array(n).fill(NaN);
  if (n <= period) return rsi;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i]-closes[i-1]; if(d>0) ag+=d; else al+=Math.abs(d); }
  ag /= period; al /= period;
  rsi[period] = al === 0 ? 100 : 100 - 100/(1+ag/al);
  for (let i = period+1; i < n; i++) {
    const d = closes[i]-closes[i-1], g = d>0?d:0, l = d<0?Math.abs(d):0;
    ag = (ag*(period-1)+g)/period; al = (al*(period-1)+l)/period;
    rsi[i] = al === 0 ? 100 : 100 - 100/(1+ag/al);
  }
  return rsi;
}

// ─── Failure Swing ────────────────────────────────────────────────────────────
function detectFailureSwing(rsiSeries, direction, lookback = 20) {
  const isShort = direction === 'SHORT';
  const peakThr = isShort ? PEAK_THR_SHORT : PEAK_THR_LONG;
  const valid = rsiSeries.filter(v => !isNaN(v));
  const win = valid.slice(-lookback);
  if (win.length < 6) return { phase: 'NONE', currentRsi: valid.at(-1) ?? NaN, windowSize: win.length };
  const cur = win[win.length-1];

  if (isShort) {
    let p1i = -1, p1v = -Infinity;
    for (let i = 1; i < win.length-1; i++) {
      if (win[i] >= peakThr && win[i] > win[i-1] && win[i] >= win[i+1]) { p1v = win[i]; p1i = i; }
    }
    if (p1i === -1) return { phase: 'NONE', currentRsi: cur, windowSize: win.length };
    let pivi = -1, pivv = Infinity;
    for (let i = p1i+1; i < win.length; i++) { if (win[i] < pivv) { pivv = win[i]; pivi = i; } }
    if (pivi === -1 || p1v-pivv < MIN_PIVOT_DROP)
      return { phase: 'PEAK1_FOUND', extremum1: p1v, pivot: NaN, currentRsi: cur, peak1WinIdx: p1i, windowSize: win.length };
    let p2i = -1, p2v = -Infinity;
    for (let i = pivi+1; i < win.length; i++) { if (win[i] > p2v) { p2v = win[i]; p2i = i; } }
    if (p2i === -1 || p2v-pivv < MIN_REBOUND)
      return { phase: 'PULLBACK_FOUND', extremum1: p1v, pivot: pivv, currentRsi: cur, peak1WinIdx: p1i, windowSize: win.length };
    if (p2v >= p1v) return { phase: 'NONE', currentRsi: cur, windowSize: win.length };
    return { phase: cur <= pivv ? 'CONFIRMED' : 'PEAK2_FOUND', extremum1: p1v, pivot: pivv, extremum2: p2v, currentRsi: cur, peak1WinIdx: p1i, peak2WinIdx: p2i, windowSize: win.length };
  } else {
    let t1i = -1, t1v = Infinity;
    for (let i = 1; i < win.length-1; i++) {
      if (win[i] <= peakThr && win[i] < win[i-1] && win[i] <= win[i+1]) { t1v = win[i]; t1i = i; }
    }
    if (t1i === -1) return { phase: 'NONE', currentRsi: cur, windowSize: win.length };
    let pivi = -1, pivv = -Infinity;
    for (let i = t1i+1; i < win.length; i++) { if (win[i] > pivv) { pivv = win[i]; pivi = i; } }
    if (pivi === -1 || pivv-t1v < MIN_PIVOT_DROP)
      return { phase: 'PEAK1_FOUND', extremum1: t1v, pivot: NaN, currentRsi: cur, peak1WinIdx: t1i, windowSize: win.length };
    let t2i = -1, t2v = Infinity;
    for (let i = pivi+1; i < win.length; i++) { if (win[i] < t2v) { t2v = win[i]; t2i = i; } }
    if (t2i === -1 || pivv-t2v < MIN_REBOUND)
      return { phase: 'PULLBACK_FOUND', extremum1: t1v, pivot: pivv, currentRsi: cur, peak1WinIdx: t1i, windowSize: win.length };
    if (t2v <= t1v) return { phase: 'NONE', currentRsi: cur, windowSize: win.length };
    return { phase: cur >= pivv ? 'CONFIRMED' : 'PEAK2_FOUND', extremum1: t1v, pivot: pivv, extremum2: t2v, currentRsi: cur, peak1WinIdx: t1i, peak2WinIdx: t2i, windowSize: win.length };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function calcClv(c) {
  const r = c.high - c.low;
  return r > 0 ? ((c.close - c.low) / r) * 2 - 1 : 0;
}

// Score CLV independiente
function clvScore(clvVal, direction) {
  if (isNaN(clvVal)) return 0;
  if (direction === 'SHORT') {
    if (clvVal < CLV_STRONG) return 1;   // sellers controlaron cierre → buena señal
    if (clvVal > CLV_WEAK)   return -1;  // compradores recuperaron → señal débil
    return 0;
  } else {
    if (clvVal > -CLV_STRONG) return 1;  // buyers controlaron cierre → buena señal
    if (clvVal < -CLV_WEAK)   return -1; // sellers recuperaron → señal débil
    return 0;
  }
}

// Score Vol independiente (sin OB — proxy del mecanismo)
// SHORT: vol alto = sellers activos candidato Mec.A → +1
//        vol muy bajo = ambiguo (bid withdrawal O lateralización) → -1
// LONG:  mismo espejo
function volScore(volRatio) {
  if (isNaN(volRatio)) return 0;
  if (volRatio >= VOL_HIGH) return 1;
  if (volRatio < VOL_LOW)   return -1;
  return 0;
}

function simulateOutcome(candles, entryIdx, direction, tpPct, slPct) {
  const entry = candles[entryIdx].close;
  const tp = direction === 'SHORT' ? entry*(1-tpPct/100) : entry*(1+tpPct/100);
  const sl = direction === 'SHORT' ? entry*(1+slPct/100) : entry*(1-slPct/100);
  const end = Math.min(candles.length-1, entryIdx+OUTCOME_WINDOW);
  for (let i = entryIdx+1; i <= end; i++) {
    const { high, low } = candles[i];
    if (direction === 'SHORT') { if (low <= tp) return 'TP'; if (high >= sl) return 'SL'; }
    else                       { if (high >= tp) return 'TP'; if (low <= sl) return 'SL'; }
  }
  return 'TIMEOUT';
}

// ─── Backtest ─────────────────────────────────────────────────────────────────
async function backtestSymbolDir(symbol, direction, candles) {
  const closes   = candles.map(c => c.close);
  const rsiAll   = calcWilderRsi(closes, RSI_PERIOD);
  const params   = SYMBOL_PARAMS[symbol] || { tp: 1.0, sl: 1.0 };
  const MIN_WARMUP = RSI_PERIOD + LOOKBACK + 5;
  const signals = [];
  let lastP1Abs = NaN;

  for (let i = MIN_WARMUP; i < candles.length - OUTCOME_WINDOW; i++) {
    const swing = detectFailureSwing(rsiAll.slice(0, i+1), direction, LOOKBACK);
    const isEntry = swing.phase === 'PULLBACK_FOUND' || swing.phase === 'PEAK2_FOUND' || swing.phase === 'CONFIRMED';
    if (!isEntry) continue;

    const p1Abs = !isNaN(swing.peak1WinIdx) && swing.windowSize > 0
      ? i - (swing.windowSize-1) + swing.peak1WinIdx : NaN;
    if (!isNaN(p1Abs) && p1Abs === lastP1Abs) continue;
    lastP1Abs = p1Abs;

    // Peak1 candle
    const vol20avg = candles.slice(Math.max(0, i-20), i).reduce((s,c) => s+c.volume, 0) / Math.min(i, 20);
    const p1Candle = !isNaN(p1Abs) && p1Abs >= 0 && p1Abs < candles.length ? candles[p1Abs] : null;
    const clv      = p1Candle ? calcClv(p1Candle) : NaN;
    const volRatio = p1Candle && vol20avg > 0 ? p1Candle.volume / vol20avg : NaN;

    // Peak2 volRatio (vol gate existente)
    const p2Abs = !isNaN(swing.peak2WinIdx) && swing.windowSize > 0
      ? i - (swing.windowSize-1) + swing.peak2WinIdx : NaN;
    const p2Candle = !isNaN(p2Abs) && p2Abs >= 0 && p2Abs < candles.length ? candles[p2Abs] : null;
    const peak2VolR = p2Candle && vol20avg > 0 ? p2Candle.volume / vol20avg : NaN;
    const volPeak2Pass = isNaN(peak2VolR) || peak2VolR >= VOL_PEAK2_MIN;

    // Scores individuales y combinado
    const sc  = clvScore(clv, direction);
    const sv  = volScore(volRatio);
    const combined = sc + sv;  // -2 a +2

    // Distancia del RSI desde peak1 (cuánto cayó antes de entrar)
    const pullbackPts = !isNaN(swing.extremum1) && !isNaN(swing.currentRsi)
      ? Math.abs(swing.extremum1 - swing.currentRsi) : NaN;

    signals.push({
      i, date: new Date(candles[i].openTime).toISOString().slice(0,16),
      phase: swing.phase, swing,
      volPeak2Pass, peak2VolR,
      clv, volRatio, pullbackPts,
      sc, sv, combined,
      outcome: simulateOutcome(candles, i, direction, params.tp, params.sl),
      entry: candles[i].close,
    });
  }
  return signals;
}

// ─── Helpers de reporte ───────────────────────────────────────────────────────
function wr(subset) {
  const tp = subset.filter(s => s.outcome === 'TP').length;
  const sl = subset.filter(s => s.outcome === 'SL').length;
  return { tp, sl, to: subset.filter(s => s.outcome === 'TIMEOUT').length, wr: (tp+sl) > 0 ? tp/(tp+sl) : NaN, n: subset.length };
}
function wrLine(label, subset, C, barLen = 15) {
  const r = wr(subset);
  const w = isNaN(r.wr) ? NaN : r.wr;
  const col = isNaN(w) ? C.dim : w >= 0.60 ? C.green : w >= 0.48 ? C.yellow : C.red;
  const bar = isNaN(w) ? '░'.repeat(barLen) : '█'.repeat(Math.round(w*barLen)) + '░'.repeat(Math.round((1-w)*barLen));
  return `  ${label.padEnd(44)}  N=${String(r.n).padStart(3)}  TP=${String(r.tp).padStart(3)} SL=${String(r.sl).padStart(3)}  WR=${col}${isNaN(w)?'  N/A':((w*100).toFixed(1)+'%').padStart(6)}${C.reset}  ${bar}`;
}
function delta(newWR, baseWR, C) {
  if (isNaN(newWR) || isNaN(baseWR)) return `${C.dim}N/A${C.reset}`;
  const d = newWR - baseWR;
  const col = d >= 0.02 ? C.green : d <= -0.02 ? C.red : C.yellow;
  return `${col}${d >= 0 ? '+' : ''}${(d*100).toFixed(1)}pp${C.reset}`;
}

// ─── Reporte por símbolo ──────────────────────────────────────────────────────
function reportSymbol(symbol, direction, signals) {
  const C = { reset:'\x1b[0m', bold:'\x1b[1m', dim:'\x1b[2m', cyan:'\x1b[36m', yellow:'\x1b[33m', green:'\x1b[32m', red:'\x1b[31m' };

  console.log(`\n${C.bold}${C.cyan}${'═'.repeat(72)}${C.reset}`);
  console.log(`${C.bold}${C.cyan}  ${symbol} ${direction} — Peak1 Quality Backtest (combinado)${C.reset}`);
  console.log(`${C.bold}${C.cyan}${'═'.repeat(72)}${C.reset}`);

  if (signals.length === 0) { console.log(`  ${C.dim}Sin señales${C.reset}`); return; }

  // Señales que pasan el vol gate existente (base de comparación real)
  const base = signals.filter(s => s.volPeak2Pass);
  const byPhase = {}; for (const s of signals) byPhase[s.phase] = (byPhase[s.phase]||0)+1;
  console.log(`  Señales totales: ${signals.length}  Pasan vol_peak2: ${base.length}`);
  console.log(`  Por fase: ${Object.entries(byPhase).map(([k,v])=>`${k}=${v}`).join('  ')}`);

  // ── Línea BASE ─────────────────────────────────────────────────────────────
  const baseStats = wr(base);
  console.log(`\n${C.bold}  ── MODELO BASE (sin filtro peak1) ──────────────────────────────────${C.reset}`);
  console.log(wrLine('BASE — todos pasan', base, C));

  // ── Sección 1: CLV solo ────────────────────────────────────────────────────
  console.log(`\n${C.bold}  ── CLV PEAK1 (solo) ────────────────────────────────────────────────${C.reset}`);
  console.log(`  ${C.dim}Buckets raw (sin filtrar)${C.reset}`);
  console.log(wrLine(`CLV < ${CLV_STRONG}  (sc=+1, sellers en cierre)`, base.filter(s=>s.clv<CLV_STRONG), C));
  console.log(wrLine(`CLV ${CLV_STRONG}–${CLV_WEAK}  (sc=0, neutro)`, base.filter(s=>!isNaN(s.clv)&&s.clv>=CLV_STRONG&&s.clv<=CLV_WEAK), C));
  console.log(wrLine(`CLV > ${CLV_WEAK}  (sc=-1, compradores en cierre)`, base.filter(s=>s.clv>CLV_WEAK), C));
  console.log(wrLine(`CLV NaN`, base.filter(s=>isNaN(s.clv)), C));

  console.log(`\n  ${C.dim}Filtros (pasan las "buenas" sc≥0, bloqueadas sc<0)${C.reset}`);
  const clvPass    = base.filter(s => s.sc >= 0);
  const clvBlocked = base.filter(s => s.sc < 0);
  console.log(wrLine(`CLV PASAN (sc≥0)`, clvPass, C));
  console.log(wrLine(`CLV BLOQUEADAS (sc<0) — ojalá malas`, clvBlocked, C));
  const clvPassStats = wr(clvPass);
  process.stdout.write(`  Δ WR vs base: ${delta(clvPassStats.wr, baseStats.wr, C)}  filtradas ${clvBlocked.length}/${base.length} (${(clvBlocked.length/base.length*100).toFixed(0)}%)\n`);

  // ── Sección 2: Vol solo ────────────────────────────────────────────────────
  console.log(`\n${C.bold}  ── VOL PEAK1 (solo, sin OB) ────────────────────────────────────────${C.reset}`);
  console.log(`  ${C.dim}Buckets raw${C.reset}`);
  console.log(wrLine(`Vol < ${VOL_LOW}x   (sv=-1, volumen muy bajo)`, base.filter(s=>s.volRatio<VOL_LOW), C));
  console.log(wrLine(`Vol ${VOL_LOW}–${VOL_HIGH}x  (sv=0, moderado)`, base.filter(s=>!isNaN(s.volRatio)&&s.volRatio>=VOL_LOW&&s.volRatio<VOL_HIGH), C));
  console.log(wrLine(`Vol ≥ ${VOL_HIGH}x  (sv=+1, sellers/buyers activos)`, base.filter(s=>s.volRatio>=VOL_HIGH), C));

  console.log(`\n  ${C.dim}Filtros (pasan sv≥0, bloqueadas sv<0)${C.reset}`);
  const volPass    = base.filter(s => s.sv >= 0);
  const volBlocked = base.filter(s => s.sv < 0);
  console.log(wrLine(`VOL PASAN (sv≥0)`, volPass, C));
  console.log(wrLine(`VOL BLOQUEADAS (sv<0) — ojalá malas`, volBlocked, C));
  const volPassStats = wr(volPass);
  process.stdout.write(`  Δ WR vs base: ${delta(volPassStats.wr, baseStats.wr, C)}  filtradas ${volBlocked.length}/${base.length} (${(volBlocked.length/base.length*100).toFixed(0)}%)\n`);

  // ── Sección 3: Combinado CLV + Vol ────────────────────────────────────────
  console.log(`\n${C.bold}  ── COMBINADO CLV + VOL (score = sc + sv) ───────────────────────────${C.reset}`);
  console.log(`  ${C.dim}Buckets por score combinado (-2 a +2)${C.reset}`);
  for (const sc of [-2, -1, 0, 1, 2]) {
    const sub = base.filter(s => s.combined === sc);
    if (sub.length === 0) continue;
    const label = `Score ${sc >= 0 ? '+' : ''}${sc}`;
    console.log(wrLine(label, sub, C));
  }

  console.log(`\n  ${C.dim}Filtros combinados (umbral variable)${C.reset}`);
  // Umbral ≥ 0: pasan neutros y positivos, bloquean negativos
  const comb0Pass = base.filter(s => s.combined >= 0);
  const comb0Blk  = base.filter(s => s.combined < 0);
  console.log(wrLine(`COMB ≥0 pasan`, comb0Pass, C));
  console.log(wrLine(`COMB <0 bloqueadas`, comb0Blk, C));
  const comb0Stats = wr(comb0Pass);
  process.stdout.write(`  Δ WR vs base (≥0): ${delta(comb0Stats.wr, baseStats.wr, C)}  filtradas ${comb0Blk.length}/${base.length} (${(comb0Blk.length/base.length*100).toFixed(0)}%)\n`);

  // Umbral ≥ 1: solo pasan señales con algún indicador positivo neto
  const comb1Pass = base.filter(s => s.combined >= 1);
  const comb1Blk  = base.filter(s => s.combined < 1);
  console.log(wrLine(`COMB ≥1 pasan`, comb1Pass, C));
  console.log(wrLine(`COMB <1 bloqueadas`, comb1Blk, C));
  const comb1Stats = wr(comb1Pass);
  process.stdout.write(`  Δ WR vs base (≥1): ${delta(comb1Stats.wr, baseStats.wr, C)}  filtradas ${comb1Blk.length}/${base.length} (${(comb1Blk.length/base.length*100).toFixed(0)}%)\n`);

  // Umbral ≥ 2: solo pasan señales perfectas (CLV y vol ambos positivos)
  const comb2Pass = base.filter(s => s.combined >= 2);
  const comb2Blk  = base.filter(s => s.combined < 2);
  console.log(wrLine(`COMB ≥2 pasan (sc=+1 y sv=+1)`, comb2Pass, C));
  process.stdout.write(`  Δ WR vs base (≥2): ${delta(wr(comb2Pass).wr, baseStats.wr, C)}  filtradas ${comb2Blk.length}/${base.length} (${(comb2Blk.length/base.length*100).toFixed(0)}%)  N_pasan=${comb2Pass.length}\n`);

  // ── Sección 4: Distancia de pullback ─────────────────────────────────────
  console.log(`\n${C.bold}  ── PULLBACK DISTANCE (pts RSI desde peak1) ─────────────────────────${C.reset}`);
  console.log(`  ${C.dim}¿Entrar antes o después del pullback completo?${C.reset}`);
  console.log(wrLine(`Pullback < 10pts (entrada temprana)`, base.filter(s=>s.pullbackPts<10), C));
  console.log(wrLine(`Pullback 10–15pts (medio)`, base.filter(s=>s.pullbackPts>=10&&s.pullbackPts<15), C));
  console.log(wrLine(`Pullback ≥ 15pts (entrada tardía, RSI muy bajo)`, base.filter(s=>s.pullbackPts>=15), C));

  // ── Resumen mejores combinaciones ─────────────────────────────────────────
  console.log(`\n${C.bold}  ── RESUMEN: mejores filtros para ${symbol} ${direction} ────────────────────${C.reset}`);
  const candidates = [
    { label: 'BASE (sin filtro)', subset: base },
    { label: 'CLV ≥0',           subset: clvPass },
    { label: 'VOL ≥0',           subset: volPass },
    { label: 'COMB ≥0',          subset: comb0Pass },
    { label: 'COMB ≥1',          subset: comb1Pass },
    { label: 'COMB ≥2',          subset: comb2Pass },
    { label: 'Pullback < 10pts', subset: base.filter(s=>s.pullbackPts<10) },
    { label: 'Pullback ≥ 15pts', subset: base.filter(s=>s.pullbackPts>=15) },
  ];
  const sorted = [...candidates].sort((a,b) => {
    const wa = wr(a.subset); const wb = wr(b.subset);
    if (isNaN(wa.wr) || wa.n < 10) return 1;
    if (isNaN(wb.wr) || wb.n < 10) return -1;
    return wb.wr - wa.wr;
  });
  console.log(`  ${'Filtro'.padEnd(20)} ${'N'.padStart(4)} ${'TP'.padStart(4)} ${'SL'.padStart(4)} ${'WR'.padStart(8)} ${'Δ base'.padStart(8)} ${'Filtrado'.padStart(9)}`);
  console.log(`  ${'─'.repeat(65)}`);
  for (const c of sorted) {
    const r = wr(c.subset);
    if (r.n < 5) continue;
    const d = isNaN(r.wr) || isNaN(baseStats.wr) ? 0 : r.wr - baseStats.wr;
    const dc = d >= 0.02 ? C.green : d <= -0.02 ? C.red : C.yellow;
    const filtered = base.length - r.n;
    const wrStr = isNaN(r.wr) ? '  N/A  ' : (r.wr*100).toFixed(1)+'%';
    console.log(
      `  ${c.label.padEnd(20)} ${String(r.n).padStart(4)} ${String(r.tp).padStart(4)} ${String(r.sl).padStart(4)}` +
      ` ${String(wrStr).padStart(8)} ${dc}${(d>=0?'+':'')+(d*100).toFixed(1)+'pp'.padStart(8)}${C.reset}` +
      ` ${String(filtered+'/'+base.length).padStart(9)}`
    );
  }

  return {
    symbol, direction,
    base: base.length, baseWR: baseStats.wr,
    bestLabel: sorted.find(c => wr(c.subset).n >= 10)?.label ?? 'N/A',
    bestWR: wr(sorted.find(c => wr(c.subset).n >= 10)?.subset ?? []).wr,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const dirs = DIR_ARG === 'BOTH' ? ['SHORT', 'LONG'] : [DIR_ARG];
  const C = { reset:'\x1b[0m', bold:'\x1b[1m', dim:'\x1b[2m', cyan:'\x1b[36m', yellow:'\x1b[33m', green:'\x1b[32m', red:'\x1b[31m' };
  const summaryRows = [];

  console.log(`${C.bold}${C.cyan}`);
  console.log('╔════════════════════════════════════════════════════════════════════╗');
  console.log('║  PEAK1 QUALITY BACKTEST v2 — CLV + Vol combinados (sin obRatio)   ║');
  console.log(`║  Período: ${DAYS} días  |  Entrada: PULLBACK_FOUND (= producción)       ║`);
  console.log('╚════════════════════════════════════════════════════════════════════╝');
  console.log(`${C.reset}`);

  for (const symbol of SYMBOLS) {
    process.stdout.write(`${C.cyan}  Fetching ${symbol} ${DAYS}d...${C.reset} `);
    let candles;
    try { candles = await fetchAllKlines(symbol, DAYS); }
    catch(e) { console.error(`Error: ${e.message}`); continue; }
    const d0 = new Date(candles[0].openTime).toISOString().slice(0,10);
    const d1 = new Date(candles.at(-1).openTime).toISOString().slice(0,10);
    console.log(`${candles.length} velas (${d0} → ${d1})`);

    for (const dir of dirs) {
      const signals = await backtestSymbolDir(symbol, dir, candles);
      const row = reportSymbol(symbol, dir, signals);
      if (row) summaryRows.push(row);
    }
  }

  // Resumen global si hay múltiples símbolos
  if (summaryRows.length > 1) {
    console.log(`\n${C.bold}${C.cyan}${'═'.repeat(72)}${C.reset}`);
    console.log(`${C.bold}${C.cyan}  RESUMEN GLOBAL — mejor filtro por símbolo${C.reset}`);
    console.log(`${C.bold}${C.cyan}${'═'.repeat(72)}${C.reset}`);
    console.log(`  ${'Símbolo'.padEnd(12)} ${'Dir'.padEnd(6)} ${'N'.padStart(4)} ${'WR base'.padStart(9)} ${'Mejor filtro'.padEnd(20)} ${'WR mejor'.padStart(9)} ${'Δ'.padStart(8)}`);
    console.log(`  ${'─'.repeat(72)}`);
    for (const r of summaryRows) {
      const d = isNaN(r.bestWR)||isNaN(r.baseWR) ? 0 : r.bestWR - r.baseWR;
      const dc = d >= 0.02 ? C.green : d <= -0.02 ? C.red : C.yellow;
      console.log(
        `  ${r.symbol.padEnd(12)} ${r.direction.padEnd(6)} ${String(r.base).padStart(4)}` +
        ` ${String((r.baseWR*100).toFixed(1)+'%').padStart(9)}` +
        ` ${r.bestLabel.padEnd(20)}` +
        ` ${String(isNaN(r.bestWR)?'N/A':(r.bestWR*100).toFixed(1)+'%').padStart(9)}` +
        ` ${dc}${(d>=0?'+':'')+(d*100).toFixed(1)+'pp'}${C.reset}`
      );
    }
  }
  console.log('\n');
}

main().catch(e => { console.error('Error fatal:', e); process.exit(1); });
