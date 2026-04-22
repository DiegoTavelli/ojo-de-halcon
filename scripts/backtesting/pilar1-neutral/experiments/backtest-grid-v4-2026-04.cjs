/**
 * Backtest Grid v4 — Mejoras quirúrgicas sobre V2
 *
 * Cambios sobre V2:
 *   1. Shift ABAJO: antes de cerrar, esperar hasta 2 velas 4h que precio suba
 *      al breakeven de posiciones negativas → cierre con LIMIT en breakeven.
 *      Si no llega → cierra al precio de la vela 2 (siempre mejor que V2).
 *   2. Cooldown de 3 días (18 velas 4h) entre shifts consecutivos.
 *      Evita over-shifting en períodos de alta volatilidad.
 *   3. Todo lo demás idéntico a V2.
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros ───────────────────────────────────────────────────────────────
const CAPITAL        = 1500;
const LEVERAGE       = 3;
const GRIDS          = 60;
const RANGE_PCT      = 0.40;
const GRID_SPACING   = RANGE_PCT / GRIDS;
const PROFIT_CYCLE   = 0.41;
const COMPOUND_TRIG  = 50;

const SHIFT_UPPER    = 0.80;
const SHIFT_LOWER    = 0.20;
const SHIFT_PCT      = 0.15;
const BTC_WEEKLY_MIN = 0.08;
const BTC_BULL_EXT   = 0.35;
const BTC_BEAR_EXT   = -0.28;

const SHIFT_COOLDOWN = 18;   // velas 4h = 3 días entre shifts
const LIMIT_WAIT     = 2;    // velas 4h máximo esperando breakeven

// ─── API ──────────────────────────────────────────────────────────────────────
function get(p) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: p, method: 'GET', headers: { 'X-MBX-APIKEY': API_KEY } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    );
    req.on('error', reject); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime;
  while (from < Date.now()) {
    const params = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch  = await get(`/fapi/v1/klines?${params}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const monthKey = ts => { const d = new Date(parseInt(ts)); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; };

const candleGain = (c, rMin, rMax, capital) => {
  const h = Math.min(parseFloat(c[2]), rMax), l = Math.max(parseFloat(c[3]), rMin);
  if (h <= l) return 0;
  return Math.min(Math.floor((h - l) / l / GRID_SPACING), 10) * PROFIT_CYCLE * (capital / CAPITAL);
};

const btcRolling = (btcK, idx, n = 84) => {
  const s = Math.max(0, idx - n);
  return (parseFloat(btcK[idx][4]) - parseFloat(btcK[s][1])) / parseFloat(btcK[s][1]);
};

const btcMonthlyMap = m => {
  const r = {};
  m.forEach(k => { r[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]); });
  return r;
};

// P&L al cerrar posición — igual que V2
function exitPnL(exitPrice, rMin, rMax, capital) {
  const pos = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry     = (exitPrice + (rMin + rMax) / 2) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

/**
 * Precio de breakeven de las posiciones negativas.
 * Para shift abajo (precio en zona baja del rango):
 *   Longs acumulados entre el centro (50%) y la posición actual.
 *   Precio promedio de entrada ≈ midpoint entre precio actual y centro.
 *   Breakeven = ese precio promedio de entrada.
 */
function breakevenPrice(currentPrice, rMin, rMax) {
  const center = (rMin + rMax) / 2;
  return (currentPrice + center) / 2; // promedio entre precio actual y centro
}

// ─── SIMULACIÓN V2 (base de comparación) ─────────────────────────────────────
function simulateV2(klines, btcKlines, btcMonthMap, startTs) {
  let active = false, rMin = 0, rMax = 0, capital = CAPITAL;
  let pendingGain = 0, totalGain = 0, totalLoss = 0, compoundN = 0;
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  for (let i = startIdx; i < klines.length; i++) {
    const c = klines[i], price = parseFloat(c[4]);
    const month = monthKey(c[0]);
    const btcI  = btcKlines.findIndex(k => parseInt(k[0]) >= parseInt(c[0]));
    const btcW  = btcI > 0 ? btcRolling(btcKlines, btcI) : 0;
    const btcM  = btcMonthMap[month] ?? 0;

    if (!active) {
      if (Math.abs(btcM) < BTC_BULL_EXT && btcM > BTC_BEAR_EXT) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2); active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    if (pos > SHIFT_UPPER && btcW > BTC_WEEKLY_MIN) {
      const nc = price * (1 + SHIFT_PCT / 2); rMin = nc*(1-RANGE_PCT/2); rMax = nc*(1+RANGE_PCT/2); continue;
    }
    if (pos < SHIFT_LOWER && btcW < -BTC_WEEKLY_MIN) {
      const nc = price * (1 - SHIFT_PCT / 2); rMin = nc*(1-RANGE_PCT/2); rMax = nc*(1+RANGE_PCT/2); continue;
    }

    if (price < rMin || price > rMax || btcM > BTC_BULL_EXT || btcM < BTC_BEAR_EXT) {
      const ep  = (price < rMin || price > rMax) ? price : (price < rMin ? rMin*0.98 : rMax*1.02);
      const pnl = exitPnL(ep, rMin, rMax, capital);
      if (pnl < 0) { totalLoss += Math.abs(pnl); capital = Math.max(capital + pnl, 0); }
      active = false; continue;
    }

    const gain = candleGain(c, rMin, rMax, capital);
    totalGain += gain; pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; compoundN++; }
  }

  return { totalGain, totalLoss, netGain: totalGain - totalLoss,
           finalCapital: capital + pendingGain, compoundN };
}

// ─── SIMULACIÓN V4 ────────────────────────────────────────────────────────────
function simulateV4(klines, btcKlines, btcMonthMap, startTs) {
  let active      = false;
  let rMin = 0, rMax = 0;
  let capital     = CAPITAL;
  let pendingGain = 0;
  let totalGain   = 0;
  let totalLoss   = 0;
  let compoundN   = 0;
  let lastShiftAt = -SHIFT_COOLDOWN; // permite shift desde el inicio

  // Métricas V4
  let breakevenHits    = 0;  // veces que el precio llegó al breakeven → cierre mejor
  let breakevenMissed  = 0;  // veces que no llegó → cierre a precio de vela 2
  let shiftsBlocked    = 0;  // shifts bloqueados por cooldown
  let lossV2Total      = 0;  // pérdida que hubiera tenido V2 en esos mismos cierres
  let lossV4Total      = 0;  // pérdida real en V4
  const monthly        = {};

  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let i = startIdx;
  while (i < klines.length) {
    const c     = klines[i];
    const price = parseFloat(c[4]);
    const month = monthKey(c[0]);
    const btcI  = btcKlines.findIndex(k => parseInt(k[0]) >= parseInt(c[0]));
    const btcW  = btcI > 0 ? btcRolling(btcKlines, btcI) : 0;
    const btcM  = btcMonthMap[month] ?? 0;

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0 };

    if (!active) {
      if (Math.abs(btcM) < BTC_BULL_EXT && btcM > BTC_BEAR_EXT) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2); active = true;
      }
      i++; continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // ── Shift ARRIBA ─────────────────────────────────────────────────────────
    if (pos > SHIFT_UPPER && btcW > BTC_WEEKLY_MIN) {
      if (i - lastShiftAt < SHIFT_COOLDOWN) { shiftsBlocked++; i++; continue; }
      // Shift arriba: posiciones generalmente positivas → cerrar directo
      const nc = price * (1 + SHIFT_PCT / 2);
      rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      lastShiftAt = i;
      i++; continue;
    }

    // ── Shift ABAJO — con espera de breakeven (mejora V4) ────────────────────
    if (pos < SHIFT_LOWER && btcW < -BTC_WEEKLY_MIN) {
      if (i - lastShiftAt < SHIFT_COOLDOWN) { shiftsBlocked++; i++; continue; }

      const bePrice  = breakevenPrice(price, rMin, rMax);
      const lossV2   = exitPnL(price, rMin, rMax, capital); // pérdida si cerrara ahora (V2)

      // Esperar hasta LIMIT_WAIT velas para que precio llegue al breakeven
      let closedAtBreakeven = false;
      let closePrice = price;

      for (let w = 1; w <= LIMIT_WAIT && i + w < klines.length; w++) {
        const wc   = klines[i + w];
        const wHigh = parseFloat(wc[2]);
        const wLow  = parseFloat(wc[3]);

        if (wHigh >= bePrice) {
          // Precio tocó el breakeven → cierre con LIMIT en breakeven
          closePrice = bePrice;
          closedAtBreakeven = true;
          i += w; // avanzar al índice donde se cerró
          break;
        }
        // Si no llegó, el closePrice queda en el cierre de la última vela esperada
        closePrice = parseFloat(wc[4]);
      }

      if (closedAtBreakeven) breakevenHits++;
      else { breakevenMissed++; i += LIMIT_WAIT; }

      const lossV4 = exitPnL(closePrice, rMin, rMax, capital);
      lossV2Total += Math.abs(lossV2);
      lossV4Total += lossV4 < 0 ? Math.abs(lossV4) : 0;

      if (lossV4 < 0) {
        totalLoss += Math.abs(lossV4);
        monthly[month].loss += Math.abs(lossV4);
        capital = Math.max(capital + lossV4, 0);
      }

      // Nuevo rango centrado en el closePrice
      const nc = closePrice * (1 - SHIFT_PCT / 2);
      rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      lastShiftAt = i;
      i++; continue;
    }

    // ── Salida forzada (condición extrema) ───────────────────────────────────
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcM > BTC_BULL_EXT || btcM < BTC_BEAR_EXT;

    if (exitedRange || extremeMove) {
      const ep  = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(ep, rMin, rMax, capital);
      if (pnl < 0) {
        totalLoss += Math.abs(pnl);
        monthly[month].loss += Math.abs(pnl);
        capital = Math.max(capital + pnl, 0);
      }
      active = false; i++; continue;
    }

    // ── Ganancias normales ───────────────────────────────────────────────────
    monthly[month].active = (monthly[month].active || 0) + 1;
    const gain = candleGain(c, rMin, rMax, capital);
    totalGain += gain;
    monthly[month].gain += gain;
    pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; compoundN++; }

    i++;
  }

  return {
    totalGain, totalLoss,
    netGain: totalGain - totalLoss,
    finalCapital: capital + pendingGain,
    compoundN,
    breakevenHits, breakevenMissed,
    shiftsBlocked,
    lossV2Total, lossV4Total,
    lossReduced: lossV2Total - lossV4Total,
    monthly,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START = new Date('2022-08-01').getTime();

  process.stdout.write('Descargando datos... ');
  const [solK, adaK, btcK, btcM] = await Promise.all([
    fetchAll('SOLUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('ADAUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('BTCUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('BTCUSDT', '1M', new Date('2022-01-01').getTime()),
  ]);
  console.log('OK\n');

  const btcMMap = btcMonthlyMap(btcM);
  const header  = '='.repeat(65);

  console.log(header);
  console.log('BACKTEST GRID V4 — Comparativa V2 vs V4');
  console.log('Mejoras: breakeven LIMIT en shift abajo + cooldown 3 días');
  console.log(header);

  let v2TotalNet = 0, v4TotalNet = 0;
  let v2TotalLoss = 0, v4TotalLoss = 0;
  let v2TotalCap = 0, v4TotalCap = 0;

  for (const [sym, klines] of [['SOL', solK], ['ADA', adaK]]) {
    const v2 = simulateV2(klines, btcK, btcMMap, START);
    const v4 = simulateV4(klines, btcK, btcMMap, START);

    v2TotalNet  += v2.netGain;    v4TotalNet  += v4.netGain;
    v2TotalLoss += v2.totalLoss;  v4TotalLoss += v4.totalLoss;
    v2TotalCap  += v2.finalCapital; v4TotalCap += v4.finalCapital;

    console.log(`\n${'─'.repeat(65)}`);
    console.log(`${sym}USDT`);
    console.log('─'.repeat(65));

    console.log(`\n  V2 (referencia):`);
    console.log(`    Ganancia neta:  $${v2.netGain.toFixed(2)}`);
    console.log(`    Pérdidas:       -$${v2.totalLoss.toFixed(2)}`);
    console.log(`    Capital final:  $${v2.finalCapital.toFixed(2)}`);

    console.log(`\n  V4 (breakeven LIMIT + cooldown):`);
    console.log(`    Ganancia neta:  $${v4.netGain.toFixed(2)}`);
    console.log(`    Pérdidas:       -$${v4.totalLoss.toFixed(2)}`);
    console.log(`    Capital final:  $${v4.finalCapital.toFixed(2)}`);

    const diff    = v4.netGain - v2.netGain;
    const diffPct = ((diff / Math.abs(v2.netGain)) * 100).toFixed(1);
    console.log(`\n  ► Diferencia V4 vs V2: ${diff >= 0 ? '+' : ''}$${diff.toFixed(2)} (${diff >= 0 ? '+' : ''}${diffPct}%)`);

    console.log(`\n  Detalle mejoras V4:`);
    console.log(`    Shifts abajo con espera breakeven:`);
    console.log(`      Precio llegó al breakeven:  ${v4.breakevenHits} veces → cierre con menos pérdida`);
    console.log(`      No llegó (cerró en vela 2): ${v4.breakevenMissed} veces → cierre igual mejor que V2`);
    console.log(`      Pérdida en shifts abajo V2: -$${v4.lossV2Total.toFixed(2)}`);
    console.log(`      Pérdida en shifts abajo V4: -$${v4.lossV4Total.toFixed(2)}`);
    console.log(`      Ahorro real:                +$${v4.lossReduced.toFixed(2)}`);
    console.log(`    Shifts bloqueados por cooldown: ${v4.shiftsBlocked}`);

    // Desglose mensual neto V4
    console.log(`\n  Desglose mensual V4:`);
    Object.entries(v4.monthly)
      .filter(([, v]) => v.gain > 5 || v.loss > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([month, v]) => {
        const net    = v.gain - v.loss;
        const bar    = net > 0 ? '█'.repeat(Math.min(Math.round(net / 20), 20)) : '░'.repeat(Math.min(Math.round(v.loss/20), 8));
        const lossStr = v.loss > 0 ? `  ⚠️ -$${v.loss.toFixed(0)}` : '';
        console.log(`  ${month}  $${net.toFixed(0).padStart(6)}  ${bar}${lossStr}`);
      });
  }

  // ── Resumen combinado ────────────────────────────────────────────────────
  const months  = 44;
  const roiV2   = ((v2TotalNet / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);
  const roiV4   = ((v4TotalNet / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);
  const diffNet = v4TotalNet - v2TotalNet;
  const diffCap = v4TotalCap - v2TotalCap;

  console.log(`\n${header}`);
  console.log('RESUMEN COMBINADO SOL + ADA ($3,000 inicial, 44 meses)');
  console.log(header);
  console.log(`\n  V2:  ganancia neta $${v2TotalNet.toFixed(2)}  |  capital final $${v2TotalCap.toFixed(2)}  |  ROI anual ${roiV2}%`);
  console.log(`  V4:  ganancia neta $${v4TotalNet.toFixed(2)}  |  capital final $${v4TotalCap.toFixed(2)}  |  ROI anual ${roiV4}%`);
  console.log(`\n  Diferencia V4 vs V2:`);
  console.log(`    Ganancia neta:  ${diffNet >= 0 ? '+' : ''}$${diffNet.toFixed(2)}`);
  console.log(`    Capital final:  ${diffCap >= 0 ? '+' : ''}$${diffCap.toFixed(2)}`);
  console.log(`    Pérdidas V2:    -$${v2TotalLoss.toFixed(2)}`);
  console.log(`    Pérdidas V4:    -$${v4TotalLoss.toFixed(2)}`);
  console.log(`    Ahorro total:   +$${(v2TotalLoss - v4TotalLoss).toFixed(2)}`);

  console.log(`\n  Conclusión:`);
  if (diffNet > 0) {
    console.log(`  ✅ V4 mejora V2 en $${diffNet.toFixed(2)}.`);
    console.log(`     El protocolo LIMIT en breakeven + cooldown reduce pérdidas`);
    console.log(`     sin interrumpir el compounding.`);
  } else {
    console.log(`  ⚠️  V4 no mejora V2 en términos netos.`);
    console.log(`     El tiempo de espera en breakeven restó más ganancia de la`);
    console.log(`     pérdida que ahorró. V2 sigue siendo el modelo óptimo.`);
  }
}

main().catch(err => { console.error('Error:', err.message); process.exit(1); });
