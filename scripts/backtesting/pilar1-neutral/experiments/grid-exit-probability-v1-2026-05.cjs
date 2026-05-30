'use strict';
/**
 * grid-exit-probability-v1-2026-05.cjs
 *
 * Pregunta central:
 *   Dado que el precio salió del rango del grid, ¿con qué probabilidad
 *   vuelve al rango en N velas 4h — y qué señales activas en ese momento
 *   predicen que NO va a volver?
 *
 * Metodología:
 *   1. Detectar períodos laterales (ER < 0.35 por ≥5 velas) → ahí se activaría un grid
 *   2. Fijar rango ±RANGE_PCT alrededor del precio de entrada
 *   3. Detectar exit event (precio cruza el borde)
 *   4. Al exit: registrar estado de señales (RSI 4h, SMC bias, distancia, velas fuera)
 *   5. Track: ¿volvió al rango en N velas 4h?
 *   6. Segmentar y reportar probabilidades
 *
 * Uso:
 *   node grid-exit-probability-v1-2026-05.cjs --symbol=SOLUSDT --days=730
 *   node grid-exit-probability-v1-2026-05.cjs --symbol=ADAUSDT --days=730 --range-pct=0.40
 *   node grid-exit-probability-v1-2026-05.cjs --symbol=SOLUSDT --days=730 --export
 *
 * Output:
 *   Tabla de probabilidad de retorno por combinación de señales
 *   → valida si CHoCH + RSI predicen "no retorno" con ≥20pp de diferencia vs baseline
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; })
);

const SYMBOL    = (args.symbol    || 'SOLUSDT').toUpperCase();
const DAYS      = parseInt(args.days      || 730);
const RANGE_PCT = parseFloat(args['range-pct'] || 0.20);  // ±10% cada lado → rango total 20% (default realista)
const RETURN_WINDOW = parseInt(args['return-window'] || 48); // velas 4h para considerar retorno (48 = 8 días)
const EXPORT    = 'export' in args;
const END_TS    = Date.now();
const START_TS  = END_TS - DAYS * 86_400_000;

// Params de detección de zona lateral (cuándo colocaría un grid un trader)
const LATERAL_ER_MAX  = 0.35;  // Kaufman ER < 0.35 = mercado lateral
const LATERAL_MIN_LEN = 5;     // mínimo 5 velas 4h laterales para abrir un grid
const GRID_COOLDOWN   = 60;    // velas 4h de cooldown entre grids (10 días)

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = [];
  let from = startTime;
  while (from < END_TS) {
    const batch = await fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${from}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 200));
  }
  return all;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d,  0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// Kaufman Efficiency Ratio — mide si el mercado está en tendencia o lateral
// ER → 1: tendencia limpia | ER → 0: ruido/lateral
function calcER(closes, period = 10) {
  if (closes.length < period + 1) return 0;
  const slice    = closes.slice(-period - 1);
  const netMove  = Math.abs(slice[slice.length - 1] - slice[0]);
  const totalPath = slice.reduce((sum, c, i) => i === 0 ? sum : sum + Math.abs(c - slice[i - 1]), 0);
  return totalPath > 0 ? netMove / totalPath : 0;
}

// SMC swing bias — misma lógica que colibri-scanner.cjs
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.h);
  const lows  = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > Math.max(...highs.slice(0, -1))) return 0;
  if (candles[i].l < Math.min(...lows.slice(0, -1)))  return 1;
  return -1;
}

function smcBias(candles, size = 5) {
  const pivots = []; let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const leg = smcLeg(candles, i, size);
    if (leg === -1 || leg === prevLeg) continue;
    const type  = leg === 0 ? 'high' : 'low';
    const val   = type === 'high' ? candles[i].h : candles[i].l;
    const last  = [...pivots].reverse().find(p => p.type === type);
    let label;
    if (last) label = type === 'high'
      ? (val > last.level ? 'HH' : 'LH')
      : (val < last.level ? 'LL' : 'HL');
    pivots.push({ level: val, type, label, idx: i });
    prevLeg = leg;
  }
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-6);
  let b = 0, r = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') b++;
    if (p.label === 'LL' || p.label === 'LH') r++;
  }
  if (b > r) return 'BULLISH';
  if (r > b) return 'BEARISH';
  const last = [...pivots].reverse().find(p => p.label);
  return (last?.label === 'HH' || last?.label === 'HL') ? 'BULLISH' : 'BEARISH';
}

// Detecta CHoCH: compara SMC bias actual vs N velas antes sobre ventana local de 60 candles
// Recibe el slice ya recortado — i debe ser el último índice válido del slice
function detectChoch(candles, windowSize = 4) {
  if (candles.length < windowSize + 10) return false;
  const cur  = smcBias(candles);
  const prev = smcBias(candles.slice(0, candles.length - windowSize));
  return cur !== prev && prev !== 'NEUTRAL' && cur !== 'NEUTRAL';
}

// ─── Helpers de reporte ───────────────────────────────────────────────────────
function pct(n, total) {
  return total === 0 ? '  —  ' : `${((n / total) * 100).toFixed(1)}%`;
}

function segReport(label, events, returnWindowCandles) {
  const n = events.length;
  if (n === 0) return `  ${label.padEnd(38)} n=  0   —`;
  const returned = [4, 8, 12, 24, returnWindowCandles].map(w =>
    events.filter(e => e.returnedIn !== null && e.returnedIn <= w).length
  );
  return (
    `  ${label.padEnd(38)} n=${String(n).padStart(3)}` +
    `  4h:${pct(returned[0], n).padStart(6)}` +
    `  8h:${pct(returned[1], n).padStart(6)}` +
    `  2d:${pct(returned[2], n).padStart(6)}` +
    `  4d:${pct(returned[3], n).padStart(6)}` +
    `  ${returnWindowCandles/6}d:${pct(returned[4], n).padStart(6)}`
  );
}

// ─── Simulación ───────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(`\nDescargando ${SYMBOL} 4h (${DAYS} días)...\n`);
  const raw = await fetchAll(SYMBOL, '4h', START_TS);
  process.stdout.write(`  ${raw.length} velas OK\n\n`);

  // Parsear
  const candles = raw.map(k => ({
    ts: parseInt(k[0]),
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
  }));

  const closes = candles.map(c => c.c);

  // ─── Detectar exit events ────────────────────────────────────────────────
  const exitEvents = [];
  let lastGridEnd  = 0;  // cooldown

  for (let i = LATERAL_MIN_LEN + 14; i < candles.length - RETURN_WINDOW - 1; i++) {
    // Cooldown entre grids
    if (i < lastGridEnd + GRID_COOLDOWN) continue;

    // ¿Las últimas LATERAL_MIN_LEN velas son laterales? (ER bajo)
    const recentCloses = closes.slice(i - LATERAL_MIN_LEN, i + 1);
    const er = calcER(recentCloses, LATERAL_MIN_LEN);
    if (er > LATERAL_ER_MAX) continue;

    // Grid activado — precio de referencia = cierre de la vela de entrada
    const entryPrice = candles[i].c;
    const rMin = entryPrice * (1 - RANGE_PCT / 2);
    const rMax = entryPrice * (1 + RANGE_PCT / 2);

    // Buscar exit event (precio cierra fuera del rango)
    let exitIdx = null;
    for (let j = i + 1; j < Math.min(i + 180, candles.length); j++) {  // buscar en 180 velas max (30 días)
      if (candles[j].c < rMin || candles[j].c > rMax) {
        exitIdx = j;
        break;
      }
    }

    if (exitIdx === null) {
      // Precio se quedó en el rango todo el período → grid exitoso, no es exit event
      lastGridEnd = i + 180;
      continue;
    }

    // ─── Estado de señales al momento del exit ────────────────────────────
    const exitPrice   = candles[exitIdx].c;
    const exitDir     = exitPrice < rMin ? 'DOWN' : 'UP';
    const distancePct = exitDir === 'DOWN'
      ? (rMin - exitPrice) / rMin * 100
      : (exitPrice - rMax) / rMax * 100;

    // RSI 4h con ventana de 28 velas (dos períodos) al exit
    const rsiWindow  = closes.slice(Math.max(0, exitIdx - 28), exitIdx + 1);
    const rsi4h      = calcRSI(rsiWindow, 14);

    // SMC bias al exit — ventana de 60 velas
    const smcWindow  = candles.slice(Math.max(0, exitIdx - 60), exitIdx + 1);
    const smc        = smcBias(smcWindow);

    // CHoCH: ¿cambió el SMC bias en las últimas 4 velas? (ventana local, índice correcto)
    const choch      = detectChoch(smcWindow, 4);

    // RSI tendencial: el RSI estaba cayendo/subiendo ANTES del exit (no el valor al exit)
    // Comparar RSI 8 velas antes del exit con RSI 4 velas antes del exit
    // → si ya venía moviéndose en la dirección del exit = tendencia pre-exit real
    const rsi8prev  = calcRSI(closes.slice(Math.max(0, exitIdx - 36), exitIdx - 7), 14);
    const rsi4prev  = calcRSI(closes.slice(Math.max(0, exitIdx - 32), exitIdx - 3), 14);
    const rsiTrend  = exitDir === 'DOWN'
      ? (rsi8prev > rsi4prev + 3 && rsi4prev < 50)   // RSI cayó ≥3pts en las 4v antes del exit
      : (rsi8prev < rsi4prev - 3 && rsi4prev > 50);  // RSI subió ≥3pts en las 4v antes del exit

    // Velas fuera del rango al momento del exit (siempre 1 en el primer exit)
    const velasFuera = 1;

    // ─── Track retorno ────────────────────────────────────────────────────
    let returnedIn = null;
    for (let k = exitIdx + 1; k <= exitIdx + RETURN_WINDOW && k < candles.length; k++) {
      const p = candles[k].c;
      if (p >= rMin && p <= rMax) {
        returnedIn = k - exitIdx;
        break;
      }
    }

    exitEvents.push({
      ts: candles[exitIdx].ts,
      symbol: SYMBOL,
      exitDir,
      entryPrice,
      exitPrice,
      rMin, rMax,
      distancePct: parseFloat(distancePct.toFixed(2)),
      rsi4h:       parseFloat(rsi4h.toFixed(1)),
      smc,
      choch,
      rsiTrend,
      velasFuera,
      returnedIn,
    });

    lastGridEnd = exitIdx;  // evitar solapamiento
    i = exitIdx;            // continuar desde el exit
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────
  const RW = RETURN_WINDOW;
  const bar = '═'.repeat(90);

  process.stdout.write(`\n${bar}\n`);
  process.stdout.write(` GRID EXIT PROBABILITY | ${SYMBOL} | ${DAYS}d | range=±${(RANGE_PCT/2*100).toFixed(0)}% | retorno_window=${RW} velas 4h (${RW/6}d)\n`);
  process.stdout.write(`${bar}\n\n`);

  process.stdout.write(` EVENTOS TOTALES DE EXIT: ${exitEvents.length}\n`);
  process.stdout.write(` DOWN: ${exitEvents.filter(e => e.exitDir === 'DOWN').length} | UP: ${exitEvents.filter(e => e.exitDir === 'UP').length}\n\n`);

  process.stdout.write(` Columnas: n | retorno en 1v4h | 2v4h | 3v4h | 1 día | ${RW/6}d\n`);
  process.stdout.write(` ${'─'.repeat(88)}\n`);

  // Baseline
  process.stdout.write(`\n ALL EVENTS (baseline)\n`);
  process.stdout.write(segReport('Sin filtro', exitEvents, RW) + '\n');
  process.stdout.write(segReport('  EXIT DOWN', exitEvents.filter(e => e.exitDir === 'DOWN'), RW) + '\n');
  process.stdout.write(segReport('  EXIT UP',   exitEvents.filter(e => e.exitDir === 'UP'),   RW) + '\n');

  // Por señales
  process.stdout.write(`\n POR SEÑALES ACTIVAS AL EXIT\n`);
  process.stdout.write(segReport('Sin señales (base)', exitEvents.filter(e => !e.choch && !e.rsiTrend), RW) + '\n');
  process.stdout.write(segReport('Solo RSI tendencial', exitEvents.filter(e => !e.choch && e.rsiTrend), RW) + '\n');
  process.stdout.write(segReport('Solo CHoCH', exitEvents.filter(e => e.choch && !e.rsiTrend), RW) + '\n');
  process.stdout.write(segReport('CHoCH + RSI tendencial ← SEÑAL', exitEvents.filter(e => e.choch && e.rsiTrend), RW) + '\n');

  // Por SMC bias
  process.stdout.write(`\n POR SMC BIAS AL EXIT\n`);
  process.stdout.write(segReport('SMC BULLISH (grid bajó)', exitEvents.filter(e => e.exitDir === 'DOWN' && e.smc === 'BULLISH'), RW) + '\n');
  process.stdout.write(segReport('SMC BEARISH (grid bajó)', exitEvents.filter(e => e.exitDir === 'DOWN' && e.smc === 'BEARISH'), RW) + '\n');
  process.stdout.write(segReport('SMC BULLISH (grid subió)', exitEvents.filter(e => e.exitDir === 'UP' && e.smc === 'BULLISH'), RW) + '\n');
  process.stdout.write(segReport('SMC BEARISH (grid subió)', exitEvents.filter(e => e.exitDir === 'UP' && e.smc === 'BEARISH'), RW) + '\n');

  // Por distancia
  process.stdout.write(`\n POR DISTANCIA AL EXIT\n`);
  process.stdout.write(segReport('Dist 0-2%', exitEvents.filter(e => e.distancePct < 2), RW) + '\n');
  process.stdout.write(segReport('Dist 2-5%', exitEvents.filter(e => e.distancePct >= 2 && e.distancePct < 5), RW) + '\n');
  process.stdout.write(segReport('Dist 5-10%', exitEvents.filter(e => e.distancePct >= 5 && e.distancePct < 10), RW) + '\n');
  process.stdout.write(segReport('Dist >10%', exitEvents.filter(e => e.distancePct >= 10), RW) + '\n');

  // Por RSI nivel
  process.stdout.write(`\n POR RSI 4H AL EXIT (DOWN solamente)\n`);
  const down = exitEvents.filter(e => e.exitDir === 'DOWN');
  process.stdout.write(segReport('RSI 4h > 50 (EXIT DOWN)',  down.filter(e => e.rsi4h > 50), RW) + '\n');
  process.stdout.write(segReport('RSI 4h 40-50',             down.filter(e => e.rsi4h >= 40 && e.rsi4h <= 50), RW) + '\n');
  process.stdout.write(segReport('RSI 4h 30-40',             down.filter(e => e.rsi4h >= 30 && e.rsi4h < 40), RW) + '\n');
  process.stdout.write(segReport('RSI 4h < 30 (oversold)',   down.filter(e => e.rsi4h < 30), RW) + '\n');

  // Combinación máxima
  process.stdout.write(`\n SEÑAL COMBINADA MÁXIMA\n`);
  const signalStrong = exitEvents.filter(e => e.choch && e.rsiTrend && e.distancePct > 3);
  const signalBase   = exitEvents.filter(e => !e.choch && !e.rsiTrend);
  process.stdout.write(segReport('CHoCH + RSI + dist>3% ← FUERTE', signalStrong, RW) + '\n');
  process.stdout.write(segReport('Sin señales (control)', signalBase, RW) + '\n');

  const diffPct = signalBase.length && signalStrong.length
    ? (
        (signalBase.filter(e => e.returnedIn !== null && e.returnedIn <= RW).length / signalBase.length) -
        (signalStrong.filter(e => e.returnedIn !== null && e.returnedIn <= RW).length / signalStrong.length)
      ) * 100
    : null;

  process.stdout.write(`\n`);
  if (diffPct !== null) {
    const verdict = Math.abs(diffPct) >= 20
      ? `✅ SEÑAL VÁLIDA — diferencia ${diffPct.toFixed(1)}pp ≥ 20pp → mecanismo justificado`
      : `⚠️  SEÑAL DÉBIL  — diferencia ${diffPct.toFixed(1)}pp < 20pp → revisar triggers`;
    process.stdout.write(` ${verdict}\n`);
  }

  process.stdout.write(`\n${bar}\n`);

  // Export
  if (EXPORT) {
    const outDir  = path.resolve(__dirname, '../../../../../binance-front/public/pilar1');
    const outFile = path.join(outDir, `grid-exit-prob-${SYMBOL}.json`);
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ symbol: SYMBOL, rangePct: RANGE_PCT, returnWindow: RW, events: exitEvents }, null, 2));
    process.stdout.write(`\n✅ Exportado: ${outFile}\n`);
  }
}

run().catch(err => { process.stderr.write(`ERROR: ${err.message}\n`); process.exit(1); });
