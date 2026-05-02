'use strict';
/**
 * detector-v2.cjs — Detector continuo Pilar 2 (LONG + SHORT)
 *
 * Corre como cron cada 5min. Detecta señales BB + SMC y envía alertas compactas
 * a Claude para que evalúe el momentum real. Claude solo se activa cuando hay
 * señal concreta — el detector hace el trabajo de filtro mecánico.
 *
 * MODOS DE OPERACIÓN:
 *   Normal    → busca señal BB+SMC en ambos lados
 *   Condicional → Claude dejó una regla en el state file; el detector la evalúa
 *                 y re-alerta a Claude cuando se cumple (ej: "RSI cruce >72")
 *
 * SALIDAS stdout (Claude Code Monitor escucha):
 *   [TICK]                    → chequeo normal sin señal, Claude no actúa
 *   [ALERT:SHORT:BB_SIGNAL]   → señal SHORT detectada — Claude analiza
 *   [ALERT:LONG:BB_SIGNAL]    → señal LONG detectada — Claude analiza
 *   [ALERT:CONDITIONAL_MET]   → regla condicional de Claude se cumplió
 *
 * State file (Claude escribe, detector lee):
 *   scripts/monitor/detector-v2-state.json
 *   {
 *     "mode": "conditional",
 *     "symbol": "SOLUSDT",
 *     "condition": "RSI_CROSS_ABOVE:72" | "RSI_CROSS_BELOW:30" | "PRICE_ABOVE:X" | "PRICE_BELOW:X",
 *     "expires_ts": 1234567890,   ← timestamp Unix ms, después se vuelve a normal
 *     "context": "..."            ← contexto que Claude dejó para sí mismo al reactivarse
 *   }
 *
 * Uso:
 *   node detector-v2.cjs --symbol=SOLUSDT
 *   node detector-v2.cjs --symbol=SOLUSDT --interval=5 --mode=once
 *
 * --mode=once: corre una vez y termina (útil para testear o para cron externo)
 * Sin --mode: loop continuo con sleep de --interval minutos
 */

const https  = require('https');
const http   = require('http');
const path   = require('path');
const fs     = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── Parámetros CLI ──────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL     = argv.symbol   || 'SOLUSDT';
const INTERVAL   = parseInt(argv.interval || 5); // minutos
const RUN_ONCE   = argv.mode === 'once';
const STATE_FILE = path.resolve(__dirname, 'detector-v2-state.json');
const MOTOR_PORT = parseInt(argv['motor-port'] || 7331);

// ─── Motor HTTP client ────────────────────────────────────────────────────────
function postToMotor(payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: 'localhost',
        port: MOTOR_PORT,
        path: '/signal/register',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ ok: res.statusCode < 300, status: res.statusCode, body: d }));
      }
    );
    req.on('error', () => resolve({ ok: false, status: 0, body: 'motor_offline' }));
    req.write(body);
    req.end();
  });
}

// ─── Parámetros de detección ──────────────────────────────────────────────────
// BB Double — igual que modelo backtest
const BB_FAST_PER = 4;  const BB_FAST_STD = 4;   // open source
const BB_SLOW_PER = 20; const BB_SLOW_STD = 2;   // close source
const WICK_MIN_PCT = 0.2;  // % mínimo de mecha respecto al rango de la vela

// SMC
const SMC_PIVOT_SIZE = 5;
const OB_TOLERANCE   = 0.01; // 1%

// Lookback para cálculo de indicadores
const CANDLES_NEEDED = 120; // 15m velas para warmup suficiente
const BTC_H1_NEEDED  = 60;  // 1h velas BTC para bias
const SYM_H1_NEEDED  = 150; // 1h velas símbolo para SMC bias (más pivots = bias real)

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath, host = 'fapi.binance.com') {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: host, path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function getKlines(symbol, interval, limit) {
  const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  return fetchJSON(url);
}

async function getFundingRate(symbol) {
  try {
    const data = await fetchJSON(`/fapi/v1/fundingRate?symbol=${symbol}&limit=1`);
    return data.length ? parseFloat(data[0].fundingRate) * 100 : null;
  } catch { return null; }
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a,b) => a+b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a,b) => a+(b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std, mean };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag*(period-1) + Math.max(d,0)) / period;
    al = (al*(period-1) + Math.max(-d,0)) / period;
  }
  return al === 0 ? 100 : 100 - 100/(1 + ag/al);
}

function avgVol(vols, n = 20) {
  if (vols.length < n) return vols.reduce((a,b)=>a+b,0)/vols.length;
  return vols.slice(-n).reduce((a,b)=>a+b,0)/n;
}

// ─── SMC compacto ─────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i-size, i+1).map(c => c.h);
  const lows  = candles.slice(i-size, i+1).map(c => c.l);
  if (candles[i].h > Math.max(...highs.slice(0,-1))) return 0;
  if (candles[i].l < Math.min(...lows.slice(0,-1)))  return 1;
  return -1;
}

function smcDetectPivots(candles, size) {
  const pivots = []; let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const leg = smcLeg(candles, i, size);
    if (leg === -1 || leg === prevLeg) continue;
    const type = leg === 0 ? 'high' : 'low';
    const val  = type === 'high' ? candles[i].h : candles[i].l;
    const last = [...pivots].reverse().find(p => p.type === type);
    let label;
    if (last) label = type === 'high' ? (val > last.level ? 'HH' : 'LH') : (val < last.level ? 'LL' : 'HL');
    const recent = pivots.slice(-4);
    let b=0,r=0; for(const p of recent){if(p.label==='HH'||p.label==='HL')b++;if(p.label==='LL'||p.label==='LH')r++;}
    const trendCtx = b>r?'BULLISH':r>b?'BEARISH':'NEUTRAL';
    pivots.push({ level: val, type, label, trendCtx, idx: i, ts: candles[i].ts });
    prevLeg = leg;
  }
  return pivots;
}

function smcBias(pivots) {
  if (pivots.length < 4) return null;
  const recent = pivots.slice(-6);
  let b=0, r=0;
  for (const p of recent) {
    if (p.label==='HH'||p.label==='HL') b++;
    if (p.label==='LL'||p.label==='LH') r++;
  }
  if (b > r) return 'BULLISH';
  if (r > b) return 'BEARISH';
  // Empate: tiebreaker por último pivot con label — el movimiento más reciente define el bias
  const last = [...pivots].reverse().find(p => p.label);
  if (!last) return null;
  return (last.label === 'HH' || last.label === 'HL') ? 'BULLISH' : 'BEARISH';
}

function smcFindActiveOB(candles, pivots, currentPrice, side) {
  // Para SHORT: busca último OB bearish (vela alcista antes de LL)
  // Para LONG: busca último OB bullish (vela bajista antes de HH)
  for (let i = pivots.length - 1; i >= 1; i--) {
    const prev = pivots[i-1], curr = pivots[i];
    if (side === 'SHORT' && prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      // Buscar última vela alcista antes del LL
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        if (candles[j].c > candles[j].o) {
          const ob = { high: candles[j].h, low: candles[j].l, bias: 'BEARISH', ts: candles[j].ts };
          const mid = (ob.high + ob.low) / 2;
          if (Math.abs(currentPrice - mid) / currentPrice <= OB_TOLERANCE ||
              (currentPrice >= ob.low && currentPrice <= ob.high)) return ob;
        }
      }
    }
    if (side === 'LONG' && prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        if (candles[j].c < candles[j].o) {
          const ob = { high: candles[j].h, low: candles[j].l, bias: 'BULLISH', ts: candles[j].ts };
          const mid = (ob.high + ob.low) / 2;
          if (Math.abs(currentPrice - mid) / currentPrice <= OB_TOLERANCE ||
              (currentPrice >= ob.low && currentPrice <= ob.high)) return ob;
        }
      }
    }
  }
  return null;
}

function smcLastCHoCH(pivots, side) {
  // Devuelve el nivel del CHoCH más reciente en la dirección indicada
  for (let i = pivots.length - 1; i >= 2; i--) {
    const curr = pivots[i];
    if (!curr.label) continue;
    if (side === 'SHORT' && curr.type === 'low' && curr.label === 'LL' && curr.trendCtx === 'BULLISH') {
      return curr.level; // CHoCH bearish: LL en contexto bullish = cambio de carácter
    }
    if (side === 'LONG' && curr.type === 'high' && curr.label === 'HH' && curr.trendCtx === 'BEARISH') {
      return curr.level; // CHoCH bullish: HH en contexto bearish
    }
  }
  return null;
}

// ─── Estado condicional ───────────────────────────────────────────────────────
function readState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (s.symbol !== SYMBOL) return null;
      if (s.expires_ts && Date.now() > s.expires_ts) {
        fs.unlinkSync(STATE_FILE);
        return null;
      }
      return s;
    }
  } catch {}
  return null;
}

function clearState() {
  try { if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE); } catch {}
}

// ─── Core: snapshot de mercado ────────────────────────────────────────────────
async function buildSnapshot() {
  const [raw15m, rawBtc1h, rawSym1h, funding] = await Promise.all([
    getKlines(SYMBOL, '15m', CANDLES_NEEDED),
    getKlines('BTCUSDT', '1h', BTC_H1_NEEDED),
    getKlines(SYMBOL,   '1h', SYM_H1_NEEDED),
    getFundingRate(SYMBOL),
  ]);

  const closes  = raw15m.map(k => parseFloat(k[4]));
  const opens   = raw15m.map(k => parseFloat(k[1]));
  const highs   = raw15m.map(k => parseFloat(k[2]));
  const lows    = raw15m.map(k => parseFloat(k[3]));
  const vols    = raw15m.map(k => parseFloat(k[5]));
  const ts      = parseInt(raw15m.at(-1)[0]);

  const curClose = closes.at(-1);
  const curOpen  = opens.at(-1);
  const curHigh  = highs.at(-1);
  const curLow   = lows.at(-1);
  const curVol   = vols.at(-1);

  // RSI 15m
  const rsi = calcRSI(closes);

  // Pump 24h (96 velas de 15m = 24h)
  const p24 = closes.at(-97) || closes[0];
  const pump24h = ((curClose - p24) / p24 * 100);

  // BB
  const bbFast = calcBB(opens.slice(0, -1), BB_FAST_PER, BB_FAST_STD);
  const bbSlow = calcBB(closes.slice(0, -1), BB_SLOW_PER, BB_SLOW_STD);

  // Vela actual
  const range   = curHigh - curLow;
  const wickTop = curHigh - Math.max(curClose, curOpen);
  const wickBot = Math.min(curClose, curOpen) - curLow;
  const isBearish = curClose < curOpen;
  const isBullish = curClose > curOpen;

  // BB señal SHORT: high toca ambas bandas superiores + vela bajista + mecha
  const bbShortSignal = bbFast && bbSlow
    && curHigh >= bbFast.upper && curHigh >= bbSlow.upper
    && isBearish && range > 0 && (wickTop / range) >= WICK_MIN_PCT / 100;

  // BB señal LONG: low toca ambas bandas inferiores + vela alcista + mecha
  const bbLongSignal = bbFast && bbSlow
    && curLow <= bbFast.lower && curLow <= bbSlow.lower
    && isBullish && range > 0 && (wickBot / range) >= WICK_MIN_PCT / 100;

  // Volumen
  const av = avgVol(vols.slice(0, -1), 20);
  const volRatio = av > 0 ? curVol / av : 0;

  // SMC 1h BTC para bias macro
  const btcH1 = rawBtc1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0])
  }));
  const btcPivots = smcDetectPivots(btcH1, SMC_PIVOT_SIZE);
  const btcBias   = smcBias(btcPivots);

  // SMC 1h símbolo — llamada directa (150 velas → ~30+ pivots confirmados vs 4-6 del proxy)
  const sym1h = rawSym1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));
  const symPivots  = smcDetectPivots(sym1h, SMC_PIVOT_SIZE);
  const symBias    = smcBias(symPivots);
  const obShort    = smcFindActiveOB(sym1h, symPivots, curClose, 'SHORT');
  const obLong     = smcFindActiveOB(sym1h, symPivots, curClose, 'LONG');
  const chochShort = smcLastCHoCH(symPivots, 'SHORT');
  const chochLong  = smcLastCHoCH(symPivots, 'LONG');

  return {
    ts, symbol: SYMBOL,
    price: curClose, rsi: rsi?.toFixed(1), pump24h: pump24h.toFixed(1),
    bbShortSignal, bbLongSignal,
    bbFastUpper: bbFast?.upper.toFixed(4), bbFastLower: bbFast?.lower.toFixed(4),
    bbSlowUpper: bbSlow?.upper.toFixed(4), bbSlowLower: bbSlow?.lower.toFixed(4),
    wickPct: range > 0 ? (wickTop/range*100).toFixed(1) : '0',
    wickBotPct: range > 0 ? (wickBot/range*100).toFixed(1) : '0',
    volRatio: volRatio.toFixed(2),
    funding: funding?.toFixed(4),
    btcBias, symBias,
    obShort: obShort ? `${obShort.low.toFixed(3)}-${obShort.high.toFixed(3)}` : null,
    obLong:  obLong  ? `${obLong.low.toFixed(3)}-${obLong.high.toFixed(3)}`  : null,
    chochShort: chochShort?.toFixed(3),
    chochLong:  chochLong?.toFixed(3),
    isBearish, isBullish,
  };
}

// ─── Construye SignalEvent del protocolo motor ────────────────────────────────
function buildSignalEvent(snap, direction) {
  const ob    = direction === 'SHORT' ? snap.obShort   : snap.obLong;
  const choch = direction === 'SHORT' ? snap.chochShort : snap.chochLong;

  // Parsear zona OB si existe ("low-high")
  let obHigh = null, obLow = null;
  if (ob) {
    const [lo, hi] = ob.split('-').map(parseFloat);
    obLow = lo; obHigh = hi;
  }

  return {
    event: 'SIGNAL',
    id: `sig_${Date.now()}_${SYMBOL}_${direction}`,
    symbol: SYMBOL,
    direction,
    snapshot: {
      price: snap.price,
      bb_touch: direction === 'SHORT' ? 'UPPER_BOTH' : 'LOWER_BOTH',
      rsi_15m: parseFloat(snap.rsi),
      wick_pct: parseFloat(direction === 'SHORT' ? snap.wickPct : snap.wickBotPct),
      pump_24h: parseFloat(snap.pump24h),
      vol_ratio: parseFloat(snap.volRatio),
      smc_bias_1h: snap.symBias ?? 'NEUTRAL',
      choch: choch ? (direction === 'SHORT' ? 'BEARISH' : 'BULLISH') : null,
      ob_high: obHigh,
      ob_low: obLow,
      ob_present: !!ob,
      btc_bias_4h: snap.btcBias ?? 'NEUTRAL',
      hour_utc: new Date().getUTCHours(),
      score: 0, // el motor/Claude calcula el score — aquí se deja 0 como placeholder
    },
    auto_fetched: {},
    ts: snap.ts,
  };
}

// ─── Formato de alerta compacta para Claude ───────────────────────────────────
function formatAlert(type, snap, extra = '') {
  const dt = new Date(snap.ts).toISOString().slice(0,16).replace('T',' ');
  const smcShortStr = snap.obShort ? `ob=${snap.obShort}` : snap.chochShort ? `choch=${snap.chochShort}` : 'sin_zona';
  const smcLongStr  = snap.obLong  ? `ob=${snap.obLong}`  : snap.chochLong  ? `choch=${snap.chochLong}`  : 'sin_zona';

  const lines = [
    `[${type}]`,
    `sym=${snap.symbol} ts=${dt} price=${snap.price}`,
    `rsi15m=${snap.rsi} pump24h=${snap.pump24h}% vol=${snap.volRatio}x fund=${snap.funding ?? 'N/A'}%`,
    `bb_short=${snap.bbShortSignal?'TOUCH':'no'} mecha_top=${snap.wickPct}%`,
    `bb_long=${snap.bbLongSignal?'TOUCH':'no'} mecha_bot=${snap.wickBotPct}%`,
    `btc_bias=${snap.btcBias ?? 'N/A'} sym_bias=${snap.symBias ?? 'N/A'}`,
    `smc_short: ${smcShortStr} | smc_long: ${smcLongStr}`,
  ];
  if (extra) lines.push(extra);
  return lines.join('\n');
}

// ─── Evaluación de condición condicional ──────────────────────────────────────
function evalCondition(condition, snap) {
  if (!condition) return false;
  const [type, val] = condition.split(':');
  const v = parseFloat(val);
  if (type === 'RSI_CROSS_ABOVE') return parseFloat(snap.rsi) >= v;
  if (type === 'RSI_CROSS_BELOW') return parseFloat(snap.rsi) <= v;
  if (type === 'PRICE_ABOVE')     return snap.price >= v;
  if (type === 'PRICE_BELOW')     return snap.price <= v;
  if (type === 'BB_SHORT')        return snap.bbShortSignal;
  if (type === 'BB_LONG')         return snap.bbLongSignal;
  return false;
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  let snap;
  try {
    snap = await buildSnapshot();
  } catch (e) {
    process.stdout.write(`[TICK] ${new Date().toISOString()} ERROR: ${e.message}\n`);
    return;
  }

  const state = readState();

  // MODO CONDICIONAL — Claude dejó una regla activa
  if (state && state.mode === 'conditional') {
    const met = evalCondition(state.condition, snap);
    if (met) {
      clearState();
      const alert = formatAlert(
        'ALERT:CONDITIONAL_MET',
        snap,
        `condition=${state.condition} context="${state.context || ''}"`
      );
      process.stdout.write(alert + '\n');
    } else {
      process.stdout.write(
        `[TICK] ${new Date(snap.ts).toISOString().slice(0,16)} waiting_for=${state.condition} | ` +
        `rsi=${snap.rsi} price=${snap.price} pump=${snap.pump24h}%\n`
      );
    }
    return;
  }

  // MODO NORMAL — detectar señal BB
  if (snap.bbShortSignal || snap.bbLongSignal) {
    const direction = snap.bbShortSignal ? 'SHORT' : 'LONG';
    const alertType = direction === 'SHORT' ? 'ALERT:SHORT:BB_SIGNAL' : 'ALERT:LONG:BB_SIGNAL';

    // Intentar enviar al motor NestJS
    const signal = buildSignalEvent(snap, direction);
    const result = await postToMotor(signal);

    if (result.ok) {
      // Motor activo: él emite [ALERT:SIGNAL] desde su propio stdout — Claude Code lo monitorea ahí
      process.stdout.write(`[TICK:SIGNAL_SENT] ${signal.id} → motor:${MOTOR_PORT} OK\n`);
    } else {
      // Motor offline: fallback al formato legacy (Claude Code Monitor lo captura igual)
      process.stdout.write(`[MOTOR_OFFLINE] motor no disponible en puerto ${MOTOR_PORT} — usando alerta directa\n`);
      const alert = formatAlert(alertType, snap);
      process.stdout.write(alert + '\n');
    }
  } else {
    process.stdout.write(
      `[TICK] ${new Date(snap.ts).toISOString().slice(0,16)} ` +
      `price=${snap.price} rsi=${snap.rsi} pump=${snap.pump24h}% ` +
      `bb_s=${snap.bbShortSignal?'Y':'.'} bb_l=${snap.bbLongSignal?'Y':'.'} ` +
      `bias=${snap.symBias ?? '?'} btc=${snap.btcBias ?? '?'}\n`
    );
  }
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(`[START] detector-v2 ${SYMBOL} — interval=${INTERVAL}min mode=${RUN_ONCE?'once':'loop'}\n`);

  await tick();
  if (RUN_ONCE) return;

  const intervalMs = INTERVAL * 60 * 1000;
  setInterval(tick, intervalMs);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
