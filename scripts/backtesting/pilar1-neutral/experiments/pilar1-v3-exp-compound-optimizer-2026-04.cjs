/**
 * Backtest Pilar 1 — V3 Compound Optimizer
 *
 * Objetivo: encontrar el trigger de compounding óptimo.
 * Corre el mismo modelo para múltiples valores de COMPOUND_TRIG
 * y compara capital final, número de compounds y pérdidas.
 *
 * Uso:
 *   node pilar1-v3-compound-optimizer.cjs
 *   node pilar1-v3-compound-optimizer.cjs --capital=100 --injection=50
 *
 * Triggers testeados: $5, $10, $14, $25, $50, $75, $100, $150, $200
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros fijos del grid ────────────────────────────────────────────────
const LEVERAGE     = 3;
const GRIDS        = 60;
const RANGE_PCT    = 0.40;
const GRID_SPACING = RANGE_PCT / GRIDS;
const PROFIT_CYCLE = 0.41;
const CAPITAL_REF  = 1500;
const SHIFT_UPPER  = 0.80;
const SHIFT_LOWER  = 0.20;
const SHIFT_PCT    = 0.15;
const BTC_7D_MIN   = 0.05;
const BTC_BULL_MAX = 0.35;
const BTC_BEAR_MAX = -0.28;

// ─── Triggers a testear ───────────────────────────────────────────────────────
const TRIGGERS = [5, 10, 14, 25, 50, 75, 100, 150, 200];

// ─── CLI ──────────────────────────────────────────────────────────────────────
const argInj  = process.argv.find(a => a.startsWith('--injection='));
const MONTHLY_INJECTION = argInj ? parseFloat(argInj.split('=')[1]) : 0;
const argCap  = process.argv.find(a => a.startsWith('--capital='));
const INITIAL_CAPITAL   = argCap ? parseFloat(argCap.split('=')[1]) : CAPITAL_REF;

// ─── API ──────────────────────────────────────────────────────────────────────
function get(urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      res => {
        let data = '';
        res.on('data', c => (data += c));
        res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = [];
  let from = startTime;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get(`/fapi/v1/klines?${p}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const monthKey = ts => {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

const buildBtcMonthMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos    = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

// ─── Simulación con trigger configurable ─────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, injection, compoundTrig) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital     = INITIAL_CAPITAL;
  let active      = false;
  let rMin = 0, rMax = 0;
  let pendingGain = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  let totalGain = 0, totalLoss = 0, totalCompounds = 0, totalShifts = 0;

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      currentMonth = month;
      if (injection > 0) capital += injection;
    }

    const btcIdx       = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      totalShifts++;
      continue;
    }

    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_7D_MIN) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      totalShifts++;
      continue;
    }

    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        totalLoss += loss;
        capital    = Math.max(capital - loss, 0);
      }
      active = false;
      continue;
    }

    const gain   = candleGain(candle, rMin, rMax, capital);
    totalGain   += gain;
    pendingGain += gain;

    if (pendingGain >= compoundTrig) {
      capital    += pendingGain;
      pendingGain = 0;
      totalCompounds++;
    }
  }

  return {
    capFinal:   capital + pendingGain,
    totalGain,
    totalLoss,
    compounds:  totalCompounds,
    shifts:     totalShifts,
  };
}

// ─── Formateo ─────────────────────────────────────────────────────────────────
const fmtUSD = n => {
  if (n >= 1e6)  return `$${(n / 1e6).toFixed(3)}M`;
  if (n >= 1000) return `$${n.toLocaleString('en', { maximumFractionDigits: 0 })}`;
  return `$${n.toFixed(2)}`;
};

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('━'.repeat(70));
  console.log(' BACKTEST PILAR 1 — V3 Compound Optimizer');
  console.log(` Capital inicial: $${INITIAL_CAPITAL}/bot | Inyección: $${MONTHLY_INJECTION}/bot/mes`);
  console.log(` Triggers testeados: ${TRIGGERS.map(t => '$' + t).join(', ')}`);
  console.log('━'.repeat(70));

  const START = new Date('2022-08-01').getTime();

  process.stdout.write('Descargando datos...');
  const [solKlines, adaKlines, btcKlines, btcMonthly] = await Promise.all([
    fetchAll('SOLUSDT', '4h', START),
    fetchAll('ADAUSDT', '4h', START),
    fetchAll('BTCUSDT', '4h', START),
    fetchAll('BTCUSDT', '1M', START),
  ]);
  console.log(` OK (${solKlines.length} velas)\n`);

  const btcMonthMap = buildBtcMonthMap(btcMonthly);
  const startTs     = new Date('2022-08-01').getTime();

  // ─── Tabla por par ──────────────────────────────────────────────────────────
  const W = 72;
  const header = () => {
    console.log('─'.repeat(W));
    console.log(
      'TRIGGER'.padEnd(9) +
      'CAP.FINAL'.padStart(14) +
      'GANANCIA'.padStart(13) +
      'PÉRDIDAS'.padStart(12) +
      'COMPOUNDS'.padStart(11) +
      'SHIFTS'.padStart(8) +
      'MULTIP.'.padStart(9)
    );
    console.log('─'.repeat(W));
  };

  const results = { SOL: [], ADA: [], combined: [] };

  // Correr simulaciones
  for (const trig of TRIGGERS) {
    const sol = simulate(solKlines, btcKlines, btcMonthMap, startTs, MONTHLY_INJECTION, trig);
    const ada = simulate(adaKlines, btcKlines, btcMonthMap, startTs, MONTHLY_INJECTION, trig);
    const totInj = (44 * MONTHLY_INJECTION * 2);
    const totInvested = INITIAL_CAPITAL * 2 + totInj;
    results.SOL.push({ trig, ...sol });
    results.ADA.push({ trig, ...sol });
    results.combined.push({
      trig,
      capFinal:   sol.capFinal + ada.capFinal,
      totalGain:  sol.totalGain + ada.totalGain,
      totalLoss:  sol.totalLoss + ada.totalLoss,
      compounds:  sol.compounds + ada.compounds,
      shifts:     sol.shifts + ada.shifts,
      multiplier: (sol.capFinal + ada.capFinal) / totInvested,
    });
  }

  // ─── Tabla SOLUSDT ──────────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' SOLUSDT — Capital final por trigger de compounding');
  header();

  const solSims = [];
  for (const trig of TRIGGERS) {
    const r = simulate(solKlines, btcKlines, btcMonthMap, startTs, MONTHLY_INJECTION, trig);
    solSims.push({ trig, ...r });
  }
  const solBest = Math.max(...solSims.map(r => r.capFinal));
  solSims.forEach(r => {
    const marker = r.capFinal === solBest ? ' ★' : '';
    console.log(
      `$${r.trig}`.padEnd(9) +
      fmtUSD(r.capFinal).padStart(14) +
      fmtUSD(r.totalGain).padStart(13) +
      fmtUSD(r.totalLoss).padStart(12) +
      String(r.compounds).padStart(11) +
      String(r.shifts).padStart(8) +
      `${(r.capFinal / INITIAL_CAPITAL).toFixed(1)}x`.padStart(9) +
      marker
    );
  });
  console.log('─'.repeat(W));

  // ─── Tabla ADAUSDT ──────────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' ADAUSDT — Capital final por trigger de compounding');
  header();

  const adaSims = [];
  for (const trig of TRIGGERS) {
    const r = simulate(adaKlines, btcKlines, btcMonthMap, startTs, MONTHLY_INJECTION, trig);
    adaSims.push({ trig, ...r });
  }
  const adaBest = Math.max(...adaSims.map(r => r.capFinal));
  adaSims.forEach(r => {
    const marker = r.capFinal === adaBest ? ' ★' : '';
    console.log(
      `$${r.trig}`.padEnd(9) +
      fmtUSD(r.capFinal).padStart(14) +
      fmtUSD(r.totalGain).padStart(13) +
      fmtUSD(r.totalLoss).padStart(12) +
      String(r.compounds).padStart(11) +
      String(r.shifts).padStart(8) +
      `${(r.capFinal / INITIAL_CAPITAL).toFixed(1)}x`.padStart(9) +
      marker
    );
  });
  console.log('─'.repeat(W));

  // ─── Tabla COMBINADA ────────────────────────────────────────────────────────
  const totInj      = 44 * MONTHLY_INJECTION * 2;
  const totInvested = INITIAL_CAPITAL * 2 + totInj;

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' COMBINADO (SOL + ADA) — Capital final por trigger');
  console.log(` Total invertido: $${totInvested.toLocaleString()} ($${INITIAL_CAPITAL*2} inicial + $${totInj} inyectado)`);
  header();

  const combBest = Math.max(...solSims.map((s, i) => s.capFinal + adaSims[i].capFinal));
  solSims.forEach((sol, i) => {
    const ada  = adaSims[i];
    const comb = sol.capFinal + ada.capFinal;
    const mult = (comb / totInvested).toFixed(1);
    const marker = comb === combBest ? ' ★ ÓPTIMO' : '';
    console.log(
      `$${sol.trig}`.padEnd(9) +
      fmtUSD(comb).padStart(14) +
      fmtUSD(sol.totalGain + ada.totalGain).padStart(13) +
      fmtUSD(sol.totalLoss + ada.totalLoss).padStart(12) +
      String(sol.compounds + ada.compounds).padStart(11) +
      String(sol.shifts + ada.shifts).padStart(8) +
      `${mult}x`.padStart(9) +
      marker
    );
  });
  console.log('─'.repeat(W));

  // ─── Conclusión ─────────────────────────────────────────────────────────────
  const bestIdx    = solSims.reduce((bi, r, i) =>
    (solSims[i].capFinal + adaSims[i].capFinal) > (solSims[bi].capFinal + adaSims[bi].capFinal) ? i : bi, 0);
  const bestTrig   = TRIGGERS[bestIdx];
  const bestComb   = solSims[bestIdx].capFinal + adaSims[bestIdx].capFinal;
  const stableTrig = TRIGGERS.indexOf(50);
  const stableComb = solSims[stableTrig].capFinal + adaSims[stableTrig].capFinal;
  const diff       = bestComb - stableComb;
  const diffPct    = ((diff / stableComb) * 100).toFixed(1);

  console.log(`\n${'━'.repeat(70)}`);
  console.log(' CONCLUSIÓN');
  console.log('━'.repeat(70));
  console.log(` Trigger óptimo encontrado: $${bestTrig}`);
  console.log(` Capital combinado con $${bestTrig}: ${fmtUSD(bestComb)}`);
  console.log(` Capital combinado con $50:  ${fmtUSD(stableComb)}`);
  if (diff > 0) {
    console.log(` Diferencia vs $50: +${fmtUSD(diff)} (+${diffPct}%)`);
  } else {
    console.log(` Diferencia vs $50: ${fmtUSD(diff)} (${diffPct}%)`);
  }
  console.log(` Compounds con $${bestTrig}: ${solSims[bestIdx].compounds + adaSims[bestIdx].compounds}`);
  console.log(` Compounds con $50:  ${solSims[stableTrig].compounds + adaSims[stableTrig].compounds}`);
  console.log('━'.repeat(70));
})();
