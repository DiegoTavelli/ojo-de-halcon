'use strict';
/**
 * tp-watcher.cjs v2 — TP Guard + TS Cascade + detección de cierre via capital-state
 *
 * MODOS DE OPERACIÓN:
 *
 *   MODO 1 — TP Guard (default, sin --ts1-callback):
 *     Monitorea proximidad al TP. Al entrar en zona → ALERT:TP_ZONE (una sola vez).
 *     Claude responde: cancela TP fijo, coloca TS1. Luego relanza el watcher en Modo 2.
 *
 *   MODO 2 — Cascade (con --ts1-callback=N):
 *     Asume que TS1 ya está activo. Rastrea el precio extremo (min para SHORT, max para LONG).
 *     Cuando el precio está a ≤1% de activar TS1 → ALERT:TS_CASCADE:STEP2.
 *     Claude responde: coloca TS2 (callback=4%), cancela TS1.
 *
 *   AMBOS MODOS:
 *     - Leen capital-state.json en cada tick. Si la posición ya no existe → ALERT:POSITION_CLOSED + exit.
 *       Esto detecta SL hit, TS hit, TP hit, y cierre manual por igual.
 *     - ALERT:TP_HIT como backup si el precio cruza el TP y el algo fue lento.
 *
 * SALIDAS stdout (Claude Code Monitor escucha):
 *   [TICK]                    → chequeo normal — no actuar
 *   ALERT:TP_ZONE             → (Modo 1) precio en zona — Claude: swap TP → TS1, relanzo en Modo 2
 *   ALERT:TS_CASCADE:STEP2    → (Modo 2) TS1 a punto de activar — Claude: coloca TS2, cancela TS1
 *   ALERT:TP_HIT              → precio cruzó el TP — watcher termina
 *   ALERT:POSITION_CLOSED     → posición ya no existe en capital-state — watcher termina
 *
 * Uso — Modo 1 (TP Guard):
 *   node tp-watcher.cjs \
 *     --symbol=TAGUSDT --tp=0.00075 --entry=0.0009496 \
 *     --algo-id=3000001408737447 --side=SHORT
 *
 * Uso — Modo 2 (Cascade, después de colocar TS1):
 *   node tp-watcher.cjs \
 *     --symbol=TAGUSDT --entry=0.0009496 --side=SHORT \
 *     --ts1-callback=10
 *   (--tp y --algo-id opcionales en Modo 2 — TP fijo ya fue cancelado)
 *
 * Flags opcionales:
 *   --alert-pct=8        alertar cuando dist_to_tp ≤ N% en Modo 1 (default: 8)
 *   --interval=1         minutos entre ticks (default: 1)
 *   --mode=once          corre una vez y termina (testing)
 *   --ts1-callback=N     activa Modo 2 con el callback% de TS1 activo
 *
 * Callback sugerido — calibrado con RSI 1h (estructural):
 *   RSI 1h < 30  → callback 12%  (muy oversold — dead cat 8-15%)
 *   RSI 1h 30-40 → callback 10%  (oversold moderado — dead cat 6-10%)
 *   RSI 1h 40-50 → callback 8%   (neutral — momentum activo)
 *   RSI 1h ≥ 50  → callback 6%   (no oversold — rebote mínimo)
 *   Sin RSI      → callback 10%  (conservador por defecto)
 * Claude puede overridear si el contexto lo justifica.
 */

const https  = require('https');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── Parámetros CLI ───────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL       = argv.symbol;
const TP           = parseFloat(argv.tp || 0);
const ENTRY        = parseFloat(argv.entry);
const ALGO_ID      = argv['algo-id'] ?? null;
const SIDE         = (argv.side || 'SHORT').toUpperCase();
const ALERT_PCT    = parseFloat(argv['alert-pct'] || 8);
const INTERVAL     = parseInt(argv.interval || 1);
const RUN_ONCE     = argv.mode === 'once';
const TS1_CALLBACK = parseFloat(argv['ts1-callback'] || 0); // 0 = Modo 1, >0 = Modo 2

const CASCADE_MODE = TS1_CALLBACK > 0;

if (!SYMBOL || isNaN(ENTRY)) {
  process.stdout.write('[FATAL] Requerido: --symbol --entry\n');
  process.exit(1);
}
if (!CASCADE_MODE && isNaN(TP)) {
  process.stdout.write('[FATAL] Requerido en Modo 1: --tp\n');
  process.exit(1);
}
if (SIDE !== 'SHORT' && SIDE !== 'LONG') {
  process.stdout.write('[FATAL] --side debe ser SHORT o LONG\n');
  process.exit(1);
}

// ─── Capital state ────────────────────────────────────────────────────────────
const CAPITAL_STATE_PATH = path.resolve(__dirname, '../motor/data/capital-state.json');

function isPositionOpen() {
  try {
    const state = JSON.parse(fs.readFileSync(CAPITAL_STATE_PATH, 'utf-8'));
    return state.operations.some(op => op.symbol === SYMBOL);
  } catch {
    return true; // si no puede leer el archivo, asumir abierta (fail-safe)
  }
}

// ─── Estado interno ───────────────────────────────────────────────────────────
let tpZoneAlertSent = false; // Modo 1: TP_ZONE solo una vez
let step2Sent       = false; // Modo 2: STEP2 solo una vez
let minPrice        = Infinity; // Modo 2 SHORT: precio mínimo visto
let maxPrice        = 0;        // Modo 2 LONG: precio máximo visto

// ─── API ──────────────────────────────────────────────────────────────────────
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
        res.on('end', () => {
          try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
        });
      }
    ).on('error', reject);
  });
}

async function get15mKlines(limit = 25) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=15m&limit=${limit}`);
}

async function get1hKlines(limit = 22) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=1h&limit=${limit}`);
}

function fetchSignedJSON(urlPath, params = {}) {
  const ts = Date.now();
  const query = new URLSearchParams({ ...params, timestamp: ts }).toString();
  const sig = crypto.createHmac('sha256', process.env.BINANCE_API_SECRET || '')
    .update(query).digest('hex');
  return fetchJSON(`${urlPath}?${query}&signature=${sig}`);
}

async function getAlgoTrigger() {
  try {
    const data = await fetchSignedJSON('/fapi/v1/openAlgoOrders', { symbol: SYMBOL });
    const orders = Array.isArray(data) ? data : [];
    const ts = orders.find(o => o.orderType === 'TRAILING_STOP_MARKET');
    return ts ? parseFloat(ts.triggerPrice) : null;
  } catch { return null; }
}

async function getFunding() {
  try {
    const d = await fetchJSON(`/fapi/v1/premiumIndex?symbol=${SYMBOL}`);
    return d.lastFundingRate ? parseFloat(d.lastFundingRate) * 100 : null;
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

// ─── Geometría precio/TP ──────────────────────────────────────────────────────
function distToTP(price) {
  if (isNaN(TP) || TP === 0) return 999;
  return SIDE === 'SHORT'
    ? ((price - TP) / price) * 100
    : ((TP - price) / price) * 100;
}

function tpCrossed(price) {
  if (isNaN(TP) || TP === 0) return false;
  return SIDE === 'SHORT' ? price <= TP : price >= TP;
}

function calcPnL(price) {
  return SIDE === 'SHORT'
    ? ((ENTRY - price) / ENTRY) * 100
    : ((price - ENTRY) / ENTRY) * 100;
}

// ─── Callback sugerido (usa RSI 1h — más estructural) ─────────────────────────
function suggestCallback(rsi1h) {
  if (rsi1h !== null && rsi1h < 30)  return 12;
  if (rsi1h !== null && rsi1h < 40)  return 10;
  if (rsi1h !== null && rsi1h < 50)  return 8;
  if (rsi1h !== null && rsi1h >= 50) return 6;
  return 10;
}

// ─── Snapshot de momentum (15m + 1h) ─────────────────────────────────────────
async function buildSnapshot() {
  const [raw15m, raw1h, funding] = await Promise.all([
    get15mKlines(25),
    get1hKlines(22),
    getFunding(),
  ]);

  // ── Datos 15m ──
  const closes15m = raw15m.map(k => parseFloat(k[4]));
  const vols15m   = raw15m.map(k => parseFloat(k[5]));
  const price     = closes15m.at(-1);
  const rsi15m    = calcRSI(closes15m);

  const c3ago15m    = closes15m.at(-4);
  const c0_15m      = closes15m.at(-2);
  const descent3c15m = SIDE === 'SHORT'
    ? ((c3ago15m - c0_15m) / c3ago15m) * 100
    : ((c0_15m - c3ago15m) / c3ago15m) * 100;

  const avgVol15m  = vols15m.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const lastVol15m = vols15m.at(-2);
  const volRatio15m = avgVol15m > 0 ? lastVol15m / avgVol15m : 1;

  // ── Datos 1h ──
  const closes1h = raw1h.map(k => parseFloat(k[4]));
  const vols1h   = raw1h.map(k => parseFloat(k[5]));
  const rsi1h    = calcRSI(closes1h);

  const c3ago1h    = closes1h.at(-4);
  const c0_1h      = closes1h.at(-2);
  const descent3c1h = SIDE === 'SHORT'
    ? ((c3ago1h - c0_1h) / c3ago1h) * 100
    : ((c0_1h - c3ago1h) / c3ago1h) * 100;

  const avgVol1h  = vols1h.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const lastVol1h = vols1h.at(-2);
  const volRatio1h = avgVol1h > 0 ? lastVol1h / avgVol1h : 1;

  const callback = suggestCallback(rsi1h);
  const dist     = distToTP(price);
  const pnl      = calcPnL(price);

  return {
    price,
    pnl:           pnl.toFixed(2),
    dist:          dist.toFixed(2),
    // 15m
    rsi_15m:       rsi15m?.toFixed(1)    ?? 'N/A',
    descent3c_15m: descent3c15m.toFixed(2),
    volRatio_15m:  volRatio15m.toFixed(2),
    // 1h (estructural — usado para callback)
    rsi_1h:        rsi1h?.toFixed(1)     ?? 'N/A',
    descent3c_1h:  descent3c1h.toFixed(2),
    volRatio_1h:   volRatio1h.toFixed(2),
    funding:       funding?.toFixed(4)   ?? 'N/A',
    callback,
  };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  const dt = new Date().toISOString().slice(0, 16).replace('T', ' ');

  // ── 1. Verificar que la posición sigue abierta ──────────────────────────────
  if (!isPositionOpen()) {
    process.stdout.write(
      `ALERT:POSITION_CLOSED ${SYMBOL} ${SIDE} ${dt}\n` +
      `La posición ya no existe en capital-state.json — cerrada por SL/TS/TP o manual.\n`
    );
    process.exit(0);
  }

  // ── 2. Obtener snapshot ─────────────────────────────────────────────────────
  let snap;
  try {
    snap = await buildSnapshot();
  } catch (e) {
    process.stdout.write(`[TICK] ERROR: ${e.message}\n`);
    return;
  }

  // ── 3. ALERT: TP cruzado (backup — independiente del modo) ─────────────────
  if (tpCrossed(snap.price)) {
    process.stdout.write(
      `ALERT:TP_HIT ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${snap.price} tp=${TP} pnl=+${snap.pnl}%\n` +
      `rsi_1h=${snap.rsi_1h} rsi_15m=${snap.rsi_15m} fund=${snap.funding}%\n` +
      `algo_id=${ALGO_ID ?? 'sin_algo'}\n`
    );
    process.exit(0);
  }

  // ── MODO 2 — Cascade (TS activo) ───────────────────────────────────────────
  if (CASCADE_MODE) {
    const price = snap.price;

    // Obtener trigger real desde Binance
    const realTrigger = await getAlgoTrigger();

    // dist_ts con signo intuitivo:
    //   SHORT: +X% = precio bajando (ganando, alejándose del trigger)
    //          -X% = precio subiendo (acercándose al trigger, a punto de cerrar)
    //   LONG:  +X% = precio subiendo (ganando)
    //          -X% = precio bajando (acercándose al trigger)
    // Fórmula: (price - trigger) / trigger * 100
    //   SHORT: price < trigger → negativo (cerca de cerrar) | price se aleja → más negativo espera,
    //          acá usamos (trigger - price) para que sea positivo cuando está ganando.
    // Representación: positivo = alejado del trigger (seguro) | negativo = cerca del trigger (cerrar)
    const distToTs = realTrigger
      ? (SIDE === 'SHORT'
          ? ((price - realTrigger) / realTrigger) * 100   // neg = precio < trigger (normal ganando). Acercarse a 0 = cierra
          : ((realTrigger - price) / price) * 100)
      : -999;

    // STEP2: precio a ≤1% del trigger (distToTs entre -1% y 0%) → colocar TS siguiente
    if (realTrigger && distToTs >= -1.0 && distToTs < 0 && !step2Sent) {
      step2Sent = true;
      process.stdout.write(
        `ALERT:TS_CASCADE:STEP2 ${SYMBOL} ${SIDE} ${dt}\n` +
        `price=${price} ts_trigger_real=${realTrigger} dist_to_trigger=${distToTs.toFixed(2)}%\n` +
        `pnl=+${snap.pnl}% rsi_1h=${snap.rsi_1h} descent3c_1h=${snap.descent3c_1h}%\n` +
        `volRatio_1h=${snap.volRatio_1h}x funding=${snap.funding}%\n` +
        `callback_ts_next=4%\n` +
        `accion: colocar TS_next activation=${price} callback=4% → cancelar TS activo (usar algo-id guardado)\n`
      );
      return;
    }

    // Tick normal en modo cascade
    const triggerStr = realTrigger ? realTrigger.toFixed(8) : 'N/A';
    const distStr    = realTrigger ? distToTs.toFixed(2) : 'N/A';
    process.stdout.write(
      `[TICK] ${dt} ${SYMBOL} CASCADE price=${price} pnl=+${snap.pnl}% ` +
      `ts_trigger=${triggerStr} dist_ts=${distStr}% ` +
      `rsi_1h=${snap.rsi_1h} fund=${snap.funding}%\n`
    );
    return;
  }

  // ── MODO 1 — TP Guard ───────────────────────────────────────────────────────
  const dist = parseFloat(snap.dist);

  if (dist <= ALERT_PCT && !tpZoneAlertSent) {
    tpZoneAlertSent = true;
    process.stdout.write(
      `ALERT:TP_ZONE ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${snap.price} tp=${TP} dist_to_tp=${snap.dist}% pnl=+${snap.pnl}%\n` +
      `rsi_1h=${snap.rsi_1h} descent3c_1h=${snap.descent3c_1h}% volRatio_1h=${snap.volRatio_1h}x\n` +
      `rsi_15m=${snap.rsi_15m} descent3c_15m=${snap.descent3c_15m}% volRatio_15m=${snap.volRatio_15m}x\n` +
      `funding=${snap.funding}%\n` +
      `callback_sugerido=${snap.callback}%\n` +
      `accion: cancelar algo_id=${ALGO_ID ?? 'verificar'} → colocar TS1 activation=${snap.price} callback=${snap.callback}%\n` +
      `        luego relanzo el watcher en Modo 2: --ts1-callback=${snap.callback}\n`
    );
    return;
  }

  // Tick normal en modo TP Guard
  process.stdout.write(
    `[TICK] ${dt} ${SYMBOL} price=${snap.price} pnl=+${snap.pnl}% ` +
    `dist_tp=${snap.dist}% rsi_1h=${snap.rsi_1h} fund=${snap.funding}%\n`
  );
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  const mode = CASCADE_MODE ? `Cascade (ts1_callback=${TS1_CALLBACK}%)` : `TP Guard (tp=${TP})`;
  process.stdout.write(
    `[START] tp-watcher v2 ${SYMBOL} ${SIDE} — ${mode} ` +
    `entry=${ENTRY} alert≤${ALERT_PCT}% interval=${INTERVAL}min\n`
  );

  await tick();
  if (RUN_ONCE) return;

  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
