/**
 * Backtest Grid v2 — Simulación honesta con shift reactivo y pérdidas reales
 *
 * Mejoras sobre v1:
 *   1. Punto de entrada análogo al actual: detecta automáticamente períodos post-pump/lateralización
 *   2. Shift reactivo: usa BTC 14 días rolling en lugar de mensual (más rápido)
 *   3. Pérdidas reales al salir: calcula P&L de posición abierta cuando el bot cierra
 *   4. Compounding sobre capital neto (ganancias - pérdidas)
 *
 * Script: scripts/backtest-grid-v2.cjs
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const envRaw = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros del grid ──────────────────────────────────────────────────────
const CAPITAL        = 1500;
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;   // ~0.00667
const PROFIT_CYCLE   = 0.41;                // empírico validado
const COMPOUND_TRIG  = 50;                  // reinvertir cada $50

// Shift dinámico
const SHIFT_UPPER    = 0.80;
const SHIFT_LOWER    = 0.20;
const SHIFT_PCT      = 0.15;               // desplazar 15% del precio actual
const BTC_WEEKLY_MIN = 0.08;               // BTC debe haber movido >8% en 14 días

// Cierre forzado (condición extrema que el shift no puede manejar)
const BTC_BULL_EXTREME = 0.35;             // BTC +35% mensual → demasiado rápido
const BTC_BEAR_EXTREME = -0.28;            // BTC -28% mensual → riesgo sistémico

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

// Ganancia de ciclos para una vela dentro del rango activo, escalada por capital
const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL);
};

// BTC change rolling en las últimas N velas 4h (14 días = 84 velas 4h)
const btcRolling = (btcKlines, idx, lookback = 84) => {
  const start = Math.max(0, idx - lookback);
  const pStart = parseFloat(btcKlines[start][1]);
  const pEnd   = parseFloat(btcKlines[idx][4]);
  return (pEnd - pStart) / pStart;
};

// BTC change mensual (para detectar condiciones extremas)
const btcMonthlyMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

/**
 * Pérdida real al cerrar el bot con posición abierta.
 *
 * Para un grid neutral 3x 40% rango:
 * - Si precio cae de centro a zona baja, se acumulan longs
 * - Al cerrar en zona baja (posición < 0.5), hay longs no emparejados
 * - Pérdida = cantidad_longs × (precio_cierre - precio_promedio_entrada)
 *
 * Modelo simplificado:
 * - Longs acumulados proporcionales a qué tan lejos estamos del centro hacia abajo
 * - Precio promedio de entrada = promedio entre el precio actual y el centro del rango
 */
function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos = (exitPrice - rMin) / (rMax - rMin); // 0=piso, 1=techo

  if (pos >= 0.5) {
    // Salió por arriba: todas las sells ejecutadas → ganancia extra
    // Conservador: asumimos P&L neutro en este caso (ya capturado en ciclos)
    return 0;
  }

  // Salió por abajo (o en zona baja): hay longs no emparejados
  // Fracción del capital en longs = (0.5 - pos) * 2 (máximo 1.0 en el piso)
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5; // ~50% del capital en longs al inicio

  // Precio promedio de entrada de esos longs (entre el precio actual y el centro)
  const avgEntry = (exitPrice + center) / 2;

  // P&L de la posición
  const pnlNotional = longNotional * ((exitPrice - avgEntry) / avgEntry);

  // Convertir de notional a capital real (desapalancar)
  return pnlNotional / LEVERAGE;
}

// ─── Detección de punto de entrada análogo ────────────────────────────────────
/**
 * Encuentra períodos históricos análogos al actual:
 * - BTC tuvo corrección >25% en los 3 meses anteriores
 * - BTC lleva 2+ meses lateral (<20% mensual)
 * - El altcoin también está lateral (<25% mensual)
 * Retorna timestamps de inicio de esos períodos.
 */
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
    const m = months[i];
    const prev1 = months[i - 1];
    const prev2 = months[i - 2];
    const prev3 = months[i - 3];

    const btcNow  = btcByMonth[m];
    const btcP1   = btcByMonth[prev1];
    const btcP2   = btcByMonth[prev2];
    const altNow  = altByMonth[m];

    if (!btcNow || !btcP1 || !btcP2 || !btcByMonth[prev3] || !altNow) continue;

    // BTC corrección acumulada en los 3 meses anteriores (máximo drawdown)
    const btcCorrAccum = btcP1.pct + btcP2.pct + btcByMonth[prev3].pct;

    const isAnalogous =
      btcCorrAccum < -0.15 &&            // BTC bajó >15% acumulado en 3 meses previos
      Math.abs(btcNow.pct) < 0.20 &&     // BTC ahora lateral (<20% mensual)
      Math.abs(btcP1.pct) < 0.22 &&      // Y el mes anterior también lateral
      altNow.range < 0.35;               // Altcoin lateral (<35% rango mensual)

    if (isAnalogous) {
      entries.push({
        month: m,
        ts: btcNow.ts,
        btcPrice: btcNow.open,
        altPrice: altNow.open,
        btcPriorCorr: (btcCorrAccum * 100).toFixed(1),
        btcMonthRange: (btcNow.range * 100).toFixed(1),
        altMonthRange: (altNow.range * 100).toFixed(1),
      });
    }
  }

  return entries;
}

// ─── Simulación principal ─────────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, withCompound) {
  // Encontrar índice de inicio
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
  const monthly    = {};
  const shiftLog   = [];
  const exitLog    = [];
  const capitalSnap = [{ month: monthKey(klines[startIdx][0]), capital }];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);
    const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling(btcKlines, btcIdx) : 0;

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0, active: 0, total: 0, shifts: 0 };
    monthly[month].total++;

    if (!active) {
      // Abrir bot si no estamos en condición extrema
      if (Math.abs(btcMonthMove) < BTC_BULL_EXTREME && btcMonthMove > BTC_BEAR_EXTREME) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
        reopens++;
      }
      continue;
    }

    // ── Shift reactivo (basado en BTC 14 días) ────────────────────────────────
    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcWeekMove > BTC_WEEKLY_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      shifts++;
      monthly[month].shifts = (monthly[month].shifts || 0) + 1;
      shiftLog.push({ month, dir: '↑', price: price.toFixed(2), btcWeek: (btcWeekMove*100).toFixed(1) });
      continue; // vela ya procesada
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

    // ── Salida forzada: condición extrema que el shift no alcanzó ────────────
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
          month,
          exitPrice: exitPrice.toFixed(4),
          rMin: rMin.toFixed(4),
          rMax: rMax.toFixed(4),
          pnl: pnl.toFixed(2),
          reason: exitedRange ? 'salida de rango' : 'movimiento extremo BTC',
        });
      }

      active = false;
      forcedCloses++;
      continue;
    }

    // ── Ganancias normales de ciclos ──────────────────────────────────────────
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
    totalGain,
    totalLoss,
    netGain: totalGain - totalLoss,
    finalCapital: capital + pendingGain,
    compoundN,
    shifts,
    forcedCloses,
    reopens,
    monthly,
    shiftLog,
    exitLog,
    capitalSnap,
  };
}

// ─── Reporte ──────────────────────────────────────────────────────────────────
function printSim(label, res) {
  console.log(`\n  ${label}`);
  console.log(`  Ganancia ciclos:   $${res.totalGain.toFixed(2)}`);
  if (res.totalLoss > 0)
    console.log(`  Pérdidas salidas:  -$${res.totalLoss.toFixed(2)}`);
  console.log(`  Ganancia NETA:     $${res.netGain.toFixed(2)}`);
  console.log(`  Capital final:     $${res.finalCapital.toFixed(2)}`);
  if (res.compoundN > 0)
    console.log(`  Reinversiones:     ${res.compoundN}`);
  console.log(`  Shifts aplicados:  ${res.shifts}`);
  console.log(`  Cierres forzados:  ${res.forcedCloses} ${res.exitLog.length > 0 ? `(${res.exitLog.length} con pérdida)` : ''}`);
}

function printMonthly(monthly) {
  Object.entries(monthly)
    .filter(([, v]) => v.gain > 5 || v.loss > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([month, v]) => {
      const net = v.gain - v.loss;
      const bar = net > 0 ? '█'.repeat(Math.min(Math.round(net / 20), 20)) : '░'.repeat(Math.min(Math.round(v.loss / 20), 10));
      const lossStr = v.loss > 0 ? `  ⚠️ pérdida -$${v.loss.toFixed(0)}` : '';
      const shiftStr = v.shifts > 0 ? ` [${v.shifts}↕]` : '';
      console.log(`  ${month}  neto $${net.toFixed(0).padStart(5)}  ${bar}${lossStr}${shiftStr}`);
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

  // Detectar puntos de entrada análogos
  console.log('─'.repeat(65));
  console.log('PUNTOS DE ENTRADA ANÁLOGOS AL ACTUAL (post-pump, lateralización)');
  console.log('─'.repeat(65));

  const solEntries = findAnalogousEntries(btcMonthly, solMonthly);
  const adaEntries = findAnalogousEntries(btcMonthly, adaMonthly);

  console.log('\nSOLUSDT — Momentos análogos detectados:');
  solEntries.forEach(e =>
    console.log(`  ${e.month} @ $${e.altPrice.toFixed(2)}  |  BTC corr. 3m: ${e.btcPriorCorr}%  |  rango SOL: ${e.altMonthRange}%  |  rango BTC: ${e.btcMonthRange}%`)
  );

  console.log('\nADAUSDT — Momentos análogos detectados:');
  adaEntries.forEach(e =>
    console.log(`  ${e.month} @ $${e.altPrice.toFixed(4)}  |  BTC corr. 3m: ${e.btcPriorCorr}%  |  rango ADA: ${e.altMonthRange}%  |  rango BTC: ${e.btcMonthRange}%`)
  );

  // Usar el primer punto análogo de cada par + el actual (abr 2026)
  const solStartPoints = [...solEntries.slice(0, 3).map(e => e.ts)];
  const adaStartPoints = [...adaEntries.slice(0, 3).map(e => e.ts)];

  const header = '='.repeat(65);

  for (const [sym, klines, startPoints] of [
    ['SOL', solKlines, solStartPoints],
    ['ADA', adaKlines, adaStartPoints],
  ]) {
    console.log(`\n${header}`);
    console.log(`${sym}USDT — BACKTEST V2 (shift reactivo + pérdidas reales)`);
    console.log(header);

    for (const startTs of startPoints) {
      const startMonth = monthKey(startTs);
      const entryPrice = parseFloat(klines.find(k => parseInt(k[0]) >= startTs)?.[1] ?? '0');

      console.log(`\n━━━ Entrada: ${startMonth} @ $${entryPrice.toFixed(2)} ━━━`);

      const noComp  = simulate(klines, btcKlines, btcMonthMap, startTs, false);
      const withComp = simulate(klines, btcKlines, btcMonthMap, startTs, true);

      if (!noComp) { console.log('  (sin datos suficientes)'); continue; }

      printSim('Sin compounding:', noComp);
      printSim('Con compounding ($50 trigger):', withComp);

      // Meses con pérdidas
      if (noComp.exitLog.length > 0) {
        console.log(`\n  Cierres con pérdida (sin compound):`);
        noComp.exitLog.forEach(e =>
          console.log(`    ${e.month} — ${e.reason} @ $${e.exitPrice}  P&L: $${e.pnl}`)
        );
      }

      // Desglose mensual
      console.log('\n  Desglose mensual neto (con compound):');
      printMonthly(withComp.monthly);

      // Evolución capital
      if (withComp.capitalSnap.length > 1) {
        console.log('\n  Evolución del capital:');
        withComp.capitalSnap
          .filter((_, i) => i % 3 === 0 || i === withComp.capitalSnap.length - 1)
          .forEach(s => console.log(`    ${s.month}: $${s.capital.toLocaleString()}`));
      }

      // Shifts
      if (noComp.shiftLog.length > 0) {
        console.log(`\n  Shifts ejecutados (${noComp.shiftLog.length}):`);
        noComp.shiftLog.forEach(s =>
          console.log(`    ${s.month} ${s.dir} @ $${s.price}  (BTC 14d: ${s.btcWeek}%)`)
        );
      }
    }
  }

  // Resumen: mejor punto de entrada con compound
  console.log(`\n${header}`);
  console.log('RESUMEN — MEJOR ESCENARIO (primer punto análogo, con compound)');
  console.log(header);

  if (solStartPoints.length && adaStartPoints.length) {
    const solBest = simulate(solKlines, btcKlines, btcMonthMap, solStartPoints[0], true);
    const adaBest = simulate(adaKlines, btcKlines, btcMonthMap, adaStartPoints[0], true);

    if (solBest && adaBest) {
      const totalNet = solBest.netGain + adaBest.netGain;
      const totalCap = solBest.finalCapital + adaBest.finalCapital;
      const months = Math.round((Date.now() - Math.min(solStartPoints[0], adaStartPoints[0])) / (30 * 24 * 3600 * 1000));
      const roiAnual = ((totalNet / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);

      console.log(`\n  SOL: $${solBest.netGain.toFixed(2)} neto | ${solBest.shifts} shifts | ${solBest.exitLog.length} salidas con pérdida`);
      console.log(`  ADA: $${adaBest.netGain.toFixed(2)} neto | ${adaBest.shifts} shifts | ${adaBest.exitLog.length} salidas con pérdida`);
      console.log(`\n  Ganancia neta combinada: $${totalNet.toFixed(2)}`);
      console.log(`  Capital final combinado: $${totalCap.toFixed(2)}`);
      console.log(`  ROI anual equivalente:   ${roiAnual}%`);
      console.log(`  Período:                 ~${months} meses`);
    }
  }
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
