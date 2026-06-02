'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Colibrí — Early BB Touch v2 — Comparación NEAR vs STRICT  (2026-06-02)
//
// Compara dos variantes del early touch signal:
//   V_NEAR:   sqz≥6 + MACD 1h aligned + precio dentro 0.95% de BB (CROSS+NEAR)
//   V_STRICT: sqz≥6 + MACD 1h aligned + precio cruza BB (como modelo productivo)
//
// Excluye: ENA (descartado), FTM (sin datos válidos)
// ─────────────────────────────────────────────────────────────────────────────

const fs   = require('fs');
const path = require('path');

const SYMBOLS = [
  'AVAXUSDT', 'APTUSDT', 'INJUSDT', 'OPUSDT',
  'PENDLEUSDT', 'ATOMUSDT', 'WLDUSDT', 'LDOUSDT',
  'SOLUSDT', 'LINKUSDT', 'DOTUSDT', 'SUIUSDT',
  'NEARUSDT', 'TIAUSDT', 'SEIUSDT',
  'RUNEUSDT', 'STXUSDT', 'ARBUSDT',
];

const DATA_DIR  = path.join(__dirname, '../colibri/sim/data');
const BB_LEN    = 20;
const BB_MULT   = 2.0;
const KC_ATR_P  = 20;
const KC_MULT   = 1.5;
const CI_LEN    = 14;
const CI_THR    = 45;
const SQZ_MIN_V = 6;
const TOUCH_PCT = 0.0095;
const TP_PCT    = 0.01;
const SL_PCT    = 0.01;
const MAX_BARS  = 96;

// ── MATH ─────────────────────────────────────────────────────────────────────
function ema(arr, p) {
  const k = 2 / (p + 1), out = [...arr];
  for (let i = 1; i < arr.length; i++) out[i] = arr[i] * k + out[i-1] * (1-k);
  return out;
}
function sma(arr, p) {
  const out = new Array(arr.length).fill(NaN);
  for (let i = p-1; i < arr.length; i++) {
    let s = 0; for (let j = i-p+1; j <= i; j++) s += arr[j]; out[i] = s/p;
  }
  return out;
}
function stdev(arr, p) {
  const m = sma(arr, p), out = new Array(arr.length).fill(NaN);
  for (let i = p-1; i < arr.length; i++) {
    let s = 0; for (let j = i-p+1; j <= i; j++) s += (arr[j]-m[i])**2; out[i] = Math.sqrt(s/p);
  }
  return out;
}
function atr(h, l, c, p) {
  const tr = c.map((v,i) => i===0 ? h[i]-l[i] : Math.max(h[i]-l[i], Math.abs(h[i]-c[i-1]), Math.abs(l[i]-c[i-1])));
  return ema(tr, p);
}
function ci(h, l, c, p) {
  const out = new Array(c.length).fill(50);
  for (let i = p-1; i < c.length; i++) {
    let trSum = 0;
    for (let j = i-p+1; j <= i; j++) {
      const pv = j===0 ? c[j] : c[j-1];
      trSum += Math.max(h[j]-l[j], Math.abs(h[j]-pv), Math.abs(l[j]-pv));
    }
    const rng = Math.max(...h.slice(i-p+1,i+1)) - Math.min(...l.slice(i-p+1,i+1));
    out[i] = rng > 0 ? Math.max(0, Math.min(100, 100*Math.log10(trSum/rng)/Math.log10(p))) : 50;
  }
  return out;
}
function macd1h(bars) {
  const buckets = new Map();
  for (const b of bars) {
    const k = Math.floor(b.t/3600000)*3600000;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(b.c);
  }
  const keys = [...buckets.keys()].sort((a,b)=>a-b);
  const cls  = keys.map(k => { const v = buckets.get(k); return v[v.length-1]; });
  const fast = ema(cls, 12), slow = ema(cls, 26);
  const line = fast.map((f,i)=>f-slow[i]);
  const sig  = ema(line, 9);
  const hist = line.map((m,i)=>m-sig[i]);
  const byKey = new Map(), prevKey = new Map();
  keys.forEach((k,i) => { byKey.set(k, hist[i]); prevKey.set(k, i>0?hist[i-1]:NaN); });
  return bars.map(b => {
    const k = Math.floor(b.t/3600000)*3600000;
    return { h: byKey.get(k)??NaN, p: prevKey.get(k)??NaN };
  });
}

// ── SIMULATE ─────────────────────────────────────────────────────────────────
function simulate(bars, entry, dir) {
  const tp = dir==='SHORT' ? entry*(1-TP_PCT) : entry*(1+TP_PCT);
  const sl = dir==='SHORT' ? entry*(1+SL_PCT) : entry*(1-SL_PCT);
  for (let j = 1; j <= MAX_BARS && entry+j < bars.length; j++) {
    const b = bars[entry+j];
    if (dir==='SHORT') {
      if (b.l <= tp) return 'TP';
      if (b.h >= sl) return 'SL';
    } else {
      if (b.h >= tp) return 'TP';
      if (b.l <= sl) return 'SL';
    }
  }
  return 'OPEN';
}

// ── MAIN ─────────────────────────────────────────────────────────────────────
const near_results   = [];
const strict_results = [];

for (const sym of SYMBOLS) {
  const file = path.join(DATA_DIR, `${sym}-15m.json`);
  if (!fs.existsSync(file)) { console.log(`SKIP ${sym}`); continue; }

  const raw  = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isArr = Array.isArray(raw[0]);
  const bars = raw.map(b => isArr
    ? { t: b[0], o:+b[1], h:+b[2], l:+b[3], c:+b[4], v:+b[5] }
    : { t: b.openTime, o:+b.open, h:+b.high, l:+b.low, c:+b.close, v:+b.volume }
  );

  const closes = bars.map(b=>b.c), highs=bars.map(b=>b.h), lows=bars.map(b=>b.l), vols=bars.map(b=>b.v);
  const bbMid=sma(closes,BB_LEN), bbDev=stdev(closes,BB_LEN);
  const bbUp=bbMid.map((m,i)=>m+BB_MULT*bbDev[i]);
  const bbDn=bbMid.map((m,i)=>m-BB_MULT*bbDev[i]);
  const em20=ema(closes,20), atrV=atr(highs,lows,closes,KC_ATR_P);
  const kcUp=em20.map((e,i)=>e+KC_MULT*atrV[i]);
  const kcDn=em20.map((e,i)=>e-KC_MULT*atrV[i]);
  const sqzOn=bbUp.map((u,i)=>u<=kcUp[i]&&bbDn[i]>=kcDn[i]);
  const ciV=ci(highs,lows,closes,CI_LEN);
  const mh=macd1h(bars);

  const sqzDur=new Array(bars.length).fill(0);
  let dur=0;
  for (let i=0; i<bars.length; i++) {
    sqzDur[i] = sqzOn[i] ? ++dur : (dur=0);
  }

  const lastTouch = {
    NEAR:   { SHORT: -999, LONG: -999 },
    STRICT: { SHORT: -999, LONG: -999 }
  };

  const start = Math.max(CI_LEN,BB_LEN,KC_ATR_P)+1;
  for (let i=start; i<bars.length-MAX_BARS; i++) {
    // Nuevo squeeze: resetear anti-spam por dirección
    if (sqzOn[i] && !sqzOn[i-1]) {
      lastTouch.NEAR.SHORT   = -999; lastTouch.NEAR.LONG   = -999;
      lastTouch.STRICT.SHORT = -999; lastTouch.STRICT.LONG = -999;
    }
    if (!sqzOn[i] || ciV[i]>=CI_THR || sqzDur[i]<SQZ_MIN_V) continue;
    if (isNaN(bbUp[i])||isNaN(bbDn[i])) continue;

    const mhV=mh[i].h, mhP=mh[i].p;
    const m1hBull=!isNaN(mhV)&&mhV>0&&mhV>mhP;
    const m1hBear=!isNaN(mhV)&&mhV<0&&mhV<mhP;

    for (const dir of ['SHORT','LONG']) {
      const aligned = dir==='SHORT' ? m1hBear : m1hBull;
      if (!aligned) continue;

      const crossShort = highs[i] >= bbUp[i];
      const crossLong  = lows[i]  <= bbDn[i];
      const nearShort  = highs[i] >= bbUp[i]*(1-TOUCH_PCT);
      const nearLong   = lows[i]  <= bbDn[i]*(1+TOUCH_PCT);

      const isCross = dir==='SHORT' ? crossShort : crossLong;
      const isNear_ = dir==='SHORT' ? nearShort  : nearLong;

      // V_NEAR: cualquier touch
      if (isNear_ && i-lastTouch.NEAR[dir]>=4) {
        lastTouch.NEAR[dir]=i;
        const outcome=simulate(bars,i,dir);
        near_results.push({ symbol:sym, dir, sqz_dur:sqzDur[i], ci14:+ciV[i].toFixed(1), touch:isCross?'CROSS':'NEAR', outcome, pnl:outcome==='TP'?1:outcome==='SL'?-1:0 });
      }
      // V_STRICT: solo cross
      if (isCross && i-lastTouch.STRICT[dir]>=4) {
        lastTouch.STRICT[dir]=i;
        const outcome=simulate(bars,i,dir);
        strict_results.push({ symbol:sym, dir, sqz_dur:sqzDur[i], ci14:+ciV[i].toFixed(1), outcome, pnl:outcome==='TP'?1:outcome==='SL'?-1:0 });
      }
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
function stats(arr) {
  const n=arr.length, w=arr.filter(r=>r.outcome==='TP').length;
  const pnl=arr.reduce((s,r)=>s+r.pnl,0);
  return { n, wr: n>0?(w/n*100).toFixed(1):'0', pnl };
}

function printTable(label, results) {
  const g=stats(results);
  console.log(`\n${'─'.repeat(70)}`);
  console.log(`${label}`);
  console.log(`Total: ${g.n} señales | WR: ${g.wr}% | PnL: ${g.pnl>0?'+':''}${g.pnl}`);
  console.log(`${'─'.repeat(70)}`);
  console.log(`${'Symbol'.padEnd(12)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL'.padStart(6)} ${'LONG WR'.padStart(8)} ${'SHORT WR'.padStart(9)}`);
  console.log('-'.repeat(50));

  const syms = [...new Set(results.map(r=>r.symbol))].sort();
  for (const sym of syms) {
    const arr=results.filter(r=>r.symbol===sym);
    const {n,wr,pnl}=stats(arr);
    const la=arr.filter(r=>r.dir==='LONG'),  lw=la.length>0?(la.filter(r=>r.outcome==='TP').length/la.length*100).toFixed(1):'-';
    const sa=arr.filter(r=>r.dir==='SHORT'), sw=sa.length>0?(sa.filter(r=>r.outcome==='TP').length/sa.length*100).toFixed(1):'-';
    console.log(`${sym.replace('USDT','').padEnd(12)} ${String(n).padStart(5)} ${wr.padStart(6)} ${String(pnl).padStart(6)} ${lw.padStart(8)} ${sw.padStart(9)}`);
  }

  // Dir breakdown
  const lg=results.filter(r=>r.dir==='LONG'),  lgs=stats(lg);
  const sg=results.filter(r=>r.dir==='SHORT'), sgs=stats(sg);
  console.log(`\n  LONG:  N=${lgs.n} WR=${lgs.wr}% PnL=${lgs.pnl}`);
  console.log(`  SHORT: N=${sgs.n} WR=${sgs.wr}% PnL=${sgs.pnl}`);

  // sqz dur
  console.log(`\n  Squeeze duration:`);
  for (const [lbl,fn] of [['6-10v',r=>r.sqz_dur>=6&&r.sqz_dur<=10],['11-20v',r=>r.sqz_dur>=11&&r.sqz_dur<=20],['>20v',r=>r.sqz_dur>20]]) {
    const a=results.filter(fn), {n,wr}=stats(a);
    if(n>0) console.log(`    sqz ${lbl}: N=${n} WR=${wr}%`);
  }
}

printTable('V_NEAR  — sqz≥6 + MACD1h✅ + CROSS y NEAR (touch 0.95%)', near_results);
printTable('V_STRICT — sqz≥6 + MACD1h✅ + CROSS only (precio cruza BB)', strict_results);

// Comparación directa por símbolo
console.log(`\n${'═'.repeat(70)}`);
console.log('COMPARACIÓN DIRECTA por símbolo — WR%  (NEAR vs STRICT)');
console.log(`${'═'.repeat(70)}`);
console.log(`${'Symbol'.padEnd(12)} ${'NEAR N'.padStart(7)} ${'NEAR WR'.padStart(8)} ${'STRICT N'.padStart(9)} ${'STRICT WR'.padStart(10)} ${'Delta'.padStart(7)}`);
console.log('-'.repeat(56));

const syms = [...new Set([...near_results,...strict_results].map(r=>r.symbol))].sort();
for (const sym of syms) {
  const n_=near_results.filter(r=>r.symbol===sym),   ns=stats(n_);
  const s_=strict_results.filter(r=>r.symbol===sym), ss=stats(s_);
  const delta = ss.n>0&&ns.n>0 ? (+ss.wr - +ns.wr).toFixed(1) : '-';
  const dStr  = delta!=='-' ? (parseFloat(delta)>=0?'+':'')+delta : '-';
  console.log(`${sym.replace('USDT','').padEnd(12)} ${String(ns.n).padStart(7)} ${ns.wr.padStart(8)} ${String(ss.n).padStart(9)} ${ss.wr.padStart(10)} ${dStr.padStart(7)}`);
}

// Guardar ambos datasets
fs.writeFileSync(path.join(__dirname,'early-near-v2-2026-06.json'),   JSON.stringify(near_results, null,2));
fs.writeFileSync(path.join(__dirname,'early-strict-v2-2026-06.json'), JSON.stringify(strict_results, null,2));
console.log(`\nJSON guardados: early-near-v2 (${near_results.length}) | early-strict-v2 (${strict_results.length})`);
