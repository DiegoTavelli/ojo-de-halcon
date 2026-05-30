'use strict';
/**
 * sc-bc-recovery-v1-2026-05.cjs
 *
 * Pregunta central:
 *   Dado un SC/BC en velas 15m, ¿con qué probabilidad el precio se mueve
 *   ≥X% a favor en las siguientes N velas 15m (15min, 30min, 45min, 75min)?
 *   ¿Cambia esa probabilidad según el RSI 1h y según hace cuántas velas fue el SC/BC?
 *
 * Criterios SC (Selling Climax → LONG):
 *   CLV > 0.5  + vol > 3x baseline + range > 1.5x ATR
 *
 * Criterios BC (Buying Climax → SHORT):
 *   CLV < -0.5 + vol > 3x baseline + range > 1.5x ATR
 *
 * Ventana de detección: actual + hasta 5 velas anteriores (75 minutos hacia atrás)
 * → permite evaluar si el SC/BC "envejece" y pierde fuerza predictiva
 *
 * Uso:
 *   node sc-bc-recovery-v1-2026-05.cjs --symbol=NEARUSDT --days=365
 *   node sc-bc-recovery-v1-2026-05.cjs --symbol=SUIUSDT  --days=365
 *   node sc-bc-recovery-v1-2026-05.cjs --symbol=APTUSDT  --days=365
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

const args   = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; })
);
const SYMBOL      = (args.symbol || 'NEARUSDT').toUpperCase();
const DAYS        = parseInt(args.days || 365);
const DETECT_BACK = parseInt(args['detect-back'] || 5);  // velas hacia atrás para detectar SC/BC
const END_TS      = Date.now();
const START_TS    = END_TS - DAYS * 86_400_000;

// Parámetros de detección (ajustables post-backtest con literatura)
const CLV_THRESHOLD = 0.5;   // SC: CLV > +0.5 | BC: CLV < -0.5
const VOL_RATIO_MIN = 3.0;   // vol ≥ 3× promedio 20 velas
const RANGE_ATR_MIN = 1.5;   // range ≥ 1.5× ATR(14)
const ATR_PERIOD    = 14;
const BASELINE_WIN  = 20;

// Ventanas de recovery a analizar (en velas 15m)
const RECOVERY_WINDOWS  = [1, 2, 3, 5];  // 15min, 30min, 45min, 75min
// Umbrales de profit a medir
const PROFIT_THRESHOLDS = [0.005, 0.010, 0.015];  // 0.5%, 1.0%, 1.5%

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAll(symbol, interval) {
  const all = []; let from = START_TS;
  while (from < END_TS) {
    const batch = await fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${from}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 180));
  }
  return all;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcClv(h, l, c) {
  const range = h - l;
  return range > 0 ? ((c - l) / range) * 2 - 1 : 0;
}

function calcATR(candles, i, period) {
  if (i < period) return null;
  let sum = 0;
  for (let j = i - period + 1; j <= i; j++) {
    const h = parseFloat(candles[j][2]), l = parseFloat(candles[j][3]);
    const prevC = j > 0 ? parseFloat(candles[j-1][4]) : l;
    sum += Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
  }
  return sum / period;
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag * (period-1) + Math.max(d, 0)) / period;
    al = (al * (period-1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── Recovery desde el momento de la señal BB (no desde el SC/BC) ─────────────
// entryIdx = vela donde llega la señal BB (puede ser distinta a la SC/BC)
// scIdx    = vela donde ocurrió el SC/BC (0..DETECT_BACK velas antes)
function analyzeRecovery(candles, entryIdx, type) {
  const entryClose = parseFloat(candles[entryIdx][4]);
  const result = {};

  for (const w of RECOVERY_WINDOWS) {
    result[w] = {};
    for (const thr of PROFIT_THRESHOLDS) {
      let maxFavor = 0;
      let adverseHit = false;

      for (let k = 1; k <= w && entryIdx + k < candles.length; k++) {
        const h = parseFloat(candles[entryIdx + k][2]);
        const l = parseFloat(candles[entryIdx + k][3]);

        if (type === 'SC') {
          // LONG: precio sube (high) — adverso si baja demasiado
          maxFavor = Math.max(maxFavor, (h - entryClose) / entryClose);
          if ((entryClose - l) / entryClose > thr) adverseHit = true;
        } else {
          // BC → SHORT: precio baja (low) — adverso si sube demasiado
          maxFavor = Math.max(maxFavor, (entryClose - l) / entryClose);
          if ((h - entryClose) / entryClose > thr) adverseHit = true;
        }
      }

      const thrKey = thr.toFixed(3);  // '0.005', '0.010', '0.015' — consistente
      result[w][thrKey] = {
        profit:     maxFavor >= thr,
        adverseHit,
        maxFavorPct: (maxFavor * 100).toFixed(2),
      };
    }
  }
  return result;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────
const pct = (n, d) => d === 0 ? '   — ' : `${((n/d)*100).toFixed(1)}%`;

function winsFor(events, window, thrKey) {
  return events.filter(e => e.recovery?.[window]?.[thrKey]?.profit).length;
}

// Imprime una fila de la tabla
// Formato: label | n | [por cada window: 0.5% 1.0% 1.5%]
function printRow(label, events) {
  const n = events.length;
  if (n === 0) { process.stdout.write(`  ${label.padEnd(28)}  n=   0\n`); return; }

  let row = `  ${label.padEnd(28)}  n=${String(n).padStart(4)}`;
  for (const w of RECOVERY_WINDOWS) {
    const w1 = pct(winsFor(events, w, '0.005'), n);
    const w2 = pct(winsFor(events, w, '0.010'), n);
    const w3 = pct(winsFor(events, w, '0.015'), n);
    row += `  │ ${w1} ${w2} ${w3}`;
  }
  process.stdout.write(row + '\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(`\nDescargando ${SYMBOL} 15m (${DAYS}d)...\n`);
  const raw15m = await fetchAll(SYMBOL, '15m');
  process.stdout.write(`  ${raw15m.length} velas OK\n`);

  process.stdout.write(`Descargando ${SYMBOL} 1h...\n`);
  const raw1h = await fetchAll(SYMBOL, '1h');
  process.stdout.write(`  ${raw1h.length} velas OK\n\n`);

  // RSI 1h por timestamp: buscar la vela 1h más reciente ≤ ts15m
  const rsi1hCache = new Map();
  const getRsi1h = (idx15m) => {
    if (rsi1hCache.has(idx15m)) return rsi1hCache.get(idx15m);
    const ts15 = parseInt(raw15m[idx15m][0]);
    let best = -1;
    for (let j = 0; j < raw1h.length; j++) {
      if (parseInt(raw1h[j][0]) <= ts15) best = j;
      else break;
    }
    const rsi = best < ATR_PERIOD + 1 ? 50
      : calcRSI(raw1h.slice(Math.max(0, best - 28), best + 1).map(k => parseFloat(k[4])), 14);
    rsi1hCache.set(idx15m, rsi);
    return rsi;
  };

  const scEvents = [], bcEvents = [], baseEvents = [];

  for (let i = BASELINE_WIN + ATR_PERIOD + DETECT_BACK; i < raw15m.length - 6; i++) {
    const baseline = raw15m.slice(i - BASELINE_WIN, i)
      .reduce((s, k) => s + parseFloat(k[5]), 0) / BASELINE_WIN;
    const atr = calcATR(raw15m, i, ATR_PERIOD);
    if (!atr || baseline <= 0) continue;

    // Buscar SC/BC en la ventana: vela actual + hasta DETECT_BACK anteriores
    let foundSc = null, foundBc = null;
    for (let back = 0; back <= DETECT_BACK; back++) {
      const ci = i - back;
      const h = parseFloat(raw15m[ci][2]);
      const l = parseFloat(raw15m[ci][3]);
      const c = parseFloat(raw15m[ci][4]);
      const v = parseFloat(raw15m[ci][5]);

      const clv       = calcClv(h, l, c);
      const volRatio  = v / baseline;
      const rangePct  = (h - l) / c;
      const atrPct    = atr / c;
      const rangeVsAtr = rangePct / atrPct;

      const passVol   = volRatio  >= VOL_RATIO_MIN;
      const passRange = rangeVsAtr >= RANGE_ATR_MIN;

      if (passVol && passRange) {
        if (!foundSc && clv >= CLV_THRESHOLD)  foundSc = { back, clv, volRatio, rangeVsAtr };
        if (!foundBc && clv <= -CLV_THRESHOLD) foundBc = { back, clv, volRatio, rangeVsAtr };
      }
    }

    const rsi1h     = getRsi1h(i);
    const rsi1hBkt  = rsi1h < 30 ? 'RSI1h<30'
                    : rsi1h < 40 ? 'RSI1h 30-40'
                    : rsi1h < 50 ? 'RSI1h 40-50'
                    : 'RSI1h >50';

    if (foundSc) {
      scEvents.push({ rsi1h, rsi1hBkt, back: foundSc.back, clv: foundSc.clv,
        recovery: analyzeRecovery(raw15m, i, 'SC') });
    }
    if (foundBc && !foundSc) {   // no mezclar el mismo bar en los dos
      bcEvents.push({ rsi1h, rsi1hBkt, back: foundBc.back, clv: foundBc.clv,
        recovery: analyzeRecovery(raw15m, i, 'BC') });
    }
    // Baseline: muestra aleatoria ~2% de velas sin SC/BC
    if (!foundSc && !foundBc && Math.random() < 0.02) {
      baseEvents.push({ rsi1h, rsi1hBkt,
        recovery: analyzeRecovery(raw15m, i, 'SC') });
    }
  }

  // ─── Output ─────────────────────────────────────────────────────────────────
  const bar = '═'.repeat(112);
  const sep = '─'.repeat(112);

  process.stdout.write(`\n${bar}\n`);
  process.stdout.write(` SC/BC RECOVERY | ${SYMBOL} | ${DAYS}d | detección hasta ${DETECT_BACK} velas atrás (${DETECT_BACK*15}min)\n`);
  process.stdout.write(` Criterios: CLV±${CLV_THRESHOLD} | vol >${VOL_RATIO_MIN}x | range >${RANGE_ATR_MIN}x ATR\n`);
  process.stdout.write(`${bar}\n\n`);

  // Cabecera de columnas
  process.stdout.write(`  ${''.padEnd(28)}  ${''.padStart(4)}`);
  for (const w of RECOVERY_WINDOWS) {
    const mins = w * 15;
    process.stdout.write(`  │──── En ${String(mins).padStart(2)}min ────`);
  }
  process.stdout.write('\n');
  process.stdout.write(`  ${'Segmento'.padEnd(28)}  ${'N'.padStart(4)}`);
  for (const w of RECOVERY_WINDOWS) {
    process.stdout.write(`  │ +0.5%  +1.0%  +1.5%`);
  }
  process.stdout.write('\n');
  process.stdout.write(`  ${sep.slice(0, 110)}\n`);

  // ── SC → LONG ──────────────────────────────────────────────────────────────
  process.stdout.write(`\n  ▶ SELLING CLIMAX → LONG (precio spike abajo → recovery)\n`);
  process.stdout.write(`    Señal: CLV > +0.5 (cerró en la mitad superior tras el spike)\n\n`);

  printRow('SC TODOS', scEvents);

  process.stdout.write(`\n  Por RSI 1h al momento de la señal:\n`);
  printRow('  RSI 1h < 30 (muy oversold)', scEvents.filter(e => e.rsi1hBkt === 'RSI1h<30'));
  printRow('  RSI 1h 30-40', scEvents.filter(e => e.rsi1hBkt === 'RSI1h 30-40'));
  printRow('  RSI 1h 40-50 (neutro)', scEvents.filter(e => e.rsi1hBkt === 'RSI1h 40-50'));
  printRow('  RSI 1h > 50 (bullish)', scEvents.filter(e => e.rsi1hBkt === 'RSI1h >50'));

  process.stdout.write(`\n  Por cuántas velas atrás fue el SC (¿pierde fuerza con el tiempo?):\n`);
  for (let b = 0; b <= DETECT_BACK; b++) {
    const label = b === 0 ? `  SC en vela actual (t=0)` : `  SC hace ${b} vela${b>1?'s':''} (${b*15}min atrás)`;
    printRow(label, scEvents.filter(e => e.back === b));
  }

  // ── BC → SHORT ─────────────────────────────────────────────────────────────
  process.stdout.write(`\n${'─'.repeat(112)}\n`);
  process.stdout.write(`\n  ▶ BUYING CLIMAX → SHORT (precio spike arriba → reversal)\n`);
  process.stdout.write(`    Señal: CLV < -0.5 (cerró en la mitad inferior tras el spike)\n\n`);

  printRow('BC TODOS', bcEvents);

  process.stdout.write(`\n  Por RSI 1h al momento de la señal:\n`);
  printRow('  RSI 1h < 30 (muy oversold)', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h<30'));
  printRow('  RSI 1h 30-40', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h 30-40'));
  printRow('  RSI 1h 40-50 (neutro)', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h 40-50'));
  printRow('  RSI 1h > 50 (bullish)', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h >50'));

  process.stdout.write(`\n  Por cuántas velas atrás fue el BC (¿pierde fuerza con el tiempo?):\n`);
  for (let b = 0; b <= DETECT_BACK; b++) {
    const label = b === 0 ? `  BC en vela actual (t=0)` : `  BC hace ${b} vela${b>1?'s':''} (${b*15}min atrás)`;
    printRow(label, bcEvents.filter(e => e.back === b));
  }

  // ── Baseline ────────────────────────────────────────────────────────────────
  process.stdout.write(`\n${'─'.repeat(112)}\n`);
  process.stdout.write(`\n  ▶ BASELINE — velas sin SC/BC (muestra aleatoria ~2%)\n`);
  process.stdout.write(`    Referencia: ¿cuánto se mueve el precio en condiciones normales?\n\n`);
  printRow('Baseline (sin SC/BC)', baseEvents);

  // ── Veredicto ───────────────────────────────────────────────────────────────
  process.stdout.write(`\n${bar}\n`);
  process.stdout.write(` VEREDICTO AUTOMÁTICO (threshold validación: WR ≥ 65% en 3 velas a +0.5%)\n`);
  process.stdout.write(`${bar}\n`);

  const checkSegment = (label, events, type) => {
    const n = events.length;
    if (n < 10) { process.stdout.write(` ${label.padEnd(35)} n=${n} — muestra insuficiente\n`); return; }
    const wr3v = winsFor(events, 3, '0.005') / n * 100;
    const wr5v = winsFor(events, 5, '0.005') / n * 100;
    const ok = wr3v >= 65 ? '✅' : wr3v >= 55 ? '⚠️ ' : '❌';
    process.stdout.write(` ${ok} ${label.padEnd(35)} n=${String(n).padStart(4)}  3v+0.5%=${wr3v.toFixed(1)}%  5v+0.5%=${wr5v.toFixed(1)}%\n`);
  };

  process.stdout.write(`\n SC → LONG:\n`);
  checkSegment('SC todos', scEvents, 'SC');
  checkSegment('SC + RSI1h < 30', scEvents.filter(e => e.rsi1hBkt === 'RSI1h<30'), 'SC');
  checkSegment('SC + RSI1h > 50', scEvents.filter(e => e.rsi1hBkt === 'RSI1h >50'), 'SC');
  checkSegment('SC en vela actual (t=0)', scEvents.filter(e => e.back === 0), 'SC');
  checkSegment('SC hace ≤2 velas (≤30min)', scEvents.filter(e => e.back <= 2), 'SC');

  process.stdout.write(`\n BC → SHORT:\n`);
  checkSegment('BC todos', bcEvents, 'BC');
  checkSegment('BC + RSI1h < 30', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h<30'), 'BC');
  checkSegment('BC + RSI1h > 50', bcEvents.filter(e => e.rsi1hBkt === 'RSI1h >50'), 'BC');
  checkSegment('BC en vela actual (t=0)', bcEvents.filter(e => e.back === 0), 'BC');
  checkSegment('BC hace ≤2 velas (≤30min)', bcEvents.filter(e => e.back <= 2), 'BC');

  process.stdout.write(`\n Baseline (referencia):\n`);
  checkSegment('Sin SC/BC', baseEvents, 'SC');
  process.stdout.write(`${bar}\n\n`);
}

run().catch(err => { process.stderr.write(`ERROR: ${err.message}\n${err.stack}\n`); process.exit(1); });
