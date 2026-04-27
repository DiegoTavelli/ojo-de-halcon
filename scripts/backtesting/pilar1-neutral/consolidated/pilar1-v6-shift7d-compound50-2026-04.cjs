/**
 * Backtest Pilar 1 — Modelo definitivo
 *
 * Uso:
 *   node backtest-pilar1.cjs                          → SOL + ADA, solo compounding
 *   node backtest-pilar1.cjs --injection=250          → + $250/bot/mes
 *   node backtest-pilar1.cjs --symbolA=AVAXUSDT       → reemplaza SOL por AVAX
 *   node backtest-pilar1.cjs --symbolB=AVAXUSDT       → reemplaza ADA por AVAX
 *   node backtest-pilar1.cjs --symbolA=AVAXUSDT --symbolB=DOTUSDT  → dos símbolos custom
 *   node backtest-pilar1.cjs --single=AVAXUSDT        → corre solo un símbolo
 *
 * Lógica (validada ago 2022 → presente):
 *   - Grid neutro 40% rango / 60 grids / 3x leverage / Isolated
 *   - Shift reactivo: BTC 7 días >5% + precio en 80%/20% del rango  ← V6: más rápido que 14d
 *   - Pérdidas reales al cerrar: posición long no emparejada × (salida − entrada promedio)
 *   - Compounding cada $50 de ganancia acumulada
 *   - Inyección mensual configurable (por bot) — por defecto 0
 *
 * Punto de entrada: primer período análogo al actual detectado automáticamente
 * (post-pump BTC, lateralización confirmada — similar a agosto 2022 y a abril 2026)
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, "../../../../build/.env"), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros del grid (no modificar — validados por backtesting) ───────────
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;    // ganancia empírica por ciclo completado
const COMPOUND_TRIG  = 50;      // reinvertir cada $50 acumulados

const SHIFT_UPPER    = 0.80;    // shift arriba cuando precio > 80% del rango
const SHIFT_LOWER    = 0.20;    // shift abajo cuando precio < 20% del rango
const SHIFT_PCT      = 0.15;    // desplazar 15% del precio actual
const BTC_7D_MIN     = 0.05;    // BTC debe haber movido >5% en 7 días para activar shift (V6)

const BTC_BULL_MAX   = 0.35;    // BTC +35% mensual → cierre forzado (demasiado rápido)
const BTC_BEAR_MAX   = -0.28;   // BTC -28% mensual → cierre forzado (riesgo sistémico)

// ─── Símbolos activos (Pilar 1 — cambiar aquí para probar otros pares) ────────
//   Default: los dos bots activos de Diego
//   Override por CLI: --symbolA=AVAXUSDT  --symbolB=DOTUSDT  --single=AVAXUSDT
const argSymA   = process.argv.find(a => a.startsWith('--symbolA='));
const argSymB   = process.argv.find(a => a.startsWith('--symbolB='));
const argSingle = process.argv.find(a => a.startsWith('--single='));
const SYMBOL_A  = argSingle ? argSingle.split('=')[1].toUpperCase()
                : argSymA   ? argSymA.split('=')[1].toUpperCase()
                : 'SOLUSDT';
const SYMBOL_B  = argSingle ? null
                : argSymB   ? argSymB.split('=')[1].toUpperCase()
                : 'ADAUSDT';

// ─── Inyección mensual y capital inicial (configurables por CLI) ──────────────
const argInj = process.argv.find(a => a.startsWith('--injection='));
const MONTHLY_INJECTION = argInj ? parseFloat(argInj.split('=')[1]) : 0;
const argCap = process.argv.find(a => a.startsWith('--capital='));
// CAPITAL_REF: capital al que se calibró PROFIT_CYCLE ($0.41) — nunca cambia
const CAPITAL_REF    = 1500;
// INITIAL_CAPITAL: capital de arranque por bot — configurable via CLI
const INITIAL_CAPITAL = argCap ? parseFloat(argCap.split('=')[1]) : CAPITAL_REF;

// ─── API Binance ──────────────────────────────────────────────────────────────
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

// ─── Helpers ──────────────────────────────────────────────────────────────────
const monthKey = ts => {
  const d = new Date(parseInt(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

// Ganancia de ciclos en una vela dentro del rango, escalada por capital actual
const candleGain = (candle, rMin, rMax, capital) => {
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / GRID_SPACING), 10);
  return cycles * PROFIT_CYCLE * (capital / CAPITAL_REF);
};

// Variación BTC en las últimas N velas 4h (7 días = 42 velas)
const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

// Mapa variación mensual BTC: "2024-03" → 0.12 (12%)
const buildBtcMonthMap = (btcMonthly) => {
  const map = {};
  btcMonthly.forEach(k => {
    map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });
  return map;
};

/**
 * Pérdida real al cerrar el bot con posición larga abierta.
 * Cuando el precio cae del centro hacia el piso, el bot acumuló longs sin vender.
 * Al cerrar: pérdida = longs_acumulados × (precio_cierre − precio_promedio_entrada)
 */
function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos    = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;  // salida por arriba: sin pérdida neta

  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

/**
 * Detecta períodos históricos análogos al momento actual:
 * BTC tuvo corrección >15% acumulada en 3 meses → luego lateraliza (<20% mensual)
 * El altcoin también lateral (<35% rango mensual)
 * Simula entrar en esos mismos momentos.
 */
function findAnalogousEntries(btcMonthly, altMonthly) {
  const btcM = {}, altM = {};
  btcMonthly.forEach(k => {
    btcM[monthKey(k[0])] = {
      ts:    parseInt(k[0]),
      pct:   (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });
  altMonthly.forEach(k => {
    altM[monthKey(k[0])] = {
      ts:    parseInt(k[0]),
      range: (parseFloat(k[2]) - parseFloat(k[3])) / parseFloat(k[3]),
    };
  });

  const months = Object.keys(btcM).sort();
  const entries = [];

  for (let i = 3; i < months.length - 1; i++) {
    const [m, p1, p2, p3] = [months[i], months[i-1], months[i-2], months[i-3]];
    if (!btcM[m] || !btcM[p1] || !btcM[p2] || !btcM[p3] || !altM[m]) continue;
    const priorCorr = btcM[p1].pct + btcM[p2].pct + btcM[p3].pct;
    if (priorCorr < -0.15 && Math.abs(btcM[m].pct) < 0.20 &&
        Math.abs(btcM[p1].pct) < 0.22 && altM[m].range < 0.35) {
      entries.push({ month: m, ts: btcM[m].ts });
    }
  }
  return entries;
}

// ─── Simulación principal ─────────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, startTs, injection) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let capital      = INITIAL_CAPITAL;
  let active       = false;
  let rMin = 0, rMax = 0;
  let pendingGain  = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  // Acumuladores del mes en curso
  let mCapStart = capital, mInjected = 0, mGain = 0, mLoss = 0;
  let mShifts = 0, mShiftDirs = [], mCompounds = 0;

  const rows = [];

  const closeMonth = (month) => rows.push({
    month,
    capStart:  mCapStart,
    injected:  mInjected,
    gain:      mGain,
    loss:      mLoss,
    net:       mGain - mLoss,
    compounds: mCompounds,
    shifts:    mShifts,
    shiftDirs: mShiftDirs.join(''),
    capEnd:    capital + pendingGain,
  });

  const openMonth = (month) => {
    mCapStart = capital + pendingGain;
    mInjected = mGain = mLoss = mShifts = mCompounds = 0;
    mShiftDirs = [];
    currentMonth = month;
  };

  for (let i = startIdx; i < klines.length; i++) {
    const candle  = klines[i];
    const ts      = parseInt(candle[0]);
    const price   = parseFloat(candle[4]);
    const month   = monthKey(ts);

    if (month !== currentMonth) {
      closeMonth(currentMonth);
      openMonth(month);
      if (injection > 0) { capital += injection; mInjected = injection; }
    }

    const btcIdx       = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // Abrir bot si estamos en condición no extrema
    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - RANGE_PCT / 2);
        rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift arriba
    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_MIN) {
      const newCenter = price * (1 + SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↑');
      continue;
    }

    // Shift abajo
    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_7D_MIN) {
      const newCenter = price * (1 - SHIFT_PCT / 2);
      rMin = newCenter * (1 - RANGE_PCT / 2);
      rMax = newCenter * (1 + RANGE_PCT / 2);
      mShifts++; mShiftDirs.push('↓');
      continue;
    }

    // Salida forzada (precio salió del rango o movimiento extremo BTC)
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        mLoss   += loss;
        capital  = Math.max(capital - loss, 0);
      }
      active = false;
      continue;
    }

    // Ganancias de ciclos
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
const fmtUSD = (n) => {
  if (Math.abs(n) >= 1_000_000) return '$' + (n / 1_000_000).toFixed(3) + 'M';
  if (Math.abs(n) >= 1_000)     return '$' + Math.round(n).toLocaleString('es-AR');
  return '$' + n.toFixed(0);
};

const rp = (s, n) => String(s).padStart(n);
const lp = (s, n) => String(s).padEnd(n);

function printTable(label, rows, injection) {
  const INJ_COL = injection > 0;
  const W = INJ_COL ? 112 : 100;

  console.log(`\n${'═'.repeat(W)}`);
  console.log(` ${label}`);
  console.log('═'.repeat(W));

  const header = lp('MES', 8) +
    rp('CAP.INICIO', 13) +
    (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) +
    rp('PÉRDIDA', 11) +
    rp('NETO MES', 12) +
    rp('REINVERS', 9) +
    rp('SHIFTS', 10) +
    rp('CAP.FIN', 14);

  console.log(header);
  console.log('─'.repeat(W));

  let totGain = 0, totLoss = 0, totInj = 0, totComp = 0, totShifts = 0;

  for (const r of rows) {
    totGain   += r.gain;
    totLoss   += r.loss;
    totInj    += r.injected;
    totComp   += r.compounds;
    totShifts += r.shifts;

    const shiftStr = r.shifts > 0 ? `${r.shifts}(${r.shiftDirs})` : '—';
    const lossStr  = r.loss > 1 ? fmtUSD(r.loss) : '—';
    const injStr   = r.injected > 0 ? fmtUSD(r.injected) : '—';
    const netStr   = fmtUSD(r.net);

    console.log(
      lp(r.month, 8) +
      rp(fmtUSD(r.capStart), 13) +
      (INJ_COL ? rp(injStr, 11) : '') +
      rp(fmtUSD(r.gain), 12) +
      rp(lossStr, 11) +
      rp(netStr, 12) +
      rp(r.compounds > 0 ? r.compounds : '—', 9) +
      rp(shiftStr, 10) +
      rp(fmtUSD(r.capEnd), 14)
    );
  }

  console.log('─'.repeat(W));
  const capFin = rows[rows.length - 1]?.capEnd ?? 0;
  console.log(
    lp('TOTAL', 8) +
    rp(fmtUSD(INITIAL_CAPITAL), 13) +
    (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) +
    rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) +
    rp(totComp, 9) +
    rp(totShifts, 10) +
    rp(fmtUSD(capFin), 14)
  );
}

function printCombined(rowsA, rowsB, symA, symB, injection) {
  const months = [...new Set([...rowsA.map(r => r.month), ...rowsB.map(r => r.month)])].sort();
  const mapA = Object.fromEntries(rowsA.map(r => [r.month, r]));
  const mapB = Object.fromEntries(rowsB.map(r => [r.month, r]));
  const INJ_COL = injection > 0;
  const W = INJ_COL ? 115 : 103;
  const labelA = symA.replace('USDT', '');
  const labelB = symB.replace('USDT', '');

  console.log(`\n${'═'.repeat(W)}`);
  console.log(` TABLA COMBINADA — ${symA} + ${symB}`);
  console.log('═'.repeat(W));
  console.log(
    lp('MES', 8) +
    (INJ_COL ? rp('INYECCIÓN', 11) : '') +
    rp('GANANCIA', 12) +
    rp('PÉRDIDA', 11) +
    rp('NETO MES', 12) +
    rp(`CAP.${labelA}`, 14) +
    rp(`CAP.${labelB}`, 14) +
    rp('COMBINADO', 14)
  );
  console.log('─'.repeat(W));

  let totGain = 0, totLoss = 0, totInj = 0, lastA = 0, lastB = 0;

  for (const m of months) {
    const s = mapA[m], a = mapB[m];
    if (!s && !a) continue;

    const gain = (s?.gain ?? 0) + (a?.gain ?? 0);
    const loss = (s?.loss ?? 0) + (a?.loss ?? 0);
    const inj  = (s?.injected ?? 0) + (a?.injected ?? 0);
    const capSol = s?.capEnd ?? lastA;
    const capAda = a?.capEnd ?? lastB;
    lastA = capSol; lastB = capAda;

    totGain += gain; totLoss += loss; totInj += inj;

    console.log(
      lp(m, 8) +
      (INJ_COL ? rp(inj > 0 ? fmtUSD(inj) : '—', 11) : '') +
      rp(fmtUSD(gain), 12) +
      rp(loss > 1 ? fmtUSD(loss) : '—', 11) +
      rp(fmtUSD(gain - loss), 12) +
      rp(fmtUSD(capSol), 14) +
      rp(fmtUSD(capAda), 14) +
      rp(fmtUSD(capSol + capAda), 14)
    );
  }

  const totalCap = lastA + lastB;
  console.log('─'.repeat(W));
  console.log(
    lp('TOTAL', 8) +
    (INJ_COL ? rp(fmtUSD(totInj), 11) : '') +
    rp(fmtUSD(totGain), 12) +
    rp(fmtUSD(totLoss), 11) +
    rp(fmtUSD(totGain - totLoss), 12) +
    rp('', 14) + rp('', 14) +
    rp(fmtUSD(totalCap), 14)
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START = new Date('2022-01-01').getTime();

  const modeLabel = MONTHLY_INJECTION > 0
    ? `MODO: Compounding + inyección $${MONTHLY_INJECTION}/bot/mes ($${MONTHLY_INJECTION*2}/mes total)`
    : 'MODO: Solo compounding (sin inyección mensual)';

  console.log(`\n${'━'.repeat(65)}`);
  console.log(' BACKTEST PILAR 1 — Modelo definitivo');
  console.log(` ${modeLabel}`);
  console.log(`${'━'.repeat(65)}`);
  if (MONTHLY_INJECTION === 0)
    console.log(' Para correr con inyección: node backtest-pilar1.cjs --injection=250\n');

  process.stdout.write(`Descargando ${SYMBOL_A} 4h... `);
  const klinesA = await fetchAll(SYMBOL_A, '4h', START);
  console.log(`${klinesA.length} velas`);

  const klinesB = SYMBOL_B ? await (async () => {
    process.stdout.write(`Descargando ${SYMBOL_B} 4h... `);
    const k = await fetchAll(SYMBOL_B, '4h', START);
    console.log(`${k.length} velas`);
    return k;
  })() : null;

  process.stdout.write('Descargando BTCUSDT 4h... ');
  const btcKlines = await fetchAll('BTCUSDT', '4h', START);
  console.log(`${btcKlines.length} velas`);

  process.stdout.write('Descargando mensuales... ');
  const monthlyFetches = [
    fetchAll('BTCUSDT', '1M', START),
    fetchAll(SYMBOL_A,  '1M', START),
    ...(SYMBOL_B ? [fetchAll(SYMBOL_B, '1M', START)] : []),
  ];
  const [btcM, monthlyA, monthlyB] = await Promise.all(monthlyFetches);
  console.log('OK');

  const btcMonthMap = buildBtcMonthMap(btcM);
  const startA      = findAnalogousEntries(btcM, monthlyA)[0]?.ts;
  const startB      = SYMBOL_B ? findAnalogousEntries(btcM, monthlyB)[0]?.ts : null;

  if (!startA) { console.error(`Sin punto de entrada análogo para ${SYMBOL_A}.`); return; }
  if (SYMBOL_B && !startB) { console.error(`Sin punto de entrada análogo para ${SYMBOL_B}.`); return; }

  const priceA = parseFloat(klinesA.find(k => parseInt(k[0]) >= startA)?.[1] ?? '0');
  const priceB = SYMBOL_B ? parseFloat(klinesB.find(k => parseInt(k[0]) >= startB)?.[1] ?? '0') : 0;
  const months = Math.round((Date.now() - (SYMBOL_B ? Math.min(startA, startB) : startA)) / (30.5 * 24 * 3600 * 1000));

  const priceFmt = (p) => p >= 10 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6);
  console.log(`\nEntrada ${SYMBOL_A}: ${monthKey(startA)} @ $${priceFmt(priceA)}`);
  if (SYMBOL_B) console.log(`Entrada ${SYMBOL_B}: ${monthKey(startB)} @ $${priceFmt(priceB)}`);
  console.log(`Grid: ${GRIDS} niveles | ${RANGE_PCT*100}% rango | ${LEVERAGE}x | Compounding $${COMPOUND_TRIG} | Shift BTC 7d >${BTC_7D_MIN*100}% | Período: ~${months} meses`);

  const rowsA = simulate(klinesA, btcKlines, btcMonthMap, startA, MONTHLY_INJECTION);
  const rowsB = SYMBOL_B ? simulate(klinesB, btcKlines, btcMonthMap, startB, MONTHLY_INJECTION) : null;

  const labelA = MONTHLY_INJECTION > 0
    ? `${SYMBOL_A} — Compounding + $${MONTHLY_INJECTION}/mes inyección`
    : `${SYMBOL_A} — Solo compounding`;
  const labelB = SYMBOL_B
    ? MONTHLY_INJECTION > 0
      ? `${SYMBOL_B} — Compounding + $${MONTHLY_INJECTION}/mes inyección`
      : `${SYMBOL_B} — Solo compounding`
    : null;

  printTable(labelA, rowsA, MONTHLY_INJECTION);
  if (rowsB) {
    printTable(labelB, rowsB, MONTHLY_INJECTION);
    printCombined(rowsA, rowsB, SYMBOL_A, SYMBOL_B, MONTHLY_INJECTION);
  }

  // Resumen
  const finA = rowsA[rowsA.length - 1]?.capEnd ?? 0;
  const finB = rowsB ? rowsB[rowsB.length - 1]?.capEnd ?? 0 : 0;
  const totInj = rowsA.reduce((s, r) => s + r.injected, 0) + (rowsB?.reduce((s, r) => s + r.injected, 0) ?? 0);
  const numBots = SYMBOL_B ? 2 : 1;
  const totInvested = INITIAL_CAPITAL * numBots + totInj;

  console.log(`\n${'━'.repeat(55)}`);
  console.log(' RESUMEN');
  console.log('━'.repeat(55));
  console.log(` Capital inicial (${numBots} bot${numBots > 1 ? 's' : ''}):     $${(INITIAL_CAPITAL * numBots).toLocaleString()}`);
  if (MONTHLY_INJECTION > 0) {
    console.log(` Capital inyectado:            $${totInj.toLocaleString()}`);
    console.log(` Total invertido:              $${totInvested.toLocaleString()}`);
  }
  console.log(` Capital final ${SYMBOL_A}:${' '.repeat(Math.max(1, 14 - SYMBOL_A.length))}${fmtUSD(finA)}`);
  if (SYMBOL_B) console.log(` Capital final ${SYMBOL_B}:${' '.repeat(Math.max(1, 14 - SYMBOL_B.length))}${fmtUSD(finB)}`);
  if (SYMBOL_B) console.log(` Capital final COMBINADO:      ${fmtUSD(finA + finB)}`);
  console.log(` Multiplicador sobre invertido: ${((finA + finB || finA) / totInvested).toFixed(1)}x`);
  console.log(` Período:                       ${months} meses`);
  console.log('━'.repeat(55));
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
