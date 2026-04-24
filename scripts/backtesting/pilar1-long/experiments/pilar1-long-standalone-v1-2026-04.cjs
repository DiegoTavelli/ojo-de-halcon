/**
 * Pilar 1 LONG Standalone — V1
 *
 * Simula entradas escalonadas en LONG cuando se dispara la señal bull run.
 * NO integrado con el grid neutral — el grid sigue corriendo independientemente.
 * Modela la operativa manual real: órdenes LIMIT escalonadas por niveles.
 *
 * Señal de entrada (igual que V3):
 *   - BTC mensual > +8%
 *   - Shifts ↑ en el mes ≥ 1 (y más ↑ que ↓)
 *   - BTC 7d > 0% en el momento de entrar
 *
 * Entradas escalonadas (LIMIT por debajo del precio de señal):
 *   - Entrada 1: precio señal (se llena en ese momento)
 *   - Entrada 2: precio × (1 - spacing%)
 *   - Entrada 3: precio × (1 - 2×spacing%)
 *   - [Entrada 4: precio × (1 - 3×spacing%)]  — opcional con --entries=4
 *
 * Si una entrada no se llena antes de la salida → queda sin ejecutar (capital idle)
 *
 * Salidas (sobre posición abierta):
 *   ① BTC 7d < -5%           → salida inmediata
 *   ② Trailing -20% del pico → activa después de 7 días (42 velas 4h)
 *   ③ Stop emergencia -30%   → sobre capital desplegado
 *
 * Uso:
 *   node pilar1-long-standalone-v1-2026-04.cjs
 *   node pilar1-long-standalone-v1-2026-04.cjs --symbol=ADAUSDT
 *   node pilar1-long-standalone-v1-2026-04.cjs --capital=882 --entries=4 --spacing=2
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

// ─── Args ─────────────────────────────────────────────────────────────────
const argSym     = process.argv.find(a => a.startsWith('--symbol='));
const argCap     = process.argv.find(a => a.startsWith('--capital='));
const argEntries = process.argv.find(a => a.startsWith('--entries='));
const argSpacing = process.argv.find(a => a.startsWith('--spacing='));

const SYMBOL          = argSym     ? argSym.split('=')[1].toUpperCase() : 'SOLUSDT';
const CAPITAL_LONG    = argCap     ? parseFloat(argCap.split('=')[1])   : 882;   // ~50% de $1,765
const N_ENTRIES       = argEntries ? parseInt(argEntries.split('=')[1]) : 3;
const SPACING_PCT     = argSpacing ? parseFloat(argSpacing.split('=')[1]) / 100 : 0.03; // 3% default

// ─── Parámetros fijos ─────────────────────────────────────────────────────
const LEVERAGE            = 3;
const BTC_7D_EXIT         = -0.05;   // salida: BTC 7d < -5%
const TRAIL_PCT           = 0.20;    // trailing: -20% desde pico
const TRAIL_DELAY_CANDLES = 42;      // ~7 días en velas 4h
const STOP_EMERGENCY_PCT  = -0.30;   // stop: -30% sobre capital desplegado

// ─── Señal (igual que V3) ─────────────────────────────────────────────────
const ENTRY_BTC_MIN  = 0.08;   // BTC mensual > +8%
const ENTRY_MIN_UP   = 1;      // ≥ 1 shift ↑ ese mes

// ─── Parámetros del grid (para detectar shifts) ───────────────────────────
const RANGE_PCT    = 0.40;
const SHIFT_UPPER  = 0.80;
const SHIFT_LOWER  = 0.20;
const BTC_7D_MIN   = 0.05;
const BTC_BULL_MAX = 0.35;
const BTC_BEAR_MAX = -0.28;

// ─── API ──────────────────────────────────────────────────────────────────
function get(urlPath) {
  return new Promise((res, rej) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }
    );
    req.on('error', rej); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get('/fapi/v1/klines?' + p);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

const monthKey = ts => { const d = new Date(parseInt(ts)); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; };
const dateStr  = ts => new Date(parseInt(ts)).toISOString().slice(0, 10);

const btcRolling7d = (btcKlines, idx) => {
  const start = Math.max(0, idx - 42);
  return (parseFloat(btcKlines[idx][4]) - parseFloat(btcKlines[start][1])) / parseFloat(btcKlines[start][1]);
};

const btcIdxAt = (btcKlines, ts) => {
  let lo = 0, hi = btcKlines.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (parseInt(btcKlines[mid][0]) < ts) lo = mid + 1; else hi = mid; }
  return lo;
};

// ─── Simulación ───────────────────────────────────────────────────────────
function runSimulation(klines, btcKlines, btcMonthMap, startTs, variant) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return null;

  let currentMonth      = monthKey(klines[startIdx][0]);
  let mShiftDirs        = [];
  let transitionPending = false;
  let gridActive        = false;
  let gMin = 0, gMax = 0;   // solo para detectar shifts (no afectan capital)

  // Estado del LONG standalone
  let mode          = 'WATCH';   // WATCH | PENDING_ENTRIES | LONG
  let pendingOrders = [];        // { price, capitalFraction } — órdenes límite esperando
  let filledOrders  = [];        // órdenes que se llenaron
  let longPeakPrice = 0;
  let longEntryTs   = 0;
  let longCandles   = 0;
  let totalCapDeployed = 0;

  const transitions     = [];
  const filteredSignals = [];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const month  = monthKey(ts);
    const open   = parseFloat(candle[1]);
    const high   = parseFloat(candle[2]);
    const low    = parseFloat(candle[3]);
    const price  = parseFloat(candle[4]);

    // ── Cierre de mes ──────────────────────────────────────────────────
    if (month !== currentMonth) {
      if (mode === 'WATCH') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const nUp   = mShiftDirs.filter(s => s === '↑').length;
        const nDown = mShiftDirs.filter(s => s === '↓').length;
        if (nUp >= ENTRY_MIN_UP && nUp > nDown && btcMonth > ENTRY_BTC_MIN) {
          transitionPending = true;
        }
      }
      mShiftDirs   = [];
      currentMonth = month;
    }

    const btcIdx = btcIdxAt(btcKlines, ts);
    const btc7d  = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;
    const btcMonth = btcMonthMap[month] ?? 0;

    // ── Grid (solo para detectar shifts, no afecta capital LONG) ──────
    if (!gridActive) {
      if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) {
        gMin = price * (1 - RANGE_PCT / 2);
        gMax = price * (1 + RANGE_PCT / 2);
        gridActive = true;
      }
    } else {
      const pos = (price - gMin) / (gMax - gMin);
      if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) {
        const nc = price * 1.075;
        gMin = nc * (1 - RANGE_PCT / 2); gMax = nc * (1 + RANGE_PCT / 2);
        if (mode === 'WATCH') mShiftDirs.push('↑');
      } else if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) {
        const nc = price * 0.925;
        gMin = nc * (1 - RANGE_PCT / 2); gMax = nc * (1 + RANGE_PCT / 2);
        if (mode === 'WATCH') mShiftDirs.push('↓');
      } else if (price < gMin || price > gMax || btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX) {
        gridActive = false;
      }
    }

    // ── WATCH → disparar entradas escalonadas ─────────────────────────
    if (mode === 'WATCH' && transitionPending) {
      transitionPending = false;

      if (btc7d <= 0) {
        filteredSignals.push({
          date: dateStr(ts), price, btc7d: (btc7d * 100).toFixed(1),
          reason: `BTC 7d=${(btc7d*100).toFixed(1)}% ≤ 0% — señal cancelada`,
        });
      } else {
        // Colocar N_ENTRIES órdenes LIMIT escalonadas
        const capitalPerEntry = CAPITAL_LONG / N_ENTRIES;
        pendingOrders = [];
        for (let e = 0; e < N_ENTRIES; e++) {
          pendingOrders.push({
            limitPrice:      price * (1 - e * SPACING_PCT),
            capitalFraction: capitalPerEntry,
            entryNum:        e + 1,
          });
        }
        // Entrada 1 se llena al instante (es el precio actual)
        const firstOrder = pendingOrders.shift();
        filledOrders.push({ price: firstOrder.limitPrice, capital: firstOrder.capitalFraction });
        totalCapDeployed = firstOrder.capitalFraction;
        longPeakPrice = price;
        longEntryTs   = ts;
        longCandles   = 0;
        mode = pendingOrders.length > 0 ? 'PENDING_ENTRIES' : 'LONG';
      }
      continue;
    }

    // ── PENDING_ENTRIES — verificar llenado de entradas 2, 3, ... ─────
    if (mode === 'PENDING_ENTRIES') {
      longCandles++;
      if (price > longPeakPrice) longPeakPrice = price;

      // Verificar llenado: precio mínimo de la vela toca el límite
      const remaining = [];
      for (const order of pendingOrders) {
        if (low <= order.limitPrice) {
          filledOrders.push({ price: order.limitPrice, capital: order.capitalFraction });
          totalCapDeployed += order.capitalFraction;
        } else {
          remaining.push(order);
        }
      }
      pendingOrders = remaining;
      if (pendingOrders.length === 0) mode = 'LONG';

      // Verificar salidas (sobre lo desplegado)
      const avgEntry = filledOrders.reduce((s, o) => s + o.price * o.capital, 0) / totalCapDeployed;
      const currentPnL = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;

      let exitSignal = false, exitReason = '';
      if (btc7d < BTC_7D_EXIT) { exitSignal = true; exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`; }
      if (!exitSignal && longCandles >= TRAIL_DELAY_CANDLES && price <= longPeakPrice * (1 - TRAIL_PCT)) {
        exitSignal = true; exitReason = `Trail -20% desde pico $${longPeakPrice.toFixed(3)}`;
      }
      if (!exitSignal && currentPnL < -totalCapDeployed * Math.abs(STOP_EMERGENCY_PCT)) {
        exitSignal = true; exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pnl = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;
        transitions.push({
          entryDate: dateStr(longEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - longEntryTs) / 86400000),
          signalPrice: filledOrders[0].price,
          avgEntry, peakPrice: longPeakPrice,
          exitPrice: price,
          filledN: filledOrders.length, totalN: N_ENTRIES,
          filledCapital: totalCapDeployed,
          peakGain: ((longPeakPrice - avgEntry) / avgEntry * 100).toFixed(1),
          finalMove: ((price - avgEntry) / avgEntry * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });
        filledOrders = []; pendingOrders = []; totalCapDeployed = 0;
        mode = 'WATCH';
      }
    }

    // ── LONG — todas las entradas llenadas ────────────────────────────
    else if (mode === 'LONG') {
      longCandles++;
      if (price > longPeakPrice) longPeakPrice = price;

      const avgEntry   = filledOrders.reduce((s, o) => s + o.price * o.capital, 0) / totalCapDeployed;
      const currentPnL = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;

      let exitSignal = false, exitReason = '';
      if (btc7d < BTC_7D_EXIT) { exitSignal = true; exitReason = `BTC 7d=${(btc7d*100).toFixed(1)}%`; }
      if (!exitSignal && longCandles >= TRAIL_DELAY_CANDLES && price <= longPeakPrice * (1 - TRAIL_PCT)) {
        exitSignal = true; exitReason = `Trail -20% desde pico $${longPeakPrice.toFixed(3)}`;
      }
      if (!exitSignal && currentPnL < -totalCapDeployed * Math.abs(STOP_EMERGENCY_PCT)) {
        exitSignal = true; exitReason = 'Stop emergencia -30%';
      }

      if (exitSignal) {
        const pnl = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;
        transitions.push({
          entryDate: dateStr(longEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - longEntryTs) / 86400000),
          signalPrice: filledOrders[0].price,
          avgEntry, peakPrice: longPeakPrice,
          exitPrice: price,
          filledN: filledOrders.length, totalN: N_ENTRIES,
          filledCapital: totalCapDeployed,
          peakGain: ((longPeakPrice - avgEntry) / avgEntry * 100).toFixed(1),
          finalMove: ((price - avgEntry) / avgEntry * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });
        filledOrders = []; pendingOrders = []; totalCapDeployed = 0;
        mode = 'WATCH';
      }
    }
  }

  return { transitions, filteredSignals };
}

// ─── Main ──────────────────────────────────────────────────────────────────
async function main() {
  const START_2022 = new Date('2022-08-01').getTime();

  process.stdout.write(`Descargando ${SYMBOL} 4h... `);
  const klines = await fetchAll(SYMBOL, '4h', START_2022);
  console.log(`${klines.length} velas`);

  process.stdout.write('Descargando BTCUSDT 4h... ');
  const btcKlines = await fetchAll('BTCUSDT', '4h', START_2022);
  console.log(`${btcKlines.length} velas`);

  process.stdout.write('Descargando mensuales BTC... ');
  const btcMonthly = await fetchAll('BTCUSDT', '1M', START_2022);
  console.log('OK\n');

  const btcMonthMap = {};
  btcMonthly.forEach(k => {
    btcMonthMap[monthKey(k[0])] = (parseFloat(k[4]) - parseFloat(k[1])) / parseFloat(k[1]);
  });

  const fmtUSD = n => n >= 1000 ? `$${(n/1000).toFixed(2)}K` : `$${Math.round(n)}`;
  const rp = (s, w) => String(s).padStart(w);

  console.log('━'.repeat(90));
  console.log(` PILAR 1 LONG STANDALONE V1 — ${SYMBOL}`);
  console.log(` Capital asignado al LONG: $${CAPITAL_LONG} (standalone, grid sigue independiente)`);
  console.log(` Entradas: ${N_ENTRIES} órdenes LIMIT | Spacing: ${(SPACING_PCT*100).toFixed(0)}% entre niveles`);
  console.log(` Apalancamiento: ${LEVERAGE}x | Salida: BTC 7d<-5% | Trail -20% (día 7+) | Stop -30%`);
  console.log('━'.repeat(90));

  // Variantes a comparar
  const variants = [
    { label: '1 entrada (precio señal)', n: 1, spacing: 0.00 },
    { label: `${N_ENTRIES} entradas / ${(SPACING_PCT*100).toFixed(0)}% spacing`, n: N_ENTRIES, spacing: SPACING_PCT },
  ];

  // Si se pasaron args explícitos agregar variantes adicionales para comparar
  const extraVariants = [
    { label: '3 entradas / 2% spacing', n: 3, spacing: 0.02 },
    { label: '3 entradas / 3% spacing', n: 3, spacing: 0.03 },
    { label: '4 entradas / 2% spacing', n: 4, spacing: 0.02 },
    { label: '4 entradas / 3% spacing', n: 4, spacing: 0.03 },
  ];

  const allVariants = [...new Map([...variants, ...extraVariants].map(v => [v.label, v])).values()];

  const results = [];
  const startTs = new Date('2022-08-01').getTime();

  for (const v of allVariants) {
    // Monkey-patch N_ENTRIES y SPACING_PCT para esta variante
    const origN = N_ENTRIES, origS = SPACING_PCT;
    // No podemos sobrescribir const — usar función wrapper
    const { transitions, filteredSignals } = runSimulationWith(
      klines, btcKlines, btcMonthMap, startTs, v.n, v.spacing
    );
    const totalPnL = transitions.reduce((s, t) => s + t.pnl, 0);
    const wins     = transitions.filter(t => t.pnl > 0);
    const losses   = transitions.filter(t => t.pnl <= 0);
    results.push({ label: v.label, transitions, filteredSignals, totalPnL, wins, losses });
  }

  // ── Detalle de cada variante ────────────────────────────────────────────
  for (const r of results) {
    console.log(`\n${'━'.repeat(90)}`);
    console.log(` VARIANTE: ${r.label}`);
    console.log(` PnL total: ${r.totalPnL >= 0 ? '+' : ''}${fmtUSD(r.totalPnL)}  |  ${r.wins.length} wins / ${r.losses.length} losses  |  ${r.transitions.length} transiciones`);
    console.log('━'.repeat(90));

    if (r.filteredSignals.length > 0) {
      console.log(' ⚠️  Señales descartadas por BTC 7d ≤ 0%:');
      r.filteredSignals.forEach(f => console.log(`    ${f.date}  ${SYMBOL}: $${parseFloat(f.price).toFixed(3)}  BTC 7d=${f.btc7d}%  → ${f.reason}`));
    }

    if (r.transitions.length === 0) {
      console.log(' (sin transiciones ejecutadas)');
    } else {
      console.log(`\n ${'ENTRADA'.padEnd(12)} ${'SALIDA'.padEnd(12)} ${'DÍAS'.padStart(5)} ${'SEÑAL'.padStart(10)} ${'AVG.ENTRY'.padStart(10)} ${'PICO'.padStart(10)} ${'MAX%'.padStart(7)} ${'P.SALIDA'.padStart(10)} ${'MOV%'.padStart(7)} ${'FILL'.padStart(5)} ${'CAP.DEP'.padStart(9)} ${'PNL'.padStart(8)}`);
      console.log(' ' + '─'.repeat(112));
      for (const t of r.transitions) {
        const fillStr = `${t.filledN}/${t.totalN}`;
        console.log(
          ` ${t.entryDate.padEnd(12)} ${t.exitDate.padEnd(12)}` +
          rp(t.days, 5) +
          rp(`$${parseFloat(t.signalPrice).toFixed(2)}`, 10) +
          rp(`$${parseFloat(t.avgEntry).toFixed(2)}`, 10) +
          rp(`$${parseFloat(t.peakPrice).toFixed(2)}`, 10) +
          rp(`+${t.peakGain}%`, 7) +
          rp(`$${parseFloat(t.exitPrice).toFixed(2)}`, 10) +
          rp(`${t.finalMove}%`, 7) +
          rp(fillStr, 5) +
          rp(fmtUSD(t.filledCapital), 9) +
          rp(`${t.pnl >= 0 ? '+' : ''}${fmtUSD(t.pnl)}`, 8)
        );
        console.log(`   ↳ ${t.exitReason}`);
      }
    }
  }

  // ── Tabla comparativa final ─────────────────────────────────────────────
  console.log('\n' + '━'.repeat(70));
  console.log(' COMPARATIVA — capital asignado: $' + CAPITAL_LONG + ' | leverage ' + LEVERAGE + 'x');
  console.log('━'.repeat(70));
  console.log(` ${'VARIANTE'.padEnd(32)} ${'PNL TOTAL'.padStart(10)} ${'RETORNO%'.padStart(10)} ${'W/L'.padStart(8)}`);
  console.log(' ' + '─'.repeat(68));
  for (const r of results) {
    const retPct = ((r.totalPnL / CAPITAL_LONG) * 100).toFixed(1);
    const wl = `${r.wins.length}/${r.losses.length}`;
    const sign = r.totalPnL >= 0 ? '+' : '';
    console.log(` ${r.label.padEnd(32)} ${(sign + fmtUSD(r.totalPnL)).padStart(10)} ${(sign + retPct + '%').padStart(10)} ${wl.padStart(8)}`);
  }
  console.log('━'.repeat(70));
  console.log('\n ⚡ Nota: estos PnL son ADICIONALES al grid neutral que sigue corriendo.');
  console.log(` El grid genera ~$${Math.round(1765 * 0.35 / 12)}/mes independientemente.`);
}

// Wrapper para correr con parámetros variables
function runSimulationWith(klines, btcKlines, btcMonthMap, startTs, nEntries, spacingPct) {
  const startIdx = klines.findIndex(k => parseInt(k[0]) >= startTs);
  if (startIdx < 0) return { transitions: [], filteredSignals: [] };

  let currentMonth      = monthKey(klines[startIdx][0]);
  let mShiftDirs        = [];
  let transitionPending = false;
  let gridActive        = false;
  let gMin = 0, gMax = 0;

  let mode             = 'WATCH';
  let pendingOrders    = [];
  let filledOrders     = [];
  let longPeakPrice    = 0;
  let longEntryTs      = 0;
  let longCandles      = 0;
  let totalCapDeployed = 0;

  const transitions     = [];
  const filteredSignals = [];

  for (let i = startIdx; i < klines.length; i++) {
    const candle = klines[i];
    const ts     = parseInt(candle[0]);
    const month  = monthKey(ts);
    const low    = parseFloat(candle[3]);
    const price  = parseFloat(candle[4]);

    if (month !== currentMonth) {
      if (mode === 'WATCH') {
        const btcMonth = btcMonthMap[currentMonth] ?? 0;
        const nUp   = mShiftDirs.filter(s => s === '↑').length;
        const nDown = mShiftDirs.filter(s => s === '↓').length;
        if (nUp >= ENTRY_MIN_UP && nUp > nDown && btcMonth > ENTRY_BTC_MIN) transitionPending = true;
      }
      mShiftDirs = []; currentMonth = month;
    }

    const btcIdx   = btcIdxAt(btcKlines, ts);
    const btc7d    = btcIdx > 0 ? btcRolling7d(btcKlines, btcIdx) : 0;
    const btcMonth = btcMonthMap[month] ?? 0;

    // Grid shifts (solo para detectar señal)
    if (!gridActive) {
      if (Math.abs(btcMonth) < BTC_BULL_MAX && btcMonth > BTC_BEAR_MAX) {
        gMin = price * (1 - RANGE_PCT / 2); gMax = price * (1 + RANGE_PCT / 2); gridActive = true;
      }
    } else {
      const pos = (price - gMin) / (gMax - gMin);
      if (pos > SHIFT_UPPER && btc7d > BTC_7D_MIN) {
        const nc = price * 1.075; gMin = nc*(1-RANGE_PCT/2); gMax = nc*(1+RANGE_PCT/2);
        if (mode === 'WATCH') mShiftDirs.push('↑');
      } else if (pos < SHIFT_LOWER && btc7d < -BTC_7D_MIN) {
        const nc = price * 0.925; gMin = nc*(1-RANGE_PCT/2); gMax = nc*(1+RANGE_PCT/2);
        if (mode === 'WATCH') mShiftDirs.push('↓');
      } else if (price < gMin || price > gMax || btcMonth > BTC_BULL_MAX || btcMonth < BTC_BEAR_MAX) {
        gridActive = false;
      }
    }

    // WATCH → disparar entradas
    if (mode === 'WATCH' && transitionPending) {
      transitionPending = false;
      if (btc7d <= 0) {
        filteredSignals.push({ date: dateStr(ts), price, btc7d: (btc7d*100).toFixed(1), reason: `BTC 7d=${(btc7d*100).toFixed(1)}% ≤ 0%` });
      } else {
        const capPerEntry = CAPITAL_LONG / nEntries;
        pendingOrders = [];
        for (let e = 0; e < nEntries; e++) {
          pendingOrders.push({ limitPrice: price * (1 - e * spacingPct), capitalFraction: capPerEntry, entryNum: e+1 });
        }
        const first = pendingOrders.shift();
        filledOrders = [{ price: first.limitPrice, capital: first.capitalFraction }];
        totalCapDeployed = first.capitalFraction;
        longPeakPrice = price; longEntryTs = ts; longCandles = 0;
        mode = pendingOrders.length > 0 ? 'PENDING_ENTRIES' : 'LONG';
      }
      continue;
    }

    const doExit = () => {
      const avgEntry = filledOrders.reduce((s, o) => s + o.price * o.capital, 0) / totalCapDeployed;
      const pnl = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;
      return { avgEntry, pnl };
    };

    const checkExit = (avgEntry) => {
      const currentPnL = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;
      if (btc7d < BTC_7D_EXIT) return `BTC 7d=${(btc7d*100).toFixed(1)}%`;
      if (longCandles >= TRAIL_DELAY_CANDLES && price <= longPeakPrice * (1 - TRAIL_PCT))
        return `Trail -20% desde pico $${longPeakPrice.toFixed(3)}`;
      if (currentPnL < -totalCapDeployed * Math.abs(STOP_EMERGENCY_PCT))
        return 'Stop emergencia -30%';
      return null;
    };

    if (mode === 'PENDING_ENTRIES' || mode === 'LONG') {
      longCandles++;
      if (price > longPeakPrice) longPeakPrice = price;

      if (mode === 'PENDING_ENTRIES') {
        const remaining = [];
        for (const order of pendingOrders) {
          if (low <= order.limitPrice) { filledOrders.push({ price: order.limitPrice, capital: order.capitalFraction }); totalCapDeployed += order.capitalFraction; }
          else remaining.push(order);
        }
        pendingOrders = remaining;
        if (pendingOrders.length === 0) mode = 'LONG';
      }

      const avgEntry   = filledOrders.reduce((s, o) => s + o.price * o.capital, 0) / totalCapDeployed;
      const exitReason = checkExit(avgEntry);

      if (exitReason) {
        const pnl = totalCapDeployed * LEVERAGE * (price - avgEntry) / avgEntry;
        transitions.push({
          entryDate: dateStr(longEntryTs), exitDate: dateStr(ts),
          days: Math.round((ts - longEntryTs) / 86400000),
          signalPrice: filledOrders[0].price, avgEntry,
          peakPrice: longPeakPrice, exitPrice: price,
          filledN: filledOrders.length, totalN: nEntries,
          filledCapital: totalCapDeployed,
          peakGain: ((longPeakPrice - avgEntry) / avgEntry * 100).toFixed(1),
          finalMove: ((price - avgEntry) / avgEntry * 100).toFixed(1),
          pnl: Math.round(pnl), exitReason,
        });
        filledOrders = []; pendingOrders = []; totalCapDeployed = 0; mode = 'WATCH';
      }
    }
  }

  return { transitions, filteredSignals };
}

main().catch(console.error);
