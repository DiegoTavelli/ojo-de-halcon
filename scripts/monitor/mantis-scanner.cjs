'use strict';
/**
 * mantis-scanner.cjs v2 — Scanner pre-entrada Mantis con buffer temporal y score ponderado
 *
 * DIFERENCIAS vs v1:
 *   - Polling cada 30s (configurable --interval-seconds, default: 30)
 *   - Buffer circular en memoria: almacena últimos 20 ticks (~10min a 30s)
 *   - Score ponderado 0-10 en vez de semáforo binario 4/4
 *   - Divergencia bajista: precio en techo pero RSI declinando → señal más fuerte
 *   - Pendiente de volumen: tendencia de los últimos N ticks, no ratio puntual
 *   - RSI 15m como confirmación adicional de la divergencia
 *
 * SCORE PONDERADO (máximo 10 puntos):
 *   [3] Divergencia bajista RSI 1h — precio cerca del peak pero RSI bajó ≥2 puntos
 *       (requiere ≥3 ticks en buffer; si buffer vacío se usa fallback RSI>72)
 *   [2] Pendiente de volumen negativa — ≥3 de los últimos 5 ticks con vol declinante
 *       (si buffer <5 se usa fallback ratio instantáneo <0.70)
 *   [2] Funding > funding_min (default 0.03%)
 *   [1] 2+ velas 15m completadas rojas
 *   [2] Precio en zona de techo — price >= pump_high × 0.92 (no colapsó ya)
 *
 * SEÑALES:
 *   score ≥7 → ALERT:MANTIS:ENTRY_SIGNAL   — entrar SHORT
 *   score 5-6 → ALERT:MANTIS:PARTIAL_SIGNAL — evaluar contexto
 *   score <5  → [TICK] silencioso
 *
 * SALIDAS stdout (Claude Code Monitor escucha):
 *   [TICK]                       → chequeo normal — no actuar
 *   ALERT:MANTIS:ENTRY_SIGNAL    → score ≥7 — entrar SHORT
 *   ALERT:MANTIS:PARTIAL_SIGNAL  → score 5-6 — evaluar contexto
 *
 * Uso:
 *   node mantis-scanner.cjs --symbol=LABUSDT --pump-high=3.45
 *   node mantis-scanner.cjs --symbol=LABUSDT --pump-high=3.45 --mode=once
 *
 * Flags opcionales:
 *   --interval-seconds=30  segundos entre ticks (default: 30)
 *   --rsi-threshold=72     RSI 1h mínimo para fallback (default: 72)
 *   --funding-min=0.03     funding mínimo % para score (default: 0.03)
 *   --c0-min-funding=0.18  funding mínimo % para activar el scanner — si funding < este valor → SKIP total (default: 0.18)
 *   --score-entry=7        score mínimo para ENTRY_SIGNAL (default: 7)
 *   --score-partial=5      score mínimo para PARTIAL_SIGNAL (default: 5)
 *   --buffer-size=20       ticks a mantener en buffer (default: 20)
 *   --mode=once            corre una vez y termina (testing)
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── Parámetros CLI ───────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL          = argv.symbol;
let   PUMP_HIGH       = parseFloat(argv['pump-high'] || 0);
const INTERVAL_SEC    = parseInt(argv['interval-seconds'] || 30);
const RSI_THRESHOLD   = parseFloat(argv['rsi-threshold'] || 72);
const FUNDING_MIN     = parseFloat(argv['funding-min'] || 0.03);
const C0_MIN_FUNDING  = parseFloat(argv['c0-min-funding'] || 0.18); // gate: funding < este % → pump activo, no entrar
const SCORE_ENTRY     = parseInt(argv['score-entry'] || 7);
const SCORE_PARTIAL   = parseInt(argv['score-partial'] || 5);
const BUFFER_SIZE     = parseInt(argv['buffer-size'] || 20);
const RUN_ONCE        = argv.mode === 'once';

if (!SYMBOL) {
  process.stdout.write('[FATAL] Requerido: --symbol\n');
  process.exit(1);
}
if (PUMP_HIGH <= 0) {
  process.stdout.write('[FATAL] Requerido: --pump-high (precio del pico del pump)\n');
  process.exit(1);
}

// ─── Buffer circular ──────────────────────────────────────────────────────────
/**
 * Cada entrada del buffer:
 * { ts: number, price: number, rsi_1h: number|null, rsi_15m: number|null,
 *   vol_last: number, funding: number|null }
 */
const buffer = [];

// ─── Estado PARTIAL_SIGNAL (one-shot con reset) ───────────────────────────────
// Emite PARTIAL solo cuando la condición cambia de <SCORE_PARTIAL a >=SCORE_PARTIAL.
// Si el score sube a ENTRY o baja por debajo de PARTIAL → resetea para la próxima transición.
let partialSent = false;

function pushBuffer(entry) {
  buffer.push(entry);
  if (buffer.length > BUFFER_SIZE) buffer.shift();
}

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      {
        hostname: 'fapi.binance.com',
        path: urlPath,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => {
          try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
        });
      }
    ).on('error', reject);
  });
}

async function get1hKlines(limit = 20) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=1h&limit=${limit}`);
}

async function get15mKlines(limit = 25) {
  return fetchJSON(`/fapi/v1/klines?symbol=${SYMBOL}&interval=15m&limit=${limit}`);
}

async function getFunding() {
  try {
    const d = await fetchJSON(`/fapi/v1/premiumIndex?symbol=${SYMBOL}`);
    return d.lastFundingRate != null ? parseFloat(d.lastFundingRate) * 100 : null;
  } catch { return null; }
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

// ─── Score ponderado ──────────────────────────────────────────────────────────
/**
 * Evalúa el score de techo (0-10) con el buffer temporal.
 *
 * PUNTOS 1 — Divergencia bajista RSI 1h [3 pts]
 *   Precio cerca del pico (>= pump_high × 0.95) PERO RSI 1h bajó ≥2 puntos
 *   desde hace ≥3 ticks. Esto distingue un techo real de un RSI alto sin dirección.
 *   Fallback si buffer <3: RSI actual > RSI_THRESHOLD (señal simple, vale 1 pt).
 *
 * PUNTOS 2 — Pendiente de volumen negativa [2 pts]
 *   ≥3 de los últimos 5 ticks en buffer muestran volumen declinante (cada uno < anterior).
 *   Fallback si buffer <3: ratio instantáneo < 0.70 (igual que v1).
 *
 * PUNTOS 3 — Funding positivo [2 pts]
 *   funding > FUNDING_MIN. Si funding negativo → score total = 0 (veto absoluto).
 *
 * PUNTOS 4 — 2+ velas 15m rojas completadas [1 pt]
 *   Confirmación de que la reversión ya comenzó en timeframe corto.
 *
 * PUNTOS 5 — Precio en zona de techo [2 pts]
 *   price >= pump_high × 0.92. Evita entrar cuando el precio ya colapsó
 *   y la oportunidad de SHORT óptimo ya pasó.
 */
function calcScore(rsi_1h, rsi_15m, candles15m, funding, currentPrice, volLast) {
  let score = 0;
  const detail = {};

  // ── Veto absoluto: funding negativo ───────────────────────────────────────
  if (funding !== null && funding < 0) {
    return { score: 0, detail: { veto: 'funding_negativo' }, volRatio: null };
  }

  // ── Precio en zona de techo [2 pts] ───────────────────────────────────────
  const inPeakZone = currentPrice >= PUMP_HIGH * 0.92;
  if (inPeakZone) { score += 2; detail.peak_zone = true; }
  else             { detail.peak_zone = false; }

  // ── Funding positivo [2 pts] ──────────────────────────────────────────────
  const fundingOk = funding !== null && funding > FUNDING_MIN;
  if (fundingOk) { score += 2; detail.funding = true; }
  else           { detail.funding = false; }

  // ── 2 velas 15m rojas [1 pt] ──────────────────────────────────────────────
  const opens15m  = candles15m.map(k => parseFloat(k[1]));
  const closes15m = candles15m.map(k => parseFloat(k[4]));
  const red2 = closes15m.at(-2) < opens15m.at(-2) && closes15m.at(-3) < opens15m.at(-3);
  if (red2) { score += 1; detail.red2 = true; }
  else      { detail.red2 = false; }

  // ── Pendiente de volumen [2 pts] ──────────────────────────────────────────
  let volRatio = null;
  if (buffer.length >= 3) {
    // Último 5 ticks (incluyendo el actual que aún no está en buffer)
    const recent = buffer.slice(-4).map(t => t.vol_last).concat([volLast]);
    let declines = 0;
    for (let i = 1; i < recent.length; i++) {
      if (recent[i] < recent[i - 1]) declines++;
    }
    const volSlopeNeg = declines >= Math.ceil(recent.length / 2);
    if (volSlopeNeg) { score += 2; detail.vol_slope = true; }
    else             { detail.vol_slope = false; }
    detail.vol_declines = `${declines}/${recent.length - 1}`;
  } else {
    // Fallback: ratio instantáneo contra pico de las últimas 20 velas 15m
    const vols15m = candles15m.map(k => parseFloat(k[5]));
    const volPeak = Math.max(...vols15m.slice(-21, -1));
    volRatio = volPeak > 0 ? volLast / volPeak : 1;
    if (volRatio < 0.70) { score += 2; detail.vol_slope = true; }
    else                 { detail.vol_slope = false; }
    detail.vol_fallback = true;
  }

  // ── Divergencia bajista RSI 1h [3 pts] ───────────────────────────────────
  if (buffer.length >= 3) {
    // Comparar RSI actual vs hace 3 ticks
    const ref       = buffer.at(-3);
    const priceDiff = currentPrice - ref.price;          // positivo = precio subió
    const rsiDiff   = (rsi_1h ?? 0) - (ref.rsi_1h ?? 0); // negativo = RSI bajó
    // Divergencia: precio relativamente plano/arriba, RSI bajando ≥2 puntos
    const divergence = priceDiff >= -(PUMP_HIGH * 0.02) && rsiDiff <= -2;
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
    // Fallback: RSI alto simple (vale 1 pt, no 3)
    if (rsi_1h !== null && rsi_1h > RSI_THRESHOLD) {
      score += 1;
      detail.rsi_fallback = true;
      detail.rsi_1h_value = rsi_1h.toFixed(1);
    } else {
      detail.rsi_fallback = false;
      detail.rsi_1h_value = rsi_1h?.toFixed(1) ?? 'N/A';
    }
  }

  // RSI 15m como info adicional (no suma pts pero va en el snapshot)
  detail.rsi_15m = rsi_15m?.toFixed(1) ?? 'N/A';
  detail.rsi_1h  = rsi_1h?.toFixed(1)  ?? 'N/A';

  return { score, detail, volRatio };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  let rsi_1h, rsi_15m, candles15m, funding, price, volLast;

  try {
    const [raw1h, raw15m, fund] = await Promise.all([
      get1hKlines(20),
      get15mKlines(25),
      getFunding(),
    ]);

    const closes1h  = raw1h.map(k => parseFloat(k[4]));
    const closes15m = raw15m.map(k => parseFloat(k[4]));
    const vols15m   = raw15m.map(k => parseFloat(k[5]));

    rsi_1h    = calcRSI(closes1h);
    rsi_15m   = calcRSI(closes15m);
    candles15m = raw15m;
    funding   = fund;
    price     = parseFloat(raw15m.at(-1)[4]);   // última vela 15m (en formación)
    volLast   = parseFloat(raw15m.at(-2)[5]);   // última vela 15m CERRADA

    // Auto-actualizar pump_high si el precio hace nuevo high
    if (price > PUMP_HIGH) PUMP_HIGH = price;

  } catch (e) {
    process.stdout.write(`[TICK] ERROR: ${e.message}\n`);
    return;
  }

  // ── C0 gate: funding mínimo para que el pump esté en fase de distribución real ──
  if (funding !== null && funding < C0_MIN_FUNDING) {
    process.stdout.write(`[TICK] C0_SKIP: funding=${funding.toFixed(4)}% < ${C0_MIN_FUNDING}% — pump activo, longs no exhaustos\n`);
    return;
  }

  // Calcular score antes de pushear al buffer (el buffer no tiene el tick actual aún)
  const { score, detail, volRatio } = calcScore(rsi_1h, rsi_15m, candles15m, funding, price, volLast);

  // Agregar tick al buffer (después del score para no contaminar la comparación)
  pushBuffer({ ts: Date.now(), price, rsi_1h, rsi_15m, vol_last: volLast, funding });

  const dt         = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const sl_sug     = (PUMP_HIGH * 1.025).toFixed(8).replace(/\.?0+$/, '');
  const fundingStr = funding?.toFixed(4) ?? 'N/A';
  const bufLen     = buffer.length;

  // ── ENTRY_SIGNAL: score ≥ umbral ────────────────────────────────────────
  // Reset del estado partial para que si el score baja y vuelve a 3/4, re-emita
  partialSent = false;

  if (score >= SCORE_ENTRY) {
    const div = detail.divergence
      ? `divergencia=SI (rsi_delta=${detail.rsi_delta} price_delta=${detail.price_delta_pct}%)`
      : `rsi_fallback=${detail.rsi_1h_value}`;

    process.stdout.write(
      `ALERT:MANTIS:ENTRY_SIGNAL ${SYMBOL} ${dt}\n` +
      `score=${score}/10 — TECHO CONFIRMADO\n` +
      `price=${price} pump_high=${PUMP_HIGH} sl_sugerido=${sl_sug}\n` +
      `rsi_1h=${detail.rsi_1h} rsi_15m=${detail.rsi_15m} funding=${fundingStr}%\n` +
      `${div}\n` +
      `vol_slope=${detail.vol_slope} ${detail.vol_declines ?? `ratio_fallback=${volRatio}`}\n` +
      `red2=${detail.red2} peak_zone=${detail.peak_zone} buffer=${bufLen}/${BUFFER_SIZE}\n` +
      `accion: SHORT MARKET en zona ${price} | SL sobre ${sl_sug}\n`
    );
    return;
  }

  // ── PARTIAL_SIGNAL: score en zona media (one-shot — solo al entrar en la zona) ──
  if (score >= SCORE_PARTIAL) {
    if (!partialSent) {
      partialSent = true;
      const missing = [];
      if (!detail.divergence && !detail.rsi_fallback) missing.push('divergencia RSI (-3pts)');
      if (!detail.vol_slope)  missing.push('vol declinante (-2pts)');
      if (!detail.funding)    missing.push('funding bajo (-2pts)');
      if (!detail.red2)       missing.push('2 velas rojas (-1pt)');
      if (!detail.peak_zone)  missing.push('precio alejado del pico (-2pts)');

      process.stdout.write(
        `ALERT:MANTIS:PARTIAL_SIGNAL ${SYMBOL} ${dt}\n` +
        `score=${score}/10 — evaluar contexto (no actuar — solo tomar contexto)\n` +
        `price=${price} pump_high=${PUMP_HIGH}\n` +
        `rsi_1h=${detail.rsi_1h} rsi_15m=${detail.rsi_15m} funding=${fundingStr}%\n` +
        `falta: ${missing.join(' | ')}\n` +
        `buffer=${bufLen}/${BUFFER_SIZE}\n`
      );
    }
    return;
  }

  // Score cayó por debajo de PARTIAL → resetear para detectar la próxima subida
  partialSent = false;

  // ── Veto por funding negativo ────────────────────────────────────────────
  if (detail.veto) {
    process.stdout.write(
      `[TICK] ${dt} ${SYMBOL} VETO:${detail.veto} price=${price} funding=${fundingStr}% — no operar\n`
    );
    return;
  }

  // ── Tick normal ─────────────────────────────────────────────────────────
  const divStr = buffer.length >= 3
    ? `div=${detail.divergence ? '✓' : '✗'}(Δrsi=${detail.rsi_delta})`
    : `rsi_fallback=${detail.rsi_1h_value ?? 'N/A'}`;

  process.stdout.write(
    `[TICK] ${dt} ${SYMBOL} price=${price} pump_high=${PUMP_HIGH} score=${score}/10 ` +
    `[${divStr} vol=${detail.vol_slope ? '✓' : '✗'} red2=${detail.red2 ? '✓' : '✗'} ` +
    `fund=${detail.funding ? '✓' : '✗'} zone=${detail.peak_zone ? '✓' : '✗'}] ` +
    `buf=${bufLen}/${BUFFER_SIZE}\n`
  );
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(
    `[START] mantis-scanner v2 ${SYMBOL} — pump_high=${PUMP_HIGH} ` +
    `interval=${INTERVAL_SEC}s score_entry=${SCORE_ENTRY} score_partial=${SCORE_PARTIAL} ` +
    `buffer=${BUFFER_SIZE} funding_min=${FUNDING_MIN}%\n`
  );

  await tick();
  if (RUN_ONCE) return;

  setInterval(tick, INTERVAL_SEC * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
