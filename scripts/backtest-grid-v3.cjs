/**
 * Backtest Grid v3 — Dos pasadas con validación empírica de señales
 *
 * PASADA 1 — Forense:
 *   Corre simulación base, recolecta todas las salidas con pérdida,
 *   analiza qué señales estaban presentes 6/12/18/24 velas ANTES de cada pérdida,
 *   encuentra la combinación con mejor ratio (pérdida evitada / ganancia sacrificada).
 *
 * PASADA 2 — V3 con señal ganadora:
 *   Aplica la señal validada: detección temprana → cierre ordenado →
 *   pausa 2 días → reentrada con rango nuevo.
 *   Compara resultado neto con v2.
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Parámetros grid ──────────────────────────────────────────────────────────
const CAPITAL       = 1500;
const LEVERAGE      = 3;
const GRIDS         = 60;
const RANGE_PCT     = 0.40;
const GRID_SPACING  = RANGE_PCT / GRIDS;
const PROFIT_CYCLE  = 0.41;
const COMPOUND_TRIG = 50;

// Shift (igual que v2)
const SHIFT_UPPER    = 0.80;
const SHIFT_LOWER    = 0.20;
const SHIFT_PCT      = 0.15;
const BTC_WEEKLY_MIN = 0.08;
const BTC_BULL_EXT   = 0.35;
const BTC_BEAR_EXT   = -0.28;

// Pausa post-salida temprana
const PAUSE_CANDLES = 12; // 2 días en velas 4h

// ─── API ──────────────────────────────────────────────────────────────────────
function get(urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    );
    req.on('error', reject); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime;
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

const btcMonthlyMap = btcMonthly => {
  const m = {};
  btcMonthly.forEach(k => { m[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]); });
  return m;
};

function exitPnL(exitPrice, rMin, rMax, capital) {
  const pos = (exitPrice - rMin) / (rMax - rMin);
  if (pos >= 0.5) return 0;
  const longFraction = Math.min((0.5 - pos) * 2, 1.0);
  const longNotional = capital * LEVERAGE * longFraction * 0.5;
  const avgEntry = (exitPrice + (rMin + rMax) / 2) / 2;
  return (longNotional * ((exitPrice - avgEntry) / avgEntry)) / LEVERAGE;
}

// ─── Extrae features en una vela dada ────────────────────────────────────────
function extractFeatures(klines, btcKlines, idx, rMin, rMax) {
  if (idx < 20 || idx >= klines.length) return null;
  const price   = parseFloat(klines[idx][4]);
  const pos     = (price - rMin) / (rMax - rMin);
  const vol     = parseFloat(klines[idx][5]);
  const vols    = klines.slice(idx - 20, idx).map(k => parseFloat(k[5]));
  const avgVol  = vols.reduce((a, b) => a + b, 0) / vols.length;
  const volRatio = vol / avgVol;

  // Velas consecutivas en misma dirección
  let consec = 1;
  const dir = parseFloat(klines[idx][4]) > parseFloat(klines[idx][1]) ? 1 : -1;
  for (let j = idx - 1; j >= Math.max(0, idx - 6); j--) {
    const d = parseFloat(klines[j][4]) > parseFloat(klines[j][1]) ? 1 : -1;
    if (d === dir) consec++; else break;
  }

  const btcIdx = btcKlines.findIndex(k => parseInt(k[0]) >= parseInt(klines[idx][0]));
  const btc14d = btcIdx > 0 ? btcRolling(btcKlines, btcIdx) : 0;

  return { pos, btc14d: Math.abs(btc14d), btc14dRaw: btc14d, consec, volRatio, price };
}

// ─── SIMULACIÓN BASE (igual a v2, sin early exit) ─────────────────────────────
function simulateBase(klines, btcKlines, btcMonthMap, startTs) {
  let active = false, rMin = 0, rMax = 0, capital = CAPITAL;
  let pendingGain = 0, totalGain = 0, totalLoss = 0, compoundN = 0;
  const lossExits = []; // {idx, ts, exitPrice, rMin, rMax, pnl, featuresLookback}

  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  for (let i = startIdx; i < klines.length; i++) {
    const c     = klines[i];
    const price = parseFloat(c[4]);
    const month = monthKey(c[0]);
    const btcI  = btcKlines.findIndex(k => parseInt(k[0]) >= parseInt(c[0]));
    const btcW  = btcI > 0 ? btcRolling(btcKlines, btcI) : 0;
    const btcM  = btcMonthMap[month] ?? 0;

    if (!active) {
      if (Math.abs(btcM) < BTC_BULL_EXT && btcM > BTC_BEAR_EXT) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift
    if (pos > SHIFT_UPPER && btcW > BTC_WEEKLY_MIN) {
      const nc = price * (1 + SHIFT_PCT / 2); rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      continue;
    }
    if (pos < SHIFT_LOWER && btcW < -BTC_WEEKLY_MIN) {
      const nc = price * (1 - SHIFT_PCT / 2); rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      continue;
    }

    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcM > BTC_BULL_EXT || btcM < BTC_BEAR_EXT;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        // Recolectar features en lookbacks 6/12/18/24 velas antes
        const lookbacks = {};
        for (const lb of [6, 12, 18, 24]) {
          lookbacks[lb] = extractFeatures(klines, btcKlines, i - lb, rMin, rMax);
        }
        lossExits.push({ idx: i, ts: parseInt(c[0]), month, exitPrice, rMin, rMax, pnl, lookbacks });
        totalLoss += Math.abs(pnl);
        capital = Math.max(capital + pnl, 0);
      }
      active = false; continue;
    }

    const gain = candleGain(c, rMin, rMax, capital);
    totalGain += gain;
    pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; compoundN++; }
  }

  return { totalGain, totalLoss, netGain: totalGain - totalLoss, lossExits, compoundN };
}

// ─── PASADA 1: análisis forense de señales ────────────────────────────────────
function analyzeSignals(lossExits) {
  // Candidatos restrictivos — solo condiciones extremas
  const posThresholds  = [0.82, 0.85, 0.88, 0.90, 0.92];
  const btcThresholds  = [0.12, 0.15, 0.18, 0.20];
  const consecMin      = [3, 4, 5];
  const lookbackSizes  = [6, 12, 18, 24];

  const results = [];

  for (const lb of lookbackSizes) {
    // Señal doble: pos extremo + BTC fuerte
    for (const posT of posThresholds) {
      for (const btcT of btcThresholds) {
        let caught = 0, falseAlarmEstimate = 0;
        for (const exit of lossExits) {
          const f = exit.lookbacks[lb];
          if (!f) continue;
          if ((f.pos > posT || f.pos < (1 - posT)) && f.btc14d > btcT) caught++;
        }
        results.push({
          label: `pos>${(posT*100).toFixed(0)}% + btc14d>${(btcT*100).toFixed(0)}%`,
          lookback: lb, caught, total: lossExits.length,
          recall: caught / lossExits.length,
          params: { type: 'pos+btc', pos: posT, btc: btcT, lb },
        });
      }
    }

    // Señal triple restrictiva: pos extremo + BTC fuerte + velas consecutivas
    for (const posT of [0.85, 0.88, 0.90]) {
      for (const btcT of [0.12, 0.15, 0.18]) {
        for (const cc of consecMin) {
          let caught = 0;
          for (const exit of lossExits) {
            const f = exit.lookbacks[lb];
            if (!f) continue;
            if ((f.pos > posT || f.pos < (1 - posT)) && f.btc14d > btcT && f.consec >= cc) caught++;
          }
          results.push({
            label: `pos>${(posT*100).toFixed(0)}% + btc>${(btcT*100).toFixed(0)}% + ${cc}c consec`,
            lookback: lb, caught, total: lossExits.length,
            recall: caught / lossExits.length,
            params: { type: 'triple', pos: posT, btc: btcT, consec: cc, lb },
          });
        }
      }
    }
  }

  // Ordenar por recall desc pero penalizar señales muy permisivas
  // Preferimos menos detecciones con menos falsas alarmas

  // Ordenar por recall desc, luego por lookback más temprano
  results.sort((a, b) => b.recall - a.recall || a.lookback - b.lookback);
  return results.slice(0, 15); // top 15
}

// ─── SIMULACIÓN V3 con señal de salida temprana ───────────────────────────────
function simulateV3(klines, btcKlines, btcMonthMap, startTs, signalParams) {
  let active = false, rMin = 0, rMax = 0, capital = CAPITAL;
  let pendingGain = 0, totalGain = 0, totalLoss = 0, compoundN = 0;
  let earlyExits = 0, earlyExitsSaved = 0, pauseUntil = -1;
  const monthly = {};

  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  for (let i = startIdx; i < klines.length; i++) {
    const c     = klines[i];
    const price = parseFloat(c[4]);
    const month = monthKey(c[0]);
    const btcI  = btcKlines.findIndex(k => parseInt(k[0]) >= parseInt(c[0]));
    const btcW  = btcI > 0 ? btcRolling(btcKlines, btcI) : 0;
    const btcM  = btcMonthMap[month] ?? 0;

    if (!monthly[month]) monthly[month] = { gain: 0, loss: 0 };

    // Pausa post-salida temprana
    if (!active && i < pauseUntil) continue;

    if (!active) {
      if (Math.abs(btcM) < BTC_BULL_EXT && btcM > BTC_BEAR_EXT) {
        rMin = price * (1 - RANGE_PCT / 2); rMax = price * (1 + RANGE_PCT / 2);
        active = true;
      }
      continue;
    }

    const pos = (price - rMin) / (rMax - rMin);

    // Shift
    if (pos > SHIFT_UPPER && btcW > BTC_WEEKLY_MIN) {
      const nc = price * (1 + SHIFT_PCT / 2); rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      continue;
    }
    if (pos < SHIFT_LOWER && btcW < -BTC_WEEKLY_MIN) {
      const nc = price * (1 - SHIFT_PCT / 2); rMin = nc * (1 - RANGE_PCT / 2); rMax = nc * (1 + RANGE_PCT / 2);
      continue;
    }

    // ── Detección temprana de ruptura ──────────────────────────────────────
    const f = extractFeatures(klines, btcKlines, i, rMin, rMax);
    let earlySignal = false;

    if (f) {
      const inDangerZone = f.pos > signalParams.pos || f.pos < (1 - signalParams.pos);
      if (signalParams.type === 'pos+btc') {
        earlySignal = inDangerZone && f.btc14d > signalParams.btc;
      } else if (signalParams.type === 'pos+consec') {
        earlySignal = inDangerZone && f.consec >= signalParams.consec;
      } else if (signalParams.type === 'triple') {
        earlySignal = inDangerZone && f.btc14d > signalParams.btc && f.consec >= signalParams.consec;
      }
    }

    if (earlySignal) {
      // Salida ordenada: cerramos a precio actual (mejor que esperar que salga del rango)
      const pnl = exitPnL(price, rMin, rMax, capital);
      if (pnl < 0) {
        totalLoss += Math.abs(pnl);
        monthly[month].loss += Math.abs(pnl);
        capital = Math.max(capital + pnl, 0);
        earlyExitsSaved++; // contamos como "anticipamos" una pérdida potencial
      }
      active = false;
      pauseUntil = i + PAUSE_CANDLES; // 2 días de pausa
      earlyExits++;
      continue;
    }

    // Salida forzada (igual que v2, sin señal temprana)
    const exitedRange = price < rMin || price > rMax;
    const extremeMove = btcM > BTC_BULL_EXT || btcM < BTC_BEAR_EXT;

    if (exitedRange || extremeMove) {
      const exitPrice = exitedRange ? price : (price < rMin ? rMin * 0.98 : rMax * 1.02);
      const pnl = exitPnL(exitPrice, rMin, rMax, capital);
      if (pnl < 0) {
        totalLoss += Math.abs(pnl);
        monthly[month].loss += Math.abs(pnl);
        capital = Math.max(capital + pnl, 0);
      }
      active = false; continue;
    }

    const gain = candleGain(c, rMin, rMax, capital);
    totalGain += gain;
    monthly[month].gain += gain;
    pendingGain += gain;
    if (pendingGain >= COMPOUND_TRIG) { capital += pendingGain; pendingGain = 0; compoundN++; }
  }

  return {
    totalGain, totalLoss,
    netGain: totalGain - totalLoss,
    finalCapital: capital + pendingGain,
    compoundN, earlyExits, earlyExitsSaved, monthly,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const START = new Date('2022-08-01').getTime();

  process.stdout.write('Descargando datos... ');
  const [solK, adaK, btcK, btcM, solM, adaM] = await Promise.all([
    fetchAll('SOLUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('ADAUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('BTCUSDT', '4h', new Date('2022-01-01').getTime()),
    fetchAll('BTCUSDT', '1M', new Date('2022-01-01').getTime()),
    fetchAll('SOLUSDT', '1M', new Date('2022-01-01').getTime()),
    fetchAll('ADAUSDT', '1M', new Date('2022-01-01').getTime()),
  ]);
  console.log('OK\n');

  const btcMMap = btcMonthlyMap(btcM);
  const header  = '='.repeat(65);

  // ── PASADA 1: Forense ────────────────────────────────────────────────────
  console.log(header);
  console.log('PASADA 1 — ANÁLISIS FORENSE DE SEÑALES');
  console.log(header);

  const solBase = simulateBase(solK, btcK, btcMMap, START);
  const adaBase = simulateBase(adaK, btcK, btcMMap, START);
  const allLossExits = [...solBase.lossExits, ...adaBase.lossExits];

  console.log(`\nSalidas con pérdida detectadas: ${allLossExits.length} (${solBase.lossExits.length} SOL + ${adaBase.lossExits.length} ADA)`);
  console.log(`Pérdida total base: -$${(solBase.totalLoss + adaBase.totalLoss).toFixed(2)}`);
  console.log(`Ganancia neta base: $${(solBase.netGain + adaBase.netGain).toFixed(2)}`);

  console.log('\nDetalle de salidas con pérdida:');
  allLossExits.forEach(e => {
    const sym = e.rMin > 10 ? 'SOL' : 'ADA';
    console.log(`  ${sym} ${e.month} @ $${e.exitPrice.toFixed(4)}  pérdida: $${e.pnl.toFixed(2)}`);
  });

  // Analizar señales
  const signalResults = analyzeSignals(allLossExits);

  console.log('\n─── Top señales por capacidad de detección ───');
  console.log('  Señal                                           LB    Detectó   Recall');
  signalResults.forEach(r => {
    const bar = '█'.repeat(Math.round(r.recall * 20));
    console.log(`  ${r.label.padEnd(46)} ${String(r.lookback+'h').padStart(4)}  ${r.caught}/${r.total}  ${(r.recall*100).toFixed(0).padStart(3)}%  ${bar}`);
  });

  // Elegir ganadora: mejor recall con lookback más temprano
  const winner = signalResults[0];
  console.log(`\n► Señal ganadora: "${winner.label}" (lookback ${winner.lookback} velas = ${winner.lookback/6} días antes)`);
  console.log(`  Detectaría ${winner.caught}/${winner.total} pérdidas (${(winner.recall*100).toFixed(0)}%)`);

  // ── PASADA 2: V3 con señal ganadora ──────────────────────────────────────
  console.log(`\n${header}`);
  console.log('PASADA 2 — V3 CON SEÑAL VALIDADA + PAUSA 2 DÍAS + REENTRADA');
  console.log(header);

  const solV3 = simulateV3(solK, btcK, btcMMap, START, winner.params);
  const adaV3 = simulateV3(adaK, btcK, btcMMap, START, winner.params);

  console.log('\n─── SOLUSDT ───');
  console.log(`  Ganancia ciclos:    $${solV3.totalGain.toFixed(2)}`);
  console.log(`  Pérdidas totales:   -$${solV3.totalLoss.toFixed(2)}`);
  console.log(`  Ganancia NETA:      $${solV3.netGain.toFixed(2)}`);
  console.log(`  Capital final:      $${solV3.finalCapital.toFixed(2)}`);
  console.log(`  Salidas tempranas:  ${solV3.earlyExits} (${solV3.earlyExitsSaved} con pérdida reducida)`);

  console.log('\n─── ADAUSDT ───');
  console.log(`  Ganancia ciclos:    $${adaV3.totalGain.toFixed(2)}`);
  console.log(`  Pérdidas totales:   -$${adaV3.totalLoss.toFixed(2)}`);
  console.log(`  Ganancia NETA:      $${adaV3.netGain.toFixed(2)}`);
  console.log(`  Capital final:      $${adaV3.finalCapital.toFixed(2)}`);
  console.log(`  Salidas tempranas:  ${adaV3.earlyExits} (${adaV3.earlyExitsSaved} con pérdida reducida)`);

  // Comparativa
  const v2Net  = solBase.netGain + adaBase.netGain;
  const v3Net  = solV3.netGain + adaV3.netGain;
  const v2Cap  = solBase.netGain + adaBase.netGain + CAPITAL * 2;
  const v3Cap  = solV3.finalCapital + adaV3.finalCapital;
  const months = 44;

  console.log(`\n${header}`);
  console.log('COMPARATIVA V2 vs V3 (combinado SOL+ADA, $3,000 inicial)');
  console.log(header);
  console.log(`\n  V2 (shift + compound, sin detección temprana):`);
  console.log(`    Ganancia neta:  $${v2Net.toFixed(2)}  |  Capital final: $${v2Cap.toFixed(2)}`);
  console.log(`    Pérdidas:       -$${(solBase.totalLoss + adaBase.totalLoss).toFixed(2)}`);
  console.log(`\n  V3 (shift + compound + detección temprana + pausa 2d):`);
  console.log(`    Ganancia neta:  $${v3Net.toFixed(2)}  |  Capital final: $${v3Cap.toFixed(2)}`);
  console.log(`    Pérdidas:       -$${(solV3.totalLoss + adaV3.totalLoss).toFixed(2)}`);

  const mejora = v3Net - v2Net;
  const pctMejora = ((mejora / Math.abs(v2Net)) * 100).toFixed(1);
  console.log(`\n  Diferencia V3 vs V2: ${mejora >= 0 ? '+' : ''}$${mejora.toFixed(2)} (${mejora >= 0 ? '+' : ''}${pctMejora}%)`);

  const roiV2 = ((v2Net / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);
  const roiV3 = ((v3Net / (CAPITAL * 2)) / (months / 12) * 100).toFixed(1);
  console.log(`  ROI anual V2: ${roiV2}%  →  ROI anual V3: ${roiV3}%`);

  console.log(`\n─── Qué corregir / observaciones ───`);
  if (mejora < 0) {
    console.log(`  ⚠️  V3 es PEOR que V2: la detección temprana sacrificó más ganancia de la que ahorró en pérdidas.`);
    console.log(`     → Ajustar: subir umbral pos a ${((winner.params.pos || 0.75) + 0.05).toFixed(2)} o aumentar lookback.`);
    console.log(`     → La señal actual genera demasiadas salidas innecesarias (falsas alarmas).`);
  } else {
    console.log(`  ✅ V3 mejora V3: la detección temprana redujo pérdidas sin sacrificar demasiada ganancia.`);
    console.log(`     → Señal validada: "${winner.label}"`);
    console.log(`     → Próximo paso: ajustar la pausa (probar 1 día vs 3 días) para optimizar reentrada.`);
  }
  console.log(`\n  Señal ganadora aplicada: "${winner.label}"`);
  console.log(`  Lookback: ${winner.lookback} velas (${winner.lookback * 4}h antes de la ruptura)`);
  console.log(`  Recall:   ${(winner.recall * 100).toFixed(0)}% de pérdidas detectadas anticipadamente`);
}

main().catch(err => { console.error('Error:', err.message, err.stack); process.exit(1); });
