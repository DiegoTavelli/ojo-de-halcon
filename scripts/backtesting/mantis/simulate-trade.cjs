// Simula el trade del Cluster C5 — entrada #10 $3.259 con distintas configs de TS
const fs = require('fs');

const candles = fs.readFileSync('D:/PROGRAMACION/binance bot/binance-front/public/pilar2/mantis-LABUSDT-1m-candles.csv','utf8')
  .split('\n').slice(1).filter(l=>l.trim()).map(l => {
    const c = l.split(',');
    return { ts: +c[0], o: +c[1], h: +c[2], l: +c[3], c: +c[4] };
  });

// Señales del cluster C5
const signals = [
  { dt:'16:18', ts: 1777738680000, price: 3.2592, dynH: 3.360,  sl: 3.360 * 1.025 },
  { dt:'16:28', ts: 1777739280000, price: 3.1367, dynH: 3.3985, sl: 3.3985 * 1.025 },
  { dt:'16:29', ts: 1777739340000, price: 3.0296, dynH: 3.3985, sl: 3.3985 * 1.025 },
  { dt:'16:32', ts: 1777739520000, price: 3.1564, dynH: 3.1934, sl: 3.1934 * 1.025 },
  { dt:'16:49', ts: 1777740540000, price: 3.2984, dynH: 3.3499, sl: 3.3499 * 1.025 },
  { dt:'16:53', ts: 1777740780000, price: 3.1612, dynH: 3.3062, sl: 3.3062 * 1.025 },
  { dt:'16:58', ts: 1777741080000, price: 3.2033, dynH: 3.2344, sl: 3.2344 * 1.025 },
  { dt:'17:05', ts: 1777741500000, price: 3.0061, dynH: 3.2144, sl: 3.2144 * 1.025 },
  { dt:'17:11', ts: 1777741860000, price: 3.1099, dynH: 3.150,  sl: 3.150  * 1.025 },
];

function simulateTrade(entryTs, entryPrice, slPrice, tsActivatePct, tsCallbackPct, label) {
  const idx = candles.findIndex(c => c.ts >= entryTs);
  if (idx < 0) return;

  let lowestPrice = entryPrice;
  let tsActivated = false;
  let trailingStop = null;
  let exitPrice = null;
  let exitDt = null;
  let exitReason = '';

  for (let i = idx; i < candles.length; i++) {
    const k = candles[i];
    const tsEpoch = entryTs + (i - idx) * 60000; // approx

    // Check SL first (high of candle)
    if (!tsActivated && k.h >= slPrice) {
      exitPrice = slPrice;
      exitDt = new Date(k.ts).toISOString().substr(11,5);
      exitReason = 'SL_HIT';
      break;
    }

    // Track lowest price
    if (k.l < lowestPrice) lowestPrice = k.l;

    // Activate TS?
    const profitPct = (entryPrice - lowestPrice) / entryPrice * 100;
    if (!tsActivated && profitPct >= tsActivatePct) {
      tsActivated = true;
      trailingStop = lowestPrice * (1 + tsCallbackPct / 100);
    }

    if (tsActivated) {
      // Update trailing stop downward (price keeps falling)
      const newTs = lowestPrice * (1 + tsCallbackPct / 100);
      if (newTs < trailingStop) trailingStop = newTs;

      // Check if price bounces and hits TS
      if (k.h >= trailingStop) {
        exitPrice = trailingStop;
        exitDt = new Date(k.ts).toISOString().substr(11,5);
        exitReason = 'TS_HIT';
        break;
      }
    }

    // Time limit: 6h
    if (i - idx > 360) {
      exitPrice = candles[i].c;
      exitDt = new Date(k.ts).toISOString().substr(11,5);
      exitReason = 'TIMEOUT_6H';
      break;
    }
  }

  if (!exitPrice) {
    const last = candles.at(-1);
    exitPrice = last.c;
    exitDt = 'EOD';
    exitReason = 'EOD';
  }

  const pnlPct = (entryPrice - exitPrice) / entryPrice * 100;
  const minPrice = lowestPrice;
  const maxMoveDown = (entryPrice - minPrice) / entryPrice * 100;

  console.log(`\n[${label}]`);
  console.log(`  Entry: $${entryPrice.toFixed(4)} | SL: $${slPrice.toFixed(4)} (${((slPrice-entryPrice)/entryPrice*100).toFixed(1)}% arriba)`);
  console.log(`  TS: activa en -${tsActivatePct}%, callback ${tsCallbackPct}%`);
  console.log(`  Mínimo alcanzado: $${minPrice.toFixed(4)} (-${maxMoveDown.toFixed(1)}% desde entry)`);
  console.log(`  Salida ${exitDt}: $${exitPrice.toFixed(4)} | Razón: ${exitReason}`);
  console.log(`  PnL SHORT: ${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%`);
}

// ─── ENTRADA #10 (primera en cluster — spike NO confirmado) ──────────────────
const s10 = signals[0];
console.log('=== ENTRADA #10 (PRIMERA del cluster — spike risk) — $' + s10.price.toFixed(4) + ' ===');
console.log('SL: $' + s10.sl.toFixed(4) + ' | spike máx a 16:23: $3.455  → SL HIT en todos los configs');
simulateTrade(s10.ts, s10.price, s10.sl, 5,  6, '#10 TS 5%/6%');
simulateTrade(s10.ts, s10.price, s10.sl, 15, 5, '#10 TS 15%/5%');

// ─── ENTRADA #11 (CONFIRM_SIGNAL — después del primer spike) ─────────────────
// Señal #11 dispara a 16:28, precio $3.137. SL = dynH 3.3985 × 1.025 = $3.483
// El spike de 16:23 llegó a $3.455 < $3.483 → SL NO es tocado
const s11 = signals[1];
console.log('\n=== ENTRADA #11 (CONFIRM_SIGNAL) — $' + s11.price.toFixed(4) + '  SL=$' + s11.sl.toFixed(4) + ' ===');
console.log('El spike a $3.455 ya pasó. SL $3.483 > máx cluster → no tocado.');
simulateTrade(s11.ts, s11.price, s11.sl, 5,  6,  '#11 TS -5%/6%');
simulateTrade(s11.ts, s11.price, s11.sl, 8,  6,  '#11 TS -8%/6%');
simulateTrade(s11.ts, s11.price, s11.sl, 10, 6,  '#11 TS -10%/6%');
simulateTrade(s11.ts, s11.price, s11.sl, 10, 5,  '#11 TS -10%/5%');
simulateTrade(s11.ts, s11.price, s11.sl, 15, 5,  '#11 TS -15%/5%');
simulateTrade(s11.ts, s11.price, s11.sl, 20, 4,  '#11 TS -20%/4%');

// ─── ENTRADA #14 (MEJOR señal — $3.298, maxDown=53.76%, maxUp=0.24%) ─────────
const s14 = signals[4]; // 16:49
console.log('\n=== ENTRADA #14 (mejor señal del backtest) — $' + s14.price.toFixed(4) + '  SL=$' + s14.sl.toFixed(4) + ' ===');
simulateTrade(s14.ts, s14.price, s14.sl, 5,  6,  '#14 TS -5%/6%');
simulateTrade(s14.ts, s14.price, s14.sl, 10, 5,  '#14 TS -10%/5%');
simulateTrade(s14.ts, s14.price, s14.sl, 15, 5,  '#14 TS -15%/5%');
simulateTrade(s14.ts, s14.price, s14.sl, 20, 4,  '#14 TS -20%/4%');

// ─── RESUMEN GLOBAL ───────────────────────────────────────────────────────────
console.log('\n=== MÍNIMOS ABSOLUTOS DESDE CADA ENTRADA ===');
const afterS10 = candles.filter(c => c.ts >= s10.ts);
const globalMin = Math.min(...afterS10.map(c => c.l));
const minCandle = afterS10.find(c => c.l <= globalMin * 1.001);
console.log('Mínimo absoluto: $' + globalMin.toFixed(4));
console.log('  Desde #10 ($3.2592): -' + ((s10.price - globalMin)/s10.price*100).toFixed(1) + '%');
console.log('  Desde #11 ($3.1367): -' + ((s11.price - globalMin)/s11.price*100).toFixed(1) + '%');
console.log('  Desde #14 ($3.2984): -' + ((s14.price - globalMin)/s14.price*100).toFixed(1) + '%');
if (minCandle) console.log('  Hora mínimo: ' + new Date(minCandle.ts).toISOString().substr(11,5) + ' UTC');
