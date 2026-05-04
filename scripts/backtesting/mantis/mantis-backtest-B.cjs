'use strict';
/**
 * mantis-backtest-B.cjs — Backtest Mantis Tipo B
 *
 * Tipo B: Short en agotamiento con funding estructural alto.
 * A diferencia del Tipo A (pump extremo + score ≥7), el Tipo B detecta
 * situaciones donde el funding sostenido >0.04% es el edge principal,
 * y el pump fue moderado (30-100%). No requiere scoring de exhaustion extremo.
 *
 * SEÑAL DE ENTRADA (todas requeridas):
 *   - funding > --funding-min (default 0.04%)
 *   - vol_4h vs promedio < --vol-threshold (default 0.40x) → agotamiento
 *   - rsi_1h < --rsi-max (default 60) → no sobrecomprado extremo
 *
 * JERARQUÍA A/B (evita doble clasificación):
 *   Si en el mismo tick el Tipo A habría dado ENTRY_SIGNAL (score ≥7),
 *   se clasifica como Tipo A y se excluye del resultado Tipo B.
 *   Esto permite correr ambos backtests sobre el mismo dataset sin superposición.
 *
 * ENTRADA SIMULADA:
 *   Modo MARKET: al precio del tick que detecta la señal.
 *   Modo LIMIT:  SELL LIMIT a precio+0.5% (SHORT). Se simula llenado si
 *                el HIGH de las próximas N velas 15m toca el precio LIMIT.
 *                Si no se llena en --limit-window velas → sin entrada.
 *
 * SALIDAS:
 *   TP = entry × 0.90 (-10%)
 *   SL = pump_high × 1.01 (pico reciente + 1%)
 *
 * Uso:
 *   node mantis-backtest-B.cjs --symbol=XNYUSDT --pump-high=0.00918 \
 *     --start=2026-04-28 --end=2026-05-03
 *
 *   node mantis-backtest-B.cjs --symbol=LABUSDT --pump-high=2.20 \
 *     --start=2026-04-28 --end=2026-05-03 --entry-mode=limit
 *
 * Flags:
 *   --symbol=         Par a analizar (requerido)
 *   --pump-high=      Precio del pico conocido (requerido)
 *   --start=          Fecha inicio YYYY-MM-DD
 *   --end=            Fecha fin YYYY-MM-DD (default: hoy)
 *   --funding-min=    Funding mínimo % para señal B (default: 0.04)
 *   --vol-threshold=  Vol ratio 4h máximo para señal B (default: 0.40)
 *   --rsi-max=        RSI 1h máximo para señal B (default: 60)
 *   --entry-mode=     "market" o "limit" (default: market)
 *   --limit-offset=   % por encima del precio para LIMIT SHORT (default: 0.5)
 *   --limit-window=   Velas 15m máximo para llenar el LIMIT (default: 8 = 2h)
 *   --outcome-window= Velas 15m para análisis post-entrada (default: 192 = 48h)
 *   --csv=            Ruta CSV de salida (opcional)
 *   --score-entry-a=  Umbral score Tipo A para excluir del resultado B (default: 7)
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
const FUNDING_MIN    = parseFloat(argv['funding-min']    || 0.04);
const VOL_THRESHOLD  = parseFloat(argv['vol-threshold']  || 0.40);
const RSI_MAX        = parseFloat(argv['rsi-max']        || 60);
const ENTRY_MODE     = argv['entry-mode'] || 'market';
const LIMIT_OFFSET   = parseFloat(argv['limit-offset']   || 0.5);
const LIMIT_WINDOW   = parseInt(argv['limit-window']     || 8);
const OUTCOME_WINDOW = parseInt(argv['outcome-window']   || 192);
const CSV_PATH       = argv.csv;
const SCORE_ENTRY_A  = parseInt(argv['score-entry-a']    || 7);
const FUNDING_MIN_A  = parseFloat(argv['funding-min-a']  || 0.03); // umbral funding para score A

const endTime   = argv.end
  ? new Date(argv.end + 'T23:59:59Z')
  : new Date();
const startTime = argv.start
  ? new Date(argv.start + 'T00:00:00Z')
  : new Date(endTime.getTime() - 7 * 86400_000);

if (!SYMBOL || PUMP_HIGH_ARG <= 0) {
  console.error('Uso: node mantis-backtest-B.cjs --symbol=X --pump-high=X');
  process.exit(1);
}

// ─── API ──────────────────────────────────────────────────────────────────────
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
    await new Promise(r => setTimeout(r, 250));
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

// ─── Score Tipo A (para jerarquía — idéntico al backtest A) ──────────────────
function calcScoreA(rsi_1h, rsi_15m, candles15m, funding, currentPrice, volLast, buf, pumpHigh) {
  let score = 0;
  if (funding !== null && funding < 0) return 0;
  if (currentPrice >= pumpHigh * 0.92) score += 2;
  if (funding !== null && funding > FUNDING_MIN_A) score += 2;
  const opens  = candles15m.map(k => parseFloat(k[1]));
  const closes = candles15m.map(k => parseFloat(k[4]));
  if (closes.at(-2) < opens.at(-2) && closes.at(-3) < opens.at(-3)) score += 1;
  if (buf.length >= 3) {
    const recent = buf.slice(-4).map(t => t.vol_last).concat([volLast]);
    let dec = 0;
    for (let i = 1; i < recent.length; i++) if (recent[i] < recent[i - 1]) dec++;
    if (dec >= Math.ceil(recent.length / 2)) score += 2;
  } else {
    const vols = candles15m.map(k => parseFloat(k[5]));
    const peak = Math.max(...vols.slice(-21, -1));
    if (peak > 0 && volLast / peak < 0.70) score += 2;
  }
  if (buf.length >= 3) {
    const ref = buf.at(-3);
    const priceDiff = currentPrice - ref.price;
    const rsiDiff   = (rsi_1h ?? 0) - (ref.rsi_1h ?? 0);
    if (priceDiff >= -(pumpHigh * 0.02) && rsiDiff <= -2) score += 3;
  } else {
    if (rsi_1h !== null && rsi_1h > 72) score += 1;
  }
  return score;
}

// ─── Señal Tipo B ─────────────────────────────────────────────────────────────
function isSignalB(funding, vol4hRatio, rsi1h) {
  if (funding === null || funding <= 0)  return false; // veto absoluto
  if (funding < FUNDING_MIN)             return false;
  if (vol4hRatio > VOL_THRESHOLD)        return false;
  if (rsi1h === null || rsi1h >= RSI_MAX) return false;
  return true;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🦗B Mantis Backtest Tipo B — ${SYMBOL}  pump_high=${PUMP_HIGH_ARG}`);
  console.log(`   Período: ${startTime.toISOString().slice(0, 10)} → ${endTime.toISOString().slice(0, 10)}`);
  console.log(`   Señal B: funding>${FUNDING_MIN}%  vol_4h<${VOL_THRESHOLD}x  rsi_1h<${RSI_MAX}`);
  console.log(`   Entrada: ${ENTRY_MODE.toUpperCase()}${ENTRY_MODE === 'limit' ? ` (+${LIMIT_OFFSET}%, ventana ${LIMIT_WINDOW} velas)` : ''}`);
  console.log(`   Jerarquía: si score Tipo A ≥${SCORE_ENTRY_A} → excluir de Tipo B\n`);

  const warmupMs  = 4 * 24 * 60 * 60_000;
  const fetchFrom = startTime.getTime() - warmupMs;

  process.stdout.write('↓ klines 15m... ');
  const klines15m = await fetchAllKlines('15m', fetchFrom, endTime.getTime());
  console.log(`${klines15m.length} velas`);

  process.stdout.write('↓ klines 1h... ');
  const klines1h  = await fetchAllKlines('1h',  fetchFrom, endTime.getTime());
  console.log(`${klines1h.length} velas`);

  process.stdout.write('↓ klines 4h... ');
  const klines4h  = await fetchAllKlines('4h',  fetchFrom, endTime.getTime());
  console.log(`${klines4h.length} velas`);

  process.stdout.write('↓ funding histórico... ');
  const fundingHistory = await fetchFundingHistory(fetchFrom, endTime.getTime());
  console.log(`${fundingHistory.length} registros\n`);

  function viewBefore(arr, ts, count) {
    const idx = arr.findLastIndex(k => k[0] < ts);
    if (idx < 0) return [];
    return arr.slice(Math.max(0, idx - count + 1), idx + 1);
  }

  function fundingAt(ts) {
    if (!fundingHistory.length) return null;
    const last = fundingHistory.findLast(f => parseInt(f.fundingTime) <= ts);
    if (!last) return null;
    return parseFloat(last.fundingRate) * 100;
  }

  // Vol ratio 4h: volumen de la última vela 4h cerrada vs promedio 20 velas previas
  function vol4hRatioAt(ts) {
    const v4h = viewBefore(klines4h, ts, 22);
    if (v4h.length < 5) return 1;
    const vols   = v4h.map(k => parseFloat(k[5]));
    const avg    = vols.slice(0, -1).reduce((a, b) => a + b, 0) / (vols.length - 1);
    const last   = vols.at(-1);
    return avg > 0 ? last / avg : 1;
  }

  // ── Simulación ────────────────────────────────────────────────────────────
  const simKlines = klines15m.filter(k => k[0] >= startTime.getTime());
  console.log(`▶ Simulando ${simKlines.length} ticks 15m...\n`);

  const bufA    = []; // buffer para score Tipo A (jerarquía)
  const results = [];
  const signals = [];
  let   inPosition = false;    // evitar señales superpuestas
  let   pumpHigh   = PUMP_HIGH_ARG;
  let   lastSignalTs = 0;

  for (let i = 0; i < simKlines.length; i++) {
    const c     = simKlines[i];
    const ts    = c[0];
    const price = parseFloat(c[4]);
    const vol   = parseFloat(c[5]);

    const v15 = viewBefore(klines15m, ts, 25);
    const v1h = viewBefore(klines1h,  ts, 20);
    if (v15.length < 15 || v1h.length < 15) continue;

    const rsi_1h  = calcRSI(v1h.map(k => parseFloat(k[4])));
    const rsi_15m = calcRSI(v15.map(k => parseFloat(k[4])));
    const funding  = fundingAt(ts);
    const vol4hR   = vol4hRatioAt(ts);

    if (price > pumpHigh) pumpHigh = price;

    // Jerarquía: calcular score A para excluir si corresponde
    const scoreA = calcScoreA(rsi_1h, rsi_15m, v15, funding, price, vol, bufA, pumpHigh);
    bufA.push({ ts, price, rsi_1h, rsi_15m, vol_last: vol, funding });
    if (bufA.length > 20) bufA.shift();

    const isTypeA = scoreA >= SCORE_ENTRY_A;
    const isTypeB = isSignalB(funding, vol4hR, rsi_1h);

    let signal = 'TICK';
    let excludedByA = false;

    if (isTypeB) {
      if (isTypeA) {
        signal = 'ALERT'; // señal B válida pero excluida por jerarquía Tipo A
        excludedByA = true;
      } else if (!inPosition && ts > lastSignalTs + 4 * 3600_000) {
        signal = 'ENTRY_SIGNAL';
      }
    }

    const dt = new Date(ts).toISOString().slice(0, 16).replace('T', ' ');

    // Columnas ordenadas para compatibilidad con SmartChart v2:
    // dt,ts,price,pump_high,score_a,signal,rsi_1h,rsi_15m,funding,vol4h_r,excluded_by_a
    results.push({
      dt, ts, price, pumpHigh, scoreA, signal,
      rsi_1h:    rsi_1h?.toFixed(2) ?? 'N/A',
      rsi_15m:   rsi_15m?.toFixed(2) ?? 'N/A',
      funding:   funding?.toFixed(4) ?? '',
      vol4h_r:   vol4hR.toFixed(3),
      excluded_by_a: excludedByA ? 1 : 0,
    });

    if (signal === 'ENTRY_SIGNAL') {
      console.log(`🟠 ${dt}  TIPO B  price=${price}  pump_high=${pumpHigh.toFixed(6)}`);
      console.log(`   funding=${funding?.toFixed(4)}%  vol4h_r=${vol4hR.toFixed(3)}x  rsi_1h=${rsi_1h?.toFixed(1)}`);
      signals.push({ ...results.at(-1), simIndex: i });
      lastSignalTs = ts;
    } else if (signal === 'ALERT' && excludedByA) {
      console.log(`⬜ ${dt}  Tipo B detectado pero excluido — score A=${scoreA} ≥${SCORE_ENTRY_A}`);
    }
  }

  // ── Outcome ───────────────────────────────────────────────────────────────
  if (signals.length > 0) {
    console.log(`\n${'─'.repeat(65)}`);
    console.log(`OUTCOME Tipo B (SHORT — ventana ${OUTCOME_WINDOW} velas / ${OUTCOME_WINDOW / 4}h)`);
    console.log(`${'─'.repeat(65)}`);

    const outcomes = [];

    for (const sig of signals) {
      const marketEntry = sig.price;
      const limitPrice  = marketEntry * (1 + LIMIT_OFFSET / 100); // LIMIT por encima (SHORT)
      const futureAll   = klines15m.filter(k => k[0] > sig.ts);

      // Simular llenado de LIMIT
      let entryPrice = null;
      let entryDelay = 0;

      if (ENTRY_MODE === 'market') {
        entryPrice = marketEntry;
      } else {
        // Buscar si el HIGH de las próximas LIMIT_WINDOW velas toca el limitPrice
        const fillCandles = futureAll.slice(0, LIMIT_WINDOW);
        for (let j = 0; j < fillCandles.length; j++) {
          if (parseFloat(fillCandles[j][2]) >= limitPrice) {
            entryPrice = limitPrice;
            entryDelay = j + 1;
            break;
          }
        }
        if (!entryPrice) {
          console.log(`\n  Entrada: ${sig.dt}  price_signal=${marketEntry}  limit=${limitPrice.toFixed(8)}`);
          console.log(`  → LIMIT NO LLENADO en ${LIMIT_WINDOW} velas (${LIMIT_WINDOW / 4}h) — señal descartada`);
          outcomes.push('LIMIT_NOT_FILLED');
          continue;
        }
      }

      const sl     = pumpHigh * 1.01;
      const tp     = entryPrice * 0.90; // -10%

      const future = futureAll.slice(entryDelay, entryDelay + OUTCOME_WINDOW);

      let maxProfit = 0, maxLoss = 0;
      let tpHit = false, slHit = false;
      let tpDt  = '', slDt = '';

      for (const fk of future) {
        const hi  = parseFloat(fk[2]);
        const lo  = parseFloat(fk[3]);
        const cl  = parseFloat(fk[4]);
        const fdt = new Date(fk[0]).toISOString().slice(0, 16).replace('T', ' ');
        const pnl = (entryPrice - cl) / entryPrice * 100;
        if (pnl > maxProfit) maxProfit = pnl;
        if (pnl < maxLoss)   maxLoss   = pnl;
        if (!slHit && hi >= sl)  { slHit = true; slDt = fdt; }
        if (!tpHit && lo <= tp)  { tpHit = true; tpDt = fdt; }
      }

      const firstSl = slHit ? future.findIndex(k => parseFloat(k[2]) >= sl) : Infinity;
      const firstTp = tpHit ? future.findIndex(k => parseFloat(k[3]) <= tp) : Infinity;
      const result  = slHit && firstSl < firstTp ? 'SL_HIT'
                    : tpHit                       ? 'TP_HIT'
                    : future.length < OUTCOME_WINDOW ? 'OPEN_END_OF_DATA'
                    : 'OPEN_VENTANA_CERRADA';

      const entryInfo = ENTRY_MODE === 'limit'
        ? `entry(LIMIT)=${entryPrice.toFixed(8)} delay=${entryDelay} velas`
        : `entry(MARKET)=${entryPrice}`;

      console.log(`\n  Señal: ${sig.dt}  ${entryInfo}`);
      console.log(`  pump_high=${sig.pumpHigh.toFixed(6)}  SL=${sl.toFixed(8)}  TP=${tp.toFixed(8)}`);
      console.log(`  funding=${sig.funding}%  vol4h=${sig.vol4h_r}x  rsi_1h=${sig.rsi_1h}  score_A=${sig.scoreA}`);
      console.log(`  Max profit: +${maxProfit.toFixed(2)}%   Max loss: ${maxLoss.toFixed(2)}%`);
      console.log(`  TP (-10%): ${tpHit ? `✅ ${tpDt}` : '❌ no alcanzado'}`);
      console.log(`  SL:        ${slHit ? `💀 ${slDt}` : '✅ no tocado'}`);
      console.log(`  → ${result}`);

      outcomes.push(result);
    }

    const wins    = outcomes.filter(o => o === 'TP_HIT').length;
    const losses  = outcomes.filter(o => o === 'SL_HIT').length;
    const noFill  = outcomes.filter(o => o === 'LIMIT_NOT_FILLED').length;
    const open    = outcomes.filter(o => o.startsWith('OPEN')).length;
    const valid   = outcomes.length - noFill;

    console.log(`\n${'═'.repeat(65)}`);
    console.log(`RESUMEN Tipo B — ${SYMBOL}  ${results.length} ticks simulados`);
    console.log(`${'═'.repeat(65)}`);
    console.log(`  Señales Tipo B detectadas:      ${signals.length}`);
    console.log(`  Excluidas por jerarquía Tipo A: ${results.filter(r => r.excluded_by_a).length}`);
    if (ENTRY_MODE === 'limit') {
      console.log(`  LIMIT no llenados:              ${noFill}`);
      console.log(`  Entradas efectivas:             ${valid}`);
    }
    if (valid > 0) {
      console.log(`  Win rate (TP -10%):  ${wins}/${valid} = ${(wins / valid * 100).toFixed(0)}%`);
      console.log(`  Loss rate (SL hit):  ${losses}/${valid}`);
      if (open > 0) console.log(`  Sin resolución:      ${open}`);
    }
    console.log(`${'═'.repeat(65)}`);
  } else {
    console.log('\n  Sin señales Tipo B en el período analizado.');
    console.log('  Sugerencias: ampliar el rango de fechas, ajustar --funding-min o --vol-threshold.');
  }

  // ── CSV ───────────────────────────────────────────────────────────────────
  if (CSV_PATH) {
    // Columnas compatibles con SmartChart v2 parser:
    // posición 4 = score (score_a), posición 5 = signal — debe coincidir con parseMantisCSV()
    const hdr  = 'dt,ts,price,pump_high,score_a,signal,rsi_1h,rsi_15m,funding,vol4h_r,excluded_by_a';
    const rows = results.map(r =>
      `${r.dt},${r.ts},${r.price},${r.pumpHigh},${r.scoreA},${r.signal},${r.rsi_1h},${r.rsi_15m},${r.funding},${r.vol4h_r},${r.excluded_by_a}`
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
