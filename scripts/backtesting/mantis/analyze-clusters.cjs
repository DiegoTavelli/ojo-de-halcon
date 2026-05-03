const fs = require('fs');
const lines = fs.readFileSync('D:/PROGRAMACION/binance bot/binance-front/public/pilar2/mantis-LABUSDT-v3-backtest.csv','utf8')
  .split('\n').filter(l => l.includes('ENTRY_SIGNAL'));

const sigs = lines.map(l => {
  const c = l.split(',');
  return { dt:c[0], price:+c[2], capa1:+c[5], pat:c[11], conf:+c[12],
           funding:+c[16]*100, dynH:+c[17], winL:+c[18], distrib:c[19],
           maxDown:+c[21], maxUp:+c[22] };
});

let prev = null, cId = 0;
const clusters = {};
sigs.forEach(s => {
  const t = new Date(s.dt.replace(' ', 'T') + 'Z').getTime();
  if (!prev || t - prev.t > 20 * 60 * 1000) cId++;
  s.cluster = cId;
  s.t = t;
  clusters[cId] = (clusters[cId] || 0) + 1;
  prev = s;
});

console.log('=== CLUSTERS (ventana 20min) ===');
Object.entries(clusters).forEach(([id, n]) => {
  const g = sigs.filter(s => s.cluster == id);
  const aD = (g.reduce((a,s) => a + s.maxDown, 0) / g.length).toFixed(1);
  const aU = (g.reduce((a,s) => a + s.maxUp, 0) / g.length).toFixed(1);
  const fund = g[0].funding.toFixed(4);
  const prices = g.map(s => s.price);
  const rng = ((Math.max(...prices) - Math.min(...prices)) / g[0].price * 100).toFixed(1);
  console.log('Cluster ' + id + ': ' + n + ' señales | ' + g[0].dt + ' -> ' + g.at(-1).dt.split(' ')[1] + ' | fund=' + fund + '% | priceRng=' + rng + '% | avgDown=' + aD + '% avgUp=' + aU + '%');
});

console.log('\n=== SEÑALES RIESGOSAS (maxUp > 15%) ===');
sigs.filter(s => s.maxUp > 15).forEach(s => {
  console.log('  ' + s.dt + ' $' + s.price.toFixed(4) + ' maxUp=' + s.maxUp + '% maxDown=' + s.maxDown + '% fund=' + s.funding.toFixed(4) + '%  cluster=' + s.cluster);
});

console.log('\n=== SI FILTRAMOS funding >= 0.18% ===');
const filtered = sigs.filter(s => s.funding >= 0.18);
console.log('Señales restantes: ' + filtered.length);
filtered.forEach(s => console.log('  ' + s.dt + ' $' + s.price.toFixed(4) + ' fund=' + s.funding.toFixed(4) + '% maxDown=' + s.maxDown + '% maxUp=' + s.maxUp + '%'));

console.log('\n=== SI FILTRAMOS cluster >= 3 señales ===');
const bigClusters = Object.entries(clusters).filter(([,n]) => n >= 3).map(([id]) => +id);
const clusterFiltered = sigs.filter(s => bigClusters.includes(s.cluster));
console.log('Señales en clusters grandes: ' + clusterFiltered.length);
clusterFiltered.forEach(s => {
  console.log('  C' + s.cluster + ' | ' + s.dt + ' $' + s.price.toFixed(4) + ' maxDown=' + s.maxDown + '% maxUp=' + s.maxUp + '%');
});
