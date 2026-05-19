'use strict';
/**
 * halcon-backtest-ts.cjs — Backtest Halcón con simulación de Trailing Stop
 *
 * Compara tres estrategias de salida con las mismas señales mecánicas:
 *   A) BASELINE  — TP/SL fijo (sin TS)
 *   B) TS1+TP    — TS al 40% del recorrido + TP fijo intacto (gana quien llega primero)
 *   C) TS1+TS2   — TS cascade: TS1 al 40%, TS2 al 65% (sin TP fijo)
 *
 * Callbacks proporcionales a distPct (igual que CallbackStrategyService):
 *   ts1 = distPct × 0.45 × rsiMult   (factor ajustado en prod 2026-05-19)
 *   ts2 = distPct × 0.25
 *
 * Uso:
 *   node halcon-backtest-ts.cjs --symbol=SOLUSDT --days=365
 *   node halcon-backtest-ts.cjs --symbol=SOLUSDT --days=365 --direction=SHORT
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../../build/.env') });

const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);

const SYMBOL    = args.symbol    || 'SOLUSDT';
const DAYS      = parseInt(args.days      || 365);
const CAPITAL   = parseFloat(args.capital || 100);
const LEVERAGE  = parseInt(args.leverage  || 12);
const TP_PCT    = parseFloat(args.tp      || 4.0);
const SL_PCT    = parseFloat(args.sl      || 2.0);
const DIRECTION = (args.direction || 'BOTH').toUpperCase();
const END_TS    = args.to ? new Date(args.to).getTime() : Date.now();

// Milestones del cascade (fracción del recorrido entry→TP)
const M40 = 0.40;  // TP_ZONE — activa TS1
const M65 = 0.65;  // STEP2   — activa TS2 (solo variante C)

// Signal params (idénticos a halcon.service.ts y halcon-backtest.cjs)
const BB_FAST_PER  = 4;  const BB_FAST_STD  = 4;
const BB_SLOW_PER  = 20; const BB_SLOW_STD  = 2;
const WICK_MIN_PCT = 0.002;
const SMC_PIVOT    = 5;
const OB_TOLERANCE = 0.01;
const CANDLES_1H   = 150;
const BTC_1H       = 60;

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days, endTs) {
  const msPerCandle = interval === '15m' ? 15 * 60000 : 60 * 60000;
  const startMs = endTs - days * 86400000;
  let all = []; let currentEnd = endTs;
  while (true) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1500&endTime=${currentEnd}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    const firstTs = batch[0][0];
    if (firstTs <= startMs) break;
    currentEnd = firstTs - 1;
    await new Promise(r => setTimeout(r, 200));
  }
  return all
    .filter(k => k[0] >= startMs && k[0] <= endTs)
    .map(k => ({ ts: Math.floor(k[0]/1000), o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), vol: parseFloat(k[5]) }));
}

// ─── Indicadores ─────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a, b) => a + b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a, b) => a + (b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std, mean };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i-1]; if (d > 0) ag += d; else al -= d; }
  ag /= period; al /= period;
  for (let i = period+1; i < closes.length; i++) { const d = closes[i] - closes[i-1]; ag = (ag*(period-1)+Math.max(d,0))/period; al = (al*(period-1)+Math.max(-d,0))/period; }
  return al === 0 ? 100 : 100 - 100/(1+ag/al);
}

function avgVol(vols, n = 20) { const s = vols.slice(-n); return s.reduce((a,b) => a+b, 0)/s.length; }

// ─── SMC ─────────────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const hs = candles.slice(i-size, i+1).map(c => c.h);
  const ls = candles.slice(i-size, i+1).map(c => c.l);
  if (candles[i].h > Math.max(...hs.slice(0,-1))) return 0;
  if (candles[i].l < Math.min(...ls.slice(0,-1))) return 1;
  return -1;
}

function smcPivots(candles, size) {
  const pivots = []; let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const leg = smcLeg(candles, i, size);
    if (leg === -1 || leg === prevLeg) continue;
    const type  = leg === 0 ? 'high' : 'low';
    const level = type === 'high' ? candles[i].h : candles[i].l;
    const last  = [...pivots].reverse().find(p => p.type === type);
    let label;
    if (last) label = type === 'high' ? (level > last.level ? 'HH' : 'LH') : (level < last.level ? 'LL' : 'HL');
    pivots.push({ level, type, label, idx: i, ts: candles[i].ts });
    prevLeg = leg;
  }
  return pivots;
}

function smcBias(pivots) {
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-6);
  let b = 0, r = 0;
  for (const p of recent) { if (p.label==='HH'||p.label==='HL') b++; if (p.label==='LL'||p.label==='LH') r++; }
  if (b > r) return 'BULLISH'; if (r > b) return 'BEARISH';
  const last = [...pivots].reverse().find(p => p.label);
  if (!last) return 'NEUTRAL';
  return (last.label==='HH'||last.label==='HL') ? 'BULLISH' : 'BEARISH';
}

function smcActiveOB(candles, pivots, price, side) {
  for (let i = pivots.length-1; i >= 1; i--) {
    const prev = pivots[i-1], curr = pivots[i];
    const checkShort = side==='SHORT' && prev.type==='high' && curr.type==='low' && curr.label==='LL';
    const checkLong  = side==='LONG'  && prev.type==='low'  && curr.type==='high' && curr.label==='HH';
    if (checkShort || checkLong) {
      for (let j = curr.idx-1; j >= Math.max(0, curr.idx-10); j--) {
        const c = candles[j];
        const isBullish = c && c.c > c.o;
        const isBearish = c && c.c < c.o;
        if ((checkShort && isBullish) || (checkLong && isBearish)) {
          const ob = { high: c.h, low: c.l };
          const mid = (ob.high+ob.low)/2;
          if (Math.abs(price-mid)/price <= OB_TOLERANCE || (price >= ob.low && price <= ob.high)) return ob;
        }
      }
    }
  }
  return null;
}

function smcLastCHoCH(pivots, side) {
  for (let i = pivots.length-1; i >= 2; i--) {
    const curr = pivots[i];
    if (!curr.label) continue;
    if (side==='SHORT' && curr.type==='low'  && curr.label==='LL') return curr.level;
    if (side==='LONG'  && curr.type==='high' && curr.label==='HH') return curr.level;
  }
  return null;
}

// ─── Callbacks proporcionales (misma lógica que CallbackStrategyService) ─────
function rsiMultiplier(rsi) {
  if (rsi < 30) return 1.3;
  if (rsi < 40) return 1.15;
  if (rsi < 50) return 1.0;
  return 0.9;
}

function clamp(v) { return Math.min(10, Math.max(0.1, Math.round(v*10)/10)); }

function calcCallbacks(entry, tp, rsi) {
  const distPct = Math.abs(entry - tp) / entry * 100;
  return {
    ts1: clamp(distPct * 0.45 * rsiMultiplier(rsi)),
    ts2: clamp(distPct * 0.25),
  };
}

// ─── Simulaciones ─────────────────────────────────────────────────────────────

/**
 * A) BASELINE — TP/SL fijo, sin trailing stop.
 */
function simulateBaseline(candles, entryIdx, direction, entry, tp, sl) {
  for (let i = entryIdx+1; i < candles.length; i++) {
    const { h, l } = candles[i];
    if (direction === 'SHORT') {
      if (l <= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
      if (h >= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };
    } else {
      if (h >= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
      if (l <= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };
    }
  }
  return { outcome: 'TIMEOUT', exit: candles[candles.length-1].c, bars: candles.length-entryIdx };
}

/**
 * B) TS1+TP — Un solo TS al milestone 40%, TP fijo se mantiene.
 * Gana quien llega primero: si precio sigue la tendencia → TP. Si rebota → TS.
 *
 * Modelo del trailing stop vela a vela:
 *   - El TS se activa cuando el precio cruza el milestone m40
 *   - Desde activación, el trigger sube/baja con el precio favorables (SHORT: sigue mínimos)
 *   - Si precio rebota callbackRate% desde el mínimo → TS dispara
 */
function simulateTS1TP(candles, entryIdx, direction, entry, tp, sl, ts1Callback) {
  const distTotal = Math.abs(entry - tp);
  const m40price  = direction === 'SHORT' ? entry - distTotal*M40 : entry + distTotal*M40;

  let tsActive    = false;
  let tsBestPrice = 0;  // SHORT: mínimo alcanzado | LONG: máximo alcanzado

  for (let i = entryIdx+1; i < candles.length; i++) {
    const { h, l } = candles[i];

    // ── Chequear SL primero ──
    if (direction === 'SHORT' && h >= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };
    if (direction === 'LONG'  && l <= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };

    // ── Activar TS si precio cruza m40 ──
    if (!tsActive) {
      if (direction === 'SHORT' && l <= m40price) { tsActive = true; tsBestPrice = l; }
      if (direction === 'LONG'  && h >= m40price) { tsActive = true; tsBestPrice = h; }
    }

    if (tsActive) {
      // Actualizar mejor precio alcanzado
      if (direction === 'SHORT') tsBestPrice = Math.min(tsBestPrice, l);
      else                       tsBestPrice = Math.max(tsBestPrice, h);

      // Calcular trigger del TS
      const tsTrigger = direction === 'SHORT'
        ? tsBestPrice * (1 + ts1Callback/100)
        : tsBestPrice * (1 - ts1Callback/100);

      // TS dispara si precio toca el trigger
      if (direction === 'SHORT' && h >= tsTrigger) return { outcome: 'TS1', exit: tsTrigger, bars: i-entryIdx };
      if (direction === 'LONG'  && l <= tsTrigger) return { outcome: 'TS1', exit: tsTrigger, bars: i-entryIdx };

      // TP fijo sigue activo — gana quien llegue primero
      if (direction === 'SHORT' && l <= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
      if (direction === 'LONG'  && h >= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
    } else {
      // TS no activo — TP/SL normales
      if (direction === 'SHORT' && l <= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
      if (direction === 'LONG'  && h >= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
    }
  }
  return { outcome: 'TIMEOUT', exit: candles[candles.length-1].c, bars: candles.length-entryIdx };
}

/**
 * C) TS1+TS2 — Cascade de dos trailing stops, sin TP fijo.
 *   TS1 activa en m40, TS2 activa en m65 (reemplaza TS1, callback más ajustado).
 */
function simulateTS1TS2(candles, entryIdx, direction, entry, tp, sl, ts1Callback, ts2Callback) {
  const distTotal  = Math.abs(entry - tp);
  const m40price   = direction === 'SHORT' ? entry - distTotal*M40 : entry + distTotal*M40;
  const m65price   = direction === 'SHORT' ? entry - distTotal*M65 : entry + distTotal*M65;

  let tsLevel      = 0;  // 0=sin TS, 1=TS1, 2=TS2
  let tsBestPrice  = 0;
  let activeCallback = 0;

  for (let i = entryIdx+1; i < candles.length; i++) {
    const { h, l } = candles[i];

    if (direction === 'SHORT' && h >= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };
    if (direction === 'LONG'  && l <= sl) return { outcome: 'SL', exit: sl, bars: i-entryIdx };

    // Activar/escalar TS
    if (tsLevel < 2) {
      if (direction === 'SHORT' && l <= m65price) {
        if (tsLevel === 0) tsBestPrice = l;
        else tsBestPrice = Math.min(tsBestPrice, l);
        tsLevel = 2; activeCallback = ts2Callback;
      } else if (tsLevel < 1 && direction === 'SHORT' && l <= m40price) {
        tsLevel = 1; tsBestPrice = l; activeCallback = ts1Callback;
      }
      if (direction === 'LONG' && h >= m65price) {
        if (tsLevel === 0) tsBestPrice = h;
        else tsBestPrice = Math.max(tsBestPrice, h);
        tsLevel = 2; activeCallback = ts2Callback;
      } else if (tsLevel < 1 && direction === 'LONG' && h >= m40price) {
        tsLevel = 1; tsBestPrice = h; activeCallback = ts1Callback;
      }
    }

    if (tsLevel > 0) {
      if (direction === 'SHORT') tsBestPrice = Math.min(tsBestPrice, l);
      else                       tsBestPrice = Math.max(tsBestPrice, h);

      const tsTrigger = direction === 'SHORT'
        ? tsBestPrice * (1 + activeCallback/100)
        : tsBestPrice * (1 - activeCallback/100);

      const label = tsLevel === 1 ? 'TS1' : 'TS2';
      if (direction === 'SHORT' && h >= tsTrigger) return { outcome: label, exit: tsTrigger, bars: i-entryIdx };
      if (direction === 'LONG'  && l <= tsTrigger) return { outcome: label, exit: tsTrigger, bars: i-entryIdx };
    } else {
      // Sin TS activo aún — TP fijo alcanzable
      if (direction === 'SHORT' && l <= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
      if (direction === 'LONG'  && h >= tp) return { outcome: 'TP', exit: tp, bars: i-entryIdx };
    }
  }
  return { outcome: 'TIMEOUT', exit: candles[candles.length-1].c, bars: candles.length-entryIdx };
}

// ─── Stats helper ──────────────────────────────────────────────────────────────
function stats(trades, label, notional) {
  const total = trades.length;
  if (!total) return;
  const pnlArr  = trades.map(t => t.pnl);
  const pnlSum  = pnlArr.reduce((a,b) => a+b, 0);
  const wins    = trades.filter(t => t.pnl > 0).length;
  const wr      = (wins/total*100).toFixed(1);
  const avgPnl  = (pnlSum/total).toFixed(2);
  const maxDD   = Math.min(...pnlArr).toFixed(2);
  const maxWin  = Math.max(...pnlArr).toFixed(2);

  // Contar outcomes
  const outcomes = {};
  for (const t of trades) outcomes[t.outcome] = (outcomes[t.outcome]||0)+1;
  const outcomeStr = Object.entries(outcomes).map(([k,v]) => `${k}:${v}`).join(' | ');

  console.log(`\n  ── ${label} ${'─'.repeat(Math.max(0,38-label.length))}`);
  console.log(`  Trades: ${total} | WR: ${wr}% | PnL: ${pnlSum>=0?'+':''}$${pnlSum.toFixed(2)} | avg: ${avgPnl>=0?'+':''}$${avgPnl}`);
  console.log(`  Max win: +$${maxWin} | Max loss: $${maxDD}`);
  console.log(`  Outcomes: ${outcomeStr}`);
}

// ─── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nHalcón TS Backtest — ${SYMBOL} | ${DAYS}d | TP ${TP_PCT}% SL ${SL_PCT}% ${LEVERAGE}x | ${DIRECTION}`);
  console.log('Descargando velas...');

  const [candles15m, candlesBtc1h, candles1h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS, END_TS),
    fetchAllKlines('BTCUSDT', '1h', DAYS, END_TS),
    fetchAllKlines(SYMBOL, '1h', DAYS, END_TS),
  ]);

  console.log(`  15m: ${candles15m.length} | 1h sym: ${candles1h.length} | 1h BTC: ${candlesBtc1h.length}`);

  const tradesA = [], tradesB = [], tradesC = [];
  const minIdx = Math.max(BB_SLOW_PER+2, SMC_PIVOT*2+1);

  for (let i = minIdx; i < candles15m.length-1; i++) {
    const cur    = candles15m[i];
    const opens  = candles15m.slice(0, i).map(k => k.o);
    const closes = candles15m.slice(0, i).map(k => k.c);

    const bbFast = calcBB(opens.slice(-BB_FAST_PER-1), BB_FAST_PER, BB_FAST_STD);
    const bbSlow = calcBB(closes.slice(-BB_SLOW_PER-1), BB_SLOW_PER, BB_SLOW_STD);
    if (!bbFast || !bbSlow) continue;

    const range    = cur.h - cur.l;
    const wickTop  = cur.h - Math.max(cur.c, cur.o);
    const wickBot  = Math.min(cur.c, cur.o) - cur.l;
    const isBear   = cur.c < cur.o;
    const isBull   = cur.c > cur.o;

    const bbShort = cur.h >= bbFast.upper && cur.h >= bbSlow.upper && isBear && range > 0 && wickTop/range >= WICK_MIN_PCT;
    const bbLong  = cur.l <= bbFast.lower && cur.l <= bbSlow.lower && isBull && range > 0 && wickBot/range >= WICK_MIN_PCT;

    const direction = bbShort && (DIRECTION==='SHORT'||DIRECTION==='BOTH') ? 'SHORT'
                    : bbLong  && (DIRECTION==='LONG' ||DIRECTION==='BOTH') ? 'LONG'
                    : null;
    if (!direction) continue;

    const curTs    = cur.ts;
    const h1slice  = candles1h.filter(k => k.ts <= curTs).slice(-CANDLES_1H);
    const pivots1h = smcPivots(h1slice, SMC_PIVOT);
    const smcBias1h = smcBias(pivots1h);
    const obActive  = smcActiveOB(h1slice, pivots1h, cur.c, direction);
    const choch     = smcLastCHoCH(pivots1h, direction);
    const btcSlice  = candlesBtc1h.filter(k => k.ts <= curTs).slice(-BTC_1H);
    const btcBias1h = smcBias(smcPivots(btcSlice, SMC_PIVOT));

    const rsi15m   = calcRSI(closes.slice(-20));
    const vol20avg = avgVol(candles15m.slice(Math.max(0,i-20), i).map(k => k.vol));
    const volRatio = vol20avg > 0 ? cur.vol/vol20avg : 0;

    const entry  = cur.c;
    const tp     = direction === 'SHORT' ? entry*(1-TP_PCT/100) : entry*(1+TP_PCT/100);
    const sl     = direction === 'SHORT' ? entry*(1+SL_PCT/100) : entry*(1-SL_PCT/100);
    const notional = CAPITAL * LEVERAGE;
    const { ts1, ts2 } = calcCallbacks(entry, tp, rsi15m);

    const meta = { ts: new Date(cur.ts*1000).toISOString(), symbol: SYMBOL, direction, entry, tp, sl, rsi15m: +rsi15m.toFixed(1), volRatio: +volRatio.toFixed(2), smcBias1h, btcBias: btcBias1h, obPresent: !!obActive, choch: choch??null, ts1Calc: ts1, ts2Calc: ts2 };

    // Correr las tres simulaciones sobre las mismas velas
    const simA = simulateBaseline(candles15m, i, direction, entry, tp, sl);
    const simB = simulateTS1TP   (candles15m, i, direction, entry, tp, sl, ts1);
    const simC = simulateTS1TS2  (candles15m, i, direction, entry, tp, sl, ts1, ts2);

    function pnl(sim) {
      const delta = direction === 'SHORT' ? (entry-sim.exit)/entry*100 : (sim.exit-entry)/entry*100;
      return parseFloat((delta/100*notional).toFixed(2));
    }

    tradesA.push({ ...meta, outcome: simA.outcome, exit: simA.exit, bars: simA.bars, pnl: pnl(simA) });
    tradesB.push({ ...meta, outcome: simB.outcome, exit: simB.exit, bars: simB.bars, pnl: pnl(simB) });
    tradesC.push({ ...meta, outcome: simC.outcome, exit: simC.exit, bars: simC.bars, pnl: pnl(simC) });

    // Avanzar hasta el cierre del trade más largo (para no superponer señales)
    const maxBars = Math.max(simA.bars, simB.bars, simC.bars);
    if (maxBars > 0) {
      const closeTs = cur.ts + maxBars*15*60;
      while (i+1 < candles15m.length && candles15m[i+1].ts <= closeTs) i++;
    }
  }

  const notional = CAPITAL * LEVERAGE;
  console.log(`\n${'═'.repeat(55)}`);
  console.log(` RESULTADOS — ${SYMBOL} ${DAYS}d | ${LEVERAGE}x | TP ${TP_PCT}% SL ${SL_PCT}%`);
  console.log(`${'═'.repeat(55)}`);

  stats(tradesA, 'A) BASELINE  — TP/SL fijo', notional);
  stats(tradesB, 'B) TS1 + TP  — TS al 40% + TP intacto', notional);
  stats(tradesC, 'C) TS1 + TS2 — cascade sin TP fijo', notional);

  // Comparativa por dirección si hay ambas
  for (const dir of ['SHORT', 'LONG']) {
    const a = tradesA.filter(t => t.direction===dir);
    const b = tradesB.filter(t => t.direction===dir);
    const c = tradesC.filter(t => t.direction===dir);
    if (!a.length) continue;
    console.log(`\n  ── ${dir} only ──────────────────────────────────`);
    console.log(`  A) WR: ${(a.filter(t=>t.pnl>0).length/a.length*100).toFixed(1)}%  PnL: $${a.reduce((s,t)=>s+t.pnl,0).toFixed(2)}`);
    console.log(`  B) WR: ${(b.filter(t=>t.pnl>0).length/b.length*100).toFixed(1)}%  PnL: $${b.reduce((s,t)=>s+t.pnl,0).toFixed(2)}`);
    console.log(`  C) WR: ${(c.filter(t=>t.pnl>0).length/c.length*100).toFixed(1)}%  PnL: $${c.reduce((s,t)=>s+t.pnl,0).toFixed(2)}`);
  }

  console.log(`\n${'═'.repeat(55)}\n`);

  if (args.export) {
    const outDir = path.resolve(__dirname, '../results');
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `halcon-ts-${SYMBOL}-${DAYS}d.json`);
    fs.writeFileSync(file, JSON.stringify({ tradesA, tradesB, tradesC }, null, 2));
    console.log(`✅ Exportado → ${file}\n`);
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
