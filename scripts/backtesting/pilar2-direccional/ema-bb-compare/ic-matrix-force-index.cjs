'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — FORCE INDEX BACKTEST (Alexander Elder, 1993)
//
// Hipótesis: el Force Index como señal de entrada en lugar de RSI Failure Swing
// tiene edge real en cripto cuando se filtra por régimen 4h.
//
// Señal estudiada:
//   FI(1h) = EMA(Volumen × (Cierre - Cierre_ant), 2)
//   Cruce de FI de positivo → negativo en régimen BEAR = señal SHORT
//   Cruce de FI de negativo → positivo en régimen BULL = señal LONG
//
// Régimen 4h: mismo sistema que IC Matrix (EMA13 + MACD hist = BULL/BEAR/NEUTRAL)
//
// Nota: "Cierre" es el cierre de cada vela 1h — no cierre de sesión bursátil.
// El mercado cripto 24/7 tiene velas con cierre en cada período.
// La fórmula funciona igual que en mercados tradicionales.
//
// Símbolo de referencia: SOLUSDT (mayor historia en el motor, base de comparación)
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOL   = 'SOLUSDT';
const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime();
const HORIZONS = [1, 4, 8, 24]; // horas forward para medir retorno
const MIN_N    = 20;
const KEY      = process.env.BINANCE_API_KEY || '';

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval, start) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = start;
  let reqCount = 0;

  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': KEY } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );

    if (!Array.isArray(batch) || batch.length === 0) break;
    // índices Binance: 0=open_time, 2=high, 3=low, 4=close, 5=volume
    for (const b of batch) all.push({ t: +b[0], h: +b[2], l: +b[3], c: +b[4], v: +b[5] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    reqCount++;
    if (reqCount % 10 === 0) process.stdout.write('.');
    await new Promise(r => setTimeout(r, 80));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(arr, p) {
  const k = 2 / (p + 1), out = [...arr];
  for (let i = 1; i < arr.length; i++) out[i] = arr[i] * k + out[i-1] * (1-k);
  return out;
}

// Force Index(1) = Volume × (Close - Prev Close)
// Force Index(N) = EMA(FI(1), N)
function calcForceIndex(bars, period = 2) {
  const fi1 = bars.map((b, i) => i === 0 ? 0 : b.v * (b.c - bars[i-1].c));
  return ema(fi1, period);
}

// Régimen 4h: EMA13 + MACD histogram (idéntico al motor IC Matrix)
function calcRegime4h(bars) {
  const c = bars.map(b => b.c);
  const e13 = ema(c, 13);
  const macd = ema(c, 12).map((v, i) => v - ema(c, 26)[i]);
  const sig = ema(macd, 9);
  const hist = macd.map((v, i) => v - sig[i]);
  const map = new Map();
  bars.forEach((b, i) => {
    if (i < 30) { map.set(b.t, 'NEUTRAL'); return; }
    const bull = e13[i] > e13[i-1] && hist[i] > hist[i-1];
    const bear = e13[i] < e13[i-1] && hist[i] < hist[i-1];
    map.set(b.t, bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL');
  });
  return map;
}

// Force Index(13) en 4h = tendencia de mediano plazo (uso de Elder: FI largo)
function calcFI13map(bars4h) {
  const fi13 = calcForceIndex(bars4h, 13);
  const map = new Map();
  bars4h.forEach((b, i) => map.set(b.t, fi13[i]));
  return map;
}

function getRegime4h(ts, regimeMap) {
  const slot = Math.floor(ts / 14400000) * 14400000;
  let best = 'NEUTRAL', bt = -Infinity;
  for (const [t, s] of regimeMap) if (t <= slot && t > bt) { bt = t; best = s; }
  return best;
}

function getFI13_4h(ts, fi13map) {
  const slot = Math.floor(ts / 14400000) * 14400000;
  let best = 0, bt = -Infinity;
  for (const [t, v] of fi13map) if (t <= slot && t > bt) { bt = t; best = v; }
  return best;
}

// ── IC COMPUTATION ────────────────────────────────────────────────────────────

function pearson(x, y) {
  if (x.length < 3) return 0;
  const mx = x.reduce((a,b) => a+b,0)/x.length;
  const my = y.reduce((a,b) => a+b,0)/y.length;
  const num = x.reduce((s,xi,i) => s + (xi-mx)*(y[i]-my), 0);
  const dx  = Math.sqrt(x.reduce((s,xi) => s + (xi-mx)**2, 0));
  const dy  = Math.sqrt(y.reduce((s,yi) => s + (yi-my)**2, 0));
  return (dx===0||dy===0) ? 0 : num/(dx*dy);
}

function icir(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a,b) => a+b,0) / values.length;
  const std  = Math.sqrt(values.reduce((s,v) => s+(v-mean)**2, 0) / values.length);
  return std === 0 ? 0 : mean / std;
}

// ── ANÁLISIS PRINCIPAL ────────────────────────────────────────────────────────

function label(key, n, ic, dir, icirVal, pWin, pLoss) {
  const stars = Math.abs(ic) >= 0.3 ? '★★★' : Math.abs(ic) >= 0.15 ? '★★ ' : '★  ';
  const arrow = dir > 50 ? `${dir.toFixed(0)}%↑` : `${dir.toFixed(0)}%↓`;
  const icirStr = icirVal >= 0.5 ? `${icirVal.toFixed(2)} ✓` : `  ${icirVal.toFixed(2)}`;
  return ` ${key.padEnd(38)}| ${String(n).padStart(5)}| ${ic>=0?'+':''}${ic.toFixed(3)} ${stars}| ${arrow}| ${icirStr}| +${pWin.toFixed(2)}% | -${pLoss.toFixed(2)}%`;
}

async function main() {
  const SEP = '═'.repeat(80);
  console.log(`\n${SEP}`);
  console.log(` IC MATRIX — FORCE INDEX (Elder 1993) — ${SYMBOL}`);
  console.log(` Señal: cruce FI(2) 1h a través de cero, filtrado por régimen 4h`);
  console.log(` Período: ${new Date(START_MS).toISOString().slice(0,10)} → ${new Date(END_MS).toISOString().slice(0,10)}`);
  console.log(SEP);

  process.stdout.write('\nFetching 4h...');
  const bars4h = await fetchKlines(SYMBOL, '4h', START_MS);
  process.stdout.write(` ${bars4h.length} velas\n`);

  process.stdout.write('Fetching 1h...');
  const bars1h = await fetchKlines(SYMBOL, '1h', START_MS);
  process.stdout.write(` ${bars1h.length} velas\n`);

  const regime4h = calcRegime4h(bars4h);
  const fi13map  = calcFI13map(bars4h);
  const fi2_1h   = calcForceIndex(bars1h, 2);
  const fi13_1h  = calcForceIndex(bars1h, 13);

  // Construir retornos forward en 1h
  const closes1h = bars1h.map(b => b.c);

  // Detectar cruces de FI(2) en 1h
  const signals = [];
  const LOOKBACK_H = 4 * 24 * 90; // 90 días de warmup

  for (let i = LOOKBACK_H + 1; i < bars1h.length - 24; i++) {
    const fi2prev = fi2_1h[i-1];
    const fi2now  = fi2_1h[i];
    if (fi2prev === undefined || fi2now === undefined) continue;

    // Cruce hacia abajo (positivo → negativo) = presión bajista = señal SHORT
    // Cruce hacia arriba (negativo → positivo) = presión alcista = señal LONG
    const crossDown = fi2prev > 0 && fi2now <= 0;
    const crossUp   = fi2prev < 0 && fi2now >= 0;
    if (!crossDown && !crossUp) continue;

    const dir = crossDown ? 'SHORT' : 'LONG';
    const ts  = bars1h[i].t;

    const regime = getRegime4h(ts, regime4h);
    const fi13_4h_val = getFI13_4h(ts, fi13map);
    const fi13_1h_val = fi13_1h[i];

    // FI(13) en 4h: positivo = fuerza alcista de mediano plazo, negativo = bajista
    const fi13_4h_zone = fi13_4h_val > 0 ? 'FI13_POS' : 'FI13_NEG';
    // FI(13) en 1h: confirma tendencia de corto plazo
    const fi13_1h_zone = fi13_1h_val > 0 ? 'FI13_POS' : 'FI13_NEG';

    // Retornos forward
    const fwd = {};
    const entryPrice = bars1h[i].c;
    for (const h of HORIZONS) {
      if (i + h < bars1h.length) {
        const raw = (closes1h[i+h] - entryPrice) / entryPrice;
        // Signo: positivo = señal correcta (SHORT → precio baja, LONG → precio sube)
        fwd[h] = dir === 'SHORT' ? -raw : raw;
      }
    }

    signals.push({ dir, ts, regime, fi13_4h_zone, fi13_1h_zone, fi2_magnitude: Math.abs(fi2now), fwd });
  }

  console.log(`\nTotal cruces FI(2): ${signals.length}`);
  console.log(`  SHORT: ${signals.filter(s=>s.dir==='SHORT').length}`);
  console.log(`  LONG:  ${signals.filter(s=>s.dir==='LONG').length}\n`);

  const H = 4; // horizonte principal: 4h

  function analyzeGroup(label_str, subset) {
    if (subset.length < MIN_N) return null;
    // IC: señal continua direccionada (retorno ya viene ajustado: positivo = correcto)
    // Para grupos mixtos: usar retorno crudo × signo de la señal
    // Para grupos homogéneos (todos SHORT o todos LONG): usar intensidad FI como variación
    const allSameDir = subset.every(s => s.dir === subset[0].dir);
    let ic;
    if (allSameDir) {
      // Señal = magnitud del FI al cruzar (variación continua dentro del grupo)
      const sigs = subset.map(s => s.dir === 'SHORT' ? -s.fi2_magnitude : s.fi2_magnitude);
      const rets = subset.map(s => s.fwd[H] || 0);
      ic = pearson(sigs, rets);
    } else {
      const sigs = subset.map(s => s.dir === 'SHORT' ? -1 : 1);
      const rets = subset.map(s => s.fwd[H] || 0);
      ic = pearson(sigs, rets);
    }
    const dir   = subset.filter(s => s.fwd[H] > 0).length / subset.length * 100;
    const pWin  = subset.filter(s=>s.fwd[H]>0).reduce((a,s)=>a+s.fwd[H],0) / Math.max(1, subset.filter(s=>s.fwd[H]>0).length) * 100;
    const pLoss = Math.abs(subset.filter(s=>s.fwd[H]<0).reduce((a,s)=>a+s.fwd[H],0) / Math.max(1, subset.filter(s=>s.fwd[H]<0).length)) * 100;

    // ICIR mensual
    const monthly = new Map();
    for (const s of subset) {
      const key = new Date(s.ts).toISOString().slice(0,7);
      if (!monthly.has(key)) monthly.set(key, { sigs:[], rets:[] });
      monthly.get(key).sigs.push(s.dir==='SHORT'?-1:1);
      monthly.get(key).rets.push(s.fwd[H]||0);
    }
    const monthlyICs = [];
    for (const [, m] of monthly) {
      if (m.sigs.length >= 3) monthlyICs.push(pearson(m.sigs, m.rets));
    }
    const icirVal = icir(monthlyICs);

    return { n: subset.length, ic, dir, icirVal, pWin, pLoss };
  }

  const sections = [
    {
      title: 'Cruce FI(2) × Régimen 4h (S1)',
      groups: [
        { key: 'SHORT en BEAR',    fn: s => s.dir==='SHORT' && s.regime==='BEAR' },
        { key: 'SHORT en NEUTRAL', fn: s => s.dir==='SHORT' && s.regime==='NEUTRAL' },
        { key: 'SHORT en BULL',    fn: s => s.dir==='SHORT' && s.regime==='BULL' },
        { key: 'LONG en BULL',     fn: s => s.dir==='LONG'  && s.regime==='BULL' },
        { key: 'LONG en NEUTRAL',  fn: s => s.dir==='LONG'  && s.regime==='NEUTRAL' },
        { key: 'LONG en BEAR',     fn: s => s.dir==='LONG'  && s.regime==='BEAR' },
      ]
    },
    {
      title: 'Cruce FI(2) × Régimen × FI(13) 4h (tendencia mediano plazo)',
      groups: [
        { key: 'SHORT en BEAR + FI13_4h NEG', fn: s => s.dir==='SHORT' && s.regime==='BEAR'    && s.fi13_4h_zone==='FI13_NEG' },
        { key: 'SHORT en BEAR + FI13_4h POS', fn: s => s.dir==='SHORT' && s.regime==='BEAR'    && s.fi13_4h_zone==='FI13_POS' },
        { key: 'SHORT en NEUTRAL + FI13 NEG', fn: s => s.dir==='SHORT' && s.regime==='NEUTRAL' && s.fi13_4h_zone==='FI13_NEG' },
        { key: 'LONG en BULL + FI13_4h POS',  fn: s => s.dir==='LONG'  && s.regime==='BULL'    && s.fi13_4h_zone==='FI13_POS' },
        { key: 'LONG en BULL + FI13_4h NEG',  fn: s => s.dir==='LONG'  && s.regime==='BULL'    && s.fi13_4h_zone==='FI13_NEG' },
        { key: 'LONG en NEUTRAL + FI13 POS',  fn: s => s.dir==='LONG'  && s.regime==='NEUTRAL' && s.fi13_4h_zone==='FI13_POS' },
      ]
    },
    {
      title: 'Cruce FI(2) × Régimen × FI(13) 1h (doble FI — señal + tendencia local)',
      groups: [
        { key: 'SHORT + BEAR + FI13_1h NEG',  fn: s => s.dir==='SHORT' && s.regime==='BEAR'    && s.fi13_1h_zone==='FI13_NEG' },
        { key: 'SHORT + BEAR + FI13_1h POS',  fn: s => s.dir==='SHORT' && s.regime==='BEAR'    && s.fi13_1h_zone==='FI13_POS' },
        { key: 'SHORT + NEUTRAL + FI13 NEG',  fn: s => s.dir==='SHORT' && s.regime==='NEUTRAL' && s.fi13_1h_zone==='FI13_NEG' },
        { key: 'LONG + BULL + FI13_1h POS',   fn: s => s.dir==='LONG'  && s.regime==='BULL'    && s.fi13_1h_zone==='FI13_POS' },
        { key: 'LONG + BULL + FI13_1h NEG',   fn: s => s.dir==='LONG'  && s.regime==='BULL'    && s.fi13_1h_zone==='FI13_NEG' },
        { key: 'LONG + NEUTRAL + FI13 POS',   fn: s => s.dir==='LONG'  && s.regime==='NEUTRAL' && s.fi13_1h_zone==='FI13_POS' },
      ]
    },
  ];

  const HDR = ` ${'Combinación'.padEnd(38)}|   N  | IC(4h)  | Dir%   | ICIR   | +mov  | -mov`;
  const SEP2 = '─'.repeat(80);

  for (const sec of sections) {
    console.log(`\n${'─'.repeat(80)}`);
    console.log(` ${sec.title}`);
    console.log(`${'─'.repeat(80)}`);
    console.log(HDR);
    console.log(SEP2);
    for (const g of sec.groups) {
      const res = analyzeGroup(g.key, signals.filter(g.fn));
      if (!res) { console.log(` ${g.key.padEnd(38)}: N<${MIN_N}`); continue; }
      console.log(label(g.key, res.n, res.ic, res.dir, res.icirVal, res.pWin, res.pLoss));
    }
  }

  // ── COMPARATIVA CON RSI IC MATRIX ──────────────────────────────────────────
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` RESUMEN EJECUTIVO — Force Index vs RSI (referencia del motor actual)`);
  console.log(`${'═'.repeat(80)}`);
  console.log(` Referencia RSI actual (BEAR+NEUTRAL): IC=-0.501, ICIR=4.52, N=7301`);
  console.log(` Resultado Force Index:`);

  const mainShort = signals.filter(s => s.dir==='SHORT' && s.regime==='BEAR');
  const mainLong  = signals.filter(s => s.dir==='LONG'  && s.regime==='BULL');
  const rShort = analyzeGroup('BEAR+SHORT', mainShort);
  const rLong  = analyzeGroup('BULL+LONG', mainLong);
  if (rShort) console.log(` SHORT en BEAR  → IC=${rShort.ic.toFixed(3)}, ICIR=${rShort.icirVal.toFixed(2)}, N=${rShort.n}, Dir=${rShort.dir.toFixed(0)}%↓`);
  if (rLong)  console.log(` LONG  en BULL  → IC=${rLong.ic.toFixed(3)}, ICIR=${rLong.icirVal.toFixed(2)}, N=${rLong.n}, Dir=${rLong.dir.toFixed(0)}%↑`);

  console.log(`\n Interpretación:`);
  console.log(` • IC similar a RSI → el Force Index captura el mismo edge — podría ser complementario`);
  console.log(` • IC menor que RSI → el RSI sigue siendo el mejor oscilador para el motor`);
  console.log(` • IC mayor que RSI → Edge genuino del FI, considerar integración en Lupa score`);
  console.log(` • ICIR < 1.0       → señal inestable entre períodos, no apta para producción`);
}

main().catch(console.error);
