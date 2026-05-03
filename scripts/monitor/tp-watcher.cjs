'use strict';
/**
 * tp-watcher.cjs — Monitor de proximidad al TP (Operador — Módulo 1: TP Guard)
 *
 * Corre cada 1min por defecto. Silencioso mientras el precio está lejos del TP.
 * Al entrar en la zona de alerta, emite un snapshot de momentum para que Claude
 * decida el callback óptimo del Trailing Stop que reemplaza al TP fijo.
 *
 * FLUJO:
 *   1. Operador activa este script con los parámetros de la posición abierta
 *   2. Silencioso → [TICK] cada minuto con precio y distancia al TP
 *   3. dist_to_tp ≤ alert-pct → ALERT:TP_ZONE + snapshot de momentum
 *   4. Claude evalúa snapshot → cancela TP fijo → coloca TS con callback calculado
 *   5. ALERT:TP_HIT → backup si el algo falló o si Claude no actuó a tiempo
 *
 * SALIDAS stdout (Claude Code Monitor escucha):
 *   [TICK]          → chequeo normal — Claude no actúa
 *   ALERT:TP_ZONE   → precio dentro del umbral — Claude actúa (swap TP → TS)
 *   ALERT:TP_HIT    → precio cruzó el TP (backup — script termina)
 *
 * Uso:
 *   node tp-watcher.cjs \
 *     --symbol=BUSDT \
 *     --tp=0.245 \
 *     --entry=0.3108 \
 *     --algo-id=3000001234567890 \
 *     --side=SHORT
 *
 *   node tp-watcher.cjs \
 *     --symbol=TAGUSDT \
 *     --tp=0.00075 \
 *     --entry=0.0009496 \
 *     --algo-id=3000001408737447 \
 *     --side=SHORT
 *
 * Flags opcionales:
 *   --alert-pct=8   alertar cuando dist_to_tp ≤ N% (default: 8)
 *   --interval=1    minutos entre ticks (default: 1)
 *   --mode=once     corre una vez y termina (testing)
 *
 * Callback sugerido — calibrado con backtest TAGUSDT (7 señales) + LABUSDT (8 señales):
 *   RSI 15m < 30  → callback 12%  (muy oversold — dead cat típico 8-15%)
 *   RSI 15m 30-40 → callback 10%  (oversold moderado — dead cat 6-10%)
 *   RSI 15m 40-50 → callback 8%   (neutral — momentum activo, rebote menor)
 *   RSI 15m ≥ 50  → callback 6%   (no oversold — rebote mínimo esperado)
 *   Sin RSI       → callback 10%  (conservador por defecto)
 * Claude puede overridear si el contexto lo justifica.
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── Parámetros CLI ───────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL    = argv.symbol;
const TP        = parseFloat(argv.tp);
const ENTRY     = parseFloat(argv.entry);
const ALGO_ID   = argv['algo-id'] ?? null;
const SIDE      = (argv.side || 'SHORT').toUpperCase();
const ALERT_PCT = parseFloat(argv['alert-pct'] || 8);
const INTERVAL  = parseInt(argv.interval || 1);
const RUN_ONCE  = argv.mode === 'once';

if (!SYMBOL || isNaN(TP) || isNaN(ENTRY)) {
  process.stdout.write('[FATAL] Requerido: --symbol --tp --entry\n');
  process.exit(1);
}
if (SIDE !== 'SHORT' && SIDE !== 'LONG') {
  process.stdout.write('[FATAL] --side debe ser SHORT o LONG\n');
  process.exit(1);
}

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

async function getKlines(limit = 25) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=15m&limit=${limit}`);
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

// Distancia restante al TP como % del precio actual (siempre positiva)
function distToTP(price) {
  return SIDE === 'SHORT'
    ? ((price - TP) / price) * 100
    : ((TP - price) / price) * 100;
}

// ¿El precio cruzó (o igualó) el TP?
function tpCrossed(price) {
  return SIDE === 'SHORT' ? price <= TP : price >= TP;
}

// PnL actual de la posición
function calcPnL(price) {
  return SIDE === 'SHORT'
    ? ((ENTRY - price) / ENTRY) * 100
    : ((price - ENTRY) / ENTRY) * 100;
}

// ─── Callback sugerido ────────────────────────────────────────────────────────
/**
 * Callback para el TS que REEMPLAZA al TP fijo cuando llega ALERT:TP_ZONE.
 * El TP se cancela en ese momento — nunca coexisten TP y TS.
 *
 * Calibrado con backtest TAGUSDT (7 señales) + LABUSDT (8 señales):
 *   - TAGUSDT maxUp p90 = 7.4%  → la mayoría de rebotes son <8%
 *   - LABUSDT maxUp p50 = 6.1%, p90 = 10.6% → monedas más explotadas rebotan más
 *   - Con 6% (valor anterior) se salía en el dead cat de 4/8 trades de LAB
 *
 * El RSI 15m al momento de TP_ZONE indica cuánto espacio tiene el rebote:
 *   RSI <30  → muy oversold → dead cat típico 8-15% → callback 12%
 *   RSI 30-40 → oversold moderado → dead cat 6-10% → callback 10%
 *   RSI 40-50 → neutral → momentum activo, rebote menor → callback 8%
 *   RSI >50  → no oversold → rebote mínimo esperado → callback 6%
 *   Sin RSI  → default conservador → callback 10%
 *
 * Claude puede overridear este valor si el contexto lo justifica.
 */
function suggestCallback(rsi, descent3c, volRatio) {
  if (rsi !== null && rsi < 30)  return 12; // muy oversold → dead cat 8-15%
  if (rsi !== null && rsi < 40)  return 10; // oversold moderado → dead cat 6-10%
  if (rsi !== null && rsi < 50)  return 8;  // neutral → momentum activo
  if (rsi !== null && rsi >= 50) return 6;  // no oversold → rebote mínimo
  return 10; // default sin RSI
}

// ─── Snapshot de momentum ─────────────────────────────────────────────────────
async function buildSnapshot() {
  const [raw, funding] = await Promise.all([getKlines(25), getFunding()]);

  const closes = raw.map(k => parseFloat(k[4]));
  const vols   = raw.map(k => parseFloat(k[5]));

  const price = closes.at(-1);
  const rsi   = calcRSI(closes);

  // Velocidad de caída: variación % en las últimas 3 velas completadas (índices -4 a -2)
  // Índice -1 = vela actual en formación; usamos -2 a -4 (3 velas cerradas)
  const c3ago = closes.at(-4);
  const c0    = closes.at(-2);
  const descent3c = SIDE === 'SHORT'
    ? ((c3ago - c0) / c3ago) * 100   // positivo = precio bajó
    : ((c0 - c3ago) / c3ago) * 100;  // positivo = precio subió

  // Volumen: última vela cerrada vs media 20 velas
  const avgVol   = vols.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const lastVol  = vols.at(-2);
  const volRatio = avgVol > 0 ? lastVol / avgVol : 1;

  const callback = suggestCallback(rsi, descent3c, volRatio);
  const dist     = distToTP(price);
  const pnl      = calcPnL(price);

  return {
    price,
    pnl:       pnl.toFixed(2),
    dist:      dist.toFixed(2),
    rsi:       rsi?.toFixed(1) ?? 'N/A',
    descent3c: descent3c.toFixed(2),
    volRatio:  volRatio.toFixed(2),
    funding:   funding?.toFixed(4) ?? 'N/A',
    callback,
  };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  let snap;
  try {
    snap = await buildSnapshot();
  } catch (e) {
    process.stdout.write(`[TICK] ERROR: ${e.message}\n`);
    return;
  }

  const dt   = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const dist = parseFloat(snap.dist);

  // ── ALERT: TP cruzado (backup) ─────────────────────────────────────────────
  if (tpCrossed(snap.price)) {
    process.stdout.write(
      `ALERT:TP_HIT ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${snap.price} tp=${TP} pnl=+${snap.pnl}%\n` +
      `rsi=${snap.rsi} descent_3c=${snap.descent3c}% vol=${snap.volRatio}x fund=${snap.funding}%\n` +
      `algo_id=${ALGO_ID ?? 'sin_algo'}\n`
    );
    process.exit(0); // posición cerrada — watcher termina
  }

  // ── ALERT: zona del TP alcanzada ───────────────────────────────────────────
  if (dist <= ALERT_PCT) {
    process.stdout.write(
      `ALERT:TP_ZONE ${SYMBOL} ${SIDE} ${dt}\n` +
      `price=${snap.price} tp=${TP} dist_to_tp=${snap.dist}% pnl=+${snap.pnl}%\n` +
      `rsi_15m=${snap.rsi} descent_3c=${snap.descent3c}% vol=${snap.volRatio}x fund=${snap.funding}%\n` +
      `callback_sugerido=${snap.callback}%\n` +
      `accion: cancelar algo_id=${ALGO_ID ?? 'verificar'} → colocar TS activacion=${snap.price} callback=${snap.callback}%\n`
    );
    // No salir — seguir monitoreando hasta que Claude actúe o hasta TP_HIT
    return;
  }

  // ── Tick normal ────────────────────────────────────────────────────────────
  process.stdout.write(
    `[TICK] ${dt} ${SYMBOL} price=${snap.price} pnl=+${snap.pnl}% ` +
    `dist_tp=${snap.dist}% rsi=${snap.rsi} fund=${snap.funding}%\n`
  );
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(
    `[START] tp-watcher ${SYMBOL} ${SIDE} — entry=${ENTRY} tp=${TP} ` +
    `alert≤${ALERT_PCT}% interval=${INTERVAL}min\n`
  );

  await tick();
  if (RUN_ONCE) return;

  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
