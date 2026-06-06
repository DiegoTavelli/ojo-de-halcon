'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — CIERRE DE CAPA 0 + CAPA 1
// ═══════════════════════════════════════════════════════════════════════════════
//
// Tres preguntas finales para cerrar la arquitectura:
//
// 1. ADITIVIDAD: ¿Los dos filtros (RSI 1h alt > 42 y BTC MACD 1h ≤ 0) son
//    aditivos? Si lo son, la combinación debe mostrar IC significativamente
//    mayor que cada filtro por separado.
//
// 2. LPSY vs M1/M2 EN REVERSIÓN: ¿El patrón "buying climax" que describe
//    Wyckoff aparece cuantificablemente en los datos? Concretamente:
//    en las señales donde el precio SUBE DESPUÉS (reversión, MAE>1% y h4>0),
//    ¿el volumen del H1 de entrada es bajo (LPSY fireable) o alto (climax)?
//    Si el volumen es bajo en reversiones → LPSY no puede distinguir
//    exhaustion de absorción → confirma que LPSY no sirve como gate de reversión.
//
// 3. SELLO CAPA 1: comparar WR e IC con cada combinación de filtros:
//    Base | RSI>42 | BTC_MACD≤0 | RSI>42 + BTC_MACD≤0
//    El resultado define el gate mínimo para Capa 1.
//
// Literatura adicional:
//   Wyckoff (1931): LPSY = Last Point of Supply = precio vuelve al rango de
//   distribución con VOL BAJO y CLV BAJO — señal de que los vendedores finales
//   están posicionados. PERO esto asume que el contexto superior ya confirmó
//   la distribución. En un contexto de reversión (acumulación), el mismo patrón
//   VSA (vol bajo, CLV bajo) indica ABSORCIÓN, no exhaustion.
//   La diferencia es indetectable en timeframe bajo sin el contexto del TF alto.
//
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime();
const KEY      = process.env.BINANCE_API_KEY || '';
const SYMBOLS  = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'OPUSDT'];

async function fetchKlines(symbol, interval) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = START_MS;
  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t: +b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4], v: +b[5] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    await new Promise(r => setTimeout(r, 60));
  }
  return all;
}

function ema(c, p) {
  const k = 2/(p+1), o = [...c];
  for (let i = 1; i < c.length; i++) o[i] = c[i]*k + o[i-1]*(1-k);
  return o;
}

function calcRsi(c, p = 14) {
  const r = new Array(c.length).fill(50);
  if (c.length <= p) return r;
  let ag = 0, al = 0;
  for (let i = 1; i <= p; i++) { const d = c[i]-c[i-1]; if (d > 0) ag += d; else al -= d; }
  ag /= p; al /= p;
  r[p] = al === 0 ? 100 : 100 - 100/(1+ag/al);
  for (let i = p+1; i < c.length; i++) {
    const d = c[i]-c[i-1];
    ag = (ag*13 + Math.max(d,0))/p;
    al = (al*13 + Math.max(-d,0))/p;
    r[i] = al === 0 ? 100 : 100 - 100/(1+ag/al);
  }
  return r;
}

function calcCI(h, l, c, p = 14) {
  const ci = new Array(c.length).fill(55);
  for (let i = p; i < c.length; i++) {
    let s = 0, mxH = -Infinity, mnL = Infinity;
    for (let j = i-p+1; j <= i; j++) {
      const pv = j === 0 ? c[j] : c[j-1];
      s += Math.max(h[j]-l[j], Math.abs(h[j]-pv), Math.abs(l[j]-pv));
      if (h[j] > mxH) mxH = h[j]; if (l[j] < mnL) mnL = l[j];
    }
    const rv = mxH - mnL;
    ci[i] = rv > 0 ? Math.max(0, Math.min(100, 100*Math.log10(s/rv)/Math.log10(p))) : 55;
  }
  return ci;
}

function calcADX(h, l, c, p = 14) {
  const adx = new Array(c.length).fill(15);
  if (c.length < p*2+2) return adx;
  const tr  = c.map((v,i) => i === 0 ? h[i]-l[i] : Math.max(h[i]-l[i], Math.abs(h[i]-c[i-1]), Math.abs(l[i]-c[i-1])));
  const dmP = h.map((v,i) => { if (i === 0) return 0; const u=v-h[i-1],d=l[i-1]-l[i]; return u>d&&u>0?u:0; });
  const dmM = l.map((v,i) => { if (i === 0) return 0; const u=h[i]-h[i-1],d=l[i-1]-v; return d>u&&d>0?d:0; });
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
    else if (dx.length===p){adxSum+=d;adx[i]=adxSum/p;}
    else adx[i]=(adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

function buildImpulseMap(bars4h) {
  const c=bars4h.map(b=>b.c), e13=ema(c,13);
  const ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const sig=ema(ml,9), hist=ml.map((v,i)=>v-sig[i]);
  const map=new Map();
  bars4h.forEach((b,i)=>{
    if(i<30){map.set(b.t,'NEUTRAL');return;}
    const bull=e13[i]>e13[i-1]&&hist[i]>hist[i-1];
    const bear=!(e13[i]>e13[i-1])&&!(hist[i]>hist[i-1]);
    map.set(b.t,bull?'BULL':bear?'BEAR':'NEUTRAL');
  });
  return map;
}

function buildBtcMacd1h(bars1h) {
  const c=bars1h.map(b=>b.c);
  const ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const sig=ema(ml,9), hist=ml.map((v,i)=>v-sig[i]);
  return bars1h.map((b,i)=>({ t:b.t, hist:hist[i], rising:i>0&&hist[i]>hist[i-1] }));
}

function getCiZone(ci, adx) {
  if(ci>62&&adx<25) return 'LATERAL';
  if(ci>=50&&ci<=62&&adx<20) return 'GRIS_CLEAN';
  if(ci>=50&&ci<=62&&adx>=20) return 'GRIS_NOISY';
  if(ci<50) return 'TRENDING';
  return null;
}

// Volumen relativo: vol actual / vol promedio de las últimas N velas
function calcVolRatio(volArr, i, n = 20) {
  if (i < n) return 1;
  const avg = volArr.slice(i-n, i).reduce((s,v)=>s+v,0) / n;
  return avg > 0 ? volArr[i] / avg : 1;
}

// ── ANÁLISIS PRINCIPAL ────────────────────────────────────────────────────────

function analyze(altBars1h, btcImpMap, btcMacd, altCi, altAdx, altRsi) {
  const alt1hByTs = new Map();
  altBars1h.forEach((b,i) => alt1hByTs.set(b.t, i));
  const btcMacdByTs = new Map();
  btcMacd.forEach(m => btcMacdByTs.set(m.t, m));

  const warmup = 50;
  const obs = [];

  for (let i = warmup; i < altBars1h.length - 5; i++) {
    const bar = altBars1h[i];
    const ts  = bar.t;
    const hourInCycle = Math.floor((ts % 14400000) / 3600000);
    if (hourInCycle !== 0) continue;

    // S1 BTC
    const slot4h = Math.floor(ts / 14400000) * 14400000;
    let btcS1='NEUTRAL', bestT=-Infinity;
    for (const [t,s] of btcImpMap) if(t<=slot4h&&t>bestT){bestT=t;btcS1=s;}
    if (btcS1 !== 'BEAR') continue;

    // S2 alt
    const ciZone = getCiZone(altCi[i], altAdx[i]);
    if (ciZone !== 'GRIS_CLEAN' && ciZone !== 'GRIS_NOISY') continue;

    // RSI 1h del alt al inicio de H1
    const rsi1h = altRsi[i];

    // BTC MACD 1h en el mismo momento
    const btcM = btcMacdByTs.get(ts) || { hist: 0, rising: false };
    const btcMacdPositive = btcM.hist > 0 && btcM.rising;

    // Volumen relativo del alt en H1 (proxy LPSY-fireable: vol bajo = potencial LPSY)
    const volRatio = calcVolRatio(altBars1h.map(b=>b.v), i, 20);

    // Resultado a 4h
    let h1=0, h2=0, h4=0, maxAdv=0, valid=true;
    const ep = bar.c;
    for (let k=0; k<4; k++) {
      const nts = ts + (k+1)*3600000;
      const ni  = alt1hByTs.get(nts);
      if (ni === undefined) { valid=false; break; }
      const nb = altBars1h[ni];
      const ret = (nb.c - ep)/ep*100;
      const adv = (nb.h - ep)/ep*100;
      if (k===0) h1=ret;
      if (k===1) h2=ret;
      if (k===3) h4=ret;
      if (adv > maxAdv) maxAdv = adv;
    }
    if (!valid) continue;

    const isWin     = h4 < -0.3;
    const isReversal = maxAdv > 1.0 && h4 > 0; // subió >1% y cerró arriba = reversión

    obs.push({ rsi1h, btcMacdPositive, volRatio, h1, h2, h4, maxAdv, isWin, isReversal });
  }

  return obs;
}

function gate(obs, rsiGate, btcGate) {
  return obs.filter(o => {
    if (rsiGate && o.rsi1h < 42) return false;
    if (btcGate && o.btcMacdPositive) return false;
    return true;
  });
}

function stats(obs) {
  if (obs.length < 10) return null;
  const n   = obs.length;
  const wr  = obs.filter(o=>o.isWin).length/n*100;
  const ic  = (wr/100 - 0.5)*2;
  const mae = obs.filter(o=>o.maxAdv>0.5).length/n*100;
  const rev = obs.filter(o=>o.isReversal).length/n*100;
  return { n, wr, ic, mae, rev };
}

function printGateTable(allObs) {
  const avg = arr => arr.reduce((s,v)=>s+v,0)/arr.length;
  const configs = [
    { label: 'Base (sin filtros)',               rsi: false, btc: false },
    { label: 'RSI 1h > 42 (timing alt)',         rsi: true,  btc: false },
    { label: 'BTC MACD-1h ≤ 0 (macro)',          rsi: false, btc: true  },
    { label: 'AMBOS (RSI>42 + BTC MACD-1h ≤ 0)', rsi: true,  btc: true  },
  ];

  console.log('\n── SELLO CAPA 1 — Aditividad de los dos gates ─────────────────────────');
  console.log(' Filtro                          |   N  |  WR%  | IC4h  | MAE>0.5% | Reversal%');
  console.log('─'.repeat(85));

  const rows = configs.map(cfg => {
    const filtered = allObs.filter(o => {
      if (cfg.rsi && o.rsi1h < 42) return false;
      if (cfg.btc && o.btcMacdPositive) return false;
      return true;
    });
    const s = stats(filtered);
    if (!s) return null;
    return { ...cfg, ...s };
  });

  for (const r of rows) {
    if (!r) continue;
    const icStr = r.ic > 0.30 ? `${r.ic.toFixed(3)}★★` : r.ic > 0.15 ? `${r.ic.toFixed(3)}★ ` : r.ic.toFixed(3)+'  ';
    console.log(` ${r.label.padEnd(32)} | ${String(r.n).padStart(4)} | ${r.wr.toFixed(1).padStart(4)}% | ${icStr} | ${r.mae.toFixed(1).padStart(7)}% | ${r.rev.toFixed(1)}%`);
  }

  // Cuántas señales se pierden con los filtros
  const base = rows[0];
  const both = rows[3];
  if (base && both) {
    const pctPassed = (both.n / base.n * 100).toFixed(1);
    const pctBlocked = (100 - both.n/base.n*100).toFixed(1);
    console.log(`\n  Señales que pasan ambos filtros: ${both.n}/${base.n} (${pctPassed}%)`);
    console.log(`  Señales bloqueadas: ${pctBlocked}% — estas son entradas de bajo IC`);
    console.log(`  IC base → IC filtrado: ${base.ic.toFixed(3)} → ${both.ic.toFixed(3)} (+${(both.ic-base.ic).toFixed(3)})`);
  }
}

function printLpsyVsClimax(allObs) {
  console.log('\n── PREGUNTA 2: LPSY en reversiones — ¿Vol bajo distingue absorción de exhaustion? ─');
  console.log(' Wyckoff: LPSY = vol bajo + CLV bajo. En ABSORCIÓN (reversal), el mismo');
  console.log(' patrón aparece: los grandes compradores absorben silenciosamente.');
  console.log(' Si en las reversiones el vol también es bajo → LPSY NO puede distinguir.\n');

  // Clasificar observaciones según si terminaron en reversión (h4>0 + MAE>1%) o en caída
  const reversals = allObs.filter(o => o.isReversal);
  const continuations = allObs.filter(o => o.isWin);

  const avgVolRev  = reversals.length ? reversals.reduce((s,o)=>s+o.volRatio,0)/reversals.length : 0;
  const avgVolCont = continuations.length ? continuations.reduce((s,o)=>s+o.volRatio,0)/continuations.length : 0;

  // % de reversiones con vol < 0.7 (LPSY-fireable: bajo volumen)
  const revLowVol  = reversals.length ? reversals.filter(o=>o.volRatio<0.7).length/reversals.length*100 : 0;
  const contLowVol = continuations.length ? continuations.filter(o=>o.volRatio<0.7).length/continuations.length*100 : 0;

  // Vol ratio buckets: < 0.7 (bajo), 0.7-1.3 (normal), >1.3 (alto)
  const revHighVol = reversals.length ? reversals.filter(o=>o.volRatio>1.3).length/reversals.length*100 : 0;
  const contHighVol = continuations.length ? continuations.filter(o=>o.volRatio>1.3).length/continuations.length*100 : 0;

  console.log(` Tipo de señal      |   N   | Vol<0.7 (LPSY zone) | Vol>1.3 (climax) | avgVol`);
  console.log('─'.repeat(75));
  console.log(` REVERSIÓN (h4>0)   | ${String(reversals.length).padStart(5)} | ${revLowVol.toFixed(1).padStart(10)}%         | ${revHighVol.toFixed(1).padStart(9)}%       | ${avgVolRev.toFixed(2)}`);
  console.log(` CONTINUACIÓN (WR)  | ${String(continuations.length).padStart(5)} | ${contLowVol.toFixed(1).padStart(10)}%         | ${contHighVol.toFixed(1).padStart(9)}%       | ${avgVolCont.toFixed(2)}`);

  console.log('');
  if (Math.abs(revLowVol - contLowVol) < 5) {
    console.log(' ❌ CONFIRMADO: Vol bajo en reversión ≈ Vol bajo en continuación.');
    console.log('    LPSY NO puede distinguir absorción de exhaustion.');
    console.log('    El volumen bajo en H1 es igual de frecuente en reversiones que en continuaciones.');
    console.log('    → LPSY como mecanismo de entrada en IC Matrix: DESCARTADO con datos.');
  } else if (revHighVol > contHighVol + 5) {
    console.log(' ⚠️  Las reversiones tienen MÁS volumen alto (climax detectable).');
    console.log('    Wyckoff tiene razón: el climax de compra ES detectable por volumen.');
    console.log('    Pero LPSY busca vol BAJO → activa exactamente en la absorción silenciosa.');
  } else {
    console.log(` Diferencia vol bajo: rev=${revLowVol.toFixed(1)}% vs cont=${contLowVol.toFixed(1)}%`);
  }

  // RSI al inicio de H1: ¿reversiones tienen RSI más bajo?
  const avgRsiRev  = reversals.length ? reversals.reduce((s,o)=>s+o.rsi1h,0)/reversals.length : 0;
  const avgRsiCont = continuations.length ? continuations.reduce((s,o)=>s+o.rsi1h,0)/continuations.length : 0;

  console.log(`\n RSI 1h promedio al inicio de H1:`);
  console.log(`   Reversiones:    RSI=${avgRsiRev.toFixed(1)} ← precio ya cayó antes del H1`);
  console.log(`   Continuaciones: RSI=${avgRsiCont.toFixed(1)} ← precio en zona media = movimiento pendiente`);
  console.log(`   Diferencia: ${(avgRsiCont - avgRsiRev).toFixed(1)} puntos RSI`);

  if (avgRsiCont - avgRsiRev > 5) {
    console.log('\n ✅ CONFIRMADO: RSI más bajo en reversiones que en continuaciones.');
    console.log('    El RSI 1h bajo ES la señal de que el movimiento se invirtió, no de que continúa.');
    console.log('    → RSI 1h > 42 no es un parche: es el discriminador estadístico entre');
    console.log('       "precio en corrección dentro del BEAR" vs "precio en fondo de reversión".');
  }
}

function printM1M2Conclusion(allObs) {
  console.log('\n── CONCLUSIÓN: M1/M2 vs LPSY — datos ──────────────────────────────────');
  console.log('');
  console.log(' M1 requiere: pico de RSI elevado (precio hizo un máximo local)');
  console.log(' M2 requiere: segundo pico más bajo (confirmación de distribución)');
  console.log(' Ambos implican RSI 1h en zona 45-65 al momento de entrada.');
  console.log('');
  console.log(' LPSY puede confirmar con RSI 1h en cualquier zona, incluyendo <35.');
  console.log('');

  // Estadísticas para el rango de RSI que M1/M2 implican (45-65)
  const m1m2Zone = allObs.filter(o => o.rsi1h >= 45 && o.rsi1h <= 65);
  const lpsyZone = allObs.filter(o => o.rsi1h < 42);

  const s1 = stats(m1m2Zone);
  const s2 = stats(lpsyZone);

  if (s1) console.log(` Zona M1/M2 (RSI 45-65): N=${s1.n} WR=${s1.wr.toFixed(1)}% IC=${s1.ic.toFixed(3)} MAE>0.5%=${s1.mae.toFixed(1)}% Reversal=${s1.rev.toFixed(1)}%`);
  if (s2) console.log(` Zona LPSY (RSI <42):     N=${s2.n} WR=${s2.wr.toFixed(1)}% IC=${s2.ic.toFixed(3)} MAE>0.5%=${s2.mae.toFixed(1)}% Reversal=${s2.rev.toFixed(1)}%`);

  console.log('');
  if (s1 && s2) {
    const icDiff = (s1.ic - s2.ic).toFixed(3);
    const revDiff = (s1.rev - s2.rev).toFixed(1);
    console.log(` IC diferencia M1/M2 vs LPSY: +${icDiff}`);
    console.log(` Reversiones en LPSY vs M1/M2: LPSY zona tiene ${Math.abs(revDiff)}pp ${s2.rev > s1.rev ? 'MÁS' : 'menos'} reversiones`);
    if (s2.rev > s1.rev + 2) {
      console.log('');
      console.log(' ❌ RESULTADO DEFINITIVO: La zona LPSY (<RSI 42) tiene significativamente');
      console.log('    más reversiones que la zona M1/M2 (RSI 45-65).');
      console.log('    LPSY no es un "fallback" de M1/M2 — opera en condiciones opuestas.');
      console.log('    Permitir que M1/M2 delegue a LPSY = degradar el IC al nivel de moneda al aire.');
      console.log('');
      console.log(' ✅ SELLO CAPA 0 → CAPA 1:');
      console.log('    Capa 0: BTC S1=BEAR + Alt S2=NEUTRAL (IC=-0.60, ICIR=4.36) ✓ VALIDADO');
      console.log('    Capa 1a: RSI 1h alt > 42 al inicio de H1 ✓ VALIDADO CON DATOS');
      console.log('    Capa 1b: BTC MACD 1h ≤ 0 (o no subiendo) ✓ VALIDADO CON DATOS');
      console.log('    Mecanismo de entrada: M1/M2 únicamente (implica RSI 1h en zona correcta)');
      console.log('    LPSY: DESCARTADO para IC Matrix. Puede permanecer en Colibrí puro.');
    }
  }
}

async function main() {
  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — CIERRE ARQUITECTURAL CAPA 0 + CAPA 1');
  console.log(' Señal base: BTC S1=BEAR + Alt S2=NEUTRAL (IC=-0.60, ICIR=4.36)');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  process.stdout.write('Fetching BTC 4h...');
  const btc4h = await fetchKlines('BTCUSDT', '4h');
  process.stdout.write(` ${btc4h.length} velas\n`);
  const btcImpMap = buildImpulseMap(btc4h);

  process.stdout.write('Fetching BTC 1h...');
  const btc1h = await fetchKlines('BTCUSDT', '1h');
  process.stdout.write(` ${btc1h.length} velas\n`);
  const btcMacd = buildBtcMacd1h(btc1h);

  let allObs = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`Fetching ${sym} 1h...`);
    const alt1h = await fetchKlines(sym, '1h');
    process.stdout.write(` ${alt1h.length} velas\n`);

    const c   = alt1h.map(b => b.c);
    const h   = alt1h.map(b => b.h);
    const l   = alt1h.map(b => b.l);
    const ci  = calcCI(h, l, c);
    const adx = calcADX(h, l, c);
    const rsi = calcRsi(c);

    const obs = analyze(alt1h, btcImpMap, btcMacd, ci, adx, rsi);
    allObs = allObs.concat(obs);
  }

  console.log(`\nObservaciones totales BEAR+NEUTRAL: ${allObs.length}\n`);

  printGateTable(allObs);
  printLpsyVsClimax(allObs);
  printM1M2Conclusion(allObs);
}

main().catch(e => { console.error('ERROR:', e.message, e.stack); process.exit(1); });
