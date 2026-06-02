#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB Matrix Backtest v3 — 10 símbolos | CI≤45 | Score≥2 — 2026-06
//
// CAMBIOS vs v1:
//   CI_TREND: 42 → 45  (más señales, régimen menos estricto)
//   SYMBOLS: todos (SOL AVAX DOT LINK APT NEAR SUI)
//   Reporte: por score (≥0,1,2,3,4) + por MACD1h + combinaciones clave
//   Export: JSON con todas las variables para análisis posterior
// ─────────────────────────────────────────────────────────────────────────────

'use strict';
const fs   = require('fs');
const path = require('path');

const SYMBOLS = ['SOLUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','NEARUSDT','SUIUSDT','INJUSDT','TIAUSDT','OPUSDT','ARBUSDT','FTMUSDT','ENAUSDT','SEIUSDT','ATOMUSDT','PENDLEUSDT'];
const DATA_DIR = path.join(__dirname, '../colibri/sim/data');

const TP_PCT       = 0.020;
const SL_PCT       = 0.020;
const MAX_BARS     = 50;
const COOLDOWN     = 3;

const BB_LEN       = 20;
const BB_MULT      = 2.0;
const BB_MULT3     = 3.0;
const KC_LEN       = 20;
const KC_MULT      = 1.5;
const KC_ATR_P     = 20;
const CI_P         = 14;
const CI_TREND     = 45;   // ← subido de 42 a 45
const CI_STRONG    = 35;
const EMA20_P      = 20;
const EMA50_P      = 50;
const ATR_P        = 14;
const SQZ_MIN_BARS = 5;
const VOL_EXP_THR  = 1.2;
const MACD_FAST    = 12;
const MACD_SLOW    = 26;
const MACD_SIG     = 9;

function loadBars(symbol) {
  const file = path.join(DATA_DIR, `${symbol}-15m.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).map(r => ({
    t: r.openTime, o: +r.open, h: +r.high, l: +r.low, c: +r.close, v: +r.volume,
  }));
}

function emaArr(arr, p) {
  const k = 2/(p+1), out = new Array(arr.length).fill(NaN);
  if (arr.length < p) return out;
  let s = 0; for (let i=0;i<p;i++) s+=arr[i]; out[p-1]=s/p;
  for (let i=p;i<arr.length;i++) out[i]=arr[i]*k+out[i-1]*(1-k);
  return out;
}
function smaVal(arr,p,i) { if(i<p-1)return NaN; let s=0;for(let j=i-p+1;j<=i;j++)s+=arr[j];return s/p; }
function stdevVal(arr,p,i) { const m=smaVal(arr,p,i);if(isNaN(m))return NaN;let s=0;for(let j=i-p+1;j<=i;j++)s+=(arr[j]-m)**2;return Math.sqrt(s/p); }
function atrVal(bars,p,i) { if(i<p)return NaN;let s=0;for(let j=i-p+1;j<=i;j++)s+=Math.max(bars[j].h-bars[j].l,Math.abs(bars[j].h-bars[j-1].c),Math.abs(bars[j].l-bars[j-1].c));return s/p; }
function ciVal(bars,p,i) {
  if(i<p)return 50;
  let tr=0;for(let j=i-p+1;j<=i;j++)tr+=Math.max(bars[j].h-bars[j].l,Math.abs(bars[j].h-bars[j-1].c),Math.abs(bars[j].l-bars[j-1].c));
  const hh=Math.max(...bars.slice(i-p+1,i+1).map(b=>b.h)),ll=Math.min(...bars.slice(i-p+1,i+1).map(b=>b.l));
  return hh===ll?50:Math.max(0,Math.min(100,100*Math.log10(tr/(hh-ll))/Math.log10(p)));
}

function resampleTo1h(bars) {
  const m=new Map();
  for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!m.has(k))m.set(k,{t:k,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v});else{const h=m.get(k);h.h=Math.max(h.h,b.h);h.l=Math.min(h.l,b.l);h.c=b.c;h.v+=b.v;}}
  return [...m.values()].sort((a,b)=>a.t-b.t);
}
function build1hLookup(bars,bars1h) {
  const lk=new Array(bars.length);let h=0;
  for(let i=0;i<bars.length;i++){const k=Math.floor(bars[i].t/3600000)*3600000;while(h<bars1h.length-1&&bars1h[h].t<k)h++;lk[i]=h;}
  return lk;
}
function computeMACDHist(closes) {
  const fast=emaArr(closes,MACD_FAST),slow=emaArr(closes,MACD_SLOW);
  const ml=closes.map((_,i)=>isNaN(fast[i])||isNaN(slow[i])?NaN:fast[i]-slow[i]);
  const sig=emaArr(ml.map(v=>isNaN(v)?0:v),MACD_SIG);
  return ml.map((v,i)=>isNaN(v)||isNaN(sig[i])?NaN:v-sig[i]);
}

function sim(bars,idx,dir) {
  const entry=bars[idx].c;
  const tp=dir==='SHORT'?entry*(1-TP_PCT):entry*(1+TP_PCT);
  const sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT);
  for(let i=idx+1;i<bars.length&&i<=idx+MAX_BARS;i++){
    if(dir==='SHORT'){if(bars[i].l<=tp)return{result:'TP',bars:i-idx};if(bars[i].h>=sl)return{result:'SL',bars:i-idx};}
    else{if(bars[i].h>=tp)return{result:'TP',bars:i-idx};if(bars[i].l<=sl)return{result:'SL',bars:i-idx};}
  }
  return{result:'TIMEOUT',bars:MAX_BARS};
}

function buildSignals(bars,symbol) {
  const closes=bars.map(b=>b.c);
  const bars1h=resampleTo1h(bars),closes1h=bars1h.map(b=>b.c);
  const macdH1h=computeMACDHist(closes1h);
  const lk1h=build1hLookup(bars,bars1h);
  const e20arr=emaArr(closes,EMA20_P),e50arr=emaArr(closes,EMA50_P);
  const WARMUP=Math.max(BB_LEN,EMA20_P,EMA50_P,ATR_P,CI_P,KC_LEN,MACD_SLOW*4)+20;
  const signals=[];let lastS=-99,lastL=-99;

  for(let i=WARMUP;i<bars.length-MAX_BARS-1;i++){
    const bb_mid=smaVal(closes,BB_LEN,i),bb_dev=stdevVal(closes,BB_LEN,i);
    if(isNaN(bb_mid)||isNaN(bb_dev))continue;
    const bb_up=bb_mid+BB_MULT*bb_dev,bb_dn=bb_mid-BB_MULT*bb_dev;
    const bb_up3=bb_mid+BB_MULT3*bb_dev,bb_dn3=bb_mid-BB_MULT3*bb_dev;
    const bb_pct=(closes[i]-bb_dn)/(bb_up-bb_dn);
    const bb_width_pct=(bb_up-bb_dn)/bb_mid;

    const e20=e20arr[i];
    const kc_atr=atrVal(bars,KC_ATR_P,i);if(isNaN(kc_atr))continue;
    const kc_up=e20+KC_MULT*kc_atr,kc_dn=e20-KC_MULT*kc_atr;
    const sqz_on=bb_up<=kc_up&&bb_dn>=kc_dn;

    // sqz_on[i-1]
    const bbu1=smaVal(closes,BB_LEN,i-1)+BB_MULT*stdevVal(closes,BB_LEN,i-1);
    const bbd1=smaVal(closes,BB_LEN,i-1)-BB_MULT*stdevVal(closes,BB_LEN,i-1);
    const ka1=atrVal(bars,KC_ATR_P,i-1);
    if(isNaN(ka1))continue;
    const sqz_on1=bbu1<=(e20arr[i-1]+KC_MULT*ka1)&&bbd1>=(e20arr[i-1]-KC_MULT*ka1);
    if(!(!sqz_on&&sqz_on1))continue; // solo en sqz_end_ttm

    // Duración
    let sqz_dur=0;
    for(let j=i-1;j>=i-60;j--){
      const buj=smaVal(closes,BB_LEN,j)+BB_MULT*stdevVal(closes,BB_LEN,j);
      const bdj=smaVal(closes,BB_LEN,j)-BB_MULT*stdevVal(closes,BB_LEN,j);
      const kaj=atrVal(bars,KC_ATR_P,j);if(isNaN(kaj))break;
      if(buj<=e20arr[j]+KC_MULT*kaj&&bdj>=e20arr[j]-KC_MULT*kaj)sqz_dur++;else break;
    }

    const ci=ciVal(bars,CI_P,i);
    if(ci>=CI_TREND)continue;
    const ci_cat=ci<CI_STRONG?'fuerte':'trending';

    const e20b=e20arr[i-3],e50=e50arr[i];
    if(isNaN(e20)||isNaN(e20b)||isNaN(e50))continue;
    const slope=(e20-e20b)/e20b;
    const slope_up=slope>0.0001,slope_dn=slope<-0.0001;
    if(!slope_up&&!slope_dn)continue;

    const h1i=lk1h[i];
    const mh1h=macdH1h[h1i]??NaN,mh1hp=macdH1h[h1i-1]??NaN;
    const macd1h_bull=!isNaN(mh1h)&&mh1h>0&&mh1h>mh1hp;
    const macd1h_bear=!isNaN(mh1h)&&mh1h<0&&mh1h<mh1hp;
    const macd1h_pos=!isNaN(mh1h)&&mh1h>0;

    const vol_sma=smaVal(bars.map(b=>b.v),20,i);
    const vol_ratio=bars[i].v/vol_sma;
    const vol_break=vol_ratio>=VOL_EXP_THR;

    const s_ci=ci<CI_STRONG?1:0;
    const s_sqz=sqz_dur>=SQZ_MIN_BARS?1:0;
    const s_vol=vol_break?1:0;

    for(const dir of['SHORT','LONG']){
      if(dir==='SHORT'&&!slope_dn)continue;
      if(dir==='LONG'&&!slope_up)continue;
      const last=dir==='SHORT'?lastS:lastL;
      if(i-last<COOLDOWN)continue;

      const s_m1h=(dir==='SHORT'&&macd1h_bear)||(dir==='LONG'&&macd1h_bull)?1:0;
      const t1_score=s_ci+s_sqz+s_vol+s_m1h;

      const {result,bars:bars_to}=sim(bars,i,dir);
      const hourUTC=new Date(bars[i].t).getUTCHours();
      const monthUTC=new Date(bars[i].t).getUTCMonth()+1;
      const dowUTC=new Date(bars[i].t).getUTCDay();

      signals.push({
        symbol,ts:new Date(bars[i].t).toISOString().slice(0,16),dir,
        bb_pct:+bb_pct.toFixed(4),bb_width_pct:+bb_width_pct.toFixed(4),
        sqz_dur,ci:+ci.toFixed(1),ci_cat,
        slope_pct:+slope.toFixed(6),
        e50_align:dir==='SHORT'?(e20<e50?1:0):(e20>e50?1:0),
        macd1h_hist:+mh1h.toFixed(6),macd1h_dir:macd1h_bull?'bull':macd1h_bear?'bear':'neut',
        macd1h_pos:macd1h_pos?1:0,macd1h_aligned:s_m1h,
        vol_ratio:+vol_ratio.toFixed(3),
        t1_score,s_ci,s_sqz,s_vol,s_macd1h:s_m1h,
        hourUTC,monthUTC,dowUTC,
        result,bars_to,
      });
      if(dir==='SHORT')lastS=i;else lastL=i;
    }
  }
  return signals;
}

function grp(sigs,label,baseWR){
  const r=sigs.filter(s=>s.result!=='TIMEOUT');
  if(!r.length)return null;
  const tp=r.filter(s=>s.result==='TP').length,sl=r.filter(s=>s.result==='SL').length;
  const n=tp+sl;
  const wr=n?+(tp/n*100).toFixed(1):0;
  const pnl=+((tp*TP_PCT-sl*SL_PCT)*100).toFixed(1);
  const d=baseWR!=null?(wr-baseWR).toFixed(1):null;
  return{label,N:sigs.length,tp,sl,wr,pnl,avgBars:+(r.reduce((a,s)=>a+s.bars_to,0)/r.length).toFixed(1),d};
}

function printRow(g,pad=32){
  if(!g){console.log(`  ${'—'.padEnd(pad)} sin datos`);return;}
  const d=g.d!=null?(g.d>0?`Δ+${g.d}%`:`Δ${g.d}%`):'';
  console.log(`  ${g.label.padEnd(pad)} N=${String(g.N).padEnd(5)} WR=${String(g.wr+'%').padEnd(8)} PnL=${String(g.pnl+'%').padEnd(8)} ${d}`);
}

const allSigs=[];

console.log('\n'+'═'.repeat(76));
console.log(' EMA+BB Matrix v3 — 16 símbolos | CI≤45 | TP2%/SL2% | ~13 meses 15m');
console.log('═'.repeat(76));

const symSummary=[];

for(const sym of SYMBOLS){
  const bars=loadBars(sym);
  if(!bars){console.log(`\n${sym}: sin datos — skip`);continue;}
  const desde=new Date(bars[0].t).toISOString().slice(0,10);
  const hasta=new Date(bars[bars.length-1].t).toISOString().slice(0,10);
  console.log(`\n${'═'.repeat(76)}\n  ${sym}  (${bars.length} velas | ${desde} → ${hasta})\n${'═'.repeat(76)}`);

  const sigs=buildSignals(bars,sym);
  allSigs.push(...sigs);
  const res=sigs.filter(s=>s.result!=='TIMEOUT');
  const tp=res.filter(s=>s.result==='TP').length,sl=res.filter(s=>s.result==='SL').length;
  const baseWR=+(tp/(tp+sl)*100).toFixed(1);
  const perMonth=(sigs.length/13).toFixed(1);

  console.log(`\n  Total: ${sigs.length} señales (${perMonth}/mes) | SHORT:${sigs.filter(s=>s.dir==='SHORT').length} LONG:${sigs.filter(s=>s.dir==='LONG').length} | WR base: ${baseWR}%`);

  console.log('\n  — Score T1:');
  [0,1,2,3,4].forEach(sc=>printRow(grp(sigs.filter(s=>s.t1_score===sc),`score=${sc}`,baseWR)));
  printRow(grp(sigs.filter(s=>s.t1_score>=2),'score≥2',baseWR));
  printRow(grp(sigs.filter(s=>s.t1_score>=3),'score≥3',baseWR));

  console.log('\n  — MACD 1h:');
  printRow(grp(sigs.filter(s=>s.macd1h_aligned===1),'MACD1h alineado',baseWR));
  printRow(grp(sigs.filter(s=>s.macd1h_aligned===0),'MACD1h no alineado',baseWR));
  printRow(grp(sigs.filter(s=>s.dir==='LONG'&&s.macd1h_pos===1),'LONG + MACD1h>0',baseWR));
  printRow(grp(sigs.filter(s=>s.dir==='SHORT'&&s.macd1h_pos===0),'SHORT + MACD1h<0',baseWR));
  printRow(grp(sigs.filter(s=>s.dir==='LONG'&&s.macd1h_pos===0),'LONG + MACD1h<0 (contra)',baseWR));
  printRow(grp(sigs.filter(s=>s.dir==='SHORT'&&s.macd1h_pos===1),'SHORT + MACD1h>0 (contra)',baseWR));

  console.log('\n  — Combinaciones:');
  printRow(grp(sigs.filter(s=>s.macd1h_aligned===1&&s.t1_score>=3),'MACD1h✅+score≥3',baseWR));
  printRow(grp(sigs.filter(s=>s.macd1h_aligned===1&&s.t1_score>=2),'MACD1h✅+score≥2',baseWR));
  printRow(grp(sigs.filter(s=>s.macd1h_aligned===1&&s.sqz_dur>=5),'MACD1h✅+sqz≥5v',baseWR));
  printRow(grp(sigs.filter(s=>s.ci<35&&s.macd1h_aligned===1),'CI<35+MACD1h✅',baseWR));

  const g2=grp(sigs.filter(s=>s.t1_score>=2),'score≥2',baseWR);
  const g3=grp(sigs.filter(s=>s.t1_score>=3),'score≥3',baseWR);
  const gm=grp(sigs.filter(s=>s.macd1h_aligned===1),'MACD1h✅',baseWR);
  symSummary.push({sym,N:sigs.length,perMonth,baseWR,
    wr_s2:g2?.wr,wr_s3:g3?.wr,wr_m1h:gm?.wr,
    N_s2:g2?.N,N_s3:g3?.N,N_m1h:gm?.N});
}

// ── AGREGADO ─────────────────────────────────────────────────────────────────
console.log('\n\n'+'═'.repeat(76));
console.log('  AGREGADO — 16 símbolos');
console.log('═'.repeat(76));
const res=allSigs.filter(s=>s.result!=='TIMEOUT');
const tp=res.filter(s=>s.result==='TP').length,sl=res.filter(s=>s.result==='SL').length;
const baseAll=+(tp/(tp+sl)*100).toFixed(1);
console.log(`\n  Total señales: ${allSigs.length} | WR base agregada: ${baseAll}%`);
console.log(`  Señales/mes totales (16 símbols): ${(allSigs.length/13).toFixed(0)}`);

console.log('\n  — Score:');
[0,1,2,3,4].forEach(sc=>printRow(grp(allSigs.filter(s=>s.t1_score===sc),`score=${sc}`,baseAll)));
printRow(grp(allSigs.filter(s=>s.t1_score>=2),'score≥2',baseAll));
printRow(grp(allSigs.filter(s=>s.t1_score>=3),'score≥3',baseAll));

console.log('\n  — MACD 1h:');
printRow(grp(allSigs.filter(s=>s.macd1h_aligned===1),'MACD1h alineado',baseAll));
printRow(grp(allSigs.filter(s=>s.macd1h_aligned===0),'MACD1h no alineado',baseAll));

console.log('\n  — Combinaciones clave:');
printRow(grp(allSigs.filter(s=>s.macd1h_aligned===1&&s.t1_score>=3),'MACD1h✅+score≥3',baseAll));
printRow(grp(allSigs.filter(s=>s.macd1h_aligned===1&&s.t1_score>=2),'MACD1h✅+score≥2',baseAll));
printRow(grp(allSigs.filter(s=>s.dir==='LONG'&&s.macd1h_pos===1),'LONG+MACD1h>0',baseAll));
printRow(grp(allSigs.filter(s=>s.dir==='SHORT'&&s.macd1h_pos===0),'SHORT+MACD1h<0',baseAll));

// ── TABLA RESUMEN ─────────────────────────────────────────────────────────────
console.log('\n\n'+'═'.repeat(76));
console.log('  TABLA RESUMEN — todos los símbolos');
console.log('  '+['Símbolo','Señales','/mes','WR base','WR s≥2','WR s≥3','WR M1h✅'].map(h=>h.padEnd(11)).join(''));
console.log('  '+'─'.repeat(74));
for(const s of symSummary){
  console.log('  '+[
    s.sym.padEnd(10),
    String(s.N).padEnd(10),
    String(s.perMonth).padEnd(10),
    String(s.baseWR+'%').padEnd(10),
    String((s.wr_s2??'-')+'%').padEnd(10),
    String((s.wr_s3??'-')+'%').padEnd(10),
    String((s.wr_m1h??'-')+'%').padEnd(10),
  ].join(''));
}

// ── EXPORT ───────────────────────────────────────────────────────────────────
const out=path.join(__dirname,'matrix-signals-v6-16sym-2pct-2026-06.json');
fs.writeFileSync(out,JSON.stringify(allSigs,null,2));
console.log(`\n\n  Dataset: ${out}`);
console.log(`  ${allSigs.length} señales × ${Object.keys(allSigs[0]??{}).length} variables\n`);
console.log('Fin.\n');
