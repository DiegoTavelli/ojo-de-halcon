/**
 * Backtest Pilar 1 — Modelo Integrado V1
 *
 * Combina los tres modos en una sola máquina de estados:
 *   NEUTRAL → LONG   si BTC mensual >+8% + ≥1 shift ↑ ese mes + BTC 7d >0% al entrar
 *   NEUTRAL → SHORT  si BTC mensual <-8% (sin filtro de entrada)
 *   LONG/SHORT → NEUTRAL  en señal de salida correspondiente
 *
 * Solo un modo activo a la vez. LONG tiene prioridad si hay señales simultáneas.
 *
 * Parámetros por símbolo:
 *   SOLUSDT: SHORT hold_min = 0   (recupera rápido con BTC)
 *   ADAUSDT: SHORT hold_min = 42  (cae más gradual, aguantar 7d da más ganancia)
 *
 * Salida LONG:   BTC 7d <-5% | Stop emergencia -30% del capital (≈-10% precio con 3x)
 * Salida SHORT:  BTC 7d >+5% (con hold mínimo) | Trail 20% desde mínimo (desde día 7) | Stop emergencia +30% capital
 *
 * Uso:
 *   node pilar1-integrado-v1-2026-04.cjs --symbol=SOLUSDT --capital=1765
 *   node pilar1-integrado-v1-2026-04.cjs --symbol=ADAUSDT --capital=1763.70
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

// ─── Parámetros universales ───────────────────────────────────────────────
const LEVERAGE          = 3;
const GRIDS             = 60;
const RANGE_PCT         = 0.40;
const GRID_SPACING      = RANGE_PCT / GRIDS;
const PROFIT_CYCLE      = 0.41;
const COMPOUND_TRIG     = 50;
const CAPITAL_REF       = 1500;
const SHIFT_UPPER       = 0.80;
const SHIFT_LOWER       = 0.20;
const BTC_7D_EXIT_LONG  = -0.05;   // LONG sale si BTC 7d < -5%
const BTC_7D_EXIT_SHORT = 0.05;    // SHORT sale si BTC 7d > +5%
const BTC_BULL_MAX      = 0.35;    // grid no opera si BTC mensual > 35%
const BTC_BEAR_MAX      = -0.28;   // grid no opera si BTC mensual < -28%
const MIN_CANDLES_TRAIL = 42;      // trailing activo desde día 7 (42 velas 4h)

// ─── Señales de entrada ───────────────────────────────────────────────────
const LONG_BTC_MIN      = 0.08;    // BTC mensual debe superar +8% para señal LONG
const LONG_SHIFT_MIN    = 1;       // mínimo 1 shift ↑ ese mes para señal LONG
const SHORT_BTC_MAX     = -0.08;   // BTC mensual debe caer <-8% para señal SHORT

// ─── Parámetros por símbolo ───────────────────────────────────────────────
const SYMBOL_PARAMS = {
  SOLUSDT: { shortHoldMin: 0  },   // sin hold — recupera rápido con BTC
  ADAUSDT: { shortHoldMin: 42 },   // hold 7d — cae más gradual y sostenido
};
const symParams = SYMBOL_PARAMS[SYMBOL] ?? { shortHoldMin: 0 };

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

// ─── Simulación integrada ─────────────────────────────────────────────────
function runIntegrated(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let mode        = 'NEUTRAL';
  let capital     = INITIAL_CAPITAL;
  let pendingGain = 0;

  // Grid
  let active = false, rMin = 0, rMax = 0;
  let mShiftDirs = [];

  // LONG
  let longEntryPrice = 0, longPeakPrice = 0, longEntryTs = 0, longCandles = 0;

  // SHORT
  let shortEntryPrice = 0, shortLowPrice = 0, shortEntryTs = 0, shortCandles = 0;

  // Señales pendientes
  let longPending  = false;
  let shortPending = false;

  let currentMonth = monthKey(klines[startIdx][0]);
  const rows       = [];
  const longTrades  = [];
  const shortTrades = [];

  let mGainN = 0, mLossN = 0, mGainL = 0, mLossL = 0, mGainS = 0, mLossS = 0;
  let mCapStart = capital;

  const closeMonth = m => rows.push({
    month: m, capStart: mCapStart, mode,
    gainN: mGainN, lossN: mLossN,
    gainL: mGainL, lossL: mLossL,
    gainS: mGainS, lossS: mLossS,
    capEnd: capital + pendingGain,
  });

  const openMonth = m => {
    currentMonth = m;
    mGainN = mLossN = mGainL = mLossL = mGainS = mLossS = 0;
    mCapStart = capital + pendingGain;
    mShiftDirs = [];
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      // ── Evaluar señales al cierre de mes ──
      if (mode === 'NEUTRAL') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const shiftsUp = mShiftDirs.filter(s => s === '↑').length;

        // LONG: BTC mensual >+8% + ≥1 shift ↑ ese mes
        if (btcMonth > LONG_BTC_MIN && shiftsUp >= LONG_SHIFT_MIN) {
          longPending = true;
        }
        // SHORT: BTC mensual <-8% (LONG tiene prioridad si ambos aplican)
        if (!longPending && btcMonth < SHORT_BTC_MAX) {
          shortPending = true;
        }
      }
      closeMonth(currentMonth);
      openMonth(month);
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ── MODO NEUTRAL ──────────────────────────────────────────────────
    if (mode === 'NEUTRAL') {

      // Resolver señal LONG pendiente
      if (longPending && active) {
        longPending = false;
        if (btc7d > 0) {
          // BTC 7d positivo: entrar LONG
          const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
          if (pnl < 0) capital = Math.max(capital + pendingGain + pnl, 0);
          else capital += pendingGain;
          pendingGain = 0;
          active = false;

          mode           = 'LONG';
          longEntryPrice = price;
          longPeakPrice  = price;
          longEntryTs    = ts;
          longCandles    = 0;
          continue;
        }
        // BTC 7d negativo o cero: cancelar, quedarse en NEUTRAL
      }

      // Resolver señal SHORT pendiente
      if (shortPending) {
        shortPending = false;
        // Cerrar grid si activo
        if (active) {
          const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
          if (pnl < 0) capital = Math.max(capital + pendingGain + pnl, 0);
          else capital += pendingGain;
          pendingGain = 0;
          active = false;
        } else {
          capital += pendingGain;
          pendingGain = 0;
        }

        mode            = 'SHORT';
        shortEntryPrice = price;
        shortLowPrice   = price;
        shortEntryTs    = ts;
        shortCandles    = 0;
        continue;
      }

      // Grid neutral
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
      if (pos > SHIFT_UPPER && btc7d > Math.abs(BTC_7D_EXIT_LONG)) {
        const nc = price * 1.075;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↑'); continue;
      }
      if (pos < SHIFT_LOWER && btc7d < BTC_7D_EXIT_LONG) {
        const nc = price * 0.925;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↓'); continue;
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

      let exitSignal = false, exitReason = '';

      // BTC 7d caída
      if (btc7d < BTC_7D_EXIT_LONG) {
        exitSignal = true;
        exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`;
      }
      // Stop emergencia -30% capital
      const longPnL = capital * LEVERAGE * (price - longEntryPrice) / longEntryPrice;
      if (!exitSignal && longPnL < -capital * 0.30) {
        exitSignal = true;
        exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pricePct = (price - longEntryPrice) / longEntryPrice;
        const pnl      = capital * LEVERAGE * pricePct;

        longTrades.push({
          entryDate: dateStr(longEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - longEntryTs) / 86400000),
          entryPrice: longEntryPrice, peakPrice: longPeakPrice, exitPrice: price,
          peakGain: ((longPeakPrice - longEntryPrice) / longEntryPrice * 100).toFixed(1),
          finalMove: (pricePct * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });

        if (pnl >= 0) { mGainL += pnl; capital += pnl; }
        else { mLossL += Math.abs(pnl); capital = Math.max(capital - Math.abs(pnl), 0); }

        mode   = 'NEUTRAL';
        rMin   = price * (1 - RANGE_PCT / 2);
        rMax   = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }

    // ── MODO SHORT ────────────────────────────────────────────────────
    else if (mode === 'SHORT') {
      shortCandles++;
      if (price < shortLowPrice) shortLowPrice = price;

      let exitSignal = false, exitReason = '';

      // Trail 20% desde mínimo (desde día 7)
      if (shortCandles >= MIN_CANDLES_TRAIL) {
        if (price >= shortLowPrice * (1 + 0.20)) {
          exitSignal = true;
          exitReason = `Trail 20% desde mínimo $${shortLowPrice.toFixed(3)}`;
        }
      }

      // BTC 7d rebote (con hold mínimo por símbolo)
      if (!exitSignal && btc7d > BTC_7D_EXIT_SHORT && shortCandles >= symParams.shortHoldMin) {
        exitSignal = true;
        exitReason = `BTC 7d=+${(btc7d*100).toFixed(1)}% (día ${Math.round(shortCandles/6)})`;
      }

      // Stop emergencia +30% capital
      const shortPnL = capital * LEVERAGE * (shortEntryPrice - price) / shortEntryPrice;
      if (!exitSignal && shortPnL < -capital * 0.30) {
        exitSignal = true;
        exitReason = 'Stop emergencia +30%';
      }

      if (exitSignal) {
        const pricePct = (shortEntryPrice - price) / shortEntryPrice;
        const pnl      = capital * LEVERAGE * pricePct;

        shortTrades.push({
          entryDate: dateStr(shortEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - shortEntryTs) / 86400000),
          entryPrice: shortEntryPrice, lowPrice: shortLowPrice, exitPrice: price,
          peakDrop: ((shortEntryPrice - shortLowPrice) / shortEntryPrice * 100).toFixed(1),
          finalMove: (pricePct * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });

        if (pnl >= 0) { mGainS += pnl; capital += pnl; }
        else { mLossS += Math.abs(pnl); capital = Math.max(capital - Math.abs(pnl), 0); }

        mode   = 'NEUTRAL';
        rMin   = price * (1 - RANGE_PCT / 2);
        rMax   = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }
  }

  closeMonth(currentMonth);
  return { rows, longTrades, shortTrades };
}

// ─── Neutral baseline ─────────────────────────────────────────────────────
function runBaseline(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return 0;
  let capital = INITIAL_CAPITAL, pendingGain = 0;
  let active = false, rMin = 0, rMax = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i]; const ts = parseInt(candle[0]); const price = parseFloat(candle[4]);
    const month  = monthKey(ts); const btcMonth = btcMonthMap[month] ?? 0;
    if (month !== currentMonth) currentMonth = month;
    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;
    if (!active) {
      if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) { rMin=price*(1-RANGE_PCT/2); rMax=price*(1+RANGE_PCT/2); active=true; }
      continue;
    }
    const pos = (price-rMin)/(rMax-rMin);
    if (pos > SHIFT_UPPER && btc7d > Math.abs(BTC_7D_EXIT_LONG)) { const nc=price*1.075; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
    if (pos < SHIFT_LOWER && btc7d < BTC_7D_EXIT_LONG) { const nc=price*0.925; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
    if (price<rMin||price>rMax||btcMonth>BTC_BULL_MAX||btcMonth<BTC_BEAR_MAX) {
      const pnl=gridExitPnL(price,rMin,rMax,capital+pendingGain);
      if (pnl<0) { capital=Math.max(capital+pendingGain+pnl,0); pendingGain=0; }
      active=false; continue;
    }
    const gain=candleGain(candle,rMin,rMax,capital+pendingGain);
    pendingGain+=gain;
    if (pendingGain>=COMPOUND_TRIG) { capital+=pendingGain; pendingGain=0; }
  }
  return capital+pendingGain;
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
  btcMonthly.forEach(k => { btcMonthMap[monthKey(k[0])] = (parseFloat(k[4])-parseFloat(k[1]))/parseFloat(k[1]); });

  const startTs  = new Date('2022-08-01').getTime();
  const baseline = runBaseline(klines, btcKlines, btcMonthMap, startTs);
  const result   = runIntegrated(klines, btcKlines, btcMonthMap, startTs);

  const fmtUSD = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;
  const rp     = (s, w) => String(s).padStart(w);

  const finalCap = result.rows[result.rows.length - 1].capEnd;

  console.log('━'.repeat(95));
  console.log(` PILAR 1 INTEGRADO V1 — ${SYMBOL} | Capital: $${INITIAL_CAPITAL.toLocaleString()}`);
  console.log(` SHORT hold mínimo: ${symParams.shortHoldMin === 0 ? '0 días (sin hold)' : `${symParams.shortHoldMin} velas = 7 días`}`);
  console.log(` Capital final: ${fmtUSD(finalCap)}  |  Neutral: ${fmtUSD(baseline)}  |  vs neutral: +${fmtUSD(finalCap - baseline)}`);
  console.log('━'.repeat(95));

  // LONGs
  if (result.longTrades.length > 0) {
    console.log(`\n LONG EJECUTADOS (${result.longTrades.length}):`);
    console.log(` ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'P.ENTRADA'.padStart(11)} ${'PICO'.padStart(10)} ${'PICO%'.padStart(7)} ${'P.SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'PNL'.padStart(12)} MOTIVO`);
    console.log(' '+'─'.repeat(95));
    for (const t of result.longTrades) {
      const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
      console.log(
        ` ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}`+
        rp(t.days,5)+rp(`$${t.entryPrice.toFixed(3)}`,11)+rp(`$${t.peakPrice.toFixed(3)}`,10)+
        rp(`+${t.peakGain}%`,7)+rp(`$${t.exitPrice.toFixed(3)}`,10)+
        rp(`${t.finalMove}%`,7)+rp(pnlStr,12)+` ${t.exitReason}`
      );
    }
  } else {
    console.log('\n (sin LONGs ejecutados)');
  }

  // SHORTs
  if (result.shortTrades.length > 0) {
    console.log(`\n SHORT EJECUTADOS (${result.shortTrades.length}):`);
    console.log(` ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'P.ENTRADA'.padStart(11)} ${'MÍNIMO'.padStart(10)} ${'CAÍDA%'.padStart(8)} ${'P.SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'PNL'.padStart(12)} MOTIVO`);
    console.log(' '+'─'.repeat(95));
    for (const t of result.shortTrades) {
      const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
      console.log(
        ` ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}`+
        rp(t.days,5)+rp(`$${t.entryPrice.toFixed(3)}`,11)+rp(`$${t.lowPrice.toFixed(3)}`,10)+
        rp(`-${t.peakDrop}%`,8)+rp(`$${t.exitPrice.toFixed(3)}`,10)+
        rp(`${t.finalMove}%`,7)+rp(pnlStr,12)+` ${t.exitReason}`
      );
    }
  } else {
    console.log('\n (sin SHORTs ejecutados)');
  }

  // Tabla mensual
  console.log(`\n MES       MODO       CAP.INICIO   GRID.G    GRID.P    LONG.G    LONG.P   SHORT.G   SHORT.P    CAP.FIN`);
  console.log(' '+'─'.repeat(100));
  for (const r of result.rows) {
    const modeStr = r.mode === 'LONG' ? '📈 LONG  ' : r.mode === 'SHORT' ? '📉 SHORT ' : '▦ GRID  ';
    const hasActivity = r.gainN>0||r.lossN>0||r.gainL>0||r.lossL>0||r.gainS>0||r.lossS>0;
    if (!hasActivity && r.mode === 'NEUTRAL') continue;
    console.log(
      ` ${r.month}  ${modeStr}`+rp(fmtUSD(r.capStart),12)+
      rp(r.gainN>1?fmtUSD(r.gainN):'—',10)+rp(r.lossN>1?fmtUSD(r.lossN):'—',10)+
      rp(r.gainL>1?fmtUSD(r.gainL):'—',10)+rp(r.lossL>1?fmtUSD(r.lossL):'—',10)+
      rp(r.gainS>1?fmtUSD(r.gainS):'—',10)+rp(r.lossS>1?fmtUSD(r.lossS):'—',10)+
      rp(fmtUSD(r.capEnd),11)
    );
  }

  // Resumen final
  const totalLongPnl  = result.longTrades.reduce((s, t) => s + t.pnl, 0);
  const totalShortPnl = result.shortTrades.reduce((s, t) => s + t.pnl, 0);
  const lWins = result.longTrades.filter(t => t.pnl >= 0).length;
  const sWins = result.shortTrades.filter(t => t.pnl >= 0).length;

  console.log('\n'+'━'.repeat(72));
  console.log(' RESUMEN FINAL');
  console.log('━'.repeat(72));
  console.log(` Capital inicial:     ${fmtUSD(INITIAL_CAPITAL)}`);
  console.log(` Capital final:       ${fmtUSD(finalCap)}`);
  console.log(` Neutral puro:        ${fmtUSD(baseline)}`);
  console.log(` Ganancia vs neutral: +${fmtUSD(finalCap - baseline)}  (+${((finalCap/baseline - 1)*100).toFixed(1)}%)`);
  console.log(` LONGs: ${result.longTrades.length} trades — ${lWins} ganadores — PNL neto: ${totalLongPnl >= 0 ? '+' : ''}${fmtUSD(totalLongPnl)}`);
  console.log(` SHORTs: ${result.shortTrades.length} trades — ${sWins} ganadores — PNL neto: ${totalShortPnl >= 0 ? '+' : ''}${fmtUSD(totalShortPnl)}`);
  console.log('━'.repeat(72));
}

main().catch(console.error);
