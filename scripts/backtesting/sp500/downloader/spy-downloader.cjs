/**
 * spy-downloader.cjs
 *
 * Descarga velas 1h y 1d de SPY desde Yahoo Finance v8 API (sin librería).
 * Guarda en formato estándar { t, o, h, l, c, v } compatible con el pipeline IC Matrix.
 *
 * Uso: node spy-downloader.cjs
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const OUT_DIR = path.resolve(__dirname, '../data/spy');
const SYMBOL  = 'SPY';

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const opts = { headers: { 'User-Agent': 'Mozilla/5.0' } };
    https.get(url, opts, res => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`JSON parse error: ${e.message}\n${data.slice(0, 200)}`)); }
      });
    }).on('error', reject);
  });
}

async function downloadInterval(interval, period1Unix, period2Unix) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${SYMBOL}` +
    `?interval=${interval}&period1=${period1Unix}&period2=${period2Unix}&includePrePost=false`;

  const json = await fetchJson(url);
  const result = json?.chart?.result?.[0];
  if (!result) throw new Error(`Sin datos para ${interval}: ${JSON.stringify(json?.chart?.error)}`);

  const ts     = result.timestamp ?? [];
  const q      = result.indicators?.quote?.[0] ?? {};
  const opens  = q.open  ?? [];
  const highs  = q.high  ?? [];
  const lows   = q.low   ?? [];
  const closes = q.close ?? [];
  const vols   = q.volume ?? [];

  const candles = [];
  for (let i = 0; i < ts.length; i++) {
    if (closes[i] == null) continue;
    candles.push({
      t: ts[i] * 1000,
      o: opens[i],
      h: highs[i],
      l: lows[i],
      c: closes[i],
      v: vols[i] ?? 0,
    });
  }
  return candles;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const now      = Math.floor(Date.now() / 1000);
  const p1_1h    = Math.floor(new Date(Date.now() - 720 * 24 * 3600 * 1000).getTime() / 1000);
  const p1_1d    = Math.floor(new Date('2018-01-01').getTime() / 1000);

  console.log(`Descargando ${SYMBOL} 1h (últimos 720 días)...`);
  const c1h = await downloadInterval('1h', p1_1h, now);
  fs.writeFileSync(path.join(OUT_DIR, 'spy_1h.json'), JSON.stringify(c1h, null, 2));
  console.log(`  → ${c1h.length} velas 1h`);

  console.log(`Descargando ${SYMBOL} 1d (desde 2018)...`);
  const c1d = await downloadInterval('1d', p1_1d, now);
  fs.writeFileSync(path.join(OUT_DIR, 'spy_1d.json'), JSON.stringify(c1d, null, 2));
  console.log(`  → ${c1d.length} velas 1d`);

  const fmt = t => new Date(t).toISOString().slice(0, 10);
  console.log(`\nRango 1h: ${fmt(c1h[0].t)} → ${fmt(c1h[c1h.length-1].t)}`);
  console.log(`Rango 1d: ${fmt(c1d[0].t)} → ${fmt(c1d[c1d.length-1].t)}`);
  console.log(`\nListo. Próximo paso: node ../ic-computer/spy-ic-computer.cjs`);
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
