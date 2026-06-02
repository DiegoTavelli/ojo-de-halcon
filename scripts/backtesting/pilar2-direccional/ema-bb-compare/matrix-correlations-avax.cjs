#!/usr/bin/env node
// Análisis de correlaciones por variable — AVAX únicamente
'use strict';
const fs   = require('fs');
const path = require('path');

const data = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'matrix-signals-v1-2026-06.json'), 'utf8'
)).filter(s => s.symbol === 'AVAXUSDT');

const tp = s => s.result === 'TP' ? 1 : s.result === 'SL' ? 0 : null;

// Métricas base
const resolved = data.filter(s => s.result !== 'TIMEOUT');
const totalTP  = resolved.filter(s => s.result === 'TP').length;
const totalSL  = resolved.filter(s => s.result === 'SL').length;
const baseWR   = (totalTP / (totalTP + totalSL) * 100).toFixed(1);

console.log(`\n${'═'.repeat(72)}`);
console.log(` AVAX — Correlaciones por variable | ${data.length} señales | WR base: ${baseWR}%`);
console.log(`${'═'.repeat(72)}`);

// ─── Helper: stats de un subgrupo ────────────────────────────────────────────
function grp(sigs, label) {
  const r = sigs.filter(s => s.result !== 'TIMEOUT');
  if (!r.length) return `  ${'(vacío)'.padEnd(38)} N=0`;
  const tp = r.filter(s => s.result === 'TP').length;
  const sl = r.filter(s => s.result === 'SL').length;
  const wr = (tp/(tp+sl)*100).toFixed(1);
  const pnl= ((tp*0.01 - sl*0.01)*100).toFixed(1);
  const diff = (parseFloat(wr) - parseFloat(baseWR)).toFixed(1);
  const sign = diff > 0 ? '+' : '';
  return `  ${label.padEnd(38)} N=${String(r.length).padEnd(4)} WR=${wr.padEnd(7)}% PnL=${pnl.padEnd(7)}% Δ=${sign}${diff}%`;
}

// ─── 1. MACD 1h ──────────────────────────────────────────────────────────────
console.log('\n── MACD 1h ──────────────────────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.macd1h_aligned===1),  'MACD1h alineado (growing+dir)'));
console.log(grp(data.filter(s=>s.macd1h_aligned===0),  'MACD1h no alineado'));
console.log(grp(data.filter(s=>s.macd1h_pos===1 && s.dir==='LONG'),  'MACD1h > 0 + LONG'));
console.log(grp(data.filter(s=>s.macd1h_pos===0 && s.dir==='SHORT'), 'MACD1h < 0 + SHORT'));
console.log(grp(data.filter(s=>s.macd1h_pos===1 && s.dir==='SHORT'), 'MACD1h > 0 + SHORT (contra)'));
console.log(grp(data.filter(s=>s.macd1h_pos===0 && s.dir==='LONG'),  'MACD1h < 0 + LONG (contra)'));

// ─── 2. CI ───────────────────────────────────────────────────────────────────
console.log('\n── CI (Choppiness Index) ────────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.ci < 30),         'CI < 30 (muy trending)'));
console.log(grp(data.filter(s=>s.ci >= 30 && s.ci < 35), 'CI 30-35 (fuerte)'));
console.log(grp(data.filter(s=>s.ci >= 35 && s.ci < 38), 'CI 35-38'));
console.log(grp(data.filter(s=>s.ci >= 38 && s.ci < 42), 'CI 38-42 (borderline)'));

// ─── 3. Score T1 ─────────────────────────────────────────────────────────────
console.log('\n── Score T1 (0-4) ───────────────────────────────────────────────────────');
for (let sc = 0; sc <= 4; sc++)
  console.log(grp(data.filter(s=>s.t1_score===sc), `score = ${sc}`));
console.log(grp(data.filter(s=>s.t1_score>=2), 'score ≥ 2'));
console.log(grp(data.filter(s=>s.t1_score>=3), 'score ≥ 3'));

// ─── 4. Squeeze duración ─────────────────────────────────────────────────────
console.log('\n── Duración squeeze (velas) ─────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.sqz_dur===0),           'sqz_dur = 0'));
console.log(grp(data.filter(s=>s.sqz_dur===1),           'sqz_dur = 1'));
console.log(grp(data.filter(s=>s.sqz_dur===2),           'sqz_dur = 2'));
console.log(grp(data.filter(s=>s.sqz_dur>=3&&s.sqz_dur<5),'sqz_dur 3-4'));
console.log(grp(data.filter(s=>s.sqz_dur>=5&&s.sqz_dur<8),'sqz_dur 5-7'));
console.log(grp(data.filter(s=>s.sqz_dur>=8&&s.sqz_dur<12),'sqz_dur 8-11'));
console.log(grp(data.filter(s=>s.sqz_dur>=12),           'sqz_dur ≥ 12'));

// ─── 5. BB %B ────────────────────────────────────────────────────────────────
console.log('\n── BB %B (posición precio en BB 2σ) ────────────────────────────────────');
console.log(grp(data.filter(s=>s.dir==='SHORT'&&s.bb_pct>0.7), 'SHORT + %B > 70% (precio alto)'));
console.log(grp(data.filter(s=>s.dir==='SHORT'&&s.bb_pct>=0.5&&s.bb_pct<=0.7), 'SHORT + %B 50-70%'));
console.log(grp(data.filter(s=>s.dir==='SHORT'&&s.bb_pct<0.5),  'SHORT + %B < 50% (precio bajo)'));
console.log(grp(data.filter(s=>s.dir==='LONG'&&s.bb_pct<0.3),   'LONG  + %B < 30% (precio bajo)'));
console.log(grp(data.filter(s=>s.dir==='LONG'&&s.bb_pct>=0.3&&s.bb_pct<=0.5), 'LONG + %B 30-50%'));
console.log(grp(data.filter(s=>s.dir==='LONG'&&s.bb_pct>0.5),   'LONG  + %B > 50% (precio alto)'));

// ─── 6. EMA50 alineación ─────────────────────────────────────────────────────
console.log('\n── EMA50 alineación ─────────────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.e50_align===1), 'E50 alineado (macro a favor)'));
console.log(grp(data.filter(s=>s.e50_align===0), 'E50 contra'));

// ─── 7. Vol expansión ────────────────────────────────────────────────────────
console.log('\n── Volumen en expansión ─────────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.vol_ratio_exp<0.8),             'vol_exp < 0.8x (muy bajo)'));
console.log(grp(data.filter(s=>s.vol_ratio_exp>=0.8&&s.vol_ratio_exp<1.0), 'vol_exp 0.8-1.0x'));
console.log(grp(data.filter(s=>s.vol_ratio_exp>=1.0&&s.vol_ratio_exp<1.2), 'vol_exp 1.0-1.2x'));
console.log(grp(data.filter(s=>s.vol_ratio_exp>=1.2&&s.vol_ratio_exp<1.5), 'vol_exp 1.2-1.5x'));
console.log(grp(data.filter(s=>s.vol_ratio_exp>=1.5&&s.vol_ratio_exp<2.0), 'vol_exp 1.5-2.0x'));
console.log(grp(data.filter(s=>s.vol_ratio_exp>=2.0),            'vol_exp ≥ 2.0x (spike)'));

// ─── 8. EMA20 slope fuerza ───────────────────────────────────────────────────
console.log('\n── Slope EMA20 (fuerza del slope) ──────────────────────────────────────');
const absSlopes = data.map(s=>Math.abs(s.slope20_pct));
const pct25 = absSlopes.sort((a,b)=>a-b)[Math.floor(absSlopes.length*0.25)];
const pct75 = absSlopes.sort((a,b)=>a-b)[Math.floor(absSlopes.length*0.75)];
console.log(`  (p25=${(pct25*100).toFixed(4)}%  p75=${(pct75*100).toFixed(4)}%)`);
console.log(grp(data.filter(s=>Math.abs(s.slope20_pct)<=pct25), 'slope débil (Q1)'));
console.log(grp(data.filter(s=>Math.abs(s.slope20_pct)>pct25&&Math.abs(s.slope20_pct)<=pct75), 'slope medio (Q2-Q3)'));
console.log(grp(data.filter(s=>Math.abs(s.slope20_pct)>pct75), 'slope fuerte (Q4)'));

// ─── 9. COMBINACIONES DOBLES Y TRIPLES ───────────────────────────────────────
console.log('\n── Combinaciones (todas las variables clave) ───────────────────────────');
console.log(grp(data.filter(s=>s.macd1h_aligned===1&&s.t1_score>=3),          'MACD1h✅ + score≥3'));
console.log(grp(data.filter(s=>s.macd1h_aligned===1&&s.sqz_dur>=5),           'MACD1h✅ + sqz≥5v'));
console.log(grp(data.filter(s=>s.macd1h_aligned===1&&s.e50_align===1),        'MACD1h✅ + E50✅'));
console.log(grp(data.filter(s=>s.ci<35&&s.macd1h_aligned===1),                'CI<35 + MACD1h✅'));
console.log(grp(data.filter(s=>s.macd1h_aligned===1&&s.sqz_dur>=5&&s.e50_align===1), 'MACD1h✅ + sqz≥5v + E50✅'));
console.log(grp(data.filter(s=>s.macd1h_aligned===1&&s.t1_score>=3&&s.e50_align===1),'MACD1h✅ + score≥3 + E50✅'));
console.log(grp(data.filter(s=>s.ci<35&&s.macd1h_aligned===1&&s.sqz_dur>=5),  'CI<35 + MACD1h✅ + sqz≥5v'));

// ─── 10. DIRECCIÓN ───────────────────────────────────────────────────────────
console.log('\n── Por dirección ────────────────────────────────────────────────────────');
console.log(grp(data.filter(s=>s.dir==='SHORT'), 'SHORT'));
console.log(grp(data.filter(s=>s.dir==='LONG'),  'LONG'));
console.log(grp(data.filter(s=>s.dir==='SHORT'&&s.macd1h_aligned===1), 'SHORT + MACD1h✅'));
console.log(grp(data.filter(s=>s.dir==='LONG'&&s.macd1h_aligned===1),  'LONG  + MACD1h✅'));

// ─── 11. CORRELACIÓN PEARSON (outcome binario vs cada variable numérica) ─────
console.log('\n── Correlación Pearson (variable → TP=1/SL=0) ──────────────────────────');
const numVars = ['ci','t1_score','sqz_dur','bb_pct','vol_ratio_exp',
                 'macd1h_hist','macd1h_aligned','e50_align',
                 'slope20_pct','dist_ema_pct','kc_width_pct','bb_width_pct'];

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return NaN;
  const mx = xs.reduce((a,b)=>a+b)/n, my = ys.reduce((a,b)=>a+b)/n;
  let num=0, dx2=0, dy2=0;
  for (let i=0;i<n;i++) { num+=(xs[i]-mx)*(ys[i]-my); dx2+=(xs[i]-mx)**2; dy2+=(ys[i]-my)**2; }
  return dx2&&dy2 ? num/Math.sqrt(dx2*dy2) : 0;
}

const rData = resolved.map(s=>({ ...s, outcome: s.result==='TP'?1:0 }));
const corrs = numVars.map(v => {
  const xs = rData.map(s=>s[v]??0);
  const ys = rData.map(s=>s.outcome);
  return { v, r: pearson(xs,ys) };
}).sort((a,b)=>Math.abs(b.r)-Math.abs(a.r));

for (const { v, r } of corrs) {
  const bar = '█'.repeat(Math.round(Math.abs(r)*20));
  const sign = r > 0 ? '+' : '-';
  console.log(`  ${v.padEnd(20)} r=${sign}${Math.abs(r).toFixed(4)}  ${bar}`);
}

console.log('\n  Nota: Pearson mide correlación lineal. r>0 = más de este valor → más TP.');
console.log('        macd1h_hist puede ser no-lineal (signo importa más que magnitud).\n');
