'use strict';
const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const KEY     = process.env.BINANCE_API_KEY || '';
const SYMBOL  = 'SOLUSDT';
const LEV     = 5;
const SL_MULT = 0.20;

const FROM = new Date('2026-05-05T00:00:00Z').getTime();
const TO   = new Date('2026-05-19T23:59:59Z').getTime();

function fetchKlines(interval, start, end) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${SYMBOL}&interval=${interval}&startTime=${start}&endTime=${end}&limit=1000`;
    https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
      r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }
    ).on('error', rej);
  });
}

function wilder(closes, period = 14) {
  if (closes.length < period + 1) return Array(closes.length).fill(50);
  const gains = [], losses = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(d > 0 ? d : 0);
    losses.push(d < 0 ? -d : 0);
  }
  let ag = gains.slice(0, period).reduce((a, b) => a + b) / period;
  let al = losses.slice(0, period).reduce((a, b) => a + b) / period;
  const rsi = Array(period).fill(null);
  rsi.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  for (let i = period; i < gains.length; i++) {
    ag = (ag * (period - 1) + gains[i]) / period;
    al = (al * (period - 1) + losses[i]) / period;
    rsi.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  }
  return rsi;
}

function atr14(bars) {
  const trs = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prev = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  const out = Array(14).fill(null);
  let avg = trs.slice(0, 14).reduce((a, b) => a + b) / 14;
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
    return arr.map(v => { e = v * k + e * (1 - k); return e; });
  };
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const macdLine = e12.map((v, i) => v - e26[i]);
  const signal9  = ema(macdLine, 9);
  const hist     = macdLine.map((v, i) => v - signal9[i]);
  return hist.map((v, i) => {
    if (i === 0) return 'NEUTRAL';
    if (v > 0 && v > hist[i - 1]) return 'BULL';
    if (v < 0 && v < hist[i - 1]) return 'BEAR';
    return 'NEUTRAL';
  });
}

function fmt(ts) {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

async function main() {
  console.log('\n' + '='.repeat(72));
  console.log(' IC Matrix — Trades SOLUSDT  |  05-May-2026 → 19-May-2026');
  console.log('='.repeat(72) + '\n');

  const ctx = FROM - 40 * 86400000; // 40 días de contexto para indicadores

  const raw4h  = await fetchKlines('4h',  ctx, TO);
  const raw1h  = await fetchKlines('1h',  ctx, TO);
  const raw15m = await fetchKlines('15m', FROM - 8 * 3600000, TO);

  const bars4h  = raw4h.map(b  => ({ ts: b[0], open: +b[1], high: +b[2], low: +b[3], close: +b[4] }));
  const bars1h  = raw1h.map(b  => ({ ts: b[0], close: +b[4] }));
  const bars15m = raw15m.map(b => ({ ts: b[0], high: +b[2], low: +b[3], close: +b[4] }));

  const rsi4h  = wilder(bars4h.map(b => b.close));
  const atr4hv = atr14(bars4h);
  const s1_4h  = macdState(bars4h.map(b => b.close));
  const s1_1h  = macdState(bars1h.map(b => b.close));
  const rsi15m = wilder(bars15m.map(b => b.close));

  const signals = [];

  for (let i = 30; i < bars4h.length; i++) {
    const bar = bars4h[i];
    if (bar.ts < FROM || bar.ts > TO) continue;

    const s1  = s1_4h[i];
    if (s1 === 'NEUTRAL') continue;

    const dir = s1 === 'BEAR' ? 'SHORT' : 'LONG';
    const rsi = rsi4h[i];
    if (rsi === null) continue;

    // Filtro RSI extremo
    if (dir === 'SHORT' && rsi < 65) continue;
    if (dir === 'LONG'  && rsi > 35) continue;

    // H3 veto
    const floor4h  = Math.floor(bar.ts / 14400000) * 14400000;
    const hInWin   = Math.floor((bar.ts - floor4h) / 3600000);
    if (hInWin === 3) continue;

    // Fresh Gate: 2+ velas 1h consecutivas con mismo S1
    const h1i = bars1h.findIndex(b => b.ts >= bar.ts);
    if (h1i < 2) continue;
    if (!(s1_1h[h1i] === s1 && s1_1h[h1i - 1] === s1)) continue;

    signals.push({ bar, dir, rsi, atrVal: atr4hv[i], hInWin });
  }

  console.log(`Señales válidas (RSI+H3+FreshGate): ${signals.length}\n`);

  let wins = 0, losses = 0, noM1 = 0, noEntry = 0, totalPnl = 0;

  for (const sig of signals) {
    const { bar, dir, rsi, atrVal, hInWin } = sig;

    // Buscar M1 en 15m (máx 8h = 32 velas)
    const m15start = bars15m.findIndex(b => b.ts >= bar.ts);
    if (m15start < 0) { noM1++; continue; }

    let m1i = -1, m1Rsi = 0, m1Extreme = 0;
    for (let j = m15start; j < Math.min(m15start + 32, bars15m.length - 1); j++) {
      const r = rsi15m[j];
      if (r === null) continue;
      if (dir === 'SHORT' && r >= 60 && rsi15m[j + 1] !== null && rsi15m[j + 1] < r) {
        m1i = j; m1Rsi = r; m1Extreme = bars15m[j].high; break;
      }
      if (dir === 'LONG' && r <= 40 && rsi15m[j + 1] !== null && rsi15m[j + 1] > r) {
        m1i = j; m1Rsi = r; m1Extreme = bars15m[j].low; break;
      }
    }

    if (m1i < 0) {
      console.log(`  [${fmt(bar.ts)} | H${hInWin}] ${dir} RSI4h=${rsi.toFixed(1)} → sin M1 en 8h`);
      noM1++; continue;
    }

    // Buscar pullback ≥5pp
    let pbI = -1;
    for (let j = m1i + 1; j < Math.min(m1i + 20, bars15m.length); j++) {
      const r = rsi15m[j];
      if (r === null) continue;
      if (dir === 'SHORT' && r <= m1Rsi - 5) { pbI = j; break; }
      if (dir === 'LONG'  && r >= m1Rsi + 5) { pbI = j; break; }
    }

    if (pbI < 0) {
      console.log(`  [${fmt(bar.ts)} | H${hInWin}] ${dir} RSI4h=${rsi.toFixed(1)} | M1 @ ${fmt(bars15m[m1i].ts)} RSI=${m1Rsi.toFixed(1)} → sin pullback`);
      noEntry++; continue;
    }

    const entryPrice = bars15m[pbI].close;
    const slDist     = Math.abs(m1Extreme - entryPrice) + atrVal * SL_MULT;
    const slPrice    = dir === 'SHORT' ? entryPrice + slDist : entryPrice - slDist;
    const tpPrice    = dir === 'SHORT' ? entryPrice - slDist * 1.5 : entryPrice + slDist * 1.5;
    const slPct      = (slDist / entryPrice * 100).toFixed(2);
    const tpPct      = (slDist * 1.5 / entryPrice * 100).toFixed(2);

    // Simular salida en barras 15m siguientes (máx 24h = 96 velas)
    let result = 'OPEN', exitPrice = 0, exitTs = 0;
    for (let j = pbI + 1; j < Math.min(pbI + 96, bars15m.length); j++) {
      const b = bars15m[j];
      if (dir === 'SHORT') {
        if (b.high >= slPrice) { result = 'SL'; exitPrice = slPrice; exitTs = b.ts; break; }
        if (b.low  <= tpPrice) { result = 'TP'; exitPrice = tpPrice; exitTs = b.ts; break; }
      } else {
        if (b.low  <= slPrice) { result = 'SL'; exitPrice = slPrice; exitTs = b.ts; break; }
        if (b.high >= tpPrice) { result = 'TP'; exitPrice = tpPrice; exitTs = b.ts; break; }
      }
    }

    const pnlPct = result === 'TP' ? 1.5 * LEV : result === 'SL' ? -1.0 * LEV : 0;
    if (result === 'TP') wins++;
    if (result === 'SL') losses++;
    totalPnl += pnlPct;

    const emoji = result === 'TP' ? '✅' : result === 'SL' ? '❌' : '⏳';
    console.log('-'.repeat(72));
    console.log(`${emoji}  SEÑAL  ${fmt(bar.ts)}  H${hInWin}  ${dir}  RSI4h=${rsi.toFixed(1)}`);
    console.log(`   M1:     ${fmt(bars15m[m1i].ts)}  RSI15m=${m1Rsi.toFixed(1)}  precio=${m1Extreme.toFixed(2)}`);
    console.log(`   Entrada:${fmt(bars15m[pbI].ts)}  @ $${entryPrice.toFixed(2)}`);
    console.log(`   SL:     $${slPrice.toFixed(2)} (${slPct}%)   TP: $${tpPrice.toFixed(2)} (${tpPct}%)`);
    if (result !== 'OPEN') {
      console.log(`   Salida: ${fmt(exitTs)}  @ $${exitPrice.toFixed(2)}  →  ${result}  PnL: ${pnlPct > 0 ? '+' : ''}${pnlPct.toFixed(1)}% (${LEV}x)`);
    } else {
      console.log(`   Salida: sin tocar SL/TP en 24h`);
    }
  }

  const total = wins + losses;
  console.log('\n' + '='.repeat(72));
  console.log(' RESUMEN');
  console.log(`  Señales detectadas:  ${signals.length}`);
  console.log(`  Sin M1:              ${noM1}`);
  console.log(`  Sin pullback:        ${noEntry}`);
  console.log(`  Trades ejecutados:   ${total}  (${wins} TP / ${losses} SL)`);
  if (total > 0) {
    console.log(`  Win Rate:            ${(wins / total * 100).toFixed(1)}%`);
    console.log(`  PnL acumulado:       ${totalPnl > 0 ? '+' : ''}${totalPnl.toFixed(1)}% (${LEV}x)`);
  }
  console.log('='.repeat(72) + '\n');
}

main().catch(console.error);
