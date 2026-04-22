/**
 * Backtest Grid v5 — Tabla mensual detallada
 *
 * Misma lógica que V2/V5: shift reactivo, pérdidas reales, compounding $50, inyección $250/bot/mes.
 * Salida: tabla mensual con capital inicio, inyección, ganancia, pérdidas, shifts, capital fin.
 * Dos tablas: una por par (SOL y ADA) + tabla combinada.
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros ───────────────────────────────────────────────────────────────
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
const MONTHLY_INJECTION = 250;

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
  return cycles * PROFIT_CYCLE * (capital / CAPITAL);
};

const btcRolling = (btcKlines, idx, lookback = 84) => {
  const start = Math.max(0, idx - lookback);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

const btcMonthlyMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

function exitPnL(exitPrice, rMin, rMax, capital) {
  const center  = (rMin + rMax) / 2;
  const pos     = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

function findAnalogousEntries(btcMonthly, altMonthly) {
  const entries = [];
  const btcByMonth = {};
  const altByMonth = {};

  btcMonthly.forEach(k => {
    const key = monthKey(k[0]);
    btcByMonth[key] = {
      ts: parseInt(k[0]),
      pct: (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });
  altMonthly.forEach(k => {
    const key = monthKey(k[0]);
    altByMonth[key] = {
      ts: parseInt(k[0]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });

  const months = Object.keys(btcByMonth).sort();
  for (let i = 3; i < months.length - 1; i++) {
    const m = months[i];
    const [p1, p2, p3] = [months[i-1], months[i-2], months[i-3]];
    const btcNow = btcByMonth[m];
    const btcP1  = btcByMonth[p1];
    const btcP2  = btcByMonth[p2];
    const altNow = altByMonth[m];
    if (!btcNow || !btcP1 || !btcP2 || !btcByMonth[p3] || !altNow) continue;
    const btcCorrAccum = btcP1.pct + btcP2.pct + btcByMonth[p3].pct;
    if (btcCorrAccum < -0.15 && Math.abs(btcNow.pct) < 0.20 &&
        Math.abs(btcP1.pct) < 0.22 && altNow.range < 0.35) {
      entries.push({ month: m, ts: btcNow.ts });
    }
  }
  return entries;
}

// ─── Simulación con tracking mensual detallado ────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital     = CAPITAL;
  let active      = false;
  let rMin = 0, rMax = 0;
  let pendingGain = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  // Estado del mes actual
  let mCapStart  = capital;
  let mInjected  = 0;
  let mGain      = 0;
  let mLoss      = 0;
  let mShifts    = 0;
  let mShiftDirs = [];
  let mCompounds = 0;

  const rows = [];  // una fila por mes

  const closeMonth = (month) => {
    rows.push({
      month,
      capStart:  mCapStart,
      injected:  mInjected,
      gain:      mGain,
      loss:      mLoss,
      net:       mGain - mLoss,
      compounds: mCompounds,
      shifts:    mShifts,
      shiftDirs: mShiftDirs.join(''),
      capEnd:    capital + pendingGain,
      active,
    });
  };

  const openMonth = (month) => {
    mCapStart  = capital + pendingGain;
    mInjected  = 0;
    mGain      = 0;
    mLoss      = 0;
    mShifts    = 0;
    mShiftDirs = [];
    mCompounds = 0;
    currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    // Cambio de mes
    if (month !== currentMonth) {
      closeMonth(currentMonth);
      openMonth(month);
      // Inyección mensual
      capital += MONTHLY_INJECTION;
      mInjected = MONTHLY_INJECTION;
    }

    const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling(btcKlines, btcIdx) : 0;

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_EXTREME && btcMonthMove > BTC_BEAR_EXTREME) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    // Shift reactivo
    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcWeekMove > BTC_WEEKLY_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++;
      mShiftDirs.push('↑');
      continue;
    }

    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_WEEKLY_MIN) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++;
      mShiftDirs.push('↓');
      continue;
    }

    // Salida forzada
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_EXTREME || btcMonthMove < BTC_BEAR_EXTREME;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        mLoss   += loss;
        capital  = Math.max(capital - loss, 0);
      }
      active = false;
      continue;
    }

    // Ganancias de ciclos
    const gain = candleGain(candle, rMin, rMax, capital);
    mGain      += gain;
    pendingGain += gain;

    if (pendingGain >= COMPOUND_TRIG) {
      capital     += pendingGain;
      pendingGain  = 0;
      mCompounds++;
    }
  }

  // Cerrar último mes
  closeMonth(currentMonth);

  return rows;
}

// ─── Formateo ─────────────────────────────────────────────────────────────────
const fmt = (n, decimals = 0) => {
  if (Math.abs(n) >= 1000000) return '$' + (n/1000000).toFixed(2) + 'M';
  if (Math.abs(n) >= 1000)    return '$' + Math.round(n).toLocaleString('es-AR');
  return '$' + n.toFixed(decimals);
};

const pad = (s, n) => String(s).padStart(n);
const padL = (s, n) => String(s).padEnd(n);

function printTable(label, rows) {
  console.log(`\n${'═'.repeat(105)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(105));
  console.log(
    padL('MES', 8) +
    pad('CAP.INICIO', 13) +
    pad('INYECCIÓN', 11) +
    pad('GANANCIA', 11) +
    pad('PÉRDIDA', 11) +
    pad('NETO MES', 11) +
    pad('REINVERS', 9) +
    pad('SHIFTS', 8) +
    pad('CAP.FIN', 13)
  );
  console.log('─'.repeat(105));

  let totalGain = 0, totalLoss = 0, totalInj = 0, totalComp = 0, totalShifts = 0;

  for (const r of rows) {
    totalGain   += r.gain;
    totalLoss   += r.loss;
    totalInj    += r.injected;
    totalComp   += r.compounds;
    totalShifts += r.shifts;

    const shiftStr = r.shifts > 0 ? `${r.shifts}${r.shiftDirs}` : '—';
    const lossStr  = r.loss > 1 ? fmt(r.loss) : '—';
    const injStr   = r.injected > 0 ? fmt(r.injected) : '—';

    // Indicador visual del neto
    const netStr = r.net >= 0 ? fmt(r.net) : `-${fmt(Math.abs(r.net))}`;

    console.log(
      padL(r.month, 8) +
      pad(fmt(r.capStart), 13) +
      pad(injStr, 11) +
      pad(fmt(r.gain), 11) +
      pad(lossStr, 11) +
      pad(netStr, 11) +
      pad(r.compounds > 0 ? r.compounds : '—', 9) +
      pad(shiftStr, 8) +
      pad(fmt(r.capEnd), 13)
    );
  }

  console.log('─'.repeat(105));
  const lastCap = rows[rows.length - 1]?.capEnd ?? 0;
  const firstCap = CAPITAL;
  console.log(
    padL('TOTAL', 8) +
    pad(fmt(firstCap), 13) +
    pad(fmt(totalInj), 11) +
    pad(fmt(totalGain), 11) +
    pad(fmt(totalLoss), 11) +
    pad(fmt(totalGain - totalLoss), 11) +
    pad(totalComp, 9) +
    pad(totalShifts, 8) +
    pad(fmt(lastCap), 13)
  );
}

function printCombinedTable(solRows, adaRows) {
  // Unir por mes
  const months = [...new Set([...solRows.map(r => r.month), ...adaRows.map(r => r.month)])].sort();

  const solMap = Object.fromEntries(solRows.map(r => [r.month, r]));
  const adaMap = Object.fromEntries(adaRows.map(r => [r.month, r]));

  console.log(`\n${'═'.repeat(110)}`);
  console.log(' TABLA COMBINADA — SOL + ADA');
  console.log('═'.repeat(110));
  console.log(
    padL('MES', 8) +
    pad('INY.TOTAL', 11) +
    pad('GANANCIA', 12) +
    pad('PÉRDIDA', 11) +
    pad('NETO MES', 12) +
    pad('CAP.SOL', 14) +
    pad('CAP.ADA', 14) +
    pad('COMBINADO', 14)
  );
  console.log('─'.repeat(110));

  let cumSol = 0, cumAda = 0;
  let totalGain = 0, totalLoss = 0, totalInj = 0;

  for (const m of months) {
    const s = solMap[m];
    const a = adaMap[m];
    if (!s && !a) continue;

    const gain = (s?.gain ?? 0) + (a?.gain ?? 0);
    const loss = (s?.loss ?? 0) + (a?.loss ?? 0);
    const inj  = (s?.injected ?? 0) + (a?.injected ?? 0);
    const net  = gain - loss;

    const capSol = s?.capEnd ?? cumSol;
    const capAda = a?.capEnd ?? cumAda;
    const combined = capSol + capAda;
    cumSol = capSol;
    cumAda = capAda;

    totalGain += gain;
    totalLoss += loss;
    totalInj  += inj;

    const injStr = inj > 0 ? fmt(inj) : '—';
    const lossStr = loss > 1 ? fmt(loss) : '—';
    const netStr = net >= 0 ? fmt(net) : `-${fmt(Math.abs(net))}`;

    console.log(
      padL(m, 8) +
      pad(injStr, 11) +
      pad(fmt(gain), 12) +
      pad(lossStr, 11) +
      pad(netStr, 12) +
      pad(fmt(capSol), 14) +
      pad(fmt(capAda), 14) +
      pad(fmt(combined), 14)
    );
  }

  console.log('─'.repeat(110));
  const totalCap = (solRows[solRows.length-1]?.capEnd ?? 0) + (adaRows[adaRows.length-1]?.capEnd ?? 0);
  console.log(
    padL('TOTAL', 8) +
    pad(fmt(totalInj), 11) +
    pad(fmt(totalGain), 12) +
    pad(fmt(totalLoss), 11) +
    pad(fmt(totalGain - totalLoss), 12) +
    pad('', 14) +
    pad('', 14) +
    pad(fmt(totalCap), 14)
  );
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

  const solStart = findAnalogousEntries(btcMonthly, solMonthly)[0]?.ts;
  const adaStart = findAnalogousEntries(btcMonthly, adaMonthly)[0]?.ts;

  if (!solStart || !adaStart) {
    console.error('No se encontraron puntos de entrada análogos.');
    return;
  }

  const solPrice = parseFloat(solKlines.find(k => parseInt(k[0]) >= solStart)?.[1] ?? '0');
  const adaPrice = parseFloat(adaKlines.find(k => parseInt(k[0]) >= adaStart)?.[1] ?? '0');

  console.log(`Entrada SOL: ${monthKey(solStart)} @ $${solPrice.toFixed(2)} | Capital inicial: $${CAPITAL} | Inyección: $${MONTHLY_INJECTION}/mes`);
  console.log(`Entrada ADA: ${monthKey(adaStart)} @ $${adaPrice.toFixed(4)} | Capital inicial: $${CAPITAL} | Inyección: $${MONTHLY_INJECTION}/mes`);
  console.log(`Configuración: ${GRIDS} grids | ${RANGE_PCT*100}% rango | ${LEVERAGE}x leverage | Compounding cada $${COMPOUND_TRIG}`);

  const solRows = simulate(solKlines, btcKlines, btcMonthMap, solStart);
  const adaRows = simulate(adaKlines, btcKlines, btcMonthMap, adaStart);

  printTable('SOLUSDT — Tabla mensual detallada (con inyección $250/mes)', solRows);
  printTable('ADAUSDT — Tabla mensual detallada (con inyección $250/mes)', adaRows);
  printCombinedTable(solRows, adaRows);

  // Resumen final
  const solFinal = solRows[solRows.length - 1]?.capEnd ?? 0;
  const adaFinal = adaRows[adaRows.length - 1]?.capEnd ?? 0;
  const solInj   = solRows.reduce((s, r) => s + r.injected, 0);
  const adaInj   = adaRows.reduce((s, r) => s + r.injected, 0);
  const totalInvested = (CAPITAL * 2) + solInj + adaInj;
  const months = Math.round((Date.now() - Math.min(solStart, adaStart)) / (30.5 * 24 * 3600 * 1000));

  console.log(`\n${'═'.repeat(60)}`);
  console.log(' RESUMEN EJECUTIVO');
  console.log('═'.repeat(60));
  console.log(` Capital inicial (ambos bots): $${(CAPITAL*2).toLocaleString()}`);
  console.log(` Capital inyectado total:      $${(solInj+adaInj).toLocaleString()}`);
  console.log(` Total invertido:              $${totalInvested.toLocaleString()}`);
  console.log(` Capital final SOL:            ${fmt(solFinal)}`);
  console.log(` Capital final ADA:            ${fmt(adaFinal)}`);
  console.log(` Capital final COMBINADO:      ${fmt(solFinal + adaFinal)}`);
  console.log(` Multiplicador sobre invertido: ${((solFinal+adaFinal)/totalInvested).toFixed(1)}x`);
  console.log(` Período:                      ${months} meses`);
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
