'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// MACRO SWING — BULL + GRIS_NOISY + PLATEAU_OS
// ═══════════════════════════════════════════════════════════════════════════════
//
// SEÑAL EXACTA:
//   Screen 1 (4h): MACD BULL — EMA13(4h) subiendo + MACD-hist(4h) subiendo
//   Screen 2 (1h): CI14(1h) entre 50-62 + ADX14(1h) ≥ 20
//   RSI    (1h):   RSI14(1h) ≥ 3 velas consecutivas en zona [28, 42] (oversold plateau)
//   Dirección:     LONG
//
// PARÁMETROS DE SALIDA:
//   SL:        1.5% desde entrada
//   TP:        5.0% desde entrada
//   Time stop: 24h (24 velas 1h)
//
// OUTPUT: WR real, distribución de exits, P&L por símbolo y total
//         Verificar que el N=20 del test anterior se distribuye en el tiempo (no cluster)
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT',
  'OPUSDT','ATOMUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT',
  'INJUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT',
];
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);
const MONTHS   = 13;

// ── PARÁMETROS DE LA ESTRATEGIA ───────────────────────────────────────────────
const SL_PCT        = 1.5;   // stop loss %
const TP_PCT        = 5.0;   // take profit %
const TIME_STOP_H   = 24;    // horas máximo en posición
const CAPITAL       = 150;   // margen USDT
const LEVERAGE      = 10;
const WIN_USD       = CAPITAL * LEVERAGE * (TP_PCT / 100);  // $75
const LOSS_USD      = CAPITAL * LEVERAGE * (SL_PCT / 100);  // $22.50
const COOLDOWN_H    = 6;     // horas mínimas entre señales del mismo símbolo

// ── PARÁMETROS DE INDICADORES ──────────────────────────────────────────────────
// Screen 2: zona gris con dirección (GRIS_NOISY)
const CI_MIN  = 50;   // CI14(1h) ≥ 50
const CI_MAX  = 62;   // CI14(1h) ≤ 62
const ADX_MIN = 20;   // ADX14(1h) ≥ 20 (hay dirección activa)

// RSI: oversold plateau
const RSI_PLATEAU_MIN    = 28;  // zona [28, 42]
const RSI_PLATEAU_MAX    = 42;
const RSI_PLATEAU_CANDLES = 3;  // mínimo velas consecutivas

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = START_MS;
  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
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
    await new Promise(r => setTimeout(r, 80));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(closes, p) {
  const k = 2/(p+1), out = [...closes];
  for (let i=1; i<closes.length; i++) out[i] = closes[i]*k + out[i-1]*(1-k);
  return out;
}

function calcRsi14(closes) {
  const rsi = new Array(closes.length).fill(50);
  const p = 14;
  if (closes.length <= p) return rsi;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=closes[i]-closes[i-1]; if(d>0)ag+=d; else al-=d; }
  ag/=p; al/=p;
  rsi[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1; i<closes.length; i++) {
    const d = closes[i]-closes[i-1];
    ag=(ag*13+Math.max(d,0))/p; al=(al*13+Math.max(-d,0))/p;
    rsi[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return rsi;
}

function calcCI14(highs, lows, closes) {
  const p = 14, ci = new Array(closes.length).fill(55);
  for (let i=p; i<closes.length; i++) {
    let s=0, mxH=-Infinity, mnL=Infinity;
    for (let j=i-p+1; j<=i; j++) {
      const pv = j===0 ? closes[j] : closes[j-1];
      s += Math.max(highs[j]-lows[j], Math.abs(highs[j]-pv), Math.abs(lows[j]-pv));
      if (highs[j]>mxH) mxH=highs[j]; if (lows[j]<mnL) mnL=lows[j];
    }
    const r = mxH-mnL;
    ci[i] = r>0 ? Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))) : 55;
  }
  return ci;
}

function calcADX14(highs, lows, closes) {
  const p=14, adx=new Array(closes.length).fill(15);
  if (closes.length<p*2+2) return adx;
  const tr  = closes.map((c,i)=>i===0?highs[i]-lows[i]:Math.max(highs[i]-lows[i],Math.abs(highs[i]-closes[i-1]),Math.abs(lows[i]-closes[i-1])));
  const dmP = highs.map((h,i)=>{if(i===0)return 0;const u=h-highs[i-1],d=lows[i-1]-lows[i];return u>d&&u>0?u:0;});
  const dmM = lows.map((l,i)=>{if(i===0)return 0;const u=highs[i]-highs[i-1],d=lows[i-1]-l;return d>u&&d>0?d:0;});
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[]; let adxSum=0;
  for (let i=p+1; i<closes.length; i++) {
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

// Screen 1 — MACD 4h BULL
// BULL = EMA13(4h) subiendo Y MACD-histogram(4h) subiendo
function buildImpulseMap(bars4h) {
  const c   = bars4h.map(b=>b.c);
  const e13 = ema(c, 13);
  const macdLine = ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const signal   = ema(macdLine, 9);
  const hist     = macdLine.map((v,i)=>v-signal[i]);
  const map = new Map();
  bars4h.forEach((b, i) => {
    if (i < 30) { map.set(b.t, 'NEUTRAL'); return; }
    const emaUp  = e13[i] > e13[i-1];
    const histUp = hist[i] > hist[i-1];
    map.set(b.t, emaUp && histUp ? 'BULL' : !emaUp && !histUp ? 'BEAR' : 'NEUTRAL');
  });
  return map;
}

function getImpulse(ts1h, map) {
  const slot = Math.floor(ts1h / 14400000) * 14400000;
  let best = 'NEUTRAL', bestT = -Infinity;
  for (const [t, s] of map) if (t <= slot && t > bestT) { bestT=t; best=s; }
  return best;
}

// Oversold plateau: cuántas velas consecutivas RSI está en [RSI_PLATEAU_MIN, RSI_PLATEAU_MAX]
function oversoldPlateauStreak(rsi, i) {
  let streak = 0;
  for (let j=i; j>=0 && rsi[j]>=RSI_PLATEAU_MIN && rsi[j]<=RSI_PLATEAU_MAX; j--) streak++;
  return streak;
}

// ── SIMULACIÓN ────────────────────────────────────────────────────────────────

function simulate(bars1h, entryIdx) {
  const entry = bars1h[entryIdx].c;
  const tpPrice = entry * (1 + TP_PCT/100);
  const slPrice = entry * (1 - SL_PCT/100);
  const maxIdx  = Math.min(entryIdx + TIME_STOP_H, bars1h.length-1);

  for (let j=entryIdx+1; j<=maxIdx; j++) {
    const h = bars1h[j].h;
    const l = bars1h[j].l;
    if (h >= tpPrice) return { out: 'TP',   pnl: WIN_USD,  hoursHeld: j-entryIdx };
    if (l <= slPrice) return { out: 'SL',   pnl: -LOSS_USD, hoursHeld: j-entryIdx };
  }
  // Time stop: salir al cierre de la última vela
  const exitPrice = bars1h[maxIdx].c;
  const pnl = (exitPrice - entry) / entry * CAPITAL * LEVERAGE;
  return { out: 'TIME', pnl, hoursHeld: TIME_STOP_H };
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' MACRO SWING BACKTEST — BULL + GRIS_NOISY + PLATEAU_OS → LONG');
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' Screen 1: MACD 4h BULL (EMA13↑ + MACD-hist↑)');
  console.log(` Screen 2: CI14(1h) ${CI_MIN}-${CI_MAX} + ADX14(1h) ≥${ADX_MIN}`);
  console.log(` RSI:      RSI14(1h) ≥${RSI_PLATEAU_CANDLES} velas consecutivas en [${RSI_PLATEAU_MIN},${RSI_PLATEAU_MAX}]`);
  console.log(` Salida:   SL ${SL_PCT}% | TP ${TP_PCT}% | Time stop ${TIME_STOP_H}h`);
  console.log(` Capital:  $${CAPITAL} × ${LEVERAGE}x | WIN=$${WIN_USD} | LOSS=$${LOSS_USD}`);
  console.log('═══════════════════════════════════════════════════════════════════\n');

  const allTrades = [];
  const symSummary = [];

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ ${symbol}...`);
    let bars1h, bars4h;
    try {
      [bars1h, bars4h] = await Promise.all([
        fetchKlines(symbol, '1h'),
        fetchKlines(symbol, '4h'),
      ]);
    } catch(e) { process.stdout.write(` ERR\n`); continue; }

    const closes = bars1h.map(b=>b.c);
    const highs  = bars1h.map(b=>b.h);
    const lows   = bars1h.map(b=>b.l);

    const rsi    = calcRsi14(closes);
    const ci     = calcCI14(highs, lows, closes);
    const adx    = calcADX14(highs, lows, closes);
    const imp    = buildImpulseMap(bars4h);

    const symTrades = [];
    let lastSignalTs = 0;

    for (let i=50; i<bars1h.length-TIME_STOP_H-1; i++) {
      const bar = bars1h[i];

      // Cooldown
      if (bar.t - lastSignalTs < COOLDOWN_H * 3600000) continue;

      // Screen 1: MACD 4h BULL
      if (getImpulse(bar.t, imp) !== 'BULL') continue;

      // Screen 2: CI14(1h) en [CI_MIN, CI_MAX] + ADX14(1h) ≥ ADX_MIN
      if (ci[i] < CI_MIN || ci[i] > CI_MAX) continue;
      if (adx[i] < ADX_MIN) continue;

      // RSI: oversold plateau ≥ RSI_PLATEAU_CANDLES velas en [RSI_PLATEAU_MIN, RSI_PLATEAU_MAX]
      const streak = oversoldPlateauStreak(rsi, i);
      if (streak < RSI_PLATEAU_CANDLES) continue;

      // SEÑAL CONFIRMADA → simular trade LONG
      const trade = simulate(bars1h, i);
      trade.symbol   = symbol;
      trade.ts       = bar.t;
      trade.date     = new Date(bar.t).toISOString().slice(0,16).replace('T',' ');
      trade.entryPrice = bar.c;
      trade.ci       = ci[i].toFixed(1);
      trade.adx      = adx[i].toFixed(1);
      trade.rsiStreak = streak;
      trade.rsiVal   = rsi[i].toFixed(1);

      symTrades.push(trade);
      allTrades.push(trade);
      lastSignalTs = bar.t;
    }

    const n   = symTrades.length;
    const tp  = symTrades.filter(t=>t.out==='TP').length;
    const sl  = symTrades.filter(t=>t.out==='SL').length;
    const tim = symTrades.filter(t=>t.out==='TIME').length;
    const dec = tp + sl;
    const wr  = dec > 0 ? (tp/dec*100).toFixed(1) : '—';
    const pnl = symTrades.reduce((s,t)=>s+t.pnl, 0).toFixed(1);
    const pnlM= (parseFloat(pnl)/MONTHS).toFixed(1);

    process.stdout.write(` N=${n} | WR=${wr}% (${tp}TP ${sl}SL ${tim}TIME) | $${pnl} ($${pnlM}/mes)\n`);
    symSummary.push({ symbol, n, tp, sl, tim, wr, pnl:parseFloat(pnl), pnlM:parseFloat(pnlM) });
  }

  // ── RESULTADOS GLOBALES ────────────────────────────────────────────────────

  const n    = allTrades.length;
  const tp   = allTrades.filter(t=>t.out==='TP').length;
  const sl   = allTrades.filter(t=>t.out==='SL').length;
  const tim  = allTrades.filter(t=>t.out==='TIME').length;
  const dec  = tp + sl;
  const wr   = dec > 0 ? (tp/dec*100).toFixed(1) : '—';
  const pnl  = allTrades.reduce((s,t)=>s+t.pnl,0);
  const pnlM = pnl/MONTHS;
  const avgH = allTrades.reduce((s,t)=>s+t.hoursHeld,0) / Math.max(n,1);

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' RESULTADOS GLOBALES — 17 símbolos × 13 meses');
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(` N total:      ${n} trades (${(n/MONTHS).toFixed(1)}/mes)`);
  console.log(` TP:           ${tp} (${(tp/Math.max(n,1)*100).toFixed(0)}%)`);
  console.log(` SL:           ${sl} (${(sl/Math.max(n,1)*100).toFixed(0)}%)`);
  console.log(` TIME stop:    ${tim} (${(tim/Math.max(n,1)*100).toFixed(0)}%)`);
  console.log(` WR (TP/dec):  ${wr}%`);
  console.log(` P&L total:    $${pnl.toFixed(0)}`);
  console.log(` P&L /mes:     $${pnlM.toFixed(0)}`);
  console.log(` Avg hold:     ${avgH.toFixed(1)}h`);

  // Distribución temporal — ¿están los trades concentrados en un período?
  console.log('\n── Distribución temporal (trades por mes) ──');
  const byMonth = {};
  for (const t of allTrades) {
    const m = new Date(t.ts).toISOString().slice(0,7);
    byMonth[m] = (byMonth[m]||0)+1;
  }
  for (const [m, cnt] of Object.entries(byMonth).sort()) {
    const bar = '█'.repeat(cnt);
    console.log(`  ${m}: ${String(cnt).padStart(3)} ${bar}`);
  }

  // Top símbolos
  console.log('\n── Ranking por P&L/mes ──');
  symSummary.sort((a,b)=>b.pnlM-a.pnlM);
  for (const s of symSummary.filter(s=>s.n>0)) {
    console.log(`  ${s.symbol.padEnd(12)} ${String(s.n).padStart(3)}t | WR ${String(s.wr).padStart(5)}% | $${s.pnlM.toFixed(0)}/mes`);
  }

  // Parámetros en detalle de señales
  console.log('\n── CI y ADX en las señales detectadas (muestra) ──');
  console.log(' Fecha             | Símbolo    | CI14  | ADX14 | RSI   | RSI-streak | Exit | P&L');
  console.log('─'.repeat(90));
  for (const t of allTrades.slice(0,20)) {
    const pnlStr = t.pnl >= 0 ? `+$${t.pnl.toFixed(1)}` : `-$${Math.abs(t.pnl).toFixed(1)}`;
    console.log(` ${t.date} | ${t.symbol.padEnd(10)} | ${t.ci.padStart(5)} | ${t.adx.padStart(5)} | ${t.rsiVal.padStart(5)} | ${String(t.rsiStreak).padStart(10)} | ${t.out.padEnd(4)} | ${pnlStr}`);
  }

  // Veredicto
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' VEREDICTO');
  console.log('═══════════════════════════════════════════════════════════════════');
  const wrNum = parseFloat(wr);
  if (n < 20) {
    console.log(' ⚠  N insuficiente para conclusión estadística (< 20 trades total)');
    console.log('    → Considerar relajar algún parámetro (ADX_MIN 20→15, CI_MAX 62→65)');
  } else if (wrNum >= 65 && pnlM >= 50) {
    console.log(` ✅ ESTRATEGIA VIABLE`);
    console.log(`    WR ${wr}% sobre ${dec} trades decididos (TP+SL)`);
    console.log(`    $${pnlM.toFixed(0)}/mes promedio`);
    console.log(`    → Piloto productivo: 1 símbolo (${symSummary[0].symbol}), 30 días`);
    console.log(`    → Capital segregado del scalp (no mezclar presupuestos)`);
  } else if (wrNum >= 55 && pnlM >= 20) {
    console.log(` ⚠  VIABLE CON AJUSTES`);
    console.log(`    WR ${wr}% — aceptable pero mejorable`);
    console.log(`    → Probar TP 3% en vez de 5% y medir cambio en WR`);
    console.log(`    → O ajustar RSI_PLATEAU_CANDLES de 3 a 4`);
  } else {
    console.log(` ❌ NO VIABLE en esta configuración`);
    console.log(`    WR ${wr}% o P&L $${pnlM.toFixed(0)}/mes insuficiente`);
    console.log(`    → Revisar parámetros o señal`);
  }
}

main().catch(e => { console.error('ERROR:', e.message, e.stack); process.exit(1); });
