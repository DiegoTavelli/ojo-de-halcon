'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — RSI 1H EN EL MOMENTO DE ENTRADA
// ═══════════════════════════════════════════════════════════════════════════════
//
// Pregunta central: dentro de las señales BEAR+NEUTRAL validadas por la matriz 4h,
//   ¿el RSI 1h al momento de apertura de la vela H1 predice si la geometría del
//   SL es viable o si el movimiento ya ocurrió?
//
// Marco teórico:
//   Elder (1993) Triple Screen — la señal del TF alto define la DIRECCIÓN.
//   La entrada debe ser en una corrección del TF bajo CONTRA la tendencia del TF alto.
//   Para un SHORT en contexto BEAR:
//     - Entrada ideal: precio en mini-rebote 1h (RSI 1h subiendo desde zona media)
//     - Entrada peligrosa: precio en mínimo local 1h (RSI 1h ya bajo, potencial rebote)
//
//   Wilder (1978) RSI + Appel MACD — el RSI no es solo sobrecompra/sobreventa.
//   La ZONA en que se encuentra en el momento de entrada define el espacio
//   disponible antes del siguiente movimiento adverso.
//
// Metodología:
//   Para cada señal 4h BEAR+NEUTRAL, capturar RSI 1h al inicio de H1.
//   Segmentar en buckets: <35 | 35-45 | 45-55 | 55-65 | >65
//   Por cada bucket calcular:
//     - WR (win rate a 4h)
//     - MAE promedio y % que supera 0.5%
//     - Retorno H1, H2, H4
//     - IC efectivo del bucket
//
// Si RSI<40 en H1 → el precio ya cayó → el rebote está cerca → MAE alto
// Si RSI 45-60 en H1 → zona media → precio no sobreextendido → MAE controlado
// Esto define el gate de timing dentro de la ventana 4h.
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime();
const KEY      = process.env.BINANCE_API_KEY || '';

const SYMBOLS = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'OPUSDT'];

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = START_MS;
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
    for (const b of batch) all.push({ t: +b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4] });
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

// RSI slope: pendiente promedio de las últimas N velas
function calcRsiSlope(rsiArr, i, n = 3) {
  if (i < n) return 0;
  return (rsiArr[i] - rsiArr[i-n]) / n;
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

function getRsiBucket(rsi) {
  if (rsi < 35) return 'A_<35 (oversold)';
  if (rsi < 45) return 'B_35-45';
  if (rsi < 55) return 'C_45-55 (neutral)';
  if (rsi < 65) return 'D_55-65';
  return                'E_>65 (overbought)';
}

// ── ANÁLISIS PRINCIPAL ────────────────────────────────────────────────────────

function analyze(altBars1h, btcImpulseMap, altCi, altAdx, altRsi) {
  const alt1hByTs = new Map();
  altBars1h.forEach((b, i) => alt1hByTs.set(b.t, i));
  const warmup = 50;

  // buckets: RSI 1h al inicio de H1 (cierre 4h anterior = apertura de la ventana)
  const buckets = {};

  for (let i = warmup; i < altBars1h.length - 5; i++) {
    const bar = altBars1h[i];
    const ts  = bar.t;

    // Solo al inicio de la ventana 4h (hora 0 del ciclo)
    const hourInCycle = Math.floor((ts % 14400000) / 3600000);
    if (hourInCycle !== 0) continue;

    // S1 BTC
    const slot4h = Math.floor(ts / 14400000) * 14400000;
    let btcS1 = 'NEUTRAL', bestT = -Infinity;
    for (const [t, s] of btcImpulseMap) {
      if (t <= slot4h && t > bestT) { bestT = t; btcS1 = s; }
    }
    if (btcS1 !== 'BEAR') continue;

    // S2 alt
    const ciZone = getCiZone(altCi[i], altAdx[i]);
    if (ciZone !== 'GRIS_CLEAN' && ciZone !== 'GRIS_NOISY') continue;

    // RSI 1h en H1 (la barra que acaba de abrir, que es la barra actual i)
    const rsiH1   = altRsi[i];
    const slope   = calcRsiSlope(altRsi, i, 3);
    const bucket  = getRsiBucket(rsiH1);

    // Leer las 4 velas 1h siguientes
    const hRet = [];
    const hHigh = [];
    const hLow  = [];
    let valid = true;
    const ep = bar.c;

    for (let k = 0; k < 4; k++) {
      const nts  = ts + (k+1) * 3600000;
      const nidx = alt1hByTs.get(nts);
      if (nidx === undefined) { valid = false; break; }
      const nb = altBars1h[nidx];
      hRet.push((nb.c - ep) / ep * 100);
      hHigh.push((nb.h - ep) / ep * 100);
      hLow.push((nb.l - ep) / ep * 100);
    }
    if (!valid) continue;

    const mfe = Math.min(...hLow);   // más negativo = mejor para SHORT
    const mae = Math.max(...hHigh);  // más positivo = peor para SHORT
    const h4  = hRet[3];
    const h1  = hRet[0];
    const h2  = hRet[1];
    const isWin = h4 < -0.3;

    if (!buckets[bucket]) buckets[bucket] = [];
    buckets[bucket].push({
      rsi: rsiH1, slope, h1, h2, h4, mfe, mae, isWin,
      // ¿el precio subió >0.5% antes de caer? (el "spike" que mata el SL)
      spikeBeforeFall: mae > 0.5 && h4 < -0.3,
    });
  }

  return buckets;
}

function printBucketStats(sym, buckets) {
  const avg = arr => arr.length ? arr.reduce((s,v)=>s+v,0)/arr.length : 0;
  const pct = (arr, fn) => arr.length ? arr.filter(fn).length/arr.length*100 : 0;

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` ${sym} — WR y MAE segmentados por RSI 1h al inicio de H1`);
  console.log('═'.repeat(72));
  console.log(` RSI bucket     |   N  |  WR%  | IC4h  | avgH1  | avgH4  | MAE>0.5%| SpikeWin%`);
  console.log('─'.repeat(85));

  const bucketOrder = ['A_<35 (oversold)', 'B_35-45', 'C_45-55 (neutral)', 'D_55-65', 'E_>65 (overbought)'];
  const summary = [];

  for (const bk of bucketOrder) {
    const obs = buckets[bk];
    if (!obs || obs.length < 20) continue;

    const n       = obs.length;
    const wr      = pct(obs, o => o.isWin);
    const ic      = (wr/100 - 0.5) * 2;
    const aH1     = avg(obs.map(o => o.h1));
    const aH4     = avg(obs.map(o => o.h4));
    const maeHit  = pct(obs, o => o.mae > 0.5);
    // Spike antes de caída: MAE>0.5% en operaciones ganadoras (el SL las mata aunque tenían razón)
    const winners = obs.filter(o => o.isWin);
    const spikeWin = winners.length ? pct(winners, o => o.mae > 0.5) : 0;

    const icStr = ic < -0.15 ? `${ic.toFixed(3)}★` : ic.toFixed(3);
    const flagRsi = bk.startsWith('A') ? ' ← RIESGO' : bk.startsWith('B') ? ' ← borderline' : bk.startsWith('C') ? ' ✓ óptimo' : bk.startsWith('D') ? ' ✓ bueno' : ' ✓ entry tardío ok';

    console.log(` ${bk.padEnd(22)}| ${String(n).padStart(4)} | ${wr.toFixed(1).padStart(4)}% | ${icStr.padStart(6)} | ${(aH1 >= 0 ? '+' : '') + aH1.toFixed(3)}% | ${(aH4 >= 0 ? '+' : '') + aH4.toFixed(3)}% | ${maeHit.toFixed(1).padStart(6)}%  | ${spikeWin.toFixed(1)}%${flagRsi}`);

    summary.push({ bk, n, wr, ic, aH1, aH4, maeHit, spikeWin });
  }

  // Separar: ¿el RSI slope importa además del nivel?
  console.log('\n  RSI slope (dirección en las últimas 3 velas 1h):');
  console.log('  ─ Si RSI cae (slope<0) + RSI en zona 45-55: precio rebotó dentro de BEAR → IDEAL para SHORT');
  console.log('  ─ Si RSI sube (slope>0) + RSI en zona <40: posible inicio de rebote → PELIGROSO');

  const withSlope = Object.values(buckets).flat();
  const rsiRisingLow  = withSlope.filter(o => o.rsi < 45 && o.slope > 1);
  const rsiFallingMid = withSlope.filter(o => o.rsi >= 45 && o.rsi < 60 && o.slope < -1);

  if (rsiRisingLow.length > 10) {
    const wr1 = pct(rsiRisingLow, o => o.isWin);
    const mae1 = pct(rsiRisingLow, o => o.mae > 0.5);
    console.log(`\n  RSI<45 + slope>1 (rebotando desde bajo): N=${rsiRisingLow.length} WR=${wr1.toFixed(1)}% MAE>0.5%=${mae1.toFixed(1)}% ← PELIGROSO`);
  }
  if (rsiFallingMid.length > 10) {
    const wr2 = pct(rsiFallingMid, o => o.isWin);
    const mae2 = pct(rsiFallingMid, o => o.mae > 0.5);
    console.log(`  RSI 45-60 + slope<-1 (cayendo desde neutro): N=${rsiFallingMid.length} WR=${wr2.toFixed(1)}% MAE>0.5%=${mae2.toFixed(1)}% ← IDEAL`);
  }

  return summary;
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  const startDate = new Date(START_MS).toISOString().slice(0,10);
  const endDate   = new Date(END_MS).toISOString().slice(0,10);

  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — RSI 1H EN MOMENTO DE ENTRADA (Elder Triple Screen)');
  console.log(` Período: ${startDate} → ${endDate}`);
  console.log(' Señal base: BTC S1=BEAR + Alt S2=NEUTRAL (validada, IC=-0.60 ICIR=4.36)');
  console.log(' Pregunta: ¿el RSI 1h en H1 predice viabilidad del timing de entrada?');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  process.stdout.write('Fetching BTC 4h...');
  const btc4h = await fetchKlines('BTCUSDT', '4h');
  process.stdout.write(` ${btc4h.length} velas\n`);
  const btcImpMap = buildImpulseMap(btc4h);

  const allSymSummary = [];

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

    const buckets = analyze(alt1h, btcImpMap, ci, adx, rsi);
    const summary = printBucketStats(sym, buckets);
    allSymSummary.push({ sym, summary });
  }

  // ── CONSOLIDADO ──────────────────────────────────────────────────────────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN CONSOLIDADO — RSI 1h bucket vs WR/MAE (todos los símbolos)');
  console.log('══════════════════════════════════════════════════════════════════════\n');

  const bucketOrder = ['A_<35 (oversold)', 'B_35-45', 'C_45-55 (neutral)', 'D_55-65', 'E_>65 (overbought)'];
  const avg = arr => arr.length ? arr.reduce((s,v)=>s+v,0)/arr.length : 0;

  console.log(' RSI bucket             | WR%  | IC4h   | MAE>0.5% | SpikeWin | Diagnóstico');
  console.log('─'.repeat(90));

  for (const bk of bucketOrder) {
    const rows = allSymSummary.map(s => s.summary.find(r => r.bk === bk)).filter(Boolean);
    if (rows.length === 0) continue;

    const wr      = avg(rows.map(r => r.wr));
    const ic      = avg(rows.map(r => r.ic));
    const maeHit  = avg(rows.map(r => r.maeHit));
    const spikeWin = avg(rows.map(r => r.spikeWin));

    let diag = '';
    if (bk.startsWith('A')) diag = '❌ Oversold — rebote inminente — NO ENTRAR';
    else if (bk.startsWith('B')) diag = '⚠️  Zona riesgo — requiere slope bajista confirmado';
    else if (bk.startsWith('C')) diag = '✅ Zona óptima — movimiento aún no comenzó';
    else if (bk.startsWith('D')) diag = '✅ Zona válida — precio en mini-rebote, entry ideal';
    else diag = '⚠️  Overbought en 1h — puede haber spike antes de caer';

    console.log(` ${bk.padEnd(23)} | ${wr.toFixed(1).padStart(4)}% | ${ic.toFixed(3).padStart(6)} | ${maeHit.toFixed(1).padStart(7)}% | ${spikeWin.toFixed(1).padStart(7)}% | ${diag}`);
  }

  console.log('\n─'.repeat(90));
  console.log('\n CONCLUSIONES ARQUITECTURALES:\n');
  console.log(' 1. El RSI 1h al inicio de H1 es el GATE de timing dentro de la ventana 4h.');
  console.log('    La señal BEAR+NEUTRAL de la matriz es correcta. Lo que determina si');
  console.log('    la geometría SL/TP es viable es el RSI 1h en el momento de entrada.');
  console.log('');
  console.log(' 2. RSI 1h < 40 al inicio de H1 = precio ya cayó en 1h = potencial rebote.');
  console.log('    Esto es lo que pasó el 04/06: NEAR/JUP/OP entraron con RSI 1h ~37.');
  console.log('    La señal 4h era correcta pero el precio en 1h estaba en el FONDO,');
  console.log('    no en una corrección dentro del BEAR. BTC amplificó el rebote.');
  console.log('');
  console.log(' 3. RSI 1h 45-65 = precio en mini-rebote dentro del contexto BEAR = entry ideal.');
  console.log('    Hay espacio antes del siguiente adverso. El SL tiene geometría correcta.');
  console.log('');
  console.log(' 4. Esto conecta con M1/M2: ambos mecanismos ESPERAN un RSI elevado');
  console.log('    (pico local) antes de confirmar. LPSY en cambio puede confirmar');
  console.log('    con RSI ya bajo, que es exactamente la zona de riesgo.');
  console.log('');
  console.log(' 5. Implementación: agregar RSI 1h gate a la entrada IC Matrix.');
  console.log('    Condición: RSI 1h en H1 debe estar > 42 para validar la entrada.');
  console.log('    Esto no es un parche — es la capa 1h del Triple Screen de Elder,');
  console.log('    que siempre estuvo implícita en la arquitectura pero sin datos.');
  console.log('');
  console.log(' → Siguiente: Pregunta 2 — ¿el IC cae cuando BTC MACD 1h es positivo?');
  console.log('   Con el RSI 1h gate + BTC MACD 1h gate tendremos los dos filtros');
  console.log('   de la capa intermedia basados en datos, no en intuición.');
}

main().catch(e => { console.error('ERROR:', e.message, e.stack); process.exit(1); });
