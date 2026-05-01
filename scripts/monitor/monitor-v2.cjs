'use strict';
/**
 * monitor-v2.cjs — Monitor post-entrada con invalidación de estructura
 *
 * A diferencia de monitor.cjs (V1), este monitor incluye:
 *   1. Invalidación de OB — si precio cierra más allá del OB, la tesis rompió
 *   2. RSI bounce — RSI rebota por encima del nivel de entrada = comprador fuerte
 *   3. CHoCH flip — nuevo HH (en SHORT) o LL (en LONG) = bias cambió
 *   4. Soporte LONG y SHORT en el mismo script
 *   5. Output ultra-compacto — 0 tokens entre [TICK], Claude solo actúa en ALERT
 *
 * Uso:
 *   node monitor-v2.cjs \
 *     --symbol=SOLUSDT --side=SHORT \
 *     --entry=152.30 --sl=155.37 --tp=145.41 \
 *     --capital=200 --leverage=7 \
 *     --ob-high=151.20 --ob-low=150.10 \
 *     --choch=153.50 \
 *     --rsi-entry=74.2 \
 *   --interval=1
 *
 * Claude escribe los parámetros en una instancia en runs/ y lanza desde ahí.
 * El proceso termina solo cuando Binance cierra la posición (INFO:POSITION_CLOSED).
 * Default interval: 1 minuto (detección rápida de invalidación post-entrada).
 *
 * SALIDAS stdout:
 *   [TICK]                            → log normal, Claude no actúa
 *   [ALERT:STRUCTURE:OB_BROKEN]       → precio cerró más allá del OB → salir
 *   [ALERT:STRUCTURE:RSI_BOUNCE]      → RSI bounce fuerte relativo a entrada → salir
 *   [ALERT:STRUCTURE:RSI_50_FLIP]     → RSI cruzó 50 en favor y revirtió adverso → momentum agotado → salir
 *   [ALERT:STRUCTURE:CHOCH_FLIP]      → nuevo pivot en contra → bias cambió → salir
 *   [ALERT:LOSS_EXIT]                 → pérdida supera umbral, confirmar cierre
 *   [ALERT:PROFIT_EXIT]               → ganancia en zona de captura, evaluar cierre
 *   [INFO:POSITION_CLOSED]            → posición cerrada por Binance (TP/SL/TS), fin
 */

const https  = require('https');
const http   = require('http');
const crypto = require('crypto');
const path   = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });
// Sobreescribe con keys de testnet si aplica
if (process.env.BINANCE_ENV === 'testnet') {
  require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env.testnet'), override: true });
}

const BASE_FAPI = process.env.BINANCE_ENV === 'testnet'
  ? 'https://testnet.binancefuture.com'
  : 'https://fapi.binance.com';

const MOTOR_PORT = parseInt(process.env.MOTOR_PORT || '7331');

function postAlertToMotor(type, detail, extra = {}) {
  const body = JSON.stringify({
    signal_id: CFG.signalId || 'unknown',
    type,
    symbol: CFG.symbol,
    side: CFG.side,
    price: extra.price ?? 0,
    pnl: extra.pnl ?? 0,
    detail,
  });
  const req = http.request({
    hostname: 'localhost', port: MOTOR_PORT,
    path: '/monitor/alert', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  req.on('error', () => {}); // silencioso — motor puede estar offline
  req.write(body);
  req.end();
}

// ─── Parseo de argumentos ─────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);

const CFG = {
  symbol:   argv.symbol   || null,
  side:     (argv.side    || 'SHORT').toUpperCase(),  // 'SHORT' | 'LONG'
  entry:    parseFloat(argv.entry    || 0),
  sl:       parseFloat(argv.sl       || 0),
  tp:       parseFloat(argv.tp       || 0),
  capital:  parseFloat(argv.capital  || 100),
  leverage: parseFloat(argv.leverage || 7),
  interval: parseInt(argv.interval   || 1),   // minutos entre chequeos (default: 1 para detección rápida)
  signalId: argv['signal-id'] || null,

  // Contexto de estructura (opcional — mejora las alertas de invalidación)
  obHigh:    argv['ob-high'] ? parseFloat(argv['ob-high']) : null,
  obLow:     argv['ob-low']  ? parseFloat(argv['ob-low'])  : null,
  chochLevel: argv.choch    ? parseFloat(argv.choch)      : null,
  rsiEntry:  argv['rsi-entry'] ? parseFloat(argv['rsi-entry']) : null,

  // Umbrales de alerta secundarios
  lossAlertPct:   parseFloat(argv['loss-alert']   || 1.5), // % adverso
  profitAlertPct: parseFloat(argv['profit-alert'] || 3.0), // % a favor
  rsiBounceDelta: parseFloat(argv['rsi-bounce']   || 4),   // RSI bounce vs entrada
};

if (!CFG.symbol || !CFG.entry || !CFG.sl) {
  console.error('[ERROR] Parámetros requeridos: --symbol --entry --sl');
  process.exit(1);
}

// ─── API ──────────────────────────────────────────────────────────────────────
function sign(params) {
  const q = new URLSearchParams(params).toString();
  const sig = crypto.createHmac('sha256', process.env.BINANCE_SECRET_KEY || '').update(q).digest('hex');
  return q + '&signature=' + sig;
}

function fetchJSON(urlPath, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: new URL(BASE_FAPI).hostname, path: urlPath, method,
      headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '', 'Content-Type': 'application/json' },
    };
    const req = https.request(opts, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function getKlines(symbol, interval, limit) {
  return fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
}

async function getPosition(symbol) {
  const ts = Date.now();
  const q = sign({ timestamp: ts, symbol });
  const data = await fetchJSON(`/fapi/v2/positionRisk?${q}`);
  if (!Array.isArray(data)) return null;
  const pos = data.find(p => p.symbol === symbol);
  return pos ? { qty: parseFloat(pos.positionAmt), pnl: parseFloat(pos.unRealizedProfit), entryPrice: parseFloat(pos.entryPrice) } : null;
}

// ─── RSI ──────────────────────────────────────────────────────────────────────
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

// ─── SMC mínimo para CHoCH flip check ────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const hs = candles.slice(i-size,i+1).map(c=>c.h);
  const ls = candles.slice(i-size,i+1).map(c=>c.l);
  if (candles[i].h > Math.max(...hs.slice(0,-1))) return 0;
  if (candles[i].l < Math.min(...ls.slice(0,-1))) return 1;
  return -1;
}

function lastPivotHigh(h1candles, sinceTs) {
  // Retorna el HH más reciente después de sinceTs (para detectar CHoCH flip en SHORT)
  let lastH = null;
  for (let i = 5; i < h1candles.length-5; i++) {
    if (h1candles[i].ts < sinceTs) continue;
    if (smcLeg(h1candles, i, 5) === 0) {
      if (!lastH || h1candles[i].h > lastH) lastH = h1candles[i].h;
    }
  }
  return lastH;
}

function lastPivotLow(h1candles, sinceTs) {
  let lastL = null;
  for (let i = 5; i < h1candles.length-5; i++) {
    if (h1candles[i].ts < sinceTs) continue;
    if (smcLeg(h1candles, i, 5) === 1) {
      if (!lastL || h1candles[i].l < lastL) lastL = h1candles[i].l;
    }
  }
  return lastL;
}

// ─── Estado del monitor ───────────────────────────────────────────────────────
const state = {
  startTs: Date.now(),
  alerts: new Set(),         // para no emitir la misma alerta dos veces
  entryTs: Date.now(),
  rsiCrossedMidPoint: false, // RSI cruzó 50 en dirección favorable al menos una vez (prereq. RSI_50_FLIP)
};

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  const now = new Date().toISOString().slice(0,16);

  // 1. Verificar si la posición sigue abierta
  let pos = null;
  try { pos = await getPosition(CFG.symbol); } catch {}

  if (!pos || Math.abs(pos.qty) < 0.001) {
    const finalPnl = pos?.pnl ?? 0;
    const closedBy = pos ? 'Binance (TP/SL)' : 'cierre manual';
    process.stdout.write(`[INFO:POSITION_CLOSED] ${now} — Posición cerrada. PnL≈${finalPnl.toFixed(2)} via ${closedBy}\n`);
    postAlertToMotor('POSITION_CLOSED', `Posición cerrada via ${closedBy}`, { price: pos?.entryPrice ?? 0, pnl: finalPnl });
    // Pequeña pausa para que el POST llegue antes de salir
    setTimeout(() => process.exit(0), 1500);
    return;
  }

  // 2. Datos de mercado actuales (50 velas 15m para RSI + 30 velas 1h para CHoCH)
  let raw15m, raw1h;
  try {
    [raw15m, raw1h] = await Promise.all([
      getKlines(CFG.symbol, '15m', 50),
      getKlines(CFG.symbol, '1h', 30),
    ]);
  } catch (e) {
    process.stdout.write(`[TICK] ${now} ERROR_API: ${e.message}\n`);
    return;
  }

  const closes  = raw15m.map(k => parseFloat(k[4]));
  const curPrice = closes.at(-1);
  const rsi      = calcRSI(closes);
  const notional = CFG.capital * CFG.leverage;

  // PnL actual
  const priceDelta = CFG.side === 'SHORT'
    ? (CFG.entry - curPrice) / CFG.entry * 100
    : (curPrice - CFG.entry) / CFG.entry * 100;
  const pnlUsd = priceDelta / 100 * notional;

  // Rastrear si RSI cruzó el nivel 50 en dirección favorable al trade
  // (prerequisito para RSI_50_FLIP: solo dispara si antes el momentum estuvo de tu lado)
  if (rsi) {
    if (CFG.side === 'SHORT' && rsi < 50) state.rsiCrossedMidPoint = true;
    if (CFG.side === 'LONG'  && rsi > 50) state.rsiCrossedMidPoint = true;
  }

  // 3. Evaluación de invalidación de estructura ─────────────────────────────

  // [A] OB invalidado: precio cerró más allá del OB
  if (CFG.obHigh && CFG.obLow) {
    const lastClose = parseFloat(raw15m.at(-2)[4]); // vela cerrada anterior
    if (CFG.side === 'SHORT' && lastClose > CFG.obHigh && !state.alerts.has('OB_BROKEN')) {
      state.alerts.add('OB_BROKEN');
      const detail = `OB bearish consumido. close_above=${lastClose.toFixed(3)} ob_high=${CFG.obHigh}. Tesis bajista invalidada.`;
      postAlertToMotor('STRUCTURE:OB_BROKEN', detail, { price: curPrice, pnl: pnlUsd });
      process.stdout.write(`[ALERT:STRUCTURE:OB_BROKEN] ${now}\nprice=${curPrice} ob_high=${CFG.obHigh} close_above=${lastClose.toFixed(3)}\npnl=${pnlUsd>=0?'+':''}${pnlUsd.toFixed(2)} rsi=${rsi?.toFixed(1)}\n→ ${detail}\n`);
      return;
    }
    if (CFG.side === 'LONG' && lastClose < CFG.obLow && !state.alerts.has('OB_BROKEN')) {
      state.alerts.add('OB_BROKEN');
      const detail = `OB bullish consumido. close_below=${lastClose.toFixed(3)} ob_low=${CFG.obLow}. Tesis alcista invalidada.`;
      postAlertToMotor('STRUCTURE:OB_BROKEN', detail, { price: curPrice, pnl: pnlUsd });
      process.stdout.write(`[ALERT:STRUCTURE:OB_BROKEN] ${now}\nprice=${curPrice} ob_low=${CFG.obLow} close_below=${lastClose.toFixed(3)}\npnl=${pnlUsd>=0?'+':''}${pnlUsd.toFixed(2)} rsi=${rsi?.toFixed(1)}\n→ ${detail}\n`);
      return;
    }
  }

  // [B] RSI bounce: RSI vuelve por encima del nivel de entrada + precio adverso
  if (CFG.rsiEntry && rsi) {
    const rsiBouncedShort = CFG.side === 'SHORT'
      && rsi > CFG.rsiEntry + CFG.rsiBounceDelta
      && priceDelta < -CFG.lossAlertPct; // en pérdida

    const rsiBouncedLong = CFG.side === 'LONG'
      && rsi < CFG.rsiEntry - CFG.rsiBounceDelta
      && priceDelta < -CFG.lossAlertPct;

    if ((rsiBouncedShort || rsiBouncedLong) && !state.alerts.has('RSI_BOUNCE')) {
      state.alerts.add('RSI_BOUNCE');
      const detail = `RSI rebotó con fuerza. rsi_now=${rsi.toFixed(1)} rsi_entry=${CFG.rsiEntry} delta=${(rsi-CFG.rsiEntry)>=0?'+':''}${(rsi-CFG.rsiEntry).toFixed(1)}. Evaluar salida.`;
      postAlertToMotor('STRUCTURE:RSI_BOUNCE', detail, { price: curPrice, pnl: pnlUsd });
      process.stdout.write(`[ALERT:STRUCTURE:RSI_BOUNCE] ${now}\nrsi_now=${rsi.toFixed(1)} rsi_entry=${CFG.rsiEntry} delta=${(rsi-CFG.rsiEntry)>=0?'+':''}${(rsi-CFG.rsiEntry).toFixed(1)}\nprice=${curPrice} pnl=${pnlUsd.toFixed(2)} adverso=${priceDelta.toFixed(2)}%\n→ ${detail}\n`);
      return;
    }
  }

  // [C] CHoCH flip: nuevo HH post-entrada (en SHORT) o LL post-entrada (en LONG)
  if (CFG.chochLevel) {
    const h1candles = raw1h.map(k => ({
      h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]), ts: parseInt(k[0])
    }));

    if (CFG.side === 'SHORT') {
      const newHigh = lastPivotHigh(h1candles, state.entryTs);
      if (newHigh && newHigh > CFG.chochLevel && !state.alerts.has('CHOCH_FLIP')) {
        state.alerts.add('CHOCH_FLIP');
        const detail = `Nuevo HH=${newHigh.toFixed(3)} > choch_ref=${CFG.chochLevel}. Estructura bajista invalidada.`;
        postAlertToMotor('STRUCTURE:CHOCH_FLIP', detail, { price: curPrice, pnl: pnlUsd });
        process.stdout.write(`[ALERT:STRUCTURE:CHOCH_FLIP] ${now}\nnuevo_HH=${newHigh.toFixed(3)} choch_ref=${CFG.chochLevel}\nprice=${curPrice} pnl=${pnlUsd>=0?'+':''}${pnlUsd.toFixed(2)}\n→ ${detail}\n`);
        return;
      }
    }

    if (CFG.side === 'LONG') {
      const newLow = lastPivotLow(h1candles, state.entryTs);
      if (newLow && newLow < CFG.chochLevel && !state.alerts.has('CHOCH_FLIP')) {
        state.alerts.add('CHOCH_FLIP');
        const detail = `Nuevo LL=${newLow.toFixed(3)} < choch_ref=${CFG.chochLevel}. Estructura alcista invalidada.`;
        postAlertToMotor('STRUCTURE:CHOCH_FLIP', detail, { price: curPrice, pnl: pnlUsd });
        process.stdout.write(`[ALERT:STRUCTURE:CHOCH_FLIP] ${now}\nnuevo_LL=${newLow.toFixed(3)} choch_ref=${CFG.chochLevel}\nprice=${curPrice} pnl=${pnlUsd>=0?'+':''}${pnlUsd.toFixed(2)}\n→ ${detail}\n`);
        return;
      }
    }
  }

  // [D] RSI_50_FLIP: momentum del trade agotado — RSI cruzó 50 en favor y luego revirtió al lado adverso
  // Diferencia con [B]: [B] es relativo al RSI de entrada (bounce fuerte desde nivel alto)
  //                     [D] es absoluto — cruce del nivel estructural 50 (cambio de momentum general)
  // Condición: RSI < 50 en algún momento post-entrada (SHORT) ← momentum bajista confirmado
  //            Luego RSI vuelve > 50 mientras el precio sigue adverso → compradores tomaron el control
  if (rsi && state.rsiCrossedMidPoint && !state.alerts.has('RSI_50_FLIP')) {
    const flippedShort = CFG.side === 'SHORT' && rsi > 50 && priceDelta < -CFG.lossAlertPct;
    const flippedLong  = CFG.side === 'LONG'  && rsi < 50 && priceDelta < -CFG.lossAlertPct;
    if (flippedShort || flippedLong) {
      state.alerts.add('RSI_50_FLIP');
      const detail = `RSI cruzó 50 en favor y revirtió al lado adverso. rsi_now=${rsi.toFixed(1)} side=${CFG.side}. Momentum del trade agotado. Evaluar salida.`;
      postAlertToMotor('STRUCTURE:RSI_50_FLIP', detail, { price: curPrice, pnl: pnlUsd });
      process.stdout.write(`[ALERT:STRUCTURE:RSI_50_FLIP] ${now}\nrsi_now=${rsi.toFixed(1)} side=${CFG.side}\nprice=${curPrice} pnl=${pnlUsd.toFixed(2)} adverso=${priceDelta.toFixed(2)}%\n→ ${detail}\n`);
      return;
    }
  }

  // [E] Loss alert estándar
  if (priceDelta < -CFG.lossAlertPct && !state.alerts.has('LOSS')) {
    state.alerts.add('LOSS');
    const detail = `adverso=${priceDelta.toFixed(2)}% entry=${CFG.entry} sl=${CFG.sl} rsi=${rsi?.toFixed(1)}. Evaluar cierre anticipado.`;
    postAlertToMotor('LOSS_EXIT', detail, { price: curPrice, pnl: pnlUsd });
    process.stdout.write(`[ALERT:LOSS_EXIT] ${now}\nprice=${curPrice} entry=${CFG.entry} sl=${CFG.sl}\npnl=${pnlUsd.toFixed(2)} adverso=${priceDelta.toFixed(2)}%\nrsi=${rsi?.toFixed(1)} → ${detail}\n`);
    return;
  }
  // Reset loss alert si precio se recuperó
  if (priceDelta > 0) state.alerts.delete('LOSS');

  // [F] Profit alert — zona de captura, evaluar salida parcial o mover SL
  if (priceDelta >= CFG.profitAlertPct && !state.alerts.has('PROFIT')) {
    state.alerts.add('PROFIT');
    const detail = `ganancia=${priceDelta.toFixed(2)}% entry=${CFG.entry} tp=${CFG.tp} rsi=${rsi?.toFixed(1)}. TP target próximo. Evaluar captura.`;
    postAlertToMotor('PROFIT_EXIT', detail, { price: curPrice, pnl: pnlUsd });
    process.stdout.write(`[ALERT:PROFIT_EXIT] ${now}\nprice=${curPrice} entry=${CFG.entry} tp=${CFG.tp}\npnl=+${pnlUsd.toFixed(2)} ganancia=${priceDelta.toFixed(2)}%\nrsi=${rsi?.toFixed(1)} → ${detail}\n`);
    return;
  }

  // 4. Tick normal — output mínimo
  process.stdout.write(
    `[TICK] ${now} ${CFG.side} ${CFG.symbol} ` +
    `price=${curPrice} pnl=${pnlUsd>=0?'+':''}${pnlUsd.toFixed(2)} ` +
    `(${priceDelta>=0?'+':''}${priceDelta.toFixed(2)}%) rsi=${rsi?.toFixed(1)}\n`
  );
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  const intervalMs = CFG.interval * 60 * 1000;
  process.stdout.write(
    `[START] monitor-v2 ${CFG.symbol} ${CFG.side} ` +
    `entry=${CFG.entry} sl=${CFG.sl} tp=${CFG.tp || 'N/A'} ` +
    `capital=${CFG.capital} lev=${CFG.leverage}x\n` +
    `  estructura: OB=${CFG.obHigh?`${CFG.obLow}-${CFG.obHigh}`:'N/A'} CHoCH=${CFG.chochLevel??'N/A'} RSI_entry=${CFG.rsiEntry??'N/A'}\n`
  );

  await tick();
  setInterval(tick, intervalMs);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
