'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// RSI PATTERN COMPOSITOR
// ═══════════════════════════════════════════════════════════════════════════════
//
// OBJETIVO: Para cada combinación de (CI_zona, ADX_zona), detectar qué patrón
// tiene el RSI en ese momento, y medir hacia dónde fue el precio después.
//
// NO mide P&L ni WR de estrategia. Mide:
//   → Qué proporción de veces aparece cada patrón RSI en cada régimen
//   → Qué dirección tomó el precio 4h/8h después de cada patrón
//   → De eso derivamos: qué estrategia activar según CI+ADX+RSI
//
// PATRONES RSI DETECTADOS:
//   PLATEAU_OB_ACTIVE   → RSI 1h pegado en [58,72] por ≥3 velas (BB_DUAL zone)
//   PLATEAU_OS_ACTIVE   → RSI 1h pegado en [28,42] por ≥3 velas (BB_DUAL zone)
//   PLATEAU_OB_ENDING   → RSI estaba en plateau overbought y acaba de romper abajo
//   PLATEAU_OS_ENDING   → RSI estaba en plateau oversold y acaba de romper arriba
//   FAILURE_SWING_TOP   → M1 detectado, M2 < M1, RSI rompió pullback (T1 SHORT)
//   FAILURE_SWING_BOT   → Mirror alcista (T1 LONG)
//   FS_FORMING_TOP      → M1 y pullback detectados, esperando confirmación M2
//   FS_FORMING_BOT      → Mirror alcista
//   CENTER_CROSS_UP     → RSI cruzó 50 hacia arriba (ET LONG zone)
//   CENTER_CROSS_DOWN   → RSI cruzó 50 hacia abajo (ET SHORT zone)
//   NEUTRAL             → RSI en 40-60 sin patrón claro (T1/ET espera)
//   EXTREME_OB          → RSI > 72 (sobreextensión fuerte)
//   EXTREME_OS          → RSI < 28
//
// OUTPUT: tabla de proporciones → "en este régimen, con este patrón RSI,
//         el precio fue UP/DOWN/FLAT en X% de los casos"
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

// Piloto: 5 símbolos representativos (spread de WR distintos)
const SYMBOLS = ['SOLUSDT', 'ATOMUSDT', 'DOTUSDT', 'AVAXUSDT', 'LINKUSDT'];

const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);

const CI_P = 14, ADX_P = 14, RSI_P = 14;

// Zonas de régimen
const REGIME = {
  lateral:    (ci, adx) => ci > 62 && adx < 25,
  gris_clean: (ci, adx) => ci >= 50 && ci <= 62 && adx < 20,
  gris_noisy: (ci, adx) => ci >= 50 && ci <= 62 && adx >= 20,
  trending:   (ci, adx) => ci < 50,
};

// Ventanas de outcome
const OUTCOME_H = [4, 8];
const MIN_MOVE_PCT = 0.5; // < 0.5% = FLAT

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines1h(symbol) {
  const all = [];
  let cursor = START_MS;
  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=1h&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t: +b[0], h: +b[2], l: +b[3], c: +b[4] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length - 1][0] + 3600000;
    await new Promise(r => setTimeout(r, 100));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function calcRsi(closes, p = 14) {
  const rsi = new Array(closes.length).fill(50);
  if (closes.length <= p) return rsi;
  let ag = 0, al = 0;
  for (let i = 1; i <= p; i++) { const d = closes[i]-closes[i-1]; if (d>0) ag+=d; else al-=d; }
  ag /= p; al /= p;
  rsi[p] = al === 0 ? 100 : 100 - 100/(1+ag/al);
  for (let i = p+1; i < closes.length; i++) {
    const d = closes[i]-closes[i-1];
    ag = (ag*(p-1)+Math.max(d,0))/p; al = (al*(p-1)+Math.max(-d,0))/p;
    rsi[i] = al === 0 ? 100 : 100-100/(1+ag/al);
  }
  return rsi;
}

function calcCI(h, l, c, p = 14) {
  const ci = new Array(c.length).fill(50);
  for (let i = p; i < c.length; i++) {
    let s = 0, mxH = -Infinity, mnL = Infinity;
    for (let j = i-p+1; j <= i; j++) {
      const pv = j===0?c[j]:c[j-1];
      s += Math.max(h[j]-l[j], Math.abs(h[j]-pv), Math.abs(l[j]-pv));
      if (h[j]>mxH) mxH=h[j]; if (l[j]<mnL) mnL=l[j];
    }
    const r = mxH-mnL;
    ci[i] = r>0 ? Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))) : 50;
  }
  return ci;
}

function calcADX(h, l, c, p = 14) {
  const adx = new Array(c.length).fill(20);
  if (c.length < p*2+2) return adx;
  const tr  = c.map((v,i) => i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  const dmP = h.map((v,i) => { if(i===0) return 0; const u=v-h[i-1],d=l[i-1]-l[i]; return u>d&&u>0?u:0; });
  const dmM = l.map((v,i) => { if(i===0) return 0; const u=h[i]-h[i-1],d=l[i-1]-v; return d>u&&d>0?d:0; });
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[]; let adxSum=0;
  for (let i=p+1; i<c.length; i++) {
    a14=a14-a14/p+tr[i]; p14=p14-p14/p+dmP[i]; m14=m14-m14/p+dmM[i];
    const dp=a14>0?p14/a14*100:0, dm=a14>0?m14/a14*100:0;
    const s=dp+dm, d=s>0?Math.abs(dp-dm)/s*100:0;
    dx.push({i,d});
    if (dx.length<p) adxSum+=d;
    else if (dx.length===p) { adxSum+=d; adx[i]=adxSum/p; }
    else adx[i]=(adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

// ── DETECCIÓN DE PATRONES RSI ─────────────────────────────────────────────────

// Plateau: cuántas velas consecutivas el RSI estuvo en [minR, maxR]
function plateauStreak(rsi, i, minR, maxR) {
  let s = 0;
  for (let j = i; j >= 0 && rsi[j] >= minR && rsi[j] <= maxR; j--) s++;
  return s;
}

// Detección de failure swing (busca hasta lookback velas atrás)
function detectFailureSwing(rsi, i, lookback = 14) {
  const start = Math.max(0, i - lookback);

  // Buscar M1: pico local de RSI > 55 (SHORT) o < 45 (LONG)
  // Retorna { type, stage } donde stage = CONFIRMED o FORMING

  // --- SHORT (failure swing top) ---
  for (let m1 = i - 2; m1 >= start + 2; m1--) {
    if (rsi[m1] < 55) continue;
    // ¿Es pico local?
    if (rsi[m1] <= rsi[m1-1] || rsi[m1] <= rsi[m1+1]) continue;
    const m1val = rsi[m1];

    // Buscar pullback mínimo entre m1 y ahora
    let pullbackMin = Infinity, pullbackIdx = -1;
    for (let k = m1+1; k <= i; k++) {
      if (rsi[k] < pullbackMin) { pullbackMin = rsi[k]; pullbackIdx = k; }
    }
    if (pullbackIdx < 0 || pullbackMin >= m1val - 3) continue; // sin pullback real

    // Buscar M2 entre pullback y ahora
    let m2val = -Infinity;
    for (let k = pullbackIdx+1; k <= i; k++) {
      if (rsi[k] > m2val) m2val = rsi[k];
    }

    if (m2val > 0 && m2val < m1val) {
      // M2 encontrado y es menor que M1
      if (rsi[i] < pullbackMin) {
        // RSI rompió por debajo del pullback → CONFIRMADO
        return { type: 'FAILURE_SWING_TOP', stage: 'CONFIRMED', m1: m1val, m2: m2val, pullback: pullbackMin };
      } else if (m2val > pullbackMin) {
        // M2 detectado pero no rompió todavía → FORMING
        return { type: 'FS_FORMING_TOP', stage: 'FORMING', m1: m1val, m2: m2val, pullback: pullbackMin };
      }
    }
  }

  // --- LONG (failure swing bottom) ---
  for (let m1 = i - 2; m1 >= start + 2; m1--) {
    if (rsi[m1] > 45) continue;
    if (rsi[m1] >= rsi[m1-1] || rsi[m1] >= rsi[m1+1]) continue;
    const m1val = rsi[m1];

    let pullbackMax = -Infinity, pullbackIdx = -1;
    for (let k = m1+1; k <= i; k++) {
      if (rsi[k] > pullbackMax) { pullbackMax = rsi[k]; pullbackIdx = k; }
    }
    if (pullbackIdx < 0 || pullbackMax <= m1val + 3) continue;

    let m2val = Infinity;
    for (let k = pullbackIdx+1; k <= i; k++) {
      if (rsi[k] < m2val) m2val = rsi[k];
    }

    if (m2val < 100 && m2val > m1val) {
      if (rsi[i] > pullbackMax) {
        return { type: 'FAILURE_SWING_BOT', stage: 'CONFIRMED', m1: m1val, m2: m2val, pullback: pullbackMax };
      } else if (m2val < pullbackMax) {
        return { type: 'FS_FORMING_BOT', stage: 'FORMING', m1: m1val, m2: m2val, pullback: pullbackMax };
      }
    }
  }

  return null;
}

// Clasificar el patrón RSI en el candle i
function classifyRsiPattern(rsi, i) {
  if (i < 20) return 'WARMUP';
  const r = rsi[i], rPrev = rsi[i-1];

  // 1. Extremos fuertes
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';

  // 2. Plateau activo
  const obStreak = plateauStreak(rsi, i, 58, 72);
  const osStreak = plateauStreak(rsi, i, 28, 42);
  if (obStreak >= 3) return `PLATEAU_OB_ACTIVE(${obStreak}c)`;
  if (osStreak >= 3) return `PLATEAU_OS_ACTIVE(${osStreak}c)`;

  // 3. Plateau que acaba de terminar (era plateau en i-1, ya no)
  const obPrev = plateauStreak(rsi, i-1, 58, 72);
  const osPrev = plateauStreak(rsi, i-1, 28, 42);
  if (obPrev >= 3 && r < 58) return `PLATEAU_OB_ENDING(fue_${obPrev}c)`;
  if (osPrev >= 3 && r > 42) return `PLATEAU_OS_ENDING(fue_${osPrev}c)`;

  // 4. Center line cross
  if (rPrev < 50 && r >= 50) return 'CENTER_CROSS_UP';
  if (rPrev > 50 && r <= 50) return 'CENTER_CROSS_DOWN';

  // 5. Failure swing
  const fs = detectFailureSwing(rsi, i);
  if (fs) return `${fs.type}`;

  // 6. Neutral
  if (r >= 40 && r <= 60) return 'NEUTRAL';
  if (r > 60 && r < 72) return 'OB_APPROACH'; // subiendo hacia plateau
  if (r < 40 && r > 28) return 'OS_APPROACH'; // bajando hacia plateau

  return 'OTHER';
}

// Normalizar el nombre del patrón para agrupar (quitar parámetros variables)
function normalizePattern(p) {
  if (p.startsWith('PLATEAU_OB_ACTIVE'))  return 'PLATEAU_OB_ACTIVE';
  if (p.startsWith('PLATEAU_OS_ACTIVE'))  return 'PLATEAU_OS_ACTIVE';
  if (p.startsWith('PLATEAU_OB_ENDING'))  return 'PLATEAU_OB_ENDING';
  if (p.startsWith('PLATEAU_OS_ENDING'))  return 'PLATEAU_OS_ENDING';
  return p;
}

// ── OUTCOME ───────────────────────────────────────────────────────────────────

function priceOutcome(bars, i, hoursAhead) {
  const future = Math.min(i + hoursAhead, bars.length - 1);
  const pct = (bars[future].c - bars[i].c) / bars[i].c * 100;
  if (pct > MIN_MOVE_PCT)  return 'UP';
  if (pct < -MIN_MOVE_PCT) return 'DOWN';
  return 'FLAT';
}

// ── ACUMULADORES ──────────────────────────────────────────────────────────────
// Estructura: { regime: { pattern: { '4h': {UP,DOWN,FLAT}, '8h': {...} } } }

function makeCounter() { return { UP: 0, DOWN: 0, FLAT: 0 }; }

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' RSI PATTERN COMPOSITOR');
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(' Output: proporciones de patrón RSI por régimen CI+ADX');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // { regime → { pattern → { '4h' → counter, '8h' → counter } } }
  const matrix = {};

  for (const symbol of SYMBOLS) {
    process.stdout.write(`⟳ ${symbol}...`);
    const bars = await fetchKlines1h(symbol, START_MS, END_MS);
    process.stdout.write(` ${bars.length} velas 1h\n`);
    if (bars.length < 200) continue;

    const closes = bars.map(b => b.c);
    const highs   = bars.map(b => b.h);
    const lows    = bars.map(b => b.l);

    const rsi = calcRsi(closes);
    const ci  = calcCI(highs, lows, closes);
    const adx = calcADX(highs, lows, closes);

    const warmup = Math.max(CI_P, ADX_P, RSI_P) + 10;

    for (let i = warmup; i < bars.length - Math.max(...OUTCOME_H); i++) {
      // Clasificar régimen
      let regime = null;
      if      (REGIME.lateral(ci[i], adx[i]))    regime = 'LATERAL (CI>62, ADX<25)';
      else if (REGIME.gris_clean(ci[i], adx[i])) regime = 'GRIS_CLEAN (CI50-62, ADX<20)';
      else if (REGIME.gris_noisy(ci[i], adx[i])) regime = 'GRIS_NOISY (CI50-62, ADX≥20)';
      else if (REGIME.trending(ci[i], adx[i]))   regime = 'TRENDING (CI<50)';
      if (!regime) continue;

      // Clasificar patrón RSI
      const rawPattern = classifyRsiPattern(rsi, i);
      if (rawPattern === 'WARMUP' || rawPattern === 'OTHER') continue;
      const pattern = normalizePattern(rawPattern);

      // Inicializar si no existe
      if (!matrix[regime]) matrix[regime] = {};
      if (!matrix[regime][pattern]) {
        matrix[regime][pattern] = {};
        for (const h of OUTCOME_H) matrix[regime][pattern][`${h}h`] = makeCounter();
      }

      // Registrar outcomes
      for (const h of OUTCOME_H) {
        const dir = priceOutcome(bars, i, h);
        matrix[regime][pattern][`${h}h`][dir]++;
      }
    }
  }

  // ── IMPRIMIR RESULTADOS ────────────────────────────────────────────────────

  const REGIME_ORDER = [
    'LATERAL (CI>62, ADX<25)',
    'GRIS_CLEAN (CI50-62, ADX<20)',
    'GRIS_NOISY (CI50-62, ADX≥20)',
    'TRENDING (CI<50)',
  ];

  const PATTERN_ORDER = [
    'EXTREME_OB', 'PLATEAU_OB_ACTIVE', 'PLATEAU_OB_ENDING', 'OB_APPROACH',
    'CENTER_CROSS_DOWN', 'NEUTRAL', 'CENTER_CROSS_UP',
    'OS_APPROACH', 'PLATEAU_OS_ENDING', 'PLATEAU_OS_ACTIVE', 'EXTREME_OS',
    'FAILURE_SWING_TOP', 'FS_FORMING_TOP',
    'FAILURE_SWING_BOT', 'FS_FORMING_BOT',
  ];

  // Estrategia sugerida por patrón
  const STRATEGY_HINT = {
    'EXTREME_OB':         '→ BB_DUAL SHORT (extremo puro)',
    'PLATEAU_OB_ACTIVE':  '→ BB_DUAL SHORT (lateral pegado en techo)',
    'PLATEAU_OB_ENDING':  '→ BB_DUAL SHORT última oportunidad / T1 prep',
    'OB_APPROACH':        '→ Esperar plateau o FS para confirmar',
    'CENTER_CROSS_DOWN':  '→ ET SHORT / T1 SHORT zona',
    'NEUTRAL':            '→ Esperar patrón → sin trade',
    'CENTER_CROSS_UP':    '→ ET LONG / T1 LONG zona',
    'OS_APPROACH':        '→ Esperar plateau o FS para confirmar',
    'PLATEAU_OS_ENDING':  '→ BB_DUAL LONG última oportunidad / T1 prep',
    'PLATEAU_OS_ACTIVE':  '→ BB_DUAL LONG (lateral pegado en piso)',
    'EXTREME_OS':         '→ BB_DUAL LONG (extremo puro)',
    'FAILURE_SWING_TOP':  '→ T1 SHORT (FS confirmado)',
    'FS_FORMING_TOP':     '→ T1 SHORT preparando (esperar break)',
    'FAILURE_SWING_BOT':  '→ T1 LONG (FS confirmado)',
    'FS_FORMING_BOT':     '→ T1 LONG preparando',
  };

  for (const regime of REGIME_ORDER) {
    if (!matrix[regime]) continue;
    const regimeData = matrix[regime];

    // Total de observaciones en este régimen
    const totalObs = Object.values(regimeData).reduce((s, p) =>
      s + p['4h'].UP + p['4h'].DOWN + p['4h'].FLAT, 0);

    console.log(`\n${'═'.repeat(70)}`);
    console.log(` RÉGIMEN: ${regime}  (${totalObs} observaciones)`);
    console.log('═'.repeat(70));
    console.log(' Patrón RSI             | Frec%  | 4h: UP/DN/FL  | 8h: UP/DN/FL  | Estrategia');
    console.log('─'.repeat(100));

    for (const pattern of PATTERN_ORDER) {
      if (!regimeData[pattern]) continue;
      const d = regimeData[pattern];
      const n4 = d['4h'].UP + d['4h'].DOWN + d['4h'].FLAT;
      if (n4 < 5) continue; // ignorar patrones con muy pocas observaciones

      const freq = (n4 / totalObs * 100).toFixed(1);
      const pct4 = (v) => (v/n4*100).toFixed(0).padStart(2);
      const n8   = d['8h'].UP + d['8h'].DOWN + d['8h'].FLAT;
      const pct8 = (v) => (v/n8*100).toFixed(0).padStart(2);

      const hint = STRATEGY_HINT[pattern] || '';
      const pName = pattern.padEnd(23);

      // Destacar patrones con sesgo fuerte (>65% en una dirección a 8h)
      const maxDir8h = Math.max(d['8h'].UP, d['8h'].DOWN, d['8h'].FLAT);
      const dominance8h = n8 > 0 ? maxDir8h / n8 * 100 : 0;
      const marker = dominance8h >= 65 ? ' ◄' : '';

      console.log(
        ` ${pName}| ${freq.padStart(5)}% |` +
        ` ${pct4(d['4h'].UP)}%↑ ${pct4(d['4h'].DOWN)}%↓ ${pct4(d['4h'].FLAT)}%→  |` +
        ` ${pct8(d['8h'].UP)}%↑ ${pct8(d['8h'].DOWN)}%↓ ${pct8(d['8h'].FLAT)}%→  |` +
        ` ${hint}${marker}`
      );
    }
  }

  // ── TABLA RESUMEN: PATRÓN → RÉGIMEN → SESGO ───────────────────────────────
  console.log('\n\n' + '═'.repeat(70));
  console.log(' RESUMEN: ¿EN QUÉ RÉGIMEN TIENE CADA PATRÓN MAYOR SESGO DIRECCIONAL?');
  console.log('═'.repeat(70));
  console.log(' (solo patrones con sesgo 8h ≥ 60% y N ≥ 20)\n');

  const findings = [];
  for (const [regime, patterns] of Object.entries(matrix)) {
    for (const [pattern, data] of Object.entries(patterns)) {
      const n = data['8h'].UP + data['8h'].DOWN + data['8h'].FLAT;
      if (n < 20) continue;
      const upPct = data['8h'].UP / n * 100;
      const dnPct = data['8h'].DOWN / n * 100;
      const maxPct = Math.max(upPct, dnPct);
      if (maxPct < 60) continue;
      const dir = upPct > dnPct ? 'UP' : 'DOWN';
      findings.push({ regime, pattern, dir, pct: maxPct.toFixed(1), n });
    }
  }

  // Ordenar por sesgo descendente
  findings.sort((a, b) => parseFloat(b.pct) - parseFloat(a.pct));

  if (findings.length === 0) {
    console.log(' Sin patrones con sesgo ≥ 60%. Los patrones son más débiles de lo esperado.');
    console.log(' → Considerar bajar el umbral a 55% o aumentar la ventana de outcome.');
  } else {
    for (const f of findings) {
      const dir = f.dir === 'UP' ? '↑ LONG' : '↓ SHORT';
      console.log(`  ${f.pattern.padEnd(25)} en ${f.regime.padEnd(30)} → ${dir} ${f.pct}% (N=${f.n})`);
    }
  }

  console.log('\n\n' + '═'.repeat(70));
  console.log(' CÓMO LEER ESTOS RESULTADOS');
  console.log('═'.repeat(70));
  console.log(`
  Frec%:    qué porcentaje del tiempo en ese régimen tiene este patrón RSI
  4h/8h:    % de veces que el precio fue UP/DOWN/FLAT N horas después
  ◄:        patrón con sesgo fuerte (>65% en una dirección a 8h)

  LO QUE BUSCAMOS:
  Un patrón que en un régimen específico tenga sesgo claro:
    ej: PLATEAU_OB_ACTIVE en LATERAL → 70%↓ a 8h
    → ese patrón en ese régimen es una señal accionable para BB_DUAL SHORT

  SI NO HAY SESGO CLARO (≈33% en cada dirección):
  → el patrón RSI no agrega información en ese régimen
  → no usarlo como señal, esperar otro patrón

  PATRONES CON SESGO PERO BAJA FRECUENCIA (<5%):
  → Señal potente pero rara. Priorizar cuando aparece.
  `);
}

main().catch(e => {
  console.error('ERROR:', e.message, e.stack);
  process.exit(1);
});
