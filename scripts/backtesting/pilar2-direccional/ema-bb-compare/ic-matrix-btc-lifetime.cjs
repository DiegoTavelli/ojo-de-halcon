'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — BTCUSDT — LIFETIME + FILTRO MACRO
// ═══════════════════════════════════════════════════════════════════════════════
//
// Objetivo principal: ¿Puede el régimen de BTC filtrar entradas SHORT en alts?
//
// Pregunta clave:
//   Cuando BTC S1=BULL (MACD 4h alcista) → ¿los SHORTs en alts pierden edge?
//   Si IC SHORT con BTC_BULL ≈ 0 → el filtro tiene valor real
//   Si IC SHORT con BTC_BULL < 0  → BTC BULL activamente destruye el edge SHORT
//
// Secciones especiales vs otros scripts:
//   1. BTC propio IC (¿puede BTC predecirse a sí mismo?)
//   2. FILTRO MACRO: distribución de retornos SHORT alts según BTC S1
//   3. Reversión BTC: ¿cuándo BTC cambia de BEAR→BULL, qué pasa en la siguiente vela?
//   4. Threshold óptimo: BTC MACD hist vs retornos alts 4h
//
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOL   = 'BTCUSDT';
const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime();
const HORIZONS = [1, 4, 8, 24];
const MIN_N    = 30;
const MIN_IC   = 0.08;

// Alts más correlacionadas con BTC en la matriz IC
const ALT_SYMBOLS = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'OPUSDT', 'LDOUSDT', 'BNBUSDT'];

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = START_MS;
  let reqCount = 0;

  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );

    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t: +b[0], h: +b[2], l: +b[3], c: +b[4], o: +b[1] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    reqCount++;
    if (reqCount % 10 === 0) process.stdout.write(`.`);
    await new Promise(r => setTimeout(r, 60));
  }

  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(c, p) {
  const k = 2/(p+1), o = [...c];
  for (let i=1; i<c.length; i++) o[i] = c[i]*k + o[i-1]*(1-k);
  return o;
}

function calcRsi(c, p=14) {
  const r = new Array(c.length).fill(50);
  if (c.length <= p) return r;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=c[i]-c[i-1]; if(d>0)ag+=d; else al-=d; }
  ag/=p; al/=p;
  r[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1; i<c.length; i++) {
    const d=c[i]-c[i-1];
    ag=(ag*13+Math.max(d,0))/p; al=(al*13+Math.max(-d,0))/p;
    r[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return r;
}

function calcCI(h, l, c, p=14) {
  const ci = new Array(c.length).fill(55);
  for (let i=p; i<c.length; i++) {
    let s=0, mxH=-Infinity, mnL=Infinity;
    for (let j=i-p+1; j<=i; j++) {
      const pv = j===0 ? c[j] : c[j-1];
      s += Math.max(h[j]-l[j], Math.abs(h[j]-pv), Math.abs(l[j]-pv));
      if (h[j]>mxH) mxH=h[j]; if (l[j]<mnL) mnL=l[j];
    }
    const rv = mxH-mnL;
    ci[i] = rv>0 ? Math.max(0, Math.min(100, 100*Math.log10(s/rv)/Math.log10(p))) : 55;
  }
  return ci;
}

function calcADX(h, l, c, p=14) {
  const adx = new Array(c.length).fill(15);
  if (c.length < p*2+2) return adx;
  const tr  = c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  const dmP = h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});
  const dmM = l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[]; let adxSum=0;
  for (let i=p+1; i<c.length; i++) {
    a14=a14-a14/p+tr[i]; p14=p14-p14/p+dmP[i]; m14=m14-m14/p+dmM[i];
    const dp=a14>0?p14/a14*100:0, dm=a14>0?m14/a14*100:0;
    const s=dp+dm, d=s>0?Math.abs(dp-dm)/s*100:0;
    dx.push(d);
    if (dx.length<p) adxSum+=d;
    else if (dx.length===p) { adxSum+=d; adx[i]=adxSum/p; }
    else adx[i]=(adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

function calcBB(c, p=20, mult=2) {
  const mid=new Array(c.length).fill(NaN), up=new Array(c.length).fill(NaN), lo=new Array(c.length).fill(NaN);
  for (let i=p-1; i<c.length; i++) {
    let s=0; for(let j=i-p+1;j<=i;j++) s+=c[j];
    const m=s/p; let v=0; for(let j=i-p+1;j<=i;j++) v+=(c[j]-m)**2;
    const sd=Math.sqrt(v/p); mid[i]=m; up[i]=m+mult*sd; lo[i]=m-mult*sd;
  }
  return { mid, up, lo };
}

// Calcula MACD histogram por vela — necesario para análisis de reversión
function calcMacdHist(bars) {
  const c = bars.map(b => b.c);
  const ml = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml, 9);
  return ml.map((v,i) => v - sig[i]);
}

function calcImpulse(bars4h) {
  const c=bars4h.map(b=>b.c), e13=ema(c,13);
  const ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const sig=ema(ml,9), hist=ml.map((v,i)=>v-sig[i]);
  const map=new Map();
  bars4h.forEach((b,i)=>{
    if(i<30) { map.set(b.t,'NEUTRAL'); return; }
    map.set(b.t, e13[i]>e13[i-1]&&hist[i]>hist[i-1]?'BULL':!(e13[i]>e13[i-1])&&!(hist[i]>hist[i-1])?'BEAR':'NEUTRAL');
  });
  return map;
}

function getImpulse(ts, map) {
  const slot=Math.floor(ts/14400000)*14400000;
  let best='NEUTRAL', bt=-Infinity;
  for(const[t,s]of map) if(t<=slot&&t>bt){bt=t;best=s;}
  return best;
}

// ── CLASIFICADORES ────────────────────────────────────────────────────────────

function getCiZone(ci, adx) {
  if(ci>62&&adx<25) return 'LATERAL';
  if(ci>=50&&ci<=62&&adx<20) return 'GRIS_CLEAN';
  if(ci>=50&&ci<=62&&adx>=20) return 'GRIS_NOISY';
  if(ci<50) return 'TRENDING';
  return null;
}

function getRsiZone(rsiArr, i) {
  const r=rsiArr[i];
  if(r>75) return 'EXTREME_OB';
  if(r<25) return 'EXTREME_OS';
  let obS=0, osS=0;
  for(let j=i;j>=0&&rsiArr[j]>=58&&rsiArr[j]<=72;j--) obS++;
  for(let j=i;j>=0&&rsiArr[j]>=28&&rsiArr[j]<=42;j--) osS++;
  if(obS>=3) return 'PLATEAU_OB';
  if(osS>=3) return 'PLATEAU_OS';
  if(r>60&&r<=72) return 'OB_APPROACH';
  if(r>=28&&r<40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

function getBBPosition(bar, bb, i) {
  if(!bb.up[i]||isNaN(bb.up[i])) return 'NONE';
  const h=bar.h,l=bar.l,c=bar.c;
  const range=h-l; if(range===0) return 'NONE';
  if(h>=bb.up[i]) return 'UPPER_TOUCH';
  if(l<=bb.lo[i]) return 'LOWER_TOUCH';
  const pos=(c-bb.lo[i])/(bb.up[i]-bb.lo[i]);
  return pos>0.6?'MID_HIGH':pos<0.4?'MID_LOW':'MID';
}

// ── IC ANALYSIS ───────────────────────────────────────────────────────────────

function analyzeCategory(arr, targetH=4) {
  const labels=new Set(arr.map(d=>d.label));
  const results=[];
  for(const lbl of labels) {
    const rows=arr.filter(d=>d.label===lbl);
    const returns=rows.map(d=>d.rets[targetH]);
    const n=returns.length;
    if(n<MIN_N) continue;

    const positive=returns.filter(r=>r>0.3);
    const negative=returns.filter(r=>r<-0.3);
    const dirRate=positive.length/n;
    const ic=(dirRate-0.5)*2;

    const magWin=positive.length ? positive.reduce((s,v)=>s+v,0)/positive.length : 0;
    const magLoss=negative.length ? Math.abs(negative.reduce((s,v)=>s+v,0)/negative.length) : 0;

    const rets8=rows.map(d=>d.rets[8]);
    const pos8=rets8.filter(r=>r>0.3).length;
    const ic8=(pos8/rets8.length-0.5)*2;

    const rets24=rows.map(d=>d.rets[24]);
    const pos24=rets24.filter(r=>r>0.3).length;
    const ic24=(pos24/rets24.length-0.5)*2;

    // ICIR mensual
    const byMonth={};
    rows.forEach(r=>{
      const m=new Date(r.ts||0).toISOString().slice(0,7);
      if(!byMonth[m])byMonth[m]=[];
      byMonth[m].push(r.rets[targetH]);
    });
    const monthlyIC=Object.values(byMonth).map(mrs=>{
      const p=mrs.filter(r=>r>0.3).length;
      return(p/mrs.length-0.5)*2;
    }).filter(v=>!isNaN(v));
    const icMean=monthlyIC.reduce((s,v)=>s+v,0)/Math.max(monthlyIC.length,1);
    const icStd=Math.sqrt(monthlyIC.reduce((s,v)=>s+(v-icMean)**2,0)/Math.max(monthlyIC.length,1));
    const icir=icStd>0?Math.abs(icMean)/icStd:0;

    results.push({ label:lbl, n, ic4:ic, ic8, ic24, dirRate, magWin:magWin.toFixed(2), magLoss:magLoss.toFixed(2), icir:icir.toFixed(2) });
  }
  return results.sort((a,b)=>Math.abs(b.ic4)-Math.abs(a.ic4));
}

function printSection(name, results, limit=12) {
  const filtered = results.filter(r=>Math.abs(r.ic4)>=MIN_IC);
  if(filtered.length===0){console.log(`\n${name}: sin señales IC≥${MIN_IC}\n`);return;}
  console.log(`\n${'─'.repeat(75)}`);
  console.log(` ${name}`);
  console.log('─'.repeat(75));
  console.log(` Label                              |   N  | IC(4h)  | IC(8h) |IC(24h)| Dir% | ICIR | +mov  | -mov`);
  console.log('─'.repeat(100));
  for(const r of filtered.slice(0,limit)){
    const icBar=Math.abs(r.ic4)>0.3?'★★★':Math.abs(r.ic4)>0.15?'★★ ':Math.abs(r.ic4)>0.08?'★  ':'   ';
    const dirSign=r.ic4>0?'↑':'↓';
    const icirStr=parseFloat(r.icir)>0.5?r.icir+' ✓':r.icir;
    console.log(` ${r.label.padEnd(35)}| ${String(r.n).padStart(5)}| ${r.ic4.toFixed(3).padStart(7)} ${icBar}| ${r.ic8.toFixed(3).padStart(6)} | ${r.ic24.toFixed(3).padStart(5)} | ${(r.dirRate*100).toFixed(0).padStart(4)}%${dirSign}| ${icirStr.padStart(6)}| +${r.magWin}% | -${r.magLoss}%`);
  }
}

// ── ANÁLISIS FILTRO MACRO ─────────────────────────────────────────────────────

function analyzeMacroFilter(btcS1Map, altBars1h, altSymbol) {
  // Simula: si BTC S1=BULL → bloquear BEAR signal → cuántos trades se evitan y con qué retorno
  const warmup = 50;
  const maxH = 8;
  const results = { BULL: [], BEAR: [], NEUTRAL: [] };

  for (let i = warmup; i < altBars1h.length - maxH; i++) {
    const bar = altBars1h[i];
    const btcReg = getImpulse(bar.t, btcS1Map);
    const ret4h = (altBars1h[Math.min(i+4, altBars1h.length-1)].c - bar.c) / bar.c * 100;
    const ret8h = (altBars1h[Math.min(i+8, altBars1h.length-1)].c - bar.c) / bar.c * 100;
    results[btcReg].push({ ret4h, ret8h });
  }

  return results;
}

function printMacroFilterStats(symbol, results) {
  console.log(`\n  ${symbol}:`);
  for (const [reg, obs] of Object.entries(results)) {
    if (obs.length === 0) continue;
    const n = obs.length;
    const avg4h = obs.reduce((s,o)=>s+o.ret4h,0)/n;
    const pctUp4h = obs.filter(o=>o.ret4h>0.3).length/n*100;
    const pctDn4h = obs.filter(o=>o.ret4h<-0.3).length/n*100;
    const avg8h = obs.reduce((s,o)=>s+o.ret8h,0)/n;

    // IC SHORT en este contexto
    const ic4hShort = (obs.filter(o=>o.ret4h<-0.3).length/n - 0.5) * 2;

    const flag = reg==='BULL' && ic4hShort > -0.05 ? ' ⚠️  SHORT DESTRUIDO' :
                 reg==='BULL' && ic4hShort < -0.10 ? ' ✅ BTC BULL → SHORT tiene edge negativo → FILTRAR' :
                 reg==='BEAR' && ic4hShort < -0.05 ? ' ✅ SHORT funciona en BTC BEAR' : '';
    console.log(`    BTC=${reg.padEnd(7)} N=${String(n).padStart(6)} | avg4h=${avg4h>0?'+':''}${avg4h.toFixed(2)}% | up=${pctUp4h.toFixed(0)}% dn=${pctDn4h.toFixed(0)}% | IC_short=${ic4hShort.toFixed(3)}${flag}`);
  }
}

// ── ANÁLISIS REVERSIÓN BTC ───────────────────────────────────────────────────
// Cuando BTC cambia BEAR→BULL, ¿cuántas velas 1h tarda en afectar a los alts?

function analyzeReversion(btcBars4h, altBars1h) {
  const btcHist = calcMacdHist(btcBars4h);
  const btcC = btcBars4h.map(b => b.c);
  const btcE13 = ema(btcC, 13);

  // Detectar cruces BEAR→BULL en BTC 4h
  const reversionEvents = [];
  for (let i = 31; i < btcBars4h.length - 2; i++) {
    const prevBear = !(btcE13[i-1]>btcE13[i-2]) && !(btcHist[i-1]>btcHist[i-2]);
    const nowBull  = btcE13[i]>btcE13[i-1] && btcHist[i]>btcHist[i-1];
    if (prevBear && nowBull) {
      reversionEvents.push({ ts: btcBars4h[i].t, btcPrice: btcBars4h[i].c });
    }
  }

  // Para cada reversión, medir retorno en alts en las próximas 1-8 velas 1h
  const altC = altBars1h.map(b => b.c);
  const altT = altBars1h.map(b => b.t);

  const impacts = [];
  for (const ev of reversionEvents) {
    const idx = altT.findIndex(t => t >= ev.ts);
    if (idx < 0 || idx + 8 >= altBars1h.length) continue;
    const ret1h = (altC[idx+1] - altC[idx]) / altC[idx] * 100;
    const ret4h = (altC[idx+4] - altC[idx]) / altC[idx] * 100;
    const ret8h = (altC[idx+8] - altC[idx]) / altC[idx] * 100;
    impacts.push({ ts: ev.ts, ret1h, ret4h, ret8h });
  }

  return { reversionEvents, impacts };
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  const startDate=new Date(START_MS).toISOString().slice(0,10);
  const endDate=new Date(END_MS).toISOString().slice(0,10);
  const years=((END_MS-START_MS)/(365*24*3600000)).toFixed(1);

  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — BTCUSDT — LIFETIME + FILTRO MACRO CORR');
  console.log(`  Período: ${startDate} → ${endDate} (${years} años)`);
  console.log('  Pregunta: ¿BTC S1 puede filtrar SHORTs en alts para evitar pérdidas?');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  process.stdout.write(`Fetching BTCUSDT 1h`);
  const bars1h = await fetchKlines('BTCUSDT', '1h');
  process.stdout.write(` → ${bars1h.length} velas\n`);

  process.stdout.write(`Fetching BTCUSDT 4h`);
  const bars4h = await fetchKlines('BTCUSDT', '4h');
  process.stdout.write(` → ${bars4h.length} velas\n`);

  // Alts para análisis de filtro macro
  const altData = {};
  for (const sym of ALT_SYMBOLS) {
    process.stdout.write(`Fetching ${sym} 1h`);
    altData[sym] = await fetchKlines(sym, '1h');
    process.stdout.write(` → ${altData[sym].length} velas\n`);
  }

  // ── INDICADORES BTC ──────────────────────────────────────────────────────────
  const c=bars1h.map(b=>b.c), h=bars1h.map(b=>b.h), l=bars1h.map(b=>b.l);
  console.log('\nCalculando indicadores BTC...');
  const rsi1h  = calcRsi(c);
  const ci1h   = calcCI(h,l,c);
  const adx1h  = calcADX(h,l,c);
  const bb1h   = calcBB(c);
  const impBtc = calcImpulse(bars4h);

  const warmup=50, maxH=Math.max(...HORIZONS);
  const data = {
    impulse_btc:[], ci_zone:[], rsi_zone:[], bb_pos:[],
    s1_s2:[], s1_rsi:[], s1_s2_rsi:[], btc_s1_ci_rsi:[]
  };

  console.log('Registrando observaciones BTC...');
  let obs=0;
  for (let i=warmup; i<bars1h.length-maxH; i++) {
    const bar=bars1h[i];
    const ci=ci1h[i], adx=adx1h[i];
    const ciZone=getCiZone(ci,adx); if(!ciZone) continue;

    const impBtcVal=getImpulse(bar.t, impBtc);
    const adxZone=adx<20?'LOW':adx<=35?'MED':'HIGH';
    const rsiZone=getRsiZone(rsi1h,i);
    const bbPos=getBBPosition(bar,bb1h,i);

    const rets={};
    for(const hh of HORIZONS){
      const fi=Math.min(i+hh,bars1h.length-1);
      rets[hh]=(bars1h[fi].c-bar.c)/bar.c*100;
    }
    const ts=bar.t;

    data.impulse_btc.push({label:impBtcVal,rets,ts});
    data.ci_zone.push({label:ciZone,rets,ts});
    data.rsi_zone.push({label:rsiZone,rets,ts});
    data.bb_pos.push({label:bbPos,rets,ts});
    data.s1_s2.push({label:`${impBtcVal}+${ciZone}`,rets,ts});
    data.s1_rsi.push({label:`${impBtcVal}+${rsiZone}`,rets,ts});
    data.s1_s2_rsi.push({label:`${impBtcVal}+${ciZone}+${rsiZone}`,rets,ts});
    obs++;
  }
  console.log(`Observaciones BTC: ${obs}\n`);

  // ── SECCIÓN 1: BTC IC PROPIO ─────────────────────────────────────────────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' SECCIÓN 1 — BTC propio: ¿Puede BTC predecirse a sí mismo?');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' (IC>0.15 → BTC S1 tiene valor predictivo sobre BTC)');

  printSection('SCREEN 1 BTC (MACD 4h propio)', analyzeCategory(data['impulse_btc']));
  printSection('CI + ADX — Régimen BTC', analyzeCategory(data['ci_zone']));
  printSection('RSI 1h zona BTC', analyzeCategory(data['rsi_zone']));
  printSection('BTC S1 × Régimen', analyzeCategory(data['s1_s2']));
  printSection('BTC S1 × RSI', analyzeCategory(data['s1_rsi']));
  printSection('BTC S1 × Régimen × RSI (triple)', analyzeCategory(data['s1_s2_rsi']));

  // ── SECCIÓN 2: FILTRO MACRO — ¿BTC BULL destruye edge SHORT en alts? ─────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' SECCIÓN 2 — FILTRO MACRO: BTC S1 vs retornos SHORT en alts');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' Lectura: IC_short negativo → SHORT tiene edge en esa condición BTC');
  console.log(' Regla propuesta: si BTC S1=BULL → bloquear BEAR signals en alts\n');
  console.log(' ⚠️  SHORT DESTRUIDO = IC_short ≈ 0 (el filtro BTC no ayuda)');
  console.log(' ✅ BTC BULL→SHORT neg edge = BTC BULL activamente destruye el SHORT\n');

  for (const sym of ALT_SYMBOLS) {
    const macroRes = analyzeMacroFilter(impBtc, altData[sym], sym);
    printMacroFilterStats(sym, macroRes);
  }

  // ── SECCIÓN 3: VELOCIDAD DE REVERSIÓN ────────────────────────────────────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' SECCIÓN 3 — Velocidad de contagio: BTC BEAR→BULL afecta alts ¿en cuántas velas?');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' Metodología: detectar cruces BEAR→BULL en BTC 4h → medir retorno 1h/4h/8h en alts');
  console.log(' Uso: si el impacto llega en <2h → el filtro debería bloquearse ANTES de la señal\n');

  for (const sym of ALT_SYMBOLS) {
    const { reversionEvents, impacts } = analyzeReversion(bars4h, altData[sym]);
    if (impacts.length === 0) { console.log(`  ${sym}: sin datos`); continue; }
    const n = impacts.length;
    const avg1h = impacts.reduce((s,o)=>s+o.ret1h,0)/n;
    const avg4h = impacts.reduce((s,o)=>s+o.ret4h,0)/n;
    const avg8h = impacts.reduce((s,o)=>s+o.ret8h,0)/n;
    const pctUp1h = impacts.filter(o=>o.ret1h>0.2).length/n*100;
    const pctUp4h = impacts.filter(o=>o.ret4h>0.3).length/n*100;
    console.log(`  ${sym.padEnd(12)} N_eventos=${n} | +1h=${avg1h>0?'+':''}${avg1h.toFixed(2)}%(${pctUp1h.toFixed(0)}%↑) | +4h=${avg4h>0?'+':''}${avg4h.toFixed(2)}%(${pctUp4h.toFixed(0)}%↑) | +8h=${avg8h>0?'+':''}${avg8h.toFixed(2)}%`);
  }

  // ── SECCIÓN 4: RESUMEN EJECUTIVO ──────────────────────────────────────────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN EJECUTIVO — Filtro Macro BTC');
  console.log('══════════════════════════════════════════════════════════════════════');

  // BTC propio BEAR IC
  const btcBearRes = analyzeCategory(data['impulse_btc']).find(r=>r.label==='BEAR');
  const btcBullRes = analyzeCategory(data['impulse_btc']).find(r=>r.label==='BULL');
  const btcNeutRes = analyzeCategory(data['impulse_btc']).find(r=>r.label==='NEUTRAL');

  console.log('\n BTC S1 propio (predictivo sobre BTC mismo):');
  if(btcBearRes) console.log(`   BEAR: IC4h=${btcBearRes.ic4.toFixed(3)} N=${btcBearRes.n} Dir%=${(btcBearRes.dirRate*100).toFixed(0)}% (${btcBearRes.ic4<-0.10?'✅ BTC baja cuando S1=BEAR':'⚠️  señal débil'})`);
  if(btcBullRes) console.log(`   BULL: IC4h=${btcBullRes.ic4.toFixed(3)} N=${btcBullRes.n} Dir%=${(btcBullRes.dirRate*100).toFixed(0)}% (${btcBullRes.ic4>0.10?'✅ BTC sube cuando S1=BULL':'⚠️  señal débil'})`);
  if(btcNeutRes) console.log(`   NEUTRAL: IC4h=${btcNeutRes.ic4.toFixed(3)} N=${btcNeutRes.n}`);

  console.log('\n Conclusión para filtro IC Matrix:');
  const hasBullEdge = btcBullRes && btcBullRes.ic4 > 0.08;
  const hasBearEdge = btcBearRes && btcBearRes.ic4 < -0.08;
  if (hasBullEdge) {
    console.log('   ✅ BTC S1=BULL tiene edge positivo sobre BTC → alts tienden a subir');
    console.log('   → REGLA RECOMENDADA: bloquear BEAR signals en IC Matrix cuando BTC S1=BULL');
  } else {
    console.log('   ⚠️  BTC S1=BULL edge débil sobre BTC mismo — filtro puede no ser confiable');
  }
  if (hasBearEdge) {
    console.log('   ✅ BTC S1=BEAR tiene edge negativo → contexto favorable para SHORTs en alts');
    console.log('   → REGLA RECOMENDADA: solo abrir BEAR signals cuando BTC S1=BEAR o NEUTRAL');
  }

  console.log('\n Implementación sugerida en ic-matrix.config.ts:');
  console.log('   btcMacroFilter: { blockBearWhenBtcBull: true, blockBullWhenBtcBear: false }');
  console.log('   En colibri.service.ts → receiveIcEntry: if(signal.direction==="SHORT" && btcS1==="BULL") return;');
  console.log('\n Limitación: S1 es reactivo (confirma después de la vela 4h cerrando)');
  console.log('   → El cruce BEAR→BULL ya habrá afectado al alt en las primeras 1-2h');
  console.log('   → Solución: usar BTC 1h RSI > 55 como proxy más rápido (ver memoria pendientes)');
}

main().catch(e=>{console.error('ERROR:',e.message,e.stack);process.exit(1);});
