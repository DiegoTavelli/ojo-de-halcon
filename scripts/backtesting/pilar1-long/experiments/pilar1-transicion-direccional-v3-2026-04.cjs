/**
 * Backtest Pilar 1 Transición Direccional — V3
 *
 * Mejoras sobre V2:
 *   - Filtro de entrada: BTC 7d > 0% en el momento de entrar al LONG
 *     Si BTC ya está cayendo cuando se dispara la señal → cancelar transición
 *   - Solo variante ganadora: full_3x + BTC 7d<-5% (probada mejor en V1/V2)
 *   - Log de transiciones ampliado: incluye rango de rejilla al reabrir
 *     (precio salida, rMin al reabrir, rMax al reabrir, % de posición precio vs rango)
 *   - Log de señales filtradas: muestra cuándo se descartó una transición por el filtro
 *
 * Uso:
 *   node pilar1-transicion-direccional-v3-2026-04.cjs
 *   node pilar1-transicion-direccional-v3-2026-04.cjs --symbol=ADAUSDT
 *   node pilar1-transicion-direccional-v3-2026-04.cjs --capital=1765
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
const LEVERAGE         = 3;
const GRIDS            = 60;
const RANGE_PCT        = 0.40;
const GRID_SPACING     = RANGE_PCT / GRIDS;
const PROFIT_CYCLE     = 0.41;
const COMPOUND_TRIG    = 50;
const CAPITAL_REF      = 1500;
const SHIFT_UPPER      = 0.80;
const SHIFT_LOWER      = 0.20;
const BTC_7D_MIN       = 0.05;
const BTC_BULL_MAX     = 0.35;
const BTC_BEAR_MAX     = -0.28;
const MIN_LONG_CANDLES = 42; // ~7 días antes de activar trailing

// ─── Señal de entrada ─────────────────────────────────────────────────────
const ENTRY = { btcMin: 0.08, minUp: 1, requirePrev: false };

// ─── Variantes — solo full_3x, comparando con/sin filtro BTC 7d ──────────
const VARIANTS = [
  {
    label:      'full_3x + BTC 7d<-5% (SIN filtro entrada)',
    exitTrail:  null,
    exitBtc:    true,
    entryFilter: false,  // V2 baseline — sin filtro
  },
  {
    label:      'full_3x + BTC 7d<-5% + filtro BTC>0% al entrar',
    exitTrail:  null,
    exitBtc:    true,
    entryFilter: true,   // V3 — filtro nuevo
  },
  {
    label:      'full_3x + Trail 20% + filtro BTC>0% al entrar',
    exitTrail:  0.20,
    exitBtc:    false,
    entryFilter: true,
  },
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

  let active = false, rMin = 0, rMax = 0;

  let longEntryPrice = 0;
  let longPeakPrice  = 0;
  let longEntryTs    = 0;
  let longCandles    = 0;

  let currentMonth      = monthKey(klines[startIdx][0]);
  let mShiftDirs        = [];
  let prevShiftDirs     = [];
  let transitionPending = false;

  const rows = [];
  let mGainN = 0, mLossN = 0, mGainL = 0, mLossL = 0, mShifts = 0;
  let mCapStart = capital;

  const transitions    = [];  // transiciones ejecutadas
  const filteredSignals = []; // señales descartadas por el filtro

  const closeMonth = m => rows.push({
    month: m, capStart: mCapStart,
    gainN: mGainN, lossN: mLossN, gainL: mGainL, lossL: mLossL,
    shifts: mShifts, mode,
    capEnd: capital + pendingGain,
  });

  const openMonth = m => {
    prevShiftDirs = [...mShiftDirs]; mShiftDirs = [];
    currentMonth = m; mGainN = mLossN = mGainL = mLossL = mShifts = 0;
    mCapStart = capital + pendingGain;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    // Cierre de mes — evaluar señal de entrada
    if (month !== currentMonth) {
      if (mode === 'NEUTRAL') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const currUp   = mShiftDirs.filter(s => s === '↑').length;
        const currDown = mShiftDirs.filter(s => s === '↓').length;
        const cond1 = currUp >= ENTRY.minUp && currUp > currDown;
        const cond3 = btcMonth > ENTRY.btcMin;
        if (cond1 && cond3) transitionPending = true;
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

        // ── FILTRO V3: BTC 7d debe ser > 0% en el momento de entrar ──
        if (variant.entryFilter && btc7d <= 0) {
          filteredSignals.push({
            date:    dateStr(ts),
            price,
            btc7d:   (btc7d * 100).toFixed(1),
            reason:  `BTC 7d=${(btc7d*100).toFixed(1)}% ≤ 0% — transición cancelada`,
          });
          // NO entrar al LONG, continuar en grid
        } else {
          // Cerrar grid antes de entrar al LONG
          const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
          if (pnl < 0) {
            capital = Math.max(capital + pendingGain + pnl, 0);
          } else {
            capital += pendingGain;
          }
          pendingGain = 0;
          active = false;

          // Entrar LONG
          mode           = 'LONG';
          longEntryPrice = price;
          longPeakPrice  = price;
          longEntryTs    = ts;
          longCandles    = 0;
          continue;
        }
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

      let exitSignal = false;
      let exitReason = '';

      if (variant.exitTrail !== null && longCandles >= MIN_LONG_CANDLES) {
        if (price <= longPeakPrice * (1 - variant.exitTrail)) {
          exitSignal = true;
          exitReason = `Trail ${(variant.exitTrail*100).toFixed(0)}% desde pico $${longPeakPrice.toFixed(3)}`;
        }
      }
      if (variant.exitBtc && btc7d < -BTC_7D_MIN && !exitSignal) {
        exitSignal = true;
        exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`;
      }
      const currentPnL = capital * LEVERAGE * (price - longEntryPrice) / longEntryPrice;
      if (currentPnL < -capital * 0.30 && !exitSignal) {
        exitSignal = true;
        exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pricePct = (price - longEntryPrice) / longEntryPrice;
        const pnl      = capital * LEVERAGE * pricePct;
        const durationDays = Math.round((ts - longEntryTs) / 86400000);

        // Rango de rejilla al reabrir centrado en el precio de salida
        const newRmin = price * (1 - RANGE_PCT / 2);
        const newRmax = price * (1 + RANGE_PCT / 2);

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
          exitReason,
          // Datos del grid al reabrir
          gridMin:    newRmin,
          gridMax:    newRmax,
          gridCenter: price,
          // Precio de entrada vs rango nuevo
          posInNewGrid: 50.0, // siempre 50% porque centramos en el precio de salida
        });

        if (pnl >= 0) { mGainL += pnl; capital += pnl; }
        else { const l = Math.abs(pnl); mLossL += l; capital = Math.max(capital - l, 0); }

        // Reabrir grid centrado en el precio de salida
        mode    = 'NEUTRAL';
        rMin    = newRmin;
        rMax    = newRmax;
        active  = true;
      }
    }
  }

  closeMonth(currentMonth);
  return { rows, transitions, filteredSignals };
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
    if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) { const nc=price*1.075; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
    if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) { const nc=price*0.925; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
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

  const startTs  = new Date('2022-08-01').getTime();
  const baseline = runBaseline(klines, btcKlines, btcMonthMap, startTs);

  const fmtUSD = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;
  const rp     = (s, w) => String(s).padStart(w);

  console.log('━'.repeat(95));
  console.log(` PILAR 1 TRANSICIÓN DIRECCIONAL V3 — ${SYMBOL} | Capital: $${INITIAL_CAPITAL.toLocaleString()}`);
  console.log(` Señal entrada: Sensible (1↑ + BTC mensual >8%)`);
  console.log(` NUEVO en V3: filtro BTC 7d > 0% al momento de entrar al LONG`);
  console.log(` Neutral puro baseline: ${fmtUSD(baseline)}`);
  console.log('━'.repeat(95));

  const allResults = [];

  for (const v of VARIANTS) {
    const { rows, transitions, filteredSignals } = runSimulation(klines, btcKlines, btcMonthMap, startTs, v);
    const finalCap = rows[rows.length - 1].capEnd;
    allResults.push({ label: v.label, finalCap, transitions, filteredSignals });

    const diff = finalCap - baseline;
    const sign = diff >= 0 ? '+' : '';

    console.log(`\n${'━'.repeat(95)}`);
    console.log(` VARIANTE: ${v.label}`);
    console.log(` Capital final: ${fmtUSD(finalCap)}  |  vs neutral: ${sign}${fmtUSD(Math.abs(diff))} (${sign}${((diff/baseline)*100).toFixed(1)}%)`);
    console.log(`${'━'.repeat(95)}`);

    // Señales filtradas (descartadas por BTC 7d ≤ 0%)
    if (v.entryFilter && filteredSignals.length > 0) {
      console.log('\n ⚠️  SEÑALES DESCARTADAS POR FILTRO BTC 7d ≤ 0%:');
      for (const f of filteredSignals) {
        console.log(`    ${f.date}  precio ${SYMBOL}: $${f.price.toFixed(3)}  BTC 7d=${f.btc7d}%  → ${f.reason}`);
      }
    }

    // Log de transiciones ejecutadas
    if (transitions.length === 0) {
      console.log('\n (sin transiciones LONG ejecutadas)');
    } else {
      console.log(`\n TRANSICIONES LONG EJECUTADAS (${transitions.length}):`);
      console.log(` ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'P.ENTRADA'.padStart(11)} ${'PICO'.padStart(10)} ${'MAX%'.padStart(7)} ${'P.SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'PNL'.padStart(10)} MOTIVO`);
      console.log(' ' + '─'.repeat(93));
      for (const t of transitions) {
        console.log(
          ` ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}` +
          rp(t.days, 5) +
          rp(`$${t.entryPrice.toFixed(3)}`, 11) +
          rp(`$${t.peakPrice.toFixed(3)}`, 10) +
          rp(`+${t.peakGain}%`, 7) +
          rp(`$${t.exitPrice.toFixed(3)}`, 10) +
          rp(`${t.finalMove}%`, 7) +
          rp(fmtUSD(t.pnl), 10) +
          ` ${t.exitReason}`
        );
        // Rango de rejilla al reabrir
        console.log(
          `   ↳ Grid reabierto: $${t.gridMin.toFixed(3)} – $${t.gridMax.toFixed(3)}` +
          `  (centro $${t.gridCenter.toFixed(3)}, rango 40%, precio en 50% del grid)`
        );
      }
    }

    // Tabla mensual resumida
    console.log(`\n MES       MODO      CAP.INICIO    GRID.G    GRID.P    LONG.G    LONG.P    CAP.FIN`);
    console.log(' ' + '─'.repeat(85));
    for (const r of rows) {
      const modeStr    = r.mode === 'LONG' ? '🚀 LONG ' : '▦ GRID ';
      const hasActivity = r.gainN > 0 || r.lossN > 0 || r.gainL > 0 || r.lossL > 0;
      if (!hasActivity && r.mode === 'NEUTRAL') continue;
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

  // ── Resumen comparativo final ──────────────────────────────────────────────
  console.log('\n' + '━'.repeat(65));
  console.log(' RESUMEN COMPARATIVO V3');
  console.log('━'.repeat(65));
  console.log(` ${'VARIANTE'.padEnd(47)} ${'FINAL'.padStart(10)} ${'vs NEUTRAL'.padStart(12)}`);
  console.log(' ' + '─'.repeat(63));
  for (const r of allResults) {
    const diff = r.finalCap - baseline;
    const sign = diff >= 0 ? '+' : '';
    console.log(` ${r.label.padEnd(47)} ${fmtUSD(r.finalCap).padStart(10)} ${(sign + fmtUSD(Math.abs(diff))).padStart(12)}`);
  }
  console.log(' ' + '─'.repeat(63));
  console.log(` ${'NEUTRAL PURO (baseline)'.padEnd(47)} ${fmtUSD(baseline).padStart(10)}`);
  console.log('━'.repeat(65));
}

main().catch(console.error);
