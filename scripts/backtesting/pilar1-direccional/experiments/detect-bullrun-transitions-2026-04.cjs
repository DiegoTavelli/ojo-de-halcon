/**
 * Detector de transiciones lateralización → bull run — Pilar 1 Direccional
 *
 * Propósito: identificar en qué fechas históricas la señal de bull run habría
 * disparado una alerta de transición, y validar cuántas fueron reales vs falsas.
 *
 * Señal de transición (hipótesis a validar):
 *   1. Shifts del mes actual: ≥2 shifts y mayoría ↑  (precio empujando el techo)
 *   2. Shifts del mes anterior: también mayoría ↑     (no es un spike aislado)
 *   3. BTC mensual >10%                               (tendencia macro confirmada)
 *
 * Output: tabla con cada señal disparada, precio en ese momento,
 *         y qué pasó en los 2 meses siguientes (precio subió/bajó/lateral).
 *
 * Uso:
 *   node detect-bullrun-transitions-2026-04.cjs
 *   node detect-bullrun-transitions-2026-04.cjs --symbol=ADAUSDT
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

const argSym = process.argv.find(a => a.startsWith('--symbol='));
const SYMBOL = argSym ? argSym.split('=')[1].toUpperCase() : 'SOLUSDT';

// Variantes a testear en paralelo
const VARIANTS = [
  { label: 'Estricto  (AND: 2↑ + prev↑ + BTC>10%)', btcMin: 0.10, minUp: 2, requirePrev: true  },
  { label: 'Medio     (AND: 2↑ + BTC>10%, sin prev)', btcMin: 0.10, minUp: 2, requirePrev: false },
  { label: 'Sensible  (AND: 1↑ + BTC>8%,  sin prev)', btcMin: 0.08, minUp: 1, requirePrev: false },
];

// Placeholder — sobreescritos por cada variante en el loop
const BTC_MONTHLY_MIN   = 0.10;
const MIN_SHIFTS_UP     = 2;
const REQUIRE_PREV_UP   = true;

// Definición de "bull run confirmado" en los 2 meses siguientes
const BULL_CONFIRM_PCT  = 0.15;  // precio subió >15% en los 2 meses → real
const BEAR_CONFIRM_PCT  = -0.10; // precio bajó >10% → falso positivo claro

// ─── Grid params (igual que modelo consolidado) ────────────────────────────
const RANGE_PCT    = 0.40;
const GRID_SPACING = RANGE_PCT / 60;
const SHIFT_UPPER  = 0.80;
const SHIFT_LOWER  = 0.20;
const BTC_7D_MIN   = 0.05;
const BTC_BULL_MAX = 0.35;
const BTC_BEAR_MAX = -0.28;

// ─── API ───────────────────────────────────────────────────────────────────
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

// ─── Reproduce el backtest y captura los shifts por mes ───────────────────
function extractMonthlyShifts(klines, btcKlines, btcMonthMap, startTs) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return [];

  let active = false;
  let rMin = 0, rMax = 0;
  let currentMonth = monthKey(klines[startIdx][0]);
  let mShiftDirs = [];
  let mPriceStart = parseFloat(klines[startIdx][1]);

  const months = [];

  const closeMonth = (month, priceEnd) => {
    months.push({ month, priceStart: mPriceStart, priceEnd, shifts: [...mShiftDirs] });
  };
  const openMonth = (month, priceStart) => {
    mShiftDirs = [];
    mPriceStart = priceStart;
    currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle       = klines[i];
    const ts           = parseInt(candle[0]);
    const price        = parseFloat(candle[4]);
    const month        = monthKey(ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;

    if (month !== currentMonth) {
      closeMonth(currentMonth, price);
      openMonth(month, price);
    }

    const btcIdx      = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcWeekMove = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      const newCenter = price * 1.075;
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShiftDirs.push('↑');
      continue;
    }
    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_7D_MIN) {
      const newCenter = price * 0.925;
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShiftDirs.push('↓');
      continue;
    }

    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;
    if (exitedRange || extremeMove) {
      active = false;
    }
  }

  // cerrar último mes
  const last = klines[klines.length - 1];
  closeMonth(currentMonth, parseFloat(last[4]));
  return months;
}

// ─── Evaluar señal en cada mes ─────────────────────────────────────────────
function detectTransitions(monthlyData, btcMonthMap, btcMin, minUp, requirePrev) {
  const signals = [];

  for (let i = 1; i < monthlyData.length - 2; i++) {
    const curr = monthlyData[i];
    const prev = monthlyData[i - 1];
    const next1 = monthlyData[i + 1];
    const next2 = monthlyData[i + 2];

    const currUp   = curr.shifts.filter(s => s === '↑').length;
    const currDown = curr.shifts.filter(s => s === '↓').length;
    const prevUp   = prev.shifts.filter(s => s === '↑').length;
    const prevDown = prev.shifts.filter(s => s === '↓').length;

    const btcMonth = btcMonthMap[curr.month] ?? 0;

    // Condiciones de la señal
    const cond1 = currUp >= minUp && currUp > currDown;
    const cond2 = !requirePrev || (prevUp > prevDown && prevUp >= 1);
    const cond3 = btcMonth > btcMin;

    if (cond1 && cond2 && cond3) {
      // Resultado en los 2 meses siguientes
      const priceNow   = curr.priceEnd;
      const price2m    = next2.priceEnd;
      const change2m   = (price2m - priceNow) / priceNow;

      let resultado;
      if (change2m >= BULL_CONFIRM_PCT)       resultado = '✅ BULL REAL    ';
      else if (change2m <= BEAR_CONFIRM_PCT)  resultado = '❌ FALSO (bajó)';
      else                                    resultado = '⚠️  LATERAL      ';

      signals.push({
        month:    curr.month,
        price:    priceNow,
        btcPct:   (btcMonth * 100).toFixed(1),
        currShifts: curr.shifts.join(''),
        prevShifts: prev.shifts.join('') || '—',
        price2m,
        change2m: (change2m * 100).toFixed(1),
        resultado,
      });
    }
  }

  return signals;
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

  process.stdout.write('Descargando mensuales... ');
  const btcMonthly = await fetchAll('BTCUSDT', '1M', START_2022);
  console.log('OK\n');

  const btcMonthMap = {};
  btcMonthly.forEach(k => {
    btcMonthMap[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });

  // Punto de entrada: agosto 2022 (mismo que modelo consolidado)
  const startTs = new Date('2022-08-01').getTime();
  const monthlyData = extractMonthlyShifts(klines, btcKlines, btcMonthMap, startTs);

  console.log('━'.repeat(90));
  console.log(` DETECTOR DE TRANSICIÓN BULL RUN — ${SYMBOL}`);
  console.log(` Resultado medido 2 meses después. Bull real = precio +${(BULL_CONFIRM_PCT*100).toFixed(0)}%+`);
  console.log('━'.repeat(90));

  for (const v of VARIANTS) {
    const signals = detectTransitions(monthlyData, btcMonthMap, v.btcMin, v.minUp, v.requirePrev);

    console.log('');
    console.log(`\n── VARIANTE: ${v.label}`);
    console.log(' ' + '─'.repeat(88));
    console.log(` MES       PRECIO    BTC MES  SHIFTS MES  SHIFTS PREV  PRECIO+2M  CAMBIO   RESULTADO`);
    console.log(' ' + '─'.repeat(88));

    if (signals.length === 0) {
      console.log('  (sin señales)');
    } else {
      signals.forEach(s => {
        console.log(
          ` ${s.month}   $${s.price.toFixed(2).padStart(7)}   ${('+'+s.btcPct+'%').padStart(7)}   ${s.currShifts.padEnd(10)}   ${s.prevShifts.padEnd(10)}   $${s.price2m.toFixed(2).padStart(7)}   ${(s.change2m+'%').padStart(6)}   ${s.resultado}`
        );
      });
    }

    const reales  = signals.filter(s => s.resultado.startsWith('✅')).length;
    const falsos  = signals.filter(s => s.resultado.startsWith('❌')).length;
    const lateral = signals.filter(s => s.resultado.startsWith('⚠️')).length;
    console.log(' ' + '─'.repeat(88));
    console.log(` Total: ${signals.length} señales | ✅ ${reales} reales | ⚠️  ${lateral} lateral | ❌ ${falsos} falsos | Precisión: ${signals.length ? ((reales/signals.length)*100).toFixed(0) : 0}%`);
  }

  console.log('\n' + '━'.repeat(90));
}

main().catch(console.error);
