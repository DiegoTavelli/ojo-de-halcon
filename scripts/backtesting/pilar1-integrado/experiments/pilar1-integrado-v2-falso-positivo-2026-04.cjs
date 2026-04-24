/**
 * Backtest Pilar 1 — Modelo Integrado V2 — Mitigación Falso Positivo
 *
 * Problema: la señal dispara el día 1 del mes y a veces BTC revierte inmediatamente.
 *   Caso real: Ene 2026 SHORT SOL → -$4.05M en 4 días (30% drawdown del capital)
 *
 * Variantes testeadas vs V1 (sin delay):
 *   V1   — sin delay, sin confirmación (baseline)
 *   V2a  — delay 3 días (18 velas 4h) tras cierre de mes
 *   V2b  — delay 5 días (30 velas 4h) tras cierre de mes
 *   V2c  — confirmación: 1 vela 4h cerrando en dirección de la señal
 *   V2d  — delay 3 días + confirmación 4h
 *
 * Uso:
 *   node pilar1-integrado-v2-falso-positivo-2026-04.cjs --symbol=SOLUSDT --capital=1765
 *   node pilar1-integrado-v2-falso-positivo-2026-04.cjs --symbol=ADAUSDT --capital=1763.70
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
const BTC_7D_EXIT_LONG  = -0.05;
const BTC_7D_EXIT_SHORT =  0.05;
const BTC_BULL_MAX      =  0.35;
const BTC_BEAR_MAX      = -0.28;
const MIN_CANDLES_TRAIL = 42;

const LONG_BTC_MIN  =  0.08;
const LONG_SHIFT_MIN = 1;
const SHORT_BTC_MAX = -0.08;

const SYMBOL_PARAMS = {
  SOLUSDT: { shortHoldMin: 0  },
  ADAUSDT: { shortHoldMin: 42 },
};
const symParams = SYMBOL_PARAMS[SYMBOL] ?? { shortHoldMin: 0 };

// ─── Variantes de delay/confirmación ─────────────────────────────────────
const VARIANTS = [
  { name: 'V1 (sin delay)',        delayCandles: 0,  requireConfirm: false },
  { name: 'V2a (delay 3d)',        delayCandles: 18, requireConfirm: false },
  { name: 'V2b (delay 5d)',        delayCandles: 30, requireConfirm: false },
  { name: 'V2c (confirm 4h)',      delayCandles: 0,  requireConfirm: true  },
  { name: 'V2d (delay 3d+confirm)',delayCandles: 18, requireConfirm: true  },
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

// ─── Simulación integrada con variante de delay/confirmación ─────────────
function runIntegrated(klines, btcKlines, btcMonthMap, startTs, variant) {
  const { delayCandles, requireConfirm } = variant;
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let mode        = 'NEUTRAL';
  let capital     = INITIAL_CAPITAL;
  let pendingGain = 0;

  let active = false, rMin = 0, rMax = 0;
  let mShiftDirs = [];

  let longEntryPrice = 0, longPeakPrice = 0, longEntryTs = 0, longCandles = 0;
  let shortEntryPrice = 0, shortLowPrice = 0, shortEntryTs = 0, shortCandles = 0;

  // Estado de señal pendiente con delay
  // pending = { type: 'LONG'|'SHORT', candlesWaited: number }
  let pendingSignal = null;

  let currentMonth = monthKey(klines[startIdx][0]);
  const longTrades  = [];
  const shortTrades = [];

  let finalCap = capital;

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      // Evaluar señal al cierre de mes (solo si NEUTRAL y sin señal pendiente ya)
      if (mode === 'NEUTRAL' && !pendingSignal) {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const shiftsUp = mShiftDirs.filter(s => s === '↑').length;

        if (btcMonth > LONG_BTC_MIN && shiftsUp >= LONG_SHIFT_MIN) {
          pendingSignal = { type: 'LONG', candlesWaited: 0 };
        } else if (btcMonth < SHORT_BTC_MAX) {
          pendingSignal = { type: 'SHORT', candlesWaited: 0 };
        }
      }
      currentMonth = month;
      mShiftDirs = [];
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ── MODO NEUTRAL ──────────────────────────────────────────────────
    if (mode === 'NEUTRAL') {

      // Resolver señal pendiente con delay y/o confirmación
      if (pendingSignal) {
        pendingSignal.candlesWaited++;

        // Verificar si ya pasó el delay mínimo
        const delayMet = pendingSignal.candlesWaited >= delayCandles;

        if (delayMet) {
          const type = pendingSignal.type;

          // Verificar confirmación 4h si se requiere
          let confirmMet = true;
          if (requireConfirm) {
            if (type === 'LONG') {
              // Para LONG: necesitamos una vela 4h alcista (close > open) Y BTC 7d positivo
              confirmMet = parseFloat(candle[4]) > parseFloat(candle[1]) && btc7d > 0;
            } else {
              // Para SHORT: necesitamos una vela 4h bajista (close < open)
              confirmMet = parseFloat(candle[4]) < parseFloat(candle[1]);
            }
          }

          if (confirmMet) {
            if (type === 'LONG') {
              // Para LONG también verificar BTC 7d > 0 (filtro propio de LONG)
              const btc7dCheck = !requireConfirm ? btc7d > 0 : true; // si hubo confirmación ya incluye btc7d
              if (btc7dCheck || requireConfirm) {
                const pnl = active ? gridExitPnL(price, rMin, rMax, capital + pendingGain) : 0;
                if (pnl < 0) capital = Math.max(capital + pendingGain + pnl, 0);
                else capital += pendingGain;
                pendingGain = 0;
                active = false;

                mode           = 'LONG';
                longEntryPrice = price;
                longPeakPrice  = price;
                longEntryTs    = ts;
                longCandles    = 0;
                pendingSignal  = null;
                continue;
              }
            } else {
              // SHORT — entrar directamente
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
              pendingSignal   = null;
              continue;
            }
          }

          // Si no confirmó aún, seguir esperando (hasta máximo 60 velas = 10 días)
          if (pendingSignal && pendingSignal.candlesWaited >= 60) {
            // Expiró la señal sin confirmar — cancelar
            pendingSignal = null;
          }
        }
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
        if (pnl < 0) { capital = Math.max(capital + pendingGain + pnl, 0); pendingGain = 0; }
        active = false; continue;
      }

      const gain = candleGain(candle, rMin, rMax, capital + pendingGain);
      pendingGain += gain;
      if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; }
    }

    // ── MODO LONG ─────────────────────────────────────────────────────
    else if (mode === 'LONG') {
      longCandles++;
      if (price > longPeakPrice) longPeakPrice = price;

      let exitSignal = false, exitReason = '';

      if (btc7d < BTC_7D_EXIT_LONG) {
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

        longTrades.push({
          entryDate: dateStr(longEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - longEntryTs) / 86400000),
          entryPrice: longEntryPrice, exitPrice: price,
          finalMove: (pricePct * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });

        if (pnl >= 0) capital += pnl;
        else capital = Math.max(capital - Math.abs(pnl), 0);

        mode = 'NEUTRAL';
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }

    // ── MODO SHORT ────────────────────────────────────────────────────
    else if (mode === 'SHORT') {
      shortCandles++;
      if (price < shortLowPrice) shortLowPrice = price;

      let exitSignal = false, exitReason = '';

      if (shortCandles >= MIN_CANDLES_TRAIL) {
        if (price >= shortLowPrice * (1 + 0.20)) {
          exitSignal = true;
          exitReason = `Trail 20% desde $${shortLowPrice.toFixed(3)}`;
        }
      }

      if (!exitSignal && btc7d > BTC_7D_EXIT_SHORT && shortCandles >= symParams.shortHoldMin) {
        exitSignal = true;
        exitReason = `BTC 7d=+${(btc7d*100).toFixed(1)}% (día ${Math.round(shortCandles/6)})`;
      }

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

        if (pnl >= 0) capital += pnl;
        else capital = Math.max(capital - Math.abs(pnl), 0);

        mode = 'NEUTRAL';
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }

    finalCap = capital + pendingGain;
  }

  return { finalCap, longTrades, shortTrades };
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
  const fmtUSD  = n => n >= 1e6 ? `$${(n/1e6).toFixed(3)}M` : `$${Math.round(n).toLocaleString()}`;

  console.log('━'.repeat(100));
  console.log(` PILAR 1 INTEGRADO V2 — MITIGACIÓN FALSO POSITIVO — ${SYMBOL}`);
  console.log(` Capital inicial: $${INITIAL_CAPITAL.toLocaleString()} | SHORT hold: ${symParams.shortHoldMin === 0 ? '0d' : '7d'}`);
  console.log('━'.repeat(100));
  console.log(` ${'VARIANTE'.padEnd(26)} ${'CAPITAL FINAL'.padStart(15)} ${'LONGs'.padStart(7)} ${'L.PNL'.padStart(14)} ${'SHORTs'.padStart(8)} ${'S.PNL'.padStart(14)}`);
  console.log(' ' + '─'.repeat(86));

  const results = [];

  for (const variant of VARIANTS) {
    const r = runIntegrated(klines, btcKlines, btcMonthMap, startTs, variant);
    if (!r) continue;

    const totalLongPnl  = r.longTrades.reduce((s, t) => s + t.pnl, 0);
    const totalShortPnl = r.shortTrades.reduce((s, t) => s + t.pnl, 0);

    results.push({ variant, ...r, totalLongPnl, totalShortPnl });

    console.log(
      ` ${variant.name.padEnd(26)}` +
      `${fmtUSD(r.finalCap).padStart(15)}` +
      `${String(r.longTrades.length).padStart(7)}` +
      `${(totalLongPnl >= 0 ? '+' : '') + fmtUSD(totalLongPnl).padStart(13)}` +
      `${String(r.shortTrades.length).padStart(8)}` +
      `${(totalShortPnl >= 0 ? '+' : '') + fmtUSD(totalShortPnl).padStart(13)}`
    );
  }

  // Detalle de trades por variante
  for (const r of results) {
    console.log(`\n${'─'.repeat(100)}`);
    console.log(` DETALLE — ${r.variant.name}`);
    console.log(`${'─'.repeat(100)}`);

    if (r.longTrades.length > 0) {
      console.log(` LONGs:`);
      for (const t of r.longTrades) {
        const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
        console.log(`   ${t.entryDate} → ${t.exitDate}  (${t.days}d)  entrada $${t.entryPrice.toFixed(2)}  salida $${t.exitPrice.toFixed(2)}  mov ${t.finalMove}%  PNL ${pnlStr}  [${t.exitReason}]`);
      }
    }

    if (r.shortTrades.length > 0) {
      console.log(` SHORTs:`);
      for (const t of r.shortTrades) {
        const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
        console.log(`   ${t.entryDate} → ${t.exitDate}  (${t.days}d)  entrada $${t.entryPrice.toFixed(2)}  mín $${t.lowPrice.toFixed(2)} (-${t.peakDrop}%)  salida $${t.exitPrice.toFixed(2)}  mov ${t.finalMove}%  PNL ${pnlStr}  [${t.exitReason}]`);
      }
    }
  }

  // Resumen comparativo final
  const v1Result = results.find(r => r.variant.name.startsWith('V1'));
  console.log('\n' + '━'.repeat(100));
  console.log(' COMPARATIVA VS V1 (sin delay)');
  console.log('━'.repeat(100));
  if (v1Result) {
    for (const r of results) {
      const diff = r.finalCap - v1Result.finalCap;
      const diffStr = diff >= 0 ? `+${fmtUSD(diff)}` : `-${fmtUSD(Math.abs(diff))}`;
      console.log(` ${r.variant.name.padEnd(26)}  ${fmtUSD(r.finalCap).padStart(12)}  vs V1: ${diffStr.padStart(14)}`);
    }
  }
  console.log('━'.repeat(100));
}

main().catch(console.error);
