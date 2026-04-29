'use strict';
/**
 * pilar2-colibri-multi-2026-04.cjs
 * Colibrí Múltiple — posiciones simultáneas dentro de una ventana de actividad.
 *
 * Diferencia vs Simple:
 *   - NO hay skip de velas entre trades (el loop no hace i += trade.candles)
 *   - Dentro de una ventana, cada nueva señal BB abre una posición adicional (max MAX_POS)
 *   - SL compartido progresivo: al abrir posición N, el SL de TODAS se mueve al SL de N
 *   - TS individual por posición (act=2%, cb=0.5%)
 *   - Claude evalúa solo la PRIMERA señal de cada ventana
 *   - Si primera señal = ENTRAR → señales siguientes en la ventana entran automáticamente
 *   - Si primera señal = SKIP/ESPERAR → toda la ventana se descarta
 *
 * Uso:
 *   node pilar2-colibri-multi-2026-04.cjs --symbol=SOLUSDT --leverage=15 --direction=SHORT --export --populate
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

const args     = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL      = args.symbol    || 'SOLUSDT';
const CAPITAL     = parseFloat(args.capital   || 100);   // capital por posición
const LEVERAGE    = parseFloat(args.leverage  || 15);
const DAYS        = parseInt(args.days        || 365);
const DIRECTION   = (args.direction || 'SHORT').toUpperCase();
const EXPORT      = 'export' in args;
const POPULATE    = 'populate' in args;
const END_TS      = args.to ? new Date(args.to).getTime() : Date.now();

// Parámetros BB
const BB_FAST_PER  = parseInt(args['bb-fast-per']  || 4);
const BB_FAST_STD  = parseFloat(args['bb-fast-std'] || 4);
const BB_SLOW_PER  = parseInt(args['bb-slow-per']  || 20);
const BB_SLOW_STD  = parseFloat(args['bb-slow-std'] || 2);
const WICK_MIN_PCT = parseFloat(args['wick-min']    || 0.2);

// Parámetros de salida
const SL_PCT        = parseFloat(args['sl']      || 1);
const TS_ACTIVATION = parseFloat(args['ts-act']  || 2);
const TS_CALLBACK   = parseFloat(args['ts-cb']   || 0.5);
const MAX_CANDLES   = parseInt(args['max-candles'] || 16); // 4h en 15m

// Parámetros Múltiple DCA
const MAX_POS   = parseInt(args['max-pos']    || 5);    // máx posiciones simultáneas
const DCA_STEP  = parseFloat(args['dca-step'] || 0.5);  // % de subida entre entradas DCA (SHORT: sube → mejor)

// Parámetros SMC
const SMC_PIVOT_SIZE = parseInt(args['smc-pivot'] || 3);
const OB_TOLERANCE   = parseFloat(args['ob-tol']  || 0.005);

// ─── API ─────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days) {
  const msPerInterval = { '15m': 900000, '1h': 3600000, '4h': 14400000 };
  const msPerCandle = msPerInterval[interval] || 3600000;
  const total   = Math.ceil(days * 86400000 / msPerCandle);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = END_TS;
  process.stdout.write(`  [${interval}] ${total} velas en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000`;
    if (endTime) url += `&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    process.stdout.write(`  [${interval}] lote ${b+1}/${batches}: ${all.length} velas\r`);
    await new Promise(r => setTimeout(r, 200));
  }
  process.stdout.write('\n');
  return all;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i]-closes[i-1]; if(d>0)ag+=d; else al-=d; }
  ag /= period; al /= period;
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i]-closes[i-1];
    ag = (ag*(period-1)+Math.max(d,0))/period;
    al = (al*(period-1)+Math.max(-d,0))/period;
  }
  return al === 0 ? 100 : 100 - 100/(1+ag/al);
}

function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a,b) => a+b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a,b) => a+(b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std };
}

// ─── SMC ─────────────────────────────────────────────────────────────────────
function smcHighest(v) { return Math.max(...v); }
function smcLowest(v)  { return Math.min(...v); }

function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i-size, i+1).map(c => c.h);
  const lows  = candles.slice(i-size, i+1).map(c => c.l);
  if (candles[i].h > smcHighest(highs.slice(0,-1))) return 0;
  if (candles[i].l < smcLowest(lows.slice(0,-1)))   return 1;
  return -1;
}

function smcTrendContext(pivots) {
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-4);
  let bull = 0, bear = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') bull++;
    if (p.label === 'LL' || p.label === 'LH') bear++;
  }
  if (bull > bear) return 'BULLISH';
  if (bear > bull) return 'BEARISH';
  return 'NEUTRAL';
}

function smcDetectPivots(candles, size) {
  const pivots = [];
  if (candles.length < size * 2 + 1) return pivots;
  let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const curLeg = smcLeg(candles, i, size);
    if (curLeg === -1 || curLeg === prevLeg) continue;
    const type  = curLeg === 0 ? 'high' : 'low';
    const value = type === 'high' ? candles[i].h : candles[i].l;
    let label;
    const lastSame = [...pivots].reverse().find(p => p.type === type);
    if (lastSame) {
      if (type === 'high') label = value > lastSame.level ? 'HH' : 'LH';
      else                 label = value < lastSame.level ? 'LL' : 'HL';
    }
    const trendCtx = smcTrendContext(pivots);
    pivots.push({ level: value, type, label, trendCtx, idx: i, ts: candles[i].ts });
    prevLeg = curLeg;
  }
  return pivots;
}

function smcDetectOrderBlocks(candles, pivots) {
  const obs = [];
  for (let i = 1; i < pivots.length; i++) {
    const prev = pivots[i-1], curr = pivots[i];
    if (prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx-1; j >= 0; j--) {
        if (candles[j].c < candles[j].o) { obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BULLISH', invalidatedAt: null }); break; }
      }
    }
    if (prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      for (let j = curr.idx-1; j >= 0; j--) {
        if (candles[j].c > candles[j].o) { obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BEARISH', invalidatedAt: null }); break; }
      }
    }
  }
  for (const ob of obs) {
    for (let j = 0; j < candles.length; j++) {
      if (candles[j].ts <= ob.ts) continue;
      if (ob.bias === 'BEARISH' && candles[j].c > ob.high) { ob.invalidatedAt = candles[j].ts; break; }
      if (ob.bias === 'BULLISH' && candles[j].c < ob.low)  { ob.invalidatedAt = candles[j].ts; break; }
    }
  }
  return obs;
}

function smcDetectStructureBreaks(pivots) {
  const breaks = [];
  for (let i = 2; i < pivots.length; i++) {
    const curr = pivots[i];
    const trend = curr.trendCtx;
    if (trend === 'NEUTRAL' || !curr.label) continue;
    let type = null, dir = null;
    if (curr.type === 'high' && curr.label === 'HH') { type = trend === 'BULLISH' ? 'BOS' : 'CHoCH'; dir = 'BULLISH'; }
    if (curr.type === 'low'  && curr.label === 'LL') { type = trend === 'BEARISH' ? 'BOS' : 'CHoCH'; dir = 'BEARISH'; }
    if (type) breaks.push({ type, dir, price: curr.level, ts: curr.ts });
  }
  return breaks;
}

function smcCurrentBias(pivots, structureBreaks) {
  if (structureBreaks.length === 0) {
    if (pivots.length < 2) return null;
    const recent = pivots.slice(-6);
    let bull = 0, bear = 0;
    for (const p of recent) {
      if (p.label === 'HH' || p.label === 'HL') bull++;
      if (p.label === 'LL' || p.label === 'LH') bear++;
    }
    return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : null;
  }
  for (let i = structureBreaks.length-1; i >= 0; i--) {
    if (structureBreaks[i].type === 'CHoCH') return structureBreaks[i].dir;
  }
  const recent = structureBreaks.slice(-4);
  let bull = 0, bear = 0;
  for (const sb of recent) { if (sb.dir === 'BULLISH') bull++; else bear++; }
  return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : null;
}

function smcNearOB(price, obs, tolerance, currentTs) {
  for (const ob of obs) {
    if (ob.invalidatedAt && currentTs && ob.invalidatedAt <= currentTs) continue;
    if (price >= ob.low && price <= ob.high) return ob;
    const mid = (ob.high + ob.low) / 2;
    if (Math.abs(price - mid) / price <= tolerance) return ob;
  }
  return null;
}

function calcSMCAtTime(h1Candles, ts, pivotSize, obTolerance, price) {
  const relevant = h1Candles.filter(c => c.ts < ts);
  if (relevant.length < pivotSize * 2 + 1) return null;
  const pivots = smcDetectPivots(relevant, pivotSize);
  const obs    = smcDetectOrderBlocks(relevant, pivots);
  const breaks = smcDetectStructureBreaks(pivots);
  const bias   = smcCurrentBias(pivots, breaks);
  const recentCHoCH = breaks.slice(-3).filter(b => b.type === 'CHoCH');
  const nearOB  = smcNearOB(price, obs, obTolerance, ts);
  return { bias, obs, breaks, recentCHoCH, nearOB };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días (15m + 1h SMC + BTC 4h)...\n`);
  const [raw15m, raw1h, rawBtc4h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS),
    fetchAllKlines(SYMBOL, '1h',  DAYS),
    fetchAllKlines('BTCUSDT', '4h', DAYS),
  ]);
  console.log(`  15m: ${raw15m.length} | 1h: ${raw1h.length} | BTC 4h: ${rawBtc4h.length}\n`);

  const h1Candles  = raw1h.map(k => ({ o:parseFloat(k[1]), h:parseFloat(k[2]), l:parseFloat(k[3]), c:parseFloat(k[4]), ts:parseInt(k[0]) }));
  const btc4h      = rawBtc4h.map(k => ({ o:parseFloat(k[1]), h:parseFloat(k[2]), l:parseFloat(k[3]), c:parseFloat(k[4]), ts:parseInt(k[0]) }));

  function btcBias4h(ts) {
    const rel = btc4h.filter(c => c.ts <= ts).slice(-60);
    if (rel.length < SMC_PIVOT_SIZE*2+1) return 'NEUTRAL';
    const pivots = smcDetectPivots(rel, SMC_PIVOT_SIZE);
    const breaks = smcDetectStructureBreaks(pivots);
    return smcCurrentBias(pivots, breaks);
  }

  const WARMUP = 100;

  function buildTradeFromPos(id, pos, exitIdx, exitPrice, pnl, result, windowId) {
    return {
      id, direction: pos.side, bias: pos.sig.bias, smcDetail: pos.sig.smcDetail,
      entryTime:  Math.floor(pos.entryTs / 1000), entryPrice: pos.entry,
      exitTime:   Math.floor(parseInt(raw15m[exitIdx][0]) / 1000), exitPrice,
      pnl, result, win: pnl > 0,
      windowId, posIdx: pos.posIdx,
      detectorSnapshot: pos.sig.detectorSnapshot,
      claudeResponse: '', claudeDecision: '',
    };
  }

  // ── FASE 1: recopilar señales BB (una por señal, el DCA se simula después) ──
  // Cada señal abre una posición raíz. Dentro del simulador, si el precio sigue
  // subiendo (SHORT) por DCA_STEP%, se abren posiciones adicionales automáticamente.
  const signals = [];

  for (let i = WARMUP; i < raw15m.length - 1; i++) {
    const ts     = parseInt(raw15m[i][0]);
    const closes = raw15m.slice(i-30, i+1).map(k => parseFloat(k[4]));
    const opens  = raw15m.slice(i-30, i+1).map(k => parseFloat(k[1]));
    const highs  = raw15m.slice(i-30, i+1).map(k => parseFloat(k[2]));
    const lows   = raw15m.slice(i-30, i+1).map(k => parseFloat(k[3]));

    const curClose = closes.at(-1), curOpen = opens.at(-1);
    const curHigh  = highs.at(-1),  curLow  = lows.at(-1);
    const range    = curHigh - curLow;

    const bbFastU = calcBB(opens.slice(0,-1),  BB_FAST_PER, BB_FAST_STD);
    const bbSlowU = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD);

    const wickTop = curHigh - Math.max(curClose, curOpen);
    const wickBot = Math.min(curClose, curOpen) - curLow;

    const wantShort = (DIRECTION === 'SHORT' || DIRECTION === 'BOTH')
      && bbFastU && bbSlowU
      && curHigh >= bbFastU.upper && curHigh >= bbSlowU.upper
      && curClose < curOpen && range > 0 && (wickTop/range) >= WICK_MIN_PCT/100;

    const wantLong = (DIRECTION === 'LONG' || DIRECTION === 'BOTH')
      && bbFastU && bbSlowU
      && curLow <= bbFastU.lower && curLow <= bbSlowU.lower
      && curClose > curOpen && range > 0 && (wickBot/range) >= WICK_MIN_PCT/100;

    const side = wantShort ? 'SHORT' : wantLong ? 'LONG' : null;
    if (!side) continue;

    // SMC para snapshot
    const smc       = calcSMCAtTime(h1Candles, ts, SMC_PIVOT_SIZE, OB_TOLERANCE, curClose);
    const bias      = smc?.bias ?? 'NEUTRAL';
    const nearOB    = smc?.nearOB ?? null;
    const recentCHoCH = smc?.recentCHoCH ?? [];
    const obInfo    = nearOB ? `OB@${((nearOB.high+nearOB.low)/2).toFixed(2)}` : 'CHoCH';
    const chochDir  = recentCHoCH.length ? recentCHoCH.at(-1).dir : null;
    const btcBias   = btcBias4h(ts);

    const vols15m   = raw15m.slice(i-20, i+1).map(k => parseFloat(k[5]));
    const avgVol15m = vols15m.slice(0,-1).reduce((a,b)=>a+b,0) / (vols15m.length-1);
    const volRatio  = avgVol15m > 0 ? (vols15m.at(-1)/avgVol15m).toFixed(2) : 'N/A';
    const closesRsi = raw15m.slice(Math.max(0,i-20), i+1).map(k => parseFloat(k[4]));
    const rsiVal    = calcRSI(closesRsi);
    const p24Close  = raw15m[i-96] ? parseFloat(raw15m[i-96][4]) : parseFloat(raw15m[0][4]);
    const pump24h   = ((curClose - p24Close) / p24Close * 100).toFixed(1);
    const obZone    = nearOB ? `${nearOB.low.toFixed(3)}-${nearOB.high.toFixed(3)}` : null;
    const dt        = new Date(ts).toISOString().slice(0,16).replace('T',' ');
    const mechaPct  = side === 'SHORT' ? (wickTop/range*100).toFixed(1) : (wickBot/range*100).toFixed(1);

    const detectorSnapshot =
`[ALERT:${side}:BB_SIGNAL]
sym=${SYMBOL} ts=${dt} price=${curClose.toFixed(3)}
rsi15m=${rsiVal?.toFixed(1) ?? 'N/A'} pump24h=${pump24h}% vol=${volRatio}x
bb_${side.toLowerCase()}=TOUCH mecha=${mechaPct}%
sym_bias=${bias}${obZone ? `\nob_zone=${obZone}` : ''}${chochDir ? ` choch=${chochDir}` : ''}
btc_4h=${btcBias}`;

    signals.push({ idx: i, ts, side, bias, smcDetail: obInfo, entry: curClose, detectorSnapshot });

    // Skip secuencial como en Simple (sin solapamiento entre señales raíz)
    // El DCA se simula dentro de la ventana de cada señal en Fase 2
    i += MAX_CANDLES; // no procesar señales mientras hay una ventana activa
  }

  // ── FASE 2: simular DCA por cada señal raíz ─────────────────────────────────
  //
  // Cada señal abre posición 1. Si el precio sigue subiendo (SHORT) DCA_STEP% por cada nivel,
  // se abren posiciones 2, 3, ... hasta MAX_POS (todas con el mismo capital).
  // SL compartido = SL de la posición más reciente (siempre el más alto para SHORT).
  // TS individual por posición. Si SL hit → todas cierran. Si TS individual → solo esa.

  const trades = [];
  let tradeId = 1;

  for (let sigNum = 0; sigNum < signals.length; sigNum++) {
    const sig = signals[sigNum];
    const windowId = sigNum + 1; // cada señal raíz = una ventana propia

    // Estado de la ventana DCA
    const openPositions = []; // { entry, entryIdx, side, tsActive, tsPeak, notional, posIdx }
    let nextDcaTarget = null; // precio al que se abre la siguiente posición DCA

    const simEnd = Math.min(raw15m.length - 1, sig.idx + MAX_CANDLES);

    for (let i = sig.idx; i <= simEnd; i++) {
      const high  = parseFloat(raw15m[i][2]);
      const lowP  = parseFloat(raw15m[i][3]);
      const close = parseFloat(raw15m[i][4]);

      // Abrir posición (posición 1 en la vela de señal, siguientes en DCA targets)
      const shouldOpen = openPositions.length === 0
        || (openPositions.length < MAX_POS && nextDcaTarget !== null
            && (sig.side === 'SHORT' ? high >= nextDcaTarget : lowP <= nextDcaTarget));

      if (shouldOpen && openPositions.length < MAX_POS) {
        const posIdx  = openPositions.length + 1;
        const entry   = posIdx === 1 ? sig.entry : nextDcaTarget;
        const notional = CAPITAL * LEVERAGE;
        // SL individual — cada posición tiene su propio SL independiente
        const slPrice = sig.side === 'SHORT'
          ? entry * (1 + SL_PCT/100)
          : entry * (1 - SL_PCT/100);

        // Siguiente target DCA
        nextDcaTarget = sig.side === 'SHORT'
          ? entry * (1 + DCA_STEP/100)
          : entry * (1 - DCA_STEP/100);

        openPositions.push({
          sig, entry, side: sig.side, slPrice, tsActive: false, tsPeak: entry,
          openIdx: i, posIdx, notional,
          entryTs: posIdx === 1 ? sig.ts : parseInt(raw15m[i][0]),
        });
      }

      if (openPositions.length === 0) continue;
      const side = openPositions[0].side;

      // Verificar SL + TS individual + MAX_TIME por posición (totalmente independiente)
      const remaining = [];
      for (const pos of openPositions) {
        const candlesOpen = i - pos.openIdx;

        // SL individual
        const slHit = side === 'SHORT' ? high >= pos.slPrice : lowP <= pos.slPrice;
        if (slHit) {
          const pnl = side === 'SHORT'
            ? (pos.entry - pos.slPrice) / pos.entry * pos.notional
            : (pos.slPrice - pos.entry) / pos.entry * pos.notional;
          trades.push(buildTradeFromPos(tradeId++, pos, i, pos.slPrice, pnl, 'SL', windowId));
          continue;
        }

        if (candlesOpen >= MAX_CANDLES) {
          const pnl = side === 'SHORT'
            ? (pos.entry - close) / pos.entry * pos.notional
            : (close - pos.entry) / pos.entry * pos.notional;
          trades.push(buildTradeFromPos(tradeId++, pos, i, close, pnl, 'MAX_TIME', windowId));
          continue;
        }
        const profit = side === 'SHORT'
          ? (pos.entry - close) / pos.entry * 100
          : (close - pos.entry) / pos.entry * 100;
        if (profit >= TS_ACTIVATION) pos.tsActive = true;
        if (pos.tsActive) {
          if (side === 'SHORT') { if (close < pos.tsPeak) pos.tsPeak = close; }
          else                  { if (close > pos.tsPeak) pos.tsPeak = close; }
          const tsStop = side === 'SHORT'
            ? pos.tsPeak * (1 + TS_CALLBACK/100)
            : pos.tsPeak * (1 - TS_CALLBACK/100);
          const tsHit = side === 'SHORT' ? high >= tsStop : lowP <= tsStop;
          if (tsHit) {
            const pnl = side === 'SHORT'
              ? (pos.entry - tsStop) / pos.entry * pos.notional
              : (tsStop - pos.entry) / pos.entry * pos.notional;
            trades.push(buildTradeFromPos(tradeId++, pos, i, tsStop, pnl, 'TS', windowId));
            continue;
          }
        }
        remaining.push(pos);
      }
      openPositions.length = 0;
      openPositions.push(...remaining);
      if (openPositions.length === 0) break;
    }

    // Posiciones abiertas al final de la simulación
    const simEndIdx = Math.min(raw15m.length - 1, simEnd);
    const exitClose = parseFloat(raw15m[simEndIdx][4]);
    for (const pos of openPositions) {
      const pnl = pos.side === 'SHORT'
        ? (pos.entry - exitClose) / pos.entry * pos.notional
        : (exitClose - pos.entry) / pos.entry * pos.notional;
      trades.push(buildTradeFromPos(tradeId++, pos, simEndIdx, exitClose, pnl, 'MAX_TIME', windowId));
    }
  }

  // Ordenar por tiempo de entrada
  trades.sort((a, b) => a.entryTime - b.entryTime);

  // ── Reporte ────────────────────────────────────────────────────────────────
  const total  = trades.length;
  const wins   = trades.filter(t => t.pnl > 0).length;
  const losses = total - wins;
  const totalPnl = trades.reduce((a,t) => a+t.pnl, 0);
  const avgWin   = wins   ? trades.filter(t=>t.pnl>0).reduce((a,t)=>a+t.pnl,0)/wins   : 0;
  const avgLoss  = losses ? Math.abs(trades.filter(t=>t.pnl<=0).reduce((a,t)=>a+t.pnl,0)/losses) : 0;
  const wr       = total  ? (wins/total*100).toFixed(1) : 0;
  const rr       = avgLoss > 0 ? (avgWin/avgLoss).toFixed(2) : '∞';

  const shorts   = trades.filter(t=>t.direction==='SHORT');
  const bySL     = trades.filter(t=>t.result==='SL').length;
  const byTS     = trades.filter(t=>t.result==='TS').length;
  const byMAX    = trades.filter(t=>t.result==='MAX_TIME').length;

  const winIds    = [...new Set(trades.map(t=>t.windowId))];
  const byWindow  = {};
  trades.forEach(t => { byWindow[t.windowId] = (byWindow[t.windowId]||0)+1; });
  const multiWins = Object.values(byWindow).filter(c=>c>1).length;
  const avgPerWin = winIds.length ? (total/winIds.length).toFixed(2) : 0;
  const maxPerWin = winIds.length ? Math.max(...Object.values(byWindow)) : 0;

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Colibrí Múltiple DCA | ${SYMBOL} | ${DAYS}d
 $${CAPITAL} × ${LEVERAGE}x | SL ±${SL_PCT}% compartido | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}%
 DCA step: ${DCA_STEP}% | Max posiciones: ${MAX_POS} | Max velas: ${MAX_CANDLES}
══════════════════════════════════════════════════════════════════════

 Señales raíz: ${signals.length} | Posiciones totales: ${total}
 Ventanas con DCA (2+ pos): ${multiWins} de ${winIds.length} (${(multiWins/winIds.length*100).toFixed(1)}%)
 Avg pos/ventana: ${avgPerWin} | Max pos en una ventana: ${maxPerWin}
 Shorts: ${shorts.length}

 Salidas: SL ${bySL} | TS ${byTS} | MAX_TIME ${byMAX}
 Win rate: ${wr}% | PnL total: $${totalPnl.toFixed(2)}
 Avg win: $${avgWin.toFixed(2)} | Avg loss: $${avgLoss.toFixed(2)} | R:R ${rr}
══════════════════════════════════════════════════════════════════════
`);

  if (!EXPORT) return;

  // ── Export ─────────────────────────────────────────────────────────────────
  const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
  fs.mkdirSync(outDir, { recursive: true });

  // Convertir trades al formato del frontend (igual que simple pero con windowId y posIdx)
  const exportTrades = trades.map((t, idx) => ({
    id:               idx + 1,
    direction:        t.direction,
    bias:             t.bias,
    smcDetail:        t.smcDetail,
    entryTime:        t.entryTime,
    entryPrice:       t.entryPrice,
    exitTime:         t.exitTime,
    exitPrice:        t.exitPrice,
    tpPrice:          -1, // sin TP fijo
    slPrice:          t.direction === 'SHORT' ? t.entryPrice * (1 + SL_PCT/100) : t.entryPrice * (1 - SL_PCT/100),
    liqPrice:         t.direction === 'SHORT' ? t.entryPrice * (1 + 100/LEVERAGE) : t.entryPrice * (1 - 100/LEVERAGE),
    liqDistancePct:   (100/LEVERAGE).toFixed(1),
    result:           t.result,
    pnl:              t.pnl,
    win:              t.pnl > 0,
    capitalUsed:      CAPITAL,
    windowId:         t.windowId,
    posIdx:           t.posIdx,
    detectorSnapshot: t.detectorSnapshot,
    claudeResponse:   t.claudeResponse || '',
    claudeDecision:   t.claudeDecision || '',
  }));

  const exportJson = {
    symbol: SYMBOL, mode: 'colibri-multi',
    generatedAt: Date.now(),
    params: { sl: SL_PCT, leverage: LEVERAGE, capital: CAPITAL, maxCandles: MAX_CANDLES, maxPos: MAX_POS, dcaStep: DCA_STEP },
    trades: exportTrades,
    orderBlocks: [],
    structureBreaks: [],
  };

  const tradesFile = `smcbb-${SYMBOL}-colibri-multi-trades.json`;
  fs.writeFileSync(path.join(outDir, tradesFile), JSON.stringify(exportJson, null, 2));
  console.log(`✅ Exportado: ${tradesFile} → ${outDir}`);

  if (POPULATE) {
    console.log('\n⚙️  Corriendo populate-claude-responses (modo colibri-multi)...\n');
    const { execSync } = require('child_process');
    const populateScript = path.join(__dirname, 'populate-claude-responses.cjs');
    execSync(`node "${populateScript}" --symbol=${SYMBOL} --mode=colibri-multi`, { stdio: 'inherit' });
  }
}


main().catch(e => { console.error(e); process.exit(1); });
