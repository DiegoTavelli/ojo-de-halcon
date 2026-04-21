/**
 * scan-market.cjs — Escaneo de oportunidades Pilar 2
 *
 * Filtra correctamente por status=TRADING desde exchangeInfo.
 * Símbolos en SETTLING tienen pumps artificiales (deslisting forzado) — siempre excluir.
 *
 * Uso: node scripts/scan-market.cjs
 */

const https = require('https');

function get(url) {
  return new Promise((res, rej) => {
    https.get(url, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => res(JSON.parse(d)));
      r.on('error', rej);
    });
  });
}

async function main() {
  const [tickers, info] = await Promise.all([
    get('https://fapi.binance.com/fapi/v1/ticker/24hr'),
    get('https://fapi.binance.com/fapi/v1/exchangeInfo'),
  ]);

  // Solo símbolos activamente tradeable
  const tradingSet = new Set(
    info.symbols.filter(s => s.status === 'TRADING').map(s => s.symbol)
  );

  const usdt = tickers
    .filter(t => t.symbol.endsWith('USDT') && tradingSet.has(t.symbol));

  const pumps = usdt
    .filter(t => parseFloat(t.priceChangePercent) > 25 && parseFloat(t.quoteVolume) > 3000000)
    .sort((a, b) => parseFloat(b.priceChangePercent) - parseFloat(a.priceChangePercent))
    .slice(0, 10);

  const drops = usdt
    .filter(t => parseFloat(t.priceChangePercent) < -15 && parseFloat(t.quoteVolume) > 3000000)
    .sort((a, b) => parseFloat(a.priceChangePercent) - parseFloat(b.priceChangePercent))
    .slice(0, 10);

  console.log(`\n📈 PUMPS >25% (short candidates) — ${pumps.length} encontrados:`);
  pumps.forEach(t => {
    const vol = (parseFloat(t.quoteVolume) / 1e6).toFixed(0);
    console.log(`  ${t.symbol.padEnd(16)} +${parseFloat(t.priceChangePercent).toFixed(1)}%  vol:$${vol}M  last:$${t.lastPrice}`);
  });

  console.log(`\n📉 DROPS >-15% (long rebound candidates) — ${drops.length} encontrados:`);
  drops.forEach(t => {
    const vol = (parseFloat(t.quoteVolume) / 1e6).toFixed(0);
    console.log(`  ${t.symbol.padEnd(16)} ${parseFloat(t.priceChangePercent).toFixed(1)}%  vol:$${vol}M  last:$${t.lastPrice}`);
  });
}

main().catch(console.error);
