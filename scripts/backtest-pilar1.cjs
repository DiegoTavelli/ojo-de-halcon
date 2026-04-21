/**
 * Backtest Pilar 1 — Modelo definitivo
 *
 * Uso:
 *   node backtest-pilar1.cjs                   → solo compounding (sin inyección)
 *   node backtest-pilar1.cjs --injection=250   → compounding + $250/bot/mes
 *   node backtest-pilar1.cjs --injection=500   → compounding + $500/bot/mes
 *
 * Lógica (validada ago 2022 → presente):
 *   - Grid neutro 40% rango / 60 grids / 3x leverage / Isolated
 *   - Shift reactivo: BTC 7 días >5% + precio en 80%/20% del rango  ← V6: más rápido que 14d
 *   - Pérdidas reales al cerrar: posición long no emparejada × (salida − entrada promedio)
 *   - Compounding cada $50 de ganancia acumulada
 *   - Inyección mensual configurable (por bot) — por defecto 0
 *
 * Punto de entrada: primer período análogo al actual detectado automáticamente
 * (post-pump BTC, lateralización confirmada — similar a agosto 2022 y a abril 2026)
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros del grid (no modificar — validados por backtesting) ───────────
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;    // ganancia empírica por ciclo completado
const COMPOUND_TRIG  = 50;      // reinvertir cada $50 acumulados

const SHIFT_UPPER    = 0.80;    // shift arriba cuando precio > 80% del rango
const SHIFT_LOWER    = 0.20;    // shift abajo cuando precio < 20% del rango
const SHIFT_PCT      = 0.15;    // desplazar 15% del precio actual
const BTC_7D_MIN     = 0.05;    // BTC debe haber movido >5% en 7 días para activar shift (V6)

const BTC_BULL_MAX   = 0.35;    // BTC +35% mensual → cierre forzado (demasiado rápido)
const BTC_BEAR_MAX   = -0.28;   // BTC -28% mensual → cierre forzado (riesgo sistémico)

// ─── Inyección mensual y capital inicial (configurables por CLI) ──────────────
const argInj = process.argv.find(a => a.startsWith('--injection='));
const MONTHLY_INJECTION = argInj ? parseFloat(argInj.split('=')[1]) : 0;
const argCap = process.argv.find(a => a.startsWith('--capital='));
// CAPITAL_REF: capital al que se calibró PROFIT_CYCLE ($0.41) — nunca cambia
const CAPITAL_REF    = 1500;
// INITIAL_CAPITAL: capital de arranque por bot — configurable via CLI
const INITIAL_CAPITAL = argCap ? parseFloat(argCap.split('=')[1]) : CAPITAL_REF;

// ─── API Binance ──────────────────────────────────────────────────────────────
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

// Ganancia de ciclos en una vela dentro del rango, escalada por capital actual
const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

// Variación BTC en las últimas N velas 4h (7 días = 42 velas)
const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

// Mapa variación mensual BTC: "2024-03" → 0.12 (12%)
const buildBtcMonthMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

/**
 * Pérdida real al cerrar el bot con posición larga abierta.
 * Cuando el precio cae del centro hacia el piso, el bot acumuló longs sin vender.
 * Al cerrar: pérdida = longs_acumulados × (precio_cierre − precio_promedio_entrada)
 */
function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos    = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;  // salida por arriba: sin pérdida neta

  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

/**
 * Detecta períodos históricos análogos al momento actual:
 * BTC tuvo corrección >15% acumulada en 3 meses → luego lateraliza (<20% mensual)
 * El altcoin también lateral (<35% rango mensual)
 * Simula entrar en esos mismos momentos.
 */
function findAnalogousEntries(btcMonthly, altMonthly) {
  const btcM = {}, altM = {};
  btcMonthly.forEach(k => {
    btcM[monthKey(k[0])] = {
      ts:    parseInt(k[0]),
      pct:   (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });
  altMonthly.forEach(k => {
    altM[monthKey(k[0])] = {
      ts:    parseInt(k[0]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });

  const months = Object.keys(btcM).sort();
  const entries = [];

  for (let i = 3; i < months.length - 1; i++) {
    const [m, p1, p2, p3] = [months[i], months[i-1], months[i-2], months[i-3]];
    if (!btcM[m] || !btcM[p1] || !btcM[p2] || !btcM[p3] || !altM[m]) continue;
    const priorCorr = btcM[p1].pct + btcM[p2].pct + btcM[p3].pct;
    if (priorCorr < -0.15 && Math.abs(btcM[m].pct) < 0.20 &&
        Math.abs(btcM[p1].pct) < 0.22 && altM[m].range < 0.35) {
      entries.push({ month: m, ts: btcM[m].ts });
    }
  }
  return entries;
}

// ─── Simulación principal ─────────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, injection) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital      = INITIAL_CAPITAL;
  let active       = false;
  let rMin = 0, rMax = 0;
  let pendingGain  = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  // Acumuladores del mes en curso
  let mCapStart = capital, mInjected = 0, mGain = 0, mLoss = 0;
  let mShifts = 0, mShiftDirs = [], mCompounds = 0;

  const rows = [];

  const closeMonth = (month) => rows.push({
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
  });

  const openMonth = (month) => {
    mCapStart = capital + pendingGain;
    mInjected = mGain = mLoss = mShifts = mCompounds = 0;
    mShiftDirs = [];
    currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle  = klines[i];
    const ts      = parseInt(candle[0]);
    const price   = parseFloat(candle[4]);
    const month   = monthKey(ts);

    if (month !== currentMonth) {
      closeMonth(currentMonth);
      openMonth(month);
      if (injection > 0) { capital += injection; mInjected = injection; }
    }

    const btcIdx       = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // Abrir bot si estamos en condición no extrema
    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift arriba
    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↑');
      continue;
    }

    // Shift abajo
    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_7D_MIN) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↓');
      continue;
    }

    // Salida forzada (precio salió del rango o movimiento extremo BTC)
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;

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
    const gain  = candleGain(candle, rMin, rMax, capital);
    mGain      += gain;
    pendingGain += gain;

    if (pendingGain >= COMPOUND_TRIG) {
      capital    += pendingGain;
      pendingGain = 0;
      mCompounds++;
    }
  }

  closeMonth(currentMonth);
  return rows;
}

// ─── Salida tabular ───────────────────────────────────────────────────────────
const fmtUSD = (n) => {
  if (Math.abs(n) >= 1_000_000) return '$' + (n / 1_000_000).toFixed(3) + 'M';
  if (Math.abs(n) >= 1_000)     return '$' + Math.round(n).toLocaleString('es-AR');
  return '$' + n.toFixed(0);
};

const rp = (s, n) => String(s).padStart(n);
const lp = (s, n) => String(s).padEnd(n);

function printTable(label, rows, injection) {
  const INJ_COL = injection > 0;
  const W = INJ_COL ? 112 : 100;

  console.log(`\n${'═'.repeat(W)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(W));

  const header = lp('MES', 8) +
    rp('CAP.INICIO', 13) +
    (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) +
    rp('PÉRDIDA', 11) +
    rp('NETO MES', 12) +
    rp('REINVERS', 9) +
    rp('SHIFTS', 10) +
    rp('CAP.FIN', 14);

  console.log(header);
  console.log('─'.repeat(W));

  let totGain = 0, totLoss = 0, totInj = 0, totComp = 0, totShifts = 0;

  for (const r of rows) {
    totGain   += r.gain;
    totLoss   += r.loss;
    totInj    += r.injected;
    totComp   += r.compounds;
    totShifts += r.shifts;

    const shiftStr = r.shifts > 0 ? `${r.shifts}(${r.shiftDirs})` : '—';
    const lossStr  = r.loss > 1 ? fmtUSD(r.loss) : '—';
    const injStr   = r.injected > 0 ? fmtUSD(r.injected) : '—';
    const netStr   = fmtUSD(r.net);

    console.log(
      lp(r.month, 8) +
      rp(fmtUSD(r.capStart), 13) +
      (INJ_COL ? rp(injStr, 11) : '') +
      rp(fmtUSD(r.gain), 12) +
      rp(lossStr, 11) +
      rp(netStr, 12) +
      rp(r.compounds > 0 ? r.compounds : '—', 9) +
      rp(shiftStr, 10) +
      rp(fmtUSD(r.capEnd), 14)
    );
  }

  console.log('─'.repeat(W));
  const capFin = rows[rows.length - 1]?.capEnd ?? 0;
  console.log(
    lp('TOTAL', 8) +
    rp(fmtUSD(INITIAL_CAPITAL), 13) +
    (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) +
    rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) +
    rp(totComp, 9) +
    rp(totShifts, 10) +
    rp(fmtUSD(capFin), 14)
  );
}

function printCombined(solRows, adaRows, injection) {
  const months = [...new Set([...solRows.map(r => r.month), ...adaRows.map(r => r.month)])].sort();
  const solMap = Object.fromEntries(solRows.map(r => [r.month, r]));
  const adaMap = Object.fromEntries(adaRows.map(r => [r.month, r]));
  const INJ_COL = injection > 0;
  const W = INJ_COL ? 115 : 103;

  console.log(`\n${'═'.repeat(W)}`);
  console.log(' TABLA COMBINADA — SOLUSDT + ADAUSDT');
  console.log('═'.repeat(W));
  console.log(
    lp('MES', 8) +
    (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) +
    rp('PÉRDIDA', 11) +
    rp('NETO MES', 12) +
    rp('CAP.SOL', 14) +
    rp('CAP.ADA', 14) +
    rp('COMBINADO', 14)
  );
  console.log('─'.repeat(W));

  let totGain = 0, totLoss = 0, totInj = 0, lastSol = 0, lastAda = 0;

  for (const m of months) {
    const s = solMap[m], a = adaMap[m];
    if (!s && !a) continue;

    const gain = (s?.gain ?? 0) + (a?.gain ?? 0);
    const loss = (s?.loss ?? 0) + (a?.loss ?? 0);
    const inj  = (s?.injected ?? 0) + (a?.injected ?? 0);
    const capSol = s?.capEnd ?? lastSol;
    const capAda = a?.capEnd ?? lastAda;
    lastSol = capSol; lastAda = capAda;

    totGain += gain; totLoss += loss; totInj += inj;

    console.log(
      lp(m, 8) +
      (INJ_COL ? rp(inj > 0 ? fmtUSD(inj) : '—', 11) : '') +
      rp(fmtUSD(gain), 12) +
      rp(loss > 1 ? fmtUSD(loss) : '—', 11) +
      rp(fmtUSD(gain - loss), 12) +
      rp(fmtUSD(capSol), 14) +
      rp(fmtUSD(capAda), 14) +
      rp(fmtUSD(capSol + capAda), 14)
    );
  }

  const totalCap = lastSol + lastAda;
  console.log('─'.repeat(W));
  console.log(
    lp('TOTAL', 8) +
    (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) +
    rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) +
    rp('', 14) + rp('', 14) +
    rp(fmtUSD(totalCap), 14)
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START = new Date('2022-01-01').getTime();

  const modeLabel = MONTHLY_INJECTION > 0
    ? `MODO: Compounding + inyección $${MONTHLY_INJECTION}/bot/mes ($${MONTHLY_INJECTION*2}/mes total)`
    : 'MODO: Solo compounding (sin inyección mensual)';

  console.log(`\n${'━'.repeat(65)}`);
  console.log(' BACKTEST PILAR 1 — Modelo definitivo');
  console.log(` ${modeLabel}`);
  console.log(`${'━'.repeat(65)}`);
  if (MONTHLY_INJECTION === 0)
    console.log(' Para correr con inyección: node backtest-pilar1.cjs --injection=250\n');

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
  console.log('OK');

  const btcMonthMap = buildBtcMonthMap(btcM);
  const solStart    = findAnalogousEntries(btcM, solM)[0]?.ts;
  const adaStart    = findAnalogousEntries(btcM, adaM)[0]?.ts;

  if (!solStart || !adaStart) { console.error('Sin puntos de entrada análogos.'); return; }

  const solPrice = parseFloat(solKlines.find(k => parseInt(k[0]) >= solStart)?.[1] ?? '0');
  const adaPrice = parseFloat(adaKlines.find(k => parseInt(k[0]) >= adaStart)?.[1] ?? '0');
  const months   = Math.round((Date.now() - Math.min(solStart, adaStart)) / (30.5 * 24 * 3600 * 1000));

  console.log(`\nEntrada SOL: ${monthKey(solStart)} @ $${solPrice.toFixed(2)}`);
  console.log(`Entrada ADA: ${monthKey(adaStart)} @ $${adaPrice.toFixed(4)}`);
  console.log(`Grid: ${GRIDS} niveles | ${RANGE_PCT*100}% rango | ${LEVERAGE}x | Compounding $${COMPOUND_TRIG} | Shift BTC 7d >${BTC_7D_MIN*100}% | Período: ~${months} meses`);

  const solRows = simulate(solKlines, btcKlines, btcMonthMap, solStart, MONTHLY_INJECTION);
  const adaRows = simulate(adaKlines, btcKlines, btcMonthMap, adaStart, MONTHLY_INJECTION);

  const solLabel = MONTHLY_INJECTION > 0
    ? `SOLUSDT — Compounding + $${MONTHLY_INJECTION}/mes inyección`
    : 'SOLUSDT — Solo compounding';
  const adaLabel = MONTHLY_INJECTION > 0
    ? `ADAUSDT — Compounding + $${MONTHLY_INJECTION}/mes inyección`
    : 'ADAUSDT — Solo compounding';

  printTable(solLabel, solRows, MONTHLY_INJECTION);
  printTable(adaLabel, adaRows, MONTHLY_INJECTION);
  printCombined(solRows, adaRows, MONTHLY_INJECTION);

  // Resumen
  const solFin  = solRows[solRows.length - 1]?.capEnd ?? 0;
  const adaFin  = adaRows[adaRows.length - 1]?.capEnd ?? 0;
  const totInj  = solRows.reduce((s, r) => s + r.injected, 0) + adaRows.reduce((s, r) => s + r.injected, 0);
  const totInvested = INITIAL_CAPITAL * 2 + totInj;

  console.log(`\n${'━'.repeat(55)}`);
  console.log(' RESUMEN');
  console.log('━'.repeat(55));
  console.log(` Capital inicial (2 bots):     $${(INITIAL_CAPITAL * 2).toLocaleString()}`);
  if (MONTHLY_INJECTION > 0) {
    console.log(` Capital inyectado:            $${totInj.toLocaleString()}`);
    console.log(` Total invertido:              $${totInvested.toLocaleString()}`);
  }
  console.log(` Capital final SOL:            ${fmtUSD(solFin)}`);
  console.log(` Capital final ADA:            ${fmtUSD(adaFin)}`);
  console.log(` Capital final COMBINADO:      ${fmtUSD(solFin + adaFin)}`);
  console.log(` Multiplicador sobre invertido: ${((solFin + adaFin) / totInvested).toFixed(1)}x`);
  console.log(` Período:                       ${months} meses`);
  console.log('━'.repeat(55));
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
