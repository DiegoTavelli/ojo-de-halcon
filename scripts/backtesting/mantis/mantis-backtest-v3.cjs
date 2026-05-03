'use strict';
/**
 * mantis-backtest-v3.cjs — Backtest Mantis v3 con capas 0→2 en 1m
 *
 * ARQUITECTURA:
 *   Capa 0 — Contexto 15m: activa modo WATCH cuando score v2 ≥ 5 o pump >30% en 4h
 *   Capa 1 — Distribución 1m: ventana 8 velas — lower_highs, vol_balance, weak_greens, tight_range
 *            ≥2 condiciones → DISTRIBUCIÓN DETECTADA
 *   Capa 2 — Trigger 1m:
 *            Patrón A: quiebre del low de 8 velas + vol ≥ 1.2× avg
 *            Patrón B: sube al dynamic_high (max 4v), cierra >0.5% abajo, vol < avg (wick rechazo)
 *            Patrón C: vela roja con cuerpo >60% del rango + vol ≥ 1.3× avg
 *            Score confirmatorio: +1 martillo invertido (3v), +1 MACD 1m negativo, +1 funding >0.05%
 *            ENTRY_SIGNAL: patrón A/B/C + score_conf ≥ 1
 *            ALERT:        patrón A/B/C + score_conf = 0 → Claude evalúa
 *
 * A diferencia de v2, NO requiere pump_high declarado.
 * El dynamic_high es el rolling max de las últimas 4 velas 1m.
 * El SL sugerido sería dynamic_high × 1.025.
 *
 * Uso:
 *   node mantis-backtest-v3.cjs --symbol=LABUSDT
 *   node mantis-backtest-v3.cjs --symbol=LABUSDT --start=2026-04-27 --end=2026-05-02
 *   node mantis-backtest-v3.cjs --symbol=LABUSDT --start=2026-04-27 --end=2026-05-02 --csv=mantis-LABUSDT-v3-backtest.csv
 *   node mantis-backtest-v3.cjs --symbol=LABUSDT --local-1m=D:/ruta/mantis-LABUSDT-1m-candles.csv
 *
 * Flags:
 *   --symbol=           Par a analizar (requerido)
 *   --start=            Fecha inicio YYYY-MM-DD (default: 7 días atrás)
 *   --end=              Fecha fin YYYY-MM-DD (default: hoy)
 *   --local-1m=         Ruta a CSV local de velas 1m (evita fetch, más rápido)
 *   --local-15m=        Ruta a CSV local de velas 15m
 *   --capa1-min=        Condiciones mínimas para activar Capa 1 (default: 2)
 *   --capa2-conf=       Score confirmatorio mínimo para ENTRY vs ALERT (default: 1)
 *   --window=           Ventana de velas 1m para Capa 1 (default: 8)
 *   --tight-range-pct=  % máximo de rango para tight_range (default: 1.5)
 *   --outcome-window=   Velas 1m post-entrada para análisis de outcome (default: 120 = 2h)
 *   --csv=              Ruta CSV de salida (opcional)
 *   --verbose           Mostrar cada vela evaluada por Capa 1/2
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

// ─── CLI ──────────────────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL          = argv.symbol;
const CAPA1_MIN       = parseInt(argv['capa1-min']       || 2);
const CAPA2_CONF      = parseInt(argv['capa2-conf']      || 1);
const WINDOW          = parseInt(argv['window']          || 8);
const TIGHT_RANGE_PCT = parseFloat(argv['tight-range-pct'] || 1.5);
const OUTCOME_WINDOW  = parseInt(argv['outcome-window']  || 120); // 2h en 1m
const C0_MIN_FUNDING  = argv['c0-min-funding'] !== undefined ? parseFloat(argv['c0-min-funding']) : null; // e.g. 0.13
const C0_MIN_PUMP_4H  = parseFloat(argv['c0-min-pump-4h'] || 30); // default 30%
const CSV_PATH        = argv.csv;
const VERBOSE         = 'verbose' in argv;
const LOCAL_1M        = argv['local-1m'];
const LOCAL_15M       = argv['local-15m'];

const endTime   = argv.end   ? new Date(argv.end   + 'T23:59:59Z') : new Date();
const startTime = argv.start ? new Date(argv.start + 'T00:00:00Z') : new Date(endTime.getTime() - 7 * 86400_000);

if (!SYMBOL) {
  console.error('Uso: node mantis-backtest-v3.cjs --symbol=X [--start=YYYY-MM-DD] [--end=YYYY-MM-DD]');
  process.exit(1);
}

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get({ hostname: 'fapi.binance.com', path: urlPath }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => {
        try { resolve(JSON.parse(d)); }
        catch (e) { reject(new Error(`Parse error: ${d.slice(0, 120)}`)); }
      });
    }).on('error', reject);
  });
}

async function fetchAllKlines(interval, startMs, endMs) {
  const all = [];
  let cur = startMs;
  while (true) {
    const url = `/fapi/v1/klines?symbol=${SYMBOL}&interval=${interval}&limit=1500&startTime=${cur}&endTime=${endMs}`;
    const batch = await fetchJSON(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    process.stdout.write('.');
    if (batch.length < 1500) break;
    cur = batch.at(-1)[0] + 1;
    await new Promise(r => setTimeout(r, 250));
  }
  return all;
}

async function fetchFunding(startMs, endMs) {
  try {
    return await fetchJSON(`/fapi/v1/fundingRate?symbol=${SYMBOL}&startTime=${startMs}&endTime=${endMs}&limit=1000`);
  } catch { return []; }
}

// ─── Cargar CSV local (formato: ts,o,h,l,c,v,...) ────────────────────────────
function loadLocalCSV(filepath) {
  const lines = fs.readFileSync(filepath, 'utf8').trim().split('\n');
  // primera linea es header
  return lines.slice(1).map(l => {
    const cols = l.split(',');
    return [parseInt(cols[0]), cols[1], cols[2], cols[3], cols[4], cols[5]];
  });
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// MACD 1m — retorna histograma (positivo/negativo)
function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
  if (closes.length < slow + signal) return null;
  const ema = (arr, n) => {
    const k = 2 / (n + 1);
    let e = arr.slice(0, n).reduce((s, v) => s + v, 0) / n;
    for (let i = n; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
    return e;
  };
  // calcular serie de MACD
  const macdSeries = [];
  for (let i = slow - 1; i < closes.length; i++) {
    const slice = closes.slice(0, i + 1);
    macdSeries.push(ema(slice, fast) - ema(slice, slow));
  }
  if (macdSeries.length < signal) return null;
  const signalEma = ema(macdSeries.slice(-signal - 5), signal);
  return macdSeries.at(-1) - signalEma; // histograma
}

// ─── Capa 0 — Contexto 15m ────────────────────────────────────────────────────
// Retorna true si hay señal de WATCH:
//   a) pump >30% en últimas 4h (16 velas 15m), ó
//   b) el precio está >20% sobre el precio de hace 4h (heurística sin pump_high)
function capa0Watch(candles15m_window, currentPrice, funding) {
  if (!candles15m_window || candles15m_window.length < 16) return { watch: false, reason: 'insufficient_15m' };
  const price4hAgo = parseFloat(candles15m_window.at(-17)?.c || candles15m_window[0].c);
  const pumpPct    = (currentPrice - price4hAgo) / price4hAgo * 100;
  // fallback: rolling pump desde el mínimo de las últimas 48 candles 15m
  const lows     = candles15m_window.map(k => parseFloat(k[3]));
  const minLow   = Math.min(...lows);
  const totalPump = (currentPrice - minLow) / minLow * 100;
  const pumpOk   = pumpPct >= C0_MIN_PUMP_4H || totalPump >= 50;
  if (!pumpOk) return { watch: false, reason: `pump_4h=${pumpPct.toFixed(1)}%_total=${totalPump.toFixed(1)}%` };
  // Filtro funding mínimo (si está configurado)
  if (C0_MIN_FUNDING !== null && (funding === null || funding < C0_MIN_FUNDING)) {
    return { watch: false, reason: `pump_ok_pero_funding=${funding !== null ? funding.toFixed(4) : 'null'}%_<${C0_MIN_FUNDING}%` };
  }
  if (pumpPct >= C0_MIN_PUMP_4H) return { watch: true, reason: `pump_4h=+${pumpPct.toFixed(1)}%` };
  return { watch: true, reason: `pump_desde_min=+${totalPump.toFixed(1)}%` };
}

// ─── Capa 1 — Distribución 1m ────────────────────────────────────────────────
// Ventana: últimas WINDOW velas 1m
// Retorna { detected: bool, conditions: {}, count: number }
function capa1Distribution(window1m) {
  if (window1m.length < WINDOW) return { detected: false, conditions: {}, count: 0 };

  const w = window1m.slice(-WINDOW);
  const highs  = w.map(k => parseFloat(k[2]));
  const lows   = w.map(k => parseFloat(k[3]));
  const opens  = w.map(k => parseFloat(k[1]));
  const closes = w.map(k => parseFloat(k[4]));
  const vols   = w.map(k => parseFloat(k[5]));
  const price  = closes.at(-1);

  // ① lower_highs: 3 highs descendentes en las últimas 5 velas
  let lhCount = 0;
  for (let i = highs.length - 1; i >= highs.length - 4 && i > 0; i--) {
    if (highs[i] < highs[i - 1]) lhCount++;
  }
  const lower_highs = lhCount >= 3;

  // ② vol_balance: vol promedio velas rojas > vol promedio velas verdes
  const redVols   = w.filter((_, j) => closes[j] < opens[j]).map((_, j, a) => {
    const orig = w.filter((_, k) => closes[k] < opens[k]);
    return parseFloat(orig[j][5]);
  });
  const greenVols = w.filter((_, j) => closes[j] >= opens[j]).map((_, j, a) => {
    const orig = w.filter((_, k) => closes[k] >= opens[k]);
    return parseFloat(orig[j][5]);
  });
  const avgRed   = redVols.length   ? redVols.reduce((s, v) => s + v, 0)   / redVols.length   : 0;
  const avgGreen = greenVols.length ? greenVols.reduce((s, v) => s + v, 0) / greenVols.length : 1;
  const vol_balance = avgRed > avgGreen;

  // ③ weak_greens: velas verdes cierran bajo su midpoint
  const greenCandles = w.filter((_, j) => closes[j] >= opens[j]);
  let weakCount = 0;
  greenCandles.forEach(k => {
    const h = parseFloat(k[2]), l = parseFloat(k[3]), c = parseFloat(k[4]);
    const mid = (h + l) / 2;
    if (c < mid) weakCount++;
  });
  const weak_greens = greenCandles.length > 0 && weakCount >= Math.ceil(greenCandles.length / 2);

  // ④ tight_range: rango total < TIGHT_RANGE_PCT% del precio
  const rangeHigh = Math.max(...highs);
  const rangeLow  = Math.min(...lows);
  const rangePct  = (rangeHigh - rangeLow) / price * 100;
  const tight_range = rangePct < TIGHT_RANGE_PCT;

  const conditions = { lower_highs, vol_balance, weak_greens, tight_range };
  const count = Object.values(conditions).filter(Boolean).length;
  return { detected: count >= CAPA1_MIN, conditions, count, rangePct: rangePct.toFixed(2) };
}

// ─── Capa 2 — Trigger 1m ─────────────────────────────────────────────────────
// Retorna { pattern: 'A'|'B'|'C'|null, score_conf: number, detail: {} }
function capa2Trigger(window1m, funding) {
  if (window1m.length < WINDOW + 4) return { pattern: null, score_conf: 0, detail: {} };

  const w      = window1m.slice(-WINDOW);
  const last4  = window1m.slice(-4);
  const last3  = window1m.slice(-3);
  const cur    = window1m.at(-1);

  const highs  = w.map(k => parseFloat(k[2]));
  const lows   = w.map(k => parseFloat(k[3]));
  const vols   = w.map(k => parseFloat(k[5]));
  const opens  = w.map(k => parseFloat(k[1]));
  const closes = w.map(k => parseFloat(k[4]));

  const curOpen  = parseFloat(cur[1]);
  const curHigh  = parseFloat(cur[2]);
  const curLow   = parseFloat(cur[3]);
  const curClose = parseFloat(cur[4]);
  const curVol   = parseFloat(cur[5]);
  const avgVol   = vols.slice(0, -1).reduce((s, v) => s + v, 0) / (vols.length - 1);

  // dynamic_high: max de las últimas 4 velas 1m
  const dynamicHigh = Math.max(...last4.map(k => parseFloat(k[2])));
  // low de la ventana (breakeven Patrón A)
  const windowLow   = Math.min(...lows.slice(0, -1)); // excluir vela actual

  let pattern = null;
  const detail = { dynamicHigh: dynamicHigh.toFixed(6), windowLow: windowLow.toFixed(6), avgVol: avgVol.toFixed(0), curVol };

  // Patrón A: precio rompe el low de las 8 velas (quiebre) + vol ≥ 1.2×
  if (curClose < windowLow && curVol >= avgVol * 1.2) {
    pattern = 'A';
    detail.a_breakdown = `close=${curClose.toFixed(6)} < low=${windowLow.toFixed(6)}`;
    detail.a_vol = `${curVol.toFixed(0)} ≥ ${(avgVol * 1.2).toFixed(0)}`;
  }

  // Patrón B: wick de rechazo en el dynamic_high
  // Precio toca dynamicHigh en el high, cierra >0.5% abajo, vol < avg (wick, no cuerpo de compra)
  if (!pattern) {
    const touchedHigh = curHigh >= dynamicHigh * 0.999;
    const closedBelow = (curHigh - curClose) / curHigh > 0.005;
    const lowVol      = curVol < avgVol;
    if (touchedHigh && closedBelow && lowVol) {
      pattern = 'B';
      detail.b_touch  = `high=${curHigh.toFixed(6)} vs dynHigh=${dynamicHigh.toFixed(6)}`;
      detail.b_close  = `wick_pct=${((curHigh - curClose) / curHigh * 100).toFixed(2)}%`;
      detail.b_vol    = `${curVol.toFixed(0)} < avg=${avgVol.toFixed(0)}`;
    }
  }

  // Patrón C: vela roja fuerte (cuerpo >60% rango) + vol ≥ 1.3×
  if (!pattern) {
    const isRed   = curClose < curOpen;
    const range   = curHigh - curLow;
    const body    = Math.abs(curClose - curOpen);
    const bodyPct = range > 0 ? body / range : 0;
    if (isRed && bodyPct > 0.6 && curVol >= avgVol * 1.3) {
      pattern = 'C';
      detail.c_body = `body=${(bodyPct * 100).toFixed(1)}% rango`;
      detail.c_vol  = `${curVol.toFixed(0)} ≥ ${(avgVol * 1.3).toFixed(0)}`;
    }
  }

  if (!pattern) return { pattern: null, score_conf: 0, detail };

  // Score confirmatorio
  let score_conf = 0;
  const conf_detail = {};

  // +1 martillo invertido en las últimas 3 velas
  let hasMartillo = false;
  for (const k of last3) {
    const h = parseFloat(k[2]), l = parseFloat(k[3]);
    const o = parseFloat(k[1]), c = parseFloat(k[4]);
    const range = h - l;
    if (range === 0) continue;
    const body      = Math.abs(c - o);
    const upperWick = h - Math.max(o, c);
    const lowerWick = Math.min(o, c) - l;
    if (body <= range * 0.30 && upperWick >= body * 2 && lowerWick <= body * 0.30) {
      hasMartillo = true;
    }
  }
  if (hasMartillo) { score_conf += 1; conf_detail.martillo = true; }
  else conf_detail.martillo = false;

  // +1 MACD 1m histograma negativo
  const allCloses = window1m.map(k => parseFloat(k[4]));
  const macdHist  = calcMACD(allCloses);
  if (macdHist !== null && macdHist < 0) { score_conf += 1; conf_detail.macd_neg = true; conf_detail.macd_val = macdHist.toFixed(6); }
  else { conf_detail.macd_neg = false; conf_detail.macd_val = macdHist?.toFixed(6) ?? 'N/A'; }

  // +1 funding > 0.05%
  if (funding !== null && funding > 0.05) { score_conf += 1; conf_detail.funding_hi = true; }
  else conf_detail.funding_hi = false;

  return { pattern, score_conf, detail: { ...detail, ...conf_detail } };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function dt(ts) { return new Date(ts).toISOString().slice(0, 16).replace('T', ' '); }

function fundingAt(fundingHistory, ts) {
  if (!fundingHistory.length) return null;
  const last = fundingHistory.findLast(f => parseInt(f.fundingTime) <= ts);
  return last ? parseFloat(last.fundingRate) * 100 : null;
}

function viewBefore15m(arr, ts, count) {
  const idx = arr.findLastIndex(k => k[0] < ts);
  if (idx < 0) return [];
  return arr.slice(Math.max(0, idx - count + 1), idx + 1).map(k => ({
    o: k[1], h: k[2], l: k[3], c: k[4], v: k[5]
  }));
}

// ─── Outcome: cuánto bajó el precio en las siguientes N velas 1m ─────────────
function calcOutcome(klines1m, entryIdx, entryPrice) {
  const future = klines1m.slice(entryIdx + 1, entryIdx + 1 + OUTCOME_WINDOW);
  if (!future.length) return { maxDown: null, maxUp: null, endPnl: null, duration: 0 };
  const lows   = future.map(k => parseFloat(k[3]));
  const highs  = future.map(k => parseFloat(k[2]));
  const minLow = Math.min(...lows);
  const maxHi  = Math.max(...highs);
  const endPri = parseFloat(future.at(-1)[4]);
  return {
    maxDown:  ((entryPrice - minLow)  / entryPrice * 100).toFixed(2),  // ganancia SHORT si bajó
    maxUp:    ((maxHi  - entryPrice)  / entryPrice * 100).toFixed(2),  // pérdida SHORT si subió
    endPnl:   ((entryPrice - endPri)  / entryPrice * 100).toFixed(2),  // PnL al cierre ventana
    duration: future.length,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🦗 Mantis Backtest v3 — ${SYMBOL}`);
  console.log(`   Período: ${startTime.toISOString().slice(0, 10)} → ${endTime.toISOString().slice(0, 10)}`);
  console.log(`   Capa1: ≥${CAPA1_MIN}/4 condiciones  |  Capa2: score_conf≥${CAPA2_CONF} → ENTRY`);
  console.log(`   Ventana 1m: ${WINDOW} velas  |  tight_range: <${TIGHT_RANGE_PCT}%  |  outcome: ${OUTCOME_WINDOW} velas (${(OUTCOME_WINDOW/60).toFixed(1)}h)\n`);

  const warmupMs  = 2 * 24 * 60 * 60_000;
  const fetchFrom = startTime.getTime() - warmupMs;

  // ── Carga de klines 1m ──────────────────────────────────────────────────────
  let klines1m;
  if (LOCAL_1M) {
    process.stdout.write(`↑ Leyendo 1m desde ${path.basename(LOCAL_1M)}... `);
    klines1m = loadLocalCSV(LOCAL_1M);
    console.log(`${klines1m.length} velas`);
  } else {
    process.stdout.write('↓ klines 1m (puede tardar) ');
    klines1m = await fetchAllKlines('1m', fetchFrom, endTime.getTime());
    console.log(` ${klines1m.length} velas`);
  }

  // ── Carga de klines 15m ─────────────────────────────────────────────────────
  let klines15m;
  if (LOCAL_15M) {
    process.stdout.write(`↑ Leyendo 15m desde ${path.basename(LOCAL_15M)}... `);
    klines15m = loadLocalCSV(LOCAL_15M);
    console.log(`${klines15m.length} velas`);
  } else {
    process.stdout.write('↓ klines 15m ');
    klines15m = await fetchAllKlines('15m', fetchFrom, endTime.getTime());
    console.log(` ${klines15m.length} velas`);
  }

  process.stdout.write('↓ funding histórico... ');
  const fundingHistory = await fetchFunding(fetchFrom, endTime.getTime());
  console.log(`${fundingHistory.length} registros\n`);

  // ── Simulación 1m ────────────────────────────────────────────────────────────
  const sim1m = klines1m.filter(k => k[0] >= startTime.getTime());
  console.log(`▶ Simulando ${sim1m.length} velas 1m...\n`);

  const results  = [];
  const signals  = [];
  let distribActive = false;
  let distribStart  = null;
  let distribConditions = {};

  // Cluster tracking — first signal in a 20-min window → ALERT (spike risk)
  const CLUSTER_WINDOW_MS = 20 * 60 * 1000;
  let lastSignalTs = 0;

  for (let i = 0; i < sim1m.length; i++) {
    const c  = sim1m[i];
    const ts = c[0];
    const price = parseFloat(c[4]);

    // Ventana 1m (warm-up: necesitamos window + MACD slow + signal velas antes de i)
    const minWarm = WINDOW + 35; // 26 slow + 9 signal
    if (i < minWarm) continue;

    const window1m = sim1m.slice(i - minWarm - 4, i + 1); // +4 para Patrón B (last4)

    // Funding
    const funding = fundingAt(fundingHistory, ts);

    // Veto: funding negativo → nunca entrar en SHORT
    if (funding !== null && funding < 0) {
      if (VERBOSE) console.log(`  [VETO funding ${funding.toFixed(4)}%] ${dt(ts)}`);
      distribActive = false; // reset distribución
      results.push({ dt: dt(ts), ts, price, phase: 'VETO', capa1_count: 0, pattern: null, score_conf: 0, signal: 'VETO', funding });
      continue;
    }

    // ── Capa 0 — ¿estamos en modo WATCH? ────────────────────────────────────
    const w15 = viewBefore15m(klines15m, ts, 48);
    const { watch, reason: c0reason } = capa0Watch(w15, price, funding);
    if (!watch) {
      if (VERBOSE) console.log(`  [C0 skip] ${dt(ts)} ${c0reason}`);
      distribActive = false;
      results.push({ dt: dt(ts), ts, price, phase: 'C0_SKIP', capa1_count: 0, pattern: null, score_conf: 0, signal: 'SKIP', funding, c0_reason: c0reason });
      continue;
    }

    // ── Capa 1 — Distribución 1m ─────────────────────────────────────────────
    const c1 = capa1Distribution(window1m);

    if (!distribActive) {
      if (c1.detected) {
        distribActive     = true;
        distribStart      = ts;
        distribConditions = c1.conditions;
        if (VERBOSE) console.log(`  [C1 DIST ✓] ${dt(ts)} condiciones=${c1.count}/4 {${Object.entries(c1.conditions).filter(([,v])=>v).map(([k])=>k).join(',')}}`);
      } else {
        if (VERBOSE) console.log(`  [C1 skip ${c1.count}/4] ${dt(ts)}`);
        results.push({ dt: dt(ts), ts, price, phase: 'C1_WAIT', capa1_count: c1.count, pattern: null, score_conf: 0, signal: 'SKIP', funding });
        continue;
      }
    } else {
      // Distribución activa — chequear si sigue válida (si precio supera el dynamic_high × 1.02, reset)
      const last4Highs = sim1m.slice(Math.max(0, i - 3), i + 1).map(k => parseFloat(k[2]));
      const dynHigh    = Math.max(...last4Highs);
      if (price > dynHigh * 1.02) {
        // precio rompió al alza — falsa distribución
        distribActive = false;
        if (VERBOSE) console.log(`  [C1 RESET] ${dt(ts)} precio subió sobre dynamic_high`);
        results.push({ dt: dt(ts), ts, price, phase: 'C1_RESET', capa1_count: c1.count, pattern: null, score_conf: 0, signal: 'SKIP', funding });
        continue;
      }
    }

    // ── Capa 2 — Trigger ─────────────────────────────────────────────────────
    const c2 = capa2Trigger(window1m, funding);

    let signal = 'C2_WAIT';
    let phase  = 'DIST_ACTIVE';

    if (c2.pattern) {
      if (c2.score_conf >= CAPA2_CONF) {
        signal = 'ENTRY_SIGNAL';
      } else {
        signal = 'ALERT'; // patrón sin confirmación → Claude evalúa
      }
      phase = 'C2_TRIGGER';
    }

    // ── Cluster guard — primera señal en ventana 20min → ALERT (spike risk) ──
    if (signal === 'ENTRY_SIGNAL') {
      const isFirstInCluster = (ts - lastSignalTs) > CLUSTER_WINDOW_MS;
      if (isFirstInCluster) {
        signal = 'ALERT'; // spike risk: esperar pullback confirmado
        phase  = 'C2_TRIGGER_FIRST';  // marca para CSV / chart
      }
    }
    // Actualizar ventana de cluster para cualquier señal (ENTRY o ALERT)
    if (signal === 'ENTRY_SIGNAL' || signal === 'ALERT') {
      lastSignalTs = ts;
    }

    const row = {
      dt: dt(ts), ts, price, phase, signal,
      c0_watch: watch, c0_reason: c0reason,
      capa1_count: c1.count,
      lower_highs: c1.conditions.lower_highs ? 1 : 0,
      vol_balance:  c1.conditions.vol_balance  ? 1 : 0,
      weak_greens:  c1.conditions.weak_greens  ? 1 : 0,
      tight_range:  c1.conditions.tight_range  ? 1 : 0,
      range_pct:    c1.rangePct,
      pattern:    c2.pattern ?? '',
      score_conf: c2.score_conf,
      martillo:   c2.detail.martillo ? 1 : 0,
      macd_neg:   c2.detail.macd_neg ? 1 : 0,
      funding_hi: c2.detail.funding_hi ? 1 : 0,
      funding:    funding?.toFixed(4) ?? '',
      dynamic_high: c2.detail.dynamicHigh ?? '',
      window_low:   c2.detail.windowLow  ?? '',
      distrib_since: distribStart ? dt(distribStart) : '',
    };
    results.push(row);

    if (signal === 'ENTRY_SIGNAL' || signal === 'ALERT') {
      const ico   = signal === 'ENTRY_SIGNAL' ? '🔴' : '🟠';
      const conf  = [
        c2.detail.martillo   ? 'martillo' : null,
        c2.detail.macd_neg   ? 'MACD↓'   : null,
        c2.detail.funding_hi ? 'fund_hi'  : null,
      ].filter(Boolean).join('+') || 'ninguno';
      const c1str = Object.entries(c1.conditions).filter(([,v])=>v).map(([k])=>k).join('+');

      console.log(`${ico} [${signal}] ${dt(ts)}  price=${price.toFixed(6)}  patrón=${c2.pattern}  score_conf=${c2.score_conf}`);
      console.log(`   Capa1: ${c1.count}/4 [${c1str}]  |  Capa2 conf: ${conf}`);
      if (c2.detail.a_breakdown) console.log(`   A: ${c2.detail.a_breakdown} vol: ${c2.detail.a_vol}`);
      if (c2.detail.b_touch)     console.log(`   B: ${c2.detail.b_touch} | ${c2.detail.b_close}`);
      if (c2.detail.c_body)      console.log(`   C: ${c2.detail.c_body} | vol: ${c2.detail.c_vol}`);
      console.log(`   funding=${funding?.toFixed(4) ?? 'N/A'}%  dynamic_high=${c2.detail.dynamicHigh}  SL_sugerido=${c2.detail.dynamicHigh ? (parseFloat(c2.detail.dynamicHigh) * 1.025).toFixed(6) : 'N/A'}`);

      // Outcome
      const globalIdx = klines1m.findIndex(k => k[0] === ts);
      if (globalIdx >= 0) {
        const oc = calcOutcome(klines1m, globalIdx, price);
        console.log(`   Outcome ${OUTCOME_WINDOW}v: maxDown=${oc.maxDown}% (✓ SHORT)  maxUp=${oc.maxUp}% (💀 SL riesgo)  endPnl=${oc.endPnl}%\n`);
        row.maxDown = oc.maxDown;
        row.maxUp   = oc.maxUp;
        row.endPnl  = oc.endPnl;
      }

      signals.push(row);

      // Resetear distribución tras señal — ENTRY_SIGNAL o primera del cluster (ALERT firstInCluster)
      // Ambas cierran el setup actual; el siguiente requiere re-acumulación de capa1
      if (signal === 'ENTRY_SIGNAL' || phase === 'C2_TRIGGER_FIRST') {
        distribActive = false;
        distribStart  = null;
      }
    }
  }

  // ─── Resumen ─────────────────────────────────────────────────────────────────
  const entries = signals.filter(s => s.signal === 'ENTRY_SIGNAL');
  const alerts  = signals.filter(s => s.signal === 'ALERT');

  console.log(`\n${'═'.repeat(70)}`);
  console.log(`RESUMEN  —  ${SYMBOL}  (${startTime.toISOString().slice(0,10)} → ${endTime.toISOString().slice(0,10)})`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Velas 1m simuladas:  ${sim1m.length}`);
  console.log(`  ENTRY_SIGNAL:        ${entries.length}  (patrón + score_conf ≥ ${CAPA2_CONF})`);
  console.log(`  ALERT (sin conf):    ${alerts.length}   (Claude evalúa)`);
  console.log(`  Fases C0 SKIP:       ${results.filter(r=>r.signal==='SKIP'&&r.phase==='C0_SKIP').length}`);
  console.log(`  Fases C1 WAIT:       ${results.filter(r=>r.phase==='C1_WAIT').length}`);
  console.log(`  Distribuciones act.: ${results.filter(r=>r.phase==='DIST_ACTIVE'||r.phase==='C2_TRIGGER').length} ticks`);

  if (entries.length > 0) {
    console.log(`\n${'─'.repeat(70)}`);
    console.log(`ENTRADAS — Outcome SHORT (${OUTCOME_WINDOW} velas / ${(OUTCOME_WINDOW/60).toFixed(1)}h)`);
    console.log(`${'─'.repeat(70)}`);
    entries.forEach((e, i) => {
      const verdict = e.maxDown > 5 ? '✅ ganador' : (e.maxUp > e.maxDown ? '❌ perdedor' : '⚠️ neutral');
      console.log(`  #${i+1}  ${e.dt}  $${parseFloat(e.price).toFixed(6)}  patrón=${e.pattern}  conf=${e.score_conf}`);
      console.log(`       maxDown=${e.maxDown}%  maxUp=${e.maxUp}%  endPnl=${e.endPnl}%  ${verdict}`);
    });
  }

  if (alerts.length > 0) {
    console.log(`\n${'─'.repeat(70)}`);
    console.log(`ALERTS (patrón detectado, sin score confirmatorio → Claude evalúa)`);
    console.log(`${'─'.repeat(70)}`);
    alerts.forEach((a, i) => {
      console.log(`  #${i+1}  ${a.dt}  $${parseFloat(a.price).toFixed(6)}  patrón=${a.pattern}  fund=${a.funding}%  maxDown=${a.maxDown ?? '?'}%  maxUp=${a.maxUp ?? '?'}%`);
    });
  }

  // ─── CSV ──────────────────────────────────────────────────────────────────────
  if (CSV_PATH) {
    const cols = ['dt','ts','price','phase','signal','capa1_count','lower_highs','vol_balance','weak_greens','tight_range','range_pct','pattern','score_conf','martillo','macd_neg','funding_hi','funding','dynamic_high','window_low','distrib_since','maxDown','maxUp','endPnl'];
    const rows = results.map(r => cols.map(c => r[c] ?? '').join(','));
    const csv  = cols.join(',') + '\n' + rows.join('\n');
    const outPath = path.isAbsolute(CSV_PATH) ? CSV_PATH : path.join(process.cwd(), CSV_PATH);
    fs.writeFileSync(outPath, csv);
    console.log(`\n💾 CSV → ${outPath}  (${results.length} filas)`);
  }

  console.log('\n✅ Backtest v3 completo.\n');
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
