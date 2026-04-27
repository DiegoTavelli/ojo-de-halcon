/**
 * Backtest — Grid Volatilidad | Config exacta bot activo
 *
 * Parámetros fijos (igual que el bot en producción):
 *   Rango:    ~15% simétrico (±7.5% desde entrada)
 *   Grids:    30 | Geométrico | ~0.46% por grid
 *   Leverage: 20x | Isolated
 *   Capital:  $200
 *   SL:       -$20 PnL total (realizado + no realizado)
 *   TP:       +$50 PnL total (realizado + no realizado)
 *   Tiempo:   sin límite (safety net 30 días)
 *
 * Diferencia clave vs V7 (experiments/):
 *   V7    → salida por precio (vela cierra fuera del rango ±1%)
 *   Este  → salida por PnL total, exactamente como Binance Stop/TP por PnL
 *
 * Uso:
 *   node backtest_2026-04.cjs
 *   node backtest_2026-04.cjs --symbol=DOGEUSDT
 *   node backtest_2026-04.cjs --symbol=SOLUSDT --capital=274 --leverage=20
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL    = (arg('symbol')   || 'BNBUSDT').toUpperCase();
const CAPITAL   = parseFloat(arg('capital')  || '200');
const LEVERAGE  = parseFloat(arg('leverage') || '20');
const GRIDS     = parseInt(  arg('grids')    || '30');
const RANGE_PCT = parseFloat(arg('range')    || '0.1507'); // 589–685 sobre ~637 = 15.07%
const SL_PNL    = parseFloat(arg('sl')       || '-20');    // PnL total en USD
const TP_PNL    = parseFloat(arg('tp')       || '50');     // PnL total en USD
const FEE_RT    = 0.0008;   // 0.04% round trip (maker ambos lados)
const MAX_HOURS = 720;      // Safety net: 30 días sin SL ni TP

// Filtros de detección 15m (mismo que V7)
const RSI_MIN      = 35;
const RSI_MAX      = 65;
const ER_MAX       = 0.15;
const CHG_LOOKBACK = 96;   // 24h en velas 15m
const CHG_MAX      = 0.05;
const MIN_NEUTRAL  = 8;    // 2h de RSI neutral consecutivo
const MIN_BETWEEN  = Math.ceil(MAX_HOURS * 4);

const GRID_SPACING     = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL   = CAPITAL * LEVERAGE;
const NOTIONAL_GRID    = NOTIONAL_TOTAL / GRIDS;
const PROFIT_CYCLE_NET = GRID_SPACING * NOTIONAL_GRID - FEE_RT * NOTIONAL_GRID;
const LIQ_DISTANCE_PCT = (1 / LEVERAGE) - 0.005; // ~4.5% para 20x

// ─── API ──────────────────────────────────────────────────────────────────────
const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

function get(urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); }
    );
    req.on('error', reject); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime; let calls = 0;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get(`/fapi/v1/klines?${p}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch); calls++;
    if (calls % 20 === 0) process.stdout.write(`  ${all.length} velas...\r`);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return rsi;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) avgGain += d/period; else avgLoss -= d/period;
  }
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100/(1 + avgGain/avgLoss);
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    avgGain = (avgGain*(period-1) + Math.max(d,0))/period;
    avgLoss = (avgLoss*(period-1) + Math.max(-d,0))/period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100/(1 + avgGain/avgLoss);
  }
  return rsi;
}

function calcER(closes, n = 20) {
  const er = new Array(closes.length).fill(null);
  for (let i = n; i < closes.length; i++) {
    const net = Math.abs(closes[i] - closes[i-n]);
    let path = 0;
    for (let j = i-n+1; j <= i; j++) path += Math.abs(closes[j] - closes[j-1]);
    er[i] = path === 0 ? 0 : net/path;
  }
  return er;
}

function calcATRpct(klines, period = 14) {
  const atr = new Array(klines.length).fill(null);
  let prev = null;
  for (let i = 1; i < klines.length; i++) {
    const h=parseFloat(klines[i][2]), l=parseFloat(klines[i][3]), p=parseFloat(klines[i-1][4]);
    const tr = Math.max(h-l, Math.abs(h-p), Math.abs(l-p));
    if (i < 14) continue;
    if (i === period) {
      let s = 0;
      for (let j=1; j<=period; j++) {
        const hj=parseFloat(klines[j][2]),lj=parseFloat(klines[j][3]),pj=parseFloat(klines[j-1][4]);
        s += Math.max(hj-lj,Math.abs(hj-pj),Math.abs(lj-pj));
      }
      prev = s/period;
    } else if (prev !== null) {
      prev = (prev*(period-1)+tr)/period;
    }
    if (prev !== null) atr[i] = prev/parseFloat(klines[i][4]);
  }
  return atr;
}

function score(erVal, rsiVal, chg24Val, atrVal) {
  const erScore  = Math.round((1 - Math.min(erVal / ER_MAX, 1)) * 40);
  const rsiScore = Math.round((1 - Math.min(Math.abs(rsiVal - 50) / 15, 1)) * 30);
  const chgScore = Math.round((1 - Math.min(chg24Val / CHG_MAX, 1)) * 20);
  const atrScore = Math.round(Math.min((atrVal || 0) / 0.04, 1) * 10);
  return { total: erScore + rsiScore + chgScore + atrScore, erScore, rsiScore, chgScore, atrScore };
}

// ─── Simulación — salida por PnL (exacto a Binance Stop/TP por PnL) ──────────
function simulateGrid(klines, entryIdx) {
  const entry = parseFloat(klines[entryIdx][4]);
  const rMin  = entry * (1 - RANGE_PCT / 2);
  const rMax  = entry * (1 + RANGE_PCT / 2);
  const maxC  = Math.ceil(MAX_HOURS * 4);
  let realized = 0, candlesRun = 0;

  for (let i = entryIdx + 1; i < klines.length && candlesRun < maxC; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    // Ciclos realizados dentro del rango en esta vela
    if (high > low) {
      realized += Math.floor((high - low) / entry / GRID_SPACING) * PROFIT_CYCLE_NET;
    }

    // PnL no realizado: posiciones abiertas acumuladas
    // Si precio < entrada → longs acumulados hacia abajo (pérdida)
    // Si precio > entrada → shorts acumulados hacia arriba (pérdida)
    const pos      = Math.max(0, Math.min(1, (close - rMin) / (rMax - rMin)));
    const longFrac = pos < 0.5 ? (0.5 - pos) * 2 : 0;
    const shrtFrac = pos > 0.5 ? (pos - 0.5) * 2 : 0;
    const unreal   = close < entry
      ? -(longFrac * NOTIONAL_TOTAL * 0.5 * (entry - close) / entry)
      : -(shrtFrac * NOTIONAL_TOTAL * 0.5 * (close - entry) / entry);

    const total = realized + unreal;

    // ── Salidas por PnL total (igual que Binance) ──
    if (total <= SL_PNL) return { realized, total, candlesRun, exit: 'sl_pnl',   entry, rMin, rMax };
    if (total >= TP_PNL) return { realized, total, candlesRun, exit: 'tp_pnl',   entry, rMin, rMax };

    // ── Safety: liquidación aproximada si el precio sale demasiado del rango ──
    if (close < rMin * (1 - LIQ_DISTANCE_PCT)) return { realized, total, candlesRun, exit: 'liq_low',  entry, rMin, rMax };
    if (close > rMax * (1 + LIQ_DISTANCE_PCT)) return { realized, total, candlesRun, exit: 'liq_high', entry, rMin, rMax };
  }

  // Safety net: tiempo máximo
  const lc   = parseFloat(klines[Math.min(entryIdx + candlesRun, klines.length - 1)][4]);
  const posF = Math.max(0, Math.min(1, (lc - rMin) / (rMax - rMin)));
  const lfF  = posF < 0.5 ? (0.5 - posF) * 2 : 0;
  const sfF  = posF > 0.5 ? (posF - 0.5) * 2 : 0;
  const unF  = lc < entry
    ? -(lfF * NOTIONAL_TOTAL * 0.5 * (entry - lc) / entry)
    : -(sfF * NOTIONAL_TOTAL * 0.5 * (lc - entry) / entry);
  return { realized, total: realized + unF, candlesRun, exit: 'max_time', entry, rMin, rMax };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nDescargando ${SYMBOL} 15m...`);
  const klines = await fetchAll(SYMBOL, '15m', new Date('2022-08-01').getTime());
  console.log(`\n${klines.length} velas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  const rsi    = calcRSI(closes, 14);
  const er     = calcER(closes, 20);
  const atr    = calcATRpct(klines, 14);

  const results = []; let lastExit = 0;
  const candidateScores = [];

  for (let i = 100; i < klines.length - MIN_BETWEEN - 1; i++) {
    if (i < lastExit || !rsi[i] || !er[i]) continue;

    let streak = 0;
    for (let j = i - MIN_NEUTRAL + 1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;
    if (er[i] > ER_MAX) continue;

    const chg24 = i >= CHG_LOOKBACK
      ? Math.abs((closes[i] - closes[i - CHG_LOOKBACK]) / closes[i - CHG_LOOKBACK])
      : 0;
    if (chg24 > CHG_MAX) continue;

    const sc  = score(er[i], rsi[i], chg24, atr[i] || 0);
    const sim = simulateGrid(klines, i);
    const date = new Date(parseInt(klines[i][0])).toISOString().slice(0, 10);

    results.push({
      date,
      entry:    sim.entry.toFixed(2),
      hours:    (sim.candlesRun / 4).toFixed(1),
      realized: sim.realized.toFixed(2),
      total:    sim.total.toFixed(2),
      exit:     sim.exit,
      score:    sc.total,
      er:       er[i].toFixed(3),
      rsi:      rsi[i].toFixed(1),
    });
    candidateScores.push(sc.total);
    lastExit = i + sim.candlesRun + 1;
  }

  const sorted = [...candidateScores].sort((a, b) => a - b);
  const q75    = sorted[Math.floor(sorted.length * 0.75)];

  const topResults    = results.filter(r => r.score >= q75);
  const bottomResults = results.filter(r => r.score <  q75);

  const stats = (rs) => {
    const wins   = rs.filter(r => parseFloat(r.total) > 0);
    const losses = rs.filter(r => parseFloat(r.total) <= 0);
    const pnl    = rs.reduce((s, r) => s + parseFloat(r.total), 0);
    const avgW   = wins.length   ? wins.reduce((s,r) => s + parseFloat(r.total), 0) / wins.length   : 0;
    const avgL   = losses.length ? losses.reduce((s,r) => s + parseFloat(r.total), 0) / losses.length : 0;
    return {
      n:   rs.length,
      wr:  rs.length ? (wins.length / rs.length * 100).toFixed(0) : 0,
      pnl: pnl.toFixed(2),
      ppt: rs.length ? (pnl / rs.length).toFixed(2) : '0',
      ratio: avgL !== 0 ? Math.abs(avgW / avgL).toFixed(2) : '∞',
      avgW: avgW.toFixed(2),
      avgL: avgL.toFixed(2),
    };
  };

  const sAll = stats(results);
  const sTop = stats(topResults);
  const sBot = stats(bottomResults);
  const byExit = results.reduce((a, r) => { a[r.exit] = (a[r.exit] || 0) + 1; return a; }, {});

  const yearsData = (new Date() - new Date('2022-08-01')) / (1000 * 60 * 60 * 24 * 365);

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` BACKTEST — Grid Volatilidad Config Exacta — ${SYMBOL} | ${LEVERAGE}x | SL${SL_PNL}/TP+${TP_PNL}`);
  console.log(` Rango: ${(RANGE_PCT*100).toFixed(1)}% | Grids: ${GRIDS} | Capital: $${CAPITAL} | Notional: $${NOTIONAL_TOTAL}`);
  console.log(` SL: -$${Math.abs(SL_PNL)} PnL total | TP: +$${TP_PNL} PnL total | Sin límite de tiempo`);
  console.log(` Liquidación estimada: -${(LIQ_DISTANCE_PCT*100).toFixed(1)}% desde entrada (isolated)`);
  console.log(`${'═'.repeat(70)}`);

  console.log(`\n RESULTADO GLOBAL (${yearsData.toFixed(1)} años de datos):`);
  console.log(`   Entradas:    ${sAll.n}  (~${(sAll.n/yearsData).toFixed(0)}/año | ~${(sAll.n/yearsData/12).toFixed(1)}/mes)`);
  console.log(`   Win rate:    ${sAll.wr}%`);
  console.log(`   PnL total:   ${parseFloat(sAll.pnl)>=0?'+':''}$${sAll.pnl}`);
  console.log(`   PnL/trade:   ${parseFloat(sAll.ppt)>=0?'+':''}$${sAll.ppt}`);
  console.log(`   Avg win:     +$${sAll.avgW}  |  Avg loss: -$${Math.abs(parseFloat(sAll.avgL)).toFixed(2)}`);
  console.log(`   Ratio:       ${sAll.ratio}x`);
  console.log(`   PnL/mes est: ~$${(parseFloat(sAll.pnl)/yearsData/12).toFixed(0)}`);
  console.log(`   Salidas:     ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);

  console.log(`\n IMPACTO DEL RANKING (top 25% score vs resto):`);
  console.log(`${'─'.repeat(70)}`);
  console.log(` ${'Métrica'.padEnd(18)} ${'Top 25% (score≥'+q75+')'.padEnd(24)} Resto`);
  console.log(`${'─'.repeat(70)}`);
  console.log(` ${'Entradas'.padEnd(18)} ${String(sTop.n).padEnd(24)} ${sBot.n}`);
  console.log(` ${'Win rate'.padEnd(18)} ${(sTop.wr+'%').padEnd(24)} ${sBot.wr}%`);
  console.log(` ${'PnL/trade'.padEnd(18)} ${((parseFloat(sTop.ppt)>=0?'+':'')+'$'+sTop.ppt).padEnd(24)} ${(parseFloat(sBot.ppt)>=0?'+':'')+'$'+sBot.ppt}`);
  console.log(` ${'Ratio'.padEnd(18)} ${(sTop.ratio+'x').padEnd(24)} ${sBot.ratio}x`);

  console.log(`\n${'─'.repeat(70)}`);
  console.log(` Detalle (últimas 30 entradas):`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'H'.padEnd(6)} ${'Score'.padEnd(7)} ${'Real.'.padEnd(9)} ${'PnL'.padEnd(10)} Salida`);
  results.slice(-30).forEach(r => {
    const p    = parseFloat(r.total);
    const star = r.score >= q75 ? '★' : ' ';
    console.log(` ${r.date.padEnd(12)} ${r.entry.padEnd(10)} ${r.hours.padEnd(6)} ${star}${String(r.score).padEnd(6)} $${parseFloat(r.realized).toFixed(2).padEnd(8)} ${((p>=0?'+':'')+'$'+Math.abs(p).toFixed(2)).padEnd(10)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(70)}\n`);
})();
