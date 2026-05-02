/**
 * busdt-watch.cjs — monitor liviano BUSDT SHORT pendiente
 * Chequea cada 60s: precio, distancia al high, estado de órdenes LIMIT, funding
 * Emite [ALERT:E1_FILLED] cuando E1 se llena → necesita SL+TS inmediato
 * Emite [ALERT:PRICE_DUMP] si el precio cae >10% (cancelar límites, entrar directo)
 * Uso: node scripts/monitor/busdt-watch.cjs
 */
'use strict';

const https = require('https');
const crypto = require('crypto');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

const SYMBOL   = 'BUSDT';
const E1_ID    = 836452974;
const E2_ID    = 836455036;
const E1_PRICE = 0.32;
const E2_PRICE = 0.335;
const HIGH_24H = 0.3193;
const INTERVAL = 60; // segundos

function get(url) {
  return new Promise((res, rej) => {
    https.get(url, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } });
    }).on('error', rej);
  });
}

function sign(params) {
  const apiSecret = process.env.BINANCE_API_SECRET;
  const query = new URLSearchParams(params).toString();
  const sig = crypto.createHmac('sha256', apiSecret).update(query).digest('hex');
  return query + '&signature=' + sig;
}

function getAuth(path) {
  const apiKey = process.env.BINANCE_API_KEY;
  const params = { timestamp: Date.now(), recvWindow: 5000 };
  const signed = sign(params);
  return new Promise((res, rej) => {
    const options = {
      hostname: 'fapi.binance.com',
      path: path + '?' + signed,
      headers: { 'X-MBX-APIKEY': apiKey },
    };
    https.get(options, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } });
    }).on('error', rej);
  });
}

let tick = 0;

async function check() {
  tick++;
  try {
    const [mark, openOrders] = await Promise.all([
      get(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${SYMBOL}`),
      getAuth(`/fapi/v1/openOrders`).catch(() => []),
    ]);

    const price   = parseFloat(mark.markPrice);
    const funding = parseFloat(mark.lastFundingRate) * 100;
    const distHigh = ((price - HIGH_24H) / HIGH_24H * 100).toFixed(1);

    // Estado de órdenes
    const orders = Array.isArray(openOrders) ? openOrders.filter(o => o.symbol === SYMBOL) : [];
    const e1Open = orders.find(o => o.orderId == E1_ID);
    const e2Open = orders.find(o => o.orderId == E2_ID);

    const e1Status = e1Open ? 'PENDIENTE' : 'LLENADA/CANCELADA';
    const e2Status = e2Open ? 'PENDIENTE' : 'LLENADA/CANCELADA';

    const pctToE1 = ((E1_PRICE - price) / price * 100).toFixed(1);
    const pctToE2 = ((E2_PRICE - price) / price * 100).toFixed(1);

    const now = new Date().toLocaleTimeString('es-AR', { hour12: false });
    console.log(`\n[TICK #${tick}] ${now}`);
    console.log(`  Precio:   $${price.toFixed(4)}  (high 24h: $${HIGH_24H}  dist: ${distHigh}%)`);
    console.log(`  Funding:  ${funding.toFixed(4)}%`);
    console.log(`  E1 $0.32: ${e1Status}  (faltan ${pctToE1}% para llenar)`);
    console.log(`  E2 $0.335: ${e2Status}  (faltan ${pctToE2}% para llenar)`);

    // ALERTA: E1 se llenó
    if (!e1Open) {
      console.log(`[ALERT:E1_FILLED] E1 no aparece en órdenes abiertas — posición SHORT abierta, necesita SL+TS URGENTE`);
    }

    // ALERTA: precio cayó >10% del high → el pump terminó, considerar cancelar límites y entrar directo
    if (price < HIGH_24H * 0.88) {
      const dropPct = ((price - HIGH_24H) / HIGH_24H * 100).toFixed(1);
      console.log(`[ALERT:PRICE_DUMP] Precio cayó ${dropPct}% del high — órdenes LIMIT no llenarán, evaluar cancelar y SHORT MARKET`);
    }

    // ALERTA: precio intentando nuevo high
    if (price > HIGH_24H * 0.99) {
      console.log(`[ALERT:NEW_HIGH_ATTEMPT] Precio en ${price.toFixed(4)}, rozando high — E1 podría llenar pronto`);
    }

  } catch (err) {
    console.log(`[ERROR] ${err.message}`);
  }
}

console.log(`=== BUSDT SHORT MONITOR ===`);
console.log(`E1: SELL LIMIT $0.32 x625  (ID: ${E1_ID})`);
console.log(`E2: SELL LIMIT $0.335 x597 (ID: ${E2_ID})`);
console.log(`Chequeando cada ${INTERVAL}s — Ctrl+C para detener\n`);

check();
setInterval(check, INTERVAL * 1000);
