#!/usr/bin/env node
'use strict';
const https = require('https');
const fs    = require('fs');
const path  = require('path');

const OUT = path.join(__dirname, '../colibri/sim/data/DOTUSDT-15m.json');
const MAX_PER_REQ = 1500;
const TOTAL = 6000; // ~62 days — suficiente para comparar

function fetchOnce(endTime) {
  return new Promise((resolve, reject) => {
    let url = `https://fapi.binance.com/fapi/v1/klines?symbol=DOTUSDT&interval=15m&limit=${MAX_PER_REQ}`;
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
  console.log('Descargando DOTUSDT 15m...');
  let all = [], endTime;
  const batches = Math.ceil(TOTAL / MAX_PER_REQ);
  for (let b = 0; b < batches; b++) {
    const batch = await fetchOnce(endTime);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    process.stdout.write(` ${all.length}`);
  }
  const bars = all.slice(-TOTAL).map(r => ({
    openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], isClosed: true
  }));
  fs.writeFileSync(OUT, JSON.stringify(bars));
  const desde = new Date(bars[0].openTime).toISOString().slice(0,10);
  const hasta = new Date(bars[bars.length-1].openTime).toISOString().slice(0,10);
  console.log(`\nGuardado: ${bars.length} velas (${desde} → ${hasta})\n`);
}
main().catch(console.error);
