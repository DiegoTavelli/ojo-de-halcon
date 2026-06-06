/**
 * ic-matrix-EURUSD-lifetime.cjs
 *
 * Backtesting IC Matrix framework sobre AAPL (Apple) (Yahoo Finance).
 * Misma lógica que el backtesting crypto:
 *   S1 = MACD(12,26,9) sobre velas 4h
 *   S2 = CI14 + ADX14 sobre velas 1h
 *   RSI zone = RSI14 sobre velas 1h
 *
 * Fuente: Yahoo Finance OHLCV 1h — sin takerBuyVol (mecanismo FAILURE_SWING aplica).
 * Horizonte de forward return: 4 velas 1h (= 1 vela 4h).
 *
 * Uso: node scripts/backtesting/forex/ic-matrix-EURUSD-lifetime.cjs
 */

'use strict';

const https = require('https');

// ─── Yahoo Finance fetcher ────────────────────────────────────────────────────

function fetchYahoo(symbol, interval, range) {
  return new Promise((resolve, reject) => {
    const path = `/v8/finance/chart/${symbol}?interval=${interval}&range=${range}`;
    const options = {
      hostname: 'query1.finance.yahoo.com',
      path,
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0' },
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const result = json.chart.result[0];
          const timestamps = result.timestamp;
          const q = result.indicators.quote[0];
          const candles = timestamps
            .map((ts, i) => ({
              ts: ts * 1000,
              o: q.open[i],
              h: q.high[i],
              l: q.low[i],
              c: q.close[i],
              vol: q.volume[i] || 0,
            }))
            .filter((c) => c.o != null && c.h != null && c.l != null && c.c != null);
          resolve(candles);
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ─── Resample 1h → 4h ────────────────────────────────────────────────────────

function resampleTo4h(candles1h) {
  const buckets = new Map();
  for (const c of candles1h) {
    const slot = Math.floor(c.ts / (4 * 3600 * 1000)) * (4 * 3600 * 1000);
    if (!buckets.has(slot)) {
      buckets.set(slot, { ts: slot, o: c.o, h: c.h, l: c.l, c: c.c, vol: c.vol });
    } else {
      const b = buckets.get(slot);
      b.h = Math.max(b.h, c.h);
      b.l = Math.min(b.l, c.l);
      b.c = c.c;
      b.vol += c.vol;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.ts - b.ts);
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

function ema(values, period) {
  const k = 2 / (period + 1);
  const result = [values[0]];
  for (let i = 1; i < values.length; i++) {
    result.push(values[i] * k + result[i - 1] * (1 - k));
  }
  return result;
}

function calcMacd(closes, fast = 12, slow = 26, sig = 9) {
  const eFast = ema(closes, fast);
  const eSlow = ema(closes, slow);
  const macdLine = closes.map((_, i) => eFast[i] - eSlow[i]);
  const sigLine = ema(macdLine.slice(slow - 1), sig);
  const result = new Array(closes.length).fill(null);
  const sigOffset = slow - 1 + sig - 1;
  for (let i = sigOffset; i < closes.length; i++) {
    const m = macdLine[i];
    const s = sigLine[i - (slow - 1) - (sig - 1)];
    result[i] = { macd: m, signal: s, hist: m - s };
  }
  return result;
}

function calcRsi(closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  result[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

function calcAdx(candles, period = 14) {
  const n = candles.length;
  const result = new Array(n).fill(null);
  const trs = [], plusDm = [], minusDm = [];
  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
    const up = c.h - p.h, down = p.l - c.l;
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
  }
  let sTr = trs.slice(0, period).reduce((s, v) => s + v, 0);
  let sP = plusDm.slice(0, period).reduce((s, v) => s + v, 0);
  let sM = minusDm.slice(0, period).reduce((s, v) => s + v, 0);
  const dxArr = [];
  const pdi0 = sTr === 0 ? 0 : sP / sTr * 100;
  const mdi0 = sTr === 0 ? 0 : sM / sTr * 100;
  dxArr.push((pdi0 + mdi0) === 0 ? 0 : Math.abs(pdi0 - mdi0) / (pdi0 + mdi0) * 100);
  for (let i = period; i < trs.length; i++) {
    sTr = sTr - sTr / period + trs[i];
    sP  = sP  - sP  / period + plusDm[i];
    sM  = sM  - sM  / period + minusDm[i];
    const pdi = sTr === 0 ? 0 : sP / sTr * 100;
    const mdi = sTr === 0 ? 0 : sM / sTr * 100;
    dxArr.push((pdi + mdi) === 0 ? 0 : Math.abs(pdi - mdi) / (pdi + mdi) * 100);
  }
  let adx = dxArr.slice(0, period).reduce((s, v) => s + v, 0) / period;
  const adxArr = [adx];
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
    adxArr.push(adx);
  }
  const offset = 1 + period + period - 1;
  for (let i = 0; i < adxArr.length && offset + i < n; i++) {
    result[offset + i] = adxArr[i];
  }
  return result;
}

function calcCi(candles, period = 14) {
  const result = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const highest = Math.max(...slice.map((c) => c.h));
    const lowest = Math.min(...slice.map((c) => c.l));
    const range = highest - lowest;
    if (range === 0) continue;
    const atrSum = slice.reduce((sum, c, j) => {
      if (j === 0) return sum + (c.h - c.l);
      const prev = slice[j - 1];
      return sum + Math.max(c.h - c.l, Math.abs(c.h - prev.c), Math.abs(c.l - prev.c));
    }, 0);
    result[i] = 100 * Math.log10(atrSum / range) / Math.log10(period);
  }
  return result;
}

// ─── Clasificadores ───────────────────────────────────────────────────────────

function classifyS2(ci, adx) {
  if (ci === null || adx === null) return null;
  if (ci < 38.2) return 'TRENDING';
  if (ci > 61.8) return adx < 20 ? 'LATERAL' : 'GRIS_CLEAN';
  return 'GRIS_CLEAN';
}

function classifyRsiZone(rsi) {
  if (rsi === null) return null;
  if (rsi >= 70) return 'PLATEAU_OB';
  if (rsi >= 60) return 'OB_APPROACH';
  if (rsi <= 30) return 'PLATEAU_OS';
  if (rsi <= 40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

// ─── Pearson IC ───────────────────────────────────────────────────────────────

function pearson(x, y) {
  const n = x.length;
  if (n < 5) return 0;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx, b = y[i] - my;
    num += a * b; dx2 += a * a; dy2 += b * b;
  }
  return dx2 === 0 || dy2 === 0 ? 0 : num / Math.sqrt(dx2 * dy2);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Descargando EUR/USD 1h desde Yahoo Finance (730d)…');

  const candles1h = await fetchYahoo('AAPL', '1h', '730d');
  console.log(`  ${candles1h.length} velas 1h cargadas`);

  const candles4h = resampleTo4h(candles1h);
  console.log(`  ${candles4h.length} velas 4h (resampleadas)`);

  // Indicadores 4h
  const closes4h = candles4h.map((c) => c.c);
  const macd4h = calcMacd(closes4h);

  // Mapa ts → índice 4h para lookup rápido
  const idx4hByTs = new Map(candles4h.map((c, i) => [c.ts, i]));

  // Indicadores 1h
  const closes1h = candles1h.map((c) => c.c);
  const rsi1h = calcRsi(closes1h);
  const ci1h = calcCi(candles1h);
  const adx1h = calcAdx(candles1h);

  // Para cada vela 1h, buscar la vela 4h padre (slot que la contiene)
  function get4hMacd(tsMs) {
    const slot = Math.floor(tsMs / (4 * 3600 * 1000)) * (4 * 3600 * 1000);
    const idx = idx4hByTs.get(slot);
    return idx != null ? macd4h[idx] : null;
  }

  // Horizonte forward: 4 velas 1h = 1 vela 4h
  const HORIZON = 4;

  const records = {};

  for (let i = 50; i < candles1h.length - HORIZON; i++) {
    const rsi = rsi1h[i];
    const ci = ci1h[i];
    const adx = adx1h[i];
    const m4h = get4hMacd(candles1h[i].ts);

    if (rsi === null || ci === null || adx === null || !m4h) continue;

    const s2 = classifyS2(ci, adx);
    const rsiZone = classifyRsiZone(rsi);
    if (!s2 || !rsiZone) continue;

    const entry = candles1h[i].c;
    const exit  = candles1h[i + HORIZON].c;
    const ret = (exit - entry) / entry;

    // IC = pearson(macd_hist_continuo, raw_return)
    // Histograma MACD es continuo (+/-) → varianza real → IC matemáticamente válido
    // Si usáramos señal binaria (+1/-1) dentro de una key BULL o BEAR,
    // la varianza sería 0 y Pearson devolvería siempre 0.
    const macdHist = m4h.hist;
    const s1 = macdHist > 0 ? 'BULL' : 'BEAR';
    const aligned = (s1 === 'BULL' ? 1 : -1) * ret; // para win/loss stats

    const key = `${s1}+${s2}+${rsiZone}`;
    if (!records[key]) {
      records[key] = { macdHists: [], rawRets: [], wins: 0, losses: 0, sumWin: 0, sumLoss: 0 };
    }
    const r = records[key];
    r.macdHists.push(macdHist); // señal continua: mayor |hist| = mayor convicción
    r.rawRets.push(ret);
    if (aligned > 0) { r.wins++; r.sumWin += aligned; }
    else { r.losses++; r.sumLoss += Math.abs(aligned); }
  }

  // Calcular IC + ICIR (rolling windows de 20)
  const output = [];
  for (const [key, data] of Object.entries(records)) {
    const n = data.macdHists.length;
    if (n < 30) continue;

    const ic = pearson(data.macdHists, data.rawRets);

    const windowIcs = [];
    const step = 10, wSize = 20;
    for (let w = 0; w + wSize <= n; w += step) {
      windowIcs.push(pearson(data.macdHists.slice(w, w + wSize), data.rawRets.slice(w, w + wSize)));
    }
    const mean = windowIcs.reduce((s, v) => s + v, 0) / windowIcs.length;
    const std = Math.sqrt(windowIcs.reduce((s, v) => s + (v - mean) ** 2, 0) / windowIcs.length);
    const icir = std === 0 ? 0 : mean / std;

    const magWin  = data.wins   > 0 ? (data.sumWin  / data.wins   * 100) : 0;
    const magLoss = data.losses > 0 ? (data.sumLoss  / data.losses * 100) : 0;

    output.push({ key, n, ic, icir, magWin, magLoss });
  }

  output.sort((a, b) => Math.abs(b.ic) - Math.abs(a.ic));

  console.log('\n╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║   IC MATRIX — EUR/USD  |  Yahoo Finance 730d  |  Horizon 4h         ║');
  console.log('╠══════════════════════════════════════════════════════════════════════╣');
  console.log('║ Combinación                      N      IC     ICIR  magWin  magLoss ║');
  console.log('╠══════════════════════════════════════════════════════════════════════╣');
  for (const r of output) {
    const flag = Math.abs(r.ic) >= 0.30 ? ' ✅' : Math.abs(r.ic) >= 0.15 ? ' ⚠️ ' : '   ';
    console.log(
      `║ ${r.key.padEnd(32)} ${String(r.n).padStart(5)}` +
      `  ${r.ic.toFixed(4).padStart(8)}` +
      `  ${r.icir.toFixed(2).padStart(5)}` +
      `  ${r.magWin.toFixed(3).padStart(6)}%` +
      `  ${r.magLoss.toFixed(3).padStart(6)}%` +
      ` ${flag}║`
    );
  }
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log('\nIC ≥ 0.30 = señal fuerte ✅ | IC ≥ 0.15 = señal débil ⚠️ | IC < 0.10 = ruido');
  console.log('ICIR > 2.0 = señal estable histórica\n');
}

main().catch(console.error);
