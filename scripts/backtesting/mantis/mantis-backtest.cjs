'use strict';
/**
 * mantis-backtest.cjs — Backtest histórico del scanner Mantis v2
 *
 * Simula el scoring tick a tick usando klines 15m de Binance como unidad de tiempo.
 * Cada "tick" del backtest = 1 vela 15m cerrada (equivale a un tick real del scanner a 15m).
 *
 * NOTA sobre el buffer: en producción el scanner corre cada 30s → ~30 ticks por vela 15m.
 * En el backtest el buffer acumula 1 tick/15m → la divergencia detectada por el buffer
 * cubre períodos MÁS largos (cada punto del buffer = 15m, no 30s). Esto tiende a subvalorar
 * el score ligeramente vs producción real — los resultados son conservadores.
 *
 * Uso:
 *   node mantis-backtest.cjs --symbol=LABUSDT --pump-high=3.456
 *   node mantis-backtest.cjs --symbol=LABUSDT --pump-high=3.456 --start=2026-04-28 --end=2026-05-02
 *   node mantis-backtest.cjs --symbol=BUSDT  --pump-high=0.52 --csv=busdt-backtest.csv
 *
 * Flags:
 *   --symbol=         Par a analizar (requerido)
 *   --pump-high=      Precio del pico conocido (requerido)
 *   --start=          Fecha inicio YYYY-MM-DD (default: 7 días antes de --end)
 *   --end=            Fecha fin YYYY-MM-DD (default: hoy)
 *   --score-entry=    Umbral para ENTRY_SIGNAL (default: 7)
 *   --score-partial=  Umbral para PARTIAL_SIGNAL (default: 5)
 *   --buffer-size=    Ticks en el buffer circular (default: 20)
 *   --funding-min=    Funding mínimo % para señal (default: 0.03)
 *   --rsi-threshold=  RSI 1h fallback (default: 72)
 *   --outcome-window= Velas 15m post-entrada para análisis (default: 192 = 48h)
 *   --csv=            Ruta CSV de salida (opcional)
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

const SYMBOL         = argv.symbol;
const PUMP_HIGH_ARG  = parseFloat(argv['pump-high'] || 0);
const SCORE_ENTRY    = parseInt(argv['score-entry']    || 7);
const SCORE_PARTIAL  = parseInt(argv['score-partial']  || 5);
const BUFFER_SIZE    = parseInt(argv['buffer-size']    || 20);
const FUNDING_MIN    = parseFloat(argv['funding-min']  || 0.03);
const RSI_THRESHOLD  = parseFloat(argv['rsi-threshold']|| 72);
const OUTCOME_WINDOW = parseInt(argv['outcome-window'] || 192);  // 48h a 15m
const CSV_PATH       = argv.csv;

const endTime   = argv.end
  ? new Date(argv.end + 'T23:59:59Z')
  : new Date();
const startTime = argv.start
  ? new Date(argv.start + 'T00:00:00Z')
  : new Date(endTime.getTime() - 7 * 86400_000);

if (!SYMBOL || PUMP_HIGH_ARG <= 0) {
  console.error('Uso: node mantis-backtest.cjs --symbol=X --pump-high=X [--start=YYYY-MM-DD] [--end=YYYY-MM-DD]');
  process.exit(1);
}

// ─── API (público — sin API key) ─────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => {
          try { resolve(JSON.parse(d)); }
          catch (e) { reject(new Error(`Parse error: ${d.slice(0, 120)}`)); }
        });
      }
    ).on('error', reject);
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
    if (batch.length < 1500) break;
    cur = batch.at(-1)[0] + 1;
    await new Promise(r => setTimeout(r, 250)); // evitar rate limit
  }
  return all;
}

async function fetchFundingHistory(startMs, endMs) {
  try {
    return await fetchJSON(
      `/fapi/v1/fundingRate?symbol=${SYMBOL}&startTime=${startMs}&endTime=${endMs}&limit=1000`
    );
  } catch { return []; }
}

// ─── Indicadores (idénticos al scanner) ──────────────────────────────────────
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

// ─── Score (idéntico al scanner, pumpHigh como parámetro) ────────────────────
function calcScore(rsi_1h, rsi_15m, candles15m, funding, currentPrice, volLast, buf, pumpHigh) {
  let score = 0;
  const detail = {};

  if (funding !== null && funding < 0) {
    return { score: 0, detail: { veto: 'funding_negativo' } };
  }

  // [2] Precio en zona de techo
  const inPeakZone = currentPrice >= pumpHigh * 0.92;
  if (inPeakZone) { score += 2; detail.peak_zone = true; } else { detail.peak_zone = false; }

  // [2] Funding positivo
  const fundingOk = funding !== null && funding > FUNDING_MIN;
  if (fundingOk) { score += 2; detail.funding = true; } else { detail.funding = false; }

  // [1] 2 velas 15m rojas consecutivas
  const opens15m  = candles15m.map(k => parseFloat(k[1]));
  const closes15m = candles15m.map(k => parseFloat(k[4]));
  const red2 = closes15m.at(-2) < opens15m.at(-2) && closes15m.at(-3) < opens15m.at(-3);
  if (red2) { score += 1; detail.red2 = true; } else { detail.red2 = false; }

  // [2] Pendiente de volumen negativa
  if (buf.length >= 3) {
    const recent = buf.slice(-4).map(t => t.vol_last).concat([volLast]);
    let declines = 0;
    for (let i = 1; i < recent.length; i++) {
      if (recent[i] < recent[i - 1]) declines++;
    }
    const neg = declines >= Math.ceil(recent.length / 2);
    if (neg) { score += 2; detail.vol_slope = true; } else { detail.vol_slope = false; }
    detail.vol_declines = `${declines}/${recent.length - 1}`;
  } else {
    const vols = candles15m.map(k => parseFloat(k[5]));
    const peak = Math.max(...vols.slice(-21, -1));
    const ratio = peak > 0 ? volLast / peak : 1;
    if (ratio < 0.70) { score += 2; detail.vol_slope = true; } else { detail.vol_slope = false; }
    detail.vol_ratio_fallback = ratio.toFixed(3);
  }

  // [3] Divergencia bajista RSI 1h
  if (buf.length >= 3) {
    const ref       = buf.at(-3);
    const priceDiff = currentPrice - ref.price;
    const rsiDiff   = (rsi_1h ?? 0) - (ref.rsi_1h ?? 0);
    const divergence = priceDiff >= -(pumpHigh * 0.02) && rsiDiff <= -2;
    if (divergence) {
      score += 3;
      detail.divergence = true;
      detail.rsi_delta  = rsiDiff.toFixed(1);
      detail.price_delta_pct = ((priceDiff / ref.price) * 100).toFixed(2);
    } else {
      detail.divergence = false;
      detail.rsi_delta  = rsiDiff.toFixed(1);
    }
  } else {
    if (rsi_1h !== null && rsi_1h > RSI_THRESHOLD) {
      score += 1;
      detail.rsi_fallback = true;
      detail.rsi_1h_value = rsi_1h.toFixed(1);
    } else {
      detail.rsi_fallback = false;
      detail.rsi_1h_value = rsi_1h?.toFixed(1) ?? 'N/A';
    }
  }

  detail.rsi_1h  = rsi_1h?.toFixed(2) ?? 'N/A';
  detail.rsi_15m = rsi_15m?.toFixed(2) ?? 'N/A';
  return { score, detail };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🦗 Mantis Backtest v2 — ${SYMBOL}  pump_high=${PUMP_HIGH_ARG}`);
  console.log(`   Período: ${startTime.toISOString().slice(0, 10)} → ${endTime.toISOString().slice(0, 10)}`);
  console.log(`   Umbrales: entry≥${SCORE_ENTRY}  partial≥${SCORE_PARTIAL}  buffer=${BUFFER_SIZE}  outcome=${OUTCOME_WINDOW} velas (${OUTCOME_WINDOW / 4}h)\n`);

  // Pedir datos extra antes del inicio para warm-up de RSI y buffer
  const warmupMs  = 3 * 24 * 60 * 60_000;
  const fetchFrom = startTime.getTime() - warmupMs;

  process.stdout.write('↓ klines 15m... ');
  const klines15m = await fetchAllKlines('15m', fetchFrom, endTime.getTime());
  console.log(`${klines15m.length} velas`);

  process.stdout.write('↓ klines 1h... ');
  const klines1h  = await fetchAllKlines('1h',  fetchFrom, endTime.getTime());
  console.log(`${klines1h.length} velas`);

  process.stdout.write('↓ funding histórico... ');
  const fundingHistory = await fetchFundingHistory(fetchFrom, endTime.getTime());
  console.log(`${fundingHistory.length} registros`);

  // Helper: últimas N velas antes de ts
  function viewBefore(arr, ts, count) {
    const idx = arr.findLastIndex(k => k[0] < ts);
    if (idx < 0) return [];
    return arr.slice(Math.max(0, idx - count + 1), idx + 1);
  }

  // Helper: último funding conocido en ts
  function fundingAt(ts) {
    if (!fundingHistory.length) return null;
    const last = fundingHistory.findLast(f => parseInt(f.fundingTime) <= ts);
    if (!last) return null;
    return parseFloat(last.fundingRate) * 100;
  }

  // ── Simulación ──────────────────────────────────────────────────────────────
  const simKlines = klines15m.filter(k => k[0] >= startTime.getTime());
  console.log(`\n▶ Simulando ${simKlines.length} ticks 15m...\n`);

  const buf     = [];
  const results = [];
  const signals = [];
  let   pumpHigh = PUMP_HIGH_ARG;

  for (let i = 0; i < simKlines.length; i++) {
    const c     = simKlines[i];
    const ts    = c[0];
    const price = parseFloat(c[4]);
    const vol   = parseFloat(c[5]);

    const v15 = viewBefore(klines15m, ts, 25);
    const v1h = viewBefore(klines1h,  ts, 20);
    if (v15.length < 20 || v1h.length < 15) continue;

    const rsi_1h  = calcRSI(v1h.map(k => parseFloat(k[4])));
    const rsi_15m = calcRSI(v15.map(k => parseFloat(k[4])));
    const funding = fundingAt(ts);

    if (price > pumpHigh) pumpHigh = price;

    const { score, detail } = calcScore(rsi_1h, rsi_15m, v15, funding, price, vol, buf, pumpHigh);

    buf.push({ ts, price, rsi_1h, rsi_15m, vol_last: vol, funding });
    if (buf.length > BUFFER_SIZE) buf.shift();

    let signal = 'TICK';
    if (detail.veto)               signal = 'VETO';
    else if (score >= SCORE_ENTRY) signal = 'ENTRY_SIGNAL';
    else if (score >= SCORE_PARTIAL) signal = 'PARTIAL_SIGNAL';

    const dt = new Date(ts).toISOString().slice(0, 16).replace('T', ' ');

    results.push({
      dt, ts, price, pumpHigh, score, signal,
      rsi_1h: detail.rsi_1h, rsi_15m: detail.rsi_15m,
      funding: funding?.toFixed(4) ?? '',
      peak_zone: detail.peak_zone ? 1 : 0,
      vol_slope: detail.vol_slope ? 1 : 0,
      divergence: detail.divergence ? 1 : 0,
      red2: detail.red2 ? 1 : 0,
      rsi_delta: detail.rsi_delta ?? '',
      buf_size: buf.length,
    });

    if (signal === 'ENTRY_SIGNAL' || signal === 'PARTIAL_SIGNAL') {
      const ico = signal === 'ENTRY_SIGNAL' ? '🔴' : '🟡';
      const div = detail.divergence
        ? `div=✓(Δrsi=${detail.rsi_delta} Δprice=${detail.price_delta_pct}%)`
        : (detail.rsi_fallback ? `rsi_fallback=${detail.rsi_1h_value}` : 'div=✗');
      console.log(`${ico} ${dt}  score=${score}/10  price=${price}  pump_high=${pumpHigh.toFixed(6)}`);
      console.log(`   rsi_1h=${detail.rsi_1h} rsi_15m=${detail.rsi_15m} funding=${funding?.toFixed(4) ?? 'N/A'}%`);
      console.log(`   ${div}  vol=${detail.vol_slope ? '✓' : '✗'}  red2=${detail.red2 ? '✓' : '✗'}  zone=${detail.peak_zone ? '✓' : '✗'}  buf=${buf.length}`);
      signals.push({ ...results.at(-1), simIndex: i });
    }
  }

  // ── Outcome para ENTRY_SIGNALs ──────────────────────────────────────────────
  const entries = signals.filter(s => s.signal === 'ENTRY_SIGNAL');

  if (entries.length > 0) {
    console.log(`\n${'─'.repeat(65)}`);
    console.log(`OUTCOME  (SHORT — ventana ${OUTCOME_WINDOW} velas / ${OUTCOME_WINDOW / 4}h)`);
    console.log(`${'─'.repeat(65)}`);

    const outcomes = [];

    for (const sig of entries) {
      const entry    = sig.price;
      const sl       = sig.pumpHigh * 1.025;
      const tp10     = entry * 0.90;
      const tp20     = entry * 0.80;
      const future   = klines15m.filter(k => k[0] > sig.ts).slice(0, OUTCOME_WINDOW);

      let maxProfit = 0, maxLoss = 0;
      let tp10Hit = false, tp20Hit = false, slHit = false;
      let tp10Dt = '', tp20Dt = '', slDt = '';

      for (const fk of future) {
        const hiCandle = parseFloat(fk[2]);
        const loCandle = parseFloat(fk[3]);
        const clCandle = parseFloat(fk[4]);
        const fkDt    = new Date(fk[0]).toISOString().slice(0, 16).replace('T', ' ');

        const pnl = (entry - clCandle) / entry * 100;
        if (pnl > maxProfit) maxProfit = pnl;
        if (pnl < maxLoss)   maxLoss   = pnl;

        if (!slHit   && hiCandle >= sl)   { slHit   = true; slDt   = fkDt; }
        if (!tp10Hit && loCandle <= tp10) { tp10Hit = true; tp10Dt = fkDt; }
        if (!tp20Hit && loCandle <= tp20) { tp20Hit = true; tp20Dt = fkDt; }
      }

      // Resultado considerando cuál tocó primero
      const firstSl  = slHit   ? sig.ts + future.findIndex(k => parseFloat(k[2]) >= sl)   * 900_000 : Infinity;
      const firstTp10 = tp10Hit ? sig.ts + future.findIndex(k => parseFloat(k[3]) <= tp10) * 900_000 : Infinity;
      const result = slHit && firstSl < firstTp10 ? 'SL_HIT'
                   : tp20Hit ? 'TP20_HIT'
                   : tp10Hit ? 'TP10_HIT'
                   : future.length < OUTCOME_WINDOW ? 'OPEN_END_OF_DATA'
                   : 'OPEN_VENTANA_CERRADA';

      console.log(`\n  Entrada: ${sig.dt}  price=${entry}  pump_high=${sig.pumpHigh.toFixed(6)}`);
      console.log(`  SL=${sl.toFixed(6)}  TP10=${tp10.toFixed(6)}  TP20=${tp20.toFixed(6)}`);
      console.log(`  Max profit: +${maxProfit.toFixed(2)}%   Max loss: ${maxLoss.toFixed(2)}%`);
      console.log(`  TP-10%: ${tp10Hit ? `✅ ${tp10Dt}` : '❌ no alcanzado'}`);
      console.log(`  TP-20%: ${tp20Hit ? `✅ ${tp20Dt}` : '❌ no alcanzado'}`);
      console.log(`  SL:     ${slHit   ? `💀 ${slDt}`   : '✅ no tocado'}`);
      console.log(`  → ${result}`);

      outcomes.push(result);
    }

    const wins  = outcomes.filter(o => o.includes('TP')).length;
    const losses = outcomes.filter(o => o === 'SL_HIT').length;
    const open  = entries.length - wins - losses;
    console.log(`\n  Win rate (TP hit): ${wins}/${entries.length} = ${(wins / entries.length * 100).toFixed(0)}%`);
    console.log(`  Loss rate (SL hit): ${losses}/${entries.length}`);
    if (open > 0) console.log(`  Sin resolución en ventana: ${open}`);
  }

  // ── Resumen ──────────────────────────────────────────────────────────────────
  const nEntries  = signals.filter(s => s.signal === 'ENTRY_SIGNAL').length;
  const nPartials = signals.filter(s => s.signal === 'PARTIAL_SIGNAL').length;
  const nVetos    = results.filter(r => r.signal === 'VETO').length;
  const maxScore  = results.length ? Math.max(...results.map(r => r.score)) : 0;
  const avgScore  = nEntries
    ? (signals.filter(s => s.signal === 'ENTRY_SIGNAL').reduce((a, s) => a + s.score, 0) / nEntries).toFixed(1)
    : 'N/A';

  console.log(`\n${'═'.repeat(65)}`);
  console.log(`RESUMEN — ${SYMBOL}  ${results.length} ticks simulados`);
  console.log(`${'═'.repeat(65)}`);
  console.log(`  ENTRY_SIGNAL   (score ≥${SCORE_ENTRY}): ${nEntries.toString().padStart(3)}   avg_score=${avgScore}`);
  console.log(`  PARTIAL_SIGNAL (score ${SCORE_PARTIAL}–${SCORE_ENTRY - 1}): ${nPartials.toString().padStart(3)}`);
  console.log(`  VETO (funding neg):         ${nVetos.toString().padStart(3)}`);
  console.log(`  Score máximo:               ${maxScore}/10`);
  console.log(`${'═'.repeat(65)}`);

  // ── CSV ───────────────────────────────────────────────────────────────────────
  if (CSV_PATH) {
    const hdr  = 'dt,ts,price,pump_high,score,signal,rsi_1h,rsi_15m,funding,peak_zone,vol_slope,divergence,red2,rsi_delta,buf_size';
    const rows = results.map(r =>
      `${r.dt},${r.ts},${r.price},${r.pumpHigh},${r.score},${r.signal},${r.rsi_1h},${r.rsi_15m},${r.funding},${r.peak_zone},${r.vol_slope},${r.divergence},${r.red2},${r.rsi_delta},${r.buf_size}`
    );
    fs.writeFileSync(CSV_PATH, [hdr, ...rows].join('\n'), 'utf8');
    console.log(`\n  CSV exportado → ${path.resolve(CSV_PATH)}`);
  }

  console.log('');
}

main().catch(e => {
  console.error(`[FATAL] ${e.message}`);
  process.exit(1);
});
