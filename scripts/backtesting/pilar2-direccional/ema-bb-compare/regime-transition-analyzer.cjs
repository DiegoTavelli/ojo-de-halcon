'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// REGIME TRANSITION ANALYZER
// ═══════════════════════════════════════════════════════════════════════════════
//
// OBJETIVO: Validar la teoría del Range Shift de Cardwell aplicada a crypto.
//
// HIPÓTESIS A VALIDAR:
//   H1: Cuando CI>62 cae a <55 (transición lateral→trend), el RSI plateau del
//       símbolo estaba activo en los candles previos.
//       → ¿El plateau predice que se acerca una transición?
//
//   H2: El RSI floor shift (piso del RSI sube de 40→50) se detecta N candles
//       ANTES de que el CI confirme la transición.
//       → ¿Ventaja temporal del range shift detector vs CI?
//
//   H3: La dirección del floor shift (sube=bullish, baja=bearish) predice
//       correctamente la dirección del precio post-transición.
//       → ¿Podemos saber hacia dónde va antes de verlo en el precio?
//
// OUTPUT: Eventos individuales con fechas (verificables en chart) + estadísticas
//
// DATOS: 13 meses, klines 1h, 4 símbolos piloto (SOL, AVAX, ATOM, DOT)
// FECHA: Mayo 2025 → Junio 2026
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

// ── CONFIGURACIÓN ─────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'AVAXUSDT', 'ATOMUSDT', 'DOTUSDT'];

// Ventana de análisis: 13 meses atrás desde hoy
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000); // ~13 meses

// Parámetros de indicadores
const CI_PERIOD    = 14;
const RSI_PERIOD   = 14;
const BB_PERIOD    = 20;
const BB_STD       = 2;

// Umbrales de régimen
const CI_LATERAL_MIN  = 62;  // CI > 62 = lateral confirmado
const CI_TREND_MAX    = 55;  // CI < 55 = trend confirmado
const CI_LATERAL_MIN_REQUIRED_CANDLES = 5; // mínimo de velas lateral antes de transición

// Umbrales del plateau (SignalContextService usa estos mismos valores)
const PLATEAU_OVERBOUGHT_MIN  = 58;
const PLATEAU_OVERBOUGHT_MAX  = 72;
const PLATEAU_OVERSOLD_MIN    = 28;
const PLATEAU_OVERSOLD_MAX    = 42;
const PLATEAU_MIN_CANDLES     = 3;  // hipótesis base
const PLATEAU_STRICT_CANDLES  = 5;  // hipótesis estricta

// Floor shift detection
const FLOOR_WINDOW   = 4; // velas 1h para calcular floor (4 horas)
const FLOOR_SHIFT_PTS = 5; // diferencia mínima para considerar un shift

// Medición de outcome post-transición
const OUTCOME_WINDOWS = [4, 8, 24]; // horas después de la transición

// Zona horaria argentina (UTC-3) para fechas legibles
const ART_OFFSET_MS = -3 * 60 * 60 * 1000;

// ── UTILIDADES ────────────────────────────────────────────────────────────────

function tsToART(ts) {
  const d = new Date(ts + ART_OFFSET_MS);
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' ART';
}

// Fetch paginado — Binance devuelve máx 1000 velas por request
async function fetchKlines1h(symbol, startMs, endMs) {
  const all = [];
  let cursor = startMs;
  const limit = 1000;

  while (cursor < endMs) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=1h&startTime=${cursor}&endTime=${endMs}&limit=${limit}`;
    const batch = await new Promise((res, rej) =>
      https.get(
        { hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );

    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const b of batch) {
      all.push({ t: +b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4], v: +b[5] });
    }

    if (batch.length < limit) break;
    cursor = +batch[batch.length - 1][0] + 3600000; // siguiente hora
    await new Promise(r => setTimeout(r, 120)); // rate limit gentil
  }

  return all;
}

// ── CÁLCULOS DE INDICADORES ───────────────────────────────────────────────────

// RSI de Wilder (smoothing exponencial, el estándar)
function calcRsi(closes, period) {
  const rsi = new Array(closes.length).fill(50);
  if (closes.length <= period) return rsi;

  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff; else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

// Choppiness Index 14: mide qué porcentaje del movimiento total es ATR acumulado
// CI = 100 × log10(ATR14sum / (Max14high - Min14low)) / log10(14)
// CI → 100 = máximo lateral | CI → 0 = máximo trending
function calcCI(highs, lows, closes, period) {
  const ci = new Array(closes.length).fill(50);
  for (let i = period; i < closes.length; i++) {
    let atrSum = 0;
    let maxHigh = -Infinity, minLow = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const prevClose = j === 0 ? closes[j] : closes[j - 1];
      const tr = Math.max(
        highs[j] - lows[j],
        Math.abs(highs[j] - prevClose),
        Math.abs(lows[j] - prevClose)
      );
      atrSum += tr;
      if (highs[j] > maxHigh) maxHigh = highs[j];
      if (lows[j] < minLow) minLow = lows[j];
    }
    const range = maxHigh - minLow;
    ci[i] = range > 0
      ? Math.max(0, Math.min(100, 100 * Math.log10(atrSum / range) / Math.log10(period)))
      : 50;
  }
  return ci;
}

// Bollinger Bands mid (SMA20)
function calcBBMid(closes, period) {
  const mid = new Array(closes.length).fill(NaN);
  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    mid[i] = sum / period;
  }
  return mid;
}

// Plateau detector: cuántas velas consecutivas tiene el RSI dentro del rango [min, max]
function calcPlateau(rsi, minR, maxR) {
  const candles = new Array(rsi.length).fill(0);
  let streak = 0;
  for (let i = 0; i < rsi.length; i++) {
    if (rsi[i] >= minR && rsi[i] <= maxR) {
      streak++;
    } else {
      streak = 0;
    }
    candles[i] = streak;
  }
  return candles;
}

// RSI floor: mínimo del RSI en una ventana deslizante de N velas
function calcRsiFloor(rsi, window) {
  const floor = new Array(rsi.length).fill(50);
  for (let i = window - 1; i < rsi.length; i++) {
    let min = Infinity;
    for (let j = i - window + 1; j <= i; j++) {
      if (rsi[j] < min) min = rsi[j];
    }
    floor[i] = min;
  }
  return floor;
}

// ── ANÁLISIS DE TRANSICIONES ──────────────────────────────────────────────────

function analyzeTransitions(bars, rsi, ci, bbMid) {
  const closes = bars.map(b => b.c);
  const overboughtPlateauCandles = calcPlateau(rsi, PLATEAU_OVERBOUGHT_MIN, PLATEAU_OVERBOUGHT_MAX);
  const oversoldPlateauCandles   = calcPlateau(rsi, PLATEAU_OVERSOLD_MIN,   PLATEAU_OVERSOLD_MAX);
  const rsiFloor = calcRsiFloor(rsi, FLOOR_WINDOW);

  const transitions = [];
  let lateralStreakStart = -1;
  let lateralStreakCount = 0;

  for (let i = 1; i < bars.length - 24; i++) {
    // Rastrear streak lateral
    if (ci[i] > CI_LATERAL_MIN) {
      if (lateralStreakCount === 0) lateralStreakStart = i;
      lateralStreakCount++;
    } else {
      // CI salió de la zona lateral
      if (lateralStreakCount >= CI_LATERAL_MIN_REQUIRED_CANDLES && ci[i] < CI_TREND_MAX) {
        // EVENTO DE TRANSICIÓN DETECTADO
        const t = i; // candle de transición

        // ── Condiciones pre-transición (qué había en los candles anteriores) ──
        const pre1 = i - 1; // 1h antes
        const pre3 = i - 3; // 3h antes
        const pre6 = i - 6; // 6h antes

        // ¿Estaba activo el overbought plateau? (señal que usamos en BB_DUAL SHORT)
        const overboughtPre1 = overboughtPlateauCandles[pre1];
        const overboughtPre3 = overboughtPlateauCandles[pre3] > 0 ? overboughtPlateauCandles[pre3] : 0;
        const oversoldPre1   = oversoldPlateauCandles[pre1];
        const oversoldPre3   = oversoldPlateauCandles[pre3] > 0 ? oversoldPlateauCandles[pre3] : 0;

        // ¿El RSI floor había subido? (range shift detector)
        const floorNow  = rsiFloor[pre1];  // piso de las últimas 4h
        const floorPrev = rsiFloor[Math.max(0, pre1 - FLOOR_WINDOW)]; // piso de las 4h anteriores
        const floorShift = floorNow - floorPrev;
        const floorShiftDetected = Math.abs(floorShift) >= FLOOR_SHIFT_PTS;
        const floorShiftDirection = floorShift > 0 ? 'BULLISH' : floorShift < 0 ? 'BEARISH' : 'NONE';

        // ── Outcome: dirección del precio después de la transición ──
        const priceAtTransition = closes[t];
        const outcomes = {};
        for (const window of OUTCOME_WINDOWS) {
          const futureIdx = Math.min(t + window, bars.length - 1);
          const futurePrice = closes[futureIdx];
          const changePct = (futurePrice - priceAtTransition) / priceAtTransition * 100;
          outcomes[`${window}h`] = {
            price: futurePrice,
            changePct: changePct.toFixed(2),
            direction: changePct > 0.5 ? 'UP' : changePct < -0.5 ? 'DOWN' : 'FLAT'
          };
        }

        // ── ¿El floor shift predijo correctamente la dirección? ──
        const primaryOutcome = outcomes['8h'].direction;
        const floorPredictionCorrect = floorShiftDetected && (
          (floorShiftDirection === 'BULLISH' && primaryOutcome === 'UP') ||
          (floorShiftDirection === 'BEARISH' && primaryOutcome === 'DOWN')
        );

        // ── ¿Cuántos candles antes del cruce el floor shift fue detectable? ──
        let floorLeadCandles = 0;
        if (floorShiftDetected) {
          for (let back = 1; back <= 8; back++) {
            const idx = pre1 - back;
            if (idx < FLOOR_WINDOW) break;
            const floorBack = rsiFloor[idx];
            const floorBackPrev = rsiFloor[Math.max(0, idx - FLOOR_WINDOW)];
            if (Math.abs(floorBack - floorBackPrev) >= FLOOR_SHIFT_PTS) {
              floorLeadCandles = back;
            } else {
              break;
            }
          }
        }

        transitions.push({
          ts:          bars[t].t,
          date:        tsToART(bars[t].t),
          ciAtTransition: ci[t].toFixed(1),
          ciLateralDuration: lateralStreakCount,
          lateralStartDate: tsToART(bars[lateralStreakStart].t),

          // RSI en el momento de la transición
          rsiAtTransition: rsi[t].toFixed(1),

          // Plateau previo (señal BB_DUAL)
          overboughtPlateau_1h: overboughtPre1,  // velas en plateau 1h antes
          overboughtPlateau_3h: overboughtPre3,  // velas en plateau 3h antes
          oversoldPlateau_1h:   oversoldPre1,
          oversoldPlateau_3h:   oversoldPre3,
          hadPlateau3c: overboughtPre3 >= PLATEAU_MIN_CANDLES || oversoldPre3 >= PLATEAU_MIN_CANDLES,
          hadPlateau5c: overboughtPre3 >= PLATEAU_STRICT_CANDLES || oversoldPre3 >= PLATEAU_STRICT_CANDLES,
          plateauType:  overboughtPre3 >= PLATEAU_MIN_CANDLES ? 'OVERBOUGHT' :
                        oversoldPre3   >= PLATEAU_MIN_CANDLES ? 'OVERSOLD' : 'NONE',

          // Range shift detector
          rsiFloor_now:       floorNow.toFixed(1),
          rsiFloor_prev:      floorPrev.toFixed(1),
          floorShift:         floorShift.toFixed(1),
          floorShiftDetected,
          floorShiftDirection,
          floorLeadCandles,   // cuántos candles ANTES ya era detectable

          // Outcome
          outcomes,
          primaryOutcome,
          floorPredictionCorrect,
        });
      }

      lateralStreakCount = 0;
      lateralStreakStart = -1;
    }
  }

  return transitions;
}

// ── ESTADÍSTICAS ──────────────────────────────────────────────────────────────

function computeStats(transitions, label) {
  const n = transitions.length;
  if (n === 0) return { label, n, note: 'sin eventos' };

  const withPlateau3c = transitions.filter(t => t.hadPlateau3c).length;
  const withPlateau5c = transitions.filter(t => t.hadPlateau5c).length;
  const withFloorShift = transitions.filter(t => t.floorShiftDetected).length;

  const floorShiftCorrect = transitions.filter(t => t.floorShiftDetected && t.floorPredictionCorrect).length;
  const floorShiftAccuracy = withFloorShift > 0 ? (floorShiftCorrect / withFloorShift * 100).toFixed(1) : 'N/A';

  const avgLeadCandles = transitions
    .filter(t => t.floorShiftDetected && t.floorLeadCandles > 0)
    .reduce((sum, t) => sum + t.floorLeadCandles, 0) /
    Math.max(1, transitions.filter(t => t.floorShiftDetected && t.floorLeadCandles > 0).length);

  // Distribución de outcomes
  const upCount8h   = transitions.filter(t => t.outcomes['8h'].direction === 'UP').length;
  const downCount8h = transitions.filter(t => t.outcomes['8h'].direction === 'DOWN').length;
  const flatCount8h = transitions.filter(t => t.outcomes['8h'].direction === 'FLAT').length;

  return {
    label,
    n,
    // H1: ¿el plateau predice que viene una transición?
    plateau3cRate:   `${withPlateau3c}/${n} (${(withPlateau3c/n*100).toFixed(0)}%)`,
    plateau5cRate:   `${withPlateau5c}/${n} (${(withPlateau5c/n*100).toFixed(0)}%)`,
    // H2: ¿el floor shift se detectó antes del CI?
    floorShiftRate:  `${withFloorShift}/${n} (${(withFloorShift/n*100).toFixed(0)}%)`,
    avgLeadCandles:  avgLeadCandles.toFixed(1) + 'h de ventaja',
    // H3: ¿predice la dirección correcta?
    floorShiftAccuracy: floorShiftAccuracy + '%',
    // Distribución de outcomes
    outcomes8h: `↑${upCount8h} ↓${downCount8h} →${flatCount8h}`,
  };
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log(' REGIME TRANSITION ANALYZER');
  console.log(` Período: ${tsToART(START_MS)} → ${tsToART(END_MS)}`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log('═══════════════════════════════════════════════════════════\n');
  console.log(' HIPÓTESIS:');
  console.log('   H1: plateau ≥3c antes de transición → CI no es el único detector');
  console.log('   H2: RSI floor shift detectado N horas antes del cruce CI<55');
  console.log('   H3: dirección del floor shift = dirección del precio 8h después');
  console.log('───────────────────────────────────────────────────────────\n');

  const allTransitions = [];

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ Fetching ${symbol}...`);
    const bars = await fetchKlines1h(symbol, START_MS, END_MS);
    process.stdout.write(` ${bars.length} velas 1h\n`);

    if (bars.length < CI_PERIOD + 50) {
      console.log(`  ⚠ Datos insuficientes para ${symbol}\n`);
      continue;
    }

    const closes = bars.map(b => b.c);
    const highs   = bars.map(b => b.h);
    const lows    = bars.map(b => b.l);

    const rsi   = calcRsi(closes, RSI_PERIOD);
    const ci    = calcCI(highs, lows, closes, CI_PERIOD);
    const bbMid = calcBBMid(closes, BB_PERIOD);

    const transitions = analyzeTransitions(bars, rsi, ci, bbMid);

    console.log(`\n── ${symbol} — ${transitions.length} eventos de transición ──\n`);

    // Imprimir eventos individuales (verificables en chart)
    for (const ev of transitions) {
      const dir8h = ev.outcomes['8h'].direction;
      const dirColor = dir8h === 'UP' ? '↑' : dir8h === 'DOWN' ? '↓' : '→';

      console.log(`  ${ev.date}`);
      console.log(`    Lateral: ${ev.lateralStartDate} → ahora (${ev.ciLateralDuration}h)`);
      console.log(`    CI:  ${ev.ciAtTransition} (cruzó <55)  |  RSI 1h: ${ev.rsiAtTransition}`);

      // Plateau info
      if (ev.hadPlateau3c) {
        const type = ev.plateauType;
        const candles = type === 'OVERBOUGHT' ? ev.overboughtPlateau_3h : ev.oversoldPlateau_3h;
        console.log(`    Plateau ${type}: ${candles} velas antes del cruce ${ev.hadPlateau5c ? '✅ (≥5c STRICT)' : '⚠ (3-4c BASE)'}`);
      } else {
        console.log(`    Plateau: NONE — no había señal BB_DUAL pre-transición`);
      }

      // Floor shift info
      if (ev.floorShiftDetected) {
        const lead = ev.floorLeadCandles > 0 ? `${ev.floorLeadCandles}h de ventaja` : 'sin ventaja temporal';
        const correct = ev.floorPredictionCorrect ? '✅ correcto' : '❌ incorrecto';
        console.log(`    Floor shift: ${ev.rsiFloor_prev} → ${ev.rsiFloor_now} (${ev.floorShiftDirection}) ${correct} | ${lead}`);
      } else {
        console.log(`    Floor shift: no detectado (Δ=${ev.floorShift}pts < ${FLOOR_SHIFT_PTS}pts)`);
      }

      // Outcome
      console.log(`    Outcome: 4h ${ev.outcomes['4h'].changePct}% | 8h ${ev.outcomes['8h'].changePct}% ${dirColor} | 24h ${ev.outcomes['24h'].changePct}%`);
      console.log('');
    }

    const stats = computeStats(transitions, symbol);
    allTransitions.push(...transitions.map(t => ({ ...t, symbol })));

    console.log(`  📊 Resumen ${symbol}:`);
    console.log(`     Eventos totales: ${stats.n}`);
    console.log(`     H1 — plateau ≥3c antes de transición: ${stats.plateau3cRate}`);
    console.log(`     H1 — plateau ≥5c (estricto):          ${stats.plateau5cRate}`);
    console.log(`     H2 — floor shift detectado:           ${stats.floorShiftRate}`);
    console.log(`     H2 — ventaja temporal promedio:       ${stats.avgLeadCandles}`);
    console.log(`     H3 — floor shift predice dirección:   ${stats.floorShiftAccuracy}`);
    console.log(`     Outcomes 8h (↑/↓/→):                 ${stats.outcomes8h}`);
    console.log('');
  }

  // ── RESUMEN GLOBAL ──────────────────────────────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════');
  console.log(' RESUMEN GLOBAL — todos los símbolos combinados');
  console.log('═══════════════════════════════════════════════════════════');
  const globalStats = computeStats(allTransitions, 'GLOBAL');
  console.log(`  Total eventos: ${globalStats.n}`);
  console.log(`  H1 — plateau ≥3c: ${globalStats.plateau3cRate}`);
  console.log(`  H1 — plateau ≥5c: ${globalStats.plateau5cRate}`);
  console.log(`  H2 — floor shift: ${globalStats.floorShiftRate}`);
  console.log(`  H2 — ventaja temporal: ${globalStats.avgLeadCandles}`);
  console.log(`  H3 — dirección correcta: ${globalStats.floorShiftAccuracy}`);
  console.log(`  Outcomes 8h: ${globalStats.outcomes8h}`);
  console.log('');

  // ── INTERPRETACIÓN ──────────────────────────────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════');
  console.log(' CÓMO LEER LOS RESULTADOS');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('');
  console.log('  H1 (plateau ≥3c rate > 50%):');
  console.log('    → El plateau estaba activo en la mayoría de transiciones.');
  console.log('    → Esto valida que BB_DUAL entraba en zona de pre-transición.');
  console.log('    → Si rate < 30%: el plateau no predice transiciones — revisar thresholds.');
  console.log('');
  console.log('  H2 (floor shift rate + ventaja temporal):');
  console.log('    → Si floor shift detectado > 60% de los casos Y ventaja > 2h:');
  console.log('       el range shift detector es útil para cerrar BB_DUAL antes.');
  console.log('    → Si ventaja < 1h: no vale la complejidad, mejor solo el CI.');
  console.log('');
  console.log('  H3 (dirección correcta > 60%):');
  console.log('    → El floor shift tiene valor predictivo real sobre la dirección.');
  console.log('    → < 55%: apenas mejor que azar — no usar para determinar dirección.');
  console.log('');
  console.log('  VERIFICACIÓN MANUAL:');
  console.log('    Tomá cualquier fecha listada arriba, abrí el chart 1h del símbolo');
  console.log('    y verificá que el CI efectivamente cayó de >62 a <55 en esa fecha.');
  console.log('    Si la fecha no coincide → hay un bug en los cálculos.');
  console.log('');
}

main().catch(e => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
