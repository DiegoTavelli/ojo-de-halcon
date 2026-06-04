'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// CI + ADX DUAL GATE ANALYZER
// ═══════════════════════════════════════════════════════════════════════════════
//
// PREGUNTA CENTRAL:
//   Si agregamos ADX < 25 como gate adicional al CI actual, ¿podemos:
//   A) Mejorar el WR en zona CI > 62 (filtrar los malos trades del lateral)?
//   B) Habilitar zona CI 50-62 + ADX < 20 con WR ≥ 65%?
//
// GRUPOS A COMPARAR:
//   G1: CI > 62, ADX < 20  → lateral confirmado por ambos (hipótesis: WR ~75%)
//   G2: CI > 62, ADX 20-25 → lateral por CI, trend débil por ADX
//   G3: CI > 62, ADX > 25  → lateral por CI, trend por ADX (hipótesis: WR baja)
//   G4: CI 50-62, ADX < 20 → zona gris, pero ADX confirma sin trend (EXPANSIÓN)
//   G5: CI 50-62, ADX 20-25
//   G6: CI 50-62, ADX > 25 → zona gris con trend (hipótesis: WR < 55%)
//
// TAMBIÉN MIDE: % del tiempo que cada grupo ocurre (oportunidad real)
//
// Datos: 17 símbolos, 13 meses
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

// Parámetros BB_DUAL
const BB_PERIOD = 20, BB_STD = 2;
const CI_PERIOD = 14, ADX_PERIOD = 14, RSI_PERIOD = 14;
const MECHA_THR = 40;  // wick ≥ 40%
const CAPITAL = 200, LEV = 10, SL_PCT = 0.01;
const WIN = CAPITAL * LEV * SL_PCT;   // $20
const LOSS = CAPITAL * LEV * SL_PCT;  // $20
const TIME_STOP = 10;  // velas 15m = 150 min
const COOLDOWN = 4;    // horas de cooldown entre señales del mismo símbolo
const MONTHS = 13;

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval, startMs, endMs) {
  const all = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endMs}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get(
        { hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t: +b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length - 1][0] + (interval === '1h' ? 3600000 : 900000);
    await new Promise(r => setTimeout(r, 100));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function calcRsi(closes, p = 14) {
  const rsi = new Array(closes.length).fill(50);
  if (closes.length <= p) return rsi;
  let ag = 0, al = 0;
  for (let i = 1; i <= p; i++) { const d = closes[i] - closes[i-1]; if (d>0) ag+=d; else al-=d; }
  ag /= p; al /= p;
  rsi[p] = al === 0 ? 100 : 100 - 100/(1 + ag/al);
  for (let i = p+1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag*(p-1) + Math.max(d,0)) / p;
    al = (al*(p-1) + Math.max(-d,0)) / p;
    rsi[i] = al === 0 ? 100 : 100 - 100/(1 + ag/al);
  }
  return rsi;
}

function calcCI(highs, lows, closes, p = 14) {
  const ci = new Array(closes.length).fill(50);
  for (let i = p; i < closes.length; i++) {
    let s = 0, maxH = -Infinity, minL = Infinity;
    for (let j = i-p+1; j <= i; j++) {
      const pv = j === 0 ? closes[j] : closes[j-1];
      s += Math.max(highs[j]-lows[j], Math.abs(highs[j]-pv), Math.abs(lows[j]-pv));
      if (highs[j] > maxH) maxH = highs[j];
      if (lows[j] < minL) minL = lows[j];
    }
    const r = maxH - minL;
    ci[i] = r > 0 ? Math.max(0, Math.min(100, 100*Math.log10(s/r)/Math.log10(p))) : 50;
  }
  return ci;
}

function calcADX(highs, lows, closes, p = 14) {
  const adx = new Array(closes.length).fill(20);
  if (closes.length < p * 2 + 2) return adx;

  const tr    = closes.map((c,i) => i===0 ? highs[i]-lows[i] :
    Math.max(highs[i]-lows[i], Math.abs(highs[i]-closes[i-1]), Math.abs(lows[i]-closes[i-1])));
  const dmP   = highs.map((h,i) => { if(i===0) return 0; const u=h-highs[i-1], d=lows[i-1]-lows[i]; return u>d&&u>0?u:0; });
  const dmM   = lows.map((l,i)  => { if(i===0) return 0; const u=highs[i]-highs[i-1], d=lows[i-1]-l; return d>u&&d>0?d:0; });

  // Primera suavización (suma simple de los primeros p valores)
  let atr14 = tr.slice(1, p+1).reduce((s,v)=>s+v,0);
  let dm14p  = dmP.slice(1, p+1).reduce((s,v)=>s+v,0);
  let dm14m  = dmM.slice(1, p+1).reduce((s,v)=>s+v,0);

  const dxArr = [];
  let adxInit = 0, adxStartIdx = -1;

  for (let i = p+1; i < closes.length; i++) {
    atr14 = atr14 - atr14/p + tr[i];
    dm14p = dm14p - dm14p/p + dmP[i];
    dm14m = dm14m - dm14m/p + dmM[i];

    const diP = atr14 > 0 ? dm14p/atr14*100 : 0;
    const diM = atr14 > 0 ? dm14m/atr14*100 : 0;
    const sum = diP + diM;
    const dx  = sum > 0 ? Math.abs(diP-diM)/sum*100 : 0;
    dxArr.push({ idx: i, dx });

    if (dxArr.length < p) {
      adxInit += dx;
    } else if (dxArr.length === p) {
      adxInit += dx;
      adx[i] = adxInit / p;
      adxStartIdx = i;
    } else {
      adx[i] = (adx[i-1]*(p-1) + dx) / p;
    }
  }
  return adx;
}

function calcBB(closes, p = 20, mult = 2) {
  const mid = new Array(closes.length).fill(NaN);
  const upper = new Array(closes.length).fill(NaN);
  const lower = new Array(closes.length).fill(NaN);
  for (let i = p-1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i-p+1; j <= i; j++) sum += closes[j];
    const m = sum / p;
    let variance = 0;
    for (let j = i-p+1; j <= i; j++) variance += (closes[j]-m)**2;
    const sd = Math.sqrt(variance/p);
    mid[i] = m; upper[i] = m + mult*sd; lower[i] = m - mult*sd;
  }
  return { mid, upper, lower };
}

// Plateau: cuántas velas consecutivas RSI está en [minR, maxR]
function calcPlateau(rsi, minR, maxR) {
  const c = new Array(rsi.length).fill(0);
  let streak = 0;
  for (let i = 0; i < rsi.length; i++) {
    streak = (rsi[i] >= minR && rsi[i] <= maxR) ? streak + 1 : 0;
    c[i] = streak;
  }
  return c;
}

// RSI 1h por barra 15m
function rsi1hFor15m(bars15m, rsi1hArr, bars1h) {
  const map = new Map();
  bars1h.forEach((b, i) => map.set(b.t, rsi1hArr[i]));
  return bars15m.map(b => {
    const key = Math.floor(b.t / 3600000) * 3600000;
    return map.get(key) ?? 50;
  });
}

// Simular trade: TP = mid-band, SL = 1%, time_stop = 10 velas
function simulate(bars15m, bbMid15m, entryIdx, dir) {
  const entry = bars15m[entryIdx].c;
  const sl    = dir === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);
  const tp    = bbMid15m[entryIdx];
  if (!tp || isNaN(tp)) return { out: 'NO_TP', pnl: 0 };

  for (let j = entryIdx + 1; j < Math.min(entryIdx + TIME_STOP + 1, bars15m.length); j++) {
    if (dir === 'SHORT') {
      if (bars15m[j].l <= tp) return { out: 'TP', pnl: WIN };
      if (bars15m[j].h >= sl) return { out: 'SL', pnl: -LOSS };
    } else {
      if (bars15m[j].h >= tp) return { out: 'TP', pnl: WIN };
      if (bars15m[j].l <= sl) return { out: 'SL', pnl: -LOSS };
    }
  }
  return { out: 'TIME', pnl: 0 };
}

// ── GRUPOS ────────────────────────────────────────────────────────────────────

function getGroup(ci, adx) {
  if (ci > 62 && adx < 20)  return 'G1_CI62_ADX20';
  if (ci > 62 && adx <= 25) return 'G2_CI62_ADX25';
  if (ci > 62)               return 'G3_CI62_ADXhigh';
  if (ci >= 50 && adx < 20)  return 'G4_GRIS_ADX20';
  if (ci >= 50 && adx <= 25) return 'G5_GRIS_ADX25';
  if (ci >= 50)               return 'G6_GRIS_ADXhigh';
  return 'BELOW50';
}

const GROUP_LABELS = {
  'G1_CI62_ADX20':   'CI>62 + ADX<20  (lateral doble confirmado)',
  'G2_CI62_ADX25':   'CI>62 + ADX20-25 (lateral CI, trend débil)',
  'G3_CI62_ADXhigh': 'CI>62 + ADX>25  (lateral CI, pero hay trend)',
  'G4_GRIS_ADX20':   'CI50-62 + ADX<20 ← EXPANSIÓN PROPUESTA',
  'G5_GRIS_ADX25':   'CI50-62 + ADX20-25',
  'G6_GRIS_ADXhigh': 'CI50-62 + ADX>25 (zona gris + trend activo)',
};

// ── STATS ──────────────────────────────────────────────────────────────────────

function stats(trades) {
  const n = trades.length;
  const tp = trades.filter(t => t.out === 'TP').length;
  const sl = trades.filter(t => t.out === 'SL').length;
  const decided = tp + sl;
  const wr = decided > 0 ? tp / decided * 100 : 0;
  const pnl = trades.reduce((s, t) => s + t.pnl, 0);
  const pnlMonth = pnl / MONTHS;
  return { n, tp, sl, wr: wr.toFixed(1), pnl: pnl.toFixed(0), pnlMonth: pnlMonth.toFixed(0) };
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' CI + ADX DUAL GATE ANALYZER');
  console.log(` Período: ${new Date(START_MS).toISOString().slice(0,10)} → ${new Date(END_MS).toISOString().slice(0,10)}`);
  console.log(` Símbolos: ${SYMBOLS.length} | Capital: $${CAPITAL}×${LEV}x | SL/TP: ${SL_PCT*100}%`);
  console.log('═══════════════════════════════════════════════════════════════\n');

  // Acumuladores globales por grupo
  const globalTrades   = {};
  const globalCandleCount = {}; // para medir % del tiempo
  const totalCandles1h = { count: 0 };

  for (const g of Object.keys(GROUP_LABELS)) { globalTrades[g] = []; globalCandleCount[g] = 0; }

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ ${symbol}...`);

    let bars1h, bars15m;
    try {
      [bars1h, bars15m] = await Promise.all([
        fetchKlines(symbol, '1h', START_MS, END_MS),
        fetchKlines(symbol, '15m', START_MS, END_MS),
      ]);
    } catch(e) {
      process.stdout.write(` ERROR: ${e.message}\n`);
      continue;
    }

    if (bars1h.length < 200 || bars15m.length < 200) {
      process.stdout.write(` insuficiente\n`);
      continue;
    }

    process.stdout.write(` ${bars1h.length}×1h ${bars15m.length}×15m\n`);

    // Calcular indicadores en 1h
    const closes1h = bars1h.map(b => b.c);
    const highs1h  = bars1h.map(b => b.h);
    const lows1h   = bars1h.map(b => b.l);

    const ci1h    = calcCI(highs1h, lows1h, closes1h);
    const adx1h   = calcADX(highs1h, lows1h, closes1h);
    const rsi1h   = calcRsi(closes1h);

    // % del tiempo por grupo (en 1h candles, excluyendo warmup)
    totalCandles1h.count += bars1h.length - CI_PERIOD * 2;
    for (let i = CI_PERIOD * 2; i < bars1h.length; i++) {
      const g = getGroup(ci1h[i], adx1h[i]);
      if (g !== 'BELOW50') globalCandleCount[g] = (globalCandleCount[g] || 0) + 1;
    }

    // Calcular indicadores en 15m para la simulación
    const closes15m = bars15m.map(b => b.c);
    const highs15m  = bars15m.map(b => b.h);
    const lows15m   = bars15m.map(b => b.l);

    const bb15m    = calcBB(closes15m);
    const rsi15m   = calcRsi(closes15m);

    // Mapear CI y ADX de 1h a cada barra 15m
    const map1hToIdx = new Map();
    bars1h.forEach((b, i) => map1hToIdx.set(b.t, i));
    const getCI1hFor15m = (b15) => {
      const key = Math.floor(b15.t / 3600000) * 3600000;
      const idx = map1hToIdx.get(key);
      return idx !== undefined ? { ci: ci1h[idx], adx: adx1h[idx], rsi1h: rsi1h[idx] } : null;
    };

    // Detección de señales BB_DUAL en 15m
    let lastSignalTs = 0;
    const symbolTrades = {};
    for (const g of Object.keys(GROUP_LABELS)) symbolTrades[g] = [];

    for (let i = BB_PERIOD + 1; i < bars15m.length - TIME_STOP; i++) {
      const bar = bars15m[i];
      const regime = getCI1hFor15m(bar);
      if (!regime) continue;

      const { ci, adx } = regime;
      const group = getGroup(ci, adx);
      if (group === 'BELOW50') continue;

      // Cooldown: no señales del mismo símbolo en menos de COOLDOWN horas
      if (bar.t - lastSignalTs < COOLDOWN * 3600000) continue;

      // sqzOn: simplificado — si BB bandwidth < ATR × 1.5 (squeeze proxy)
      // Para este test nos centramos en CI+ADX, no en sqz exacto
      // El CI>50 ya filtra gran parte de los squeezes

      const bbU = bb15m.upper[i], bbL = bb15m.lower[i], bbM = bb15m.mid[i];
      if (!bbU || isNaN(bbU)) continue;

      const h = bar.h, l = bar.l, o = bar.o, c = bar.c;
      const range = h - l;
      if (range === 0) continue;

      // Señal SHORT: precio toca banda superior con mecha de rechazo
      const touchShort = h >= bbU;
      const mechaTop   = touchShort ? (h - Math.max(o, c)) / range * 100 : 0;

      // Señal LONG: precio toca banda inferior con mecha de rechazo
      const touchLong  = l <= bbL;
      const mechaBot   = touchLong ? (Math.min(o, c) - l) / range * 100 : 0;

      if (touchShort && mechaTop >= MECHA_THR) {
        const result = simulate(bars15m, bb15m.mid, i, 'SHORT');
        symbolTrades[group].push(result);
        if (group in globalTrades) globalTrades[group].push(result);
        lastSignalTs = bar.t;
      } else if (touchLong && mechaBot >= MECHA_THR) {
        const result = simulate(bars15m, bb15m.mid, i, 'LONG');
        symbolTrades[group].push(result);
        if (group in globalTrades) globalTrades[group].push(result);
        lastSignalTs = bar.t;
      }
    }

    // Resumen por símbolo
    const symGroups = ['G1_CI62_ADX20','G4_GRIS_ADX20'];
    const hasData = symGroups.some(g => symbolTrades[g].length > 0);
    if (hasData) {
      const s1 = stats(symbolTrades['G1_CI62_ADX20']);
      const s4 = stats(symbolTrades['G4_GRIS_ADX20']);
      process.stdout.write(
        `    G1(CI>62+ADX<20): N=${s1.n} WR=${s1.wr}%  |  G4(GRIS+ADX<20): N=${s4.n} WR=${s4.wr}%\n`
      );
    }
  }

  // ── RESULTADOS GLOBALES ──────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log(' RESULTADOS GLOBALES — todos los símbolos combinados');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const totalCandlesCounted = Object.values(globalCandleCount).reduce((s,v)=>s+v,0);

  for (const [group, label] of Object.entries(GROUP_LABELS)) {
    const s = stats(globalTrades[group]);
    const candlesPct = totalCandlesCounted > 0
      ? (globalCandleCount[group] / totalCandlesCounted * 100).toFixed(1)
      : '?';
    const marker = group === 'G1_CI62_ADX20' ? ' ← ACTUAL' :
                   group === 'G4_GRIS_ADX20'  ? ' ← EXPANSIÓN' : '';

    console.log(`  ${label}${marker}`);
    console.log(`    Tiempo activo: ${candlesPct}% | N: ${s.n} trades | WR: ${s.wr}% | PnL: $${s.pnl} ($${s.pnlMonth}/mes)`);
    console.log('');
  }

  // ── INTERPRETACIÓN ──────────────────────────────────────────────────────────
  const g1 = stats(globalTrades['G1_CI62_ADX20']);
  const g4 = stats(globalTrades['G4_GRIS_ADX20']);
  const g3 = stats(globalTrades['G3_CI62_ADXhigh']);
  const g6 = stats(globalTrades['G6_GRIS_ADXhigh']);

  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' CONCLUSIONES');
  console.log('═══════════════════════════════════════════════════════════════\n');

  console.log('  ADX como filtro dentro de CI > 62:');
  const adxHelps = parseFloat(g1.wr) > parseFloat(stats(globalTrades['G3_CI62_ADXhigh']).wr) + 5;
  console.log(`    G1 (ADX<20) vs G3 (ADX>25): ${g1.wr}% vs ${g3.wr}%`);
  console.log(`    ADX dentro de CI>62 ${adxHelps ? '✅ MEJORA el WR' : '⚠ diferencia pequeña'}`);

  console.log('\n  Expansión CI 50-62 con ADX < 20:');
  const expansionValid = parseFloat(g4.wr) >= 63 && parseInt(g4.n) >= 20;
  console.log(`    G4 (GRIS + ADX<20): N=${g4.n} trades, WR=${g4.wr}%`);
  console.log(`    Expansión ${expansionValid ? '✅ VÁLIDA (WR≥63% y N suficiente)' : '❌ NO VÁLIDA (WR<63% o N insuficiente)'}`);

  console.log('\n  ADX filtra los malos trades en zona gris:');
  console.log(`    G4 (ADX<20): WR=${g4.wr}%  vs  G6 (ADX>25): WR=${g6.wr}%`);
  const grisFilterWorks = parseFloat(g4.wr) > parseFloat(g6.wr) + 5;
  console.log(`    Filtro ADX en gris ${grisFilterWorks ? '✅ FUNCIONA' : '⚠ efecto pequeño'}`);

  console.log('\n  Próximo paso según resultados:');
  if (expansionValid) {
    console.log('    ✅ Implementar ADX < 20 en bb-dual-detector.ts para CI 50-62');
    console.log('    ✅ ADX < 25 para CI > 62 (gate adicional de calidad)');
    console.log('    → Agregar calcADX() a SqueezeService y exportar en /squeeze/:symbol');
  } else {
    console.log('    ⚠ Revisar thresholds de ADX (probar 15 en vez de 20)');
    console.log('    ⚠ O verificar si el modelo BB_DUAL funciona en más símbolos con ADX');
    console.log('    → No implementar hasta tener WR ≥ 63% con N ≥ 20 trades');
  }
}

main().catch(e => {
  console.error('ERROR:', e.message, e.stack);
  process.exit(1);
});
