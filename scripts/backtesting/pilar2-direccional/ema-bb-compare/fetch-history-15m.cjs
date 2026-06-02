#!/usr/bin/env node
// Descarga ~13 meses de 15m para cualquier símbolo
'use strict';
const https = require('https');
const fs    = require('fs');
const path  = require('path');

const symbol = process.argv[2];
if (!symbol) { console.error('Uso: node fetch-history-15m.cjs DOTUSDT'); process.exit(1); }

const OUT         = path.join(__dirname, `../colibri/sim/data/${symbol}-15m.json`);
const MAX_PER_REQ = 1500;
const TOTAL       = 37500; // ~13 meses en 15m

function fetchOnce(endTime) {
  return new Promise((resolve, reject) => {
    let url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${MAX_PER_REQ}`;
    if (endTime) url += `&endTime=${endTime}`;
    https.get(url, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve(JSON.parse(d)); }
        catch(e) { reject(new Error(d.slice(0,200))); }
      });
    }).on('error', reject);
  });
}

async function main() {
  process.stdout.write(`${symbol}:`);
  let all = [], endTime;
  while (all.length < TOTAL) {
    const batch = await fetchOnce(endTime);
    if (!Array.isArray(batch) || !batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    process.stdout.write(` ${all.length}`);
    if (all.length >= TOTAL) break;
  }
  const bars = all.slice(-TOTAL).map(r => ({
    openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], isClosed: true
  }));
  fs.writeFileSync(OUT, JSON.stringify(bars));
  const desde = new Date(bars[0].openTime).toISOString().slice(0,10);
  const hasta = new Date(bars[bars.length-1].openTime).toISOString().slice(0,10);
  console.log(`\n  → ${bars.length} velas (${desde} → ${hasta})`);
}
main().catch(console.error);
