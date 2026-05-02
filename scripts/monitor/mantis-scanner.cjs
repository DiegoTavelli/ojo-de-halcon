'use strict';
/**
 * mantis-scanner.cjs — Monitor pre-entrada para estrategia Mantis
 *
 * Mantis = short autónomo en pumps por agotamiento.
 * Este script cubre la FASE 3 del ciclo Mantis: esperar la señal de techo
 * confirmado en una coin ya pumpeada, para alertar al agente el momento exacto
 * de entrar en SHORT sin estar presente.
 *
 * FLUJO:
 *   1. El agente detecta una coin pumpeada y lanza este scanner
 *   2. Silencioso → [TICK] cada minuto mientras las condiciones no se alinean
 *   3. Techo confirmado → ALERT:MANTIS:ENTRY_SIGNAL con snapshot completo
 *   4. El agente evalúa el snapshot y ejecuta SHORT (LIMIT o MARKET)
 *   5. El agente lanza tp-watcher.cjs para la gestión post-entrada
 *   6. pm2 delete mantis-XXXUSDT — este proceso ya cumplió su rol
 *
 * SEÑAL DE TECHO — se dispara cuando se cumplen las 4 condiciones:
 *   ✓ RSI 1h > 72          — pump todavía en zona sobrecomprada (estructura de techo)
 *   ✓ 2 velas 15m rojas    — precio empezando a revertir desde el pico
 *   ✓ Volumen declinando   — última vela < 60% del pico de volumen reciente (agotamiento)
 *   ✓ Funding > 0.03%      — longs atrapados financiando el short
 *
 * Si solo se cumplen 3/4: ALERT:MANTIS:PARTIAL_SIGNAL — el agente evalúa
 * si el contexto justifica entrar igualmente (ej: pump >200% compensa RSI 1h 68).
 *
 * SALIDAS stdout (Claude Code Monitor escucha):
 *   [TICK]                       → chequeo normal — no actuar
 *   ALERT:MANTIS:ENTRY_SIGNAL    → 4/4 condiciones — entrar SHORT
 *   ALERT:MANTIS:PARTIAL_SIGNAL  → 3/4 condiciones — evaluar contexto
 *
 * Uso:
 *   node mantis-scanner.cjs --symbol=BUSDT --pump-high=0.3300
 *   node mantis-scanner.cjs --symbol=BUSDT --pump-high=0.3300 --mode=once
 *
 * Flags opcionales:
 *   --interval=1      minutos entre ticks (default: 1)
 *   --rsi-threshold=72  RSI 1h mínimo para considerar techo (default: 72)
 *   --funding-min=0.03  funding mínimo % (default: 0.03)
 *   --mode=once       corre una vez y termina (testing)
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── Parámetros CLI ───────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL        = argv.symbol;
let   PUMP_HIGH     = parseFloat(argv['pump-high'] || 0);
const INTERVAL      = parseInt(argv.interval || 1);
const RSI_THRESHOLD = parseFloat(argv['rsi-threshold'] || 72);
const FUNDING_MIN   = parseFloat(argv['funding-min'] || 0.03);
const RUN_ONCE      = argv.mode === 'once';

if (!SYMBOL) {
  process.stdout.write('[FATAL] Requerido: --symbol\n');
  process.exit(1);
}
if (PUMP_HIGH <= 0) {
  process.stdout.write('[FATAL] Requerido: --pump-high (precio del pico del pump)\n');
  process.exit(1);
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
    const d = await fetchJSON(`/fapi/v1/fundingRate?symbol=${SYMBOL}&limit=1`);
    return d.length ? parseFloat(d[0].fundingRate) * 100 : null;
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

// ─── Condiciones de techo ─────────────────────────────────────────────────────
/**
 * Evalúa si el precio está en zona de techo confirmado.
 *
 * Lógica de las 4 condiciones:
 *
 * 1. RSI 1h > RSI_THRESHOLD (default 72)
 *    → El pump sigue sobrecomprado en timeframe horario.
 *    → Por debajo de 65: la reversión ya comenzó, posiblemente tarde para entry óptima.
 *
 * 2. Últimas 2 velas 15m completadas son rojas (close < open)
 *    → Confirma reversión iniciada. Una sola vela puede ser ruido.
 *    → Usamos índices -2 y -3 (la vela en -1 está en formación).
 *
 * 3. Volumen último 15m < 60% del pico reciente (20 velas)
 *    → El pump se construyó con volumen masivo. Cuando se agota, volumen cae.
 *    → Ratio contra el PICO (no el promedio) porque el promedio está inflado por el pump.
 *
 * 4. Funding > FUNDING_MIN (default 0.03%)
 *    → Longs atrapados arriba pagan a los shorts. Confirma presión vendedora.
 *    → Funding negativo = no operar Mantis (ya codificado como lección BIOUSDT).
 */
function evaluateSignal(rsi1h, candles15m, funding) {
  const closes15m = candles15m.map(k => parseFloat(k[4]));
  const opens15m  = candles15m.map(k => parseFloat(k[1]));
  const vols15m   = candles15m.map(k => parseFloat(k[5]));

  // Condición 1 — RSI 1h overbought
  const cond1_rsi = rsi1h !== null && rsi1h > RSI_THRESHOLD;

  // Condición 2 — 2 velas 15m rojas completadas
  const c_last     = { o: opens15m.at(-2), c: closes15m.at(-2) }; // última completa
  const c_prev     = { o: opens15m.at(-3), c: closes15m.at(-3) }; // penúltima completa
  const cond2_red  = c_last.c < c_last.o && c_prev.c < c_prev.o;

  // Condición 3 — volumen declinando (último < 60% del pico en 20 velas)
  const volPeak    = Math.max(...vols15m.slice(-21, -1));
  const volLast    = vols15m.at(-2);
  const volRatio   = volPeak > 0 ? volLast / volPeak : 1;
  const cond3_vol  = volRatio < 0.60;

  // Condición 4 — funding positivo
  const cond4_fund = funding !== null && funding > FUNDING_MIN;

  const conditions = [cond1_rsi, cond2_red, cond3_vol, cond4_fund];
  const met        = conditions.filter(Boolean).length;

  // SL sugerido: sobre el pump high con buffer del 2.5%
  const sl_sugerido = (PUMP_HIGH * 1.025).toFixed(8).replace(/\.?0+$/, '');

  // Precio actual (última vela 15m en formación)
  const price = parseFloat(candles15m.at(-1)[4]);

  return {
    price,
    rsi1h:        rsi1h?.toFixed(1) ?? 'N/A',
    last2Red:     cond2_red,
    volRatio:     volRatio.toFixed(2),
    funding:      funding?.toFixed(4) ?? 'N/A',
    sl_sugerido,
    pump_high:    PUMP_HIGH,
    conditionsMet: met,
    detail: {
      rsi:     cond1_rsi,
      red2:    cond2_red,
      vol:     cond3_vol,
      funding: cond4_fund,
    },
  };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  let data;
  try {
    const [raw1h, raw15m, funding] = await Promise.all([
      get1hKlines(20),
      get15mKlines(25),
      getFunding(),
    ]);
    const closes1h = raw1h.map(k => parseFloat(k[4]));
    const rsi1h    = calcRSI(closes1h);
    data           = evaluateSignal(rsi1h, raw15m, funding);
    // Auto-actualizar pump_high si el precio hizo un nuevo high
    if (data.price > PUMP_HIGH) {
      PUMP_HIGH = data.price;
    }
  } catch (e) {
    process.stdout.write(`[TICK] ERROR: ${e.message}\n`);
    return;
  }

  const dt = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const { price, rsi1h, volRatio, funding, conditionsMet, detail, sl_sugerido } = data;

  // ── ALERT: 4/4 condiciones — señal de entrada completa ───────────────────
  if (conditionsMet === 4) {
    process.stdout.write(
      `ALERT:MANTIS:ENTRY_SIGNAL ${SYMBOL} ${dt}\n` +
      `price=${price} pump_high=${PUMP_HIGH} sl_sugerido=${sl_sugerido}\n` +
      `rsi_1h=${rsi1h} velas_red=SI vol_ratio=${volRatio} funding=${funding}%\n` +
      `condiciones=4/4 — TECHO CONFIRMADO\n` +
      `accion: SHORT MARKET o LIMIT en zona ${price}–${PUMP_HIGH} | SL sobre ${sl_sugerido}\n`
    );
    return;
  }

  // ── ALERT: 3/4 condiciones — señal parcial, el agente evalúa ─────────────
  if (conditionsMet === 3) {
    const missing = Object.entries(detail)
      .filter(([, v]) => !v)
      .map(([k]) => ({ rsi: 'RSI 1h bajo', red2: '2 velas rojas', vol: 'vol no declinando', funding: 'funding bajo' }[k]))
      .join(', ');
    process.stdout.write(
      `ALERT:MANTIS:PARTIAL_SIGNAL ${SYMBOL} ${dt}\n` +
      `price=${price} pump_high=${PUMP_HIGH}\n` +
      `rsi_1h=${rsi1h} velas_red=${detail.red2 ? 'SI' : 'NO'} vol_ratio=${volRatio} funding=${funding}%\n` +
      `condiciones=3/4 — falta: ${missing}\n` +
      `accion: evaluar si el contexto justifica entrada (pump size, funding, soporte)\n`
    );
    return;
  }

  // ── Tick normal ────────────────────────────────────────────────────────────
  process.stdout.write(
    `[TICK] ${dt} ${SYMBOL} price=${price} pump_high=${PUMP_HIGH} ` +
    `rsi_1h=${rsi1h} cond=${conditionsMet}/4 ` +
    `[rsi:${detail.rsi ? '✓' : '✗'} red2:${detail.red2 ? '✓' : '✗'} vol:${detail.vol ? '✓' : '✗'} fund:${detail.funding ? '✓' : '✗'}]\n`
  );
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(
    `[START] mantis-scanner ${SYMBOL} — pump_high=${PUMP_HIGH} ` +
    `rsi_threshold=${RSI_THRESHOLD} funding_min=${FUNDING_MIN}% interval=${INTERVAL}min\n`
  );

  await tick();
  if (RUN_ONCE) return;

  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
