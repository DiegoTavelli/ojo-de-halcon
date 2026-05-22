'use strict';
// validate-rsi-trend-watcher.cjs
// ¿El RsiTrendWatcher (delta ≥ HARD_DELTA en 15m) hubiera salido ANTES que los pressure bars?
//
// Por cada trade en pressure-data:
//   1. rsiEntry = OPEN.rsi15m  (ya guardado en el JSONL, sin API extra)
//   2. openTs   = smcbb data   (match por fecha+symbol+direction, exacto en segundos)
//   3. Fetch 15m klines cubriendo toda la duración del trade → una sola llamada
//   4. Tick a tick: computar RSI 15m "vigente" (última vela cerrada antes del tick)
//   5. delta = rsiCurrent - rsiEntry  (SHORT: positivo=adverso)
//   6. Comparar:  presssureExitTick vs rsiExitTick → cuál dispara primero
//
// Output:
//   - Tabla trade por trade con resultado
//   - Resumen: ¿cuántas ops se hubieran cerrado antes? ¿qué PnL hubiera sido?
//   - Comparativa: base (pressure solo) vs combinado (pressure + RSI watcher)
//
// Uso: node validate-rsi-trend-watcher.cjs [--symbol=LINKUSDT] [--hard=5] [--soft=3]

const fs    = require('fs');
const path  = require('path');
const https = require('https');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

// ─── Argumentos ──────────────────────────────────────────────────────────────

const args   = Object.fromEntries(
  process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')),
);
const SYMBOL    = args.symbol   ?? 'LINKUSDT';
const HARD_DELTA = parseFloat(args.hard ?? '5');
const SOFT_DELTA = parseFloat(args.soft ?? '3');
const MARGIN          = 200;
const LEVERAGE        = 10;
const TP_PCT          = 0.010;
const SL_PCT          = 0.010;
// Condiciones de salida por presión (mirror de PressureMonitorService actual)
const PRESSURE_SCORE_TH  = parseFloat(args.pressureTh ?? '5');
const PRESSURE_LOSS_ZONE = 0.003; // 0.3% adverse antes de activar presión
// Minutos mínimos antes de evaluar RSI (dar tiempo a que cierre una vela 15m después de entrada)
const RSI_MIN_TICK = parseInt(args.minTick ?? '15');

// ─── Paths ────────────────────────────────────────────────────────────────────

const PRESSURE_DIR = path.join(__dirname, 'pressure-data', SYMBOL);
const SMCBB_DIR    = path.resolve(__dirname, '../../../../../../binance bot/binance-front/public/pilar2');

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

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
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── Fetch 15m klines ─────────────────────────────────────────────────────────
// Retorna array de { openTime, close }

function fetchKlines15m(symbol, startMs, endMs) {
  const limit = Math.ceil((endMs - startMs) / (15 * 60_000)) + 22; // warm-up + trade duration
  const url = `/fapi/v1/klines?symbol=${symbol}&interval=15m&startTime=${startMs}&limit=${Math.min(limit, 50)}`;
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => {
          try {
            const rows = JSON.parse(d);
            resolve(rows.map(r => ({ openTime: r[0], closeTime: r[6], close: parseFloat(r[4]) })));
          } catch(e) { reject(e); }
        });
      }
    ).on('error', reject);
  });
}

// ─── Leer un trade de pressure-data ──────────────────────────────────────────

function readPressureTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map(l => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);

  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;

  const ticks = lines.filter(l => l.t !== undefined && l.price !== undefined);
  if (ticks.length === 0) return null;

  return {
    symbol:     open.symbol ?? SYMBOL,
    direction:  open.direction,
    entryPrice: open.entryPrice,
    rsiEntry:   open.rsi15m ?? null,   // guardado en el OPEN desde el scanner
    ticks,
    outcome:    close.outcome,
    durationMin: close.durationMin ?? ticks.length,
    file:       path.basename(filePath),
  };
}

// ─── Cargar smcbb data → mapa por clave date+direction+entryPrice ─────────────

function loadSmcbbIndex(symbol) {
  const smcbbFile = path.join(SMCBB_DIR, `colibri-smcbb-${symbol}-trades.json`);
  if (!fs.existsSync(smcbbFile)) return new Map();
  const data = JSON.parse(fs.readFileSync(smcbbFile, 'utf8'));
  const map = new Map();
  for (const t of (data.trades ?? [])) {
    const date = new Date(t.entryTime * 1000).toISOString().slice(0, 10);
    const key  = `${date}|${t.direction}|${t.entryPrice}`;
    map.set(key, t.entryTime * 1000); // ms
  }
  return map;
}

// ─── Simular tick a tick con RSI 15m ─────────────────────────────────────────

function simulate(trade, klines15m, rsiEntry) {
  const { ticks, direction, entryPrice } = trade;

  // Precio favorable: para SHORT cae, para LONG sube
  const fav = direction === 'LONG'
    ? p => (p - entryPrice) / entryPrice
    : p => (entryPrice - p) / entryPrice;

  // Para cada tick, encontrar el RSI 15m vigente
  // (última vela 15m cerrada antes del tick)
  // Los ticks tienen precio pero no timestamp absoluto — lo calculamos desde openTs
  // Aquí usamos el índice del kline: la primera kline siempre está antes del trade
  // porque pedimos desde openTs - 22*15m

  let pressureExitTick = null;
  let rsiHardExitTick  = null;
  let rsiSoftFirstTick = null;

  // Construir array de cierres 15m para RSI rolling
  // klines15m[i] = { openTime, closeTime, close }
  // Para el tick t (minutos desde entrada), el timestamp es openTs + t * 60_000
  // La vela 15m vigente es la última con closeTime < tickTs

  // Necesitamos openTs para anclar los ticks — viene del caller
  // Lo inyectamos como trade.openTs
  const openTs = trade.openTs;

  for (let i = 0; i < ticks.length; i++) {
    const tick   = ticks[i];
    const tickTs = openTs + tick.t * 60_000;

    // Velas 15m cerradas ANTES de este tick
    const closed = klines15m.filter(k => k.closeTime < tickTs);
    if (closed.length < 15) {
      // Warm-up insuficiente — no evaluar RSI este tick
      continue;
    }
    const closes = closed.map(k => k.close);
    const rsiNow = calcRSI(closes, 14);
    const delta  = direction === 'SHORT'
      ? rsiNow - rsiEntry   // positivo = RSI sube = adverso SHORT
      : rsiEntry - rsiNow;  // positivo = RSI baja = adverso LONG

    // RSI HARD exit: primero que supera HARD_DELTA (solo después de minTick)
    if (rsiHardExitTick === null && tick.t >= RSI_MIN_TICK && delta >= HARD_DELTA) {
      rsiHardExitTick = { t: tick.t, price: tick.price, delta, rsiNow };
    }
    // RSI SOFT warn: primero que supera SOFT_DELTA (solo después de minTick)
    if (rsiSoftFirstTick === null && tick.t >= RSI_MIN_TICK && delta >= SOFT_DELTA) {
      rsiSoftFirstTick = { t: tick.t, price: tick.price, delta, rsiNow };
    }

    // Pressure exit: reimplementar condición actual (inLossZone + exitScore ≥ threshold)
    // Los JSONL de backtest tienen exitScore real pero wouldExit obsoleto (generado con versión vieja)
    const inLossZone =
      direction === 'SHORT'
        ? tick.price > entryPrice * (1 + PRESSURE_LOSS_ZONE)
        : tick.price < entryPrice * (1 - PRESSURE_LOSS_ZONE);
    const pressureFires = inLossZone && tick.exitScore >= PRESSURE_SCORE_TH;
    if (pressureExitTick === null && pressureFires) {
      pressureExitTick = { t: tick.t, price: tick.price, exitScore: tick.exitScore };
    }

    // Una vez que tenemos ambos podemos parar (ya encontramos los primeros)
    if (pressureExitTick && rsiHardExitTick) break;
  }

  // Determinar salida original (pressure o no salió)
  const lastTick = ticks[ticks.length - 1];
  const origExit = pressureExitTick
    ? { t: pressureExitTick.t, price: pressureExitTick.price, by: 'PRESSURE' }
    : { t: lastTick.t, price: lastTick.price, by: trade.outcome };

  // Salida combinada: el primero en disparar entre pressure y RSI hard
  let combinedExit = origExit;
  if (rsiHardExitTick && (!pressureExitTick || rsiHardExitTick.t < pressureExitTick.t)) {
    combinedExit = { t: rsiHardExitTick.t, price: rsiHardExitTick.price, by: 'RSI_TREND' };
  }

  // PnL en ambos casos (sin fees, sin profit_lock — solo la comparativa del mecanismo)
  const pnlOrig     = fav(origExit.price)     * MARGIN * LEVERAGE;
  const pnlCombined = fav(combinedExit.price) * MARGIN * LEVERAGE;

  return {
    direction,
    entryPrice,
    rsiEntry,
    origExit,
    combinedExit,
    rsiHardExitTick,
    rsiSoftFirstTick,
    pressureExitTick,
    pnlOrig,
    pnlCombined,
    delta: pnlCombined - pnlOrig,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

(async () => {
  if (!fs.existsSync(PRESSURE_DIR)) {
    console.error(`[ERROR] No existe pressure-data para ${SYMBOL}: ${PRESSURE_DIR}`);
    process.exit(1);
  }

  const files = fs.readdirSync(PRESSURE_DIR).filter(f => f.endsWith('.jsonl')).sort();
  if (files.length === 0) {
    console.error(`[ERROR] Sin archivos JSONL en ${PRESSURE_DIR}`);
    process.exit(1);
  }

  // Cargar smcbb index para timestamps exactos
  const smcbbIndex = loadSmcbbIndex(SYMBOL);
  console.log(`[INFO] ${SYMBOL} — ${files.length} trades | smcbb index: ${smcbbIndex.size} trades`);
  console.log(`[INFO] Config: HARD_DELTA=${HARD_DELTA}  SOFT_DELTA=${SOFT_DELTA}  PRESSURE_SCORE_TH=${PRESSURE_SCORE_TH}  RSI_MIN_TICK=${RSI_MIN_TICK}  MARGIN=$${MARGIN}  LEV=${LEVERAGE}x\n`);

  const trades = [];
  for (const file of files) {
    const t = readPressureTrade(path.join(PRESSURE_DIR, file));
    if (!t) continue;

    // Intentar resolver openTs desde smcbb
    const dateMatch = file.match(/^(\d{4}-\d{2}-\d{2})/);
    if (!dateMatch) continue;
    const date = dateMatch[1];

    // Buscar en smcbb por fecha+direction+entryPrice (tolerancia 0.01 en precio)
    let openTs = null;
    for (const [key, ts] of smcbbIndex.entries()) {
      const [kDate, kDir, kPrice] = key.split('|');
      if (kDate === date && kDir === t.direction &&
          Math.abs(parseFloat(kPrice) - t.entryPrice) < 0.02) {
        openTs = ts;
        break;
      }
    }

    // Fallback: usar mediodía UTC del día (peor caso, introduce error de hasta 12h)
    if (!openTs) {
      openTs = new Date(`${date}T12:00:00.000Z`).getTime();
    }

    trades.push({ ...t, openTs, file });
  }

  console.log(`[INFO] ${trades.length} trades válidos. Fetcheando klines 15m...\n`);

  // Filtrar por rsiEntry disponible
  const tradesWithRsi = trades.filter(t => t.rsiEntry !== null);
  const tradesNoRsi   = trades.filter(t => t.rsiEntry === null);
  if (tradesNoRsi.length > 0) {
    console.log(`[WARN] ${tradesNoRsi.length} trades sin rsiEntry en OPEN record — se omiten.\n`);
  }

  // Procesar en lotes de 8 para respetar rate limits
  const BATCH = 8;
  const results = [];
  for (let i = 0; i < tradesWithRsi.length; i += BATCH) {
    const batch = tradesWithRsi.slice(i, i + BATCH);
    const settled = await Promise.allSettled(
      batch.map(async trade => {
        // Fetch 15m klines: desde openTs - 22*15m (warm-up RSI) hasta openTs + duracion + 30m
        const warmup  = 22 * 15 * 60_000;
        const extra   = 30 * 60_000;
        const startMs = trade.openTs - warmup;
        const endMs   = trade.openTs + trade.durationMin * 60_000 + extra;
        const klines  = await fetchKlines15m(SYMBOL, startMs, endMs);
        return simulate(trade, klines, trade.rsiEntry);
      })
    );
    for (const r of settled) {
      if (r.status === 'fulfilled') results.push(r.value);
      else console.error('[ERR batch]', r.reason?.message);
    }
    process.stdout.write(`\r  Procesados ${Math.min(i + BATCH, tradesWithRsi.length)}/${tradesWithRsi.length}...`);
    if (i + BATCH < tradesWithRsi.length) await new Promise(r => setTimeout(r, 200));
  }
  console.log(`\n[INFO] ${results.length} trades simulados.\n`);

  if (results.length === 0) {
    console.log('[ERROR] Sin resultados — verificar datos.');
    return;
  }

  // ─── Resumen global ─────────────────────────────────────────────────────────

  const totOrig     = results.reduce((s, r) => s + r.pnlOrig,     0);
  const totCombined = results.reduce((s, r) => s + r.pnlCombined, 0);
  const totDelta    = totCombined - totOrig;

  const rsiExits       = results.filter(r => r.combinedExit.by === 'RSI_TREND');
  const rsiBeforePress = results.filter(r =>
    r.rsiHardExitTick && r.pressureExitTick &&
    r.rsiHardExitTick.t < r.pressureExitTick.t
  );
  const rsiOnlyFired   = results.filter(r => r.rsiHardExitTick && !r.pressureExitTick);
  const neitherFired   = results.filter(r => !r.rsiHardExitTick && !r.pressureExitTick);

  console.log('══════════════════════════════════════════════════════════════════');
  console.log(` RSI TREND WATCHER BACKTEST — ${SYMBOL}  (HARD_DELTA=${HARD_DELTA}  SOFT_DELTA=${SOFT_DELTA})`);
  console.log('══════════════════════════════════════════════════════════════════');
  console.log(` Trades simulados:      ${results.length}`);
  console.log(` PnL BASE (solo pressure bars):   $${totOrig.toFixed(2)}`);
  console.log(` PnL COMBINED (pressure + RSI):   $${totCombined.toFixed(2)}   (Δ ${totDelta >= 0 ? '+' : ''}$${totDelta.toFixed(2)})`);
  console.log('');
  console.log(` RSI hard exit disparó:           ${results.filter(r => r.rsiHardExitTick).length}/${results.length} trades`);
  console.log(` RSI disparó ANTES que pressure:  ${rsiBeforePress.length} trades (combinado usa RSI: ${rsiExits.length})`);
  console.log(` RSI disparó, pressure no:        ${rsiOnlyFired.length} trades  (pressure nunca hubiera salido)`);
  console.log(` Ninguno disparó (TP o final):    ${neitherFired.length} trades`);
  console.log('══════════════════════════════════════════════════════════════════\n');

  // ─── Detalle por trade ──────────────────────────────────────────────────────

  console.log(' Trade'.padEnd(50) + '  Dir    origExit          combined          Δ PnL');
  console.log('─'.repeat(105));

  for (let i = 0; i < results.length; i++) {
    const r  = results[i];
    const tr = tradesWithRsi[i];
    const tag = r.combinedExit.by === 'RSI_TREND' ? ' ← RSI' : '';
    const dColor = r.delta > 0 ? '+' : '';
    console.log(
      ` ${tr.file.padEnd(48)}  ${r.direction.padEnd(5)}` +
      `  t=${String(r.origExit.t).padStart(2)} ${r.origExit.by.padEnd(12)} p=${r.origExit.price.toFixed(4)}` +
      `  →  t=${String(r.combinedExit.t).padStart(2)} ${r.combinedExit.by.padEnd(12)} p=${r.combinedExit.price.toFixed(4)}` +
      `  ${dColor}$${r.delta.toFixed(2)}${tag}`
    );
    if (r.rsiHardExitTick) {
      console.log(
        `   ${' '.repeat(50)} RSI entry=${r.rsiEntry.toFixed(1)} → t=${r.rsiHardExitTick.t} RSI=${r.rsiHardExitTick.rsiNow.toFixed(1)} delta=${r.rsiHardExitTick.delta.toFixed(1)}`
      );
    }
  }

  // ─── Distribución de deltas ─────────────────────────────────────────────────

  console.log('\n── Distribución de RSI delta en trades donde RSI disparó ──');
  const fired = results.filter(r => r.rsiHardExitTick);
  const neg   = fired.filter(r => r.delta < 0);
  const zero  = fired.filter(r => r.delta === 0);
  const pos   = fired.filter(r => r.delta > 0);
  console.log(` RSI disparó antes → delta > 0 (ahorra PnL): ${pos.length} trades   total = +$${pos.reduce((s,r)=>s+r.delta,0).toFixed(2)}`);
  console.log(` RSI disparó después → delta < 0 (peor salida): ${neg.length} trades   total = $${neg.reduce((s,r)=>s+r.delta,0).toFixed(2)}`);
  console.log(` RSI y pressure al mismo tick: ${zero.length} trades`);

  // ─── ¿Cuántos TP trades hubiera cortado el RSI? (falsos positivos) ──────────

  const tpTrades = results.filter(r => r.origExit.by === 'TP_HIT' || r.outcome === 'TP_HIT');
  const tpCutByRsi = tpTrades.filter(r =>
    r.rsiHardExitTick && r.rsiHardExitTick.t < (r.pressureExitTick?.t ?? Infinity)
  );
  console.log(`\n── Falsos positivos (RSI corta antes del TP ganador) ──`);
  console.log(` Trades que hubieran llegado a TP: ${tpTrades.length}`);
  console.log(` De esos, RSI los hubiera cortado antes: ${tpCutByRsi.length}`);
  if (tpCutByRsi.length > 0) {
    const fpDelta = tpCutByRsi.reduce((s, r) => s + r.delta, 0);
    console.log(` PnL perdido por falsos positivos: $${fpDelta.toFixed(2)}`);
  }

  // ─── Veredicto ───────────────────────────────────────────────────────────────

  console.log('\n── Veredicto ──');
  if (totDelta > 5) {
    console.log(` ✅ RSI TrendWatcher MEJORA el resultado: +$${totDelta.toFixed(2)}`);
    console.log(`    El módulo ya está activo en producción — los datos validan la lógica.`);
  } else if (totDelta > -10) {
    console.log(` ⚠️  RSI TrendWatcher es NEUTRO en backtest: ${totDelta >= 0 ? '+' : ''}$${totDelta.toFixed(2)}`);
    console.log(`    Seguir recolectando datos en live-ops antes de calibrar umbrales.`);
  } else {
    console.log(` ❌ RSI TrendWatcher EMPEORA el resultado: $${totDelta.toFixed(2)}`);
    console.log(`    Considerar subir HARD_DELTA o desactivar. Probar con --hard=7`);
  }
  console.log('');
})();
