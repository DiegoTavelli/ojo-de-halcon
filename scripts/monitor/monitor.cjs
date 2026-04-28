/**
 * monitor.cjs — Ojo de Halcón: monitor post-entrada genérico
 *
 * Corre de forma autónoma después de ejecutada una entrada Pilar 2 direccional.
 * Consulta Binance directamente — 0 tokens de Claude entre alertas.
 * Claude Code Monitor tool escucha stdout y activa a Claude solo ante ALERT:*
 *
 * Uso genérico (parámetros por CLI):
 *   node monitor.cjs --symbol=SOLUSDT --direction=SHORT --entry=90.50 \
 *     --sl=94.20 --tp1=82.00 --tp2=76.00 --ts-activation=85.00 \
 *     --ts-callback=6 --capital=100 --leverage=3 --interval=5
 *
 * Uso específico (instancia en runs/YYYY-MM-DD-SYMBOL-DIRECTION/monitor.cjs):
 *   Los parámetros están hardcodeados en DEFAULTS al inicio del archivo.
 *   Ejecutar simplemente con: node monitor.cjs
 *
 * Salidas stdout que Claude Code Monitor intercepta:
 *   [TICK]                → log normal, Claude no actúa
 *   [ALERT:LOSS_EXIT]     → setup falló — Claude evalúa cierre anticipado por pérdida
 *   [ALERT:PROFIT_EXIT]   → mercado revirtiendo — Claude evalúa cierre anticipado por ganancia
 *   [INFO:POSITION_CLOSED]→ TP/TS de Binance disparó — script termina limpio
 */

'use strict';

const https = require('https');
const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── DEFAULTS — sobrescribir en instancias específicas (runs/) ────────────────
const DEFAULTS = {
  symbol:       null,   // OBLIGATORIO — ej: 'SOLUSDT'
  direction:    null,   // OBLIGATORIO — 'LONG' o 'SHORT'
  entry:        null,   // OBLIGATORIO — precio de entrada ejecutado
  sl:           null,   // OBLIGATORIO — precio del Stop Loss activo
  tp1:          null,   // opcional — primer Take Profit
  tp2:          null,   // opcional — segundo Take Profit
  tsActivation: null,   // opcional — precio de activación del Trailing Stop
  tsCallback:   6,      // % callback del Trailing Stop
  capital:      100,    // USD invertidos
  leverage:     3,
  interval:     5,      // minutos entre chequeos

  // Umbrales de alerta (ajustar en instancias específicas)
  lossAlertPct:   2.5,  // % adverso para ALERT:LOSS_EXIT
  profitAlertPct: 5.0,  // % a favor para evaluar ALERT:PROFIT_EXIT
  rsiOverbought:  65,   // RSI 15m que confirma SHORT fallido (precio subiendo)
  rsiOversold:    35,   // RSI 15m que confirma LONG fallido (precio bajando)
};
// ─────────────────────────────────────────────────────────────────────────────

// ─── Parseo de argumentos CLI ─────────────────────────────────────────────────
function parseArgs() {
  const args = {};
  process.argv.slice(2).forEach(arg => {
    const [key, val] = arg.replace(/^--/, '').split('=');
    args[key] = val;
  });
  return {
    symbol:       args['symbol']        || DEFAULTS.symbol,
    direction:    (args['direction']    || DEFAULTS.direction || '').toUpperCase(),
    entry:        parseFloat(args['entry']        || DEFAULTS.entry),
    sl:           parseFloat(args['sl']           || DEFAULTS.sl),
    tp1:          args['tp1']           ? parseFloat(args['tp1'])           : DEFAULTS.tp1,
    tp2:          args['tp2']           ? parseFloat(args['tp2'])           : DEFAULTS.tp2,
    tsActivation: args['ts-activation'] ? parseFloat(args['ts-activation']) : DEFAULTS.tsActivation,
    tsCallback:   parseFloat(args['ts-callback']  || DEFAULTS.tsCallback),
    capital:      parseFloat(args['capital']      || DEFAULTS.capital),
    leverage:     parseFloat(args['leverage']     || DEFAULTS.leverage),
    interval:     parseInt(args['interval']       || DEFAULTS.interval, 10),
    lossAlertPct:   parseFloat(args['loss-alert-pct']   || DEFAULTS.lossAlertPct),
    profitAlertPct: parseFloat(args['profit-alert-pct'] || DEFAULTS.profitAlertPct),
    rsiOverbought:  parseFloat(args['rsi-overbought']   || DEFAULTS.rsiOverbought),
    rsiOversold:    parseFloat(args['rsi-oversold']     || DEFAULTS.rsiOversold),
  };
}

// ─── Binance API ──────────────────────────────────────────────────────────────
const BASE_URL = process.env.BINANCE_ENV === 'testnet'
  ? 'testnet.binancefuture.com'
  : 'fapi.binance.com';

function binanceRequest(path, params = {}, signed = false) {
  return new Promise((resolve, reject) => {
    let query = Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&');
    if (signed) {
      const ts = Date.now();
      query += `&timestamp=${ts}`;
      const sig = crypto.createHmac('sha256', process.env.BINANCE_API_SECRET)
        .update(query).digest('hex');
      query += `&signature=${sig}`;
    }
    const options = {
      hostname: BASE_URL,
      path: `${path}?${query}`,
      method: 'GET',
      headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
    };
    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`JSON parse error: ${data}`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function getCurrentPrice(symbol) {
  const data = await binanceRequest('/fapi/v1/ticker/price', { symbol });
  return parseFloat(data.price);
}

async function getKlines(symbol, interval, limit) {
  return binanceRequest('/fapi/v1/klines', { symbol, interval, limit });
}

async function getOpenPositions(symbol) {
  const data = await binanceRequest('/fapi/v2/positionRisk', { symbol }, true);
  return data.filter(p => Math.abs(parseFloat(p.positionAmt)) > 0);
}

// ─── RSI Wilder ───────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  let ag = gains / period;
  let al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    ag = (ag * (period - 1) + g) / period;
    al = (al * (period - 1) + l) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── Lógica de alerta ─────────────────────────────────────────────────────────
function evalConditions(cfg, price, rsi15m) {
  const isShort = cfg.direction === 'SHORT';

  // Cambio % desde entrada (positivo = a favor, negativo = en contra)
  const pctFromEntry = isShort
    ? (cfg.entry - price) / cfg.entry * 100   // SHORT: bajó = ganancia
    : (price - cfg.entry) / cfg.entry * 100;  // LONG: subió = ganancia

  const adversePct = -pctFromEntry; // positivo = en contra

  // SALIDA POR PÉRDIDA: precio adverso + RSI confirma dirección contraria
  const rsiConfirmsAgainst = isShort
    ? rsi15m !== null && rsi15m < cfg.rsiOversold   // SHORT fallido: RSI bajo = compradores
    : rsi15m !== null && rsi15m > cfg.rsiOverbought; // LONG fallido: RSI alto = vendedores
  // (nota: para SHORT, precio subiendo + RSI no oversold confirma setup fallido)
  const rsiAgainstShort = isShort
    ? rsi15m !== null && rsi15m > cfg.rsiOverbought
    : rsi15m !== null && rsi15m < cfg.rsiOversold;

  if (adversePct >= cfg.lossAlertPct && rsiAgainstShort) {
    return {
      type: 'ALERT:LOSS_EXIT',
      msg: `precio=${price} rsi15m=${rsi15m?.toFixed(1)} — adverso +${adversePct.toFixed(1)}% + RSI confirma ${cfg.direction} fallido`,
    };
  }

  // SALIDA POR GANANCIA: en profit + RSI con divergencia (posible reversión)
  const rsiDivergence = isShort
    ? rsi15m !== null && rsi15m < cfg.rsiOversold   // SHORT en profit pero RSI oversold = rebote probable
    : rsi15m !== null && rsi15m > cfg.rsiOverbought; // LONG en profit pero RSI overbought = corrección probable

  if (pctFromEntry >= cfg.profitAlertPct && rsiDivergence) {
    return {
      type: 'ALERT:PROFIT_EXIT',
      msg: `precio=${price} rsi15m=${rsi15m?.toFixed(1)} — profit +${pctFromEntry.toFixed(1)}% + RSI divergencia (posible reversión)`,
    };
  }

  return { type: 'TICK', pctFromEntry, adversePct };
}

// ─── Loop principal ───────────────────────────────────────────────────────────
async function tick(cfg) {
  const now = new Date().toISOString().slice(0, 19);

  // 1. Verificar si la posición sigue abierta
  try {
    const positions = await getOpenPositions(cfg.symbol);
    const active = positions.find(p => {
      const side = parseFloat(p.positionAmt) > 0 ? 'LONG' : 'SHORT';
      return side === cfg.direction;
    });
    if (!active) {
      console.log(`[INFO:POSITION_CLOSED] ${now} | ${cfg.symbol} ${cfg.direction} — posición cerrada por TP/TS de Binance. Terminando script.`);
      process.exit(0);
    }
  } catch (e) {
    console.log(`[WARN] ${now} | Error verificando posición: ${e.message}`);
  }

  // 2. Precio actual + RSI 15m
  let price, rsi15m;
  try {
    price = await getCurrentPrice(cfg.symbol);
    const klines = await getKlines(cfg.symbol, '15m', 30);
    const closes = klines.map(k => parseFloat(k[4]));
    rsi15m = calcRSI(closes);
  } catch (e) {
    console.log(`[WARN] ${now} | Error obteniendo datos: ${e.message}`);
    return;
  }

  // 3. Evaluar condiciones
  const result = evalConditions(cfg, price, rsi15m);

  if (result.type === 'TICK') {
    const sign = result.pctFromEntry >= 0 ? '+' : '';
    console.log(`[TICK] ${now} | precio=${price} | rsi15m=${rsi15m?.toFixed(1)} | pnl=${sign}${result.pctFromEntry.toFixed(2)}% | estado=watching`);
  } else {
    // ALERT — Claude Code Monitor lo intercepta
    console.log(`[${result.type}] ${now} | ${result.msg}`);
  }
}

async function main() {
  const cfg = parseArgs();

  // Validaciones
  if (!cfg.symbol || !cfg.direction || isNaN(cfg.entry) || isNaN(cfg.sl)) {
    console.error('[ERROR] Parámetros obligatorios faltantes: --symbol, --direction, --entry, --sl');
    process.exit(1);
  }
  if (!['LONG', 'SHORT'].includes(cfg.direction)) {
    console.error('[ERROR] --direction debe ser LONG o SHORT');
    process.exit(1);
  }

  console.log(`[INFO:START] ${new Date().toISOString().slice(0, 19)} | Ojo de Halcón Monitor iniciado`);
  console.log(`[INFO:START] ${cfg.symbol} ${cfg.direction} | entry=${cfg.entry} | sl=${cfg.sl} | tp1=${cfg.tp1 ?? 'N/A'} | tp2=${cfg.tp2 ?? 'N/A'}`);
  console.log(`[INFO:START] capital=$${cfg.capital} | leverage=${cfg.leverage}x | intervalo=${cfg.interval}min`);
  console.log(`[INFO:START] alertas: pérdida>=${cfg.lossAlertPct}% | ganancia>=${cfg.profitAlertPct}%`);
  console.log(`[INFO:START] entorno: ${BASE_URL}`);

  // Primer tick inmediato
  await tick(cfg);

  // Loop con intervalo
  setInterval(() => tick(cfg), cfg.interval * 60 * 1000);
}

main().catch(err => {
  console.error(`[ERROR FATAL] ${err.message}`);
  process.exit(1);
});
