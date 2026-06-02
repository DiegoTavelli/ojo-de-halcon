'use strict';
// Analiza períodos "muertos" — cuando CI>45 (T1+ET no disparan)
// y cuánto de ese tiempo es territorio BB dual v2 (sqzOn=false + CI>50)
const fs=require('fs'),path=require('path');

const MODEL_MAP={
  SOLUSDT:'BOTH',NEARUSDT:'BOTH',AVAXUSDT:'T1',DOTUSDT:'T1',LINKUSDT:'BOTH',APTUSDT:'BOTH',SUIUSDT:'BOTH',
  OPUSDT:'BOTH',ATOMUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',SEIUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET',
};
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14;

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}

const globalStats={totalBars:0,t1etActive:0,dead:0,bbDualTerritory:0,sqzOnDead:0};
const symResults=[];

for(const sym of Object.keys(MODEL_MAP)){
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file)){console.log(`SKIP ${sym}`);continue;}
  const rawData=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(rawData[0]);
  const bars=rawData.map(b=>isA?{t:b[0],h:+b[2],l:+b[3],c:+b[4]}:{t:b.openTime,h:+b.high,l:+b.low,c:+b.close});

  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
  const ciV=ciF(hi,lo,cl,CI_L);

  const st=Math.max(CI_L,BB_L,KC_P)+2;
  let totalBars=0,t1etActive=0,dead=0,bbDualTerritory=0,sqzOnDead=0;

  // Análisis de runs (períodos continuos muertos)
  const deadRuns=[];
  let runStart=null,runLen=0;

  for(let i=st;i<bars.length;i++){
    totalBars++;
    const ci=ciV[i],sqz=sqO[i];

    if(ci<45){
      // T1+ET puede disparar (CI bajo = momentum)
      t1etActive++;
      if(runStart!==null){
        deadRuns.push({start:runStart,len:runLen,startTs:bars[runStart].t});
        runStart=null;runLen=0;
      }
    } else {
      // MUERTO para T1+ET
      dead++;
      if(runStart===null){runStart=i;runLen=0;}
      runLen++;
      if(!sqz&&ci>50) bbDualTerritory++; // BB dual v2 territorio
      if(sqz) sqzOnDead++;               // squeeze activo pero CI alto (raro)
    }
  }
  if(runStart!==null) deadRuns.push({start:runStart,len:runLen,startTs:bars[runStart].t});

  // Estadísticas de runs muertos
  const runLensH=deadRuns.map(r=>r.len*0.25); // en horas (15m por barra)
  const avgRunH=runLensH.length?runLensH.reduce((a,b)=>a+b,0)/runLensH.length:0;
  const maxRunH=runLensH.length?Math.max(...runLensH):0;
  const runsOver24h=runLensH.filter(h=>h>=24).length;
  const runsOver72h=runLensH.filter(h=>h>=72).length;

  symResults.push({sym,totalBars,t1etActive,dead,bbDualTerritory,sqzOnDead,
    deadPct:dead/totalBars*100,bbDualPct:bbDualTerritory/dead*100,
    avgRunH,maxRunH,runsOver24h,runsOver72h,nRuns:deadRuns.length});

  globalStats.totalBars+=totalBars;
  globalStats.t1etActive+=t1etActive;
  globalStats.dead+=dead;
  globalStats.bbDualTerritory+=bbDualTerritory;
  globalStats.sqzOnDead+=sqzOnDead;
}

// ── OUTPUT ────────────────────────────────────────────────────────────────────
const G=globalStats;
console.log('\n'+'═'.repeat(80));
console.log('  ANÁLISIS DE ZONAS MUERTAS — CI>45 (T1+ET inactivo)');
console.log('  BB dual v2 territorio: sqzOn=false + CI>50');
console.log('═'.repeat(80));
console.log(`\n  GLOBAL (17 símbolos × 13.2 meses):`);
console.log(`  Barras totales:    ${G.totalBars.toLocaleString()} velas 15m`);
console.log(`  T1+ET activo:      ${G.t1etActive.toLocaleString()} (${(G.t1etActive/G.totalBars*100).toFixed(1)}% del tiempo)`);
console.log(`  MUERTO (CI>45):    ${G.dead.toLocaleString()} (${(G.dead/G.totalBars*100).toFixed(1)}% del tiempo)`);
console.log(`  BB dual v2 terr.:  ${G.bbDualTerritory.toLocaleString()} (${(G.bbDualTerritory/G.dead*100).toFixed(1)}% del tiempo muerto)`);
console.log(`  SqzOn + CI>45:     ${G.sqzOnDead.toLocaleString()} (${(G.sqzOnDead/G.dead*100).toFixed(1)}% — squeeze activo pero CI aún alto)`);

console.log('\n'+'─'.repeat(80));
console.log('  POR SÍMBOLO');
console.log('─'.repeat(80));
console.log('  Sym'.padEnd(10)+'Dead%'.padStart(7)+'BBdual%'.padStart(9)+'avgRun'.padStart(8)+'maxRun'.padStart(8)+'>24h'.padStart(6)+'>72h'.padStart(6)+'nRuns'.padStart(7));
console.log('  '+'─'.repeat(57));
for(const r of symResults){
  const flag=r.bbDualPct>65?'⭐':r.bbDualPct>50?'✅':r.avgRunH>48?'⚠️ ':'   ';
  console.log(
    `  ${r.sym.replace('USDT','').padEnd(9)}`+
    `${r.deadPct.toFixed(1).padStart(6)}%`+
    `${r.bbDualPct.toFixed(1).padStart(8)}%`+
    `${r.avgRunH.toFixed(1).padStart(7)}h`+
    `${r.maxRunH.toFixed(0).padStart(7)}h`+
    `${String(r.runsOver24h).padStart(6)}`+
    `${String(r.runsOver72h).padStart(6)}`+
    `${String(r.nRuns).padStart(6)} ${flag}`
  );
}

// Distribución de duración de runs muertos (global)
console.log('\n'+'─'.repeat(80));
console.log('  DISTRIBUCIÓN DE DURACIÓN DE RUNS MUERTOS (todos los símbolos)');
console.log('─'.repeat(80));
const buckets=[
  {label:'< 6h',   min:0, max:6},
  {label:'6–24h',  min:6, max:24},
  {label:'1–3d',   min:24,max:72},
  {label:'3–7d',   min:72,max:168},
  {label:'7–14d',  min:168,max:336},
  {label:'> 14d',  min:336,max:Infinity},
];

// Recalcular runs globalmente
const allRunsH=[];
for(const sym of Object.keys(MODEL_MAP)){
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file))continue;
  const rawData=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(rawData[0]);
  const bars=rawData.map(b=>isA?{t:b[0],h:+b[2],l:+b[3],c:+b[4]}:{t:b.openTime,h:+b.high,l:+b.low,c:+b.close});
  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
  const ciV=ciF(hi,lo,cl,CI_L);
  const st=Math.max(CI_L,BB_L,KC_P)+2;
  let runStart=null,runLen=0;
  for(let i=st;i<bars.length;i++){
    if(ciV[i]<45){
      if(runStart!==null){allRunsH.push(runLen*0.25);runStart=null;runLen=0;}
    } else {
      if(runStart===null)runStart=i;
      runLen++;
    }
  }
  if(runStart!==null)allRunsH.push(runLen*0.25);
}

for(const b of buckets){
  const n=allRunsH.filter(h=>h>=b.min&&h<b.max).length;
  const pct=n/allRunsH.length*100;
  const bar='█'.repeat(Math.round(pct/2));
  console.log(`  ${b.label.padEnd(8)} ${String(n).padStart(5)} runs  ${pct.toFixed(1).padStart(5)}%  ${bar}`);
}
const avgAll=allRunsH.reduce((a,b)=>a+b,0)/allRunsH.length;
const medAll=[...allRunsH].sort((a,b)=>a-b)[Math.floor(allRunsH.length/2)];
console.log(`\n  Total runs: ${allRunsH.length} | Promedio: ${avgAll.toFixed(1)}h | Mediana: ${medAll.toFixed(1)}h | Máximo: ${Math.max(...allRunsH).toFixed(0)}h`);
console.log('═'.repeat(80)+'\n');
