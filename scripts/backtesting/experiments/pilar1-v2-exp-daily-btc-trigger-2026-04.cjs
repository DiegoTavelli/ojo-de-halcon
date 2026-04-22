/**
 * Backtest Pilar 1 — V2 Daily Trigger (experimental)
 *
 * Diferencia vs pilar1-stable.cjs:
 *   Stable:    BTC 7 días >5% → trigger shift
 *   Este (V2): Trigger diario — activa shift si:
 *     Opción A: BTC mueve >3% en el día actual Y >2% en el día anterior (misma dirección)
 *     Opción B: BTC acumula >5% en los últimos 2 días combinados
 *   La condición de posición (>80%/<20%) sigue igual.
 *   Parámetros configurables via CLI: --trigger=A|B|both (default: both)
 *
 * Uso:
 *   node pilar1-v2-daily-trigger.cjs                         → ambas opciones, $1500 inicial, sin inyección
 *   node pilar1-v2-daily-trigger.cjs --capital=100 --injection=50
 *   node pilar1-v2-daily-trigger.cjs --trigger=A             → solo Opción A
 *   node pilar1-v2-daily-trigger.cjs --trigger=B             → solo Opción B
 *
 * Objetivo: comparar si detectar la tendencia en 2 días en vez de 7
 * mejora el resultado (más shifts, menos forced closes, más capital final)
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros del grid (validados — no modificar) ───────────────────────────
const LEVERAGE      = 3;
const GRIDS         = 60;
const RANGE_PCT     = 0.40;
const GRID_SPACING  = RANGE_PCT / GRIDS;
const PROFIT_CYCLE  = 0.41;
const COMPOUND_TRIG = 50;
const CAPITAL_REF   = 1500;

const SHIFT_UPPER   = 0.80;
const SHIFT_LOWER   = 0.20;
const SHIFT_PCT     = 0.15;
const BTC_BULL_MAX  = 0.35;
const BTC_BEAR_MAX  = -0.28;

// ─── Parámetros del nuevo trigger diario ─────────────────────────────────────
// Opción A: día actual >3% Y día anterior >2% (misma dirección)
const DAY_TRIGGER_A1 = 0.03;  // movimiento mínimo del día actual
const DAY_TRIGGER_A2 = 0.02;  // movimiento mínimo del día anterior
// Opción B: acumulado 2 días >5%
const DAY_TRIGGER_B  = 0.05;  // movimiento acumulado en 2 días
// 1 día = 6 velas 4h
const CANDLES_1D     = 6;

// ─── CLI ──────────────────────────────────────────────────────────────────────
const argInj     = process.argv.find(a => a.startsWith('--injection='));
const MONTHLY_INJECTION = argInj ? parseFloat(argInj.split('=')[1]) : 0;
const argCap     = process.argv.find(a => a.startsWith('--capital='));
const INITIAL_CAPITAL   = argCap ? parseFloat(argCap.split('=')[1]) : CAPITAL_REF;
const argTrig    = process.argv.find(a => a.startsWith('--trigger='));
const TRIGGER_MODE = argTrig ? argTrig.split('=')[1].toLowerCase() : 'both';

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

// Trigger diario: recibe el índice actual en btcKlines
// Devuelve { up: bool, down: bool } según el modo activo
const dailyTrigger = (btcKlines, idx) => {
  if (idx < CANDLES_1D * 2) return { up: false, down: false };

  const closeNow  = parseFloat(btcKlines[idx][4]);
  const close1d   = parseFloat(btcKlines[Math.max(0, idx - CANDLES_1D)][4]);
  const close2d   = parseFloat(btcKlines[Math.max(0, idx - CANDLES_1D * 2)][4]);

  const moveToday = (closeNow - close1d) / close1d;   // último día
  const moveYest  = (close1d  - close2d) / close2d;   // día anterior
  const move2d    = (closeNow - close2d) / close2d;   // acumulado 2 días

  let triggerUpA   = false, triggerDownA = false;
  let triggerUpB   = false, triggerDownB = false;

  // Opción A: dos días consecutivos en la misma dirección
  if (TRIGGER_MODE === 'A' || TRIGGER_MODE === 'both') {
    triggerUpA   = moveToday > DAY_TRIGGER_A1 && moveYest > DAY_TRIGGER_A2;
    triggerDownA = moveToday < -DAY_TRIGGER_A1 && moveYest < -DAY_TRIGGER_A2;
  }

  // Opción B: acumulado 2 días supera el threshold
  if (TRIGGER_MODE === 'B' || TRIGGER_MODE === 'both') {
    triggerUpB   = move2d > DAY_TRIGGER_B;
    triggerDownB = move2d < -DAY_TRIGGER_B;
  }

  return {
    up:   triggerUpA   || triggerUpB,
    down: triggerDownA || triggerDownB,
    // para debug
    moveToday: (moveToday * 100).toFixed(2),
    moveYest:  (moveYest  * 100).toFixed(2),
    move2d:    (move2d    * 100).toFixed(2),
  };
};

// Mapa variación mensual BTC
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

// ─── Simulación ───────────────────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, injection) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital     = INITIAL_CAPITAL;
  let active      = false;
  let rMin = 0, rMax = 0;
  let pendingGain = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  let mCapStart = capital, mInjected = 0, mGain = 0, mLoss = 0;
  let mShifts = 0, mShiftDirs = [], mCompounds = 0;
  const rows = [];

  const closeMonth = (month) => rows.push({
    month, capStart: mCapStart, injected: mInjected,
    gain: mGain, loss: mLoss, net: mGain - mLoss,
    compounds: mCompounds, shifts: mShifts, shiftDirs: mShiftDirs.join(''),
    capEnd: capital + pendingGain,
  });

  const openMonth = (month) => {
    mCapStart = capital + pendingGain;
    mInjected = mGain = mLoss = mShifts = mCompounds = 0;
    mShiftDirs = []; currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      closeMonth(currentMonth);
      openMonth(month);
      if (injection > 0) { capital += injection; mInjected = injection; }
    }

    const btcIdx       = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const trigger      = btcIdx > 0 ? dailyTrigger(btcKlines, btcIdx) : { up: false, down: false };

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift arriba con trigger diario
    if (pos > SHIFT_UPPER && trigger.up) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↑');
      continue;
    }

    // Shift abajo con trigger diario
    if (pos < SHIFT_LOWER && trigger.down) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↓');
      continue;
    }

    // Salida forzada
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        mLoss  += loss;
        capital = Math.max(capital - loss, 0);
      }
      active = false;
      continue;
    }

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

// ─── Formateo de tabla ────────────────────────────────────────────────────────
const fmtUSD = n => {
  if (Math.abs(n) >= 1e9)  return `$${(n / 1e6).toFixed(0)}M`;
  if (Math.abs(n) >= 1e6)  return `$${(n / 1e6).toFixed(3)}M`;
  if (Math.abs(n) >= 1000) return `$${n.toLocaleString('en', { maximumFractionDigits: 0 })}`;
  return `$${n.toFixed(2)}`;
};
const lp = (s, n) => String(s).padEnd(n);
const rp = (s, n) => String(s).padStart(n);
const INJ_COL = MONTHLY_INJECTION > 0;
const W = INJ_COL ? 122 : 110;

function printTable(label, rows, injection) {
  console.log('\n' + '═'.repeat(W));
  console.log(` ${label}`);
  console.log('═'.repeat(W));
  console.log(
    lp('MES', 8) + rp('CAP.INICIO', 13) +
    (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) + rp('PÉRDIDA', 11) +
    rp('NETO MES', 12) + rp('REINVERS', 9) +
    rp('SHIFTS', 10) + rp('CAP.FIN', 14)
  );
  console.log('─'.repeat(W));

  let totGain = 0, totLoss = 0, totComp = 0, totShifts = 0, totInj = 0;
  rows.forEach(r => {
    totGain += r.gain; totLoss += r.loss; totComp += r.compounds;
    totShifts += r.shifts; totInj += r.injected;
    const shiftsLabel = r.shifts > 0 ? `${r.shifts}(${r.shiftDirs})` : '—';
    console.log(
      lp(r.month, 8) + rp(fmtUSD(r.capStart), 13) +
      (INJ_COL ? rp(r.injected > 0 ? fmtUSD(r.injected) : '—', 11) : '') +
      rp(r.gain > 0 ? fmtUSD(r.gain) : '$0', 12) +
      rp(r.loss > 0 ? fmtUSD(r.loss) : '—', 11) +
      rp(r.net !== 0 ? fmtUSD(r.net) : '$0', 12) +
      rp(r.compounds > 0 ? r.compounds : '—', 9) +
      rp(shiftsLabel, 10) +
      rp(fmtUSD(r.capEnd), 14)
    );
  });

  console.log('─'.repeat(W));
  const capFin = rows[rows.length - 1]?.capEnd ?? 0;
  console.log(
    lp('TOTAL', 8) + rp(fmtUSD(INITIAL_CAPITAL), 13) +
    (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) + rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) +
    rp(totComp, 9) + rp(totShifts, 10) + rp(fmtUSD(capFin), 14)
  );
}

function printCombined(solRows, adaRows, injection) {
  const W2 = INJ_COL ? 115 : 103;
  console.log('\n' + '═'.repeat(W2));
  console.log(' TABLA COMBINADA — SOLUSDT + ADAUSDT');
  console.log('═'.repeat(W2));
  console.log(
    lp('MES', 8) + (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) + rp('PÉRDIDA', 11) + rp('NETO MES', 12) +
    rp('CAP.SOL', 14) + rp('CAP.ADA', 14) + rp('COMBINADO', 14)
  );
  console.log('─'.repeat(W2));

  let totGain = 0, totLoss = 0, totInj = 0;
  const allMonths = [...new Set([...solRows.map(r => r.month), ...adaRows.map(r => r.month)])].sort();

  allMonths.forEach(month => {
    const sol = solRows.find(r => r.month === month) || {};
    const ada = adaRows.find(r => r.month === month) || {};
    const g = (sol.gain || 0) + (ada.gain || 0);
    const l = (sol.loss || 0) + (ada.loss || 0);
    const inj = (sol.injected || 0) + (ada.injected || 0);
    totGain += g; totLoss += l; totInj += inj;
    console.log(
      lp(month, 8) + (INJ_COL ? rp(inj > 0 ? fmtUSD(inj) : '—', 11) : '') +
      rp(g > 0 ? fmtUSD(g) : '$0', 12) +
      rp(l > 0 ? fmtUSD(l) : '—', 11) +
      rp((g - l) !== 0 ? fmtUSD(g - l) : '$0', 12) +
      rp(sol.capEnd != null ? fmtUSD(sol.capEnd) : '—', 14) +
      rp(ada.capEnd != null ? fmtUSD(ada.capEnd) : '—', 14) +
      rp(sol.capEnd != null && ada.capEnd != null ? fmtUSD(sol.capEnd + ada.capEnd) : '—', 14)
    );
  });

  console.log('─'.repeat(W2));
  const solFin = solRows[solRows.length - 1]?.capEnd ?? 0;
  const adaFin = adaRows[adaRows.length - 1]?.capEnd ?? 0;
  console.log(
    lp('TOTAL', 8) + (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) + rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) + ' '.repeat(28) +
    rp(fmtUSD(solFin + adaFin), 14)
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  const triggerDesc = {
    A:    `Opción A: día actual >${(DAY_TRIGGER_A1*100).toFixed(0)}% + día anterior >${(DAY_TRIGGER_A2*100).toFixed(0)}%`,
    B:    `Opción B: acumulado 2 días >${(DAY_TRIGGER_B*100).toFixed(0)}%`,
    both: `Opciones A+B combinadas (activa cualquiera de las dos)`,
  }[TRIGGER_MODE] || TRIGGER_MODE;

  console.log('━'.repeat(65));
  console.log(' BACKTEST PILAR 1 — V2 Daily Trigger (experimental)');
  console.log(` Trigger: ${triggerDesc}`);
  if (MONTHLY_INJECTION > 0)
    console.log(` Inyección: $${MONTHLY_INJECTION}/bot/mes ($${MONTHLY_INJECTION*2}/mes total)`);
  console.log(` Capital inicial: $${INITIAL_CAPITAL}/bot ($${INITIAL_CAPITAL*2} total)`);
  console.log('━'.repeat(65));

  const START = new Date('2022-08-01').getTime();
  console.log('Descargando SOLUSDT 4h...'); const solKlines = await fetchAll('SOLUSDT', '4h', START);
  console.log(`${solKlines.length} velas`);
  console.log('Descargando ADAUSDT 4h...'); const adaKlines = await fetchAll('ADAUSDT', '4h', START);
  console.log(`${adaKlines.length} velas`);
  console.log('Descargando BTCUSDT 4h...'); const btcKlines = await fetchAll('BTCUSDT', '4h', START);
  console.log(`${btcKlines.length} velas`);
  console.log('Descargando mensuales...');
  const btcMonthly = await fetchAll('BTCUSDT', '1M', START);
  const solMonthly = await fetchAll('SOLUSDT', '1M', START);
  console.log('OK\n');

  const btcMonthMap = buildBtcMonthMap(btcMonthly);
  const solStart    = new Date('2022-08-01').getTime();
  const adaStart    = new Date('2022-08-01').getTime();

  console.log(`Grid: 60 niveles | 40% rango | 3x | Compounding $${COMPOUND_TRIG} | Trigger diario (${TRIGGER_MODE.toUpperCase()}) | ~44 meses`);

  const solRows = simulate(solKlines, btcKlines, btcMonthMap, solStart, MONTHLY_INJECTION);
  const adaRows = simulate(adaKlines, btcKlines, btcMonthMap, adaStart, MONTHLY_INJECTION);

  const solLabel = `SOLUSDT — Daily Trigger (${TRIGGER_MODE.toUpperCase()})${MONTHLY_INJECTION > 0 ? ` + $${MONTHLY_INJECTION}/mes inyección` : ''}`;
  const adaLabel = `ADAUSDT — Daily Trigger (${TRIGGER_MODE.toUpperCase()})${MONTHLY_INJECTION > 0 ? ` + $${MONTHLY_INJECTION}/mes inyección` : ''}`;

  printTable(solLabel, solRows, MONTHLY_INJECTION);
  printTable(adaLabel, adaRows, MONTHLY_INJECTION);
  printCombined(solRows, adaRows, MONTHLY_INJECTION);

  // ─── Resumen comparativo ───────────────────────────────────────────────────
  const solFin = solRows[solRows.length - 1]?.capEnd ?? 0;
  const adaFin = adaRows[adaRows.length - 1]?.capEnd ?? 0;
  const totInj = solRows.reduce((s, r) => s + r.injected, 0) + adaRows.reduce((s, r) => s + r.injected, 0);
  const totInvested = INITIAL_CAPITAL * 2 + totInj;
  const solShifts = solRows.reduce((s, r) => s + r.shifts, 0);
  const adaShifts = adaRows.reduce((s, r) => s + r.shifts, 0);
  const solForced = solRows.filter(r => r.loss > 0).length;
  const adaForced = adaRows.filter(r => r.loss > 0).length;

  console.log(`\n${'━'.repeat(65)}`);
  console.log(' RESUMEN');
  console.log('━'.repeat(65));
  console.log(` Capital inicial (2 bots):     $${(INITIAL_CAPITAL * 2).toLocaleString()}`);
  if (MONTHLY_INJECTION > 0) {
    console.log(` Capital inyectado:            $${totInj.toLocaleString()}`);
    console.log(` Total invertido:              $${totInvested.toLocaleString()}`);
  }
  console.log(` Capital final SOL:            ${fmtUSD(solFin)}`);
  console.log(` Capital final ADA:            ${fmtUSD(adaFin)}`);
  console.log(` Capital final COMBINADO:      ${fmtUSD(solFin + adaFin)}`);
  console.log(` Multiplicador sobre invertido: ${((solFin + adaFin) / totInvested).toFixed(1)}x`);
  console.log(` Shifts totales: SOL ${solShifts} | ADA ${adaShifts}`);
  console.log(` Meses con pérdida: SOL ${solForced} | ADA ${adaForced}`);
  console.log(` Período: 44 meses`);
  console.log('━'.repeat(65));

  console.log(`\n📊 PARA COMPARAR CON EL MODELO STABLE (BTC 7d >5%):`);
  console.log(`   Referencia: node scripts/backtesting/pilar1-stable.cjs --capital=${INITIAL_CAPITAL}${MONTHLY_INJECTION > 0 ? ` --injection=${MONTHLY_INJECTION}` : ''}`);
})();
