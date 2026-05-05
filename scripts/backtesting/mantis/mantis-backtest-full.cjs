'use strict';
/**
 * mantis-backtest-full.cjs — Backtest Mantis ciclo COMPLETO
 *
 * Simula el ciclo completo: detección v3 (C0→C1→C2) → entrada SHORT → gestión de
 * posición con SL estructural, TpWatcher cascade (m40/m65/m85), SL→BE y timeout.
 *
 * Produce archivos compatibles con MantisChart frontend:
 *   - JSON de trades en formato SmcBbChart
 *   - CSV de velas 1m para visualización
 *
 * Uso:
 *   node mantis-backtest-full.cjs --symbol=SOLUSDT
 *   node mantis-backtest-full.cjs --symbol=SOLUSDT --start=2026-01-01 --end=2026-04-30
 *   node mantis-backtest-full.cjs --symbol=SOLUSDT --tp-pct=8 --ts1-callback=8 --export
 *   node mantis-backtest-full.cjs --symbol=SOLUSDT --local-1m=./mantis-SOLUSDT-1m.csv --export
 *
 * Flags:
 *   --symbol=           Par (requerido)
 *   --start=            YYYY-MM-DD (default: 30 días atrás)
 *   --end=              YYYY-MM-DD (default: hoy)
 *   --local-1m=         Ruta CSV local de velas 1m
 *   --local-15m=        Ruta CSV local de velas 15m
 *   --tp-pct=           TP % debajo del entry (default: 8)
 *   --sl-mult=          Multiplicador SL sobre dynamic_high (default: 1.025)
 *   --ts1-callback=     Callback % del TS al llegar a m40 (default: 8)
 *   --max-candles=      Máximo velas 1m por trade (default: 240 = 4h)
 *   --capital=          Capital por trade en USDT (default: 100)
 *   --leverage=         Leverage (default: 10)
 *   --capa1-min=        Condiciones mínimas para C1 (default: 2)
 *   --capa2-conf=       Score mínimo para ENTRY_SIGNAL (default: 1)
 *   --window=           Ventana velas 1m para C1 (default: 8)
 *   --tight-range-pct=  % máximo rango para tight_range (default: 1.5)
 *   --c0-min-pump-4h=   Pump mínimo en 4h para C0 (default: 30)
 *   --export            Exportar a binance-front/public/mantis/
 *   --out-dir=          Directorio de salida (default: directorio del script)
 *   --verbose           Detalle por vela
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
const C0_MIN_PUMP_4H  = parseFloat(argv['c0-min-pump-4h'] || 30);
const TP_PCT          = parseFloat(argv['tp-pct']        || 8);
const SL_MULT         = parseFloat(argv['sl-mult']       || 1.025);
const TS1_CALLBACK    = parseFloat(argv['ts1-callback']  || 8);
const MAX_CANDLES     = parseInt(argv['max-candles']     || 240);   // 4h
const CAPITAL         = parseFloat(argv['capital']       || 100);
const LEVERAGE        = parseFloat(argv['leverage']      || 10);
const LOCAL_1M        = argv['local-1m'];
const LOCAL_15M       = argv['local-15m'];
const EXPORT          = 'export' in argv;
const OUT_DIR         = argv['out-dir'] || __dirname;
const VERBOSE         = 'verbose' in argv;

// ─── Patrón D (LPS) ───────────────────────────────────────────────────────────
const CAPA2_CONF_B       = parseInt(argv['capa2-conf-b']       || 3);    // B requiere score más alto
const LPS_SOW_PCT        = parseFloat(argv['lps-sow-pct']      || 40);   // caída mínima desde pump high (SOW confirmado = markdown real)
const LPS_VOL_RATIO      = parseFloat(argv['lps-vol-ratio']    || 0.55); // vol rebote / vol baseline
const LPS_MAX_RECOVERY   = parseFloat(argv['lps-max-recovery'] || 5.0);  // rebote máximo desde low
const LPS_BOUNCE_CANDLES = parseInt(argv['lps-bounce-candles'] || 5);    // velas del rebote
const LPS_VOL_WINDOW     = parseInt(argv['lps-vol-window']     || 30);   // baseline de volumen
const LPS_MIN_SCORE      = parseInt(argv['lps-min-score']      || 1);    // score mínimo para D

// ─── Filtros dinámicos (todos OFF por default — opt-in) ─────────────────────────
const MAX_SL_DIST   = parseFloat(argv['max-sl-dist']   || 0);     // % máx SL desde entry (0=off)
const REPUMP_THRESH = parseFloat(argv['repump-thresh'] || 0);     // umbral precio/pumpHigh anti-repump (0=off)
const REPUMP_HOURS  = parseFloat(argv['repump-hours']  || 12);    // ventana anti-repump en horas
const MAX_CONSEC_SL = parseInt(argv['max-consec-sl']   || 0);     // SL consecutivos máx antes de resetear (0=off)
const DYN_TP        = 'dyn-tp'       in argv;                     // TP dinámico: max(TP, slDist×1.2)
const DYN_CALLBACK  = 'dyn-callback' in argv;                     // TS callback dinámico: ATR_1h×2

const endTime   = argv.end   ? new Date(argv.end   + 'T23:59:59Z') : new Date();
const startTime = argv.start ? new Date(argv.start + 'T00:00:00Z') : new Date(endTime.getTime() - 30 * 86400_000);

if (!SYMBOL) {
  console.error('Uso: node mantis-backtest-full.cjs --symbol=X [--start=YYYY-MM-DD] [--end=YYYY-MM-DD]');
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

function loadLocalCSV(filepath) {
  const lines = fs.readFileSync(filepath, 'utf8').trim().split('\n');
  return lines.slice(1).map(l => {
    const cols = l.split(',');
    return [parseInt(cols[0]), cols[1], cols[2], cols[3], cols[4], cols[5]];
  });
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
  if (closes.length < slow + signal) return null;
  const ema = (arr, n) => {
    const k = 2 / (n + 1);
    let e = arr.slice(0, n).reduce((s, v) => s + v, 0) / n;
    for (let i = n; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
    return e;
  };
  const macdSeries = [];
  for (let i = slow - 1; i < closes.length; i++) {
    const slice = closes.slice(0, i + 1);
    macdSeries.push(ema(slice, fast) - ema(slice, slow));
  }
  if (macdSeries.length < signal) return null;
  const signalEma = ema(macdSeries.slice(-signal - 5), signal);
  return macdSeries.at(-1) - signalEma;
}

// ─── Capa 0 ───────────────────────────────────────────────────────────────────
function capa0Watch(candles15m_window, currentPrice, funding) {
  if (!candles15m_window || candles15m_window.length < 16) return { watch: false, reason: 'insufficient_15m' };
  const price4hAgo = parseFloat(candles15m_window.at(-17)?.c || candles15m_window[0].c);
  const pumpPct    = (currentPrice - price4hAgo) / price4hAgo * 100;
  const lows       = candles15m_window.map(k => parseFloat(k[3]));
  const minLow     = Math.min(...lows);
  const totalPump  = (currentPrice - minLow) / minLow * 100;
  const pumpOk     = pumpPct >= C0_MIN_PUMP_4H || totalPump >= 50;
  if (!pumpOk) return { watch: false, reason: `pump_4h=${pumpPct.toFixed(1)}%_total=${totalPump.toFixed(1)}%` };
  if (pumpPct >= C0_MIN_PUMP_4H) return { watch: true, reason: `pump_4h=+${pumpPct.toFixed(1)}%` };
  return { watch: true, reason: `pump_desde_min=+${totalPump.toFixed(1)}%` };
}

// ─── Capa 1 ───────────────────────────────────────────────────────────────────
function capa1Distribution(window1m) {
  if (window1m.length < WINDOW) return { detected: false, conditions: {}, count: 0 };
  const w      = window1m.slice(-WINDOW);
  const highs  = w.map(k => parseFloat(k[2]));
  const lows   = w.map(k => parseFloat(k[3]));
  const opens  = w.map(k => parseFloat(k[1]));
  const closes = w.map(k => parseFloat(k[4]));
  const vols   = w.map(k => parseFloat(k[5]));
  const price  = closes.at(-1);

  let lhCount = 0;
  for (let i = highs.length - 1; i >= highs.length - 4 && i > 0; i--) {
    if (highs[i] < highs[i - 1]) lhCount++;
  }
  const lower_highs = lhCount >= 3;

  const redVols   = w.filter((_, j) => closes[j] < opens[j]).map((k) => parseFloat(k[5]));
  const greenVols = w.filter((_, j) => closes[j] >= opens[j]).map((k) => parseFloat(k[5]));
  const avgRed    = redVols.length   ? redVols.reduce((s, v) => s + v, 0)   / redVols.length   : 0;
  const avgGreen  = greenVols.length ? greenVols.reduce((s, v) => s + v, 0) / greenVols.length : 1;
  const vol_balance = avgRed > avgGreen;

  const greenCandles = w.filter((_, j) => closes[j] >= opens[j]);
  let weakCount = 0;
  greenCandles.forEach(k => {
    const h = parseFloat(k[2]), l = parseFloat(k[3]), c = parseFloat(k[4]);
    if (c < (h + l) / 2) weakCount++;
  });
  const weak_greens = greenCandles.length > 0 && weakCount >= Math.ceil(greenCandles.length / 2);

  const rangeHigh  = Math.max(...highs);
  const rangeLow   = Math.min(...lows);
  const rangePct   = (rangeHigh - rangeLow) / price * 100;
  const tight_range = rangePct < TIGHT_RANGE_PCT;

  const conditions = { lower_highs, vol_balance, weak_greens, tight_range };
  const count = Object.values(conditions).filter(Boolean).length;
  return { detected: count >= CAPA1_MIN, conditions, count, rangePct: rangePct.toFixed(2) };
}

// ─── Capa 2 ───────────────────────────────────────────────────────────────────
function capa2Trigger(window1m, funding) {
  if (window1m.length < WINDOW + 4) return { pattern: null, score_conf: 0, detail: {} };

  const w     = window1m.slice(-WINDOW);
  const last4 = window1m.slice(-4);
  const last3 = window1m.slice(-3);
  const cur   = window1m.at(-1);

  const highs  = w.map(k => parseFloat(k[2]));
  const lows   = w.map(k => parseFloat(k[3]));
  const vols   = w.map(k => parseFloat(k[5]));

  const curOpen  = parseFloat(cur[1]);
  const curHigh  = parseFloat(cur[2]);
  const curLow   = parseFloat(cur[3]);
  const curClose = parseFloat(cur[4]);
  const curVol   = parseFloat(cur[5]);
  const avgVol   = vols.slice(0, -1).reduce((s, v) => s + v, 0) / (vols.length - 1);

  const dynamicHigh = Math.max(...last4.map(k => parseFloat(k[2])));
  const windowLow   = Math.min(...lows.slice(0, -1));

  let pattern = null;
  const detail = { dynamicHigh: dynamicHigh.toFixed(8), windowLow: windowLow.toFixed(8), avgVol: avgVol.toFixed(0), curVol };

  // Patrón A: quiebre del low de la ventana + vol ≥ 1.2×
  if (curClose < windowLow && curVol >= avgVol * 1.2) {
    pattern = 'A';
    detail.a_breakdown = `close=${curClose.toFixed(6)} < low=${windowLow.toFixed(6)}`;
    detail.a_vol       = `${curVol.toFixed(0)} ≥ ${(avgVol * 1.2).toFixed(0)}`;
  }

  // Patrón B: wick de rechazo en dynamic_high
  if (!pattern) {
    const touchedHigh = curHigh >= dynamicHigh * 0.999;
    const closedBelow = (curHigh - curClose) / curHigh > 0.005;
    const lowVol      = curVol < avgVol;
    if (touchedHigh && closedBelow && lowVol) {
      pattern = 'B';
      detail.b_touch = `high=${curHigh.toFixed(6)} vs dynHigh=${dynamicHigh.toFixed(6)}`;
      detail.b_close = `wick_pct=${((curHigh - curClose) / curHigh * 100).toFixed(2)}%`;
      detail.b_vol   = `${curVol.toFixed(0)} < avg=${avgVol.toFixed(0)}`;
    }
  }

  // Patrón C: vela roja fuerte + vol ≥ 1.3×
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

  let hasMartillo = false;
  for (const k of last3) {
    const h = parseFloat(k[2]), l = parseFloat(k[3]);
    const o = parseFloat(k[1]), c = parseFloat(k[4]);
    const range = h - l;
    if (range === 0) continue;
    const body      = Math.abs(c - o);
    const upperWick = h - Math.max(o, c);
    const lowerWick = Math.min(o, c) - l;
    if (body <= range * 0.30 && upperWick >= body * 2 && lowerWick <= body * 0.30) hasMartillo = true;
  }
  if (hasMartillo) { score_conf++; conf_detail.martillo = true; } else conf_detail.martillo = false;

  const allCloses = window1m.map(k => parseFloat(k[4]));
  const macdHist  = calcMACD(allCloses);
  if (macdHist !== null && macdHist < 0) { score_conf++; conf_detail.macd_neg = true; } else conf_detail.macd_neg = false;

  if (funding !== null && funding > 0.05) { score_conf++; conf_detail.funding_hi = true; } else conf_detail.funding_hi = false;

  return { pattern, score_conf, detail: { ...detail, ...conf_detail } };
}

// ─── Patrón D: LPS — Last Point of Supply ────────────────────────────────────
/**
 * Detecta un rebote sin volumen después de una caída confirmada desde el pump (SOW).
 * Representa la "última oportunidad de vender" antes de que continúe el markdown.
 *
 * Condiciones (Wyckoff Phase D):
 *  1. SOW confirmado: precio cayó ≥ lpsSowPct desde pumpHigh
 *  2. No cerca del pico: precio < pumpHigh × 0.92 (zona alta es territorio C2)
 *  3. Rebote activo: últimas lpsBounceCandles velas mayormente verdes (≥60%)
 *  4. Volumen débil: avg vol rebote < lpsVolRatio × avg vol baseline
 *  5. Recuperación moderada: 0.5-lpsMaxRecovery% desde el low reciente
 */
function detectPatternD(window1m, pumpHigh, params = {}) {
  const lpsSowPct        = params.lpsSowPct       ?? 8;
  const lpsVolRatio      = params.lpsVolRatio     ?? 0.55;
  const lpsMaxRecovery   = params.lpsMaxRecovery  ?? 5.0;
  const lpsBounceCandles = params.lpsBounceCandles ?? 5;
  const lpsVolWindow     = params.lpsVolWindow    ?? 30;

  if (window1m.length < lpsVolWindow + lpsBounceCandles + 10) return null;

  const cur          = window1m.at(-1);
  const currentPrice = parseFloat(cur[4]);

  // 1. SOW: caída suficiente desde pump high
  const dropFromHigh = (pumpHigh - currentPrice) / pumpHigh * 100;
  if (dropFromHigh < lpsSowPct) return null;

  // 2. Precio lejos del pico (zona alta = territorio A/B/C)
  if (currentPrice > pumpHigh * 0.92) return null;

  // 3. Últimas velas mayormente verdes (rebote activo)
  const bounceCandles = window1m.slice(-lpsBounceCandles);
  const greenCount    = bounceCandles.filter(k => parseFloat(k[4]) > parseFloat(k[1])).length;
  if (greenCount < Math.ceil(lpsBounceCandles * 0.6)) return null;

  // 4. Volumen débil en el rebote
  const baselineSlice  = window1m.slice(-(lpsVolWindow + lpsBounceCandles), -lpsBounceCandles);
  if (baselineSlice.length < 10) return null;
  const avgBaselineVol = baselineSlice.reduce((s, k) => s + parseFloat(k[5]), 0) / baselineSlice.length;
  const bounceAvgVol   = bounceCandles.reduce((s, k) => s + parseFloat(k[5]), 0) / lpsBounceCandles;
  const volRatio       = avgBaselineVol > 0 ? bounceAvgVol / avgBaselineVol : 1;
  if (volRatio >= lpsVolRatio) return null;

  // 5. Mínimo reciente y recuperación dentro del rango esperado
  const preBouncePart  = window1m.slice(-(lpsVolWindow + lpsBounceCandles), -lpsBounceCandles);
  const recentLow      = Math.min(...preBouncePart.map(k => parseFloat(k[3])));
  const recoveryFromLow = recentLow > 0 ? (currentPrice - recentLow) / recentLow * 100 : 0;
  if (recoveryFromLow < 0.5)              return null; // sin rebote todavía
  if (recoveryFromLow > lpsMaxRecovery)   return null; // rebote demasiado fuerte

  // ── Score confirmatorio ────────────────────────────────────────────────────
  let score = 0;
  if (dropFromHigh > 15)     score++; // SOW fuerte
  if (dropFromHigh > 25)     score++; // markdown confirmado
  if (volRatio < 0.35)       score++; // volumen muy bajo en rebote
  if (recoveryFromLow < 2.0) score++; // rebote muy débil
  if (greenCount === lpsBounceCandles) score++; // todas verdes pero vol muerto

  return {
    pattern:    'D',
    score_conf: score,
    detail: {
      dropFromHigh:    dropFromHigh.toFixed(2),
      recentLow:       recentLow.toFixed(8),
      recoveryFromLow: recoveryFromLow.toFixed(2),
      volRatio:        volRatio.toFixed(3),
      greenCount,
      pumpHigh:        pumpHigh.toFixed(8),
    }
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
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

// ─── Simulación de trade completo ─────────────────────────────────────────────
/**
 * Simula una operación SHORT desde entryIdx hasta salida.
 * Retorna { result, exitIdx, exitTs, exitPrice, slPrice, tpPrice, pnlPct, beMoved, milestones }
 *
 * Lógica de salida (en orden de prioridad dentro de cada vela):
 *   1. SL hit (high >= slActive) — si SL y TP se tocan en la misma vela, SL tiene prioridad
 *   2. TP hit (low <= tpPrice)
 *   3. TS hit (high >= tsStop = peakFav * (1 + callback/100))
 *   4. Funding negativo → FUND_EXIT (exit al close de esa vela)
 *   5. MAX_CANDLES alcanzado → MAX_TIME (exit al close de la última vela)
 *
 * TpWatcher cascade:
 *   m40 (40% del camino a TP) → activa TS con ts1Callback %
 *   m65 (65%) → tightens TS a max(3, floor(ts1 * 0.67))
 *   m85 (85%) → tightens TS a 2%
 *   En cualquier milestone, se actualiza peakFav con el nuevo mínimo favorable.
 *
 *   SL→BE: cuando PnL ≥ 8% (usando close de la vela), mover SL a entry price.
 */
function simulateTrade(klines1m, entryIdx, entryPrice, dynamicHigh, fundingHistory, tpPctOvr, ts1CbOvr) {
  const tpPctEff   = tpPctOvr  ?? TP_PCT;
  const ts1CbEff   = ts1CbOvr  ?? TS1_CALLBACK;
  const slInitial  = dynamicHigh * SL_MULT;
  const tpPrice    = entryPrice * (1 - tpPctEff / 100);
  const distTotal  = entryPrice - tpPrice;  // distancia total entry→TP (positiva para SHORT)

  const m40 = entryPrice - distTotal * 0.40;
  const m65 = entryPrice - distTotal * 0.65;
  const m85 = entryPrice - distTotal * 0.85;

  let slActive = slInitial;
  let beMoved  = false;
  let ts       = null;   // { callback, peakFav } — activo solo tras m40
  let ts2Set   = false;
  let ts3Set   = false;
  const milestones = [];

  for (let j = entryIdx + 1; j < klines1m.length && j <= entryIdx + MAX_CANDLES; j++) {
    const k     = klines1m[j];
    const high  = parseFloat(k[2]);
    const low   = parseFloat(k[3]);
    const close = parseFloat(k[4]);
    const candleTs = k[0];

    // ── Funding close (check funding al inicio de la vela) ───────────────────
    const fundingNow = fundingAt(fundingHistory, candleTs);
    if (fundingNow !== null && fundingNow < 0) {
      const pnlPct = (entryPrice - close) / entryPrice * 100;
      return { result: 'FUND_EXIT', exitIdx: j, exitTs: candleTs, exitPrice: close,
               slPrice: slInitial, tpPrice, pnlPct, beMoved, milestones };
    }

    // ── SL→BE al 8% de PnL (usando close para trigger; SL se mueve a entry) ─
    const closePnlPct = (entryPrice - close) / entryPrice * 100;
    if (!beMoved && closePnlPct >= 8.0) {
      slActive = entryPrice;
      beMoved  = true;
      milestones.push(`BE@${dt(candleTs)}`);
    }

    // ── Milestones de TS (usando low de la vela = mejor precio para SHORT) ───
    if (!ts && low <= m40) {
      ts = { callback: ts1CbEff, peakFav: low };
      milestones.push(`m40@${dt(candleTs)}`);
    }
    if (ts && !ts2Set && low <= m65) {
      ts2Set = true;
      const cb2 = Math.max(3, Math.floor(TS1_CALLBACK * 0.67));
      ts = { callback: cb2, peakFav: Math.min(ts.peakFav, low) };
      milestones.push(`m65(cb=${cb2}%)@${dt(candleTs)}`);
    }
    if (ts && ts2Set && !ts3Set && low <= m85) {
      ts3Set = true;
      ts = { callback: 2, peakFav: Math.min(ts.peakFav, low) };
      milestones.push(`m85(cb=2%)@${dt(candleTs)}`);
    }

    // Actualizar peakFav del TS (mínimo más favorable para SHORT)
    if (ts && low < ts.peakFav) ts.peakFav = low;

    // ── Checks de salida (SL antes que TP si ambos en la misma vela) ─────────

    // 1. SL hit
    if (high >= slActive) {
      const pnlPct = (entryPrice - slActive) / entryPrice * 100;
      const result = beMoved && slActive === entryPrice ? 'SL_BE' : 'SL';
      return { result, exitIdx: j, exitTs: candleTs, exitPrice: slActive,
               slPrice: slInitial, tpPrice, pnlPct, beMoved, milestones };
    }

    // 2. TP hit
    if (low <= tpPrice) {
      return { result: 'TP', exitIdx: j, exitTs: candleTs, exitPrice: tpPrice,
               slPrice: slInitial, tpPrice, pnlPct: tpPctEff, beMoved, milestones };
    }

    // 3. TS hit (precio rebota desde mínimo por callback%)
    if (ts) {
      const tsStop = ts.peakFav * (1 + ts.callback / 100);
      if (high >= tsStop) {
        const pnlPct = (entryPrice - tsStop) / entryPrice * 100;
        return { result: 'TS', exitIdx: j, exitTs: candleTs, exitPrice: tsStop,
                 slPrice: slInitial, tpPrice, pnlPct, beMoved, milestones,
                 tsCallback: ts.callback, tsPeak: ts.peakFav };
      }
    }
  }

  // 5. MAX_TIME
  const exitJ      = Math.min(entryIdx + MAX_CANDLES, klines1m.length - 1);
  const exitK      = klines1m[exitJ];
  const exitPrice  = parseFloat(exitK[4]);
  const pnlPct     = (entryPrice - exitPrice) / entryPrice * 100;
  return { result: 'MAX_TIME', exitIdx: exitJ, exitTs: exitK[0], exitPrice,
           slPrice: slInitial, tpPrice, pnlPct, beMoved, milestones };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🦗 Mantis Backtest FULL — ${SYMBOL}`);
  console.log(`   Período: ${startTime.toISOString().slice(0, 10)} → ${endTime.toISOString().slice(0, 10)}`);
  console.log(`   TP: ${TP_PCT}%  SL: ×${SL_MULT}  TS1 callback: ${TS1_CALLBACK}%  Max velas: ${MAX_CANDLES} (${(MAX_CANDLES/60).toFixed(1)}h)`);
  console.log(`   Capital: $${CAPITAL} × ${LEVERAGE}x  |  Capa1: ≥${CAPA1_MIN}/4  |  C2: conf≥${CAPA2_CONF} (B:≥${CAPA2_CONF_B})  |  LPS: SOW≥${LPS_SOW_PCT}% vol<${LPS_VOL_RATIO} score≥${LPS_MIN_SCORE}`);
  const filterDesc = [
    MAX_SL_DIST  > 0     ? `maxSL=${MAX_SL_DIST}%`                    : null,
    REPUMP_THRESH > 0    ? `repump=${REPUMP_THRESH*100}%/${REPUMP_HOURS}h` : null,
    MAX_CONSEC_SL > 0    ? `consecSL≤${MAX_CONSEC_SL}`                 : null,
    DYN_TP               ? `dynTP(R:R≥1.2)`                            : null,
    DYN_CALLBACK         ? `dynCb(ATR×2)`                              : null,
  ].filter(Boolean);
  if (filterDesc.length) console.log(`   Filtros: ${filterDesc.join('  ')}`);
  console.log();

  const warmupMs  = 2 * 24 * 60 * 60_000;
  const fetchFrom = startTime.getTime() - warmupMs;

  // ── Carga de datos ──────────────────────────────────────────────────────────
  let klines1m;
  if (LOCAL_1M) {
    process.stdout.write(`↑ Leyendo 1m desde ${path.basename(LOCAL_1M)}... `);
    klines1m = loadLocalCSV(LOCAL_1M);
    console.log(`${klines1m.length} velas`);
  } else {
    process.stdout.write('↓ klines 1m (puede tardar varios minutos)... ');
    klines1m = await fetchAllKlines('1m', fetchFrom, endTime.getTime());
    console.log(` ${klines1m.length} velas`);
  }

  let klines15m;
  if (LOCAL_15M) {
    process.stdout.write(`↑ Leyendo 15m desde ${path.basename(LOCAL_15M)}... `);
    klines15m = loadLocalCSV(LOCAL_15M);
    console.log(`${klines15m.length} velas`);
  } else {
    process.stdout.write('↓ klines 15m... ');
    klines15m = await fetchAllKlines('15m', fetchFrom, endTime.getTime());
    console.log(` ${klines15m.length} velas`);
  }

  process.stdout.write('↓ funding histórico... ');
  const fundingHistory = await fetchFunding(fetchFrom, endTime.getTime());
  console.log(`${fundingHistory.length} registros\n`);

  // ── Simulación ──────────────────────────────────────────────────────────────
  const sim1m = klines1m.filter(k => k[0] >= startTime.getTime());
  console.log(`▶ Simulando ${sim1m.length} velas 1m...\n`);

  const trades = [];
  let tradeId    = 0;
  let tradeExitTs = 0;  // skip detección mientras hay trade abierto

  let distribActive     = false;
  let distribStart      = null;
  let pumpHighSinceC0   = 0;     // pico del pump activo — sobrevive cuando C0 se apaga (LPS)
  let consecSL          = 0;     // SL consecutivos en la sesión de distribución actual
  const CLUSTER_WINDOW_MS = 20 * 60 * 1000;
  let lastSignalTs = 0;

  for (let i = 0; i < sim1m.length; i++) {
    const c   = sim1m[i];
    const ts  = c[0];

    // Saltar velas mientras hay un trade abierto
    if (ts <= tradeExitTs) continue;
    // Resetear estado al retomar después del trade
    if (tradeExitTs > 0 && ts > tradeExitTs) {
      distribActive   = false;
      distribStart    = null;
      pumpHighSinceC0 = 0;
      tradeExitTs     = 0;
    }

    const price = parseFloat(c[4]);

    const minWarm = WINDOW + 35;
    if (i < minWarm) continue;

    const window1m = sim1m.slice(i - minWarm - 4, i + 1);
    const funding  = fundingAt(fundingHistory, ts);

    // Veto: funding negativo
    if (funding !== null && funding < 0) {
      distribActive   = false;
      pumpHighSinceC0 = 0;
      continue;
    }

    // ── Capa 0 ───────────────────────────────────────────────────────────────
    const w15 = viewBefore15m(klines15m, ts, 48);
    const { watch } = capa0Watch(w15, price, funding);

    if (watch) {
      // Actualizar el pico del pump activo
      pumpHighSinceC0 = Math.max(pumpHighSinceC0, parseFloat(c[2]));
    } else {
      distribActive = false;
      // Resetear contexto de pump solo si precio superó el pico (nuevo pump diferente)
      if (pumpHighSinceC0 > 0 && price > pumpHighSinceC0 * 1.05) {
        pumpHighSinceC0 = 0;
      }
      // Si no hay contexto de pump, saltar
      if (pumpHighSinceC0 === 0) continue;
    }

    // ── Capa 1 — solo cuando C0 activo ───────────────────────────────────────
    let c1 = { detected: false, conditions: {}, count: 0 };
    if (watch) {
      c1 = capa1Distribution(window1m);
      if (!distribActive) {
        if (c1.detected) {
          distribActive = true;
          distribStart  = ts;
          if (VERBOSE) console.log(`  [C1 DIST ✓] ${dt(ts)} cond=${c1.count}/4`);
        }
      } else {
        // Chequeo de invalidación: si el precio rompió el dynamic_high × 1.02
        const last4Highs = sim1m.slice(Math.max(0, i - 3), i + 1).map(k => parseFloat(k[2]));
        const dynHigh    = Math.max(...last4Highs);
        if (price > dynHigh * 1.02) {
          distribActive = false;
          if (VERBOSE) console.log(`  [C1 RESET] ${dt(ts)} precio superó dynamic_high`);
        }
      }
    }

    // ── Capa 2 — solo cuando distribución activa ─────────────────────────────
    let activeC2 = null;
    if (distribActive) {
      const c2 = capa2Trigger(window1m, funding);
      // Patrón B requiere score más alto (anti re-pump)
      const c2EffMin = c2.pattern === 'B' ? CAPA2_CONF_B : CAPA2_CONF;
      if (c2.pattern && c2.score_conf >= c2EffMin) {
        activeC2 = c2;
      } else if (c2.pattern) {
        // Patrón detectó pero no alcanzó el score mínimo — consumir el estado
        // (comportamiento original: evita que A dispare en el mismo contexto volátil)
        distribActive = false;
        distribStart  = null;
      }
    }

    // ── Patrón D: LPS — rebote muerto post-SOW ───────────────────────────────
    if (!activeC2 && pumpHighSinceC0 > 0) {
      const longWindow = sim1m.slice(Math.max(0, i - 120), i + 1);
      const lps = detectPatternD(longWindow, pumpHighSinceC0, {
        lpsSowPct:        LPS_SOW_PCT,
        lpsVolRatio:      LPS_VOL_RATIO,
        lpsMaxRecovery:   LPS_MAX_RECOVERY,
        lpsBounceCandles: LPS_BOUNCE_CANDLES,
        lpsVolWindow:     LPS_VOL_WINDOW,
      });
      if (lps && lps.score_conf >= LPS_MIN_SCORE) {
        activeC2 = lps;
      }
    }

    if (!activeC2) continue;

    // Cluster guard: primera señal en 20min → ALERT (skip)
    const isFirstInCluster = (ts - lastSignalTs) > CLUSTER_WINDOW_MS;
    lastSignalTs = ts;
    if (isFirstInCluster) {
      if (VERBOSE) console.log(`  [CLUSTER SKIP] ${dt(ts)} P:${activeC2.pattern} primera señal en cluster`);
      if (activeC2.pattern !== 'D') { distribActive = false; distribStart = null; }
      continue;
    }

    // ── Filtro: SL consecutivos — la coin sigue en re-pump si el SL se va tocando en racha ──
    // Al disparar: aplica cooldown = MAX_CANDLES (misma duración máxima de un trade) para bloquear
    // re-entradas inmediatas del cluster guard antes de que el mercado se asiente.
    if (MAX_CONSEC_SL > 0 && consecSL >= MAX_CONSEC_SL) {
      if (VERBOSE) console.log(`  [CONSEC_SL SKIP] ${dt(ts)} P:${activeC2.pattern} ${consecSL} pérdidas consecutivas — cooldown ${(MAX_CANDLES/60).toFixed(1)}h`);
      distribActive = false; distribStart = null; consecSL = 0;
      tradeExitTs = ts + MAX_CANDLES * 60_000;  // bloquear entradas durante el cooldown
      continue;
    }

    // ── ENTRY_SIGNAL → simular trade completo ────────────────────────────────
    // Para LPS (D): SL = bounce high × SL_MULT (estructura local, no el pump high original)
    let dynamicHigh;
    if (activeC2.pattern === 'D') {
      const bounceWin = sim1m.slice(Math.max(0, i - LPS_BOUNCE_CANDLES + 1), i + 1);
      dynamicHigh = Math.max(...bounceWin.map(k => parseFloat(k[2])));
    } else {
      dynamicHigh = parseFloat(activeC2.detail.dynamicHigh);
    }

    // ── Filtro 1: Anti-repump — el pumpHigh sigue siendo contestado ──────────
    // Para A/B/C: si en las últimas REPUMP_HOURS alguna vela tocó cerca del pumpHigh → skip.
    // Indica que el coin no entró en distribución sino en re-pump activo.
    if (activeC2.pattern !== 'D' && REPUMP_THRESH > 0 && pumpHighSinceC0 > 0) {
      const repumpLookback = Math.round(REPUMP_HOURS * 60);
      const repumpWin = sim1m.slice(Math.max(0, i - repumpLookback), i);
      const stillHot  = repumpWin.some(k => parseFloat(k[2]) >= pumpHighSinceC0 * REPUMP_THRESH);
      if (stillHot) {
        if (VERBOSE) console.log(`  [REPUMP SKIP] ${dt(ts)} P:${activeC2.pattern} dynHigh retocado en últimas ${REPUMP_HOURS}h (thresh=${REPUMP_THRESH})`);
        distribActive = false; distribStart = null;
        continue;
      }
    }

    // ── Filtro 2: SL distance máxima (R:R mínimo viable) ────────────────────
    const slDist = (dynamicHigh * SL_MULT - price) / price * 100;
    if (MAX_SL_DIST > 0 && slDist > MAX_SL_DIST) {
      if (VERBOSE) console.log(`  [SL_DIST SKIP] ${dt(ts)} P:${activeC2.pattern} slDist=${slDist.toFixed(1)}% > max=${MAX_SL_DIST}%`);
      distribActive = false; distribStart = null;
      continue;
    }

    // ── Ajuste dinámico: TP proporcional al SL (R:R ≥ 1.2:1) ────────────────
    let effectiveTpPct = TP_PCT;
    if (DYN_TP) {
      effectiveTpPct = Math.max(TP_PCT, slDist * 1.2);
    }

    // ── Ajuste dinámico: TS callback = ATR_1h×2 (adaptado a volatilidad) ────
    let effectiveCallback = TS1_CALLBACK;
    if (DYN_CALLBACK) {
      const atrWin = sim1m.slice(Math.max(0, i - 60), i + 1);
      const atrAvg = atrWin.reduce((s, k) => s + (parseFloat(k[2]) - parseFloat(k[3])), 0) / atrWin.length;
      const atrPct = atrAvg / price * 100;
      effectiveCallback = Math.min(10, Math.max(4, atrPct * 2));
    }

    const globalIdx = klines1m.findIndex(k => k[0] === ts);
    if (globalIdx < 0) continue; // no debería pasar

    const trade = simulateTrade(klines1m, globalIdx, price, dynamicHigh, fundingHistory, effectiveTpPct, effectiveCallback);

    const pnlUsd = parseFloat((CAPITAL * LEVERAGE * (trade.pnlPct / 100)).toFixed(2));
    const conf   = activeC2.pattern === 'D'
      ? `sow=${activeC2.detail.dropFromHigh}% vol=${activeC2.detail.volRatio} rec=${activeC2.detail.recoveryFromLow}%`
      : [
          activeC2.detail.martillo   ? 'martillo' : null,
          activeC2.detail.macd_neg   ? 'MACD↓'   : null,
          activeC2.detail.funding_hi ? 'fund_hi'  : null,
        ].filter(Boolean).join('+') || '—';

    tradeId++;
    const resultDisplay = trade.result === 'SL_BE' ? 'SL' : trade.result;
    const tradeObj = {
      id:          tradeId,
      direction:   'SHORT',
      bias:        '',
      smcDetail:   `P:${activeC2.pattern}|C1:${c1.count}|cf:${activeC2.score_conf}`,
      entryTime:   Math.floor(ts / 1000),
      entryPrice:  price,
      exitTime:    Math.floor(trade.exitTs / 1000),
      exitPrice:   parseFloat(trade.exitPrice.toFixed(8)),
      tpPrice:     parseFloat(trade.tpPrice.toFixed(8)),
      slPrice:     parseFloat(trade.slPrice.toFixed(8)),
      result:      resultDisplay === 'FUND_EXIT' ? 'TS' : resultDisplay,
      pnl:         pnlUsd,
      win:         pnlUsd > 0,
      _pnlPct:       trade.pnlPct.toFixed(2),
      _pattern:      activeC2.pattern,
      _capa1_count:  c1.count,
      _score_conf:   activeC2.score_conf,
      _dynamic_high: dynamicHigh,
      _be_moved:     trade.beMoved,
      _milestones:   trade.milestones.join('|'),
      _result_raw:   trade.result,
    };
    trades.push(tradeObj);

    // Contador pérdidas consecutivas — cualquier exit con PnL ≤ 0 (SL, TS negativo, etc.)
    if (pnlUsd <= 0) {
      consecSL++;
    } else {
      consecSL = 0;  // cualquier ganancia → reset racha
    }

    // Skip al final del trade
    tradeExitTs     = trade.exitTs;
    distribActive   = false;
    distribStart    = null;
    pumpHighSinceC0 = 0;

    const ico = trade.pnlPct > 0 ? '✅' : '❌';
    console.log(`${ico} #${tradeId} [${dt(ts)}] entry=$${price.toFixed(6)} P:${activeC2.pattern} C1:${c1.count}/4 cf:${activeC2.score_conf} (${conf})`);
    console.log(`   SL=$${trade.slPrice.toFixed(6)} TP=$${trade.tpPrice.toFixed(6)}  dynHigh=$${dynamicHigh.toFixed(6)}  slDist=${slDist.toFixed(1)}%${DYN_TP && effectiveTpPct !== TP_PCT ? ` tp*=${effectiveTpPct.toFixed(1)}%` : ''}${DYN_CALLBACK && effectiveCallback !== TS1_CALLBACK ? ` cb*=${effectiveCallback.toFixed(1)}%` : ''}`);
    console.log(`   → ${trade.result} exit=$${trade.exitPrice.toFixed(6)} @${dt(trade.exitTs)}  pnl=${trade.pnlPct.toFixed(2)}% = $${pnlUsd}`);
    if (trade.milestones.length) console.log(`   milestones: ${trade.milestones.join(' → ')}`);
    console.log('');
  }

  // ─── Resumen ──────────────────────────────────────────────────────────────
  const wins         = trades.filter(t => t.pnl > 0);
  const losses       = trades.filter(t => t.pnl <= 0);
  const totalPnl     = trades.reduce((s, t) => s + t.pnl, 0);
  const byResult     = { TP: 0, SL: 0, TS: 0, MAX_TIME: 0 };
  trades.forEach(t => { byResult[t.result] = (byResult[t.result] || 0) + 1; });
  const byPattern    = { A: 0, B: 0, C: 0 };
  trades.forEach(t => { byPattern[t._pattern] = (byPattern[t._pattern] || 0) + 1; });
  const avgWin  = wins.length  ? wins.reduce((s, t) => s + t.pnl, 0)  / wins.length  : 0;
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.pnl, 0) / losses.length : 0;
  const beMoved = trades.filter(t => t._be_moved).length;

  console.log(`\n${'═'.repeat(70)}`);
  console.log(`RESUMEN  —  ${SYMBOL}  (${startTime.toISOString().slice(0,10)} → ${endTime.toISOString().slice(0,10)})`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Parámetros:  TP=${TP_PCT}%  SL=×${SL_MULT}  TS1=${TS1_CALLBACK}%  Capital=$${CAPITAL}×${LEVERAGE}x  Max=${MAX_CANDLES}v`);
  console.log(`\n  Total trades:     ${trades.length}`);
  console.log(`  Win rate:         ${trades.length ? (wins.length / trades.length * 100).toFixed(1) : 'N/A'}%  (${wins.length}W / ${losses.length}L)`);
  console.log(`  PnL total:        ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}`);
  console.log(`  Avg win:          +$${avgWin.toFixed(2)}`);
  console.log(`  Avg loss:         $${avgLoss.toFixed(2)}`);
  console.log(`\n  Por resultado:`);
  console.log(`    TP:             ${byResult.TP}`);
  console.log(`    SL:             ${byResult.SL}`);
  console.log(`    TS (cascade):   ${byResult.TS}`);
  console.log(`    MAX_TIME:       ${byResult.MAX_TIME}`);
  console.log(`    SL→BE activados: ${beMoved}/${trades.length}`);
  console.log(`\n  Por patrón:`);
  Object.entries(byPattern).forEach(([p, n]) => {
    if (!n) return;
    const pTrades = trades.filter(t => t._pattern === p);
    const pWin    = pTrades.filter(t => t.pnl > 0).length;
    const pPnl    = pTrades.reduce((s, t) => s + t.pnl, 0);
    console.log(`    Patrón ${p}: ${n} trades  WR=${(pWin/n*100).toFixed(0)}%  PnL=${pPnl >= 0 ? '+' : ''}$${pPnl.toFixed(2)}`);
  });

  // ─── Escribir archivos ────────────────────────────────────────────────────
  // Eliminar campos privados (_xxx) del JSON de salida
  const cleanTrades = trades.map(t => {
    const out = {};
    for (const [k, v] of Object.entries(t)) {
      if (!k.startsWith('_')) out[k] = v;
    }
    return out;
  });

  const tradesJson = JSON.stringify({
    symbol:      SYMBOL,
    generatedAt: Date.now(),
    params: {
      tp_pct:       TP_PCT,
      sl_mult:      SL_MULT,
      ts1_callback: TS1_CALLBACK,
      max_candles:  MAX_CANDLES,
      capital:      CAPITAL,
      leverage:     LEVERAGE,
    },
    trades:          cleanTrades,
    orderBlocks:     [],
    structureBreaks: [],
  }, null, 2);

  // CSV de velas 1m para el frontend (timestamps en ms, BB columns vacías)
  const simCandles = klines1m.filter(k => k[0] >= startTime.getTime());
  const candleHeader = 'timestamp,open,high,low,close,volume,bb4_upper,bb4_lower,bb20_upper,bb20_lower';
  const candleRows   = simCandles.map(k =>
    `${k[0]},${k[1]},${k[2]},${k[3]},${k[4]},${k[5]},,,,`
  );
  const candleCsv = candleHeader + '\n' + candleRows.join('\n');

  const jsonFile   = path.join(OUT_DIR, `mantis-${SYMBOL}-full-trades.json`);
  const candleFile = path.join(OUT_DIR, `mantis-${SYMBOL}-1m-candles.csv`);

  fs.writeFileSync(jsonFile,   tradesJson);
  fs.writeFileSync(candleFile, candleCsv);
  console.log(`\n💾 trades  → ${jsonFile}`);
  console.log(`💾 candles → ${candleFile}  (${simCandles.length} velas)`);

  // ─── Export a frontend ────────────────────────────────────────────────────
  if (EXPORT) {
    const frontDir = path.resolve(__dirname, '../../../../binance-front/public/mantis');
    if (!fs.existsSync(frontDir)) fs.mkdirSync(frontDir, { recursive: true });
    const fJson   = path.join(frontDir, `mantis-${SYMBOL}-full-trades.json`);
    const fCandle = path.join(frontDir, `mantis-${SYMBOL}-1m-candles.csv`);
    fs.copyFileSync(jsonFile,   fJson);
    fs.copyFileSync(candleFile, fCandle);
    console.log(`\n🚀 Exportado a frontend:`);
    console.log(`   ${fJson}`);
    console.log(`   ${fCandle}`);
  }

  console.log('\n✅ Backtest full completo.\n');
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
