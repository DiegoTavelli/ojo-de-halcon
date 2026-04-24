/**
 * Backtest Pilar 1 Transición Direccional — V2
 *
 * Mejoras sobre V1:
 *   - Log detallado de cada transición (entrada, pico, salida, duración, motivo)
 *   - Nueva variante de capital: 'half_1x' — mitad del capital sin apalancamiento
 *     La otra mitad queda idle (protegida) hasta que cierra el LONG
 *
 * Variantes de capital:
 *   full_3x  — capital completo con 3x leverage (V1)
 *   half_1x  — mitad del capital con 1x leverage, otra mitad guardada
 *
 * Solo corre la variante ganadora de V1: Sensible + BTC 7d<-5%
 * Plus Trail 20% como referencia de trailing clásico.
 *
 * Uso:
 *   node pilar1-transicion-direccional-v2-2026-04.cjs
 *   node pilar1-transicion-direccional-v2-2026-04.cjs --symbol=ADAUSDT
 *   node pilar1-transicion-direccional-v2-2026-04.cjs --capital=1765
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

// ─── Parámetros grid neutral ──────────────────────────────────────────────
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
const MIN_LONG_CANDLES = 42; // ~7 días antes de activar trailing

// ─── Variantes a comparar ─────────────────────────────────────────────────
// Entrada: solo Sensible (ganadora de V1)
const ENTRY = { btcMin: 0.08, minUp: 1, requirePrev: false };

// Salidas × modos de capital
const VARIANTS = [
  { label: 'full_3x + BTC 7d<-5%',    exitTrail: null, exitBtc: true,  capMode: 'full_3x' },
  { label: 'full_3x + Trail 20%',      exitTrail: 0.20, exitBtc: false, capMode: 'full_3x' },
  { label: 'half_1x + BTC 7d<-5%',    exitTrail: null, exitBtc: true,  capMode: 'half_1x' },
  { label: 'half_1x + Trail 20%',      exitTrail: 0.20, exitBtc: false, capMode: 'half_1x' },
  { label: 'half_1x + Trail 20% OR BTC<-5%', exitTrail: 0.20, exitBtc: true, capMode: 'half_1x' },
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
        res.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { reject(e); } });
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

const dateStr = ts => new Date(parseInt(ts)).toISOString().slice(0, 10);

const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

const gridExitPnL = (exitPrice, rMin, rMax, capital) => {
  const center = (rMin + rMax) / 2;
  const pos = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
};

const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

const btcIdxAt = (btcKlines, ts) => {
  let lo = 0, hi = btcKlines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (parseInt(btcKlines[mid][0]) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// ─── Simulación ───────────────────────────────────────────────────────────
function runSimulation(klines, btcKlines, btcMonthMap, startTs, variant) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let mode        = 'NEUTRAL';
  let capital     = INITIAL_CAPITAL;
  let pendingGain = 0;

  // Grid
  let active = false, rMin = 0, rMax = 0;

  // LONG
  let longEntryPrice    = 0;
  let longPeakPrice     = 0;
  let longEntryTs       = 0;
  let longCandles       = 0;
  let savedCapital      = 0; // solo para half_1x
  let longLeverage      = variant.capMode === 'half_1x' ? 1 : LEVERAGE;

  // Señal
  let currentMonth      = monthKey(klines[startIdx][0]);
  let mShiftDirs        = [];
  let prevShiftDirs     = [];
  let transitionPending = false;

  // Reporte mensual
  const rows = [];
  let mGainN = 0, mLossN = 0, mGainL = 0, mLossL = 0, mShifts = 0;
  let mCapStart = capital;

  // Log de transiciones
  const transitions = [];

  const closeMonth = m => rows.push({
    month: m, capStart: mCapStart,
    gainN: mGainN, lossN: mLossN, gainL: mGainL, lossL: mLossL,
    shifts: mShifts, mode,
    capEnd: capital + pendingGain + savedCapital,
  });

  const openMonth = m => {
    prevShiftDirs = [...mShiftDirs]; mShiftDirs = [];
    currentMonth = m; mGainN = mLossN = mGainL = mLossL = mShifts = 0;
    mCapStart = capital + pendingGain + savedCapital;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      if (mode === 'NEUTRAL') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const currUp   = mShiftDirs.filter(s => s === '↑').length;
        const currDown = mShiftDirs.filter(s => s === '↓').length;
        const prevUp   = prevShiftDirs.filter(s => s === '↑').length;
        const prevDown = prevShiftDirs.filter(s => s === '↓').length;
        const cond1 = currUp >= ENTRY.minUp && currUp > currDown;
        const cond2 = !ENTRY.requirePrev || (prevUp > prevDown && prevUp >= 1);
        const cond3 = btcMonth > ENTRY.btcMin;
        if (cond1 && cond2 && cond3) transitionPending = true;
      }
      closeMonth(currentMonth);
      openMonth(month);
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ── MODO NEUTRAL ──────────────────────────────────────────────────
    if (mode === 'NEUTRAL') {
      if (transitionPending && active) {
        transitionPending = false;

        // Cerrar grid
        const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
        if (pnl < 0) {
          capital = Math.max(capital + pendingGain + pnl, 0);
        } else {
          capital += pendingGain;
        }
        pendingGain = 0;
        active = false;

        // Calcular capital del LONG según modo
        const totalCap = capital;
        if (variant.capMode === 'half_1x') {
          savedCapital = totalCap / 2;
          capital      = totalCap / 2;
        }

        // Entrar LONG
        mode           = 'LONG';
        longEntryPrice = price;
        longPeakPrice  = price;
        longEntryTs    = ts;
        longCandles    = 0;
        longLeverage   = variant.capMode === 'half_1x' ? 1 : LEVERAGE;
        continue;
      }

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
      if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) {
        const nc = price * 1.075;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↑'); mShifts++;
        continue;
      }
      if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) {
        const nc = price * 0.925;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↓'); mShifts++;
        continue;
      }

      if (price < rMin || price > rMax || btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX) {
        const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
        if (pnl < 0) { mLossN += Math.abs(pnl); capital = Math.max(capital + pendingGain + pnl, 0); pendingGain = 0; }
        active = false; continue;
      }

      const gain = candleGain(candle, rMin, rMax, capital + pendingGain);
      mGainN += gain; pendingGain += gain;
      if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
    }

    // ── MODO LONG ─────────────────────────────────────────────────────
    else if (mode === 'LONG') {
      longCandles++;
      if (price > longPeakPrice) longPeakPrice = price;

      let exitSignal  = false;
      let exitReason  = '';

      // Trailing stop
      if (variant.exitTrail !== null && longCandles >= MIN_LONG_CANDLES) {
        if (price <= longPeakPrice * (1 - variant.exitTrail)) {
          exitSignal = true;
          exitReason = `Trail ${(variant.exitTrail*100).toFixed(0)}% desde pico`;
        }
      }
      // BTC 7d reversal
      if (variant.exitBtc && btc7d < -BTC_7D_MIN && !exitSignal) {
        exitSignal = true;
        exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`;
      }
      // Stop de emergencia: -30% del capital (mismo en ambos modos)
      const currentPnL = capital * longLeverage * (price - longEntryPrice) / longEntryPrice;
      if (currentPnL < -capital * 0.30 && !exitSignal) {
        exitSignal = true;
        exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pricePct = (price - longEntryPrice) / longEntryPrice;
        const pnl      = capital * longLeverage * pricePct;
        const durationDays = Math.round((ts - longEntryTs) / 86400000);

        transitions.push({
          entryDate:  dateStr(longEntryTs),
          exitDate:   dateStr(ts),
          days:       durationDays,
          entryPrice: longEntryPrice,
          peakPrice:  longPeakPrice,
          exitPrice:  price,
          peakGain:   ((longPeakPrice - longEntryPrice) / longEntryPrice * 100).toFixed(1),
          finalMove:  (pricePct * 100).toFixed(1),
          pnl:        Math.round(pnl),
          capMode:    variant.capMode,
          exitReason,
        });

        if (pnl >= 0) { mGainL += pnl; capital += pnl; }
        else { const l = Math.abs(pnl); mLossL += l; capital = Math.max(capital - l, 0); }

        // Recuperar capital guardado
        if (variant.capMode === 'half_1x') {
          capital += savedCapital;
          savedCapital = 0;
        }

        // Reabrir grid
        mode = 'NEUTRAL';
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }
  }

  closeMonth(currentMonth);
  return { rows, transitions };
}

// ─── Neutral baseline ─────────────────────────────────────────────────────
function runBaseline(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return 0;
  let capital = INITIAL_CAPITAL, pendingGain = 0;
  let active = false, rMin = 0, rMax = 0;
  let currentMonth = monthKey(klines[startIdx][0]);
  let mShiftDirs = [];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i]; const ts = parseInt(candle[0]); const price = parseFloat(candle[4]);
    const month = monthKey(ts); const btcMonth = btcMonthMap[month] ?? 0;
    if (month !== currentMonth) { mShiftDirs = []; currentMonth = month; }
    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;
    if (!active) {
      if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) { rMin = price*(1-RANGE_PCT/2); rMax = price*(1+RANGE_PCT/2); active = true; }
      continue;
    }
    const pos = (price-rMin)/(rMax-rMin);
    if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) { const nc=price*1.075; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); mShiftDirs.push('↑'); continue; }
    if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) { const nc=price*0.925; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); mShiftDirs.push('↓'); continue; }
    if (price < rMin || price > rMax || btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX) {
      const pnl = gridExitPnL(price, rMin, rMax, capital+pendingGain);
      if (pnl < 0) { capital = Math.max(capital+pendingGain+pnl, 0); pendingGain = 0; }
      active = false; continue;
    }
    const gain = candleGain(candle, rMin, rMax, capital+pendingGain);
    pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
  }
  return capital + pendingGain;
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
  btcMonthly.forEach(k => { btcMonthMap[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]); });

  const startTs = new Date('2022-08-01').getTime();
  const baseline = runBaseline(klines, btcKlines, btcMonthMap, startTs);

  const fmtUSD  = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;
  const fmtPct  = n => (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
  const rp = (s, w) => String(s).padStart(w);

  console.log('━'.repeat(90));
  console.log(` PILAR 1 TRANSICIÓN DIRECCIONAL V2 — ${SYMBOL} | Capital: $${INITIAL_CAPITAL.toLocaleString()}`);
  console.log(` Señal entrada: Sensible (1↑ + BTC mensual >8%)`);
  console.log(` Neutral puro baseline: ${fmtUSD(baseline)}`);
  console.log('━'.repeat(90));

  const allResults = [];

  for (const v of VARIANTS) {
    const { rows, transitions } = runSimulation(klines, btcKlines, btcMonthMap, startTs, v);
    const finalCap = rows[rows.length - 1].capEnd;
    allResults.push({ label: v.label, finalCap, transitions });

    const diff = finalCap - baseline;
    const sign = diff >= 0 ? '+' : '';

    console.log(`\n${'━'.repeat(90)}`);
    console.log(` VARIANTE: ${v.label}`);
    console.log(` Capital final: ${fmtUSD(finalCap)}  |  vs neutral: ${sign}${fmtUSD(Math.abs(diff))} (${sign}${((diff/baseline)*100).toFixed(1)}%)`);
    console.log(`${'━'.repeat(90)}`);

    // Log de transiciones
    if (transitions.length === 0) {
      console.log(' (sin transiciones LONG en este período)');
    } else {
      console.log(` ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'P.ENTRADA'.padStart(11)} ${'PICO'.padStart(9)} ${'GANMAX%'.padStart(9)} ${'P.SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'PNL'.padStart(10)} MOTIVO`);
      console.log(' ' + '─'.repeat(88));
      for (const t of transitions) {
        console.log(
          ` ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}` +
          rp(t.days, 5) +
          rp(`$${t.entryPrice.toFixed(3)}`, 11) +
          rp(`$${t.peakPrice.toFixed(3)}`, 9) +
          rp(`+${t.peakGain}%`, 9) +
          rp(`$${t.exitPrice.toFixed(3)}`, 10) +
          rp(`${t.finalMove}%`, 7) +
          rp(fmtUSD(t.pnl), 10) +
          ` ${t.exitReason}`
        );
      }
    }

    // Tabla mensual resumida (solo meses con actividad LONG o cambio relevante)
    console.log(`\n MES       MODO      CAP.INICIO    GRID.G    GRID.P    LONG.G    LONG.P    CAP.FIN`);
    console.log(' ' + '─'.repeat(85));
    for (const r of rows) {
      const modeStr = r.mode === 'LONG' ? '🚀 LONG ' : '▦ GRID ';
      const hasActivity = r.gainN > 0 || r.lossN > 0 || r.gainL > 0 || r.lossL > 0;
      if (!hasActivity && r.mode === 'NEUTRAL') continue; // omitir meses $0 inactivos
      console.log(
        ` ${r.month}  ${modeStr}` +
        rp(fmtUSD(r.capStart), 13) +
        rp(r.gainN > 1 ? fmtUSD(r.gainN) : '—', 10) +
        rp(r.lossN > 1 ? fmtUSD(r.lossN) : '—', 10) +
        rp(r.gainL > 1 ? fmtUSD(r.gainL) : '—', 10) +
        rp(r.lossL > 1 ? fmtUSD(r.lossL) : '—', 10) +
        rp(fmtUSD(r.capEnd), 11)
      );
    }
  }

  // ── Resumen comparativo final ────────────────────────────────────────────
  console.log('\n' + '━'.repeat(60));
  console.log(' RESUMEN COMPARATIVO');
  console.log('━'.repeat(60));
  console.log(` ${'VARIANTE'.padEnd(42)} ${'FINAL'.padStart(10)} ${'vs NEUTRAL'.padStart(12)}`);
  console.log(' ' + '─'.repeat(58));
  for (const r of allResults) {
    const diff = r.finalCap - baseline;
    const sign = diff >= 0 ? '+' : '';
    console.log(` ${r.label.padEnd(42)} ${fmtUSD(r.finalCap).padStart(10)} ${(sign + fmtUSD(Math.abs(diff))).padStart(12)}`);
  }
  console.log(' ' + '─'.repeat(58));
  console.log(` ${'NEUTRAL PURO (baseline)'.padEnd(42)} ${fmtUSD(baseline).padStart(10)}`);
  console.log('━'.repeat(60));
}

main().catch(console.error);
