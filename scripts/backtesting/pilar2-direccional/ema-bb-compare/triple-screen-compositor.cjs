'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// TRIPLE SCREEN COMPOSITOR
// ═══════════════════════════════════════════════════════════════════════════════
//
// Extiende rsi-pattern-compositor.cjs con Screen 1 (MACD 4h Impulse por símbolo)
//
// HIPÓTESIS CENTRAL:
//   Cuando Screen 1 (MACD 4h) + Screen 2 (CI+ADX) + RSI pattern se ALINEAN,
//   el sesgo direccional sube de 48% (compositor anterior) a 60%+
//
// DIMENSIONES:
//   Screen 1: MACD 4h Impulse state (BULL / BEAR / NEUTRAL)
//   Screen 2: CI+ADX regime (LATERAL / GRIS_CLEAN / GRIS_NOISY / TRENDING)
//   RSI:      Patrón RSI 1h (plateau, center cross, failure swing...)
//   Outcome:  precio UP/DOWN/FLAT a 4h y 8h
//
// OUTPUT: combinaciones de 3 capas con sesgo ≥ 58% y N ≥ 15
//         → estas son las entradas accionables del sistema
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOLS  = ['SOLUSDT', 'ATOMUSDT', 'DOTUSDT', 'AVAXUSDT', 'LINKUSDT'];
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);
const MIN_MOVE_PCT = 0.5;
const OUTCOME_H    = [4, 8];
const MIN_N        = 15;   // mínimo observaciones para reportar
const BIAS_THR     = 58;   // % mínimo para considerar sesgo accionable

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval, startMs, endMs) {
  const all = [];
  let cursor = startMs;
  const step = interval === '4h' ? 14400000 : 3600000;
  while (cursor < endMs) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endMs}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d=''; r.on('data',c=>d+=c);
               r.on('end',()=>{ try{res(JSON.parse(d));}catch(e){rej(e);} }); }
      ).on('error', rej)
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t:+b[0], h:+b[2], l:+b[3], c:+b[4] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    await new Promise(r => setTimeout(r, 100));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(closes, p) {
  const k = 2/(p+1), out = [...closes];
  for (let i=1; i<closes.length; i++) out[i] = closes[i]*k + out[i-1]*(1-k);
  return out;
}

function calcRsi(closes, p=14) {
  const rsi = new Array(closes.length).fill(50);
  if (closes.length <= p) return rsi;
  let ag=0, al=0;
  for (let i=1;i<=p;i++){const d=closes[i]-closes[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=p; al/=p;
  rsi[p] = al===0?100:100-100/(1+ag/al);
  for (let i=p+1;i<closes.length;i++){
    const d=closes[i]-closes[i-1];
    ag=(ag*(p-1)+Math.max(d,0))/p; al=(al*(p-1)+Math.max(-d,0))/p;
    rsi[i]=al===0?100:100-100/(1+ag/al);
  }
  return rsi;
}

function calcCI(h,l,c,p=14){
  const ci=new Array(c.length).fill(50);
  for(let i=p;i<c.length;i++){
    let s=0,mxH=-Infinity,mnL=Infinity;
    for(let j=i-p+1;j<=i;j++){
      const pv=j===0?c[j]:c[j-1];
      s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));
      if(h[j]>mxH)mxH=h[j];if(l[j]<mnL)mnL=l[j];
    }
    const r=mxH-mnL;
    ci[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;
  }
  return ci;
}

function calcADX(h,l,c,p=14){
  const adx=new Array(c.length).fill(20);
  if(c.length<p*2+2)return adx;
  const tr=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  const dmP=h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});
  const dmM=l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[];let adxSum=0;
  for(let i=p+1;i<c.length;i++){
    a14=a14-a14/p+tr[i];p14=p14-p14/p+dmP[i];m14=m14-m14/p+dmM[i];
    const dp=a14>0?p14/a14*100:0,dm=a14>0?m14/a14*100:0;
    const s=dp+dm,d=s>0?Math.abs(dp-dm)/s*100:0;
    dx.push({i,d});
    if(dx.length<p)adxSum+=d;
    else if(dx.length===p){adxSum+=d;adx[i]=adxSum/p;}
    else adx[i]=(adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

// ── MACD 4H IMPULSE (Screen 1) ────────────────────────────────────────────────
// Elder Impulse System: EMA13 slope + MACD Histogram slope
// GREEN: ambos subiendo | RED: ambos bajando | NEUTRAL: mixto

function calcImpulse4h(bars4h) {
  const closes = bars4h.map(b => b.c);
  const ema13  = ema(closes, 13);
  const macd   = ema(closes, 12).map((v,i) => v - ema(closes, 26)[i]);
  const signal = ema(macd, 9);
  const hist   = macd.map((v,i) => v - signal[i]);

  const impulse = bars4h.map((b, i) => {
    if (i < 26 + 13) return { t: b.t, state: 'NEUTRAL' };
    const emaUp   = ema13[i] > ema13[i-1];
    const histUp  = hist[i]  > hist[i-1];
    let state = 'NEUTRAL';
    if (emaUp && histUp)   state = 'BULL';
    if (!emaUp && !histUp) state = 'BEAR';
    return { t: b.t, state };
  });

  // Mapa timestamp → state para lookup rápido
  const map = new Map();
  for (const { t, state } of impulse) map.set(t, state);
  return map;
}

// Para una vela 1h, obtener el estado del candle 4h que la contiene
function getImpulse(ts1h, impulseMap) {
  const slot4h = Math.floor(ts1h / 14400000) * 14400000;
  // buscar la última vela 4h que no exceda ts1h
  let best = 'NEUTRAL', bestT = -Infinity;
  for (const [t, state] of impulseMap) {
    if (t <= slot4h && t > bestT) { bestT = t; best = state; }
  }
  return best;
}

// ── REGIME (Screen 2) ─────────────────────────────────────────────────────────

function getRegime(ci, adx) {
  if (ci > 62 && adx < 25)  return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20) return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

// ── RSI PATTERNS ──────────────────────────────────────────────────────────────

function plateauStreak(rsi, i, minR, maxR) {
  let s=0; for(let j=i;j>=0&&rsi[j]>=minR&&rsi[j]<=maxR;j--)s++; return s;
}

function detectFS(rsi, i, lb=14) {
  const start = Math.max(0, i-lb);
  for(let m1=i-2;m1>=start+2;m1--){
    if(rsi[m1]<55)continue;
    if(rsi[m1]<=rsi[m1-1]||rsi[m1]<=rsi[m1+1])continue;
    let pbMin=Infinity,pbIdx=-1;
    for(let k=m1+1;k<=i;k++)if(rsi[k]<pbMin){pbMin=rsi[k];pbIdx=k;}
    if(pbIdx<0||pbMin>=rsi[m1]-3)continue;
    let m2=-Infinity;
    for(let k=pbIdx+1;k<=i;k++)if(rsi[k]>m2)m2=rsi[k];
    if(m2>0&&m2<rsi[m1]){
      if(rsi[i]<pbMin)return 'FS_TOP_CONF';
      if(m2>pbMin)return 'FS_TOP_FORM';
    }
  }
  for(let m1=i-2;m1>=start+2;m1--){
    if(rsi[m1]>45)continue;
    if(rsi[m1]>=rsi[m1-1]||rsi[m1]>=rsi[m1+1])continue;
    let pbMax=-Infinity,pbIdx=-1;
    for(let k=m1+1;k<=i;k++)if(rsi[k]>pbMax){pbMax=rsi[k];pbIdx=k;}
    if(pbIdx<0||pbMax<=rsi[m1]+3)continue;
    let m2=Infinity;
    for(let k=pbIdx+1;k<=i;k++)if(rsi[k]<m2)m2=rsi[k];
    if(m2<100&&m2>rsi[m1]){
      if(rsi[i]>pbMax)return 'FS_BOT_CONF';
      if(m2<pbMax)return 'FS_BOT_FORM';
    }
  }
  return null;
}

function classifyRsi(rsi, i) {
  if(i<20)return null;
  const r=rsi[i],rp=rsi[i-1];
  if(r>75)return 'EXTREME_OB';
  if(r<25)return 'EXTREME_OS';
  const obS=plateauStreak(rsi,i,58,72),osS=plateauStreak(rsi,i,28,42);
  if(obS>=3)return 'PLATEAU_OB';
  if(osS>=3)return 'PLATEAU_OS';
  const obP=plateauStreak(rsi,i-1,58,72),osP=plateauStreak(rsi,i-1,28,42);
  if(obP>=3&&r<58)return 'PLATEAU_OB_END';
  if(osP>=3&&r>42)return 'PLATEAU_OS_END';
  if(rp<50&&r>=50)return 'CC_UP';
  if(rp>50&&r<=50)return 'CC_DOWN';
  const fs=detectFS(rsi,i);
  if(fs)return fs;
  if(r>=40&&r<=60)return 'NEUTRAL';
  if(r>60&&r<72)return 'OB_APPROACH';
  if(r<40&&r>28)return 'OS_APPROACH';
  return null;
}

// ── OUTCOME ───────────────────────────────────────────────────────────────────

function outcome(bars, i, h) {
  const fi=Math.min(i+h,bars.length-1);
  const pct=(bars[fi].c-bars[i].c)/bars[i].c*100;
  return pct>MIN_MOVE_PCT?'UP':pct<-MIN_MOVE_PCT?'DOWN':'FLAT';
}

function mkCtr(){ return {UP:0,DOWN:0,FLAT:0}; }

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' TRIPLE SCREEN COMPOSITOR — Screen1 × Screen2 × RSI Pattern');
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(' Hipótesis: alineación 3 capas → sesgo ≥ 60%');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // matrix[s1][s2][rsi][Nh] = counter
  const matrix = {};

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ ${symbol}...`);
    let bars1h, bars4h;
    try {
      [bars1h, bars4h] = await Promise.all([
        fetchKlines(symbol, '1h', START_MS, END_MS),
        fetchKlines(symbol, '4h', START_MS, END_MS),
      ]);
    } catch(e) {
      process.stdout.write(` ERROR: ${e.message}\n`); continue;
    }
    process.stdout.write(` ${bars1h.length}×1h  ${bars4h.length}×4h\n`);
    if (bars1h.length < 200) continue;

    const c1h = bars1h.map(b=>b.c), h1h=bars1h.map(b=>b.h), l1h=bars1h.map(b=>b.l);
    const rsi  = calcRsi(c1h);
    const ci   = calcCI(h1h, l1h, c1h);
    const adx  = calcADX(h1h, l1h, c1h);
    const impulseMap = calcImpulse4h(bars4h);

    const warmup = 50;
    for (let i=warmup; i<bars1h.length-Math.max(...OUTCOME_H); i++) {
      const s2 = getRegime(ci[i], adx[i]);
      if (!s2) continue;
      const rsiPat = classifyRsi(rsi, i);
      if (!rsiPat) continue;
      const s1 = getImpulse(bars1h[i].t, impulseMap);

      // Inicializar
      if (!matrix[s1]) matrix[s1] = {};
      if (!matrix[s1][s2]) matrix[s1][s2] = {};
      if (!matrix[s1][s2][rsiPat]) {
        matrix[s1][s2][rsiPat] = {};
        for (const h of OUTCOME_H) matrix[s1][s2][rsiPat][`${h}h`] = mkCtr();
      }

      for (const h of OUTCOME_H) {
        matrix[s1][s2][rsiPat][`${h}h`][outcome(bars1h,i,h)]++;
      }
    }
  }

  // ── ANÁLISIS: buscar combinaciones con sesgo ≥ BIAS_THR ───────────────────

  const S1_ORDER = ['BULL', 'NEUTRAL', 'BEAR'];
  const S2_ORDER = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY', 'TRENDING'];

  const findings = [];

  for (const s1 of S1_ORDER) {
    if (!matrix[s1]) continue;
    for (const s2 of S2_ORDER) {
      if (!matrix[s1][s2]) continue;
      for (const [pat, data] of Object.entries(matrix[s1][s2])) {
        for (const h of OUTCOME_H) {
          const d = data[`${h}h`];
          const n = d.UP + d.DOWN + d.FLAT;
          if (n < MIN_N) continue;
          const upPct  = d.UP   / n * 100;
          const dnPct  = d.DOWN / n * 100;
          const maxPct = Math.max(upPct, dnPct);
          if (maxPct < BIAS_THR) continue;
          const dir = upPct > dnPct ? 'UP' : 'DOWN';
          findings.push({ s1, s2, pat, h: `${h}h`, dir, pct: maxPct.toFixed(1), n,
            upPct: upPct.toFixed(0), dnPct: dnPct.toFixed(0), flatPct: (d.FLAT/n*100).toFixed(0) });
        }
      }
    }
  }

  // Ordenar por sesgo descendente
  findings.sort((a,b) => parseFloat(b.pct) - parseFloat(a.pct));

  // ── IMPRIMIR ────────────────────────────────────────────────────────────────

  if (findings.length === 0) {
    console.log('\n⚠  Sin combinaciones con sesgo ≥ '+BIAS_THR+'% (N ≥ '+MIN_N+')');
    console.log('   → La alineación de 3 capas tampoco supera el umbral.');
    console.log('   → Revisar: ¿el MACD 4h no agrega información direccional?\n');
  } else {
    console.log(`\n✅ ${findings.length} combinaciones con sesgo ≥ ${BIAS_THR}% (N ≥ ${MIN_N})\n`);
    console.log(' Screen1  | Screen2       | RSI Pattern    | TF | Dir  | Bias  | ↑%  ↓%  →%  | N');
    console.log('─'.repeat(95));
    for (const f of findings) {
      const s1 = f.s1.padEnd(8);
      const s2 = f.s2.padEnd(13);
      const pat= f.pat.padEnd(15);
      const dir= f.dir === 'UP' ? '↑ UP ' : '↓ DOWN';
      console.log(` ${s1} | ${s2} | ${pat} | ${f.h} | ${dir} | ${f.pct.padStart(5)}% | ${f.upPct.padStart(3)}% ${f.dnPct.padStart(3)}% ${f.flatPct.padStart(3)}% | ${f.n}`);
    }
  }

  // ── TABLA RESUMEN POR SCREEN 1 STATE ────────────────────────────────────────

  console.log('\n\n══════════════════════════════════════════════════════════');
  console.log(' DISTRIBUCIÓN: ¿el Screen 1 cambia el sesgo del Screen 2?');
  console.log('══════════════════════════════════════════════════════════');
  console.log(' Comparar misma combinación S2+RSI con distinto Screen 1\n');

  // Encontrar patrones que aparecen en múltiples S1 para el mismo S2
  const byS2Rsi = {};
  for (const s1 of S1_ORDER) {
    if (!matrix[s1]) continue;
    for (const s2 of S2_ORDER) {
      if (!matrix[s1][s2]) continue;
      for (const [pat, data] of Object.entries(matrix[s1][s2])) {
        const key = `${s2}|${pat}`;
        if (!byS2Rsi[key]) byS2Rsi[key] = {};
        const d = data['8h'];
        const n = d.UP + d.DOWN + d.FLAT;
        if (n < 10) continue;
        byS2Rsi[key][s1] = {
          n,
          upPct: (d.UP/n*100).toFixed(0),
          dnPct: (d.DOWN/n*100).toFixed(0),
        };
      }
    }
  }

  // Imprimir solo los que aparecen en los 3 Screen 1 states y muestran diferencia
  let printed = 0;
  for (const [key, states] of Object.entries(byS2Rsi)) {
    if (!states.BULL || !states.BEAR || !states.NEUTRAL) continue;
    const [s2, pat] = key.split('|');
    const bullDn  = parseInt(states.BULL.dnPct);
    const bearDn  = parseInt(states.BEAR.dnPct);
    const neutDn  = parseInt(states.NEUTRAL.dnPct);
    const bullUp  = parseInt(states.BULL.upPct);
    const bearUp  = parseInt(states.BEAR.upPct);
    // Solo mostrar si hay diferencia real entre estados
    const diffDn = Math.abs(bullDn - bearDn);
    const diffUp = Math.abs(bullUp - bearUp);
    if (diffDn < 8 && diffUp < 8) continue;

    console.log(` ${s2} + ${pat}:`);
    console.log(`   BULL:    ↑${states.BULL.upPct}% ↓${states.BULL.dnPct}% (N=${states.BULL.n})`);
    console.log(`   NEUTRAL: ↑${states.NEUTRAL.upPct}% ↓${states.NEUTRAL.dnPct}% (N=${states.NEUTRAL.n})`);
    console.log(`   BEAR:    ↑${states.BEAR.upPct}% ↓${states.BEAR.dnPct}% (N=${states.BEAR.n})`);
    console.log(`   Diferencia BULL vs BEAR: ${diffDn > diffUp ? diffDn+'pp en DOWN' : diffUp+'pp en UP'}`);
    console.log('');
    printed++;
    if (printed >= 15) break; // limitar output
  }
  if (printed === 0) {
    console.log(' Screen 1 no diferencia significativamente (< 8pp) los patrones S2+RSI.');
  }

  // ── VEREDICTO ────────────────────────────────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' VEREDICTO');
  console.log('══════════════════════════════════════════════════════════\n');

  const strongFindings = findings.filter(f => parseFloat(f.pct) >= 63 && f.n >= 20);
  if (strongFindings.length >= 3) {
    console.log(' ✅ Screen 1 AGREGA VALOR: ' + strongFindings.length + ' combinaciones con ≥63% y N≥20');
    console.log('    → Incorporar MACD 4h Impulse como Capa 1 en la matriz');
    console.log('    → Estas combinaciones son las entradas accionables del sistema\n');
    console.log('    TOP 5 más potentes:');
    for (const f of strongFindings.slice(0,5)) {
      const strat = f.pat.includes('PLATEAU') || f.pat.includes('EXTREME')
        ? 'BB_DUAL' : 'T1/ET';
      const dir = f.dir === 'UP' ? 'LONG' : 'SHORT';
      console.log(`      ${f.s1} + ${f.s2} + ${f.pat} → ${strat} ${dir} ${f.pct}% (N=${f.n})`);
    }
  } else if (findings.length >= 3) {
    console.log(' ⚠  Screen 1 agrega algo pero señales débiles (< 63% o N bajo)');
    console.log('    → Screen 1 puede usarse como factor de scoring pero no como gate duro');
  } else {
    console.log(' ❌ Screen 1 NO agrega sesgo significativo en combinación con S2+RSI');
    console.log('    → La dirección macro (MACD 4h) no mejora la predictibilidad a 8h');
    console.log('    → Revisar: ¿timeframe 4h es correcto? ¿debería ser Daily?');
    console.log('    → O: el edge del sistema viene de price action (mecha+BB), no del contexto macro');
  }
}

main().catch(e => {
  console.error('ERROR:', e.message, e.stack);
  process.exit(1);
});
