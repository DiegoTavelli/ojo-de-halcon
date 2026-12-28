/**
 * spy-ic-computer.cjs
 *
 * Calcula IC (Information Coefficient) e ICIR para SPY usando RSI Wilder.
 *
 * Adaptaciones vs cripto:
 *   - Marco estructural S1: vela DIARIA (en lugar de 4h)
 *   - RSI extremo: vela 1h (igual que cripto)
 *   - Retorno forward: cierre del día siguiente (en lugar de 4h)
 *   - Sin funding, sin S2
 *
 * S1 DAILY:
 *   BULL  = precio > EMA21d Y pendiente EMA21d positiva
 *   BEAR  = precio < EMA21d Y pendiente EMA21d negativa
 *   NEUTRAL = resto
 *
 * RSI zone (1h):
 *   EXTREME_OB = RSI ≥ 70
 *   EXTREME_OS = RSI ≤ 30
 *   NEUTRAL    = resto
 *
 * Signal key: "S1+RSI_ZONE"  (ej: "BULL+EXTREME_OS")
 *
 * Uso: node spy-ic-computer.cjs
 */

const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '../data/spy');
const OUT_DIR  = path.resolve(__dirname, '../data/spy');

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

function calcRsi(closes, period = 14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return rsi;

  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d; else avgLoss += -d;
  }
  avgGain /= period;
  avgLoss /= period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

// ─── EMA ─────────────────────────────────────────────────────────────────────

function calcEma(closes, period) {
  const k   = 2 / (period + 1);
  const ema = new Array(closes.length).fill(null);
  let seed  = null;
  for (let i = 0; i < closes.length; i++) {
    if (closes[i] == null) continue;
    if (seed === null) { seed = closes[i]; ema[i] = seed; continue; }
    seed = closes[i] * k + seed * (1 - k);
    ema[i] = seed;
  }
  return ema;
}

// ─── S1 desde velas diarias ───────────────────────────────────────────────────

function buildS1Map(dailyCandles) {
  const closes = dailyCandles.map(c => c.c);
  const ema21  = calcEma(closes, 21);

  // Mapa: timestamp inicio del día → S1
  const map = new Map();
  for (let i = 22; i < dailyCandles.length; i++) {
    const price = closes[i];
    const e     = ema21[i];
    const ePrev = ema21[i - 1];
    if (e == null || ePrev == null) continue;

    let s1;
    if (price > e && e > ePrev)      s1 = 'BULL';
    else if (price < e && e < ePrev) s1 = 'BEAR';
    else                              s1 = 'NEUTRAL';

    map.set(dailyCandles[i].t, s1);
  }
  return map;
}

function getS1ForTs(ts, s1Map, dailyCandles) {
  // Buscar el día que corresponde a este timestamp 1h
  const date = new Date(ts);
  // Inicio del día en UTC (Yahoo devuelve timestamps en UTC pero ajustados a mercado NY)
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

  // Buscar el día más cercano anterior en el mapa
  let best = null;
  for (const [dayTs, s1] of s1Map) {
    if (dayTs <= dayStart) best = s1;
    else break;
  }
  return best ?? 'NEUTRAL';
}

// ─── RSI Zone ─────────────────────────────────────────────────────────────────

function getRsiZone(rsi) {
  if (rsi >= 70) return 'EXTREME_OB';
  if (rsi <= 30) return 'EXTREME_OS';
  return 'NEUTRAL';
}

// ─── IC / ICIR ────────────────────────────────────────────────────────────────

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 5) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  return dx2 === 0 || dy2 === 0 ? 0 : num / Math.sqrt(dx2 * dy2);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const candles1h = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'spy_1h.json'), 'utf-8'));
  const candles1d = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'spy_1d.json'), 'utf-8'));

  console.log(`Datos: ${candles1h.length} velas 1h, ${candles1d.length} velas 1d`);

  // S1 map desde diarias
  const s1Map = buildS1Map(candles1d);

  // RSI 14 sobre cierres 1h
  const closes1h = candles1h.map(c => c.c);
  const rsi1h    = calcRsi(closes1h, 14);

  // Construir señales: por cada cierre 1h con RSI extremo, registrar retorno forward 1d
  // "forward 1d" = retorno hasta el cierre del día siguiente (aproximamos con +6 velas 1h)
  const FORWARD_BARS = 6; // ~6h hábiles ≈ 1 día de mercado

  // Agrupar por signal key
  const buckets = new Map(); // key → { signals: number[], returns: number[] }

  for (let i = 14; i < candles1h.length - FORWARD_BARS; i++) {
    if (rsi1h[i] == null) continue;

    const zone = getRsiZone(rsi1h[i]);
    if (zone === 'NEUTRAL') continue;

    const s1  = getS1ForTs(candles1h[i].t, s1Map, candles1d);
    const key = `${s1}+${zone}`;

    // Señal continua: usa el RSI como intensidad (0-1 normalizado hacia la dirección esperada)
    // OS → esperamos subida: señal = (50 - RSI) / 50  → más fuerte cuanto más bajo el RSI
    // OB → esperamos bajada: señal = (RSI - 50) / 50  → más fuerte cuanto más alto el RSI
    // El retorno se firma según la dirección esperada
    let signal, signedReturn;
    const entryPrice = candles1h[i].c;
    const exitPrice  = candles1h[i + FORWARD_BARS].c;
    const rawReturn  = (exitPrice - entryPrice) / entryPrice;

    if (zone === 'EXTREME_OS') {
      signal      = (50 - rsi1h[i]) / 50;   // >0 siempre (RSI ≤ 30 → señal ≥ 0.4)
      signedReturn = rawReturn;               // esperamos subida → retorno positivo es bueno
    } else {
      signal      = (rsi1h[i] - 50) / 50;   // >0 siempre (RSI ≥ 70 → señal ≥ 0.4)
      signedReturn = -rawReturn;              // esperamos bajada → retorno negativo es bueno
    }

    if (!buckets.has(key)) buckets.set(key, { signals: [], returns: [] });
    buckets.get(key).signals.push(signal);
    buckets.get(key).returns.push(signedReturn);
  }

  // Calcular IC por ventana deslizante (mensual) para ICIR
  const results = [];
  for (const [key, { signals, returns }] of buckets) {
    if (signals.length < 10) continue;

    // IC global
    const ic = pearson(signals, returns);

    // ICIR: IC / std(IC mensual)
    // Aproximamos con ventanas de 30 obs
    const WIN = 30;
    const monthlyIcs = [];
    for (let start = 0; start + WIN <= signals.length; start += WIN) {
      const s = signals.slice(start, start + WIN);
      const r = returns.slice(start, start + WIN);
      monthlyIcs.push(pearson(s, r));
    }
    const meanIc = monthlyIcs.reduce((a, b) => a + b, 0) / monthlyIcs.length;
    const varIc  = monthlyIcs.reduce((a, b) => a + (b - meanIc) ** 2, 0) / monthlyIcs.length;
    const stdIc  = Math.sqrt(varIc);
    const icir   = stdIc === 0 ? 0 : meanIc / stdIc;

    // Win rate: retorno ya viene signado (>0 = acierto)
    const wins = returns.filter(r => r > 0).length;
    const wr   = wins / returns.length;

    results.push({ key, n: signals.length, ic, icir, wr });
  }

  // Ordenar por ICIR desc
  results.sort((a, b) => Math.abs(b.icir) - Math.abs(a.icir));

  // Mostrar resultados
  console.log('\n══════════════════════════════════════════════════════');
  console.log('  SPY — IC Matrix: Information Coefficient por señal');
  console.log('══════════════════════════════════════════════════════');
  console.log(`${'Señal'.padEnd(28)} ${'N'.padStart(5)} ${'IC'.padStart(8)} ${'ICIR'.padStart(8)} ${'WR%'.padStart(6)}`);
  console.log('─'.repeat(60));
  for (const r of results) {
    const icStr   = (r.ic   >= 0 ? '+' : '') + r.ic.toFixed(3);
    const icirStr = (r.icir >= 0 ? '+' : '') + r.icir.toFixed(2);
    const wrStr   = (r.wr * 100).toFixed(1) + '%';
    const flag    = Math.abs(r.icir) >= 2.0 ? ' ⭐' : Math.abs(r.icir) >= 0.5 ? ' ✓' : '';
    console.log(`${r.key.padEnd(28)} ${String(r.n).padStart(5)} ${icStr.padStart(8)} ${icirStr.padStart(8)} ${wrStr.padStart(6)}${flag}`);
  }

  console.log('\nReferencia: ICIR ≥ 2.0 = señal confiable | 0.5-2.0 = débil | <0.5 = ruido');

  // Guardar JSON para el backtest
  const lookup = {};
  for (const r of results) {
    lookup[r.key] = { ic: r.ic, icir: r.icir, n: r.n, wr: r.wr, kelly_fraction: Math.max(0, r.wr - (1 - r.wr)) };
  }
  const outPath = path.join(OUT_DIR, 'spy-ic-lookup.json');
  fs.writeFileSync(outPath, JSON.stringify(lookup, null, 2));
  console.log(`\nLookup guardado en ${outPath}`);
  console.log('Próximo paso: node ../backtest/spy-backtest.cjs');
}

main();
