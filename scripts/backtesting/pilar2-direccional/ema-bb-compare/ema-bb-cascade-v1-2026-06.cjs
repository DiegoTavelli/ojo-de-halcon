#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB Cascade — Backtest Comparativo v1 2026-06
//
// ESTRATEGIA BASE (todos los variantes la comparten):
//   CI(14) < 42  →  régimen trending
//   EMA20 slope en dirección
//
// TRES MOMENTOS DE ENTRADA en la misma cascada:
//   T1 — Squeeze expansion: BBW cruza de squeeze a expansión (señal más temprana)
//   T2 — BB touch + rechazo: precio toca banda 2σ y cierra adentro (intermedia)
//   T3 — EMA pullback: precio vuelve a zona ATR del EMA con origen desde banda (tardía)
//
// FILTROS OPCIONALES (se activan/desactivan para comparar impacto):
//   +E50  →  EMA20 alineada con EMA50 (macro en misma dirección)
//   +ORIG →  precio vino de la banda opuesta en las últimas 8 velas
//   +VOL  →  volumen bajo durante el pullback (solo T3)
//
// Combinaciones testeadas por variante: pure / +E50 / +orig / +both
// Total: 3 variantes × 4 filtros × 4 símbolos = 48 resultados
//
// TP/SL simétrico 1%/1%  |  Cooldown 3 velas (evita stacking)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';
const https = require('https');

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SYMBOLS  = ['AVAXUSDT', 'SOLUSDT', 'NEARUSDT', 'APTUSDT'];
const INTERVAL = '15m';
const LIMIT    = 6000;   // ~62 días (se hace en múltiples requests de 1500)
const TP_PCT   = 0.010;
const SL_PCT   = 0.010;
const MAX_BARS = 50;     // timeout si no resuelve en N velas
const COOLDOWN = 3;      // velas mínimas entre señales de la misma dirección

// Parámetros de indicadores
const BB_LEN   = 20;
const BB_MULT  = 2.0;
const BB_MULT2 = 3.0;   // outer band para origen
const EMA20_P  = 20;
const EMA50_P  = 50;
const ATR_P    = 14;
const RSI_P    = 14;
const CI_P     = 14;
const CI_MAX   = 42;     // trending si CI < 42
const SQZ_LB   = 20;
const SQZ_PCT  = 15;    // percentil squeeze
const MIN_BARS = 5;     // velas mínimas en tendencia (T3)
const ORIG_WIN = 8;     // ventana de barras para origen
const RSI_LO   = 48;   // zona RSI SHORT
const RSI_HI   = 65;
const ATR_NEAR = 0.5;  // zona tight ±0.5×ATR
const ATR_WIDE = 1.0;  // zona wide ±1.0×ATR
const VOL_THR  = 0.85;

// ─── FETCH ───────────────────────────────────────────────────────────────────
const MAX_PER_REQ = 1500;

function fetchOnce(symbol, endTime) {
  return new Promise((resolve, reject) => {
    let url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${INTERVAL}&limit=${MAX_PER_REQ}`;
    if (endTime) url += `&endTime=${endTime}`;
    https.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data).map(r => ({ t:+r[0], o:+r[1], h:+r[2], l:+r[3], c:+r[4], v:+r[5] }))); }
        catch(e) { reject(new Error(data.substring(0,200))); }
      });
    }).on('error', reject);
  });
}

async function fetchKlines(symbol) {
  const batches = Math.ceil(LIMIT / MAX_PER_REQ);
  let all = [];
  let endTime = undefined;
  for (let b = 0; b < batches; b++) {
    const batch = await fetchOnce(symbol, endTime);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0].t - 1;
  }
  return all.slice(-LIMIT);
}

// ─── INDICATORS ──────────────────────────────────────────────────────────────
function ema(arr, p, i) {
  const k = 2/(p+1);
  let v = arr[i-p+1];
  for (let j = i-p+2; j <= i; j++) v = arr[j]*k + v*(1-k);
  return v;
}
function sma(arr, p, i) {
  let s = 0; for (let j = i-p+1; j <= i; j++) s += arr[j]; return s/p;
}
function stdev(arr, p, i) {
  const m = sma(arr, p, i);
  let s = 0; for (let j = i-p+1; j <= i; j++) s += (arr[j]-m)**2;
  return Math.sqrt(s/p);
}
function calcATR(bars, p, i) {
  let s = 0;
  for (let j = i-p+1; j <= i; j++) {
    s += Math.max(bars[j].h-bars[j].l, Math.abs(bars[j].h-bars[j-1].c), Math.abs(bars[j].l-bars[j-1].c));
  }
  return s/p;
}
function calcRSI(closes, p, i) {
  let g = 0, l = 0;
  for (let j = i-p+1; j <= i; j++) { const d = closes[j]-closes[j-1]; if(d>0) g+=d; else l-=d; }
  const ag = g/p, al = l/p;
  return al===0 ? 100 : 100-100/(1+ag/al);
}
function calcCI(bars, p, i) {
  let trSum = 0;
  for (let j = i-p+1; j <= i; j++)
    trSum += Math.max(bars[j].h-bars[j].l, Math.abs(bars[j].h-bars[j-1].c), Math.abs(bars[j].l-bars[j-1].c));
  const hh = Math.max(...bars.slice(i-p+1,i+1).map(b=>b.h));
  const ll = Math.min(...bars.slice(i-p+1,i+1).map(b=>b.l));
  const range = hh-ll;
  if (range <= 0) return 50;
  return Math.max(0, Math.min(100, 100*Math.log10(trSum/range)/Math.log10(p)));
}
function calcBBWRank(closes, p, mult, lb, i) {
  const widths = [];
  for (let j = i-lb+1; j <= i; j++) {
    const m = sma(closes,p,j), s = stdev(closes,p,j);
    widths.push((m+mult*s-(m-mult*s))/m);
  }
  const lo = Math.min(...widths), hi = Math.max(...widths);
  if (hi===lo) return 50;
  return (widths[widths.length-1]-lo)/(hi-lo)*100;
}

// ─── SIMULATE ────────────────────────────────────────────────────────────────
function sim(bars, idx, dir) {
  const entry = bars[idx].c;
  const tp = dir==='SHORT' ? entry*(1-TP_PCT) : entry*(1+TP_PCT);
  const sl = dir==='SHORT' ? entry*(1+SL_PCT) : entry*(1-SL_PCT);
  for (let i = idx+1; i < bars.length && i <= idx+MAX_BARS; i++) {
    if (dir==='SHORT') {
      if (bars[i].l <= tp) return { r:'TP', b:i-idx };
      if (bars[i].h >= sl) return { r:'SL', b:i-idx };
    } else {
      if (bars[i].h >= tp) return { r:'TP', b:i-idx };
      if (bars[i].l <= sl) return { r:'SL', b:i-idx };
    }
  }
  return { r:'TIMEOUT', b:MAX_BARS };
}

// ─── BASE CONDITIONS ─────────────────────────────────────────────────────────
// Compartidas por T1, T2, T3
function baseOk(bars, closes, i, dir) {
  const ci = calcCI(bars, CI_P, i);
  if (ci >= CI_MAX) return false;
  const e = ema(closes, EMA20_P, i);
  const e3 = ema(closes, EMA20_P, i-3);
  if (dir==='SHORT') return (e-e3)/e3 < -0.0001;
  return (e-e3)/e3 > 0.0001;
}

// ─── OPTIONAL FILTERS ────────────────────────────────────────────────────────
function filterE50(closes, i, dir) {
  const e20 = ema(closes, EMA20_P, i);
  const e50 = ema(closes, EMA50_P, i);
  return dir==='SHORT' ? e20 < e50 : e20 > e50;
}
function filterOrig(bars, closes, i, dir) {
  const m = sma(closes, BB_LEN, i), s = stdev(closes, BB_LEN, i);
  const upper = m + BB_MULT*s, lower = m - BB_MULT*s;
  if (dir==='SHORT') {
    for (let j = i-ORIG_WIN; j < i; j++) if (bars[j].h >= upper) return true;
  } else {
    for (let j = i-ORIG_WIN; j < i; j++) if (bars[j].l <= lower) return true;
  }
  return false;
}
function filterVol(bars, closes, i) {
  const smaVol = sma(bars.map(b=>b.v), 20, i);
  return bars[i].v / smaVol < VOL_THR;
}

// ─── TRIGGER T1: SQUEEZE EXPANSION ───────────────────────────────────────────
function triggerT1(closes, i) {
  const rank     = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i);
  const rankPrev = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i-1);
  return rankPrev <= SQZ_PCT && rank > SQZ_PCT;
}

// ─── TRIGGER T2: BB TOUCH + RECHAZO ──────────────────────────────────────────
function triggerT2(bars, closes, i, dir) {
  const m = sma(closes, BB_LEN, i), s = stdev(closes, BB_LEN, i);
  const upper = m + BB_MULT*s, lower = m - BB_MULT*s;
  if (dir==='SHORT') return bars[i].h >= upper && bars[i].c < upper;
  return bars[i].l <= lower && bars[i].c > lower;
}

// ─── TRIGGER T3: EMA PULLBACK ────────────────────────────────────────────────
function triggerT3(bars, closes, i, dir) {
  const e = ema(closes, EMA20_P, i);
  const a = calcATR(bars, ATR_P, i);
  const rsi14 = calcRSI(closes, RSI_P, i);

  // Velas consecutivas en tendencia
  let cnt = 0;
  for (let j = i; j >= i-30; j--) {
    if (dir==='SHORT' && closes[j] < e) cnt++; else if (dir==='LONG' && closes[j] > e) cnt++; else break;
  }
  if (cnt < MIN_BARS) return false;

  // Zona ATR — wide, se amplía si tendencia fuerte (>10 velas)
  const factor = cnt > 10 ? 1.5 : 1.0;
  const extUp = e + ATR_WIDE*a*factor;
  const extDn = e - ATR_WIDE*a*factor;
  const inZone = bars[i].c >= extDn && bars[i].c <= extUp;
  if (!inZone) return false;

  // RSI zona pullback
  if (dir==='SHORT') return rsi14 >= RSI_LO && rsi14 <= RSI_HI;
  const lo2 = 100-RSI_HI, hi2 = 100-RSI_LO;
  return rsi14 >= lo2 && rsi14 <= hi2;
}

// ─── RUN ONE CONFIG ──────────────────────────────────────────────────────────
function runConfig(bars, closes, variant, useE50, useOrig, useVol) {
  const WARMUP = Math.max(BB_LEN, EMA20_P, EMA50_P, ATR_P, RSI_P, CI_P, SQZ_LB) + 10;
  const trades = [];
  let lastShort = -99, lastLong = -99;

  for (let i = WARMUP; i < bars.length - MAX_BARS - 1; i++) {
    for (const dir of ['SHORT','LONG']) {
      const lastSig = dir==='SHORT' ? lastShort : lastLong;
      if (i - lastSig < COOLDOWN) continue;

      if (!baseOk(bars, closes, i, dir)) continue;
      if (useE50 && !filterE50(closes, i, dir)) continue;

      let triggered = false;
      if      (variant==='T1') triggered = triggerT1(closes, i);
      else if (variant==='T2') triggered = triggerT2(bars, closes, i, dir);
      else if (variant==='T3') triggered = triggerT3(bars, closes, i, dir);

      if (!triggered) continue;
      if (useOrig && !filterOrig(bars, closes, i, dir)) continue;
      if (useVol  && variant==='T3' && !filterVol(bars, closes, i)) continue;

      const result = sim(bars, i, dir);
      trades.push({ dir, ...result });
      if (dir==='SHORT') lastShort = i; else lastLong = i;
    }
  }
  return trades;
}

// ─── STATS ───────────────────────────────────────────────────────────────────
function stats(trades) {
  if (trades.length === 0) return { n:0, wr:'-', pnl:'-', shorts:0, longs:0 };
  const tp = trades.filter(t=>t.r==='TP').length;
  const sl = trades.filter(t=>t.r==='SL').length;
  const wr = tp+sl > 0 ? (tp/(tp+sl)*100).toFixed(1)+'%' : '-';
  const pnl = ((tp*TP_PCT - sl*SL_PCT)*100).toFixed(2)+'%';
  return {
    n: trades.length,
    wr,
    pnl,
    shorts: trades.filter(t=>t.dir==='SHORT').length,
    longs:  trades.filter(t=>t.dir==='LONG').length,
  };
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
const CONFIGS = [
  { label:'pure    ', e50:false, orig:false, vol:false },
  { label:'+E50    ', e50:true,  orig:false, vol:false },
  { label:'+orig   ', e50:false, orig:true,  vol:false },
  { label:'+E50+org', e50:true,  orig:true,  vol:false },
  { label:'+vol(T3)', e50:false, orig:false, vol:true  },
  { label:'+all(T3)', e50:true,  orig:true,  vol:true  },
];

async function runSymbol(symbol) {
  process.stdout.write(`\nFetching ${symbol}...`);
  const bars   = await fetchKlines(symbol);
  const closes = bars.map(b=>b.c);
  process.stdout.write(` ${bars.length} velas\n`);

  console.log(`\n  ${'Config'.padEnd(12)} ${'T1 N'.padEnd(7)} ${'T1 WR'.padEnd(8)} ${'T1 PnL'.padEnd(9)} | ${'T2 N'.padEnd(7)} ${'T2 WR'.padEnd(8)} ${'T2 PnL'.padEnd(9)} | ${'T3 N'.padEnd(7)} ${'T3 WR'.padEnd(8)} ${'T3 PnL'}`);
  console.log(`  ${'─'.repeat(90)}`);

  for (const cfg of CONFIGS) {
    const t1 = stats(runConfig(bars, closes, 'T1', cfg.e50, cfg.orig, false));
    const t2 = stats(runConfig(bars, closes, 'T2', cfg.e50, cfg.orig, false));
    const t3 = stats(runConfig(bars, closes, 'T3', cfg.e50, cfg.orig, cfg.vol));

    const fmt = (s) => `${String(s.n).padEnd(7)} ${s.wr.padEnd(8)} ${s.pnl.padEnd(9)}`;
    console.log(`  ${cfg.label.padEnd(12)} ${fmt(t1)} | ${fmt(t2)} | ${fmt(t3)}`);
  }
}

async function main() {
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log(' EMA+BB Cascade — Backtest Comparativo v1 2026-06');
  console.log(' ~62 días 15m | TP1%/SL1% | Cooldown 3v | CI<42 + EMA slope base');
  console.log(' T1=squeeze expansion | T2=BB touch+rechazo | T3=EMA pullback (actual)');
  console.log('══════════════════════════════════════════════════════════════════════════════');

  for (const sym of SYMBOLS) {
    console.log(`\n${'═'.repeat(78)}\n  ${sym}\n${'═'.repeat(78)}`);
    try { await runSymbol(sym); }
    catch(e) { console.error(`  ERROR: ${e.message}`); }
  }
  console.log('\nFin.\n');
}

main();
