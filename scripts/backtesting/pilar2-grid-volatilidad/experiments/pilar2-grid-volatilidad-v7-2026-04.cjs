/**
 * Backtest Pilar 2 — Grid de Volatilidad V7
 *
 * Cambio vs V6: exits por precio en lugar de PnL
 *
 *   SL bajo: cierre cuando vela CIERRA por debajo de rMin - 1%
 *   SL alto: cierre cuando vela CIERRA por encima de rMax + 1%
 *   1% de buffer da aire para mechas sin activar el stop
 *   Tiempo máximo: 48h (safety net)
 *
 *   Sin SL/TP por PnL — la salida es por ruptura de rango o tiempo.
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v7-2026-04.cjs
 *   node pilar2-grid-volatilidad-v7-2026-04.cjs --symbol=ADAUSDT
 *   node pilar2-grid-volatilidad-v7-2026-04.cjs --leverage=10 --buffer=1.5
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL      = (arg('symbol')  || 'SOLUSDT').toUpperCase();
const CAPITAL     = parseFloat(arg('capital')  || '200');
const LEVERAGE    = parseFloat(arg('leverage') || '7');    // V6: 7x
const GRIDS       = parseInt(arg('grids')      || '30');
const RANGE_PCT   = parseFloat(arg('range')    || '0.15');
const MAX_HOURS   = parseFloat(arg('hours')    || '48');
const BUFFER_PCT  = parseFloat(arg('buffer')   || '1.0') / 100; // 1% fuera del rango
const FEE_RT      = 0.0008;

// Filtros detección 15m (sin ATR)
const RSI_MIN      = 35;
const RSI_MAX      = 65;
const ER_MAX       = 0.15;
const CHG_LOOKBACK = 96;   // 24h en velas 15m
const CHG_MAX      = 0.05;
const MIN_NEUTRAL  = 8;    // 2h de RSI neutral
const MIN_BETWEEN  = Math.ceil(MAX_HOURS * 4);

const GRID_SPACING     = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL   = CAPITAL * LEVERAGE;
const NOTIONAL_GRID    = NOTIONAL_TOTAL / GRIDS;
const PROFIT_CYCLE_NET = GRID_SPACING * NOTIONAL_GRID - FEE_RT * NOTIONAL_GRID;

// Sin límite de tiempo — la operación corre hasta SL o TP
const LIQ_DISTANCE_PCT = (1 / LEVERAGE) - 0.005; // ~13.8% para 7x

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

// ─── Scoring de candidatos ────────────────────────────────────────────────────
function score(erVal, rsiVal, chg24Val, atrVal) {
  const erScore  = Math.round((1 - Math.min(erVal / ER_MAX, 1)) * 40);
  const rsiScore = Math.round((1 - Math.min(Math.abs(rsiVal - 50) / 15, 1)) * 30);
  const chgScore = Math.round((1 - Math.min(chg24Val / CHG_MAX, 1)) * 20);
  const atrScore = Math.round(Math.min((atrVal || 0) / 0.04, 1) * 10);
  return { total: erScore + rsiScore + chgScore + atrScore, erScore, rsiScore, chgScore, atrScore };
}

// ─── Simulación ───────────────────────────────────────────────────────────────
function simulateGrid(klines, entryIdx) {
  const entry   = parseFloat(klines[entryIdx][4]);
  const rMin    = entry * (1 - RANGE_PCT/2);
  const rMax    = entry * (1 + RANGE_PCT/2);
  const stopLow = rMin * (1 - BUFFER_PCT);  // 1% bajo el piso del rango
  const stopHi  = rMax * (1 + BUFFER_PCT);  // 1% sobre el techo del rango
  const maxC    = Math.ceil(MAX_HOURS * 4);
  let realized = 0, candlesRun = 0;

  for (let i = entryIdx+1; i < klines.length && candlesRun < maxC; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    if (high > low) {
      realized += Math.floor((high-low)/entry/GRID_SPACING) * PROFIT_CYCLE_NET;
    }

    // Unrealized: posiciones abiertas cuando precio está fuera del centro
    const pos      = Math.max(0, Math.min(1, (close-rMin)/(rMax-rMin)));
    const longFrac = pos < 0.5 ? (0.5-pos)*2 : 0;
    const unreal   = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(close-entry)/entry);
    const total    = realized + unreal;

    // Exit por precio: vela cierra fuera del rango + buffer
    if (close < stopLow) return { realized, total, candlesRun, exit:'sl_low',  entry, rMin, rMax, stopLow, stopHi };
    if (close > stopHi)  return { realized, total, candlesRun, exit:'sl_high', entry, rMin, rMax, stopLow, stopHi };
  }

  const lc  = parseFloat(klines[Math.min(entryIdx+candlesRun, klines.length-1)][4]);
  const pos = Math.max(0, Math.min(1, (lc-rMin)/(rMax-rMin)));
  const lf  = pos < 0.5 ? (0.5-pos)*2 : 0;
  const un  = -(lf * NOTIONAL_TOTAL * 0.5 * Math.abs(lc-entry)/entry);
  return { realized, total: realized+un, candlesRun, exit:'max_time', entry, rMin, rMax, stopLow, stopHi };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nDescargando ${SYMBOL} 15m...`);
  const klines = await fetchAll(SYMBOL, '15m', new Date('2022-08-01').getTime());
  console.log(`\n${klines.length} velas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  const rsi = calcRSI(closes, 14);
  const er  = calcER(closes, 20);
  const atr = calcATRpct(klines, 14);

  const results = []; let lastExit = 0;
  // Guardar scores por entrada para análisis de candidatos
  const candidateScores = [];

  for (let i = 100; i < klines.length - MIN_BETWEEN - 1; i++) {
    if (i < lastExit || !rsi[i] || !er[i]) continue;

    let streak = 0;
    for (let j = i-MIN_NEUTRAL+1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;
    if (er[i] > ER_MAX) continue;

    const chg24 = i >= CHG_LOOKBACK
      ? Math.abs((closes[i] - closes[i-CHG_LOOKBACK]) / closes[i-CHG_LOOKBACK])
      : 0;
    if (chg24 > CHG_MAX) continue;

    const sc  = score(er[i], rsi[i], chg24, atr[i] || 0);
    const sim = simulateGrid(klines, i);
    const date = new Date(parseInt(klines[i][0])).toISOString().slice(0,10);

    results.push({
      date, entry: sim.entry.toFixed(2),
      hours: (sim.candlesRun/4).toFixed(1),
      realized: sim.realized.toFixed(2),
      total: sim.total.toFixed(2),
      exit: sim.exit,
      score: sc.total,
      er: er[i].toFixed(3), rsi: rsi[i].toFixed(1),
    });
    candidateScores.push(sc.total);
    lastExit = i + sim.candlesRun + 1;
  }

  // ─── Estadísticas por cuartil de score ───────────────────────────────────
  const sorted = [...candidateScores].sort((a,b) => a-b);
  const q75 = sorted[Math.floor(sorted.length * 0.75)];
  const topResults    = results.filter(r => r.score >= q75);
  const bottomResults = results.filter(r => r.score <  q75);

  const stats = (rs) => {
    const wins = rs.filter(r => parseFloat(r.total) > 0);
    const pnl  = rs.reduce((s,r) => s + parseFloat(r.total), 0);
    const avgW = wins.length ? wins.reduce((s,r) => s+parseFloat(r.total),0)/wins.length : 0;
    const avgL_arr = rs.filter(r => parseFloat(r.total) <= 0);
    const avgL = avgL_arr.length ? avgL_arr.reduce((s,r) => s+parseFloat(r.total),0)/avgL_arr.length : 0;
    return {
      n: rs.length, wr: rs.length ? (wins.length/rs.length*100).toFixed(0) : 0,
      pnl: pnl.toFixed(2), ppt: rs.length ? (pnl/rs.length).toFixed(2) : '0',
      ratio: avgL !== 0 ? Math.abs(avgW/avgL).toFixed(2) : '∞',
    };
  };

  const sAll  = stats(results);
  const sTop  = stats(topResults);
  const sBot  = stats(bottomResults);
  const byExit = results.reduce((a,r) => { a[r.exit]=(a[r.exit]||0)+1; return a; }, {});

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` BACKTEST V7 — Grid Volatilidad — ${SYMBOL} | ${LEVERAGE}x leverage`);
  console.log(` Detección + simulación: 15m | Stop precio ±${(BUFFER_PCT*100).toFixed(1)}% fuera del rango | Max ${MAX_HOURS}h`);
  console.log(` Liquidación aprox: -${(LIQ_DISTANCE_PCT*100).toFixed(1)}% del precio de entrada (isolated)`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`\n RESULTADO GLOBAL:`);
  console.log(`   Entradas:    ${sAll.n}  (~${(sAll.n/3.75).toFixed(0)}/año | ~${(sAll.n/3.75/12).toFixed(0)}/mes)`);
  console.log(`   Win rate:    ${sAll.wr}%`);
  console.log(`   PnL total:   ${parseFloat(sAll.pnl)>=0?'+':''}$${sAll.pnl}`);
  console.log(`   PnL/trade:   ${parseFloat(sAll.ppt)>=0?'+':''}$${sAll.ppt}`);
  console.log(`   Ratio:       ${sAll.ratio}x`);
  console.log(`   Salidas:     ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);

  console.log(`\n IMPACTO DEL RANKING (top 25% score vs resto):`);
  console.log(`${'─'.repeat(70)}`);
  console.log(` ${'Métrica'.padEnd(18)} ${'Top 25% (score≥'+q75+')'.padEnd(24)} Resto`);
  console.log(`${'─'.repeat(70)}`);
  console.log(` ${'Entradas'.padEnd(18)} ${String(sTop.n).padEnd(24)} ${sBot.n}`);
  console.log(` ${'Win rate'.padEnd(18)} ${(sTop.wr+'%').padEnd(24)} ${sBot.wr}%`);
  console.log(` ${'PnL/trade'.padEnd(18)} ${((parseFloat(sTop.ppt)>=0?'+':'')+'$'+sTop.ppt).padEnd(24)} ${(parseFloat(sBot.ppt)>=0?'+':'')+'$'+sBot.ppt}`);
  console.log(` ${'Ratio'.padEnd(18)} ${(sTop.ratio+'x').padEnd(24)} ${sBot.ratio}x`);

  console.log(`\n CÓMO USAR EL RANKING EN TIEMPO REAL:`);
  console.log(`${'─'.repeat(70)}`);
  console.log(` Cuando Claude analice candidatos del día, los rankea 0–100:`);
  console.log(`   ER bajo    (0–40pts): cuanto más lateral el precio, mejor`);
  console.log(`   RSI ~50    (0–30pts): más neutral, más centrado en el rango`);
  console.log(`   CHG24 ~0%  (0–20pts): sin tendencia en las últimas 24h`);
  console.log(`   ATR alto   (0–10pts): más movimiento intradiario = más ciclos`);
  console.log(` Priorizar candidatos con score ≥ ${q75}. Max 5 bots simultáneos.`);

  console.log(`\n${'─'.repeat(70)}`);
  console.log(` Detalle (últimas 30 entradas):`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'H'.padEnd(5)} ${'Score'.padEnd(7)} ${'Real.'.padEnd(9)} ${'PnL'.padEnd(10)} Salida`);
  results.slice(-30).forEach(r => {
    const p = parseFloat(r.total);
    const star = r.score >= q75 ? '★' : ' ';
    console.log(` ${r.date.padEnd(12)} ${r.entry.padEnd(10)} ${r.hours.padEnd(5)} ${star}${String(r.score).padEnd(6)} $${parseFloat(r.realized).toFixed(2).padEnd(8)} ${((p>=0?'+':'')+'$'+Math.abs(p).toFixed(2)).padEnd(10)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(70)}\n`);
})();
