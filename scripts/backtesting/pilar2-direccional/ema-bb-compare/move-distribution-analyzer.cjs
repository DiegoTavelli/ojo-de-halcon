'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// MOVE DISTRIBUTION ANALYZER
// ═══════════════════════════════════════════════════════════════════════════════
//
// PREGUNTA: Cuando las señales de alta confianza disparan (Screen1+Screen2+RSI),
// ¿cuánto se mueve el precio realmente?
//
// Esto responde: ¿debería ser el TP 1%, 2%, 3%, o 5%?
//
// Para cada señal top, mide:
//   - Distribución de movimiento máximo a favor (hasta 24h)
//   - Cuándo (en horas) ocurre ese máximo
//   - Max Adverse Excursion (MAE) antes de llegar al target
//   - % que alcanza 1% / 2% / 3% / 5%
//   - % que toca el SL de 1% antes de llegar al TP
//
// SEÑALES TOP A ANALIZAR (del triple-screen-compositor):
//   BEAR + TRENDING   + PLATEAU_OB → SHORT (97.7%)
//   BULL + TRENDING   + PLATEAU_OS → LONG  (94.6%)
//   BEAR + GRIS_NOISY + PLATEAU_OB → SHORT (92.0%)
//   BULL + GRIS_NOISY + PLATEAU_OS → LONG  (100%)
//   BEAR + LATERAL    + FS_TOP_FORM → SHORT (65.7%, N=134)
//   BULL + LATERAL    + FS_BOT_FORM → LONG  (72.8%, N=103)
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOLS  = ['SOLUSDT', 'ATOMUSDT', 'DOTUSDT', 'AVAXUSDT', 'LINKUSDT'];
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);

// Targets a medir
const TARGETS = [0.5, 1.0, 1.5, 2.0, 3.0, 5.0]; // %
const MAX_HOLD_H = 24; // máximo tiempo de seguimiento (horas)
const SL_PCT = 1.0;    // stop loss de referencia

// Señales top a analizar
const TOP_SIGNALS = [
  { s1: 'BEAR', s2: 'TRENDING',   rsi: 'PLATEAU_OB',  dir: 'SHORT', label: 'BEAR+TREND+OB'    },
  { s1: 'BULL', s2: 'TRENDING',   rsi: 'PLATEAU_OS',  dir: 'LONG',  label: 'BULL+TREND+OS'    },
  { s1: 'BEAR', s2: 'GRIS_NOISY', rsi: 'PLATEAU_OB',  dir: 'SHORT', label: 'BEAR+GRISN+OB'   },
  { s1: 'BULL', s2: 'GRIS_NOISY', rsi: 'PLATEAU_OS',  dir: 'LONG',  label: 'BULL+GRISN+OS'   },
  { s1: 'BEAR', s2: 'LATERAL',    rsi: 'FS_TOP_FORM', dir: 'SHORT', label: 'BEAR+LAT+FS_TOP'  },
  { s1: 'BULL', s2: 'LATERAL',    rsi: 'FS_BOT_FORM', dir: 'LONG',  label: 'BULL+LAT+FS_BOT'  },
  { s1: 'BEAR', s2: 'GRIS_CLEAN', rsi: 'CC_UP',       dir: 'SHORT', label: 'BEAR+GRISC+CC_UP' },
  { s1: 'BULL', s2: 'GRIS_CLEAN', rsi: 'CC_DOWN',     dir: 'LONG',  label: 'BULL+GRISC+CC_DN' },
];

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all = [], step = interval==='4h'?14400000:3600000;
  let cursor = START_MS;
  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res,rej)=>
      https.get({hostname:'fapi.binance.com',path:url,headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},
        r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d));}catch(e){rej(e);}});}).on('error',rej)
    );
    if(!Array.isArray(batch)||batch.length===0)break;
    for(const b of batch)all.push({t:+b[0],h:+b[2],l:+b[3],c:+b[4]});
    if(batch.length<1000)break;
    cursor=+batch[batch.length-1][0]+step;
    await new Promise(r=>setTimeout(r,100));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(c,p){const k=2/(p+1),o=[...c];for(let i=1;i<c.length;i++)o[i]=c[i]*k+o[i-1]*(1-k);return o;}
function calcRsi(c,p=14){const r=new Array(c.length).fill(50);if(c.length<=p)return r;let ag=0,al=0;for(let i=1;i<=p;i++){const d=c[i]-c[i-1];if(d>0)ag+=d;else al-=d;}ag/=p;al/=p;r[p]=al===0?100:100-100/(1+ag/al);for(let i=p+1;i<c.length;i++){const d=c[i]-c[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;r[i]=al===0?100:100-100/(1+ag/al);}return r;}
function calcCI(h,l,c,p=14){const ci=new Array(c.length).fill(50);for(let i=p;i<c.length;i++){let s=0,mxH=-Infinity,mnL=Infinity;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));if(h[j]>mxH)mxH=h[j];if(l[j]<mnL)mnL=l[j];}const r=mxH-mnL;ci[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return ci;}
function calcADX(h,l,c,p=14){const adx=new Array(c.length).fill(20);if(c.length<p*2+2)return adx;const tr=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));const dmP=h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});const dmM=l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0),p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0),m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);const dx=[];let adxSum=0;for(let i=p+1;i<c.length;i++){a14=a14-a14/p+tr[i];p14=p14-p14/p+dmP[i];m14=m14-m14/p+dmM[i];const dp=a14>0?p14/a14*100:0,dm=a14>0?m14/a14*100:0,s=dp+dm,d=s>0?Math.abs(dp-dm)/s*100:0;dx.push({i,d});if(dx.length<p)adxSum+=d;else if(dx.length===p){adxSum+=d;adx[i]=adxSum/p;}else adx[i]=(adx[i-1]*(p-1)+d)/p;}return adx;}

function calcImpulse4h(bars4h){
  const c=bars4h.map(b=>b.c);
  const e13=ema(c,13),macdL=ema(c,12).map((v,i)=>v-ema(c,26)[i]),sig=ema(macdL,9),hist=macdL.map((v,i)=>v-sig[i]);
  const map=new Map();
  bars4h.forEach((b,i)=>{
    if(i<30){map.set(b.t,'NEUTRAL');return;}
    const eu=e13[i]>e13[i-1],hu=hist[i]>hist[i-1];
    map.set(b.t,eu&&hu?'BULL':!eu&&!hu?'BEAR':'NEUTRAL');
  });
  return map;
}

function getImpulse(ts,map){
  const slot=Math.floor(ts/14400000)*14400000;
  let best='NEUTRAL',bestT=-Infinity;
  for(const[t,s]of map)if(t<=slot&&t>bestT){bestT=t;best=s;}
  return best;
}

function getRegime(ci,adx){
  if(ci>62&&adx<25)return'LATERAL';
  if(ci>=50&&ci<=62&&adx<20)return'GRIS_CLEAN';
  if(ci>=50&&ci<=62&&adx>=20)return'GRIS_NOISY';
  if(ci<50)return'TRENDING';
  return null;
}

function plateauStreak(rsi,i,minR,maxR){let s=0;for(let j=i;j>=0&&rsi[j]>=minR&&rsi[j]<=maxR;j--)s++;return s;}

function detectFS(rsi,i,lb=14){
  const start=Math.max(0,i-lb);
  for(let m1=i-2;m1>=start+2;m1--){
    if(rsi[m1]<55)continue;
    if(rsi[m1]<=rsi[m1-1]||rsi[m1]<=rsi[m1+1])continue;
    let pbMin=Infinity,pbIdx=-1;
    for(let k=m1+1;k<=i;k++)if(rsi[k]<pbMin){pbMin=rsi[k];pbIdx=k;}
    if(pbIdx<0||pbMin>=rsi[m1]-3)continue;
    let m2=-Infinity;for(let k=pbIdx+1;k<=i;k++)if(rsi[k]>m2)m2=rsi[k];
    if(m2>0&&m2<rsi[m1]){if(rsi[i]<pbMin)return'FS_TOP_FORM';if(m2>pbMin)return'FS_TOP_FORM';}
  }
  for(let m1=i-2;m1>=start+2;m1--){
    if(rsi[m1]>45)continue;
    if(rsi[m1]>=rsi[m1-1]||rsi[m1]>=rsi[m1+1])continue;
    let pbMax=-Infinity,pbIdx=-1;
    for(let k=m1+1;k<=i;k++)if(rsi[k]>pbMax){pbMax=rsi[k];pbIdx=k;}
    if(pbIdx<0||pbMax<=rsi[m1]+3)continue;
    let m2=Infinity;for(let k=pbIdx+1;k<=i;k++)if(rsi[k]<m2)m2=rsi[k];
    if(m2<100&&m2>rsi[m1]){if(rsi[i]>pbMax)return'FS_BOT_FORM';if(m2<pbMax)return'FS_BOT_FORM';}
  }
  return null;
}

function classifyRsi(rsi,i){
  if(i<20)return null;
  const r=rsi[i],rp=rsi[i-1];
  if(r>75)return'EXTREME_OB';if(r<25)return'EXTREME_OS';
  const obS=plateauStreak(rsi,i,58,72),osS=plateauStreak(rsi,i,28,42);
  if(obS>=3)return'PLATEAU_OB';if(osS>=3)return'PLATEAU_OS';
  const obP=plateauStreak(rsi,i-1,58,72),osP=plateauStreak(rsi,i-1,28,42);
  if(obP>=3&&r<58)return'PLATEAU_OB_END';if(osP>=3&&r>42)return'PLATEAU_OS_END';
  if(rp<50&&r>=50)return'CC_UP';if(rp>50&&r<=50)return'CC_DOWN';
  const fs=detectFS(rsi,i);if(fs)return fs;
  if(r>=40&&r<=60)return'NEUTRAL';
  if(r>60&&r<72)return'OB_APPROACH';if(r<40&&r>28)return'OS_APPROACH';
  return null;
}

// ── ANÁLISIS DE MOVIMIENTO ────────────────────────────────────────────────────

// Dado un punto de entrada, medir el movimiento favorable máximo y el MAE
function analyzeTrade(bars, entryIdx, dir) {
  const entry = bars[entryIdx].c;
  const maxBars = Math.min(entryIdx + MAX_HOLD_H + 1, bars.length);

  let maxFav = 0;    // máximo favorable (%)
  let maxAdv = 0;    // max adverse excursion (%)
  let hourToMaxFav = 0;
  let slHit = false; // ¿tocó el SL antes del max favorable?
  let targetHits = {}; // hora a la que tocó cada target

  for (const t of TARGETS) targetHits[t] = null;

  for (let j = entryIdx + 1; j < maxBars; j++) {
    const h = bars[j];
    const hoursIn = j - entryIdx;

    // Movimiento favorable (en dirección del trade)
    const fav = dir === 'SHORT'
      ? (entry - h.l) / entry * 100   // SHORT: bajó = bueno
      : (h.h - entry) / entry * 100;  // LONG:  subió = bueno

    // Movimiento adverso
    const adv = dir === 'SHORT'
      ? (h.h - entry) / entry * 100   // SHORT: subió = malo
      : (entry - h.l) / entry * 100;  // LONG:  bajó = malo

    if (adv > SL_PCT && !slHit) slHit = true;
    if (adv > maxAdv) maxAdv = adv;
    if (fav > maxFav) { maxFav = fav; hourToMaxFav = hoursIn; }

    // Registrar primera vez que toca cada target
    for (const t of TARGETS) {
      if (targetHits[t] === null && fav >= t) targetHits[t] = hoursIn;
    }
  }

  return { maxFav, maxAdv, hourToMaxFav, slHit, targetHits };
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' MOVE DISTRIBUTION ANALYZER');
  console.log(' Pregunta: cuando las señales top disparan, ¿cuánto se mueve el precio?');
  console.log(' ¿Debería el TP ser 1%, 2%, 3%, o 5%?');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // Acumuladores por señal
  const acc = {};
  for (const sig of TOP_SIGNALS) {
    acc[sig.label] = { n:0, maxFavs:[], maxAdvs:[], hoursToMax:[], slHits:0, targetCounts:{} };
    for (const t of TARGETS) acc[sig.label].targetCounts[t] = 0;
  }

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ ${symbol}...`);
    let bars1h, bars4h;
    try {
      [bars1h, bars4h] = await Promise.all([
        fetchKlines(symbol,'1h'), fetchKlines(symbol,'4h')
      ]);
    } catch(e) { process.stdout.write(` ERR\n`); continue; }
    process.stdout.write(` ${bars1h.length}h\n`);

    const c=bars1h.map(b=>b.c),h=bars1h.map(b=>b.h),l=bars1h.map(b=>b.l);
    const rsi=calcRsi(c), ci=calcCI(h,l,c), adx=calcADX(h,l,c);
    const imp=calcImpulse4h(bars4h);

    for (let i=50; i<bars1h.length-MAX_HOLD_H; i++) {
      const s2=getRegime(ci[i],adx[i]); if(!s2) continue;
      const rsiPat=classifyRsi(rsi,i); if(!rsiPat) continue;
      const s1=getImpulse(bars1h[i].t,imp);

      for (const sig of TOP_SIGNALS) {
        if (sig.s1!==s1 || sig.s2!==s2 || sig.rsi!==rsiPat) continue;
        const trade = analyzeTrade(bars1h, i, sig.dir);
        const a = acc[sig.label];
        a.n++;
        a.maxFavs.push(trade.maxFav);
        a.maxAdvs.push(trade.maxAdv);
        a.hoursToMax.push(trade.hourToMaxFav);
        if (trade.slHit) a.slHits++;
        for (const t of TARGETS) if (trade.targetHits[t] !== null) a.targetCounts[t]++;
      }
    }
  }

  // ── IMPRIMIR RESULTADOS ────────────────────────────────────────────────────

  for (const sig of TOP_SIGNALS) {
    const a = acc[sig.label];
    if (a.n < 5) { console.log(`\n${sig.label}: N=${a.n} (insuficiente)\n`); continue; }

    const avg = arr => arr.length ? (arr.reduce((s,v)=>s+v,0)/arr.length).toFixed(2) : '0';
    const pct = (count, n) => (count/n*100).toFixed(0);
    const median = arr => {
      const s = [...arr].sort((a,b)=>a-b);
      return s.length ? s[Math.floor(s.length/2)].toFixed(2) : '0';
    };
    const p80 = arr => {
      const s = [...arr].sort((a,b)=>a-b);
      return s.length ? s[Math.floor(s.length*0.8)].toFixed(2) : '0';
    };

    console.log(`\n${'═'.repeat(60)}`);
    console.log(` ${sig.label} → ${sig.dir}   (N=${a.n})`);
    console.log('═'.repeat(60));
    console.log(` Movimiento favorable máximo en ${MAX_HOLD_H}h:`);
    console.log(`   Promedio: ${avg(a.maxFavs)}%  |  Mediana: ${median(a.maxFavs)}%  |  P80: ${p80(a.maxFavs)}%`);
    console.log(` Max Adverse Excursion (MAE):`);
    console.log(`   Promedio: ${avg(a.maxAdvs)}%  |  SL 1% tocado antes del max: ${pct(a.slHits,a.n)}%`);
    console.log(` Horas hasta el máximo favorable:`);
    console.log(`   Promedio: ${avg(a.hoursToMax)}h  |  Mediana: ${median(a.hoursToMax)}h`);
    console.log(` ¿Qué % alcanzó cada target dentro de ${MAX_HOLD_H}h?`);
    for (const t of TARGETS) {
      const bar = '█'.repeat(Math.round(a.targetCounts[t]/a.n*20));
      const pctVal = pct(a.targetCounts[t], a.n);
      console.log(`   ${String(t).padStart(4)}%: ${pctVal.padStart(3)}%  ${bar}`);
    }
    console.log(` Conclusión TP óptimo:`);
    const tp1pct  = parseInt(pct(a.targetCounts[1.0], a.n));
    const tp2pct  = parseInt(pct(a.targetCounts[2.0], a.n));
    const tp3pct  = parseInt(pct(a.targetCounts[3.0], a.n));
    const slPct   = parseInt(pct(a.slHits, a.n));
    if (tp3pct >= 60 && slPct <= 20) {
      console.log(`   ✅ TP 3% viable — ${tp3pct}% alcanza 3%, solo ${slPct}% toca SL antes`);
    } else if (tp2pct >= 65 && slPct <= 25) {
      console.log(`   ✅ TP 2% viable — ${tp2pct}% alcanza 2%, solo ${slPct}% toca SL antes`);
    } else if (tp1pct >= 75) {
      console.log(`   ✅ TP 1% es el correcto — ${tp1pct}% alcanza 1%, movimientos más cortos`);
    } else {
      console.log(`   ⚠  Evaluar manualmente — SL: ${slPct}%, TP1%: ${tp1pct}%, TP2%: ${tp2pct}%`);
    }
  }

  console.log('\n\n' + '═'.repeat(60));
  console.log(' RESUMEN — ¿Qué estrategia de salida usar por señal?');
  console.log('═'.repeat(60));
  console.log(' Señal                    | SL1% toca | TP1% | TP2% | TP3% | Recomendación');
  console.log('─'.repeat(80));
  for (const sig of TOP_SIGNALS) {
    const a = acc[sig.label];
    if (a.n < 5) continue;
    const pct = (c,n) => Math.round(c/n*100);
    const sl  = pct(a.slHits, a.n);
    const t1  = pct(a.targetCounts[1.0], a.n);
    const t2  = pct(a.targetCounts[2.0], a.n);
    const t3  = pct(a.targetCounts[3.0], a.n);
    let rec = t3>=60&&sl<=20 ? 'TP 3%' : t2>=65&&sl<=25 ? 'TP 2%' : 'TP 1%';
    console.log(` ${sig.label.padEnd(25)} |   ${String(sl).padStart(2)}%     | ${String(t1).padStart(3)}% | ${String(t2).padStart(3)}% | ${String(t3).padStart(3)}% | ${rec}`);
  }
}

main().catch(e=>{console.error('ERROR:',e.message);process.exit(1);});
