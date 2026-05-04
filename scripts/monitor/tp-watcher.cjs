'use strict';
/**
 * tp-watcher.cjs v3 — TP Guard + TS Cascade autónomo
 *
 * DISEÑO CENTRAL:
 *   Los niveles de TS se calculan automáticamente desde entry y TP.
 *   No hay precios manuales — el watcher sabe dónde está el TP y divide el camino en zonas.
 *
 *   Distancia total = |entry - TP|
 *   Zona 40% → ALERT:TP_ZONE (Claude coloca TS1, relanza en Modo 2)
 *   Zona 65% → TS2 autónomo (callback más ajustado)
 *   Zona 85% → TS3 autónomo (callback muy ajustado)
 *
 * MODOS:
 *
 *   Modo 1 — TP Guard (sin --ts1-callback):
 *     Monitorea precio vs TP. Al entrar en zona 40% → ALERT:TP_ZONE.
 *     Claude responde: cancela TP fijo, coloca TS1, relanza en Modo 2.
 *
 *   Modo 2 — Cascade autónomo (con --ts1-callback=N):
 *     Asume TS1 activo. Al llegar a zona 65% → cancela TS existente, coloca TS2.
 *     Al llegar a zona 85% → cancela TS existente, coloca TS3.
 *     100% autónomo overnight — no necesita a Claude despierto.
 *
 *   AMBOS MODOS:
 *     SL a BE: cuando PnL ≥ 8% → cancela SL actual, coloca SL en entry (requiere --sl-algo-id)
 *     Funding auto-close: si funding < --min-funding → cierra MARKET (requiere --qty)
 *     POSITION_CLOSED: detecta cierre vía capital-state.json en cada tick
 *
 * PARÁMETROS:
 *   Requeridos:      --symbol --entry --side --tp
 *   Modo 2:          --ts1-callback=N  (activa cascade)
 *   Para autonomía:  --qty=N           (necesario para órdenes autónomas)
 *   Opcionales:      --sl-algo-id=X    (activa módulo SL→BE)
 *                    --min-funding=0.01 (activa cierre por funding)
 *                    --interval=1       (minutos entre ticks, default 1)
 *                    --mode=once        (un solo tick — para testing)
 *
 * CALLBACKS AUTOMÁTICOS:
 *   TS1: suggestCallback(rsi_1h)         [6-12%] — Claude lo elige al colocar TS1
 *   TS2: max(3, floor(ts1_callback×0.67)) [ej: 6%→4%, 10%→6%]
 *   TS3: 2%                              [muy ajustado, cerca del TP]
 *
 * SALIDAS stdout:
 *   [TICK]                          → chequeo normal
 *   ALERT:TP_ZONE                   → (Modo 1) zona del TP — Claude: swap TP→TS1, relanzo Modo 2
 *   ALERT:TP_HIT                    → precio cruzó el TP (backup)
 *   ALERT:TS_CASCADE:STEP2:EXECUTED → TS2 colocado automáticamente
 *   ALERT:TS_CASCADE:STEP3:EXECUTED → TS3 colocado automáticamente
 *   ALERT:TS_CASCADE:STEP2:ERROR    → fallo al colocar TS2 (acción manual requerida)
 *   ALERT:TS_CASCADE:STEP3:ERROR    → fallo al colocar TS3
 *   ALERT:SL_MOVED_TO_BE            → SL movido al precio de entrada
 *   ALERT:FUNDING_CLOSE             → posición cerrada por funding bajo
 *   ALERT:POSITION_CLOSED           → posición ya no existe en capital-state
 *
 * Ejemplo Modo 1:
 *   node tp-watcher.cjs --symbol=XNYUSDT --entry=0.007712 --tp=0.0072 --side=SHORT \
 *     --qty=95584 --sl-algo-id=3000001422360740 --min-funding=0.01
 *
 * Ejemplo Modo 2 (relanzado por Claude tras colocar TS1):
 *   node tp-watcher.cjs --symbol=XNYUSDT --entry=0.007712 --tp=0.0072 --side=SHORT \
 *     --ts1-callback=6 --qty=95584 --sl-algo-id=3000001422360740 --min-funding=0.01
 */

const https  = require('https');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── CLI ─────────────────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL       = argv.symbol;
const ENTRY        = parseFloat(argv.entry);
const TP           = parseFloat(argv.tp || 0);
const SIDE         = (argv.side || 'SHORT').toUpperCase();
const QTY          = parseFloat(argv.qty || 0);
const ALGO_ID      = argv['algo-id'] ?? null;       // algoId del TP fijo (Modo 1)
const SL_ALGO_ID   = argv['sl-algo-id'] ?? null;    // algoId del SL (para módulo BE)
const TS1_CALLBACK = parseFloat(argv['ts1-callback'] || 0);
const MIN_FUNDING  = parseFloat(argv['min-funding'] || 0);
const INTERVAL     = parseInt(argv.interval || 1);
const RUN_ONCE     = argv.mode === 'once';

let CASCADE_MODE     = TS1_CALLBACK > 0;
let TS1_CALLBACK_ACT = TS1_CALLBACK; // se sobreescribe cuando el watcher coloca TS1 autónomamente

// ─── Validaciones ─────────────────────────────────────────────────────────────
if (!SYMBOL || isNaN(ENTRY)) {
  process.stdout.write('[FATAL] Requerido: --symbol --entry\n');
  process.exit(1);
}
if (isNaN(TP) || TP === 0) {
  process.stdout.write('[FATAL] Requerido: --tp (necesario para calcular milestones)\n');
  process.exit(1);
}
if (SIDE !== 'SHORT' && SIDE !== 'LONG') {
  process.stdout.write('[FATAL] --side debe ser SHORT o LONG\n');
  process.exit(1);
}
if (CASCADE_MODE && QTY === 0) {
  process.stdout.write('[WARN] --qty no definido — cascade autónomo deshabilitado (solo alertas)\n');
}

// ─── Milestones dinámicos (calculados desde entry y TP) ───────────────────────
// SHORT: precio baja = ganancia. Milestones son precios por debajo del entry.
// LONG:  precio sube = ganancia. Milestones son precios por encima del entry.
const DIST_TOTAL = Math.abs(ENTRY - TP); // distancia total entry→TP en precio

function milestone(pct) {
  return SIDE === 'SHORT'
    ? ENTRY - DIST_TOTAL * pct
    : ENTRY + DIST_TOTAL * pct;
}

const M_ALERT = milestone(0.40); // 40% del camino → ALERT:TP_ZONE (Modo 1)
const M_TS2   = milestone(0.65); // 65% del camino → colocar TS2 (Modo 2)
const M_TS3   = milestone(0.85); // 85% del camino → colocar TS3 (Modo 2)

// Callbacks de cascade:
let TS2_CALLBACK = Math.max(3, Math.floor(TS1_CALLBACK_ACT * 0.67)); // recalculado cuando TS1 se coloca
const TS3_CALLBACK = 2;

// ─── Capital state ────────────────────────────────────────────────────────────
const CAPITAL_STATE_PATH = path.resolve(__dirname, '../motor/data/capital-state.json');

function isPositionOpen() {
  try {
    const state = JSON.parse(fs.readFileSync(CAPITAL_STATE_PATH, 'utf-8'));
    return state.operations.some(op => op.symbol === SYMBOL);
  } catch {
    return true; // fail-safe: si no puede leer, asumir abierta
  }
}

// ─── Estado interno ───────────────────────────────────────────────────────────
let tpZoneAlertSent = false;
let step2Sent       = false;
let step3Sent       = false;
let beSent          = false;

// ─── API — HTTP ───────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      {
        hostname: 'fapi.binance.com',
        path: urlPath,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      }
    ).on('error', reject);
  });
}

function sign(query) {
  return crypto.createHmac('sha256', process.env.BINANCE_API_SECRET || '')
    .update(query).digest('hex');
}

function fetchSignedJSON(urlPath, params = {}) {
  const ts    = Date.now();
  const query = new URLSearchParams({ ...params, timestamp: ts }).toString();
  const sig   = sign(query);
  return fetchJSON(`${urlPath}?${query}&signature=${sig}`);
}

function postSigned(path_, params = {}) {
  return new Promise((resolve, reject) => {
    const ts    = Date.now();
    const query = new URLSearchParams({ ...params, timestamp: ts }).toString();
    const sig   = sign(query);
    const body  = `${query}&signature=${sig}`;
    const req   = https.request(
      {
        hostname: 'fapi.binance.com',
        path: path_,
        method: 'POST',
        headers: {
          'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function deleteSigned(path_, params = {}) {
  return new Promise((resolve, reject) => {
    const ts    = Date.now();
    const query = new URLSearchParams({ ...params, timestamp: ts }).toString();
    const sig   = sign(query);
    const req   = https.request(
      {
        hostname: 'fapi.binance.com',
        path: `${path_}?${query}&signature=${sig}`,
        method: 'DELETE',
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

// ─── API — operaciones ────────────────────────────────────────────────────────

// Cancela TODAS las órdenes TRAILING_STOP_MARKET abiertas para el símbolo.
// Así no hace falta pasar --ts1-algo-id — el watcher las encuentra solo.
async function cancelAllTrailingStops() {
  const data   = await fetchSignedJSON('/fapi/v1/openAlgoOrders', { symbol: SYMBOL });
  const orders = Array.isArray(data) ? data : [];
  const tsOrders = orders.filter(o => o.orderType === 'TRAILING_STOP_MARKET');
  for (const o of tsOrders) {
    await deleteSigned('/fapi/v1/algoOrder', { symbol: SYMBOL, algoId: o.algoId });
  }
  return tsOrders.length;
}

// Coloca un Trailing Stop. Lanza error si Binance no devuelve algoId válido.
// Así el caller (catch) puede reintentar — nunca falla silenciosamente.
async function placeTrailingStop(callbackRate, activationPrice) {
  const r = await postSigned('/fapi/v1/algoOrder', {
    symbol:          SYMBOL,
    side:            SIDE === 'SHORT' ? 'BUY' : 'SELL',
    positionSide:    SIDE,
    orderType:       'TRAILING_STOP_MARKET',
    quantity:        QTY,
    callbackRate:    callbackRate.toFixed(1),
    activationPrice: activationPrice.toFixed(8),
  });
  if (!r.algoId) {
    throw new Error(`Binance TS sin algoId — respuesta: ${JSON.stringify(r)}`);
  }
  return r;
}

// Cancela el SL actual y coloca uno nuevo en el precio de entrada (Break Even).
async function moveSLtoBreakEven() {
  if (SL_ALGO_ID) {
    await deleteSigned('/fapi/v1/algoOrder', { symbol: SYMBOL, algoId: SL_ALGO_ID })
      .catch(e => process.stdout.write(`[BE_WARN] No pudo cancelar SL ${SL_ALGO_ID}: ${e.message}\n`));
  }
  return postSigned('/fapi/v1/algoOrder', {
    symbol:       SYMBOL,
    side:         SIDE === 'SHORT' ? 'BUY' : 'SELL',
    positionSide: SIDE,
    orderType:    'STOP_MARKET',
    closePosition: 'true',
    triggerPrice:  ENTRY.toFixed(8),
  });
}

// Cierra la posición con MARKET.
function closeMarket() {
  return postSigned('/fapi/v1/order', {
    symbol:       SYMBOL,
    side:         SIDE === 'SHORT' ? 'BUY' : 'SELL',
    positionSide: SIDE,
    type:         'MARKET',
    quantity:     QTY,
  });
}

// ─── Datos de mercado ─────────────────────────────────────────────────────────
async function get15mKlines(limit = 25) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=15m&limit=${limit}`);
}
async function get1hKlines(limit = 22) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=1h&limit=${limit}`);
}
async function getFunding() {
  try {
    const d = await fetchJSON(`/fapi/v1/premiumIndex?symbol=${SYMBOL}`);
    return d.lastFundingRate ? parseFloat(d.lastFundingRate) * 100 : null;
  } catch { return null; }
}
async function getAlgoTrigger() {
  try {
    const data   = await fetchSignedJSON('/fapi/v1/openAlgoOrders', { symbol: SYMBOL });
    const orders = Array.isArray(data) ? data : [];
    const ts     = orders.find(o => o.orderType === 'TRAILING_STOP_MARKET');
    return ts ? parseFloat(ts.triggerPrice) : null;
  } catch { return null; }
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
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

function suggestCallback(rsi1h) {
  if (rsi1h !== null && rsi1h < 30)  return 12;
  if (rsi1h !== null && rsi1h < 40)  return 10;
  if (rsi1h !== null && rsi1h < 50)  return 8;
  if (rsi1h !== null && rsi1h >= 50) return 6;
  return 10;
}

// ─── Geometría ────────────────────────────────────────────────────────────────
function calcPnL(price) {
  return SIDE === 'SHORT'
    ? ((ENTRY - price) / ENTRY) * 100
    : ((price - ENTRY) / ENTRY) * 100;
}

function tpCrossed(price) {
  return SIDE === 'SHORT' ? price <= TP : price >= TP;
}

// % recorrido del camino entry→TP (0% = en entry, 100% = en TP, >100% = pasó el TP)
function pctTraveled(price) {
  return SIDE === 'SHORT'
    ? ((ENTRY - price) / DIST_TOTAL) * 100
    : ((price - ENTRY) / DIST_TOTAL) * 100;
}

// ─── Snapshot ─────────────────────────────────────────────────────────────────
async function buildSnapshot() {
  const [raw15m, raw1h, premiumRaw] = await Promise.all([
    get15mKlines(25),
    get1hKlines(22),
    fetchJSON(`/fapi/v1/premiumIndex?symbol=${SYMBOL}`),
  ]);

  const closes15m = raw15m.map(k => parseFloat(k[4]));
  const vols15m   = raw15m.map(k => parseFloat(k[5]));
  // precio fresco del mark price — no el close de la vela 15m
  const price     = parseFloat(premiumRaw.markPrice);
  const rsi15m    = calcRSI(closes15m);

  const closes1h  = raw1h.map(k => parseFloat(k[4]));
  const vols1h    = raw1h.map(k => parseFloat(k[5]));
  const rsi1h     = calcRSI(closes1h);
  const funding   = premiumRaw.lastFundingRate ? parseFloat(premiumRaw.lastFundingRate) * 100 : null;

  const c3ago1h       = closes1h.at(-4);
  const c0_1h         = closes1h.at(-2);
  const descent3c_1h  = SIDE === 'SHORT'
    ? ((c3ago1h - c0_1h) / c3ago1h) * 100
    : ((c0_1h - c3ago1h) / c3ago1h) * 100;

  const avgVol1h    = vols1h.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volRatio1h  = avgVol1h > 0 ? vols1h.at(-2) / avgVol1h : 1;

  const c3ago15m      = closes15m.at(-4);
  const c0_15m        = closes15m.at(-2);
  const descent3c_15m = SIDE === 'SHORT'
    ? ((c3ago15m - c0_15m) / c3ago15m) * 100
    : ((c0_15m - c3ago15m) / c3ago15m) * 100;

  const avgVol15m   = vols15m.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volRatio15m = avgVol15m > 0 ? vols15m.at(-2) / avgVol15m : 1;

  const callback = suggestCallback(rsi1h);

  return {
    price,
    pnl:            calcPnL(price).toFixed(2),
    pct_traveled:   pctTraveled(price).toFixed(1),
    rsi_1h:         rsi1h?.toFixed(1)    ?? 'N/A',
    rsi_15m:        rsi15m?.toFixed(1)   ?? 'N/A',
    descent3c_1h:   descent3c_1h.toFixed(2),
    volRatio_1h:    volRatio1h.toFixed(2),
    descent3c_15m:  descent3c_15m.toFixed(2),
    volRatio_15m:   volRatio15m.toFixed(2),
    funding:        funding?.toFixed(4)  ?? 'N/A',
    callback,
    rsi1h_raw:      rsi1h,
    funding_raw:    funding,
  };
}

// ─── Tick ─────────────────────────────────────────────────────────────────────
async function tick() {
  const dt = new Date().toISOString().slice(0, 16).replace('T', ' ');

  // 1. Verificar posición abierta
  if (!isPositionOpen()) {
    process.stdout.write(
      `ALERT:POSITION_CLOSED ${SYMBOL} ${SIDE} ${dt}\n` +
      `La posición ya no existe en capital-state.json — cerrada por SL/TS/TP o manual.\n`
    );
    process.exit(0);
  }

  // 2. Snapshot
  let snap;
  try {
    snap = await buildSnapshot();
  } catch (e) {
    process.stdout.write(`[TICK] ERROR snapshot: ${e.message}\n`);
    return;
  }

  const price = snap.price;

  // 3. Funding auto-close
  if (MIN_FUNDING > 0 && snap.funding_raw !== null && snap.funding_raw < MIN_FUNDING) {
    process.stdout.write(
      `ALERT:FUNDING_CLOSE ${SYMBOL} ${SIDE} ${dt}\n` +
      `funding=${snap.funding}% < min=${MIN_FUNDING}% — cerrando posición automáticamente\n` +
      `price=${price} pnl=${snap.pnl}%\n`
    );
    if (QTY > 0) {
      try {
        const order = await closeMarket();
        process.stdout.write(`[FUNDING_CLOSE] Orden: ${JSON.stringify(order)}\n`);
      } catch (e) {
        process.stdout.write(`[FUNDING_CLOSE] ERROR: ${e.message}\n`);
      }
    }
    process.exit(0);
  }

  // 4. SL → Break Even (cuando PnL ≥ 8% y SL_ALGO_ID disponible)
  if (!beSent && parseFloat(snap.pnl) >= 8.0 && SL_ALGO_ID) {
    try {
      const r = await moveSLtoBreakEven();
      beSent = true;
      process.stdout.write(
        `ALERT:SL_MOVED_TO_BE ${SYMBOL} ${dt}\n` +
        `pnl=${snap.pnl}% — SL movido a entry=${ENTRY} new_algo_id=${r.algoId ?? 'N/A'}\n`
      );
    } catch (e) {
      process.stdout.write(`[BE_ERROR] ${e.message}\n`);
    }
  }

  // 5. TP cruzado (backup)
  if (tpCrossed(price)) {
    process.stdout.write(
      `ALERT:TP_HIT ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${price} tp=${TP} pnl=${snap.pnl}%\n`
    );
    process.exit(0);
  }

  // ── MODO 2 — Cascade autónomo ─────────────────────────────────────────────
  if (CASCADE_MODE) {
    const realTrigger = await getAlgoTrigger();

    // Distancia al trigger activo (para logging)
    const distToTs = realTrigger
      ? (SIDE === 'SHORT'
          ? ((realTrigger - price) / realTrigger) * 100
          : ((price - realTrigger) / realTrigger) * 100)
      : null;

    const traveled = parseFloat(snap.pct_traveled);

    // TS3 — zona 85%
    if (!step3Sent && traveled >= 85) {
      step3Sent = true;
      if (QTY > 0) {
        try {
          await cancelAllTrailingStops();
          const r = await placeTrailingStop(TS3_CALLBACK, price);
          process.stdout.write(
            `ALERT:TS_CASCADE:STEP3:EXECUTED ${SYMBOL} ${SIDE} ${dt}\n` +
            `price=${price} pct_traveled=${snap.pct_traveled}% pnl=${snap.pnl}%\n` +
            `TS3: callback=${TS3_CALLBACK}% activation=${price} algo_id=${r.algoId ?? 'N/A'}\n`
          );
        } catch (e) {
          step3Sent = false; // retry en próximo tick
          process.stdout.write(
            `ALERT:TS_CASCADE:STEP3:ERROR ${SYMBOL} ${dt}\n` +
            `Error: ${e.message} — acción manual requerida\n`
          );
        }
      } else {
        process.stdout.write(
          `ALERT:TS_CASCADE:STEP3 ${SYMBOL} ${dt} (sin --qty — no autónomo)\n` +
          `price=${price} pct_traveled=${snap.pct_traveled}% — colocar TS3 callback=${TS3_CALLBACK}% manualmente\n`
        );
      }
      return;
    }

    // TS2 — zona 65%
    if (!step2Sent && traveled >= 65) {
      step2Sent = true;
      if (QTY > 0) {
        try {
          await cancelAllTrailingStops();
          const r = await placeTrailingStop(TS2_CALLBACK, price);
          process.stdout.write(
            `ALERT:TS_CASCADE:STEP2:EXECUTED ${SYMBOL} ${SIDE} ${dt}\n` +
            `price=${price} pct_traveled=${snap.pct_traveled}% pnl=${snap.pnl}%\n` +
            `TS2: callback=${TS2_CALLBACK}% activation=${price} algo_id=${r.algoId ?? 'N/A'}\n` +
            `Próximo milestone: TS3 en zona 85% (precio ≤ ${M_TS3.toFixed(8)})\n`
          );
        } catch (e) {
          step2Sent = false;
          process.stdout.write(
            `ALERT:TS_CASCADE:STEP2:ERROR ${SYMBOL} ${dt}\n` +
            `Error: ${e.message} — acción manual requerida\n`
          );
        }
      } else {
        process.stdout.write(
          `ALERT:TS_CASCADE:STEP2 ${SYMBOL} ${dt} (sin --qty — no autónomo)\n` +
          `price=${price} pct_traveled=${snap.pct_traveled}% — colocar TS2 callback=${TS2_CALLBACK}% manualmente\n`
        );
      }
      return;
    }

    // Tick normal Modo 2
    const triggerStr = realTrigger ? realTrigger.toFixed(8) : 'N/A';
    const distStr    = distToTs    ? distToTs.toFixed(2)    : 'N/A';
    process.stdout.write(
      `[TICK] ${dt} ${SYMBOL} CASCADE` +
      ` price=${price} pnl=${snap.pnl}%` +
      ` traveled=${snap.pct_traveled}%` +
      ` ts_trigger=${triggerStr} dist_ts=${distStr}%` +
      ` rsi_1h=${snap.rsi_1h} fund=${snap.funding}%\n`
    );
    return;
  }

  // ── MODO 1 — TP Guard ─────────────────────────────────────────────────────
  const traveled = parseFloat(snap.pct_traveled);

  if (traveled >= 40 && !tpZoneAlertSent) {
    tpZoneAlertSent = true;
    process.stdout.write(
      `ALERT:TP_ZONE ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${price} tp=${TP} pct_traveled=${snap.pct_traveled}% pnl=${snap.pnl}%\n` +
      `rsi_1h=${snap.rsi_1h} funding=${snap.funding}% callback_auto=${snap.callback}%\n` +
      `Ejecutando swap autónomo TP→TS1...\n`
    );
    if (QTY > 0) {
      try {
        // 1. Colocar TS1 primero — si falla, el TP fijo sigue activo como seguro
        const r = await placeTrailingStop(snap.callback, price);
        // 2. Recién ahora cancelar TP fijo (TS1 confirmado)
        if (ALGO_ID) {
          await deleteSigned('/fapi/v1/algoOrder', { symbol: SYMBOL, algoId: ALGO_ID });
          process.stdout.write(`[TP_ZONE] TP fijo cancelado (algo_id=${ALGO_ID})\n`);
        }
        TS1_CALLBACK_ACT = snap.callback;
        TS2_CALLBACK     = Math.max(3, Math.floor(TS1_CALLBACK_ACT * 0.67));
        CASCADE_MODE     = true;
        process.stdout.write(
          `ALERT:TS_CASCADE:STEP1:EXECUTED ${SYMBOL} ${SIDE} ${dt}\n` +
          `TS1 colocado: callback=${snap.callback}% activation=${price} algo_id=${r.algoId ?? 'N/A'}\n` +
          `Cascade activo → TS2 en zona 65% (≈${M_TS2.toFixed(4)}) callback=${TS2_CALLBACK}% | TS3 en zona 85% (≈${M_TS3.toFixed(4)}) callback=2%\n`
        );
      } catch (e) {
        tpZoneAlertSent = false; // retry en próximo tick
        process.stdout.write(
          `ALERT:TP_ZONE:ERROR ${SYMBOL} ${dt}\n` +
          `Error en swap autónomo: ${e.message} — reintentando en próximo tick\n`
        );
      }
    } else {
      process.stdout.write(`[TP_ZONE] Sin --qty — swap no ejecutado. Colocar TS1 manualmente: callback=${snap.callback}% activation=${price}\n`);
    }
    return;
  }

  // Tick normal Modo 1
  process.stdout.write(
    `[TICK] ${dt} ${SYMBOL}` +
    ` price=${price} pnl=${snap.pnl}%` +
    ` traveled=${snap.pct_traveled}%` +
    ` tp_zone_at=40%` +
    ` rsi_1h=${snap.rsi_1h} fund=${snap.funding}%\n`
  );
}

// ─── Run ──────────────────────────────────────────────────────────────────────
async function run() {
  const mode = CASCADE_MODE
    ? `Cascade (ts1_callback=${TS1_CALLBACK}% → ts2=${TS2_CALLBACK}% → ts3=${TS3_CALLBACK}%)`
    : `TP Guard (tp=${TP})`;

  process.stdout.write(
    `[START] tp-watcher v3 ${SYMBOL} ${SIDE} — ${mode}\n` +
    `entry=${ENTRY} tp=${TP} dist_total=${(DIST_TOTAL / ENTRY * 100).toFixed(2)}%\n` +
    `Milestones: alert@40%(${M_ALERT.toFixed(8)}) ts2@65%(${M_TS2.toFixed(8)}) ts3@85%(${M_TS3.toFixed(8)})\n` +
    `qty=${QTY} sl_algo_id=${SL_ALGO_ID ?? 'N/A'} min_funding=${MIN_FUNDING || 'N/A'}%\n` +
    `interval=${INTERVAL}min\n`
  );

  await tick();
  if (RUN_ONCE) return;

  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
