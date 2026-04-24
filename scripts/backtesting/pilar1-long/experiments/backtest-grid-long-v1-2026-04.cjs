/**
 * Backtest Grid Long V1 — Pilar 1 Direccional
 *
 * Diferencia vs grid neutro:
 *   - Entrada: señal de bull run (BTC mensual >8% + shift ↑ en el par)
 *   - Grid solo longs: cycles profit (igual que neutro) + ganancia direccional
 *   - Ganancia direccional: capital × leverage × exposición × variación precio entre shifts
 *   - Salida: BTC mensual < -8% O precio rompe piso del rango
 *   - Sin pérdidas por "subir demasiado" — en long grid el precio subiendo es ganancia
 *
 * Exposición long promedio: 0.5 (mitad del capital en longs abiertos en cualquier momento)
 * — conservador. En la práctica puede ser más alto en tendencias fuertes.
 *
 * Uso:
 *   node backtest-grid-long-v1-2026-04.cjs
 *   node backtest-grid-long-v1-2026-04.cjs --symbol=ADAUSDT
 *   node backtest-grid-long-v1-2026-04.cjs --capital=3000
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

const argSym = process.argv.find(a => a.startsWith('--symbol='));
const argCap = process.argv.find(a => a.startsWith('--capital='));
const SYMBOL = argSym ? argSym.split('=')[1].toUpperCase() : 'SOLUSDT';

// ─── Parámetros del grid (mismos que modelo neutro validado) ─────────────────
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;
const COMPOUND_TRIG  = 50;
const CAPITAL_REF    = 1500;
const INITIAL_CAPITAL = argCap ? parseFloat(argCap.split('=')[1]) : CAPITAL_REF;

// ─── Parámetros específicos del grid long ────────────────────────────────────
const SHIFT_UPPER    = 0.80;   // shift arriba cuando precio > 80% del rango
const SHIFT_PCT      = 0.15;   // desplazar 15% del precio actual
const BTC_7D_MIN     = 0.05;   // BTC 7d >5% para shift

// Señal de entrada al bull run — variante ESTRICTA
const BTC_ENTRY_MIN  = 0.10;   // BTC mensual >10% para activar
const MIN_SHIFTS_UP  = 2;      // mínimo 2 shifts ↑ en el mes de detección

// Señal de salida del bull run — más sensible
const BTC_EXIT_NEG   = -0.05;  // BTC mensual < -5% → salir del grid long
const BTC_7D_EXIT    = -0.05;  // BTC 7d < -5% Y precio en <30% del rango → salir anticipado
const BTC_BULL_MAX   = 0.35;   // BTC +35% mensual → cierre forzado (demasiado rápido)

// Exposición long promedio (fracción del capital en longs abiertos)
// 0.5 = conservador. El grid completo oscila entre 0.3 (precio en techo) y 0.7 (precio en piso)
const LONG_EXPOSURE  = 0.5;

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

const monthKey = ts => {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

const buildBtcMonthMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

// Ganancia de ciclos — idéntica al modelo neutro
const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

/**
 * Ganancia direccional cuando el rango se desplaza hacia arriba (shift).
 * Los longs abiertos en el rango anterior ganan por la diferencia de precio.
 * priceOld = centro del rango anterior | priceNew = centro del rango nuevo
 * longExposure = fracción del capital en longs abiertos en ese momento
 */
const directionalGain = (priceOld, priceNew, capital) => {
  const priceDelta = (priceNew - priceOld) / priceOld;
  return capital * LEVERAGE * LONG_EXPOSURE * priceDelta;
};

/**
 * Pérdida al salir por abajo — precio rompe el piso del rango.
 * En el grid long, al salir por abajo todos los longs están a pérdida.
 * Modelo: capital × leverage × LONG_EXPOSURE × caída desde centro hasta salida
 */
const exitLoss = (exitPrice, rMin, rMax, capital) => {
  const center = (rMin + rMax) / 2;
  if (exitPrice >= center) return 0;
  const drop = (center - exitPrice) / center;
  return capital * LEVERAGE * LONG_EXPOSURE * drop;
};

/**
 * Detecta los puntos de entrada al bull run:
 * BTC mensual >8% en el mes actual + al menos 1 shift ↑ detectado en ese mes.
 * Devuelve lista de { month, ts } donde la señal habría disparado.
 */
function findBullEntries(klines, btcKlines, btcMonthMap) {
  // Primero extraer los shifts por mes (reproducir lógica de detección)
  const monthShifts = {};
  let active = false, rMin = 0, rMax = 0;
  let currentMonth = '';

  const START_IDX = 0;
  for (let i = START_IDX; i < klines.length; i++) {
    const ts    = parseInt(klines[i][0]);
    const price = parseFloat(klines[i][4]);
    const month = monthKey(ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;

    if (!monthShifts[month]) monthShifts[month] = { ups: 0, ts };
    if (month !== currentMonth) currentMonth = month;

    const btcIdx      = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcWeekMove = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > -0.28) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);
    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      monthShifts[month].ups++;
      const nc = price * 1.075;
      rMin = nc * (1 - RANGE_PCT / 2);
      rMax = nc * (1 + RANGE_PCT / 2);
      continue;
    }

    if (price < rMin || price > rMax || btcMonthMove > BTC_BULL_MAX || btcMonthMove < -0.28) {
      active = false;
    }
  }

  // Detectar meses con señal de bull run — variante estricta
  const entries = [];
  const months  = Object.keys(monthShifts).sort();
  for (let mi = 1; mi < months.length; mi++) {
    const m    = months[mi];
    const prev = months[mi - 1];
    const btcMove     = btcMonthMap[m]    ?? 0;
    const prevUps     = monthShifts[prev]?.ups ?? 0;
    const prevDowns   = 0; // solo contamos ups en este modelo simplificado
    const prevHasUp   = prevUps >= 1;

    if (btcMove > BTC_ENTRY_MIN && monthShifts[m].ups >= MIN_SHIFTS_UP && prevHasUp) {
      // Precio al inicio del mes siguiente (entrada al grid long)
      const nextM = months[months.indexOf(m) + 1];
      if (!nextM) continue;
      entries.push({ month: m, entryMonth: nextM, ts: monthShifts[nextM]?.ts });
    }
  }
  return entries;
}

// ─── Simulación del grid long ─────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital     = INITIAL_CAPITAL;
  let active      = false;
  let rMin = 0, rMax = 0, centerPrice = 0;
  let pendingGain = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  let mCapStart = capital, mInjected = 0, mGain = 0, mLoss = 0;
  let mShifts = 0, mCompounds = 0, mDirGain = 0;

  const rows = [];

  const closeMonth = (month) => rows.push({
    month,
    capStart:  mCapStart,
    gain:      mGain,
    dirGain:   mDirGain,
    loss:      mLoss,
    net:       mGain + mDirGain - mLoss,
    compounds: mCompounds,
    shifts:    mShifts,
    capEnd:    capital + pendingGain,
  });

  const openMonth = (month) => {
    mCapStart = capital + pendingGain;
    mGain = mLoss = mShifts = mCompounds = mDirGain = 0;
    currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle       = klines[i];
    const ts           = parseInt(candle[0]);
    const price        = parseFloat(candle[4]);
    const month        = monthKey(ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;

    if (month !== currentMonth) {
      closeMonth(currentMonth);
      openMonth(month);
    }

    const btcIdx      = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcWeekMove = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // Abrir grid long si no está activo
    if (!active) {
      rMin        = price * (1 - RANGE_PCT / 2);
      rMax        = price * (1 + RANGE_PCT / 2);
      centerPrice = price;
      active      = true;
      continue;
    }

    // Salida por fin de bull run — cierre definitivo, no reintenta reabrir
    const pos0 = (price - rMin) / (rMax - rMin);
    const earlyExit = btcWeekMove < BTC_7D_EXIT && pos0 < 0.30;
    if (btcMonthMove < BTC_EXIT_NEG || earlyExit) {
      const loss = exitLoss(price, rMin, rMax, capital);
      if (loss > 0) { mLoss += loss; capital = Math.max(capital - loss, 0); }
      // Cerrar definitivamente — salir del loop completo
      closeMonth(currentMonth);
      return rows;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift arriba — en grid long es siempre bueno: longs ganan
    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      const newCenter = price * 1.075;
      const dGain = directionalGain(centerPrice, newCenter, capital);
      mDirGain   += dGain;
      pendingGain += dGain;

      rMin        = newCenter * (1 - RANGE_PCT / 2);
      rMax        = newCenter * (1 + RANGE_PCT / 2);
      centerPrice = newCenter;
      mShifts++;
      continue;
    }

    // Salida forzada por precio rompiendo el piso
    if (price < rMin) {
      const loss = exitLoss(price, rMin, rMax, capital);
      if (loss > 0) { mLoss += loss; capital = Math.max(capital - loss, 0); }
      active = false;
      continue;
    }

    // Ganancias de ciclos (oscilación dentro del rango)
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
function printTable(rows, symbol, entryMonth) {
  const W = 110;
  console.log('═'.repeat(W));
  console.log(` ${symbol} — Grid Long | Entrada: ${entryMonth} | Capital inicial: $${INITIAL_CAPITAL.toLocaleString()}`);
  console.log('═'.repeat(W));
  console.log(` ${'MES'.padEnd(10)} ${'CAP.INICIO'.padStart(11)} ${'CICLOS'.padStart(10)} ${'DIRECCIONAL'.padStart(13)} ${'PÉRDIDA'.padStart(10)} ${'NETO MES'.padStart(11)} ${'REINV'.padStart(7)} ${'SHIFTS'.padStart(7)} ${'CAP.FIN'.padStart(11)}`);
  console.log(' ' + '─'.repeat(W - 2));

  let totGain = 0, totDir = 0, totLoss = 0;
  rows.forEach(r => {
    totGain += r.gain;
    totDir  += r.dirGain;
    totLoss += r.loss;
    const fmt = n => n === 0 ? '—'.padStart(10) : ('$' + Math.round(n).toLocaleString()).padStart(10);
    console.log(
      ` ${r.month.padEnd(10)} ${('$'+Math.round(r.capStart).toLocaleString()).padStart(11)}` +
      ` ${fmt(r.gain)} ${fmt(r.dirGain).padStart(13)} ${fmt(r.loss)}` +
      ` ${('$'+Math.round(r.net).toLocaleString()).padStart(11)}` +
      ` ${String(r.compounds||'—').padStart(7)} ${String(r.shifts||'—').padStart(7)}` +
      ` ${('$'+Math.round(r.capEnd).toLocaleString()).padStart(11)}`
    );
  });

  const last = rows[rows.length - 1];
  console.log(' ' + '─'.repeat(W - 2));
  console.log(` TOTAL${' '.repeat(5)} ${('$'+INITIAL_CAPITAL.toLocaleString()).padStart(11)} ${('$'+Math.round(totGain).toLocaleString()).padStart(10)} ${('$'+Math.round(totDir).toLocaleString()).padStart(13)} ${('$'+Math.round(totLoss).toLocaleString()).padStart(10)} ${''.padStart(11)} ${''.padStart(7)} ${''.padStart(7)} ${('$'+Math.round(last.capEnd).toLocaleString()).padStart(11)}`);
  console.log('');

  const mult = (last.capEnd / INITIAL_CAPITAL).toFixed(1);
  console.log(` Capital final: $${Math.round(last.capEnd).toLocaleString()} | Ciclos: $${Math.round(totGain).toLocaleString()} | Direccional: $${Math.round(totDir).toLocaleString()} | Pérdidas: $${Math.round(totLoss).toLocaleString()} | ${mult}x`);
  console.log('═'.repeat(W));
  return last.capEnd;
}

// ─── Main ──────────────────────────────────────────────────────────────────────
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

  const btcMonthMap = buildBtcMonthMap(btcMonthly);
  const entries     = findBullEntries(klines, btcKlines, btcMonthMap);

  if (entries.length === 0) {
    console.log('No se detectaron señales de bull run en el período.');
    return;
  }

  console.log('━'.repeat(110));
  console.log(` BACKTEST GRID LONG V1 — ${SYMBOL}`);
  console.log(` Señales detectadas: ${entries.length} | Capital: $${INITIAL_CAPITAL.toLocaleString()} | Leverage: ${LEVERAGE}x | Rango: ${RANGE_PCT*100}% | ${GRIDS} grids`);
  console.log(` Parámetros: BTC mensual >8% + ≥1 shift ↑ → entrada | BTC mensual <-8% → salida`);
  console.log(` Ganancia = ciclos (oscilación) + direccional (longs ganan cuando precio sube con shift)`);
  console.log('━'.repeat(110));
  console.log('');

  let totalFinal = 0;
  for (const entry of entries) {
    const startTs = klines.find(k => monthKey(parseInt(k[0])) === entry.entryMonth)?.[0];
    if (!startTs) continue;

    const rows = simulate(klines, btcKlines, btcMonthMap, parseInt(startTs));
    if (!rows) continue;

    totalFinal += printTable(rows, SYMBOL, entry.entryMonth);
    console.log('');
  }

  console.log('━'.repeat(110));
  console.log(` RESUMEN GLOBAL — ${entries.length} períodos de bull run simulados`);
  console.log(` Capital total acumulado al final de todos los períodos: $${Math.round(totalFinal).toLocaleString()}`);
  console.log(` (Cada período parte desde $${INITIAL_CAPITAL.toLocaleString()} — compara el multiplicador por período)`);
  console.log('━'.repeat(110));
}

main().catch(console.error);
