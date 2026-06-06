'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// IC Matrix — Test MASTER definitivo
// OPUSDT | 2022-01-01 → hoy
//
// Bidireccional:  SHORT (4h BEAR+NEUTRAL, 1h BULL, M1 RSI>60)
//                 LONG  (4h BULL+NEUTRAL, 1h BEAR, L1 RSI<40)
//
// SL/TP:    dinámico ATR 4h, simétrico 1:1 (TP = misma distancia que SL)
//           SL = extremo_vela ± ATR×SL_MULT
//           TP = entry ∓ distancia_SL  (R:R exactamente 1:1)
//
// Sin timeout:  la posición corre hasta SL o TP. Max 192 velas (48h) como
//               cap de seguridad — si se alcanza se registra como UNRESOLVED.
//
// Leverage:  7x aplicado al PnL
//
// Salidas:
//   Parte 1 — Calibración SL/TP: distintos multiplicadores ATR, sin filtros
//   Parte 2 — Matriz probabilística acumulativa de capas (SHORT y LONG)
//   Parte 3 — Señales oro: WR/PnL por score compuesto final
// ══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYM     = 'OPUSDT';
const START   = new Date('2022-01-01').getTime();
const END     = Date.now();
const KEY     = process.env.BINANCE_API_KEY || '';
const LEV     = 7;
const MAX_BARS = 192; // cap de seguridad: 48h sin resolución → UNRESOLVED

// ── Fetching ─────────────────────────────────────────────────────────────────
function fetchKlines(symbol, interval, start, end, limit=1000) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=${limit}`;
    https.get({ hostname:'fapi.binance.com', path:url, headers:{'X-MBX-APIKEY':KEY} },
      r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>{ try{res(JSON.parse(d))}catch(e){rej(e)} }); }
    ).on('error', rej);
  });
}

async function fetchAll(symbol, interval) {
  const bars=[]; let cur=START;
  while (cur < END) {
    const batch = await fetchKlines(symbol, interval, cur, END, 1000);
    if (!Array.isArray(batch) || !batch.length) break;
    bars.push(...batch);
    cur = +batch[batch.length-1][0] + 1;
    if (batch.length < 1000) break;
  }
  if (!bars.length) throw new Error(`Sin datos para ${symbol} ${interval}`);
  return bars;
}

// ── Indicadores ───────────────────────────────────────────────────────────────
function ema(arr, p) {
  const k=2/(p+1), out=[...arr];
  for (let i=1; i<arr.length; i++) out[i]=arr[i]*k+out[i-1]*(1-k);
  return out;
}

function calcRsi(closes, p=14) {
  const r = new Array(closes.length).fill(null);
  if (closes.length <= p) return r;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=closes[i]-closes[i-1]; d>0?ag+=d:al-=d; }
  ag/=p; al/=p;
  r[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1; i<closes.length; i++) {
    const d=closes[i]-closes[i-1];
    ag=(ag*(p-1)+Math.max(d,0))/p;
    al=(al*(p-1)+Math.max(-d,0))/p;
    r[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return r;
}

function calcATR(bars, p=14) {
  const atr = new Array(bars.length).fill(null);
  const tr = i => {
    const h=+bars[i][2], l=+bars[i][3], pc=+bars[i-1][4];
    return Math.max(h-l, Math.abs(h-pc), Math.abs(l-pc));
  };
  let sum=0;
  for (let i=1; i<=p && i<bars.length; i++) sum+=tr(i);
  if (bars.length > p) {
    atr[p] = sum/p;
    for (let i=p+1; i<bars.length; i++) atr[i]=(atr[i-1]*(p-1)+tr(i))/p;
  }
  return atr;
}

// Construye mapa ts→{s1, macdHist, rsi}
// No agrega entradas para el período de warmup (<30 barras) — no hay valores
function buildContextMap(bars) {
  const c   = bars.map(b=>+b[4]);
  const e13 = ema(c,13);
  const ml  = ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const sig = ema(ml,9);
  const hist= ml.map((v,i)=>v-sig[i]);
  const rsi = calcRsi(c);
  const map = new Map();
  for (let i=30; i<bars.length; i++) {
    const bull = e13[i]>e13[i-1] && hist[i]>hist[i-1];
    const bear = e13[i]<e13[i-1] && hist[i]<hist[i-1];
    map.set(+bars[i][0], {
      s1: bull?'BULL': bear?'BEAR':'NEUTRAL',
      macdHist: hist[i],
      rsi: rsi[i]
    });
  }
  return map;
}

const SLOT_4H = 4*3600*1000;
const SLOT_1H =   3600*1000;

// Sin fallback silencioso — lanza error si no hay dato válido
function get4h(ts, map4h) {
  const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
  let best=null, bt=-Infinity;
  for (const [t,v] of map4h) if (t<=slot && t>bt) { bt=t; best=v; }
  if (best===null) throw new Error(`Sin dato 4h para ${new Date(ts).toISOString()}`);
  return best;
}

function get1h(ts, map1h) {
  const slot = Math.floor(ts/SLOT_1H)*SLOT_1H;
  const val  = map1h.get(slot);
  if (val===undefined) throw new Error(`Sin dato 1h para ${new Date(slot).toISOString()}`);
  return val;
}

function getATR4h(ts, atrMap) {
  const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
  let best=null, bt=-Infinity;
  for (const [t,v] of atrMap) if (t<=slot && t>bt) { bt=t; best=v; }
  if (best===null) throw new Error(`Sin ATR 4h para ${new Date(ts).toISOString()}`);
  return best;
}

function hourIn4hWindow(ts) {
  return Math.floor((ts % SLOT_4H) / SLOT_1H); // 0,1,2,3
}

// ── Simulación SL/TP sin timeout ──────────────────────────────────────────────
// Retorna { outcome:'SL'|'TP'|'UNRESOLVED', pnlPct, mae, mfe, barsHeld }
function simulate(bars15m, idx, entry, sl, tp, dir) {
  let mae=0, mfe=0;
  for (let k=1; k<=MAX_BARS && idx+k < bars15m.length; k++) {
    const b = bars15m[idx+k];
    const high=+b[2], low=+b[3], close=+b[4];

    const adv = dir==='SHORT' ? (high-entry)/entry*100 : (entry-low)/entry*100;
    const fav = dir==='SHORT' ? (entry-low)/entry*100  : (high-entry)/entry*100;
    if (adv>mae) mae=adv;
    if (fav>mfe) mfe=fav;

    if (dir==='SHORT') {
      if (high>=sl) return { outcome:'SL', pnlPct:(entry-sl)/entry*100, mae, mfe, barsHeld:k };
      if (low <=tp) return { outcome:'TP', pnlPct:(entry-tp)/entry*100, mae, mfe, barsHeld:k };
    } else {
      if (low <=sl) return { outcome:'SL', pnlPct:(sl-entry)/entry*100, mae, mfe, barsHeld:k };
      if (high>=tp) return { outcome:'TP', pnlPct:(tp-entry)/entry*100, mae, mfe, barsHeld:k };
    }

    if (k===MAX_BARS) {
      const pnl = dir==='SHORT' ? (entry-close)/entry*100 : (close-entry)/entry*100;
      return { outcome:'UNRESOLVED', pnlPct:pnl, mae, mfe, barsHeld:k };
    }
  }
  const last = bars15m[Math.min(idx+MAX_BARS, bars15m.length-1)];
  const pnl  = dir==='SHORT' ? (entry-+last[4])/entry*100 : (+last[4]-entry)/entry*100;
  return { outcome:'UNRESOLVED', pnlPct:pnl, mae, mfe, barsHeld:MAX_BARS };
}

// ── Score compuesto en el momento de entrada ───────────────────────────────────
function computeScore(rsiVal, peakCount, ratio, h4win, dir) {
  let s=0;
  if (dir==='SHORT') {
    if (rsiVal>=75) s+=3; else if (rsiVal>=70) s+=2; else if (rsiVal>=65) s+=1;
  } else {
    if (rsiVal<=25) s+=3; else if (rsiVal<=30) s+=2; else if (rsiVal<=35) s+=1;
  }
  if (peakCount>=3) s+=2; else if (peakCount>=2) s+=1;
  if (ratio!==null) { if (ratio>=0.25) s+=2; else if (ratio>=0.15) s+=1; }
  if (h4win<=1) s+=1;
  return s;
}

// ── Stats helpers ─────────────────────────────────────────────────────────────
function stats(arr) {
  if (!arr.length) return null;
  const n   = arr.length;
  const tp  = arr.filter(t=>t.outcome==='TP').length;
  const sl  = arr.filter(t=>t.outcome==='SL').length;
  const ur  = arr.filter(t=>t.outcome==='UNRESOLVED').length;
  const wins= arr.filter(t=>t.pnlPct>0).length;
  const sumP= arr.reduce((a,t)=>a+t.pnlPct,0);
  const maeA= arr.reduce((a,t)=>a+t.mae,0)/n;
  const mfeA= arr.reduce((a,t)=>a+t.mfe,0)/n;
  return { n, wins, wr:wins/n*100, avgPnl:sumP/n, totalPnl:sumP,
           tp, sl, ur, maeA, mfeA };
}

const SEP  = '═'.repeat(80);
const DASH = '─'.repeat(80);

function fmtRow(label, s, base=null) {
  if (!s || s.n<5) { console.log(` ${label}: N<5`); return; }
  const dwr  = base ? `  Δ${(s.wr-base.wr>=0?'+':'')}${(s.wr-base.wr).toFixed(1)}pp` : '';
  const dpnl = base ? `  Δ${(s.avgPnl-base.avgPnl>=0?'+':'')}${((s.avgPnl-base.avgPnl)*LEV).toFixed(2)}%7x` : '';
  console.log(
    ` ${label.padEnd(42)}` +
    ` N=${String(s.n).padStart(5)}` +
    `  WR=${s.wr.toFixed(1).padStart(5)}%` +
    `  avg=${s.avgPnl.toFixed(3)}%` +
    `  7x=${(s.avgPnl*LEV).toFixed(2).padStart(6)}%` +
    `  SL=${(s.sl/s.n*100).toFixed(0).padStart(2)}%` +
    `  TP=${(s.tp/s.n*100).toFixed(0).padStart(2)}%` +
    `  UR=${(s.ur/s.n*100).toFixed(0).padStart(2)}%` +
    `  MAE=${s.maeA.toFixed(2)}%  MFE=${s.mfeA.toFixed(2)}%` +
    dwr + dpnl
  );
}

// ══════════════════════════════════════════════════════════════════════════════
async function main() {
  process.stdout.write(`Fetching ${SYM} 4h...`); const bars4h = await fetchAll(SYM,'4h'); process.stdout.write(` ${bars4h.length}\n`);
  process.stdout.write(`Fetching ${SYM} 1h...`); const bars1h = await fetchAll(SYM,'1h'); process.stdout.write(` ${bars1h.length}\n`);
  process.stdout.write(`Fetching ${SYM} 15m...`);const bars15m= await fetchAll(SYM,'15m');process.stdout.write(` ${bars15m.length}\n`);

  const map4h  = buildContextMap(bars4h);
  const map1h  = buildContextMap(bars1h);
  const atr4hArr = calcATR(bars4h);
  const atrMap = new Map();
  bars4h.forEach((b,i) => { if (atr4hArr[i]!==null) atrMap.set(+b[0], atr4hArr[i]); });

  const closes15m = bars15m.map(b=>+b[4]);
  const rsi15m    = calcRsi(closes15m);
  const LOOKBACK  = 40;

  // ── Detección de TODAS las señales M1/L1 (sin filtros de capa) ────────────
  const signals = [];
  let warmupSkip = 0;

  for (let i=LOOKBACK+1; i<bars15m.length-MAX_BARS-2; i++) {
    if (rsi15m[i]===null || rsi15m[i-1]===null || rsi15m[i+1]===null) continue;

    const rNow=rsi15m[i], rPrev=rsi15m[i-1], rNext=rsi15m[i+1];
    const isM1 = rNow>60 && rNow>rPrev && rNow>rNext;
    const isL1 = rNow<40 && rNow<rPrev && rNow<rNext;
    if (!isM1 && !isL1) continue;

    const dir = isM1 ? 'SHORT' : 'LONG';
    const ts  = +bars15m[i][0];

    let ctx4h, ctx1h, atr4;
    try {
      ctx4h = get4h(ts, map4h);
      ctx1h = get1h(ts, map1h);
      atr4  = getATR4h(ts, atrMap);
    } catch(e) { warmupSkip++; continue; }

    const entry    = +bars15m[i][4];
    const extreme  = dir==='SHORT' ? +bars15m[i][2] : +bars15m[i][3];

    // SL/TP simétrico 1:1 basado en ATR 4h con multiplicador 0.2
    const SL_MULT  = 0.20;
    const slDist   = Math.abs(extreme - entry) + atr4 * SL_MULT;
    const sl       = dir==='SHORT' ? entry + slDist : entry - slDist;
    const tp       = dir==='SHORT' ? entry - slDist : entry + slDist;

    // Coherencia: sl y tp deben estar del lado correcto
    if (dir==='SHORT' && (sl<=entry || tp>=entry)) continue;
    if (dir==='LONG'  && (sl>=entry || tp<=entry)) continue;

    // Contexto de capas
    const { s1: s4h, macdHist: hist4h } = ctx4h;
    const { s1: s1h, rsi: rsi1h }        = ctx1h;
    const h4win = hourIn4hWindow(ts);

    // Capa 0: ¿contexto 4h favorable para esta dirección?
    const c0ok = dir==='SHORT'
      ? (s4h==='BEAR'||s4h==='NEUTRAL')
      : (s4h==='BULL'||s4h==='NEUTRAL');

    // Capa 1: ¿S1_1h confirma (pullback contra tendencia)?
    const c1ok = dir==='SHORT'
      ? s1h !== 'BEAR'
      : s1h !== 'BULL';

    // Filtro H3: última hora de la ventana 4h — degradación confirmada
    const notH3 = h4win < 3;

    // RSI height/depth ≥65 o ≤35
    const rsiStrong = dir==='SHORT' ? rNow>=65 : rNow<=35;

    // Setup origin: RSI 1h en zona extrema al momento de la señal
    const originOB = rsi1h!==null && rsi1h>65;
    const originOS = rsi1h!==null && rsi1h<35;
    const originConf = dir==='SHORT' ? originOB : originOS;

    // IC Score 4h
    const icScore = hist4h / entry * 100;

    // Swing desde trough (SHORT) o peak (LONG)
    let peakCount=0, ratio=null;
    if (dir==='SHORT') {
      let trIdx=-1, trRsi=Infinity;
      for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
        if (rsi15m[j]!==null && rsi15m[j]<45 && rsi15m[j]<trRsi) { trRsi=rsi15m[j]; trIdx=j; }
      }
      if (trIdx!==-1) {
        const rsiSwing = rNow-trRsi;
        const priceSwing = (entry-+bars15m[trIdx][4])/+bars15m[trIdx][4]*100;
        ratio = rsiSwing===0 ? 0 : priceSwing/rsiSwing;
        for (let j=trIdx+1; j<i; j++) {
          if (rsi15m[j]!==null&&rsi15m[j]>55&&rsi15m[j]>rsi15m[j-1]&&rsi15m[j]>rsi15m[j+1]) peakCount++;
        }
      }
    } else {
      let pkIdx=-1, pkRsi=-Infinity;
      for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
        if (rsi15m[j]!==null && rsi15m[j]>55 && rsi15m[j]>pkRsi) { pkRsi=rsi15m[j]; pkIdx=j; }
      }
      if (pkIdx!==-1) {
        const rsiSwing = pkRsi-rNow;
        const priceSwing = (+bars15m[pkIdx][4]-entry)/entry*100;
        ratio = rsiSwing===0 ? 0 : priceSwing/rsiSwing;
        for (let j=pkIdx+1; j<i; j++) {
          if (rsi15m[j]!==null&&rsi15m[j]<45&&rsi15m[j]<rsi15m[j-1]&&rsi15m[j]<rsi15m[j+1]) peakCount++;
        }
      }
    }

    const score = computeScore(rNow, peakCount, ratio, h4win, dir);
    const sim   = simulate(bars15m, i, entry, sl, tp, dir);

    signals.push({
      dir, ts, rNow, entry, sl, tp, slDist, atr4,
      s4h, s1h, icScore, h4win,
      c0ok, c1ok, notH3, rsiStrong, originConf,
      peakCount, ratio, score,
      ...sim,
      pnlLev: sim.pnlPct * LEV,
    });
  }

  const S = signals.filter(t=>t.dir==='SHORT');
  const L = signals.filter(t=>t.dir==='LONG');

  console.log(`\nSkipped warmup: ${warmupSkip}`);
  console.log(`Señales totales detectadas: ${signals.length}  (SHORT=${S.length} LONG=${L.length})`);
  console.log(`UNRESOLVED (>48h sin resolver): ${signals.filter(t=>t.outcome==='UNRESOLVED').length}`);

  // ══════════════════════════════════════════════════════════════════════════
  // PARTE 1 — Calibración SL/TP: sensibilidad al multiplicador ATR
  // ══════════════════════════════════════════════════════════════════════════
  console.log(`\n${SEP}`);
  console.log(` PARTE 1 — Calibración SL/TP (multiplicador ATR 4h, señales con Capa 0+1 activa)`);
  console.log(SEP);
  console.log(` Nota: TP = SL simétrico 1:1. SL = extremo_vela + ATR×mult`);
  console.log(DASH);

  const filtered = signals.filter(t=>t.c0ok && t.c1ok);
  const fShort   = filtered.filter(t=>t.dir==='SHORT');
  const fLong    = filtered.filter(t=>t.dir==='LONG');

  // Recalcular con diferentes multiplicadores ATR sobre las mismas señales
  for (const mult of [0.10, 0.15, 0.20, 0.25, 0.30, 0.40]) {
    const resim = [];
    for (const sig of filtered) {
      const newSlDist = Math.abs((sig.dir==='SHORT'?+sig.sl-sig.entry:sig.entry-+sig.sl)
                         - sig.atr4*0.20) + sig.atr4*mult;
      const newSl = sig.dir==='SHORT' ? sig.entry+newSlDist : sig.entry-newSlDist;
      const newTp = sig.dir==='SHORT' ? sig.entry-newSlDist : sig.entry+newSlDist;
      if (sig.dir==='SHORT' && (newSl<=sig.entry||newTp>=sig.entry)) continue;
      if (sig.dir==='LONG'  && (newSl>=sig.entry||newTp<=sig.entry)) continue;
      const idx = bars15m.findIndex(b=>+b[0]===sig.ts);
      if (idx<0) continue;
      const r = simulate(bars15m, idx, sig.entry, newSl, newTp, sig.dir);
      resim.push({ ...r, dir:sig.dir });
    }
    const sAll = stats(resim);
    const sS   = stats(resim.filter(t=>t.dir==='SHORT'));
    const sL   = stats(resim.filter(t=>t.dir==='LONG'));
    if (!sAll) continue;
    const avgSlPct = filtered.reduce((a,s)=>{
      const d = Math.abs((s.dir==='SHORT'?+s.sl-s.entry:s.entry-+s.sl)-s.atr4*0.20)+s.atr4*mult;
      return a+d/s.entry*100;
    },0)/filtered.length;
    console.log(` ATR×${mult.toFixed(2)}  SL≈${avgSlPct.toFixed(2)}%  [TOTAL] WR=${sAll.wr.toFixed(1)}% avg=${sAll.avgPnl.toFixed(3)}% 7x=${(sAll.avgPnl*LEV).toFixed(2)}%  SL=${(sAll.sl/sAll.n*100).toFixed(0)}% TP=${(sAll.tp/sAll.n*100).toFixed(0)}% UR=${(sAll.ur/sAll.n*100).toFixed(0)}%  [SHORT]WR=${sS?.wr.toFixed(1)||'-'}% [LONG]WR=${sL?.wr.toFixed(1)||'-'}%`);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PARTE 2 — Matriz probabilística acumulativa de capas
  // ══════════════════════════════════════════════════════════════════════════
  console.log(`\n${SEP}`);
  console.log(` PARTE 2 — Matriz probabilística acumulativa de capas`);
  console.log(` Cada fila agrega UN filtro al anterior. ΔWR y ΔPnL 7x vs fila anterior.`);
  console.log(SEP);

  for (const dir of ['SHORT','LONG']) {
    const all = signals.filter(t=>t.dir===dir);
    if (!all.length) continue;
    console.log(`\n ${dir} ─────────────────────────────────────────────────────────────────`);
    console.log(` ${'Filtro acumulado'.padEnd(42)} ${'N'.padStart(6)}  ${'WR'.padStart(6)}  ${'avg%'.padStart(7)}  ${'7x%'.padStart(7)}  ${'SL%'.padStart(4)}  ${'TP%'.padStart(4)}  ${'ΔWR'.padStart(8)}  ${'ΔPnL7x'.padStart(9)}`);
    console.log(` ${DASH}`);

    const layers = [
      { name: 'Sin filtro (solo M1/L1 15m)',          fn: ()=>true },
      { name: '+ Capa 0 (4h favorable)',               fn: t=>t.c0ok },
      { name: '+ Capa 1 (1h contra-tendencia)',        fn: t=>t.c0ok&&t.c1ok },
      { name: '+ No H3 (no última hora ventana 4h)',   fn: t=>t.c0ok&&t.c1ok&&t.notH3 },
      { name: '+ RSI extremo (>=65 SHORT / <=35 LONG)',fn: t=>t.c0ok&&t.c1ok&&t.notH3&&t.rsiStrong },
      { name: '+ Origin OB/OS en 1h',                  fn: t=>t.c0ok&&t.c1ok&&t.notH3&&t.rsiStrong&&t.originConf },
      { name: '+ Score compuesto >= 4',                fn: t=>t.c0ok&&t.c1ok&&t.notH3&&t.rsiStrong&&t.originConf&&t.score>=4 },
    ];

    let prev = null;
    for (const layer of layers) {
      const subset = all.filter(layer.fn);
      const s = stats(subset);
      if (!s || s.n<5) { console.log(` ${layer.name.padEnd(42)}: N<5`); continue; }
      const dwr  = prev ? `${s.wr-prev.wr>=0?'+':''}${(s.wr-prev.wr).toFixed(1)}pp` : '—';
      const dpnl = prev ? `${s.avgPnl*LEV-prev.avgPnl*LEV>=0?'+':''}${(s.avgPnl*LEV-prev.avgPnl*LEV).toFixed(2)}%` : '—';
      console.log(
        ` ${layer.name.padEnd(42)}` +
        ` ${String(s.n).padStart(6)}` +
        `  ${s.wr.toFixed(1).padStart(5)}%` +
        `  ${s.avgPnl.toFixed(3).padStart(6)}%` +
        `  ${(s.avgPnl*LEV).toFixed(2).padStart(6)}%` +
        `  ${(s.sl/s.n*100).toFixed(0).padStart(3)}%` +
        `  ${(s.tp/s.n*100).toFixed(0).padStart(3)}%` +
        `  ${dwr.padStart(8)}` +
        `  ${dpnl.padStart(9)}`
      );
      prev = s;
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PARTE 3 — Señales oro: segmentación por score sobre señales Capa 0+1+noH3
  // ══════════════════════════════════════════════════════════════════════════
  console.log(`\n${SEP}`);
  console.log(` PARTE 3 — Señales oro (Capa 0+1+noH3 activos) — por score compuesto`);
  console.log(` Score = RSI extremo(0-3) + peakCount(0-2) + ratio(0-2) + H0/H1(0-1)`);
  console.log(SEP);

  const base = signals.filter(t=>t.c0ok&&t.c1ok&&t.notH3);
  const bS   = stats(base.filter(t=>t.dir==='SHORT'));
  const bL   = stats(base.filter(t=>t.dir==='LONG'));

  console.log(`\n Base (Capa 0+1+noH3):`);
  fmtRow('  SHORT base', bS);
  fmtRow('  LONG  base', bL);

  for (const dir of ['SHORT','LONG']) {
    const b = dir==='SHORT' ? bS : bL;
    console.log(`\n ${dir} — por score:`);
    for (const [lo,hi,lbl] of [[0,1,'0–1 débil'],[2,3,'2–3 moderado'],[4,5,'4–5 bueno'],[6,8,'6–8 fuerte']]) {
      const sub = base.filter(t=>t.dir===dir&&t.score>=lo&&t.score<=hi);
      fmtRow(`  Score ${lbl}`, stats(sub), b);
    }
  }

  // RSI zones dentro de Capa 0+1+noH3
  console.log(`\n Por RSI zona (Capa 0+1+noH3):`);
  const rsiZones = dir => dir==='SHORT'
    ? [[60,65,'60-65'],[65,70,'65-70'],[70,75,'70-75'],[75,101,'75+']]
    : [[35,40,'35-40'],[30,35,'30-35'],[25,30,'25-30'],[0,25,'<=25']];
  for (const dir of ['SHORT','LONG']) {
    const b = dir==='SHORT' ? bS : bL;
    for (const [lo,hi,lbl] of rsiZones(dir)) {
      const sub = base.filter(t=>t.dir===dir&&t.rNow>=lo&&t.rNow<hi);
      fmtRow(`  ${dir} RSI ${lbl}`, stats(sub), b);
    }
  }

  // H dentro de ventana 4h
  console.log(`\n Por hora en ventana 4h (Capa 0+1, sin filtro H3):`);
  for (const dir of ['SHORT','LONG']) {
    const b = stats(signals.filter(t=>t.c0ok&&t.c1ok&&t.dir===dir));
    for (const h of [0,1,2,3]) {
      const sub = signals.filter(t=>t.c0ok&&t.c1ok&&t.dir===dir&&t.h4win===h);
      fmtRow(`  ${dir} H${h}`, stats(sub), b);
    }
  }

  // PnL acumulado por capas
  console.log(`\n${SEP}`);
  console.log(` PnL acumulado (sin sizing, 1 unidad por trade)`);
  console.log(SEP);
  const showPnl = (lbl, arr) => {
    if (!arr.length) return;
    const raw = arr.reduce((a,t)=>a+t.pnlPct,0);
    console.log(`  ${lbl.padEnd(45)}: ${raw.toFixed(1).padStart(9)}% raw  ${(raw*LEV).toFixed(1).padStart(11)}% 7x  (N=${arr.length})`);
  };
  showPnl('TOTAL señales M1/L1', signals);
  showPnl('+ Capa 0+1', filtered);
  showPnl('+ Capa 0+1+noH3', base);
  showPnl('SHORT Capa 0+1+noH3', base.filter(t=>t.dir==='SHORT'));
  showPnl('LONG  Capa 0+1+noH3', base.filter(t=>t.dir==='LONG'));
  showPnl('Score>=4 SHORT', base.filter(t=>t.dir==='SHORT'&&t.score>=4));
  showPnl('Score>=4 LONG',  base.filter(t=>t.dir==='LONG' &&t.score>=4));
  showPnl('Score>=6 SHORT', base.filter(t=>t.dir==='SHORT'&&t.score>=6));
  showPnl('Score>=6 LONG',  base.filter(t=>t.dir==='LONG' &&t.score>=6));
}

main().catch(e => { console.error(`\nERROR: ${e.message}\n${e.stack}`); process.exit(1); });
