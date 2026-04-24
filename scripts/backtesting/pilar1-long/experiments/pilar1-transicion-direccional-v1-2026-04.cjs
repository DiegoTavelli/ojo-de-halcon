/**
 * Backtest Pilar 1 Transición Direccional — V1
 *
 * Estrategia:
 *   1. Corre neutral grid como base (idéntico al modelo consolidado)
 *   2. Al detectar señal de bull run al final de un mes → cierra grid, abre LONG
 *   3. LONG captura la tendencia con trailing stop
 *   4. Al cerrar LONG → reabre neutral grid centrado en el nuevo precio
 *
 * Señales de entrada (dos variantes):
 *   Sensible: 1 shift ↑ en el mes + BTC mensual >8%
 *   Estricta: 2 shifts ↑ + mes anterior también ↑ + BTC mensual >10%
 *
 * Señales de salida del LONG (cuatro variantes):
 *   A: Trailing stop 15% desde el pico
 *   B: Trailing stop 20% desde el pico
 *   C: BTC 7d < -5% (tendencia macro revertida)
 *   D: Trailing 20% OR BTC 7d < -5% (combinado)
 *
 * Uso:
 *   node pilar1-transicion-direccional-v1-2026-04.cjs
 *   node pilar1-transicion-direccional-v1-2026-04.cjs --symbol=ADAUSDT
 *   node pilar1-transicion-direccional-v1-2026-04.cjs --capital=1765
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

const argSym = process.argv.find(a => a.startsWith('--symbol='));
const SYMBOL = argSym ? argSym.split('=')[1].toUpperCase() : 'SOLUSDT';
const argCap = process.argv.find(a => a.startsWith('--capital='));
const INITIAL_CAPITAL = argCap ? parseFloat(argCap.split('=')[1]) : 1765;

// ─── Parámetros grid neutral (idénticos al modelo consolidado) ────────────
const LEVERAGE      = 3;
const GRIDS         = 60;
const RANGE_PCT     = 0.40;
const GRID_SPACING  = RANGE_PCT / GRIDS;
const PROFIT_CYCLE  = 0.41;
const COMPOUND_TRIG = 50;
const CAPITAL_REF   = 1500;
const SHIFT_UPPER   = 0.80;
const SHIFT_LOWER   = 0.20;
const BTC_7D_MIN    = 0.05;
const BTC_BULL_MAX  = 0.35;
const BTC_BEAR_MAX  = -0.28;

// ─── Parámetros direccionales ─────────────────────────────────────────────
// Mínimo de velas en LONG antes de activar trailing (evitar salidas el primer día)
const MIN_LONG_CANDLES = 42; // ~7 días en 4h

const ENTRY_VARIANTS = [
  { id: 'sensible', label: 'Sensible (1↑ + BTC>8%)',           btcMin: 0.08, minUp: 1, requirePrev: false },
  { id: 'estricta', label: 'Estricta (2↑ + prev↑ + BTC>10%)', btcMin: 0.10, minUp: 2, requirePrev: true  },
];

const EXIT_VARIANTS = [
  { id: 'trail15',   label: 'Trail 15%',            trail: 0.15, useBtc: false },
  { id: 'trail20',   label: 'Trail 20%',            trail: 0.20, useBtc: false },
  { id: 'btc7d',     label: 'BTC 7d<-5%',           trail: null,  useBtc: true  },
  { id: 'combo',     label: 'Trail 20% OR BTC<-5%', trail: 0.20, useBtc: true  },
];

// ─── API ──────────────────────────────────────────────────────────────────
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

const monthKey = ts => {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

// Ganancia de ciclos en una vela (idéntico al modelo consolidado)
const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

// Pérdida al cerrar el grid (posición long no emparejada)
const exitPnL = (exitPrice, rMin, rMax, capital) => {
  const center = (rMin + rMax) / 2;
  const pos = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
};

// BTC variación rolling 7 días (42 velas 4h)
const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

// Índice BTC más cercano a un timestamp
const btcIdxAt = (btcKlines, ts) => {
  let lo = 0, hi = btcKlines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (parseInt(btcKlines[mid][0]) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// ─── Simulación combinada (neutral + transición direccional) ──────────────
function runSimulation(klines, btcKlines, btcMonthMap, startTs, entryV, exitV) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  // Estado de la simulación
  let mode         = 'NEUTRAL';   // 'NEUTRAL' | 'LONG'
  let capital      = INITIAL_CAPITAL;
  let pendingGain  = 0;

  // Estado neutral grid
  let active = false;
  let rMin = 0, rMax = 0;

  // Estado LONG
  let longEntryPrice = 0;
  let longPeakPrice  = 0;
  let longCandles    = 0;
  let longEntryCapital = 0;

  // Seguimiento de shifts por mes (para detectar señal de transición)
  let currentMonth    = monthKey(klines[startIdx][0]);
  let mShiftDirs      = [];
  let prevShiftDirs   = [];
  let transitionPending = false; // señal detectada al fin del mes → entrar LONG próxima vela

  // Acumuladores por mes para el reporte
  const rows = [];
  let mMode = 'NEUTRAL';
  let mGainNeutral = 0, mLossNeutral = 0;
  let mGainLong = 0, mLossLong = 0;
  let mShifts = 0, mLongEntries = 0, mLongExits = 0;
  let mCapStart = capital;

  const closeMonth = (month) => {
    rows.push({
      month,
      mode: mMode,
      capStart: mCapStart,
      gainNeutral: mGainNeutral,
      lossNeutral: mLossNeutral,
      gainLong: mGainLong,
      lossLong: mLossLong,
      shifts: mShifts,
      longEntries: mLongEntries,
      longExits: mLongExits,
      capEnd: capital + pendingGain,
    });
  };

  const openMonth = (month) => {
    prevShiftDirs = [...mShiftDirs];
    mShiftDirs    = [];
    currentMonth  = month;
    mMode         = mode;
    mGainNeutral = mLossNeutral = mGainLong = mLossLong = 0;
    mShifts = mLongEntries = mLongExits = 0;
    mCapStart = capital + pendingGain;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle  = klines[i];
    const ts      = parseInt(candle[0]);
    const price   = parseFloat(candle[4]);
    const month   = monthKey(ts);

    // ── Cambio de mes ──────────────────────────────────────────────────
    if (month !== currentMonth) {
      // Evaluar señal de transición al cierre del mes (solo en NEUTRAL)
      if (mode === 'NEUTRAL') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const currUp   = mShiftDirs.filter(s => s === '↑').length;
        const prevUp   = prevShiftDirs.filter(s => s === '↑').length;
        const prevDown = prevShiftDirs.filter(s => s === '↓').length;

        const cond1 = currUp >= entryV.minUp && currUp > mShiftDirs.filter(s => s === '↓').length;
        const cond2 = !entryV.requirePrev || (prevUp > prevDown && prevUp >= 1);
        const cond3 = btcMonth > entryV.btcMin;

        if (cond1 && cond2 && cond3) {
          transitionPending = true;
        }
      }

      closeMonth(currentMonth);
      openMonth(month);
    }

    const btcIdx  = btcIdxAt(btcKlines, ts);
    const btc7d   = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ══════════════════════════════════════════════════════════════════
    // MODO NEUTRAL
    // ══════════════════════════════════════════════════════════════════
    if (mode === 'NEUTRAL') {
      // Activar transición si pendiente
      if (transitionPending && active) {
        transitionPending = false;

        // Cerrar grid: aplicar pérdida si hay posición abierta
        const pnl = exitPnL(price, rMin, rMax, capital + pendingGain);
        if (pnl < 0) {
          const loss = Math.abs(pnl);
          mLossNeutral += loss;
          capital = Math.max(capital + pendingGain - loss, 0);
          pendingGain = 0;
        } else {
          capital += pendingGain;
          pendingGain = 0;
        }

        // Entrar en LONG
        mode             = 'LONG';
        mMode            = 'LONG';
        longEntryPrice   = price;
        longPeakPrice    = price;
        longCandles      = 0;
        longEntryCapital = capital;
        active           = false;
        mLongEntries++;
        continue;
      }

      // ── Grid neutral normal ──────────────────────────────────────────
      const btcMonth = btcMonthMap[month] ?? 0;

      if (!active) {
        if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) {
          rMin = price * (1 - RANGE_PCT / 2);
          rMax = price * (1 + RANGE_PCT / 2);
          active = true;
        }
        continue;
      }

      const pos = (price - rMin) / (rMax - rMin);

      // Shift arriba
      if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) {
        const newCenter = price * 1.075;
        rMin = newCenter * (1 - RANGE_PCT / 2);
        rMax = newCenter * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↑');
        mShifts++;
        continue;
      }
      // Shift abajo
      if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) {
        const newCenter = price * 0.925;
        rMin = newCenter * (1 - RANGE_PCT / 2);
        rMax = newCenter * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↓');
        mShifts++;
        continue;
      }

      // Cierre forzado
      const exitedRange = price < rMin || price > rMax;
      const extremeMove = btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX;
      if (exitedRange || extremeMove) {
        const pnl = exitPnL(price, rMin, rMax, capital + pendingGain);
        if (pnl < 0) {
          const loss = Math.abs(pnl);
          mLossNeutral += loss;
          capital = Math.max(capital + pendingGain - loss, 0);
          pendingGain = 0;
        }
        active = false;
        continue;
      }

      // Ganancias de ciclos
      const gain = candleGain(candle, rMin, rMax, capital + pendingGain);
      mGainNeutral += gain;
      pendingGain  += gain;

      if (pendingGain >= COMPOUND_TRIG) {
        capital    += pendingGain;
        pendingGain = 0;
      }
    }

    // ══════════════════════════════════════════════════════════════════
    // MODO LONG
    // ══════════════════════════════════════════════════════════════════
    else if (mode === 'LONG') {
      longCandles++;

      // Actualizar pico
      if (price > longPeakPrice) longPeakPrice = price;

      // ── Evaluar salida ────────────────────────────────────────────
      let exitSignal = false;

      // Trailing stop (solo después del mínimo de velas)
      if (exitV.trail !== null && longCandles >= MIN_LONG_CANDLES) {
        if (price <= longPeakPrice * (1 - exitV.trail)) exitSignal = true;
      }

      // BTC 7d reversal
      if (exitV.useBtc && btc7d < -BTC_7D_MIN) exitSignal = true;

      // Protección: si pierde más del 30% del capital → salir (stop implícito)
      const currentPnL = capital * LEVERAGE * (price - longEntryPrice) / longEntryPrice;
      if (currentPnL < -capital * 0.30) exitSignal = true;

      if (exitSignal) {
        // Calcular PnL del LONG
        const pricePct = (price - longEntryPrice) / longEntryPrice;
        const pnl      = capital * LEVERAGE * pricePct;

        if (pnl >= 0) {
          mGainLong += pnl;
          capital   += pnl;
        } else {
          const loss = Math.abs(pnl);
          mLossLong += loss;
          capital    = Math.max(capital - loss, 0);
        }

        // Reabrir neutral grid
        mode  = 'NEUTRAL';
        mMode = 'NEUTRAL';
        active = false;
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
        mLongExits++;
        longEntryPrice = longPeakPrice = 0;
        longCandles = 0;
      }
    }
  }

  // Cerrar último mes
  closeMonth(currentMonth);
  return rows;
}

// ─── Comparar vs neutral puro ─────────────────────────────────────────────
function runNeutralBaseline(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital = INITIAL_CAPITAL, pendingGain = 0;
  let active = false, rMin = 0, rMax = 0;
  let currentMonth = monthKey(klines[startIdx][0]);
  let mShiftDirs = [];
  const rows = [];
  let mGain = 0, mLoss = 0, mShifts = 0, mCapStart = capital;

  const closeMonth = (month) => rows.push({ month, capStart: mCapStart, gain: mGain, loss: mLoss, shifts: mShifts, capEnd: capital + pendingGain });
  const openMonth = (month) => { mShiftDirs = []; currentMonth = month; mGain = mLoss = mShifts = 0; mCapStart = capital + pendingGain; };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts = parseInt(candle[0]);
    const price = parseFloat(candle[4]);
    const month = monthKey(ts);
    const btcMonth = btcMonthMap[month] ?? 0;

    if (month !== currentMonth) { closeMonth(currentMonth); openMonth(month); }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    if (!active) {
      if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2); active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);
    if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) {
      const nc = price * 1.075; rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      mShiftDirs.push('↑'); mShifts++;
      continue;
    }
    if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) {
      const nc = price * 0.925; rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      mShiftDirs.push('↓'); mShifts++;
      continue;
    }

    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX;
    if (exitedRange || extremeMove) {
      const pnl = exitPnL(price, rMin, rMax, capital + pendingGain);
      if (pnl < 0) { const l = Math.abs(pnl); mLoss += l; capital = Math.max(capital + pendingGain - l, 0); pendingGain = 0; }
      active = false; continue;
    }

    const gain = candleGain(candle, rMin, rMax, capital + pendingGain);
    mGain += gain; pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
  }
  closeMonth(currentMonth);
  return rows;
}

// ─── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const START_2022 = new Date('2022-08-01').getTime();

  process.stdout.write(`Descargando ${SYMBOL} 4h... `);
  const klines = await fetchAll(SYMBOL, '4h', START_2022);
  console.log(`${klines.length} velas`);

  process.stdout.write('Descargando BTCUSDT 4h... ');
  const btcKlines = await fetchAll('BTCUSDT', '4h', START_2022);
  console.log(`${btcKlines.length} velas`);

  process.stdout.write('Descargando mensuales BTC... ');
  const btcMonthly = await fetchAll('BTCUSDT', '1M', START_2022);
  console.log('OK\n');

  const btcMonthMap = {};
  btcMonthly.forEach(k => {
    btcMonthMap[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });

  const startTs = new Date('2022-08-01').getTime();

  // Baseline neutral puro
  const baseline = runNeutralBaseline(klines, btcKlines, btcMonthMap, startTs);
  const baselineFinal = baseline[baseline.length - 1].capEnd;

  console.log('━'.repeat(100));
  console.log(` PILAR 1 TRANSICIÓN DIRECCIONAL — ${SYMBOL} | Capital: $${INITIAL_CAPITAL.toLocaleString()}`);
  console.log(` Baseline neutral puro: $${Math.round(baselineFinal).toLocaleString()}`);
  console.log('━'.repeat(100));

  const fmtUSD = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;
  const rp = (s, w) => String(s).padStart(w);
  const lp = (s, w) => String(s).padEnd(w);

  for (const entryV of ENTRY_VARIANTS) {
    for (const exitV of EXIT_VARIANTS) {
      const rows = runSimulation(klines, btcKlines, btcMonthMap, startTs, entryV, exitV);
      if (!rows) continue;

      const finalCap = rows[rows.length - 1].capEnd;
      const diff     = finalCap - baselineFinal;
      const diffSign = diff >= 0 ? '+' : '';
      const totalLongGain = rows.reduce((s, r) => s + r.gainLong, 0);
      const totalLongLoss = rows.reduce((s, r) => s + r.lossLong, 0);
      const longTransitions = rows.filter(r => r.longEntries > 0).length;

      console.log(`\n── ENTRADA: ${entryV.label}  |  SALIDA: ${exitV.label}`);
      console.log(`   Capital final: ${fmtUSD(finalCap)}  |  vs neutral: ${diffSign}${fmtUSD(Math.abs(diff))}  |  Transiciones: ${longTransitions}  |  Long ganancia: ${fmtUSD(totalLongGain)}  |  Long pérdida: ${fmtUSD(totalLongLoss)}`);
      console.log(' ' + '─'.repeat(98));
      console.log(` MES       MODO     CAP.INICIO   GRID.GAN   GRID.PER   LONG.GAN   LONG.PER    CAP.FIN   BASE`);
      console.log(' ' + '─'.repeat(98));

      baseline.forEach((b, idx) => {
        const r = rows[idx];
        if (!r) return;
        const modeStr = r.mode === 'LONG' ? '🚀 LONG  ' : '▦ GRID  ';
        console.log(
          ` ${r.month}  ${modeStr}` +
          rp(fmtUSD(r.capStart), 12) +
          rp(r.gainNeutral > 0 ? fmtUSD(r.gainNeutral) : '—', 11) +
          rp(r.lossNeutral > 0 ? fmtUSD(r.lossNeutral) : '—', 11) +
          rp(r.gainLong    > 0 ? fmtUSD(r.gainLong)    : '—', 11) +
          rp(r.lossLong    > 0 ? fmtUSD(r.lossLong)    : '—', 11) +
          rp(fmtUSD(r.capEnd), 11) +
          rp(fmtUSD(b.capEnd), 10)
        );
      });

      console.log(' ' + '─'.repeat(98));
      console.log(` RESULTADO: ${fmtUSD(finalCap)}  |  NEUTRAL PURO: ${fmtUSD(baselineFinal)}  |  DIFERENCIA: ${diffSign}${fmtUSD(Math.abs(diff))} (${diffSign}${((diff/baselineFinal)*100).toFixed(1)}%)`);
    }
  }

  // Tabla resumen comparativa
  console.log('\n' + '━'.repeat(70));
  console.log(' RESUMEN COMPARATIVO — todas las variantes');
  console.log('━'.repeat(70));
  console.log(` ${'ENTRADA'.padEnd(30)} ${'SALIDA'.padEnd(20)} ${'FINAL'.padStart(12)} ${'vs NEUTRAL'.padStart(12)}`);
  console.log(' ' + '─'.repeat(68));

  for (const entryV of ENTRY_VARIANTS) {
    for (const exitV of EXIT_VARIANTS) {
      const rows = runSimulation(klines, btcKlines, btcMonthMap, startTs, entryV, exitV);
      if (!rows) continue;
      const finalCap = rows[rows.length - 1].capEnd;
      const diff = finalCap - baselineFinal;
      const sign = diff >= 0 ? '+' : '';
      console.log(` ${entryV.label.padEnd(30)} ${exitV.label.padEnd(20)} ${fmtUSD(finalCap).padStart(12)} ${(sign + fmtUSD(Math.abs(diff))).padStart(12)}`);
    }
  }

  console.log(' ' + '─'.repeat(68));
  console.log(` ${'NEUTRAL PURO (baseline)'.padEnd(52)} ${fmtUSD(baselineFinal).padStart(12)}`);
  console.log('━'.repeat(70));
}

main().catch(console.error);
