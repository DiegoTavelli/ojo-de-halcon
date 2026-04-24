/**
 * Backtest Pilar 1 LONG — Multiasset
 *
 * Compara SOL, ETH y AVAX como candidatos para la fase LONG del Pilar 1.
 * Contexto: ADA descartada para LONG ($41K neto en 4 trades — no captura bull runs).
 * Objetivo: encontrar si ETH o AVAX aportan diversificación real vs SOL.
 *
 * Modelo LONG (igual que integrado V1):
 *   Entrada: BTC mensual >+8% + ≥1 shift ↑ ese mes + BTC 7d >0% al entrar
 *   Salida: BTC 7d <-5% | Stop emergencia -30% capital
 *   (Sin trailing en LONG — el integrado usa solo BTC 7d y stop)
 *
 * Capital de referencia: $1,765 para todos (igual punto de partida)
 *
 * Uso:
 *   node pilar1-long-multiasset-2026-04.cjs
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

const INITIAL_CAPITAL = 1765;

// ─── Parámetros universales ───────────────────────────────────────────────
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;
const COMPOUND_TRIG  = 50;
const CAPITAL_REF    = 1500;
const SHIFT_UPPER    = 0.80;
const SHIFT_LOWER    = 0.20;
const BTC_7D_EXIT    = -0.05;
const BTC_7D_SHIFT   =  0.05;
const BTC_BULL_MAX   =  0.35;
const BTC_BEAR_MAX   = -0.28;

const LONG_BTC_MIN   =  0.08;
const LONG_SHIFT_MIN = 1;

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];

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

// ─── Simulación LONG + neutral grid ──────────────────────────────────────
function runLong(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let mode        = 'NEUTRAL';
  let capital     = INITIAL_CAPITAL;
  let pendingGain = 0;

  let active = false, rMin = 0, rMax = 0;
  let mShiftDirs = [];

  let longEntryPrice = 0, longPeakPrice = 0, longEntryTs = 0;
  let longPending = false;

  let currentMonth = monthKey(klines[startIdx][0]);
  const trades = [];
  const skipped = [];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      if (mode === 'NEUTRAL') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const shiftsUp = mShiftDirs.filter(s => s === '↑').length;
        if (btcMonth > LONG_BTC_MIN && shiftsUp >= LONG_SHIFT_MIN) {
          longPending = true;
        }
      }
      currentMonth = month;
      mShiftDirs = [];
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ── NEUTRAL ───────────────────────────────────────────────────────
    if (mode === 'NEUTRAL') {

      if (longPending && active) {
        longPending = false;
        if (btc7d > 0) {
          const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
          if (pnl < 0) capital = Math.max(capital + pendingGain + pnl, 0);
          else capital += pendingGain;
          pendingGain = 0;
          active = false;

          mode           = 'LONG';
          longEntryPrice = price;
          longPeakPrice  = price;
          longEntryTs    = ts;
          continue;
        } else {
          skipped.push({ month: currentMonth, reason: `BTC 7d=${(btc7d*100).toFixed(1)}% ≤ 0` });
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
      if (pos > SHIFT_UPPER && btc7d > BTC_7D_SHIFT) {
        const nc = price * 1.075;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↑'); continue;
      }
      if (pos < SHIFT_LOWER && btc7d < BTC_7D_EXIT) {
        const nc = price * 0.925;
        rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
        mShiftDirs.push('↓'); continue;
      }
      if (price < rMin || price > rMax || btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX) {
        const pnl = gridExitPnL(price, rMin, rMax, capital + pendingGain);
        if (pnl < 0) { capital = Math.max(capital + pendingGain + pnl, 0); pendingGain = 0; }
        active = false; continue;
      }

      const gain = candleGain(candle, rMin, rMax, capital + pendingGain);
      pendingGain += gain;
      if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
    }

    // ── LONG ──────────────────────────────────────────────────────────
    else if (mode === 'LONG') {
      if (price > longPeakPrice) longPeakPrice = price;

      let exitSignal = false, exitReason = '';

      if (btc7d < BTC_7D_EXIT) {
        exitSignal = true;
        exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`;
      }
      const longPnL = capital * LEVERAGE * (price - longEntryPrice) / longEntryPrice;
      if (!exitSignal && longPnL < -capital * 0.30) {
        exitSignal = true;
        exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pricePct = (price - longEntryPrice) / longEntryPrice;
        const pnl      = capital * LEVERAGE * pricePct;

        trades.push({
          entryDate:  dateStr(longEntryTs),
          exitDate:   dateStr(ts),
          days:       Math.round((ts - longEntryTs) / 86400000),
          entryPrice: longEntryPrice,
          peakPrice:  longPeakPrice,
          exitPrice:  price,
          peakPct:    ((longPeakPrice - longEntryPrice) / longEntryPrice * 100).toFixed(1),
          finalMove:  (pricePct * 100).toFixed(1),
          pnl:        Math.round(pnl),
          exitReason,
        });

        if (pnl >= 0) capital += pnl;
        else capital = Math.max(capital - Math.abs(pnl), 0);

        mode   = 'NEUTRAL';
        rMin   = price * (1 - RANGE_PCT / 2);
        rMax   = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }
  }

  return { finalCap: capital + pendingGain, trades, skipped };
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
    if (pos > SHIFT_UPPER && btc7d > BTC_7D_SHIFT) { const nc=price*1.075; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
    if (pos < SHIFT_LOWER && btc7d < BTC_7D_EXIT)  { const nc=price*0.925; rMin=nc*(1-RANGE_PCT/2); rMax=nc*(1+RANGE_PCT/2); continue; }
    if (price<rMin||price>rMax||btcMonth>BTC_BULL_MAX||btcMonth<BTC_BEAR_MAX) {
      const pnl=gridExitPnL(price,rMin,rMax,capital+pendingGain);
      if (pnl<0) { capital=Math.max(capital+pendingGain+pnl,0); pendingGain=0; }
      active=false; continue;
    }
    const gain=candleGain(candle,rMin,rMax,capital+pendingGain);
    pendingGain+=gain;
    if (pendingGain>=COMPOUND_TRIG) { capital+=pendingGain; pendingGain=0; }
  }
  return capital + pendingGain;
}

// ─── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const START_2022 = new Date('2022-08-01').getTime();
  const startTs    = START_2022;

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

  const fmtUSD  = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;
  const results = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`Descargando ${sym} 4h... `);
    const klines = await fetchAll(sym, '4h', START_2022);
    console.log(`${klines.length} velas`);

    const baseline = runBaseline(klines, btcKlines, btcMonthMap, startTs);
    const result   = runLong(klines, btcKlines, btcMonthMap, startTs);
    results.push({ sym, baseline, ...result });
  }

  // ── Tabla resumen ─────────────────────────────────────────────────────
  console.log('\n' + '━'.repeat(100));
  console.log(' PILAR 1 LONG — MULTIASSET — ago 2022 → abr 2026 | Capital inicial: $1,765');
  console.log('━'.repeat(100));
  console.log(` ${'SÍMBOLO'.padEnd(12)} ${'NEUTRAL'.padStart(12)} ${'LONG'.padStart(12)} ${'vs NEUTRAL'.padStart(14)} ${'TRADES'.padStart(8)} ${'GANADORES'.padStart(10)} ${'PNL NETO'.padStart(14)}`);
  console.log(' ' + '─'.repeat(84));

  for (const r of results) {
    const totalPnl = r.trades.reduce((s, t) => s + t.pnl, 0);
    const wins     = r.trades.filter(t => t.pnl >= 0).length;
    const diff     = r.finalCap - r.baseline;
    const diffStr  = diff >= 0 ? `+${fmtUSD(diff)}` : `-${fmtUSD(Math.abs(diff))}`;
    console.log(
      ` ${r.sym.padEnd(12)}` +
      `${fmtUSD(r.baseline).padStart(12)}` +
      `${fmtUSD(r.finalCap).padStart(12)}` +
      `${diffStr.padStart(14)}` +
      `${String(r.trades.length).padStart(8)}` +
      `${String(wins).padStart(10)}` +
      `${((totalPnl >= 0 ? '+' : '') + fmtUSD(totalPnl)).padStart(14)}`
    );
  }

  // ── Detalle de trades por símbolo ────────────────────────────────────
  for (const r of results) {
    console.log(`\n${'─'.repeat(100)}`);
    console.log(` ${r.sym} — LONG ejecutados (${r.trades.length})`);
    console.log(`${'─'.repeat(100)}`);

    if (r.trades.length === 0) {
      console.log('  (ningún LONG ejecutado)');
    } else {
      console.log(`  ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'ENTRADA'.padStart(10)} ${'PICO'.padStart(10)} ${'PICO%'.padStart(7)} ${'SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'PNL'.padStart(14)} MOTIVO`);
      console.log('  ' + '─'.repeat(95));
      for (const t of r.trades) {
        const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
        console.log(
          `  ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}` +
          `${String(t.days).padStart(5)}` +
          `${('$'+t.entryPrice.toFixed(2)).padStart(10)}` +
          `${('$'+t.peakPrice.toFixed(2)).padStart(10)}` +
          `${('+'+t.peakPct+'%').padStart(7)}` +
          `${('$'+t.exitPrice.toFixed(2)).padStart(10)}` +
          `${(t.finalMove+'%').padStart(7)}` +
          `${pnlStr.padStart(14)}  ${t.exitReason}`
        );
      }
    }

    if (r.skipped.length > 0) {
      console.log(`\n  Señales filtradas (BTC 7d ≤ 0 al momento de entrar):`);
      for (const s of r.skipped) {
        console.log(`   ${s.month}  ${s.reason}`);
      }
    }
  }

  // ── Comparativa de multiplicadores ────────────────────────────────────
  console.log('\n' + '━'.repeat(100));
  console.log(' MULTIPLICADOR vs NEUTRAL (referencia de diversificación)');
  console.log('━'.repeat(100));
  for (const r of results) {
    const mult = (r.finalCap / r.baseline).toFixed(2);
    const bar  = '█'.repeat(Math.min(Math.round(r.finalCap / r.baseline * 3), 30));
    console.log(` ${r.sym.padEnd(12)}  ${fmtUSD(r.finalCap).padStart(10)}  ${mult}x neutral  ${bar}`);
  }
  console.log('━'.repeat(100));
}

main().catch(console.error);
