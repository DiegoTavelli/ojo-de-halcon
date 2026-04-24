/**
 * Backtest Pilar 1 — Integrado V3 — Filtros quirúrgicos para SHORT
 *
 * Problema a resolver: falso positivo Jan 2026
 *   V1: SHORT Jan 2026 → -$3.56M (stop emergencia porque BTC rebotó +10% en 4 días)
 *
 * Dos enfoques quirúrgicos vs V1 (baseline):
 *
 *   OPCIÓN A — Exit más agresivo en SHORT
 *   V3a: BTC 7d SHORT exit a +3% (en lugar de +5%)
 *   V3b: BTC 7d SHORT exit a +4%
 *
 *   OPCIÓN C — Bloquear SHORTs consecutivos
 *   V3c: No entrar SHORT si el mes anterior también disparó señal SHORT
 *        (bear market maduro = BTC sobrevendido = mayor riesgo de rebote)
 *
 *   COMBINADA
 *   V3d: Exit +4% + bloqueo consecutivo
 *
 * Uso:
 *   node pilar1-integrado-v3-filtros-short-2026-04.cjs --symbol=SOLUSDT --capital=1765
 *   node pilar1-integrado-v3-filtros-short-2026-04.cjs --symbol=ADAUSDT --capital=1763.70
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
const BTC_BULL_MAX      =  0.35;
const BTC_BEAR_MAX      = -0.28;
const MIN_CANDLES_TRAIL = 42;

const LONG_BTC_MIN   =  0.08;
const LONG_SHIFT_MIN = 1;
const SHORT_BTC_MAX  = -0.08;

const SYMBOL_PARAMS = {
  SOLUSDT: { shortHoldMin: 0  },
  ADAUSDT: { shortHoldMin: 42 },
};
const symParams = SYMBOL_PARAMS[SYMBOL] ?? { shortHoldMin: 0 };

// ─── Variantes ────────────────────────────────────────────────────────────
// btc7dExitShort: umbral de salida SHORT por BTC 7d (default 0.05)
// blockConsecutive: bloquear SHORT si el mes anterior también fue señal SHORT
const VARIANTS = [
  { name: 'V1 (baseline)',            btc7dExitShort: 0.05, blockConsecutive: false },
  { name: 'V3a (exit +3%)',           btc7dExitShort: 0.03, blockConsecutive: false },
  { name: 'V3b (exit +4%)',           btc7dExitShort: 0.04, blockConsecutive: false },
  { name: 'V3c (no consecutivo)',     btc7dExitShort: 0.05, blockConsecutive: true  },
  { name: 'V3d (exit+4% + no consec)',btc7dExitShort: 0.04, blockConsecutive: true  },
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

// Retorna el mes anterior en formato YYYY-MM
const prevMonth = m => {
  const [y, mo] = m.split('-').map(Number);
  if (mo === 1) return `${y - 1}-12`;
  return `${y}-${String(mo - 1).padStart(2, '0')}`;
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
function runIntegrated(klines, btcKlines, btcMonthMap, startTs, variant) {
  const { btc7dExitShort, blockConsecutive } = variant;
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let mode        = 'NEUTRAL';
  let capital     = INITIAL_CAPITAL;
  let pendingGain = 0;

  let active = false, rMin = 0, rMax = 0;
  let mShiftDirs = [];

  let longEntryPrice = 0, longPeakPrice = 0, longEntryTs = 0;
  let shortEntryPrice = 0, shortLowPrice = 0, shortEntryTs = 0, shortCandles = 0;

  let longPending  = false;
  let shortPending = false;

  // Para bloqueo consecutivo: registrar qué meses tuvieron señal SHORT
  const shortSignalMonths = new Set();

  let currentMonth = monthKey(klines[startIdx][0]);
  const longTrades  = [];
  const shortTrades = [];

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

        if (!longPending && btcMonth < SHORT_BTC_MAX) {
          // Registrar que este mes fue señal SHORT (antes de decidir si bloqueamos)
          shortSignalMonths.add(currentMonth);

          // Bloqueo consecutivo: si el mes anterior también fue señal SHORT → saltar
          const wasConsecutive = blockConsecutive && shortSignalMonths.has(prevMonth(currentMonth));
          if (!wasConsecutive) {
            shortPending = true;
          }
          // Si bloqueamos, shortSignalMonths igual registra el mes para la cadena
        }
      }
      currentMonth = month;
      mShiftDirs = [];
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // ── MODO NEUTRAL ──────────────────────────────────────────────────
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
        }
      }

      if (shortPending) {
        shortPending = false;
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

      // Trail 20% desde mínimo (desde día 7)
      if (shortCandles >= MIN_CANDLES_TRAIL) {
        if (price >= shortLowPrice * (1 + 0.20)) {
          exitSignal = true;
          exitReason = `Trail 20% desde $${shortLowPrice.toFixed(3)}`;
        }
      }

      // BTC 7d rebote — umbral parametrizable (con hold mínimo por símbolo)
      if (!exitSignal && btc7d > btc7dExitShort && shortCandles >= symParams.shortHoldMin) {
        exitSignal = true;
        exitReason = `BTC 7d=+${(btc7d*100).toFixed(1)}% (umbral ${(btc7dExitShort*100).toFixed(0)}%, día ${Math.round(shortCandles/6)})`;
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
          blocked: false,
        });

        if (pnl >= 0) capital += pnl;
        else capital = Math.max(capital - Math.abs(pnl), 0);

        mode = 'NEUTRAL';
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
    }
  }

  return { finalCap: capital + pendingGain, longTrades, shortTrades };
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

  console.log('━'.repeat(110));
  console.log(` PILAR 1 INTEGRADO V3 — FILTROS QUIRÚRGICOS SHORT — ${SYMBOL}`);
  console.log(` Capital inicial: $${INITIAL_CAPITAL.toLocaleString()} | SHORT hold: ${symParams.shortHoldMin === 0 ? '0d' : '7d'}`);
  console.log('━'.repeat(110));
  console.log(` ${'VARIANTE'.padEnd(30)} ${'CAPITAL FINAL'.padStart(14)} ${'LONGs'.padStart(6)} ${'L.PNL'.padStart(14)} ${'SHORTs'.padStart(7)} ${'S.PNL'.padStart(14)}`);
  console.log(' ' + '─'.repeat(85));

  const results = [];

  for (const variant of VARIANTS) {
    const r = runIntegrated(klines, btcKlines, btcMonthMap, startTs, variant);
    if (!r) continue;

    const totalLongPnl  = r.longTrades.reduce((s, t) => s + t.pnl, 0);
    const totalShortPnl = r.shortTrades.reduce((s, t) => s + t.pnl, 0);
    results.push({ variant, ...r, totalLongPnl, totalShortPnl });

    console.log(
      ` ${variant.name.padEnd(30)}` +
      `${fmtUSD(r.finalCap).padStart(14)}` +
      `${String(r.longTrades.length).padStart(6)}` +
      `${((totalLongPnl >= 0 ? '+' : '') + fmtUSD(totalLongPnl)).padStart(14)}` +
      `${String(r.shortTrades.length).padStart(7)}` +
      `${((totalShortPnl >= 0 ? '+' : '') + fmtUSD(totalShortPnl)).padStart(14)}`
    );
  }

  // Detalle SHORT de cada variante (foco en los trades críticos)
  console.log('\n' + '━'.repeat(110));
  console.log(' DETALLE SHORTs POR VARIANTE (trades clave: Nov 2025, Ene 2026, Feb 2026)');
  console.log('━'.repeat(110));

  for (const r of results) {
    console.log(`\n ${r.variant.name}`);
    if (r.shortTrades.length === 0) {
      console.log('   (ningún SHORT ejecutado)');
      continue;
    }
    for (const t of r.shortTrades) {
      const pnlStr = t.pnl >= 0 ? `+${fmtUSD(t.pnl)}` : `-${fmtUSD(Math.abs(t.pnl))}`;
      const highlight = t.entryDate.startsWith('2025-11') || t.entryDate.startsWith('2026-01') || t.entryDate.startsWith('2026-02')
        ? ' ◀' : '';
      console.log(`   ${t.entryDate} → ${t.exitDate} (${t.days}d)  $${t.entryPrice.toFixed(2)} → $${t.exitPrice.toFixed(2)}  caída máx -${t.peakDrop}%  mov ${t.finalMove}%  PNL ${pnlStr}  [${t.exitReason}]${highlight}`);
    }
  }

  // Comparativa final
  const v1 = results.find(r => r.variant.name.startsWith('V1'));
  console.log('\n' + '━'.repeat(110));
  console.log(' COMPARATIVA VS V1');
  console.log('━'.repeat(110));
  if (v1) {
    for (const r of results) {
      const diff    = r.finalCap - v1.finalCap;
      const diffStr = diff >= 0 ? `+${fmtUSD(diff)}` : `-${fmtUSD(Math.abs(diff))}`;
      const sCount  = r.shortTrades.length;
      const sWins   = r.shortTrades.filter(t => t.pnl >= 0).length;
      console.log(
        ` ${r.variant.name.padEnd(30)}  ${fmtUSD(r.finalCap).padStart(12)}  vs V1: ${diffStr.padStart(14)}` +
        `  SHORTs: ${sCount} (${sWins} ganadores)`
      );
    }
  }
  console.log('━'.repeat(110));
}

main().catch(console.error);
