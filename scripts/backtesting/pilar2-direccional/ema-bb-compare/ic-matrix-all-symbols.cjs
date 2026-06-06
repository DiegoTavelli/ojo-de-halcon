'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// IC Matrix — Multi-símbolo comparativo
// 24 símbolos productivos | ATR×0.20 | 5x leverage | Capa0+noH3+RSIext
//
// Compara DOS modos para cada símbolo:
//   A) CLOSED_4H  — régimen 4h del último cierre (modelo actual producción)
//   B) FRESH_GATE — igual + bloquea si 2+ velas 1h consecutivas ya voltearon
//                   el régimen (detector de transición estructural 4h)
//
// Salida: tabla resumen con WR, PnL 5x, SL%, ΔWR A→B, ΔN A→B
// ══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const START   = new Date('2022-01-01').getTime();
const END     = Date.now();
const KEY     = process.env.BINANCE_API_KEY || '';
const LEV     = 5;          // producción real
const ATR_MULT = 0.20;       // calibrado en master test
const MAX_BARS = 192;        // cap de seguridad 48h → UNRESOLVED

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'WLDUSDT','SEIUSDT','LDOUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
];

// ── Fetching ─────────────────────────────────────────────────────────────────
function fetchKlines(symbol, interval, start, end) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=1000`;
    https.get({ hostname:'fapi.binance.com', path:url, headers:{'X-MBX-APIKEY':KEY} },
      r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>{ try{res(JSON.parse(d))}catch(e){rej(e)} }); }
    ).on('error', rej);
  });
}

async function fetchAll(symbol, interval) {
  const bars=[]; let cur=START;
  while (cur < END) {
    const batch = await fetchKlines(symbol, interval, cur, END);
    if (!Array.isArray(batch) || !batch.length) break;
    bars.push(...batch);
    cur = +batch[batch.length-1][0] + 1;
    if (batch.length < 1000) break;
  }
  if (!bars.length) throw new Error(`Sin datos: ${symbol} ${interval}`);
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
      rsi: rsi[i]
    });
  }
  return map;
}

// Para fresh gate: registra historial de S1 en 1h por timestamp
function buildContextMapWithHistory(bars) {
  const map = buildContextMap(bars);
  // También devuelve array ordenado de [ts, s1] para lookup secuencial
  const ordered = [];
  for (const [ts, v] of map) ordered.push([ts, v.s1]);
  ordered.sort((a,b)=>a[0]-b[0]);
  return { map, ordered };
}

const SLOT_4H = 4*3600*1000;
const SLOT_1H =   3600*1000;

function get4h(ts, map4h) {
  const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
  const val  = map4h.get(slot);
  if (val===undefined) throw new Error(`Sin dato 4h para ${new Date(slot).toISOString()}`);
  return val;
}

function get1h(ts, map1h) {
  const slot = Math.floor(ts/SLOT_1H)*SLOT_1H;
  const val  = map1h.get(slot);
  if (val===undefined) throw new Error(`Sin dato 1h para ${new Date(slot).toISOString()}`);
  return val;
}

// Detecta si hay ≥2 velas 1h consecutivas con s1=targetS1 terminando en ts
// Esto señala un flip estructural en 1h que precede al cierre de la 4h
function isStructuralFlip1h(ts, ordered1h, targetS1) {
  // Encontrar posición de la vela 1h actual en el array ordenado
  const slot = Math.floor(ts/SLOT_1H)*SLOT_1H;
  // Buscar idx de este slot
  let lo=0, hi=ordered1h.length-1, idx=-1;
  while (lo<=hi) {
    const mid=Math.floor((lo+hi)/2);
    if (ordered1h[mid][0]===slot) { idx=mid; break; }
    else if (ordered1h[mid][0]<slot) lo=mid+1;
    else hi=mid-1;
  }
  if (idx<1) return false;
  return ordered1h[idx][1]===targetS1 && ordered1h[idx-1][1]===targetS1;
}

// ── Simulación SL/TP ─────────────────────────────────────────────────────────
function simulate(bars15m, idx, entry, sl, tp, dir) {
  let mae=0, mfe=0;
  const isShort = dir==='SHORT';
  for (let k=1; k<=MAX_BARS && idx+k<bars15m.length; k++) {
    const bar = bars15m[idx+k];
    const high=+bar[2], low=+bar[3];
    const adv  = isShort ? entry-low  : high-entry;
    const back = isShort ? high-entry : entry-low;
    if (adv  > mfe) mfe = adv;
    if (back > mae) mae = back;
    // Verifica SL primero (conservador)
    const slHit = isShort ? high >= sl : low  <= sl;
    const tpHit = isShort ? low  <= tp : high >= tp;
    if (slHit && tpHit) { // misma vela — tomar el peor
      return { outcome:'SL', pnlPct:-(sl-entry)/entry*100*Math.sign(isShort?-1:1)*-1, mae, mfe, barsHeld:k };
    }
    if (slHit) {
      const dist = Math.abs(sl-entry)/entry;
      return { outcome:'SL', pnlPct:-dist*100, mae, mfe, barsHeld:k };
    }
    if (tpHit) {
      const dist = Math.abs(tp-entry)/entry;
      return { outcome:'TP', pnlPct:+dist*100, mae, mfe, barsHeld:k };
    }
  }
  return { outcome:'UNRESOLVED', pnlPct:0, mae, mfe, barsHeld:MAX_BARS };
}

// ── Detección M1 / L1 en 15m ─────────────────────────────────────────────────
function detectPeaks(bars15m) {
  const closes = bars15m.map(b=>+b[4]);
  const highs  = bars15m.map(b=>+b[2]);
  const lows   = bars15m.map(b=>+b[3]);
  const rsi    = calcRsi(closes);
  const atr15  = calcATR(bars15m);

  const peaks = []; // { idx, ts, type:'M1'|'L1', rsi, high, low, close }
  const RSI_PEAK_MIN = 60, RSI_TROUGH_MAX = 40;

  for (let i=2; i<bars15m.length-1; i++) {
    const r = rsi[i];
    if (r===null) continue;
    // M1: peak RSI >60, declining (rsi[i] > rsi[i+1])
    if (r >= RSI_PEAK_MIN && rsi[i] > rsi[i-1] && rsi[i] >= rsi[i+1]) {
      peaks.push({ idx:i, ts:+bars15m[i][0], type:'M1', rsi:r,
                   high:highs[i], low:lows[i], close:closes[i] });
    }
    // L1: trough RSI <40, recovering (rsi[i] < rsi[i+1])
    if (r <= RSI_TROUGH_MAX && rsi[i] < rsi[i-1] && rsi[i] <= rsi[i+1]) {
      peaks.push({ idx:i, ts:+bars15m[i][0], type:'L1', rsi:r,
                   high:highs[i], low:lows[i], close:closes[i] });
    }
  }
  return { peaks, rsi, atr15 };
}

// ── Stats helper ─────────────────────────────────────────────────────────────
function stats(trades) {
  if (!trades.length) return { n:0, wr:0, avg:0, sl:0, tp:0, ur:0 };
  const tp = trades.filter(t=>t.outcome==='TP').length;
  const sl = trades.filter(t=>t.outcome==='SL').length;
  const ur = trades.filter(t=>t.outcome==='UNRESOLVED').length;
  const avg = trades.reduce((s,t)=>s+t.pnlPct,0)/trades.length;
  return { n:trades.length, wr:tp/trades.length*100, avg, sl:sl/trades.length*100, tp:tp/trades.length*100, ur:ur/trades.length*100 };
}

// ── Corrida principal por símbolo ─────────────────────────────────────────────
async function runSymbol(symbol) {
  process.stdout.write(`  ${symbol.padEnd(16)} fetching...`);

  const [raw4h, raw1h, raw15m] = await Promise.all([
    fetchAll(symbol, '4h'),
    fetchAll(symbol, '1h'),
    fetchAll(symbol, '15m'),
  ]);

  const map4h = buildContextMap(raw4h);
  const { map: map1h, ordered: ordered1h } = buildContextMapWithHistory(raw1h);
  const atr4h  = calcATR(raw4h);
  const atr4hMap = new Map();
  for (let i=0; i<raw4h.length; i++) {
    if (atr4h[i]!==null) atr4hMap.set(+raw4h[i][0], atr4h[i]);
  }

  const { peaks, atr15 } = detectPeaks(raw15m);

  const tradesA = { SHORT:[], LONG:[] }; // closed 4h only
  const tradesB = { SHORT:[], LONG:[] }; // + fresh gate (transition block)

  let skipped = 0;

  for (const pk of peaks) {
    const { idx, ts, type, rsi: pkRsi, high, low, close } = pk;

    // ── régimen 4h cerrado ────────────────────────────────────────────────
    let ctx4h;
    try { ctx4h = get4h(ts, map4h); } catch { skipped++; continue; }

    // ── régimen 1h actual ─────────────────────────────────────────────────
    let ctx1h;
    try { ctx1h = get1h(ts, map1h); } catch { skipped++; continue; }

    // ── ATR 4h ───────────────────────────────────────────────────────────
    const slot4 = Math.floor(ts/SLOT_4H)*SLOT_4H;
    const atr4  = atr4hMap.get(slot4);
    if (!atr4) { skipped++; continue; }

    // ── hora en ventana 4h (H0-H3) ───────────────────────────────────────
    const hInWindow = Math.floor((ts - slot4) / SLOT_1H);

    // ── H3 veto ───────────────────────────────────────────────────────────
    if (hInWindow === 3) continue; // H3 bloqueado universalmente

    // ── Capa 0: 4h en dirección correcta ─────────────────────────────────
    const isShort = type === 'M1';
    const isLong  = type === 'L1';
    const c0pass  = (isShort && (ctx4h.s1==='BEAR' || ctx4h.s1==='NEUTRAL'))
                 || (isLong  && (ctx4h.s1==='BULL' || ctx4h.s1==='NEUTRAL'));
    if (!c0pass) continue;

    // ── RSI extremo ───────────────────────────────────────────────────────
    const rsiExtreme = (isShort && pkRsi >= 65) || (isLong && pkRsi <= 35);
    if (!rsiExtreme) continue;

    // ── Entry, SL, TP ─────────────────────────────────────────────────────
    const entry  = close;
    const slDist = Math.abs((isShort ? high : low) - entry) + atr4 * ATR_MULT;
    const sl     = isShort ? entry + slDist : entry - slDist;
    const tp     = isShort ? entry - slDist : entry + slDist;
    if (slDist <= 0 || tp <= 0 || sl <= 0) continue;

    // ── Simular ───────────────────────────────────────────────────────────
    const result = simulate(raw15m, idx, entry, sl, tp, isShort?'SHORT':'LONG');
    const dir = isShort ? 'SHORT' : 'LONG';

    const trade = {
      outcome: result.outcome,
      pnlPct: result.pnlPct,
      mae: result.mae / entry * 100,
      mfe: result.mfe / entry * 100,
    };

    // Modo A: siempre agrega si pasó filtros
    tradesA[dir].push(trade);

    // Modo B: fresh gate — bloquea si 2+ 1h consecutivos ya voltearon
    const flipTarget = isShort ? 'BULL' : 'BEAR';
    const isTransition = isStructuralFlip1h(ts, ordered1h, flipTarget);
    if (!isTransition) {
      tradesB[dir].push(trade);
    }
  }

  const sA_s = stats(tradesA.SHORT);
  const sA_l = stats(tradesA.LONG);
  const sB_s = stats(tradesB.SHORT);
  const sB_l = stats(tradesB.LONG);

  // Totales combinados
  const totalA = stats([...tradesA.SHORT, ...tradesA.LONG]);
  const totalB = stats([...tradesB.SHORT, ...tradesB.LONG]);

  process.stdout.write(` OK\n`);

  return { symbol, sA_s, sA_l, sB_s, sB_l, totalA, totalB };
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log(' IC Matrix — Multi-símbolo | ATR×0.20 | 5x leverage | Capa0+noH3+RSIext≥65/≤35');
  console.log('══════════════════════════════════════════════════════════════════════════════\n');
  console.log(' Modo A = 4h cerrado (producción actual)');
  console.log(' Modo B = + Fresh Gate (bloquea si 2+ 1h consecutivos ya voltearon régimen)\n');
  console.log(' Fetching data por símbolo:');

  const results = [];
  for (const sym of SYMBOLS) {
    try {
      const r = await runSymbol(sym);
      results.push(r);
    } catch(e) {
      console.log(`  ${sym.padEnd(16)} ERROR: ${e.message}`);
    }
  }

  console.log('\n');

  // ── Tabla TOTAL (SHORT+LONG combinados) ────────────────────────────────────
  const hdr = ' Símbolo         │  Modo A (cerrada 4h)              │  Modo B (+ fresh gate)            │   ΔWR   ΔN';
  const sep = '─'.repeat(hdr.length);
  console.log(' RESUMEN TOTAL (SHORT+LONG)');
  console.log(sep);
  console.log(hdr);
  console.log(sep);

  let sumA_tp=0, sumA_n=0, sumB_tp=0, sumB_n=0;
  for (const r of results) {
    const a = r.totalA, b = r.totalB;
    const dwr = (b.wr - a.wr).toFixed(1);
    const dn  = b.n - a.n;
    console.log(
      ` ${r.symbol.padEnd(16)}│  N=${String(a.n).padStart(5)}  WR=${a.wr.toFixed(1).padStart(5)}%  avg${a.avg>=0?'+':''}${(a.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${a.sl.toFixed(0).padStart(3)}%  │  N=${String(b.n).padStart(5)}  WR=${b.wr.toFixed(1).padStart(5)}%  avg${b.avg>=0?'+':''}${(b.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${b.sl.toFixed(0).padStart(3)}%  │  ${dwr>=0?'+':''}${dwr}  ${dn>=0?'+':''}${dn}`
    );
    sumA_tp += r.totalA.tp/100 * r.totalA.n; sumA_n += r.totalA.n;
    sumB_tp += r.totalB.tp/100 * r.totalB.n; sumB_n += r.totalB.n;
  }
  console.log(sep);
  const wrA = (sumA_tp/sumA_n*100).toFixed(1);
  const wrB = (sumB_tp/sumB_n*100).toFixed(1);
  console.log(` ${'PROMEDIO GLOBAL'.padEnd(16)}│  N=${String(sumA_n).padStart(5)}  WR=${wrA.padStart(5)}%                       │  N=${String(sumB_n).padStart(5)}  WR=${wrB.padStart(5)}%                       │  ${(wrB-wrA>=0?'+':'')+(wrB-wrA).toFixed(1)}  ${sumB_n-sumA_n}`);

  // ── Tabla SHORT ────────────────────────────────────────────────────────────
  console.log('\n');
  console.log(' DETALLE SHORT');
  console.log(sep);
  console.log(hdr);
  console.log(sep);
  for (const r of results) {
    const a = r.sA_s, b = r.sB_s;
    if (!a.n) continue;
    const dwr = (b.wr - a.wr).toFixed(1);
    const dn  = b.n - a.n;
    console.log(
      ` ${r.symbol.padEnd(16)}│  N=${String(a.n).padStart(5)}  WR=${a.wr.toFixed(1).padStart(5)}%  avg${a.avg>=0?'+':''}${(a.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${a.sl.toFixed(0).padStart(3)}%  │  N=${String(b.n).padStart(5)}  WR=${b.wr.toFixed(1).padStart(5)}%  avg${b.avg>=0?'+':''}${(b.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${b.sl.toFixed(0).padStart(3)}%  │  ${dwr>=0?'+':''}${dwr}  ${dn>=0?'+':''}${dn}`
    );
  }

  // ── Tabla LONG ─────────────────────────────────────────────────────────────
  console.log('\n');
  console.log(' DETALLE LONG');
  console.log(sep);
  console.log(hdr);
  console.log(sep);
  for (const r of results) {
    const a = r.sA_l, b = r.sB_l;
    if (!a.n) continue;
    console.log(
      ` ${r.symbol.padEnd(16)}│  N=${String(a.n).padStart(5)}  WR=${a.wr.toFixed(1).padStart(5)}%  avg${a.avg>=0?'+':''}${(a.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${a.sl.toFixed(0).padStart(3)}%  │  N=${String(b.n).padStart(5)}  WR=${b.wr.toFixed(1).padStart(5)}%  avg${b.avg>=0?'+':''}${(b.avg*LEV).toFixed(2).padStart(6)}%5x  SL=${b.sl.toFixed(0).padStart(3)}%  │`
    );
  }

  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log(' Lectura: ΔWR+ = fresh gate mejora, ΔN negativo = señales filtradas (menor frecuencia)');
  console.log(' Si ΔWR >+2pp con ΔN pequeño → activar fresh gate en producción');
  console.log('══════════════════════════════════════════════════════════════════════════════\n');
})();
