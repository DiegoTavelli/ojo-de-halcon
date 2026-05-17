#!/usr/bin/env node
/**
 * KuCoin LAB Wall Monitor
 * Monitorea el orderbook de LABUSDTM en tiempo real:
 * - Detecta muros grandes (>5K LAB) en el ask
 * - Alerta si el muro se mueve o desaparece
 * - Muestra precio, funding y L/S ratio
 *
 * Uso: node scripts/monitor/kucoin-lab-wall.cjs
 */

const SYMBOL = 'LABUSDTM';
const BASE = 'https://api-futures.kucoin.com';
const WALL_THRESHOLD = 5000;   // LAB — reportar niveles con >5K
const INTERVAL_MS = 20000;     // cada 20 segundos
const TRACK_LEVELS = 15;       // niveles del ask a mostrar

let prevWalls = [];            // paredes detectadas en la iteración anterior

async function fetchJSON(path) {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${path}`);
  const json = await res.json();
  return json.data;
}

function aggregateLevels(orders, topN) {
  // Agrupa órdenes por precio (2 decimales) y suma qty — igual a lo que muestra la UI
  const map = new Map();
  for (const [rawPrice, rawQty] of orders) {
    const price = parseFloat(rawPrice).toFixed(2);
    map.set(price, (map.get(price) || 0) + parseFloat(rawQty));
  }
  return [...map.entries()]
    .sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]))
    .slice(0, topN)
    .map(([p, q]) => [p, q]);
}

async function getOrderBook() {
  // snapshot da el libro completo; depth100 solo 100 órdenes por lado
  const data = await fetchJSON(`/api/v1/level2/snapshot?symbol=${SYMBOL}`);
  return {
    asks: aggregateLevels(data.asks, TRACK_LEVELS),           // asks vienen asc
    bids: aggregateLevels([...data.bids].reverse(), TRACK_LEVELS), // bids vienen asc, invertir para top
  };
}

async function getTicker() {
  const data = await fetchJSON(`/api/v1/ticker?symbol=${SYMBOL}`);
  return parseFloat(data.price);
}

async function getFunding() {
  const data = await fetchJSON(`/api/v1/funding-rate/${SYMBOL}/current`);
  const rate = parseFloat(data.value) * 100;
  const nextMs = parseInt(data.fundingTime);
  const minsLeft = Math.round((nextMs - Date.now()) / 60000);
  return { rate, minsLeft };
}

function formatWalls(asks) {
  const walls = asks.filter(([, qty]) => parseFloat(qty) >= WALL_THRESHOLD);
  return walls.map(([price, qty]) => ({
    price: parseFloat(price),
    qty: parseFloat(qty),
  }));
}

function detectWallChanges(current, previous) {
  const alerts = [];

  // Muros que desaparecieron
  for (const prev of previous) {
    const still = current.find(c => c.price === prev.price);
    if (!still) {
      alerts.push(`⚠️  MURO RETIRADO en $${prev.price.toFixed(4)} (era ${prev.qty.toLocaleString()} LAB)`);
    } else if (Math.abs(still.qty - prev.qty) / prev.qty > 0.2) {
      const delta = still.qty - prev.qty;
      const sign = delta > 0 ? '+' : '';
      alerts.push(`🔄  MURO MODIFICADO $${prev.price.toFixed(4)}: ${sign}${Math.round(delta).toLocaleString()} LAB (ahora ${Math.round(still.qty).toLocaleString()})`);
    }
  }

  // Muros nuevos
  for (const cur of current) {
    const wasThere = previous.find(p => p.price === cur.price);
    if (!wasThere) {
      alerts.push(`🆕  MURO NUEVO en $${cur.price.toFixed(4)} (${Math.round(cur.qty).toLocaleString()} LAB)`);
    }
  }

  return alerts;
}

function printHeader(price, funding, walls, asks) {
  const ts = new Date().toLocaleTimeString('es-AR', { hour12: false });
  console.log(`\n${'─'.repeat(55)}`);
  console.log(` ${ts}  |  LABUSDT KuCoin Perp  |  $${price.toFixed(4)}`);
  console.log(`${'─'.repeat(55)}`);
  console.log(` Funding: ${funding.rate.toFixed(4)}%  |  próximo en ${funding.minsLeft} min`);
  console.log(`${'─'.repeat(55)}`);

  console.log(' ASKS (ventas / resistencia):');
  for (const [price, qty] of asks) {
    const p = parseFloat(price);
    const q = parseFloat(qty);
    const isWall = q >= WALL_THRESHOLD;
    const bar = isWall ? ' ◀ MURO' : '';
    console.log(`   $${p.toFixed(4).padEnd(10)} ${Math.round(q).toLocaleString().padStart(8)} LAB${bar}`);
  }
}

async function tick() {
  try {
    const [price, funding, { asks, bids }] = await Promise.all([
      getTicker(),
      getFunding(),
      getOrderBook(),
    ]);

    const walls = formatWalls(asks);
    const changes = detectWallChanges(walls, prevWalls);

    printHeader(price, funding, walls, asks);

    if (changes.length > 0) {
      console.log(`\n🚨 CAMBIOS EN MUROS:`);
      for (const c of changes) console.log(`   ${c}`);
    } else {
      console.log(`\n   Sin cambios en muros grandes.`);
    }

    // Mejor bid para referencia
    const bestBid = parseFloat(bids[0]?.[0] || 0);
    const gap = ((asks[0] ? parseFloat(asks[0][0]) : price) - bestBid).toFixed(4);
    console.log(`\n   Mejor bid: $${bestBid.toFixed(4)}  |  Spread: $${gap}`);

    prevWalls = walls;

  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
  }
}

async function main() {
  console.log(`KuCoin LAB Wall Monitor — ${SYMBOL}`);
  console.log(`Umbral de muro: ${WALL_THRESHOLD.toLocaleString()} LAB`);
  console.log(`Intervalo: ${INTERVAL_MS / 1000}s\n`);
  console.log('Ctrl+C para detener.\n');

  await tick();
  setInterval(tick, INTERVAL_MS);
}

main();
