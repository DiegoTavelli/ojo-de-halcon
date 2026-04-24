#!/usr/bin/env node
// Calcula PnL de bots de grid desde una fecha dada, leyendo el CSV exportado de Binance.
// Uso: node scripts/pnl-report.cjs [ruta-csv] [fecha-desde YYYY-MM-DD] [simbolos...]
// Ej:  node scripts/pnl-report.cjs data/bot-reports/xxx.csv 2026-04-15 SOLUSDT ADAUSDT

const fs   = require('fs');
const path = require('path');

const [,, csvFile = 'data/bot-reports/58a5de4e-3f8e-11f1-bc53-0e7c2122f427-1.csv',
          fromDate = '2026-04-15',
          ...symbols] = process.argv;

const targetSymbols = symbols.length ? symbols : ['SOLUSDT', 'ADAUSDT'];
const fromMs = new Date(fromDate + 'Z').getTime();

// --- leer CSV ---
const raw = fs.readFileSync(path.resolve(csvFile), 'utf8');
const lines = raw.split('\n').filter(Boolean);

// parsear header
const header = lines[0].replace(/"/g, '').split(',');
const idx = (col) => header.indexOf(col);
const I = {
  time:    idx('Time(UTC)'),
  symbol:  idx('Symbol'),
  side:    idx('Side'),
  strategy:idx('Strategy Id'),
  avgPx:   idx('Average Price'),
  execAmt: idx('Executed Amount'),
  execQty: idx('Executed Quote Amount'),
  status:  idx('Status'),
  updateTime: idx('Update Time'),
};

// --- filtrar órdenes FILLED desde fromDate por los símbolos objetivo ---
const bySymbol = {};
for (const sym of targetSymbols) bySymbol[sym] = { buys: 0, sells: 0, cycles: 0, strategies: new Set() };

for (let i = 1; i < lines.length; i++) {
  const cols = lines[i].replace(/"/g, '').split(',');
  const symbol = cols[I.symbol];
  if (!targetSymbols.includes(symbol)) continue;
  if (cols[I.status] !== 'FILLED') continue;

  // usar Update Time (cuando se ejecutó) para el filtro de fecha
  const execTime = new Date(cols[I.updateTime] + 'Z').getTime();
  if (execTime < fromMs) continue;

  const quoteAmt = parseFloat(cols[I.execQty]) || 0;
  const side     = cols[I.side];
  const stratId  = cols[I.strategy];

  bySymbol[symbol].strategies.add(stratId);
  if (side === 'BUY')  bySymbol[symbol].buys  += quoteAmt;
  if (side === 'SELL') bySymbol[symbol].sells += quoteAmt;
  if (side === 'SELL') bySymbol[symbol].cycles++;  // 1 ciclo completo = 1 venta emparejada
}

// --- reporte ---
console.log(`\n${'═'.repeat(52)}`);
console.log(` PnL BOTS GRID — desde ${fromDate}`);
console.log(`${'═'.repeat(52)}`);

let totalPnl = 0;
for (const sym of targetSymbols) {
  const d = bySymbol[sym];
  const pnl = d.sells - d.buys;
  totalPnl += pnl;
  const sign = pnl >= 0 ? '+' : '';
  console.log(`\n ${sym}`);
  console.log(`   Estrategias: ${[...d.strategies].join(', ') || '—'}`);
  console.log(`   Ventas ejecutadas (ciclos): ${d.cycles}`);
  console.log(`   SELL total:  $${d.sells.toFixed(2)}`);
  console.log(`   BUY total:   $${d.buys.toFixed(2)}`);
  console.log(`   PnL bruto:   ${sign}$${pnl.toFixed(2)}`);
  if (d.cycles > 0) {
    console.log(`   Por ciclo:   ~$${(pnl / d.cycles).toFixed(3)}`);
  }
}

console.log(`\n${'─'.repeat(52)}`);
const totalSign = totalPnl >= 0 ? '+' : '';
console.log(` TOTAL combinado: ${totalSign}$${totalPnl.toFixed(2)} USDT`);
console.log(`${'═'.repeat(52)}\n`);
