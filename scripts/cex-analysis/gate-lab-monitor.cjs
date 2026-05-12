#!/usr/bin/env node
/**
 * Gate.io LAB Monitor — API pública, sin auth
 * Trae: funding, precio, OI, L/S ratio, spot inflow
 *
 * Uso: node scripts/monitor/gate-lab-monitor.cjs
 */

const SYMBOL     = 'LAB_USDT';   // Gate futures format
const SPOT_PAIR  = 'LAB_USDT';   // Gate spot format
const BASE_FUTURES = 'https://api.gateio.ws/api/v4/futures/usdt';
const BASE_SPOT    = 'https://api.gateio.ws/api/v4/spot';

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`);
  return res.json();
}

async function getFunding() {
  const data = await get(`${BASE_FUTURES}/contracts/${SYMBOL}`);
  return {
    funding:       (parseFloat(data.funding_rate) * 100).toFixed(4),
    fundingNext:   (parseFloat(data.funding_rate_indicative) * 100).toFixed(4),
    markPrice:     parseFloat(data.mark_price),
    indexPrice:    parseFloat(data.index_price),
    lastPrice:     parseFloat(data.last_price),
    positionSize:  parseInt(data.position_size),
  };
}

async function getLongShort() {
  // Gate top trader L/S por cuentas
  try {
    const data = await get(`${BASE_FUTURES}/longs_shorts_positions?contract=${SYMBOL}&interval=5m&limit=1`);
    if (data && data.length > 0) {
      const d = data[0];
      return {
        longPct:  (parseFloat(d.long_short_ratio) / (1 + parseFloat(d.long_short_ratio)) * 100).toFixed(1),
        shortPct: (1 / (1 + parseFloat(d.long_short_ratio)) * 100).toFixed(1),
        ratio:    parseFloat(d.long_short_ratio).toFixed(4),
      };
    }
  } catch {}
  return null;
}

async function getOrderBook() {
  const data = await get(`${BASE_FUTURES}/order_book?contract=${SYMBOL}&interval=0.1&limit=10`);
  const asks = data.asks.map(o => ({ price: parseFloat(o.p), size: parseInt(o.s) }));
  const bids = data.bids.map(o => ({ price: parseFloat(o.p), size: parseInt(o.s) }));
  return { asks, bids };
}

async function getSpotTicker() {
  try {
    const data = await get(`${BASE_SPOT}/tickers?currency_pair=${SPOT_PAIR}`);
    if (data && data.length > 0) {
      const t = data[0];
      return {
        spotPrice:  parseFloat(t.last),
        spotVol24h: parseFloat(t.quote_volume).toFixed(0),
        change24h:  parseFloat(t.change_percentage).toFixed(2),
      };
    }
  } catch {}
  return null;
}

async function getFundingHistory() {
  try {
    const data = await get(`${BASE_FUTURES}/funding_rate?contract=${SYMBOL}&limit=5`);
    return data.map(d => ({
      time: new Date(d.t * 1000).toISOString().slice(11, 16),
      rate: (parseFloat(d.r) * 100).toFixed(4) + '%',
    }));
  } catch {}
  return [];
}

async function main() {
  const ts = new Date().toLocaleTimeString('es-AR', { hour12: false });
  console.log(`\n${'─'.repeat(55)}`);
  console.log(` ${ts}  |  LAB Gate.io Monitor`);
  console.log(`${'─'.repeat(55)}`);

  const [contract, ls, ob, spot, history] = await Promise.all([
    getFunding(),
    getLongShort(),
    getOrderBook(),
    getSpotTicker(),
    getFundingHistory(),
  ]);

  // Precio
  console.log(`\n PRECIO`);
  console.log(`   Perp:  $${contract.lastPrice.toFixed(4)}  (mark $${contract.markPrice.toFixed(4)})`);
  if (spot) console.log(`   Spot:  $${spot.spotPrice.toFixed(4)}  (${spot.change24h}% 24h | vol $${parseInt(spot.spotVol24h).toLocaleString()})`);

  // Funding
  console.log(`\n FUNDING`);
  console.log(`   Actual:    ${contract.funding}%`);
  console.log(`   Próximo:   ${contract.fundingNext}%`);
  if (history.length > 0) {
    console.log(`   Historial: ${history.map(h => `${h.time}→${h.rate}`).join(' | ')}`);
  }

  // L/S
  if (ls) {
    console.log(`\n LONG/SHORT`);
    console.log(`   Long: ${ls.longPct}%  |  Short: ${ls.shortPct}%  (ratio ${ls.ratio})`);
  }

  // OB
  console.log(`\n ORDERBOOK (niveles $0.10)`);
  console.log(`   ASKS:`);
  ob.asks.slice(0, 5).forEach(a => {
    const flag = a.size >= 5000 ? ' ← MURO' : '';
    console.log(`     $${a.price.toFixed(1).padEnd(7)} ${a.size.toLocaleString().padStart(8)} LAB${flag}`);
  });
  console.log(`   BIDS:`);
  ob.bids.slice(0, 5).forEach(b => {
    const flag = b.size >= 5000 ? ' ← MURO' : '';
    console.log(`     $${b.price.toFixed(1).padEnd(7)} ${b.size.toLocaleString().padStart(8)} LAB${flag}`);
  });

  // OI
  console.log(`\n CONTRATOS ABIERTOS (OI): ${contract.positionSize.toLocaleString()}`);
}

// Si se pasa arg --loop, corre cada 30s
if (process.argv.includes('--loop')) {
  console.log('Gate LAB Monitor — loop cada 30s. Ctrl+C para detener.');
  main().catch(console.error);
  setInterval(() => main().catch(console.error), 30000);
} else {
  main().catch(console.error);
}
