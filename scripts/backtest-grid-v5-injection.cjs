/**
 * Backtest Grid v5 — V2 + inyección mensual de $250/bot
 *
 * Idéntico a V2 en toda la lógica (shift reactivo, pérdidas reales, compounding $50).
 * Agrega: al inicio de cada nuevo mes, se suman $250 al capital activo del bot.
 * Simula el escenario donde el trader reinvierte $500/mes ($250 por par).
 *
 * Comparación directa: mismos puntos de entrada que V2, muestra delta por inyección.
 *
 * Script: scripts/backtest-grid-v5-injection.cjs
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros del grid ──────────────────────────────────────────────────────
const CAPITAL        = 1500;
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;
const COMPOUND_TRIG  = 50;

const SHIFT_UPPER    = 0.80;
const SHIFT_LOWER    = 0.20;
const SHIFT_PCT      = 0.15;
const BTC_WEEKLY_MIN = 0.08;

const BTC_BULL_EXTREME = 0.35;
const BTC_BEAR_EXTREME = -0.28;

// ─── Inyección mensual ────────────────────────────────────────────────────────
const MONTHLY_INJECTION = 250;   // USD que el trader agrega por bot cada mes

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

// ─── Helpers (idénticos a V2) ─────────────────────────────────────────────────
const monthKey = ts => {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL);
};

const btcRolling = (btcKlines, idx, lookback = 84) => {
  const start = Math.max(0, idx - lookback);
  const pStart = parseFloat(btcKlines[start][1]);
  const pEnd   = parseFloat(btcKlines[idx][4]);
  return (pEnd - pStart) / pStart;
};

const btcMonthlyMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos = (exitPrice - rMin) / (rMax - rMin);

  if (pos >= 0.5) return 0;

  const longFraction  = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional  = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry      = (exitPrice + center) / 2;
  const pnlNotional   = longNotional * ((exitPrice - avgEntry) / avgEntry);
  return pnlNotional / LEVERAGE;
}

function findAnalogousEntries(btcMonthly, altMonthly) {
  const entries = [];
  const btcByMonth = {};
  const altByMonth = {};

  btcMonthly.forEach(k => {
    const key = monthKey(k[0]);
    btcByMonth[key] = {
      open: parseFloat(k[1]), close: parseFloat(k[4]),
      high: parseFloat(k[2]), low: parseFloat(k[3]),
      ts: parseInt(k[0]),
      pct: (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });

  altMonthly.forEach(k => {
    const key = monthKey(k[0]);
    altByMonth[key] = {
      open: parseFloat(k[1]), close: parseFloat(k[4]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
      ts: parseInt(k[0]),
    };
  });

  const months = Object.keys(btcByMonth).sort();

  for (let i = 3; i < months.length - 1; i++) {
    const m    = months[i];
    const prev1 = months[i - 1];
    const prev2 = months[i - 2];
    const prev3 = months[i - 3];

    const btcNow = btcByMonth[m];
    const btcP1  = btcByMonth[prev1];
    const btcP2  = btcByMonth[prev2];
    const altNow = altByMonth[m];

    if (!btcNow || !btcP1 || !btcP2 || !btcByMonth[prev3] || !altNow) continue;

    const btcCorrAccum = btcP1.pct + btcP2.pct + btcByMonth[prev3].pct;

    const isAnalogous =
      btcCorrAccum < -0.15 &&
      Math.abs(btcNow.pct) < 0.20 &&
      Math.abs(btcP1.pct) < 0.22 &&
      altNow.range < 0.35;

    if (isAnalogous) {
      entries.push({
        month: m, ts: btcNow.ts,
        btcPrice: btcNow.open, altPrice: altNow.open,
        btcPriorCorr: (btcCorrAccum * 100).toFixed(1),
        btcMonthRange: (btcNow.range * 100).toFixed(1),
        altMonthRange: (altNow.range * 100).toFixed(1),
      });
    }
  }
  return entries;
}

// ─── Simulación con inyección mensual ─────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, withCompound, monthlyInjection = 0) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital      = CAPITAL;
  let active       = false;
  let rMin = 0, rMax = 0;
  let totalGain    = 0;
  let totalLoss    = 0;
  let pendingGain  = 0;
  let compoundN    = 0;
  let shifts       = 0;
  let forcedCloses = 0;
  let reopens      = 0;
  let totalInjected = 0;

  const monthly    = {};
  const shiftLog   = [];
  const exitLog    = [];
  const capitalSnap = [{ month: monthKey(klines[startIdx][0]), capital }];

  let currentMonth = monthKey(klines[startIdx][0]);

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);
    const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling(btcKlines, btcIdx) : 0;

    // ── Inyección mensual al inicio de cada nuevo mes ─────────────────────────
    if (monthlyInjection > 0 && month !== currentMonth) {
      capital += monthlyInjection;
      totalInjected += monthlyInjection;
      currentMonth = month;
    }

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0, active: 0, total: 0, shifts: 0, injected: 0 };
    monthly[month].total++;
    if (month !== currentMonth) monthly[month].injected = (monthly[month].injected || 0) + monthlyInjection;

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_EXTREME && btcMonthMove > BTC_BEAR_EXTREME) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
        reopens++;
      }
      continue;
    }

    // ── Shift reactivo ────────────────────────────────────────────────────────
    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcWeekMove > BTC_WEEKLY_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      shifts++;
      monthly[month].shifts = (monthly[month].shifts || 0) + 1;
      shiftLog.push({ month, dir: '↑', price: price.toFixed(2), btcWeek: (btcWeekMove*100).toFixed(1) });
      continue;
    }

    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_WEEKLY_MIN) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      shifts++;
      monthly[month].shifts = (monthly[month].shifts || 0) + 1;
      shiftLog.push({ month, dir: '↓', price: price.toFixed(2), btcWeek: (btcWeekMove*100).toFixed(1) });
      continue;
    }

    // ── Salida forzada ────────────────────────────────────────────────────────
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_EXTREME || btcMonthMove < BTC_BEAR_EXTREME;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);

      if (pnl < 0) {
        totalLoss += Math.abs(pnl);
        monthly[month].loss += Math.abs(pnl);
        capital = Math.max(capital + pnl, 0);
        exitLog.push({
          month, exitPrice: exitPrice.toFixed(4),
          rMin: rMin.toFixed(4), rMax: rMax.toFixed(4),
          pnl: pnl.toFixed(2),
          reason: exitedRange ? 'salida de rango' : 'movimiento extremo BTC',
        });
      }

      active = false;
      forcedCloses++;
      continue;
    }

    // ── Ganancias de ciclos ───────────────────────────────────────────────────
    monthly[month].active++;
    const gain = candleGain(candle, rMin, rMax, capital);
    totalGain += gain;
    monthly[month].gain += gain;

    if (withCompound) {
      pendingGain += gain;
      if (pendingGain >= COMPOUND_TRIG) {
        capital += pendingGain;
        pendingGain = 0;
        compoundN++;
        const last = capitalSnap[capitalSnap.length - 1];
        if (last.month !== month) capitalSnap.push({ month, capital: Math.round(capital) });
      }
    }
  }

  return {
    totalGain, totalLoss,
    netGain: totalGain - totalLoss,
    finalCapital: capital + pendingGain,
    compoundN, shifts, forcedCloses, reopens,
    totalInjected, monthly, shiftLog, exitLog, capitalSnap,
  };
}

// ─── Reporte ──────────────────────────────────────────────────────────────────
function printSim(label, res) {
  console.log(`\n  ${label}`);
  console.log(`  Capital inicial:   $${CAPITAL.toLocaleString()}`);
  if (res.totalInjected > 0)
    console.log(`  Capital inyectado: $${res.totalInjected.toLocaleString()} ($${MONTHLY_INJECTION}/mes)`);
  console.log(`  Ganancia ciclos:   $${res.totalGain.toFixed(2)}`);
  if (res.totalLoss > 0)
    console.log(`  Pérdidas salidas:  -$${res.totalLoss.toFixed(2)}`);
  console.log(`  Ganancia NETA:     $${res.netGain.toFixed(2)}`);
  console.log(`  Capital final:     $${res.finalCapital.toFixed(2)}`);
  if (res.compoundN > 0)
    console.log(`  Reinversiones:     ${res.compoundN}`);
  console.log(`  Shifts aplicados:  ${res.shifts}`);
  console.log(`  Cierres forzados:  ${res.forcedCloses}`);
}

function printMonthly(monthly) {
  Object.entries(monthly)
    .filter(([, v]) => v.gain > 5 || v.loss > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([month, v]) => {
      const net = v.gain - v.loss;
      const bar = net > 0
        ? '█'.repeat(Math.min(Math.round(net / 20), 20))
        : '░'.repeat(Math.min(Math.round(v.loss / 20), 10));
      const lossStr  = v.loss > 0 ? `  ⚠️ -$${v.loss.toFixed(0)}` : '';
      const shiftStr = v.shifts > 0 ? ` [${v.shifts}↕]` : '';
      console.log(`  ${month}  neto $${net.toFixed(0).padStart(6)}  ${bar}${lossStr}${shiftStr}`);
    });
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START_ALL = new Date('2022-01-01').getTime();

  process.stdout.write('Descargando SOLUSDT 4h... ');
  const solKlines = await fetchAll('SOLUSDT', '4h', START_ALL);
  console.log(`${solKlines.length} velas`);

  process.stdout.write('Descargando ADAUSDT 4h... ');
  const adaKlines = await fetchAll('ADAUSDT', '4h', START_ALL);
  console.log(`${adaKlines.length} velas`);

  process.stdout.write('Descargando BTCUSDT 4h... ');
  const btcKlines = await fetchAll('BTCUSDT', '4h', START_ALL);
  console.log(`${btcKlines.length} velas`);

  process.stdout.write('Descargando mensuales BTC/SOL/ADA... ');
  const [btcMonthly, solMonthly, adaMonthly] = await Promise.all([
    fetchAll('BTCUSDT', '1M', START_ALL),
    fetchAll('SOLUSDT', '1M', START_ALL),
    fetchAll('ADAUSDT', '1M', START_ALL),
  ]);
  console.log('OK\n');

  const btcMonthMap = btcMonthlyMap(btcMonthly);

  const solEntries = findAnalogousEntries(btcMonthly, solMonthly);
  const adaEntries = findAnalogousEntries(btcMonthly, adaMonthly);

  const solStart = solEntries[0]?.ts;
  const adaStart = adaEntries[0]?.ts;

  if (!solStart || !adaStart) {
    console.error('No se encontraron puntos de entrada análogos.');
    return;
  }

  const solMonth = monthKey(solStart);
  const adaMonth = monthKey(adaStart);
  const solPrice = parseFloat(solKlines.find(k => parseInt(k[0]) >= solStart)?.[1] ?? '0');
  const adaPrice = parseFloat(adaKlines.find(k => parseInt(k[0]) >= adaStart)?.[1] ?? '0');

  console.log(`Entrada SOL: ${solMonth} @ $${solPrice.toFixed(2)}`);
  console.log(`Entrada ADA: ${adaMonth} @ $${adaPrice.toFixed(4)}\n`);

  const header = '='.repeat(68);

  // ── Sin inyección (V2 base) ────────────────────────────────────────────────
  console.log(header);
  console.log('REFERENCIA V2 — Sin inyección mensual (compounding $50 trigger)');
  console.log(header);

  const solBase = simulate(solKlines, btcKlines, btcMonthMap, solStart, true, 0);
  const adaBase = simulate(adaKlines, btcKlines, btcMonthMap, adaStart, true, 0);
  printSim('SOLUSDT:', solBase);
  printSim('ADAUSDT:', adaBase);

  const baseTotal = solBase.finalCapital + adaBase.finalCapital;
  const baseNet   = solBase.netGain + adaBase.netGain;
  const months    = Math.round((Date.now() - Math.min(solStart, adaStart)) / (30 * 24 * 3600 * 1000));
  console.log(`\n  ▶ Capital final combinado: $${baseTotal.toFixed(2)}`);
  console.log(`  ▶ Ganancia neta combinada: $${baseNet.toFixed(2)}`);

  // ── Con inyección $250/bot/mes ─────────────────────────────────────────────
  console.log(`\n${header}`);
  console.log(`V5 — Inyección $${MONTHLY_INJECTION}/bot/mes ($${MONTHLY_INJECTION * 2}/mes total)`);
  console.log(header);

  const solInj = simulate(solKlines, btcKlines, btcMonthMap, solStart, true, MONTHLY_INJECTION);
  const adaInj = simulate(adaKlines, btcKlines, btcMonthMap, adaStart, true, MONTHLY_INJECTION);
  printSim('SOLUSDT + inyección:', solInj);
  printSim('ADAUSDT + inyección:', adaInj);

  const injTotal   = solInj.finalCapital + adaInj.finalCapital;
  const injNet     = solInj.netGain + adaInj.netGain;
  const injInvested = solInj.totalInjected + adaInj.totalInjected;

  console.log(`\n  ▶ Capital final combinado: $${injTotal.toFixed(2)}`);
  console.log(`  ▶ Ganancia neta combinada: $${injNet.toFixed(2)}`);
  console.log(`  ▶ Capital inyectado total: $${injInvested.toFixed(2)}`);
  console.log(`  ▶ ROI sobre capital inyectado: ${((injNet / injInvested) * 100).toFixed(1)}%`);

  // ── Comparación ────────────────────────────────────────────────────────────
  console.log(`\n${header}`);
  console.log('COMPARACIÓN DIRECTA');
  console.log(header);

  const delta = injTotal - baseTotal;
  console.log(`\n  Capital final sin inyección: $${baseTotal.toFixed(2)}`);
  console.log(`  Capital final con inyección: $${injTotal.toFixed(2)}`);
  console.log(`  Diferencia (efecto inyección): +$${delta.toFixed(2)}`);
  console.log(`  Capital inyectado:             $${injInvested.toFixed(2)}`);
  console.log(`  Multiplicador sobre inyección: ${(delta / injInvested).toFixed(1)}x`);
  console.log(`  Período:                       ~${months} meses`);

  // ── Evolución capital SOL con inyección ────────────────────────────────────
  if (solInj.capitalSnap.length > 1) {
    console.log('\n  Evolución capital SOL (con inyección):');
    solInj.capitalSnap
      .filter((_, i) => i % 4 === 0 || i === solInj.capitalSnap.length - 1)
      .forEach(s => console.log(`    ${s.month}: $${s.capital.toLocaleString()}`));
  }

  if (adaInj.capitalSnap.length > 1) {
    console.log('\n  Evolución capital ADA (con inyección):');
    adaInj.capitalSnap
      .filter((_, i) => i % 4 === 0 || i === adaInj.capitalSnap.length - 1)
      .forEach(s => console.log(`    ${s.month}: $${s.capital.toLocaleString()}`));
  }

  // ── Desglose mensual SOL con inyección ────────────────────────────────────
  console.log('\n  Desglose mensual neto — SOL con inyección:');
  printMonthly(solInj.monthly);

  console.log('\n  Desglose mensual neto — ADA con inyección:');
  printMonthly(adaInj.monthly);
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
