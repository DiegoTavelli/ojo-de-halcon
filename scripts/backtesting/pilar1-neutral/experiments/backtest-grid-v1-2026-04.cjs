/**
 * Backtest Grid Dinámico — SOL y ADA (Ago 2022 → Abr 2026)
 *
 * Compara dos escenarios:
 *   A) Conservador: bot activo solo en meses viables (BTC lateral), cerrar en tendenciales
 *   B) Shift continuo: bot siempre activo, desplazar rango cuando precio llega a 80%/20%
 *
 * Parámetros: $1,500 capital | 3x leverage | 40% rango | 60 grids geométricos
 */

const https = require('https');

const fs = require('fs');
const path = require('path');
const envRaw = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();
const BASE_HOST = 'fapi.binance.com';

// Parámetros del grid (validados en grid-configuracion-optima.md)
const CAPITAL = 1500;
const LEVERAGE = 3;
const GRIDS = 60;
const RANGE_PCT = 0.40;
const GRID_SPACING_PCT = RANGE_PCT / GRIDS; // ~0.00667
const PROFIT_PER_CYCLE = 0.41; // empírico de simulación 90 días real

// Umbrales de shift dinámico
const SHIFT_UPPER = 0.80;
const SHIFT_LOWER = 0.20;
const SHIFT_AMOUNT = 0.15;
const BTC_TREND_MIN = 0.15; // BTC debe haber movido >15% en el mes

// ─── API ──────────────────────────────────────────────────────────────────────

function get(path) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: BASE_HOST, path, method: 'GET', headers: { 'X-MBX-APIKEY': API_KEY } },
      res => {
        let data = '';
        res.on('data', c => (data += c));
        res.on('end', () => {
          try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function fetchAllKlines(symbol, interval, startTime) {
  const all = [];
  let from = startTime;
  const now = Date.now();

  while (from < now) {
    const params = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get(`/fapi/v1/klines?${params}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 250));
  }

  return all;
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function monthKey(ts) {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function posInRange(price, min, max) {
  return (price - min) / (max - min);
}

// Ganancia por vela 4h dentro del rango activo
function candleGain(candle, rMin, rMax) {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const rangePct = (high - low) / low;
  const cycles = Math.min(Math.floor(rangePct / GRID_SPACING_PCT), 10);
  return cycles * PROFIT_PER_CYCLE;
}

// ─── SIMULACIÓN ──────────────────────────────────────────────────────────────

const COMPOUND_TRIGGER = 50; // reinvertir cada $50 acumulados

function simulate(klines, btcMonthPct, scenario, withCompound) {
  let active = false;
  let rMin = 0, rMax = 0;
  let capital = CAPITAL;
  let pendingGain = 0;     // ganancia acumulada sin reinvertir aún
  let totalGain = 0;
  let compoundEvents = 0;
  let shifts = 0;
  let forcedCloses = 0;
  let reopens = 0;
  let candlesActive = 0;
  let candlesTotal = 0;
  const monthly = {};
  const shiftLog = [];
  const capitalHistory = [{ month: '2022-08', capital }];

  // El profit por ciclo escala linealmente con el capital
  const profitPerCycle = () => PROFIT_PER_CYCLE * (capital / CAPITAL);

  for (const candle of klines) {
    const ts = parseInt(candle[0]);
    const price = parseFloat(candle[4]);
    const month = monthKey(ts);
    const btcMove = btcMonthPct[month] ?? 0;

    candlesTotal++;
    if (!monthly[month]) monthly[month] = { gain: 0, active: 0, total: 0, shifts: 0 };
    monthly[month].total++;

    if (!active) {
      const canOpen =
        scenario === 'A'
          ? Math.abs(btcMove) < 0.30
          : Math.abs(btcMove) < 0.45;

      if (canOpen) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
        reopens++;
      }
      continue;
    }

    if (price < rMin || price > rMax) {
      active = false;
      forcedCloses++;
      continue;
    }

    candlesActive++;
    monthly[month].active++;

    if (scenario === 'B') {
      const pos = posInRange(price, rMin, rMax);

      if (pos > SHIFT_UPPER && btcMove > BTC_TREND_MIN) {
        const newCenter = price * (1 + SHIFT_AMOUNT / 2);
        rMin = newCenter * (1 - RANGE_PCT / 2);
        rMax = newCenter * (1 + RANGE_PCT / 2);
        shifts++;
        monthly[month].shifts++;
        shiftLog.push({ month, dir: '↑', price: price.toFixed(2) });
      } else if (pos < SHIFT_LOWER && btcMove < -BTC_TREND_MIN) {
        const newCenter = price * (1 - SHIFT_AMOUNT / 2);
        rMin = newCenter * (1 - RANGE_PCT / 2);
        rMax = newCenter * (1 + RANGE_PCT / 2);
        shifts++;
        monthly[month].shifts++;
        shiftLog.push({ month, dir: '↓', price: price.toFixed(2) });
      }

      if (btcMove > 0.40 || btcMove < -0.30) {
        active = false;
        forcedCloses++;
        continue;
      }
    } else {
      if (Math.abs(btcMove) > 0.35) {
        active = false;
        forcedCloses++;
        continue;
      }
    }

    // Ganancias escaladas por capital actual
    const gain = candleGain(candle, rMin, rMax) * (capital / CAPITAL);
    totalGain += gain;
    monthly[month].gain += gain;

    // Compounding: acumular y reinvertir cada $50
    if (withCompound) {
      pendingGain += gain;
      if (pendingGain >= COMPOUND_TRIGGER) {
        capital += pendingGain;
        pendingGain = 0;
        compoundEvents++;
        const lastMonth = capitalHistory[capitalHistory.length - 1].month;
        if (lastMonth !== month) capitalHistory.push({ month, capital: Math.round(capital) });
      }
    }
  }

  return {
    totalGain,
    finalCapital: capital + pendingGain,
    compoundEvents,
    shifts,
    forcedCloses,
    reopens,
    candlesActive,
    candlesTotal,
    monthly,
    shiftLog,
    capitalHistory,
  };
}

// ─── REPORTE ─────────────────────────────────────────────────────────────────

function printResult(res, withCompound) {
  const uptime = ((res.candlesActive / res.candlesTotal) * 100).toFixed(1);
  console.log(`  Ganancia total:    $${res.totalGain.toFixed(2)}`);
  if (withCompound) {
    console.log(`  Capital final:     $${res.finalCapital.toFixed(2)}  (inicial: $${CAPITAL})`);
    console.log(`  Reinversiones:     ${res.compoundEvents} veces (cada $${COMPOUND_TRIGGER})`);
  }
  console.log(`  Uptime:            ${uptime}% del tiempo`);
  if (res.shifts > 0) console.log(`  Shifts aplicados:  ${res.shifts}`);
}

function printMonthly(monthly) {
  const entries = Object.entries(monthly)
    .filter(([, v]) => v.gain > 1)
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [month, v] of entries) {
    const bar = '█'.repeat(Math.min(Math.round(v.gain / 15), 20));
    const uptime = v.total > 0 ? ((v.active / v.total) * 100).toFixed(0) : '0';
    const shifts = v.shifts > 0 ? ` [${v.shifts} shift${v.shifts > 1 ? 's' : ''}]` : '';
    console.log(`  ${month}  $${v.gain.toFixed(0).padStart(4)}  ${uptime.padStart(3)}% activo  ${bar}${shifts}`);
  }
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function main() {
  const START = new Date('2022-08-01').getTime();

  process.stdout.write('Descargando SOLUSDT 4h... ');
  const solKlines = await fetchAllKlines('SOLUSDT', '4h', START);
  console.log(`${solKlines.length} velas`);

  process.stdout.write('Descargando ADAUSDT 4h... ');
  const adaKlines = await fetchAllKlines('ADAUSDT', '4h', START);
  console.log(`${adaKlines.length} velas`);

  process.stdout.write('Descargando BTCUSDT mensual... ');
  const btcMonthly = await fetchAllKlines('BTCUSDT', '1M', START);
  console.log(`${btcMonthly.length} velas\n`);

  // BTC: rendimiento mensual (close/open - 1)
  const btcMonthPct = {};
  for (const k of btcMonthly) {
    const key = monthKey(k[0]);
    btcMonthPct[key] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  }

  const header = '='.repeat(65);
  console.log(header);
  console.log('BACKTEST GRID DINÁMICO — AGO 2022 → ABR 2026');
  console.log('$1,500 capital | 3x leverage | 40% rango | 60 grids | $0.41/ciclo');
  console.log(header);

  const results = {};

  for (const [sym, klines] of [['SOL', solKlines], ['ADA', adaKlines]]) {
    console.log(`\n${'─'.repeat(65)}`);
    console.log(`${sym}USDT`);
    console.log('─'.repeat(65));

    // 4 variantes: A/B × sin/con compounding
    const resA      = simulate(klines, btcMonthPct, 'A', false);
    const resAcomp  = simulate(klines, btcMonthPct, 'A', true);
    const resB      = simulate(klines, btcMonthPct, 'B', false);
    const resBcomp  = simulate(klines, btcMonthPct, 'B', true);
    results[sym] = { resA, resAcomp, resB, resBcomp };

    console.log('\nA  — Conservador, sin compounding:');
    printResult(resA, false);
    console.log('\nA+ — Conservador, con compounding ($50 trigger):');
    printResult(resAcomp, true);
    console.log('\nB  — Shift continuo, sin compounding:');
    printResult(resB, false);
    console.log('\nB+ — Shift continuo + compounding ($50 trigger):');
    printResult(resBcomp, true);

    console.log('\n  Desglose mensual — Escenario B+ (shift + compounding):');
    printMonthly(resBcomp.monthly);

    if (resBcomp.shiftLog.length > 0) {
      console.log(`\n  Shifts (${resBcomp.shiftLog.length} total):`);
      resBcomp.shiftLog.forEach(s =>
        console.log(`    ${s.month} ${s.dir} @ $${s.price}`)
      );
    }

    console.log('\n  Evolución del capital (B+):');
    resBcomp.capitalHistory.forEach(h =>
      console.log(`    ${h.month}: $${h.capital}`)
    );
  }

  // Resumen combinado
  console.log(`\n${header}`);
  console.log('RESUMEN COMBINADO (SOL + ADA, $3,000 total)');
  console.log(header);

  const months = 44;
  const combos = [
    ['A  — Conservador sin compound',     results.SOL.resA.totalGain,      results.ADA.resA.totalGain,      false],
    ['A+ — Conservador con compound',     results.SOL.resAcomp.totalGain,  results.ADA.resAcomp.totalGain,  true],
    ['B  — Shift sin compound',           results.SOL.resB.totalGain,      results.ADA.resB.totalGain,      false],
    ['B+ — Shift + compound  ⭐',         results.SOL.resBcomp.totalGain,  results.ADA.resBcomp.totalGain,  true],
  ];

  console.log('');
  for (const [label, solG, adaG, comp] of combos) {
    const total = solG + adaG;
    const roiAnual = ((total / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);
    const capFinal = comp
      ? results.SOL.resBcomp.finalCapital + results.ADA.resBcomp.finalCapital
      : CAPITAL * 2 + total;
    console.log(`${label}`);
    console.log(`  Ganancia total: $${total.toFixed(2)}  |  ROI anual: ${roiAnual}%  |  Capital final: $${capFinal.toFixed(0)}`);
    console.log('');
  }
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
