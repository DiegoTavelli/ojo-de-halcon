// scan-pump-1h.cjs — encontrar coins con bursts ≥20% en 1h (garantiza C0 en 1m)
const https = require('https');

function get(path) {
  return new Promise((res, rej) => {
    https.get({ hostname: 'fapi.binance.com', path, headers: { 'User-Agent': 'Mozilla' } }, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d)));
    }).on('error', rej);
  });
}

async function main() {
  const tickers = await get('/fapi/v1/ticker/24hr');
  const candidates = tickers
    .filter(t => t.symbol.endsWith('USDT') && !t.symbol.includes('_'))
    .filter(t => parseFloat(t.quoteVolume) > 8000000)
    .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
    .map(t => t.symbol);

  console.log(`Revisando ${candidates.length} símbolos con vol > $8M...`);

  const results = [];

  for (const sym of candidates) {
    try {
      const k = await get(`/fapi/v1/klines?symbol=${sym}&interval=1h&limit=720`);
      let maxPump1h = 0, maxIdx = -1;
      let countPumps20 = 0;

      for (let i = 1; i < k.length; i++) {
        const prev = parseFloat(k[i - 1][4]);
        const high = parseFloat(k[i][2]);
        const pct = (high - prev) / prev * 100;
        if (pct > maxPump1h) { maxPump1h = pct; maxIdx = i; }
        if (pct >= 20) countPumps20++;
      }

      if (maxPump1h >= 20) {
        const pumpDate = new Date(k[maxIdx][0]).toISOString().slice(0, 10);
        const current  = parseFloat(k[k.length - 1][4]);
        const pumpHigh = parseFloat(k[maxIdx][2]);
        const drop     = ((pumpHigh - current) / pumpHigh * 100).toFixed(1);
        const vol24    = (parseFloat(tickers.find(t => t.symbol === sym)?.quoteVolume || 0) / 1e6).toFixed(0);
        const daysAgo  = Math.round((Date.now() - k[maxIdx][0]) / 86400000);
        results.push({
          sym,
          maxPump1h: maxPump1h.toFixed(1) + '%',
          countPumps: countPumps20,
          daysAgo,
          pumpDate,
          dropNow: drop + '%',
          vol24: vol24 + 'M',
        });
      }
    } catch (e) { /* skip */ }
  }

  // Ordenar por countPumps (LAB-like = muchos pumps) y maxPump
  results.sort((a, b) => b.countPumps - a.countPumps || parseFloat(b.maxPump1h) - parseFloat(a.maxPump1h));

  console.log('\n=== TOP CANDIDATOS (ordenado por frecuencia de pumps 1h ≥20%) ===\n');
  console.table(results.slice(0, 25));
}

main().catch(console.error);
