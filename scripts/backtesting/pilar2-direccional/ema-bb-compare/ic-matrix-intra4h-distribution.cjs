'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — INTRA-4H DISTRIBUTION ANALYSIS
// ═══════════════════════════════════════════════════════════════════════════════
//
// Pregunta: de todas las señales BEAR+NEUTRAL validadas (IC=-0.60, ICIR=4.36),
//   ¿en qué hora H1/H2/H3/H4 dentro de la ventana 4h ocurre el movimiento?
//
// Literatura base:
//   - Sweeney (1997): Maximum Adverse/Favorable Excursion (MAE/MFE)
//     El MAE mide hasta dónde fue en contra antes de cerrarse (informa el SL óptimo).
//     El MFE mide hasta dónde fue a favor (informa el TP/TS óptimo y el timing de entrada).
//   - Elder (1993) Triple Screen: la dirección la da el TF alto, la ENTRADA la da
//     el TF bajo en pullback. Si el MFE ocurre en H1, la entrada debe ser en los
//     primeros minutos; si ocurre en H3, LPSY tiene ventana real.
//   - Lo, Mamaysky, Wang (2000): los patrones técnicos tienen "decay" del IC —
//     la predictibilidad se degrada con el tiempo desde la señal. Si el IC 4h
//     se concentra en H1-H2, esperar confirmación LPSY en H2-H3 captura el final
//     del movimiento con todo el riesgo del rebote.
//
// Métricas calculadas por señal BEAR+NEUTRAL (SHORT):
//   - ret_h1, ret_h2, ret_h3, ret_h4: retorno acumulado al cierre de cada hora
//   - MFE: máximo retorno favorable (min precio para SHORT) en las 4h
//   - MAE: máximo retorno adverso (max precio para SHORT) en las 4h
//   - mfe_hour: en qué H ocurrió el MFE (timing óptimo de salida)
//   - mae_hour: en qué H ocurrió el MAE (timing del SL más probable)
//   - entry_h: si el movimiento ya "usó" X% del total en H1, LPSY que entra en H2
//     sólo captura 100-X%. Cuantificamos cuánto deja LPSY sobre la mesa.
//
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime();
const KEY      = process.env.BINANCE_API_KEY || '';

// Símbolos a analizar — primero SOL (más historia), luego los que fallaron hoy
const SYMBOLS = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'OPUSDT', 'BNBUSDT'];

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval, startMs, endMs) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = startMs;

  while (cursor < endMs) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endMs}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': KEY } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({
      t: +b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4]
    });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    await new Promise(r => setTimeout(r, 60));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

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
      if (h[j] > mxH) mxH = h[j];
      if (l[j] < mnL) mnL = l[j];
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
  const dmP = h.map((v,i) => { if (i === 0) return 0; const u = v-h[i-1], d = l[i-1]-l[i]; return u>d&&u>0?u:0; });
  const dmM = l.map((v,i) => { if (i === 0) return 0; const u = h[i]-h[i-1], d = l[i-1]-v; return d>u&&d>0?d:0; });
  let a14 = tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14 = dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14 = dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx = []; let adxSum = 0;
  for (let i = p+1; i < c.length; i++) {
    a14=a14-a14/p+tr[i]; p14=p14-p14/p+dmP[i]; m14=m14-m14/p+dmM[i];
    const dp=a14>0?p14/a14*100:0, dm=a14>0?m14/a14*100:0;
    const s=dp+dm, d=s>0?Math.abs(dp-dm)/s*100:0;
    dx.push(d);
    if (dx.length < p) adxSum += d;
    else if (dx.length === p) { adxSum += d; adx[i] = adxSum/p; }
    else adx[i] = (adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

function buildImpulseMap(bars4h) {
  const c   = bars4h.map(b => b.c);
  const e13 = ema(c, 13);
  const ml  = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v,i) => v - sig[i]);
  const map = new Map();
  bars4h.forEach((b, i) => {
    if (i < 30) { map.set(b.t, 'NEUTRAL'); return; }
    const bull = e13[i] > e13[i-1] && hist[i] > hist[i-1];
    const bear = !(e13[i] > e13[i-1]) && !(hist[i] > hist[i-1]);
    map.set(b.t, bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL');
  });
  return map;
}

function getCiZone(ci, adx) {
  if (ci > 62 && adx < 25) return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20)  return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

// ── INTRA-4H ANALYSIS ─────────────────────────────────────────────────────────
// Para cada señal BEAR+NEUTRAL detectada, miramos las 4 velas 1h siguientes.
// Construimos la serie de MAE/MFE y el retorno acumulado hora a hora.

function analyzeIntra4h(altBars1h, btcImpulseMap, altCi, altAdx, altRsi) {
  const observations = [];

  // Indexar alt 1h por timestamp para búsqueda rápida
  const alt1hByTs = new Map();
  altBars1h.forEach((b, i) => alt1hByTs.set(b.t, i));

  const warmup = 50;

  for (let i = warmup; i < altBars1h.length - 5; i++) {
    const bar    = altBars1h[i];
    const ts     = bar.t;

    // S1 BTC en este slot
    const slot4h = Math.floor(ts / 14400000) * 14400000;
    let btcS1 = 'NEUTRAL', bestT = -Infinity;
    for (const [t, s] of btcImpulseMap) {
      if (t <= slot4h && t > bestT) { bestT = t; btcS1 = s; }
    }

    // S2: régimen CI+ADX del alt
    const ciZone = getCiZone(altCi[i], altAdx[i]);
    if (!ciZone) continue;

    // Filtro: solo BEAR + NEUTRAL (la señal que validamos)
    if (btcS1 !== 'BEAR') continue;
    if (ciZone !== 'GRIS_CLEAN' && ciZone !== 'GRIS_NOISY') continue;

    // Verificar que la barra 1h está alineada con el inicio de una vela 4h
    // (queremos observaciones al cierre de la 4h, no cualquier hora)
    const hourInCycle = Math.floor((ts % 14400000) / 3600000);
    if (hourInCycle !== 0) continue; // solo al cierre de la 4h (inicio del nuevo ciclo)

    // Las 4 velas 1h que siguen al cierre 4h
    const h = [0, 0, 0, 0];      // retorno acumulado al cierre de H1, H2, H3, H4
    const highs = [0, 0, 0, 0];  // high de cada H (para MAE en SHORT)
    const lows  = [0, 0, 0, 0];  // low de cada H (para MFE en SHORT)
    const entryPrice = bar.c;

    let valid = true;
    for (let k = 0; k < 4; k++) {
      const nextTs = ts + (k+1) * 3600000;
      const nextIdx = alt1hByTs.get(nextTs);
      if (nextIdx === undefined) { valid = false; break; }
      const nb = altBars1h[nextIdx];
      h[k]      = (nb.c - entryPrice) / entryPrice * 100;
      highs[k]  = (nb.h - entryPrice) / entryPrice * 100;
      lows[k]   = (nb.l - entryPrice) / entryPrice * 100;
    }
    if (!valid) continue;

    // MFE para SHORT = mínimo precio = más negativo = mejor retorno SHORT
    // Buscamos el mínimo low entre H1-H4
    let mfe = 0, mfeHour = 0;
    let runningLow = Infinity;
    for (let k = 0; k < 4; k++) {
      if (lows[k] < runningLow) {
        runningLow = lows[k];
        mfe = lows[k]; // negativo = precio cayó = favorable para SHORT
        mfeHour = k + 1;
      }
    }

    // MAE para SHORT = máximo precio adverso = más positivo = peor para SHORT
    let mae = 0, maeHour = 0;
    let runningHigh = -Infinity;
    for (let k = 0; k < 4; k++) {
      if (highs[k] > runningHigh) {
        runningHigh = highs[k];
        mae = highs[k]; // positivo = precio subió = adverso para SHORT
        maeHour = k + 1;
      }
    }

    // ¿La señal fue ganadora? (precio cerró más bajo al final de las 4h)
    const isWinner = h[3] < -0.3;

    observations.push({
      ts, entryPrice,
      h1: h[0], h2: h[1], h3: h[2], h4: h[3],
      mfe, mfeHour,
      mae, maeHour,
      isWinner,
      rsi: altRsi[i],
    });
  }

  return observations;
}

// ── STATS ─────────────────────────────────────────────────────────────────────

function computeStats(obs) {
  const n = obs.length;
  if (n === 0) return null;

  const avg = arr => arr.reduce((s,v)=>s+v,0)/arr.length;
  const pct = (arr, fn) => arr.filter(fn).length/arr.length*100;

  // Retorno promedio acumulado por hora
  const avgH1 = avg(obs.map(o=>o.h1));
  const avgH2 = avg(obs.map(o=>o.h2));
  const avgH3 = avg(obs.map(o=>o.h3));
  const avgH4 = avg(obs.map(o=>o.h4));

  // MFE promedio y distribución de hora
  const avgMfe  = avg(obs.map(o=>o.mfe));
  const mfeDist = [1,2,3,4].map(h => pct(obs, o=>o.mfeHour===h));

  // MAE promedio y distribución de hora
  const avgMae  = avg(obs.map(o=>o.mae));
  const maeDist = [1,2,3,4].map(h => pct(obs, o=>o.maeHour===h));

  // Win rate general
  const wr = pct(obs, o=>o.isWinner);

  // "Capture rate" por hora de entrada: si entras en H1/H2/H3, ¿qué % del MFE total capturás?
  // = (precio al cierre de HX - precio entrada) / MFE total
  const captureH1 = avg(obs.map(o => o.mfe !== 0 ? Math.min(0, o.h1) / o.mfe * 100 : 0));
  const captureH2 = avg(obs.map(o => o.mfe !== 0 ? Math.min(0, o.h2) / o.mfe * 100 : 0));

  // Observaciones donde el MAE supera el SL actual (1%)
  const slHit1pct  = pct(obs, o=>o.mae > 1.0);
  const slHit05pct = pct(obs, o=>o.mae > 0.5);

  // En ganadores, ¿cuándo llega el MFE?
  const winners = obs.filter(o=>o.isWinner);
  const mfeDistWinners = winners.length > 0
    ? [1,2,3,4].map(h => pct(winners, o=>o.mfeHour===h))
    : [0,0,0,0];

  // En perdedores, ¿cuándo llega el MAE?
  const losers = obs.filter(o=>!o.isWinner);
  const maeDistLosers = losers.length > 0
    ? [1,2,3,4].map(h => pct(losers, o=>o.maeHour===h))
    : [0,0,0,0];

  // Early vs Late movement: qué % del movimiento total 4h ocurre en H1
  // Para señales ganadoras: h1/h4 promedio
  const earlyMovement = winners.length > 0
    ? avg(winners.filter(o=>o.h4!==0).map(o => o.h1/o.h4*100))
    : 0;

  return {
    n, wr, avgH1, avgH2, avgH3, avgH4,
    avgMfe, avgMae,
    mfeDist, maeDist,
    mfeDistWinners, maeDistLosers,
    captureH1, captureH2,
    slHit1pct, slHit05pct,
    earlyMovement,
    nWinners: winners.length,
    nLosers: losers.length,
  };
}

function printStats(symbol, stats) {
  if (!stats) { console.log(`  ${symbol}: sin datos suficientes`); return; }
  const { n, wr, avgH1, avgH2, avgH3, avgH4, avgMfe, avgMae,
          mfeDist, maeDist, mfeDistWinners, maeDistLosers,
          captureH1, captureH2, slHit1pct, slHit05pct,
          earlyMovement, nWinners, nLosers } = stats;

  const bar = v => '█'.repeat(Math.round(Math.abs(v/2)));

  console.log(`\n${'─'.repeat(72)}`);
  console.log(` ${symbol}   N=${n}  WR=${wr.toFixed(1)}%  (ganadores=${nWinners} / perdedores=${nLosers})`);
  console.log('─'.repeat(72));

  // 1. Retorno acumulado promedio hora a hora
  console.log('\n  [A] Retorno acumulado promedio SHORT (señal BEAR+NEUTRAL):');
  console.log(`      H1: ${avgH1>0?'+':''}${avgH1.toFixed(3)}%  ${bar(avgH1)}`);
  console.log(`      H2: ${avgH2>0?'+':''}${avgH2.toFixed(3)}%  ${bar(avgH2)}`);
  console.log(`      H3: ${avgH3>0?'+':''}${avgH3.toFixed(3)}%  ${bar(avgH3)}`);
  console.log(`      H4: ${avgH4>0?'+':''}${avgH4.toFixed(3)}%  ${bar(avgH4)}`);
  const h2share = avgH4 !== 0 ? (avgH2/avgH4*100).toFixed(0) : '?';
  console.log(`      → Al cierre de H2, el retorno promedio es ${h2share}% del total 4h`);

  // 2. MFE distribution (momento óptimo de salida)
  console.log('\n  [B] MFE — ¿En qué hora ocurre el precio más bajo (mejor salida SHORT)?');
  console.log(`      MFE promedio: ${avgMfe.toFixed(3)}% (máxima caída favorable)`);
  console.log(`      Distribución del MFE:`);
  [1,2,3,4].forEach((h,i) => {
    const w = Math.round(mfeDist[i]/5);
    console.log(`        H${h}: ${mfeDist[i].toFixed(1)}%  ${'▓'.repeat(w)}`);
  });
  console.log('\n      MFE en señales GANADORAS (para calibrar TP):');
  [1,2,3,4].forEach((h,i) => {
    const w = Math.round(mfeDistWinners[i]/5);
    console.log(`        H${h}: ${mfeDistWinners[i].toFixed(1)}%  ${'▓'.repeat(w)}`);
  });

  // 3. MAE distribution (momento del SL máximo adverso)
  console.log('\n  [C] MAE — ¿En qué hora ocurre el precio más alto (mayor peligro para SHORT)?');
  console.log(`      MAE promedio: +${avgMae.toFixed(3)}% (máxima subida adversa)`);
  console.log(`      Distribución del MAE:`);
  [1,2,3,4].forEach((h,i) => {
    const w = Math.round(maeDist[i]/5);
    console.log(`        H${h}: ${maeDist[i].toFixed(1)}%  ${'▓'.repeat(w)}`);
  });
  console.log('\n      MAE en señales PERDEDORAS (el SL que se activa):');
  [1,2,3,4].forEach((h,i) => {
    const w = Math.round(maeDistLosers[i]/5);
    console.log(`        H${h}: ${maeDistLosers[i].toFixed(1)}%  ${'▓'.repeat(w)}`);
  });

  // 4. Capture rate — cuánto captura LPSY si entra tarde
  console.log('\n  [D] Capture Rate — ¿Qué % del MFE total capturás si entrás en H1 vs H2?');
  console.log(`      Entrada H1 (inmediata):   ${captureH1.toFixed(1)}% del MFE promedio`);
  console.log(`      Entrada H2 (LPSY tardío): ${captureH2.toFixed(1)}% del MFE promedio`);
  const lpsyCost = captureH2 - captureH1;
  console.log(`      Costo de esperar H2:      ${lpsyCost.toFixed(1)}pp del movimiento`);

  // 5. SL sizing
  console.log('\n  [E] SL sizing — ¿Con qué frecuencia el precio sube >0.5% o >1% antes de caer?');
  console.log(`      MAE > 0.5% (SL actual ~0.5%): ${slHit05pct.toFixed(1)}% de señales`);
  console.log(`      MAE > 1.0% (SL amplio 1%):    ${slHit1pct.toFixed(1)}% de señales`);
  console.log(`      → Si el SL está en 0.5%, ${slHit05pct.toFixed(1)}% de señales SL antes de ir a favor`);

  // 6. Early movement
  if (earlyMovement !== 0) {
    console.log(`\n  [F] Movimiento temprano (señales ganadoras):`);
    console.log(`      Al cierre de H1, el retorno promedio es ${earlyMovement.toFixed(1)}% del total 4h`);
    const diagnosis = earlyMovement > 60
      ? '→ Movimiento concentrado en H1: LPSY en H2-H3 llega tarde'
      : earlyMovement > 35
      ? '→ Movimiento distribuido: LPSY en H1-H2 captura el grueso'
      : '→ Movimiento tardío: LPSY tiene tiempo real de confirmar';
    console.log(`      ${diagnosis}`);
  }
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  const startDate = new Date(START_MS).toISOString().slice(0,10);
  const endDate   = new Date(END_MS).toISOString().slice(0,10);

  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — INTRA-4H DISTRIBUTION (MAE/MFE Analysis)');
  console.log(` Período: ${startDate} → ${endDate}`);
  console.log(' Señal analizada: BTC S1=BEAR + Alt S2=NEUTRAL (GRIS_CLEAN/NOISY)');
  console.log(' Literatura: Sweeney (1997) MAE/MFE, Elder (1993) Triple Screen');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  process.stdout.write('Fetching BTC 4h...');
  const btc4h = await fetchKlines('BTCUSDT', '4h', START_MS, END_MS);
  process.stdout.write(` ${btc4h.length} velas\n`);

  const btcImpulseMap = buildImpulseMap(btc4h);

  const allStats = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`Fetching ${sym} 1h...`);
    const alt1h = await fetchKlines(sym, '1h', START_MS, END_MS);
    process.stdout.write(` ${alt1h.length} velas\n`);

    const c   = alt1h.map(b => b.c);
    const h   = alt1h.map(b => b.h);
    const l   = alt1h.map(b => b.l);
    const ci  = calcCI(h, l, c);
    const adx = calcADX(h, l, c);
    const rsi = calcRsi(c);

    const obs   = analyzeIntra4h(alt1h, btcImpulseMap, ci, adx, rsi);
    const stats = computeStats(obs);
    allStats.push({ sym, stats, n: obs.length });

    printStats(sym, stats);
  }

  // ── RESUMEN CONSOLIDADO ──────────────────────────────────────────────────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN CONSOLIDADO — Implicaciones para arquitectura');
  console.log('══════════════════════════════════════════════════════════════════════\n');

  // Agregar stats de todos los símbolos
  const validStats = allStats.filter(s => s.stats);
  if (validStats.length > 0) {
    const avg = arr => arr.reduce((s,v)=>s+v,0)/arr.length;

    const avgH1all  = avg(validStats.map(s => s.stats.avgH1));
    const avgH2all  = avg(validStats.map(s => s.stats.avgH2));
    const avgH4all  = avg(validStats.map(s => s.stats.avgH4));
    const mfeH1all  = avg(validStats.map(s => s.stats.mfeDist[0]));
    const mfeH2all  = avg(validStats.map(s => s.stats.mfeDist[1]));
    const mfeH12all = mfeH1all + mfeH2all;
    const slHit05   = avg(validStats.map(s => s.stats.slHit05pct));
    const slHit1    = avg(validStats.map(s => s.stats.slHit1pct));
    const capH1     = avg(validStats.map(s => s.stats.captureH1));
    const capH2     = avg(validStats.map(s => s.stats.captureH2));
    const early     = avg(validStats.filter(s=>s.stats.earlyMovement!==0).map(s => s.stats.earlyMovement));

    console.log(` Retorno promedio SHORT BEAR+NEUTRAL (acumulado):`);
    console.log(`   H1: ${avgH1all.toFixed(3)}% | H2: ${avgH2all.toFixed(3)}% | H4: ${avgH4all.toFixed(3)}%`);
    console.log(`   → H2 captura ${(avgH2all/avgH4all*100).toFixed(0)}% del retorno total 4h`);

    console.log(`\n MFE: el precio más bajo (favorable SHORT) ocurre en:`);
    console.log(`   H1: ${mfeH1all.toFixed(1)}%  H2: ${mfeH2all.toFixed(1)}%  H1+H2: ${mfeH12all.toFixed(1)}%`);

    console.log(`\n MAE: frecuencia de stop adverso antes de que el movimiento ocurra:`);
    console.log(`   MAE>0.5%: ${slHit05.toFixed(1)}% de señales`);
    console.log(`   MAE>1.0%: ${slHit1.toFixed(1)}% de señales`);

    console.log(`\n Capture rate (qué % del MFE total captura la entrada):`);
    console.log(`   Entrada inmediata H1: ${capH1.toFixed(1)}%`);
    console.log(`   Entrada tardía H2:    ${capH2.toFixed(1)}%`);
    console.log(`   Costo LPSY tardío:    ${(capH2-capH1).toFixed(1)}pp perdidos`);

    if (early !== 0) {
      console.log(`\n Early movement (señales ganadoras): ${early.toFixed(1)}% del retorno 4h ocurre en H1`);
    }

    console.log('\n─'.repeat(70));
    console.log('\n DECISIONES ARQUITECTURALES que sugieren estos datos:\n');

    if (mfeH12all > 55) {
      console.log(' 1. MFE en H1+H2 > 55% → El grueso del movimiento ocurre en las primeras 2h.');
      console.log('    LPSY que confirma en H2-H3 llega DESPUÉS del óptimo.');
      console.log('    → Implicación: el mecanismo de entrada debe ser más rápido que LPSY.');
      console.log('    → Opción: entrada en H1 con señal más simple (BB low + volumen) +');
      console.log('      LPSY como confirmación opcional (no obligatoria).\n');
    } else {
      console.log(' 1. MFE distribuido entre H2-H4 → LPSY tiene ventana real de confirmación.');
      console.log('    La paciencia de esperar H2 no sacrifica el movimiento principal.\n');
    }

    if (slHit05 > 40) {
      console.log(` 2. MAE>0.5% en ${slHit05.toFixed(0)}% de señales → SL en 0.5% es demasiado ajustado.`);
      console.log(`    Más de 4 de cada 10 señales VÁLIDAS tocan 0.5% adverso antes de ir a favor.`);
      console.log(`    → SL mínimo recomendado: ${(slHit1+0.5).toFixed(1)}% para no cancelar señales buenas.\n`);
    }

    if (capH2 < 70) {
      console.log(` 3. Entrada tardía H2 captura solo ${capH2.toFixed(0)}% del MFE.`);
      console.log('    → Si LPSY confirma tarde, el ratio riesgo/beneficio se deteriora.');
      console.log('    → Solución: calcular TP dinámico = MFE_esperado × capture_rate_actual.\n');
    }

    console.log(' 4. Siguiente análisis (Pregunta 2): ¿el IC de estas señales cae cuando');
    console.log('    el MACD 1h de BTC es positivo al momento de la entrada?');
    console.log('    Si IC con MACD1h>0 ≈ 0 → ese es el gate de consistencia macro real.');
  }
}

main().catch(e => { console.error('ERROR:', e.message, e.stack); process.exit(1); });
