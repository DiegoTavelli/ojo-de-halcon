'use strict';
const fs   = require('fs');
const path = require('path');

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; }));
const SYMBOL = args.symbol || 'SOLUSDT';
const tradesPath = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2', `colibri-smcbb-${SYMBOL}-trades.json`);
const raw    = JSON.parse(fs.readFileSync(tradesPath, 'utf8'));
const trades = Array.isArray(raw) ? raw : raw.trades;

function stats(group, label) {
  const w     = group.filter(t => t.pnl > 0).length;
  const total = group.length;
  const wr    = total ? (w / total * 100).toFixed(1) : 'N/A';
  const pnl   = group.reduce((a, t) => a + t.pnl, 0).toFixed(2);
  return `${label.padEnd(32)} N=${String(total).padEnd(4)} WR=${wr.padStart(5)}%  PnL=${pnl >= 0 ? '+' : ''}${pnl}`;
}

const meses = ['', 'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

console.log('\n=== POR HORA UTC (bloques 3h) — COMBINADO ===');
for (let h = 0; h < 24; h += 3) {
  const g = trades.filter(t => t.hourUTC >= h && t.hourUTC < h + 3);
  if (g.length) console.log(stats(g, `${h}h-${h + 3}h UTC`));
}

console.log('\n=== POR MES — COMBINADO ===');
for (let m = 1; m <= 12; m++) {
  const g = trades.filter(t => t.monthUTC === m);
  if (g.length) console.log(stats(g, meses[m]));
}

console.log('\n=== POR VOLUMEN RATIO ===');
[[0, 0.5], [0.5, 1], [1, 1.5], [1.5, 2], [2, 2.5], [2.5, 999]].forEach(([lo, hi]) => {
  const g = trades.filter(t => t.volRatio >= lo && t.volRatio < hi);
  if (g.length) console.log(stats(g, `vol ${lo}-${hi === 999 ? '∞' : hi}x`));
});

console.log('\n=== POR MECHA % (en dirección) ===');
[[0, 20], [20, 40], [40, 60], [60, 100]].forEach(([lo, hi]) => {
  const g = trades.filter(t => t.mechaPct >= lo && t.mechaPct < hi);
  if (g.length) console.log(stats(g, `mecha ${lo}-${hi}%`));
});

console.log('\n=== POR BTC BIAS ===');
['BULLISH', 'BEARISH', 'NEUTRAL'].forEach(b => {
  const g = trades.filter(t => t.btcBias === b);
  if (g.length) console.log(stats(g, `btcBias=${b}`));
});

console.log('\n=== SHORTS POR HORA UTC ===');
for (let h = 0; h < 24; h += 3) {
  const g = trades.filter(t => t.direction === 'SHORT' && t.hourUTC >= h && t.hourUTC < h + 3);
  if (g.length) console.log(stats(g, `${h}h-${h + 3}h`));
}

console.log('\n=== LONGS POR HORA UTC ===');
for (let h = 0; h < 24; h += 3) {
  const g = trades.filter(t => t.direction === 'LONG' && t.hourUTC >= h && t.hourUTC < h + 3);
  if (g.length) console.log(stats(g, `${h}h-${h + 3}h`));
}

console.log('\n=== SHORTS POR MES ===');
for (let m = 1; m <= 12; m++) {
  const g = trades.filter(t => t.direction === 'SHORT' && t.monthUTC === m);
  if (g.length) console.log(stats(g, meses[m]));
}

console.log('\n=== LONGS POR MES ===');
for (let m = 1; m <= 12; m++) {
  const g = trades.filter(t => t.direction === 'LONG' && t.monthUTC === m);
  if (g.length) console.log(stats(g, meses[m]));
}

console.log('\n=== SHORTS: BTC BIAS + HORA (cruces criticos) ===');
['BULLISH', 'BEARISH', 'NEUTRAL'].forEach(b => {
  for (let h = 0; h < 24; h += 6) {
    const g = trades.filter(t => t.direction === 'SHORT' && t.btcBias === b && t.hourUTC >= h && t.hourUTC < h + 6);
    if (g.length >= 5) console.log(stats(g, `SHORT btc=${b} ${h}h-${h + 6}h`));
  }
});

console.log('\n=== RSI 15m en el momento de entrada (losers) ===');
[[0, 30], [30, 40], [40, 50], [50, 60], [60, 70], [70, 80], [80, 100]].forEach(([lo, hi]) => {
  const g = trades.filter(t => t.rsi15m >= lo && t.rsi15m < hi);
  if (g.length) console.log(stats(g, `rsi15m ${lo}-${hi}`));
});
