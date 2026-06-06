'use strict';
/**
 * ic-matrix-feature-research.cjs
 *
 * Matriz de features raw por trade — investigación de confluencia entre indicadores.
 *
 * Filosofía: ningún valor por defecto. Si un cálculo no puede hacerse, el trade
 * se descarta con log explícito. Preferimos N más pequeño y datos limpios.
 *
 * Features capturadas por trade (SHORT — LONG es espejo):
 *   rsiPeak        : RSI en la vela M1 (pico antes de declinar)
 *   rsiDwellBars   : velas consecutivas con RSI ≥ umbral antes de declinar
 *   rsiSlope3      : pendiente RSI en últimas 3 velas antes del pico (velocidad subida)
 *   rsiSlope5      : pendiente RSI en últimas 5 velas antes del pico
 *   pullbackRsi    : profundidad del pullback en puntos RSI (M1 - M2)
 *   pullbackPct    : retroceso de precio desde extremo M1 al pullback (%)
 *   peakCount      : picos previos RSI ≥ 55 en últimas 20 velas 15m
 *   volRatioM1     : volumen vela M1 / media 20 velas anteriores
 *   volTrend       : media vol 5 velas / media vol 20 velas (¿vol expandiendo?)
 *   wickRatio      : mecha superior / rango total en vela M1 (rechazo SHORT)
 *   bodyBearish    : 1 si vela M1 cierra bajista (confirmación dirección SHORT)
 *   hInWindow      : hora dentro de la ventana 4h (0-3)
 *
 * Output:
 *   1. Bucket WR por cada feature individual
 *   2. Onion: combinaciones de los mejores 2-3 features
 *   3. Correlación de cada feature con el outcome (0/1)
 */

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL   = process.env.RESEARCH_SYMBOL || 'OPUSDT';
const ATR_MULT = 0.20;   // SL = extremo M1 + ATR_4h × mult
const MAX_BARS = 192;    // cap máximo de velas 15m para buscar resolución
const LEVERAGE = 5;
const M1_THRESHOLD_SHORT = 60; // RSI mínimo para que sea M1 SHORT
const M1_THRESHOLD_LONG  = 40; // RSI máximo para que sea M1 LONG
const PB_MIN_DROP = 5;   // pullback mínimo en puntos RSI para confirmar M2

// Período IS/OOS — cambiar para analizar secciones
const FROM_IS  = new Date('2022-01-01T00:00:00Z').getTime();
const TO_IS    = new Date('2024-05-31T23:59:59Z').getTime();
const FROM_OOS = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS   = Date.now();

// ─── HTTP helper ──────────────────────────────────────────────────────────────

function fetchKlines(interval, startTime, endTime, limit = 1500) {
  return new Promise((resolve, reject) => {
    const path =
      `/fapi/v1/klines?symbol=${SYMBOL}&interval=${interval}` +
      `&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;
    const req = https.request(
      { hostname: 'fapi.binance.com', path, method: 'GET' },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
              reject(new Error(`fetchKlines ${interval}: respuesta no es array — ${raw.slice(0, 200)}`));
            } else {
              resolve(parsed);
            }
          } catch (e) {
            reject(new Error(`fetchKlines ${interval}: JSON parse error — ${e.message}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function fetchAll(interval, from, to) {
  const LIMIT = 1500;
  const MS_PER_BAR = { '4h': 14400000, '1h': 3600000, '15m': 900000 };
  const step = MS_PER_BAR[interval];
  if (!step) throw new Error(`Intervalo desconocido: ${interval}`);
  const batches = [];
  let cursor = from;
  while (cursor < to) {
    const end = Math.min(cursor + step * LIMIT, to);
    batches.push(fetchKlines(interval, cursor, end, LIMIT));
    cursor = end + 1;
  }
  const results = await Promise.all(batches);
  const all = results.flat();
  // deduplicar por timestamp de apertura
  const seen = new Set();
  return all.filter((k) => {
    if (seen.has(k[0])) return false;
    seen.add(k[0]);
    return true;
  }).sort((a, b) => a[0] - b[0]);
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

function wilderRSI(closes, period = 14) {
  if (closes.length < period + 1) throw new Error(`wilderRSI: necesita >${period} valores, tiene ${closes.length}`);
  const gains = [], losses = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(d > 0 ? d : 0);
    losses.push(d < 0 ? -d : 0);
  }
  let ag = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let al = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const rsi = new Array(period).fill(null);
  rsi.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  for (let i = period; i < gains.length; i++) {
    ag = (ag * (period - 1) + gains[i]) / period;
    al = (al * (period - 1) + losses[i]) / period;
    rsi.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  }
  if (rsi.length !== closes.length) throw new Error(`wilderRSI: longitud inconsistente`);
  return rsi;
}

function atr14(bars) {
  if (bars.length < 15) throw new Error(`atr14: necesita ≥15 barras`);
  const trs = bars.map((b, i) => {
    if (i === 0) return b.h - b.l;
    const prev = bars[i - 1].c;
    return Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
  });
  const out = new Array(14).fill(null);
  let avg = trs.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  out.push(avg);
  for (let i = 14; i < trs.length; i++) {
    avg = (avg * 13 + trs[i]) / 14;
    out.push(avg);
  }
  return out;
}

function macdState(closes) {
  const ema = (arr, p) => {
    const k = 2 / (p + 1);
    let e = arr[0];
    return arr.map((v) => { e = v * k + e * (1 - k); return e; });
  };
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const macd = e12.map((v, i) => v - e26[i]);
  const sig  = ema(macd, 9);
  const hist = macd.map((v, i) => v - sig[i]);
  return hist.map((v, i) => {
    if (i === 0) return 'NEUTRAL';
    if (v > 0 && v > hist[i - 1]) return 'BULL';
    if (v < 0 && v < hist[i - 1]) return 'BEAR';
    return 'NEUTRAL';
  });
}

// ─── Feature extraction ───────────────────────────────────────────────────────

/**
 * Dada la vela M1 (índice m1i en bars15m y rsi15m), extrae el vector de features.
 * Devuelve null si algún dato requerido no está disponible — sin defaults silenciosos.
 */
function extractFeatures(bars15m, rsi15m, m1i, dir, reason) {
  const rsiPeak = rsi15m[m1i];
  if (rsiPeak === null || rsiPeak === undefined) {
    reason.push('rsiPeak null');
    return null;
  }

  // ── rsiDwellBars: cuántas velas consecutivas estuvo RSI en zona extrema ──
  const threshold = dir === 'SHORT' ? M1_THRESHOLD_SHORT : M1_THRESHOLD_LONG;
  let dwell = 1;
  for (let j = m1i - 1; j >= 0; j--) {
    const r = rsi15m[j];
    if (r === null) break;
    const inZone = dir === 'SHORT' ? r >= threshold : r <= threshold;
    if (inZone) dwell++;
    else break;
  }

  // ── rsiSlope3 / rsiSlope5: pendiente RSI llegando al pico ──
  if (m1i < 5) { reason.push('m1i < 5 — no hay historia suficiente para slope'); return null; }
  const r3 = rsi15m[m1i - 3];
  const r5 = rsi15m[m1i - 5];
  if (r3 === null || r5 === null) { reason.push('rsi anterior null'); return null; }
  const slope3 = (rsiPeak - r3) / 3;
  const slope5 = (rsiPeak - r5) / 5;

  // ── pullbackRsi y pullbackPct: buscar M2 post-M1 ──
  let pbI = -1, pbRsi = null;
  for (let j = m1i + 1; j < Math.min(m1i + 20, bars15m.length); j++) {
    const r = rsi15m[j];
    if (r === null) continue;
    if (dir === 'SHORT' && r <= rsiPeak - PB_MIN_DROP) { pbI = j; pbRsi = r; break; }
    if (dir === 'LONG'  && r >= rsiPeak + PB_MIN_DROP) { pbI = j; pbRsi = r; break; }
  }
  if (pbI < 0) { reason.push('sin pullback RSI'); return null; }
  const pullbackRsi = Math.abs(rsiPeak - pbRsi);
  const m1Price     = dir === 'SHORT' ? bars15m[m1i].h : bars15m[m1i].l;
  const pbPrice     = bars15m[pbI].c;
  if (m1Price === 0) { reason.push('m1Price = 0'); return null; }
  const pullbackPct = Math.abs(m1Price - pbPrice) / m1Price * 100;

  // ── peakCount: picos previos en zona extrema ──
  let peakCount = 0;
  const lookback = Math.min(20, m1i);
  for (let j = m1i - lookback; j < m1i - 1; j++) {
    const rCur  = rsi15m[j];
    const rNext = rsi15m[j + 1];
    if (rCur === null || rNext === null) continue;
    if (dir === 'SHORT' && rCur >= 55 && rNext < rCur) peakCount++;
    if (dir === 'LONG'  && rCur <= 45 && rNext > rCur) peakCount++;
  }

  // ── volRatioM1 / volTrend ──
  if (m1i < 20) { reason.push('m1i < 20 — no hay historia de volumen'); return null; }
  const volM1   = bars15m[m1i].v;
  if (volM1 === undefined) { reason.push('volumen undefined'); return null; }
  const vol20   = bars15m.slice(m1i - 20, m1i).map((b) => b.v);
  const avgVol20 = vol20.reduce((a, b) => a + b, 0) / 20;
  if (avgVol20 === 0) { reason.push('avgVol20 = 0'); return null; }
  const volRatioM1 = volM1 / avgVol20;
  const avgVol5    = vol20.slice(-5).reduce((a, b) => a + b, 0) / 5;
  const volTrend   = avgVol5 / avgVol20; // >1 = volumen expandiendo hacia el pico

  // ── wickRatio / bodyBearish ──
  const bar    = bars15m[m1i];
  const range  = bar.h - bar.l;
  if (range === 0) { reason.push('rango vela = 0'); return null; }
  const upperWick = bar.h - Math.max(bar.o, bar.c);
  const wickRatio = upperWick / range;
  const bodyBearish = bar.c < bar.o ? 1 : 0; // para SHORT: cierra bajista = confirmación

  return {
    rsiPeak, rsiDwellBars: dwell, slope3, slope5,
    pullbackRsi, pullbackPct,
    peakCount, volRatioM1, volTrend,
    wickRatio, bodyBearish,
    m1i,   // índice del pico M1 — necesario para SL correcto
    pbI, pbPrice,
  };
}

// ─── Simulación de trade ──────────────────────────────────────────────────────
// Entry = cierre de la vela M1 (idéntico a OOS validation).
// Pullback depth (RSI y precio) se mide como feature descriptiva — no cambia el entry.
// Esto garantiza que N de resolución sea similar al OOS y que los features sean comparables.

function simulateTrade(bars15m, features, dir, atrVal) {
  const { m1i } = features;
  const entryPrice = bars15m[m1i].c;                                // entry = M1 close
  const m1Extreme  = dir === 'SHORT' ? bars15m[m1i].h : bars15m[m1i].l;
  const slDist  = Math.abs(m1Extreme - entryPrice) + atrVal * ATR_MULT;
  if (slDist <= 0) return { result: 'SKIP', bars: 0 };              // vela flat, descartar
  const slPrice = dir === 'SHORT' ? entryPrice + slDist : entryPrice - slDist;
  const tpPrice = dir === 'SHORT' ? entryPrice - slDist : entryPrice + slDist;

  for (let j = m1i + 1; j < Math.min(m1i + MAX_BARS, bars15m.length); j++) {
    const b = bars15m[j];
    if (dir === 'SHORT') {
      if (b.h >= slPrice)  return { result: 'SL', bars: j - m1i };
      if (b.l <= tpPrice)  return { result: 'TP', bars: j - m1i };
    } else {
      if (b.l <= slPrice)  return { result: 'SL', bars: j - m1i };
      if (b.h >= tpPrice)  return { result: 'TP', bars: j - m1i };
    }
  }
  return { result: 'OPEN', bars: MAX_BARS };
}

// ─── Bucketing ────────────────────────────────────────────────────────────────

function bucket(value, edges) {
  // edges: array ascendente de límites superiores (último es Infinity)
  for (let i = 0; i < edges.length; i++) {
    if (value < edges[i]) return i;
  }
  return edges.length;
}

const BUCKETS = {
  rsiPeak:      { edges: [63, 67, 71, 75, Infinity], labels: ['60-62','63-66','67-70','71-74','75-79','≥80'] },
  rsiDwellBars: { edges: [2, 3, 5, Infinity],         labels: ['1','2','3-4','≥5'] },
  slope3:       { edges: [0, 2, 4, 7, Infinity],      labels: ['≤0','0-2','2-4','4-7','≥7'] },
  slope5:       { edges: [0, 1.5, 3, 5, Infinity],    labels: ['≤0','0-1.5','1.5-3','3-5','≥5'] },
  pullbackRsi:  { edges: [6, 9, 13, Infinity],         labels: ['<6','6-8','9-12','≥13'] },
  pullbackPct:  { edges: [0.3, 0.6, 1.0, 1.5, Infinity], labels: ['<0.3%','0.3-0.6%','0.6-1%','1-1.5%','≥1.5%'] },
  peakCount:    { edges: [1, 2, 3, Infinity],          labels: ['0','1','2','≥3'] },
  volRatioM1:   { edges: [0.6, 0.9, 1.3, 1.8, Infinity], labels: ['<0.6','0.6-0.9','0.9-1.3','1.3-1.8','≥1.8'] },
  volTrend:     { edges: [0.7, 0.9, 1.1, Infinity],   labels: ['<0.7','0.7-0.9','0.9-1.1','≥1.1'] },
  wickRatio:    { edges: [0.2, 0.35, 0.5, 0.65, Infinity], labels: ['<0.2','0.2-0.35','0.35-0.5','0.5-0.65','≥0.65'] },
  bodyBearish:  { edges: [1, Infinity],                labels: ['alcista','bajista'] },
};

function analyzeBuckets(trades, featureName, def) {
  const { edges, labels } = def;
  const bins = labels.map((l) => ({ label: l, wins: 0, total: 0, sumBars: 0 }));

  for (const t of trades) {
    const v = t.features[featureName];
    if (v === null || v === undefined) continue;
    const b = bucket(v, edges);
    if (b >= bins.length) continue;
    bins[b].total++;
    if (t.result === 'TP') bins[b].wins++;
    bins[b].sumBars += t.bars;
  }

  return bins.map((b) => ({
    label: b.label,
    n: b.total,
    wr: b.total > 0 ? (b.wins / b.total * 100).toFixed(1) : '—',
    avgBars: b.total > 0 ? (b.sumBars / b.total).toFixed(0) : '—',
  }));
}

// ─── Onion: combinación de 2 features ────────────────────────────────────────

function onionTwo(trades, f1, b1label, f2name, def2) {
  const subset = trades.filter((t) => {
    const label = getBucketLabel(t.features[f1.name], BUCKETS[f1.name]);
    return label === b1label;
  });
  if (subset.length < 10) return null;
  return analyzeBuckets(subset, f2name, def2);
}

function getBucketLabel(value, def) {
  if (value === null || value === undefined) return null;
  const { edges, labels } = def;
  return labels[bucket(value, edges)] || null;
}

// ─── Correlación point-biserial simplificada ─────────────────────────────────

function correlation(trades, featureName) {
  const pairs = trades
    .filter((t) => t.result !== 'OPEN' && t.features[featureName] !== null && t.features[featureName] !== undefined)
    .map((t) => ({ x: t.features[featureName], y: t.result === 'TP' ? 1 : 0 }));
  if (pairs.length < 10) return null;
  const n = pairs.length;
  const meanX = pairs.reduce((s, p) => s + p.x, 0) / n;
  const meanY = pairs.reduce((s, p) => s + p.y, 0) / n;
  const cov  = pairs.reduce((s, p) => s + (p.x - meanX) * (p.y - meanY), 0) / n;
  const stdX = Math.sqrt(pairs.reduce((s, p) => s + (p.x - meanX) ** 2, 0) / n);
  const stdY = Math.sqrt(pairs.reduce((s, p) => s + (p.y - meanY) ** 2, 0) / n);
  if (stdX === 0 || stdY === 0) return 0;
  return (cov / (stdX * stdY)).toFixed(3);
}

// ─── Print helpers ────────────────────────────────────────────────────────────

function printBucketTable(featureName, rows) {
  const useful = rows.filter((r) => r.n >= 5);
  if (useful.length === 0) { console.log('  (sin datos suficientes)'); return; }
  const maxWR = Math.max(...useful.map((r) => parseFloat(r.wr) || 0));
  for (const r of rows) {
    const bar  = r.n >= 5 ? '█'.repeat(Math.round((parseFloat(r.wr) || 0) / 5)) : '';
    const star = r.n >= 5 && parseFloat(r.wr) === maxWR ? ' ◄ MAX' : '';
    const dim  = r.n < 5 ? '  (n<5)' : '';
    console.log(`  ${r.label.padEnd(14)} N=${String(r.n).padStart(4)}  WR=${String(r.wr).padStart(5)}%  bars≈${String(r.avgBars).padStart(3)}  ${bar}${star}${dim}`);
  }
}

function sep(char = '─', n = 76) { return char.repeat(n); }

// ─── Main ─────────────────────────────────────────────────────────────────────

async function processBlock(label, from, to, bars4h, rsi4h, atr4hArr, s1_4h, bars1h, s1_1h, bars15m, rsi15m) {
  console.log(`\n  ${label}`);
  console.log('  ' + sep());

  const skipped = { noS1: 0, noRsi: 0, h3: 0, noFreshGate: 0, noM1: 0, noFeature: 0 };
  const trades = [];

  for (let i = 30; i < bars4h.length; i++) {
    const bar4h = bars4h[i];
    if (bar4h.ts < from || bar4h.ts > to) continue;

    const s1 = s1_4h[i];
    if (s1 === 'NEUTRAL') { skipped.noS1++; continue; }
    const dir = s1 === 'BEAR' ? 'SHORT' : 'LONG';

    const rsi4 = rsi4h[i];
    if (rsi4 === null) { skipped.noRsi++; continue; }
    if (dir === 'SHORT' && rsi4 < 65) { skipped.noRsi++; continue; }
    if (dir === 'LONG'  && rsi4 > 35) { skipped.noRsi++; continue; }

    // H3 veto
    const floor4h = Math.floor(bar4h.ts / 14400000) * 14400000;
    const hInWin  = Math.floor((bar4h.ts - floor4h) / 3600000);
    if (hInWin === 3) { skipped.h3++; continue; }

    // Fresh Gate
    const h1i = bars1h.findIndex((b) => b.ts >= bar4h.ts);
    if (h1i < 2) { skipped.noFreshGate++; continue; }
    if (!(s1_1h[h1i] === s1 && s1_1h[h1i - 1] === s1)) { skipped.noFreshGate++; continue; }

    const atrVal = atr4hArr[i];
    if (atrVal === null) continue;

    // Buscar M1 en 15m (máx 8h = 32 velas)
    const m15start = bars15m.findIndex((b) => b.ts >= bar4h.ts);
    if (m15start < 0 || m15start < 20) { skipped.noM1++; continue; }

    let m1i = -1;
    for (let j = m15start; j < Math.min(m15start + 32, bars15m.length - 1); j++) {
      const r     = rsi15m[j];
      const rNext = rsi15m[j + 1];
      if (r === null || rNext === null) continue;
      if (dir === 'SHORT' && r >= M1_THRESHOLD_SHORT && rNext < r) { m1i = j; break; }
      if (dir === 'LONG'  && r <= M1_THRESHOLD_LONG  && rNext > r) { m1i = j; break; }
    }
    if (m1i < 0) { skipped.noM1++; continue; }

    const reason = [];
    const feat = extractFeatures(bars15m, rsi15m, m1i, dir, reason);
    if (!feat) { skipped.noFeature++; continue; }

    const sim = simulateTrade(bars15m, { ...feat, pbI: feat.pbI }, dir, atrVal);
    if (sim.result === 'OPEN') continue; // sin resolución — no contamina estadísticas

    trades.push({
      ts: bar4h.ts, dir, hInWindow: hInWin,
      features: {
        rsiPeak:      feat.rsiPeak,
        rsiDwellBars: feat.rsiDwellBars,
        slope3:       feat.slope3,
        slope5:       feat.slope5,
        pullbackRsi:  feat.pullbackRsi,
        pullbackPct:  feat.pullbackPct,
        peakCount:    feat.peakCount,
        volRatioM1:   feat.volRatioM1,
        volTrend:     feat.volTrend,
        wickRatio:    feat.wickRatio,
        bodyBearish:  feat.bodyBearish,
      },
      result: sim.result,
      bars: sim.bars,
    });
  }

  const wins   = trades.filter((t) => t.result === 'TP').length;
  const total  = trades.length;
  const wr     = total > 0 ? (wins / total * 100).toFixed(1) : '—';
  const pnl    = total > 0 ? ((wins * 1.5 - (total - wins)) * LEVERAGE).toFixed(1) : '—';

  console.log(`  Trades resueltos: ${total}  WR base: ${wr}%  PnL acum ${LEVERAGE}x: ${pnl}%`);
  console.log(`  Descartados — noS1: ${skipped.noS1}  noRsi: ${skipped.noRsi}  h3: ${skipped.h3}  noFG: ${skipped.noFreshGate}  noM1: ${skipped.noM1}  noFeat: ${skipped.noFeature}`);

  if (total < 20) {
    console.log('  ADVERTENCIA: muestra < 20 trades — resultados no concluyentes');
    return trades;
  }

  // ── Feature analysis ──
  console.log('\n  ' + sep('═'));
  console.log('  ANÁLISIS POR FEATURE (WR por bucket)');
  console.log('  ' + sep('═'));

  const featureKeys = Object.keys(BUCKETS);
  const correlations = [];

  for (const fname of featureKeys) {
    const corr = correlation(trades, fname);
    correlations.push({ fname, corr: corr !== null ? parseFloat(corr) : 0 });
    const rows = analyzeBuckets(trades, fname, BUCKETS[fname]);
    console.log(`\n  ── ${fname}  (corr con TP: ${corr !== null ? corr : 'n/a'}) ──`);
    printBucketTable(fname, rows);
  }

  // ── Ranking por correlación ──
  correlations.sort((a, b) => Math.abs(b.corr) - Math.abs(a.corr));
  console.log('\n  ' + sep('─'));
  console.log('  RANKING DE CORRELACIÓN (feature → outcome TP/SL)');
  console.log('  ' + sep('─'));
  for (const { fname, corr } of correlations) {
    const bar = '█'.repeat(Math.round(Math.abs(corr) * 20));
    const sign = corr > 0 ? '+' : '';
    console.log(`  ${fname.padEnd(16)} ${sign}${corr.toFixed(3)}  ${bar}`);
  }

  // ── Onion: top 2 features combinadas ──
  const top2 = correlations.slice(0, 2);
  if (top2.length === 2) {
    const [f1, f2] = top2;
    console.log('\n  ' + sep('─'));
    console.log(`  ONION — ${f1.fname} × ${f2.fname} (mejores 2 por correlación)`);
    console.log('  ' + sep('─'));
    const def1  = BUCKETS[f1.fname];
    const rows1 = analyzeBuckets(trades, f1.fname, def1);
    // Para el bucket con más WR de f1, desglosar por f2
    const best1 = rows1.filter((r) => r.n >= 10).sort((a, b) => parseFloat(b.wr) - parseFloat(a.wr))[0];
    if (best1) {
      console.log(`  Mejor bucket de ${f1.fname}: "${best1.label}" (N=${best1.n}, WR=${best1.wr}%)`);
      console.log(`  → dentro de ese bucket, desglose por ${f2.fname}:`);
      const subRows = onionTwo(trades, { name: f1.fname }, best1.label, f2.fname, BUCKETS[f2.fname]);
      if (subRows) printBucketTable(f2.fname, subRows);
      else console.log('  (n insuficiente para sub-análisis)');
    }
  }

  // ── Onion: top 3 features ──
  if (correlations.length >= 3) {
    const [f1, f2, f3] = correlations.slice(0, 3);
    console.log('\n  ' + sep('─'));
    console.log(`  ONION — ${f1.fname} + ${f2.fname} + ${f3.fname} (top 3)`);
    console.log('  ' + sep('─'));
    // Combinación: tomar señales en bucket alto de f1 Y f2, desglosar por f3
    const def1 = BUCKETS[f1.fname];
    const def2 = BUCKETS[f2.fname];
    const def3 = BUCKETS[f3.fname];
    const rows1 = analyzeBuckets(trades, f1.fname, def1);
    const rows2 = analyzeBuckets(trades, f2.fname, def2);
    const best1Label = rows1.filter((r) => r.n >= 10).sort((a, b) => parseFloat(b.wr) - parseFloat(a.wr))[0]?.label;
    const best2Label = rows2.filter((r) => r.n >= 10).sort((a, b) => parseFloat(b.wr) - parseFloat(a.wr))[0]?.label;

    if (best1Label && best2Label) {
      const subset = trades.filter((t) => {
        return getBucketLabel(t.features[f1.fname], def1) === best1Label &&
               getBucketLabel(t.features[f2.fname], def2) === best2Label;
      });
      const w3 = subset.filter((t) => t.result === 'TP').length;
      const n3 = subset.length;
      console.log(`  ${f1.fname}="${best1Label}" ∩ ${f2.fname}="${best2Label}" → N=${n3}  WR=${n3 > 0 ? (w3/n3*100).toFixed(1) : '—'}%`);
      if (n3 >= 10) {
        const sub3 = analyzeBuckets(subset, f3.fname, def3);
        console.log(`  → desglose por ${f3.fname}:`);
        printBucketTable(f3.fname, sub3);
      }
    }
  }

  return trades;
}

async function main() {
  const CTX = FROM_IS - 60 * 86400000; // 60 días de contexto para indicadores

  console.log('\n' + sep('═'));
  console.log(` IC MATRIX — FEATURE RESEARCH`);
  console.log(` Símbolo: ${SYMBOL}  |  ATR×${ATR_MULT}  |  M1 threshold SHORT≥${M1_THRESHOLD_SHORT} LONG≤${M1_THRESHOLD_LONG}`);
  console.log(` IS: ${new Date(FROM_IS).toISOString().slice(0,10)} → ${new Date(TO_IS).toISOString().slice(0,10)}`);
  console.log(` OOS: ${new Date(FROM_OOS).toISOString().slice(0,10)} → hoy`);
  console.log(sep('═'));

  process.stdout.write('  Fetching 4h...');
  const raw4h = await fetchAll('4h', CTX, TO_OOS);
  console.log(` ${raw4h.length}`);

  process.stdout.write('  Fetching 1h...');
  const raw1h = await fetchAll('1h', CTX, TO_OOS);
  console.log(` ${raw1h.length}`);

  process.stdout.write('  Fetching 15m...');
  const raw15m = await fetchAll('15m', FROM_IS - 8 * 3600000, TO_OOS);
  console.log(` ${raw15m.length}`);

  // Parsear
  const bars4h  = raw4h.map((k) => ({ ts: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  const bars1h  = raw1h.map((k) => ({ ts: k[0], c: +k[4] }));
  const bars15m = raw15m.map((k) => ({ ts: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));

  // Indicadores
  const closes4h = bars4h.map((b) => b.c);
  const rsi4h    = wilderRSI(closes4h);
  const atr4hArr = atr14(bars4h);
  const s1_4h    = macdState(closes4h);
  const s1_1h    = macdState(bars1h.map((b) => b.c));
  const rsi15m   = wilderRSI(bars15m.map((b) => b.c));

  console.log('\n' + sep('═'));
  console.log(' IN-SAMPLE  (2022-01 → 2024-05)');
  console.log(sep('═'));
  await processBlock('IS', FROM_IS, TO_IS, bars4h, rsi4h, atr4hArr, s1_4h, bars1h, s1_1h, bars15m, rsi15m);

  console.log('\n' + sep('═'));
  console.log(' OUT-OF-SAMPLE  (2024-06 → hoy)');
  console.log(sep('═'));
  await processBlock('OOS', FROM_OOS, TO_OOS, bars4h, rsi4h, atr4hArr, s1_4h, bars1h, s1_1h, bars15m, rsi15m);

  console.log('\n' + sep('═') + '\n');
}

main().catch((err) => {
  console.error('\n[ERROR FATAL]', err.message);
  process.exit(1);
});
