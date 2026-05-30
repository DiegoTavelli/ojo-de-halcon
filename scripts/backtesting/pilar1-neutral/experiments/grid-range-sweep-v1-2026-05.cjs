'use strict';
/**
 * grid-range-sweep-v1-2026-05.cjs
 *
 * Compara el grid Pilar 1 con distintos rangos (40% / 30% / 25% / 20%)
 * manteniendo 60 grids, 3x leverage, $1500 capital — exactamente el modelo actual.
 *
 * NUEVO — Mecanismo defensivo:
 *   Cuando el precio cae 5% por debajo de cualquier nivel de compra llenado
 *   → cierra ESA posición en pérdida en lugar de esperar que recupere.
 *   Modela el "smart exit" propuesto para el sistema de grids propios.
 *
 * Cada config se corre en modo SIN defensivo y CON defensivo → comparativa directa.
 *
 * Uso:
 *   node grid-range-sweep-v1-2026-05.cjs --symbol=SOLUSDT --days=1500
 *   node grid-range-sweep-v1-2026-05.cjs --symbol=ADAUSDT --days=1500 --defensive-pct=0.07
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; })
);

const SYMBOL         = (args.symbol || 'SOLUSDT').toUpperCase();
const DAYS           = parseInt(args.days || 1500);
const DEFENSIVE_PCT  = parseFloat(args['defensive-pct'] || 0.05);  // 5% por defecto
const CAPITAL_REF    = 1500;
const INITIAL_CAPITAL = parseFloat(args.capital || CAPITAL_REF);
const LEVERAGE       = 3;
const GRIDS          = 60;
const COMPOUND_TRIG  = 50;
const PROFIT_CYCLE   = 0.41;   // ganancia empírica por ciclo — calibrada con range=40%

// Shift del modelo V6 (conservado idéntico al modelo actual)
const SHIFT_UPPER  = 0.80;
const SHIFT_LOWER  = 0.20;
const SHIFT_PCT    = 0.15;
const BTC_7D_SHIFT = 0.05;
const BTC_BULL_MAX = 0.35;
const BTC_BEAR_MAX = -0.28;

// Rangos a comparar: el actual (40%) más versiones más ajustadas
const RANGES_TO_TEST = [0.40, 0.30, 0.25, 0.20];

const END_TS   = Date.now();
const START_TS = END_TS - DAYS * 86_400_000;

// ─── API ──────────────────────────────────────────────────────────────────────
function get(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAll(symbol, interval) {
  const all = [];
  let from = START_TS;
  while (from < END_TS) {
    const batch = await get(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${from}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 200));
  }
  return all;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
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
  btcMonthly.forEach(k => { map[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]); });
  return map;
};

/**
 * Ganancia de ciclos en una vela.
 * PROFIT_CYCLE se calibró con range=40% y 60 grids.
 * Con rangos más ajustados, la misma oscilación del precio completa MÁS ciclos
 * porque el grid_spacing es menor → escalar proporcionalmente.
 */
function candleGain(candle, rMin, rMax, capital, rangePct) {
  const gridSpacing = rangePct / GRIDS;
  const high = Math.min(parseFloat(candle[2]), rMax);
  const low  = Math.max(parseFloat(candle[3]), rMin);
  if (high <= low) return 0;
  const cycles = Math.min(Math.floor((high - low) / low / gridSpacing), 10);
  // Escalar profit_cycle: rangos más ajustados tienen menor profit por ciclo (spacing menor)
  // pero más ciclos → profit por ciclo = PROFIT_CYCLE × (gridSpacing / (0.40/60))
  const profitPerCycle = PROFIT_CYCLE * (gridSpacing / (0.40 / 60));
  return cycles * profitPerCycle * (capital / CAPITAL_REF);
}

/**
 * Pérdida al cerrar todo el bot (salida forzada del rango o BTC extremo).
 * Idéntica al modelo consolidado.
 */
function exitPnL(exitPrice, rMin, rMax, capital) {
  const center = (rMin + rMax) / 2;
  const pos    = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + center) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

/**
 * Detecta y cierra posiciones defensivas.
 *
 * Modelo de posiciones abiertas:
 *   El grid tiene GRIDS/2 = 30 niveles de compra en la mitad inferior del rango.
 *   Cada nivel tiene notional = capital × LEVERAGE / GRIDS.
 *   Un nivel se "llena" cuando el precio baja hasta ese nivel.
 *   Un nivel dispara el defensivo cuando el precio cae DEFENSIVE_PCT por debajo del precio de llenado.
 *
 * Representación simplificada:
 *   openLongs: Map<levelIdx → fillPrice> — niveles actualmente con long abierto
 *
 * Retorna { defensiveLoss, closedCount }
 */
function applyDefensive(price, rMin, rMax, capital, rangePct, openLongs) {
  const gridSpacing  = rangePct / GRIDS;
  const center       = (rMin + rMax) / 2;
  const notionalPerGrid = (capital * LEVERAGE) / GRIDS;  // notional por nivel
  const marginPerGrid   = notionalPerGrid / LEVERAGE;     // capital real por nivel

  let defensiveLoss = 0;
  let closedCount   = 0;

  // Llenar niveles que el precio actual atravesó hacia abajo
  for (let k = 0; k < GRIDS / 2; k++) {
    const levelPrice = rMin + k * gridSpacing;
    if (price <= levelPrice && !openLongs.has(k)) {
      openLongs.set(k, levelPrice);  // posición abierta en este nivel
    }
  }

  // Revisar triggers defensivos
  for (const [k, fillPrice] of openLongs) {
    const triggerPrice = fillPrice * (1 - DEFENSIVE_PCT);
    if (price <= triggerPrice) {
      // Pérdida = (fillPrice - price) × notional / leverage
      const loss = (fillPrice - price) / fillPrice * notionalPerGrid / LEVERAGE;
      defensiveLoss += loss;
      closedCount++;
      openLongs.delete(k);   // posición cerrada
    }
  }

  // Cerrar posiciones si el precio subió por encima del nivel + grid_spacing (ciclo completo, ganancia ya contada)
  for (const [k, fillPrice] of openLongs) {
    if (price >= fillPrice + gridSpacing) {
      openLongs.delete(k);   // cerrada con ganancia (la ganancia ya la captura candleGain)
    }
  }

  return { defensiveLoss, closedCount };
}

// ─── Simulación ───────────────────────────────────────────────────────────────
function simulate(klines, btcKlines, btcMonthMap, rangePct, withDefensive) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= START_TS);
  if (startIdx < 0) return null;

  let capital      = INITIAL_CAPITAL;
  let active       = false;
  let rMin = 0, rMax = 0;
  let pendingGain  = 0;
  let currentMonth = monthKey(klines[startIdx][0]);

  let totGain = 0, totLoss = 0, totDefLoss = 0, totDefCloses = 0;
  let totShifts = 0, totCompounds = 0;

  const monthly = [];
  let mGain = 0, mLoss = 0, mDefLoss = 0, mCapStart = capital, mShifts = 0;

  // Estado del defensivo: posiciones abiertas por nivel de grid
  let openLongs = new Map();

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const price  = parseFloat(candle[4]);
    const low    = parseFloat(candle[3]);
    const month  = monthKey(ts);

    if (month !== currentMonth) {
      monthly.push({ month, capStart: mCapStart, gain: mGain, loss: mLoss, defLoss: mDefLoss, shifts: mShifts, capEnd: capital + pendingGain });
      mCapStart = capital + pendingGain; mGain = mLoss = mDefLoss = mShifts = 0;
      currentMonth = month;
    }

    const btcIdx       = btcKlines.findIndex(k => parseInt(k[0]) >= ts);
    const btcMonthMove = btcMonthMap[month] ?? 0;
    const btcWeekMove  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;

    // Abrir grid
    if (!active) {
      if (Math.abs(btcMonthMove) < BTC_BULL_MAX && btcMonthMove > BTC_BEAR_MAX) {
        rMin = price * (1 - rangePct / 2);
        rMax = price * (1 + rangePct / 2);
        active = true;
        openLongs = new Map();
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift arriba
    if (pos > SHIFT_UPPER && btcWeekMove > BTC_7D_SHIFT) {
      rMin = price * (1 + SHIFT_PCT / 2) * (1 - rangePct / 2);
      rMax = price * (1 + SHIFT_PCT / 2) * (1 + rangePct / 2);
      openLongs = new Map();
      mShifts++; totShifts++;
      continue;
    }

    // Shift abajo
    if (pos < SHIFT_LOWER && btcWeekMove < -BTC_7D_SHIFT) {
      rMin = price * (1 - SHIFT_PCT / 2) * (1 - rangePct / 2);
      rMax = price * (1 - SHIFT_PCT / 2) * (1 + rangePct / 2);
      openLongs = new Map();
      mShifts++; totShifts++;
      continue;
    }

    // Salida forzada (precio fuera del rango o BTC extremo)
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcMonthMove > BTC_BULL_MAX || btcMonthMove < BTC_BEAR_MAX;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        const loss = Math.abs(pnl);
        mLoss += loss; totLoss += loss;
        capital = Math.max(capital - loss, 0);
      }
      active = false;
      openLongs = new Map();
      continue;
    }

    // Mecanismo defensivo (solo si habilitado)
    if (withDefensive) {
      const { defensiveLoss, closedCount } = applyDefensive(low, rMin, rMax, capital, rangePct, openLongs);
      if (defensiveLoss > 0) {
        mDefLoss   += defensiveLoss;
        totDefLoss += defensiveLoss;
        totDefCloses += closedCount;
        capital = Math.max(capital - defensiveLoss, 0);
      }
    }

    // Ganancias de ciclos normales
    const gain  = candleGain(candle, rMin, rMax, capital, rangePct);
    mGain      += gain;
    totGain    += gain;
    pendingGain += gain;

    if (pendingGain >= COMPOUND_TRIG) {
      capital    += pendingGain;
      pendingGain = 0;
      totCompounds++;
    }
  }

  monthly.push({ month: currentMonth, capStart: mCapStart, gain: mGain, loss: mLoss, defLoss: mDefLoss, shifts: mShifts, capEnd: capital + pendingGain });

  return {
    capitalFinal: capital + pendingGain,
    totalGain:    totGain,
    totalLoss:    totLoss,
    totalDefLoss: totDefLoss,
    totalDefCloses: totDefCloses,
    netPnL:       totGain - totLoss - totDefLoss,
    shifts:       totShifts,
    compounds:    totCompounds,
    monthly,
  };
}

// ─── Reporte ──────────────────────────────────────────────────────────────────
function fmt(n) {
  if (Math.abs(n) >= 1_000_000) return '$' + (n / 1_000_000).toFixed(2) + 'M';
  if (Math.abs(n) >= 1_000)     return '$' + Math.round(n).toLocaleString('es-AR');
  return '$' + n.toFixed(0);
}

async function run() {
  process.stdout.write(`\nDescargando ${SYMBOL} 4h (${DAYS} días)...\n`);
  const raw4h  = await fetchAll(SYMBOL, '4h');
  process.stdout.write(`  ${SYMBOL} 4h: ${raw4h.length} velas OK\n`);

  process.stdout.write(`Descargando BTCUSDT 4h...\n`);
  const btc4h  = await fetchAll('BTCUSDT', '4h');
  process.stdout.write(`  BTC 4h: ${btc4h.length} velas OK\n`);

  process.stdout.write(`Descargando BTCUSDT 1M...\n`);
  const btcM   = await fetchAll('BTCUSDT', '1M');
  const btcMonthMap = buildBtcMonthMap(btcM);
  process.stdout.write(`  BTC 1M: ${btcM.length} velas OK\n\n`);

  const bar = '═'.repeat(106);
  process.stdout.write(`${bar}\n`);
  process.stdout.write(` GRID RANGE SWEEP | ${SYMBOL} | ${DAYS}d | 60 grids | ${LEVERAGE}x leverage | capital=$${INITIAL_CAPITAL}\n`);
  process.stdout.write(` Defensivo: venta al ${(DEFENSIVE_PCT * 100).toFixed(0)}% de caída desde precio de llenado\n`);
  process.stdout.write(`${bar}\n`);
  process.stdout.write(`\n ${'Config'.padEnd(28)} ${'Cap.Final'.padStart(12)} ${'Ganancia'.padStart(12)} ${'Perd.Exit'.padStart(11)} ${'Perd.Def.'.padStart(11)} ${'Cierres Def'.padStart(13)} ${'Net P&L'.padStart(12)} ${'Compounds'.padStart(11)}\n`);
  process.stdout.write(` ${'─'.repeat(104)}\n`);

  const results = [];

  for (const rangePct of RANGES_TO_TEST) {
    for (const def of [false, true]) {
      const label = `range=${(rangePct*100).toFixed(0)}% spacing=${((rangePct/GRIDS)*100).toFixed(2)}% ${def ? '+DEF' : '     '}`;
      const r = simulate(raw4h, btc4h, btcMonthMap, rangePct, def);
      if (!r) { process.stdout.write(` ${label}  sin datos\n`); continue; }

      results.push({ rangePct, def, ...r });

      process.stdout.write(
        ` ${label.padEnd(28)}` +
        ` ${fmt(r.capitalFinal).padStart(12)}` +
        ` ${fmt(r.totalGain).padStart(12)}` +
        ` ${fmt(-r.totalLoss).padStart(11)}` +
        ` ${fmt(-r.totalDefLoss).padStart(11)}` +
        ` ${String(r.totalDefCloses).padStart(13)}` +
        ` ${fmt(r.netPnL).padStart(12)}` +
        ` ${String(r.compounds).padStart(11)}` +
        `\n`
      );
    }
    process.stdout.write(`\n`);
  }

  // Resumen comparativo — sin defensivo vs con defensivo por cada rango
  process.stdout.write(`\n${'─'.repeat(106)}\n`);
  process.stdout.write(` IMPACTO DEL MECANISMO DEFENSIVO POR RANGO\n`);
  process.stdout.write(`${'─'.repeat(106)}\n`);
  process.stdout.write(` ${'Rango'.padEnd(10)} ${'Sin Def → Con Def'.padEnd(30)} ${'Δ Cap.Final'.padStart(13)} ${'Δ NetPnL'.padStart(12)} ${'Perd.Def/Ganancia'.padStart(19)}\n`);
  process.stdout.write(` ${'─'.repeat(104)}\n`);

  for (const rangePct of RANGES_TO_TEST) {
    const base = results.find(r => r.rangePct === rangePct && !r.def);
    const def  = results.find(r => r.rangePct === rangePct && r.def);
    if (!base || !def) continue;

    const deltaNet = def.netPnL - base.netPnL;
    const defRatio = base.totalGain > 0 ? (def.totalDefLoss / base.totalGain * 100).toFixed(1) : '—';

    process.stdout.write(
      ` ${`${(rangePct*100).toFixed(0)}%`.padEnd(10)}` +
      ` ${fmt(base.capitalFinal)} → ${fmt(def.capitalFinal)}`.padEnd(30) +
      ` ${(deltaNet >= 0 ? '+' : '') + fmt(deltaNet).padStart(10)}`.padStart(13) +
      ` ${(deltaNet >= 0 ? '+' : '') + fmt(def.netPnL - base.netPnL)}`.padStart(12) +
      ` ${defRatio.padStart(17)}%` +
      `\n`
    );
  }

  process.stdout.write(`\n${bar}\n`);
  process.stdout.write(` Nota: profit_cycle escalado proporcionalmente al spacing — rangos menores tienen\n`);
  process.stdout.write(` menor ganancia por ciclo pero más ciclos por la misma oscilación de precio.\n`);
  process.stdout.write(` Defensivo modelado como: 1/60 del capital×leverage por nivel cerrado prematuramente.\n`);
  process.stdout.write(`${bar}\n\n`);
}

run().catch(err => { process.stderr.write(`ERROR: ${err.message}\n${err.stack}\n`); process.exit(1); });
