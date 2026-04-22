/**
 * Backtest Grid v6 — Shift proactivo por tendencia
 *
 * Diferencia clave vs V2:
 *   V2: shift cuando precio llega a 80%/20% del rango + BTC 14d > 8%
 *   V6: shift cuando BTC 7d supera umbral, INDEPENDIENTE de posición en rango
 *       → nuevo centro = precio actual (no importa si está al 55% o al 30%)
 *       → sin pérdida de posición si el precio está en zona cómoda
 *
 * Hipótesis: anticipar el movimiento antes de llegar al extremo genera más ciclos
 * y evita pérdidas al cerrar posición en zona baja.
 *
 * Testea 3 umbrales de BTC 7d: 5%, 7%, 10% — compara contra V2 base.
 * Cooldown entre shifts: 21 días (126 velas 4h) para no sobre-intervenir.
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros fijos (validados, no cambiar) ─────────────────────────────────
const CAPITAL        = 1500;
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;
const COMPOUND_TRIG  = 50;

// Shift de emergencia (reactivo — último recurso)
const EMERGENCY_UPPER = 0.85;   // precio > 85% → cierre forzado
const EMERGENCY_LOWER = 0.15;   // precio < 15% → cierre forzado
const BTC_BULL_MAX    = 0.35;
const BTC_BEAR_MAX    = -0.28;

// Cooldown entre shifts proactivos (21 días = 126 velas 4h)
const SHIFT_COOLDOWN  = 126;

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

// BTC rolling N velas 4h
const btcRollingN = (btcKlines, idx, n) => {
  const start = Math.max(0, idx - n);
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

function findAnalogousEntries(btcMonthly, altMonthly) {
  const btcM = {}, altM = {};
  btcMonthly.forEach(k => {
    btcM[monthKey(k[0])] = {
      ts: parseInt(k[0]),
      pct: (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });
  altMonthly.forEach(k => {
    altM[monthKey(k[0])] = { ts: parseInt(k[0]), range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]) };
  });
  const months = Object.keys(btcM).sort();
  const entries = [];
  for (let i = 3; i < months.length - 1; i++) {
    const [m, p1, p2, p3] = [months[i], months[i-1], months[i-2], months[i-3]];
    if (!btcM[m] || !btcM[p1] || !btcM[p2] || !btcM[p3] || !altM[m]) continue;
    const corr = btcM[p1].pct + btcM[p2].pct + btcM[p3].pct;
    if (corr < -0.15 && Math.abs(btcM[m].pct) < 0.20 && Math.abs(btcM[p1].pct) < 0.22 && altM[m].range < 0.35)
      entries.push({ month: m, ts: btcM[m].ts });
  }
  return entries;
}

// ─── Simulación V2 (referencia) ───────────────────────────────────────────────
function simulateV2(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital = CAPITAL, active = false, rMin = 0, rMax = 0, pendingGain = 0;
  let totalGain = 0, totalLoss = 0, shifts = 0, forcedCloses = 0;
  const monthly = {};

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);
    const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btc14d = btcIdx > 0 ? btcRollingN(btcKlines, btcIdx, 84) : 0;

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0 };

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2); active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    if (pos > 0.80 && btc14d > 0.08) {
      const c = price * (1 + 0.15 / 2);
      rMin = c * (1 - RANGE_PCT / 2); rMax = c * (1 + RANGE_PCT / 2); shifts++; continue;
    }
    if (pos < 0.20 && btc14d < -0.08) {
      const c = price * (1 - 0.15 / 2);
      rMin = c * (1 - RANGE_PCT / 2); rMax = c * (1 + RANGE_PCT / 2); shifts++; continue;
    }

    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;
    if (exitedRange || extremeMove) {
      const ep = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(ep, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        totalLoss += loss; monthly[month].loss += loss; capital = Math.max(capital - loss, 0);
      }
      active = false; forcedCloses++; continue;
    }

    const gain = candleGain(candle, rMin, rMax, capital);
    totalGain += gain; monthly[month].gain += gain; pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
  }

  return { totalGain, totalLoss, netGain: totalGain - totalLoss,
           finalCapital: capital + pendingGain, shifts, forcedCloses, monthly };
}

// ─── Simulación V6 — shift proactivo por tendencia ───────────────────────────
function simulateV6(klines, btcKlines, btcMonthMap, startTs, proactiveThreshold) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital = CAPITAL, active = false, rMin = 0, rMax = 0, pendingGain = 0;
  let totalGain = 0, totalLoss = 0;
  let proactiveShifts = 0, emergencyShifts = 0, forcedCloses = 0;
  let lastShiftIdx = -SHIFT_COOLDOWN; // permite shift desde el inicio
  const monthly = {};
  const shiftLog = [];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);
    const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0 };

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2);
        active = true; lastShiftIdx = i;
      }
      continue;
    }

    const pos    = (price - rMin) / (rMax - rMin);
    const btc7d  = btcIdx > 0 ? btcRollingN(btcKlines, btcIdx, 42) : 0;
    const canShift = (i - lastShiftIdx) >= SHIFT_COOLDOWN;

    // ── Shift proactivo: tendencia detectada, precio aún en zona razonable ────
    if (canShift && Math.abs(btc7d) > proactiveThreshold &&
        pos > 0.25 && pos < 0.75) {  // solo si precio aún está en zona media
      // Nuevo centro = precio actual
      rMin = price * (1 - RANGE_PCT / 2);
      rMax = price * (1 + RANGE_PCT / 2);
      proactiveShifts++;
      lastShiftIdx = i;
      shiftLog.push({ month, type: 'proactivo', pos: pos.toFixed(2),
                      dir: btc7d > 0 ? '↑' : '↓', btc7d: (btc7d*100).toFixed(1) });
      continue;
    }

    // ── Shift de emergencia: precio llegó al extremo con tendencia BTC ────────
    if (pos > 0.80 && btc7d > 0.05) {
      const c = price * (1 + 0.15 / 2);
      rMin = c * (1 - RANGE_PCT / 2); rMax = c * (1 + RANGE_PCT / 2);
      emergencyShifts++; lastShiftIdx = i;
      shiftLog.push({ month, type: 'emergencia', pos: pos.toFixed(2), dir: '↑', btc7d: (btc7d*100).toFixed(1) });
      continue;
    }
    if (pos < 0.20 && btc7d < -0.05) {
      const c = price * (1 - 0.15 / 2);
      rMin = c * (1 - RANGE_PCT / 2); rMax = c * (1 + RANGE_PCT / 2);
      emergencyShifts++; lastShiftIdx = i;
      shiftLog.push({ month, type: 'emergencia', pos: pos.toFixed(2), dir: '↓', btc7d: (btc7d*100).toFixed(1) });
      continue;
    }

    // ── Salida forzada ────────────────────────────────────────────────────────
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;
    if (exitedRange || extremeMove) {
      const ep = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(ep, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        totalLoss += loss; monthly[month].loss += loss; capital = Math.max(capital - loss, 0);
      }
      active = false; forcedCloses++; continue;
    }

    // ── Ganancias de ciclos ───────────────────────────────────────────────────
    const gain = candleGain(candle, rMin, rMax, capital);
    totalGain += gain; monthly[month].gain += gain; pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
  }

  return {
    totalGain, totalLoss, netGain: totalGain - totalLoss,
    finalCapital: capital + pendingGain,
    proactiveShifts, emergencyShifts,
    totalShifts: proactiveShifts + emergencyShifts,
    forcedCloses, monthly, shiftLog,
  };
}

// ─── Reporte ──────────────────────────────────────────────────────────────────
const fmtUSD = n => {
  if (Math.abs(n) >= 1_000_000) return '$' + (n/1_000_000).toFixed(3) + 'M';
  if (Math.abs(n) >= 1_000)     return '$' + Math.round(n).toLocaleString('es-AR');
  return '$' + n.toFixed(0);
};

function comparePair(sym, v2, v6Variants) {
  console.log(`\n  ${sym}USDT`);
  console.log(`  ${'─'.repeat(72)}`);
  console.log(`  ${'Modelo'.padEnd(22)} ${'NetGain'.padStart(12)} ${'CapFin'.padStart(12)} ${'Shifts'.padStart(8)} ${'Cierres'.padStart(9)} ${'vs V2'.padStart(10)}`);
  console.log(`  ${'─'.repeat(72)}`);

  console.log(
    `  ${'V2 (reactivo 14d)'.padEnd(22)}` +
    `${fmtUSD(v2.netGain).padStart(12)}` +
    `${fmtUSD(v2.finalCapital).padStart(12)}` +
    `${String(v2.shifts).padStart(8)}` +
    `${String(v2.forcedCloses).padStart(9)}` +
    `${'referencia'.padStart(10)}`
  );

  for (const [label, res] of v6Variants) {
    const delta = res.finalCapital - v2.finalCapital;
    const deltaStr = (delta >= 0 ? '+' : '') + fmtUSD(delta);
    const deltaColor = delta >= 0 ? '✅' : '❌';
    console.log(
      `  ${label.padEnd(22)}` +
      `${fmtUSD(res.netGain).padStart(12)}` +
      `${fmtUSD(res.finalCapital).padStart(12)}` +
      `${String(res.totalShifts).padStart(8)}` +
      `${String(res.forcedCloses).padStart(9)}` +
      `${(deltaColor + ' ' + deltaStr).padStart(12)}`
    );
  }
}

function printShiftBreakdown(sym, label, res) {
  if (!res.shiftLog || res.shiftLog.length === 0) return;
  console.log(`\n  ${sym} ${label} — Detalle shifts (${res.shiftLog.length} total):`);
  const proactivos = res.shiftLog.filter(s => s.type === 'proactivo');
  const emergencia = res.shiftLog.filter(s => s.type === 'emergencia');
  console.log(`    Proactivos: ${proactivos.length} | Emergencia: ${emergencia.length}`);
  const byMonth = {};
  res.shiftLog.forEach(s => { byMonth[s.month] = (byMonth[s.month] || []).concat(`${s.type[0].toUpperCase()}${s.dir}(pos:${s.pos},btc7d:${s.btc7d}%)`); });
  Object.entries(byMonth).sort(([a],[b]) => a.localeCompare(b))
    .forEach(([m, ss]) => console.log(`    ${m}: ${ss.join(' | ')}`));
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START = new Date('2022-01-01').getTime();

  process.stdout.write('Descargando SOLUSDT 4h... ');
  const solKlines = await fetchAll('SOLUSDT', '4h', START);
  console.log(`${solKlines.length} velas`);

  process.stdout.write('Descargando ADAUSDT 4h... ');
  const adaKlines = await fetchAll('ADAUSDT', '4h', START);
  console.log(`${adaKlines.length} velas`);

  process.stdout.write('Descargando BTCUSDT 4h... ');
  const btcKlines = await fetchAll('BTCUSDT', '4h', START);
  console.log(`${btcKlines.length} velas`);

  process.stdout.write('Descargando mensuales... ');
  const [btcM, solM, adaM] = await Promise.all([
    fetchAll('BTCUSDT', '1M', START),
    fetchAll('SOLUSDT', '1M', START),
    fetchAll('ADAUSDT', '1M', START),
  ]);
  console.log('OK\n');

  const btcMonthMap = buildBtcMonthMap(btcM);
  const solStart = findAnalogousEntries(btcM, solM)[0]?.ts;
  const adaStart = findAnalogousEntries(btcM, adaM)[0]?.ts;

  // ── Correr todos los modelos ───────────────────────────────────────────────
  const thresholds = [
    ['V6 proactivo 5%',  0.05],
    ['V6 proactivo 7%',  0.07],
    ['V6 proactivo 10%', 0.10],
  ];

  const solV2 = simulateV2(solKlines, btcKlines, btcMonthMap, solStart);
  const adaV2 = simulateV2(adaKlines, btcKlines, btcMonthMap, adaStart);

  const solVariants = thresholds.map(([label, thr]) =>
    [label, simulateV6(solKlines, btcKlines, btcMonthMap, solStart, thr)]);
  const adaVariants = thresholds.map(([label, thr]) =>
    [label, simulateV6(adaKlines, btcKlines, btcMonthMap, adaStart, thr)]);

  // ── Tabla comparativa ─────────────────────────────────────────────────────
  const W = 76;
  console.log('═'.repeat(W));
  console.log(' BACKTEST V6 — Shift proactivo por tendencia BTC 7d');
  console.log(' Cooldown entre shifts: 21 días | Zona proactiva: precio 25%–75% del rango');
  console.log('═'.repeat(W));

  comparePair('SOL', solV2, solVariants);
  comparePair('ADA', adaV2, adaVariants);

  // ── Combinado ─────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(W)}`);
  console.log(' COMBINADO (SOL + ADA)');
  console.log('─'.repeat(W));
  console.log(`  ${'Modelo'.padEnd(22)} ${'CapFin SOL'.padStart(13)} ${'CapFin ADA'.padStart(13)} ${'TOTAL'.padStart(13)} ${'vs V2'.padStart(10)}`);
  console.log('─'.repeat(W));

  const v2Total = solV2.finalCapital + adaV2.finalCapital;
  console.log(
    `  ${'V2 (referencia)'.padEnd(22)}` +
    `${fmtUSD(solV2.finalCapital).padStart(13)}` +
    `${fmtUSD(adaV2.finalCapital).padStart(13)}` +
    `${fmtUSD(v2Total).padStart(13)}` +
    `${'—'.padStart(10)}`
  );

  for (let t = 0; t < thresholds.length; t++) {
    const [label] = thresholds[t];
    const solR = solVariants[t][1];
    const adaR = adaVariants[t][1];
    const total = solR.finalCapital + adaR.finalCapital;
    const delta = total - v2Total;
    const dStr = (delta >= 0 ? '+' : '') + fmtUSD(delta);
    const icon = delta >= 0 ? '✅' : '❌';
    console.log(
      `  ${label.padEnd(22)}` +
      `${fmtUSD(solR.finalCapital).padStart(13)}` +
      `${fmtUSD(adaR.finalCapital).padStart(13)}` +
      `${fmtUSD(total).padStart(13)}` +
      `${(icon + ' ' + dStr).padStart(12)}`
    );
  }

  // ── Detalle shifts del mejor umbral ──────────────────────────────────────
  // Encontrar el mejor umbral
  const totals = thresholds.map(([label], t) =>
    [label, t, solVariants[t][1].finalCapital + adaVariants[t][1].finalCapital]);
  const best = totals.reduce((a, b) => b[2] > a[2] ? b : a);
  const [bestLabel, bestIdx] = best;

  console.log(`\n${'─'.repeat(W)}`);
  console.log(` DETALLE DEL MEJOR UMBRAL: ${bestLabel}`);
  console.log('─'.repeat(W));
  printShiftBreakdown('SOL', bestLabel, solVariants[bestIdx][1]);
  printShiftBreakdown('ADA', bestLabel, adaVariants[bestIdx][1]);

  // ── Veredicto ────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(W)}`);
  console.log(' VEREDICTO');
  console.log('═'.repeat(W));

  const anyBetter = totals.some(([,, t]) => t > v2Total);
  if (anyBetter) {
    const [winLabel,, winTotal] = totals.reduce((a, b) => b[2] > a[2] ? b : a);
    console.log(`\n  ✅ El shift proactivo MEJORA el resultado.`);
    console.log(`     Mejor umbral: ${winLabel}`);
    console.log(`     Capital combinado: ${fmtUSD(winTotal)} vs V2 ${fmtUSD(v2Total)} (+${fmtUSD(winTotal - v2Total)})`);
    console.log(`\n  → Recomendación: integrar en backtest-pilar1.cjs como modo opcional`);
  } else {
    console.log(`\n  ❌ El shift proactivo NO mejora el resultado vs V2.`);
    console.log(`     V2 reactivo sigue siendo el modelo óptimo.`);
    console.log(`\n  → Motivo probable: el cooldown de 21 días bloquea shifts útiles`);
    console.log(`     o los shifts proactivos interrumpen ciclos que V2 habría conservado.`);
  }
  console.log('');
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
