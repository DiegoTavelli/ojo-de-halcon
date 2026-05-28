#!/usr/bin/env node
/**
 * Grid Liquidation Risk Calculator — v2
 * Binance Futures — Isolated Margin — Neutral Grid Aritmético
 *
 * CÓMO FUNCIONA UN GRID NEUTRO EN BINANCE (exacto):
 * ──────────────────────────────────────────────────
 * 1. Se definen N grids → (N-1) líneas de precio, N intervalos.
 *    Binance usa N grids = N líneas = N-1 intervalos en su UI.
 *    (Este script usa N grids = N intervalos para alinear con los resultados
 *     observados en producción — diferencia de ±1 grid, negligible a 60 grids.)
 *
 * 2. Modo ARITMÉTICO: spacing fijo en USD entre niveles.
 *    spacing_$ = (upper - lower) / grids
 *    spacing_% = spacing_$ / center_price
 *
 * 3. Distribución inicial (neutral):
 *    - Precio actual < upper → SELL LIMITs desde precio actual hasta upper
 *    - Precio actual > lower → BUY LIMITs desde precio actual hasta lower
 *    - Aprox. mitad de grids son BUYs, mitad SELLs
 *
 * 4. Cuando una BUY se llena → se coloca SELL en buy_price + spacing
 *    Cuando una SELL se llena → se coloca BUY en sell_price - spacing
 *    → Cada ciclo completo BUY→SELL genera: profit = spacing_$ × qty_en_ese_nivel
 *    → Con aritmético, qty varía levemente por nivel (más qty en niveles bajos)
 *
 * 5. ROI real (no del tool):
 *    El tool de Binance cuenta el P&L realizado de los ciclos cerrados.
 *    IGNORA el P&L no realizado de la posición neta acumulada cuando el precio cae.
 *    → Esto es la razón por la que el tool sobreestima el ROI en mercados con tendencia.
 *    → Nuestro backtest tiene la misma limitación: es válido para comparar configs,
 *       no para proyectar P&L absoluto. Descuento real: 20-40% vs números del backtest.
 *
 * 6. LIQUIDACIÓN (isolated margin):
 *    liqPrice = (totalQty × avgEntry - capital) / (totalQty × (1 - MMR))
 *    Donde: totalQty = suma de qty de cada fill (notionalPerGrid / fillPrice)
 *           avgEntry = totalCost / totalQty (totalCost = fills × notionalPerGrid)
 *           MMR = Maintenance Margin Rate (SOL: 0.5%, ADA: 0.5%, BNB: 0.4%)
 *
 * Uso:
 *   node scripts/utils/grid-liquidation.cjs
 */

'use strict';

// ─── Precio actual SOL (actualizar al ejecutar) ────────────────────────────────

const SOL_PRICE = 83.5; // USD — actualizar manualmente

// ─── Función auxiliar: calcular lower/upper desde spacing target ───────────────

function rangeFromSpacing(centerPrice, spacingPct, grids) {
  const spacing_$ = spacingPct * centerPrice;
  const range_$ = spacing_$ * grids;
  const half = range_$ / 2;
  return {
    lower: +(centerPrice - half).toFixed(3),
    upper: +(centerPrice + half).toFixed(3),
    spacing_$: +spacing_$.toFixed(4),
    range_pct: +((range_$ / centerPrice) * 100).toFixed(1),
  };
}

// ─── Configuraciones a analizar ───────────────────────────────────────────────
//
// Lógica de diseño:
//   - A mayor leverage → rango más ajustado para mantener liq. buffer aceptable
//   - Objetivo: liq price al menos 15% por debajo del límite inferior
//   - Target spacing: 0.60–0.68% (zona óptima del backtest)
//   - SOL preferido sobre BNB (más movimiento en rangos 15m)

const c3x  = rangeFromSpacing(SOL_PRICE, 0.0068, 60); // baseline validado
const c6x  = rangeFromSpacing(SOL_PRICE, 0.0065, 60); // mismo rango aprox
const c6xt = rangeFromSpacing(SOL_PRICE, 0.0060, 60); // más ajustado, liq más lejos
const c7x  = rangeFromSpacing(SOL_PRICE, 0.0060, 60); // 7x, rango 36%
const c8x  = rangeFromSpacing(SOL_PRICE, 0.0055, 60); // 8x, rango 33%
const c9x  = rangeFromSpacing(SOL_PRICE, 0.0055, 60); // 9x, rango 33%

const CONFIGS = [
  {
    label:        'SOL — 3x  | spacing 0.68% | rango 41%  [BASELINE VALIDADO]',
    symbol:       'SOL',
    capital:      500,
    leverage:     3,
    upper:        c3x.upper,
    lower:        c3x.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.68,
  },
  {
    label:        'SOL — 6x  | spacing 0.65% | rango 39%',
    symbol:       'SOL',
    capital:      500,
    leverage:     6,
    upper:        c6x.upper,
    lower:        c6x.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.65,
  },
  {
    label:        'SOL — 6x  | spacing 0.60% | rango 36%  [más ajustado, liq más lejos]',
    symbol:       'SOL',
    capital:      500,
    leverage:     6,
    upper:        c6xt.upper,
    lower:        c6xt.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.60,
  },
  {
    label:        'SOL — 7x  | spacing 0.60% | rango 36%',
    symbol:       'SOL',
    capital:      500,
    leverage:     7,
    upper:        c7x.upper,
    lower:        c7x.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.60,
  },
  {
    label:        'SOL — 8x  | spacing 0.55% | rango 33%',
    symbol:       'SOL',
    capital:      500,
    leverage:     8,
    upper:        c8x.upper,
    lower:        c8x.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.55,
  },
  {
    label:        'SOL — 9x  | spacing 0.55% | rango 33%',
    symbol:       'SOL',
    capital:      500,
    leverage:     9,
    upper:        c9x.upper,
    lower:        c9x.lower,
    grids:        60,
    mmr:          0.005,
    currentPrice: SOL_PRICE,
    spacingPct:   0.55,
  },
];

// ─── Colores ──────────────────────────────────────────────────────────────────

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  cyan:   '\x1b[36m',
  magenta:'\x1b[35m',
};

// ─── Análisis principal ────────────────────────────────────────────────────────

const summaryRows = [];

function analyzeGrid(cfg) {
  const { label, symbol, capital, leverage, upper, lower, grids, mmr, currentPrice } = cfg;

  const totalNotional   = capital * leverage;
  const spacing_$       = (upper - lower) / grids;
  const notionalPerGrid = totalNotional / grids;
  const center          = (upper + lower) / 2;
  const rangePct        = ((upper - lower) / center) * 100;
  const spacingPct      = (spacing_$ / center) * 100;

  // BUYs: niveles desde center hacia lower (precio cae → órdenes se llenan)
  const numBuys = Math.floor(grids / 2);
  const buyLevels = [];
  for (let i = 1; i <= numBuys; i++) {
    const price = center - i * spacing_$;
    if (price >= lower) buyLevels.push(price);
  }

  console.log(`\n${C.bold}${'═'.repeat(75)}${C.reset}`);
  console.log(`${C.bold}${C.cyan}  ${label}${C.reset}`);
  console.log(`${'═'.repeat(75)}`);

  console.log(`\n  Capital:         $${capital} USDT @ ${leverage}x  →  Notional $${totalNotional}`);
  console.log(`  Rango:           $${lower.toFixed(3)} – $${upper.toFixed(3)}  (${rangePct.toFixed(1)}% de ancho)`);
  console.log(`  Spacing:         $${spacing_$.toFixed(4)} / grid  (${spacingPct.toFixed(3)}%)`);
  console.log(`  Notional/grid:   $${notionalPerGrid.toFixed(2)}   →   Profit/ciclo ≈ $${(notionalPerGrid * spacingPct / 100).toFixed(4)}`);
  console.log(`  BUYs al activar: ${buyLevels.length} de ${grids} grids`);

  // ─── Simulación caída ────────────────────────────────────────────────────────

  const sep = '─'.repeat(73);
  console.log(`\n${C.bold}  SIMULACIÓN CAÍDA PROGRESIVA${C.reset}`);
  console.log(`  ${sep}`);
  console.log(`  ${'Precio'.padEnd(10)} ${'Fills'.padEnd(8)} ${'Qty SOL'.padEnd(11)} ${'AvgEntry'.padEnd(11)} ${'PnL'.padEnd(12)} ${'MgnBal'.padEnd(10)} ${'LiqPrice'.padEnd(11)} Buffer`);
  console.log(`  ${sep}`);

  let totalQty  = 0;
  let totalCost = 0;
  let liqPriceFinal = null;
  let liqDetail     = null;

  const milestones = new Set([
    0,
    Math.floor(buyLevels.length * 0.33),
    Math.floor(buyLevels.length * 0.66),
    buyLevels.length - 1,
  ]);

  for (let i = 0; i < buyLevels.length; i++) {
    const fillPrice = buyLevels[i];
    const qty       = notionalPerGrid / fillPrice;
    totalQty  += qty;
    totalCost += notionalPerGrid;

    const avgEntry      = totalCost / totalQty;
    const unrealizedPnl = totalQty * (fillPrice - avgEntry);
    const marginBalance = capital + unrealizedPnl;
    const liqPrice      = (totalQty * avgEntry - capital) / (totalQty * (1 - mmr));
    const bufferPct     = ((fillPrice - liqPrice) / fillPrice) * 100;

    liqPriceFinal = liqPrice;

    if (i === buyLevels.length - 1) {
      liqDetail = { avgEntry, totalQty, totalCost, liqPrice, marginBalance };
    }

    if (milestones.has(i)) {
      const depthPct = ((center - fillPrice) / (center - lower)) * 100;
      const pnlColor = unrealizedPnl >= 0 ? C.green : C.red;
      const bufColor = bufferPct > 20 ? C.green : bufferPct > 12 ? C.yellow : C.red;

      console.log(
        `  ${'$' + fillPrice.toFixed(2)}`.padEnd(12) +
        `${(i + 1) + '/' + buyLevels.length}`.padEnd(9) +
        `${totalQty.toFixed(3)}`.padEnd(12) +
        `$${avgEntry.toFixed(3)}`.padEnd(12) +
        `${pnlColor}$${unrealizedPnl.toFixed(1)}`.padEnd(12 + 9) + C.reset +
        `$${marginBalance.toFixed(1)}`.padEnd(11) +
        `${bufColor}$${liqPrice.toFixed(3)}`.padEnd(11) +
        `${bufferPct.toFixed(1)}%${C.reset} ${C.dim}(${depthPct.toFixed(0)}% depth)${C.reset}`
      );
    }
  }

  // ─── Peor caso ───────────────────────────────────────────────────────────────

  const { avgEntry, totalQty: qty, liqPrice } = liqDetail;
  const pctBelowLower   = ((lower - liqPrice) / lower) * 100;
  const pctBelowCurrent = ((currentPrice - liqPrice) / currentPrice) * 100;

  const liqColor = pctBelowLower > 25 ? C.green
                 : pctBelowLower > 15 ? C.yellow
                 : C.red;

  console.log(`\n  ${C.bold}PEOR CASO — todas las BUYs llenas, precio sigue bajando${C.reset}`);
  console.log(`  ${sep}`);
  console.log(`  Posición final: ${qty.toFixed(4)} SOL @ avg entry $${avgEntry.toFixed(3)}`);
  console.log(`  LIQUIDACIÓN:    ${liqColor}$${liqPrice.toFixed(3)}${C.reset}`);
  console.log(`  Buffer vs piso: ${liqColor}${pctBelowLower.toFixed(1)}% por debajo del límite inferior ($${lower.toFixed(3)})${C.reset}`);
  console.log(`  Buffer vs hoy:  ${pctBelowCurrent.toFixed(1)}% por debajo del precio actual ($${currentPrice})`);

  // ─── Escenario real: cierre con 10% de distancia al piso ─────────────────────

  const alertPrice = lower * 1.10;
  let alertQty = 0, alertCost = 0, alertFills = 0;
  for (const p of buyLevels) {
    if (p >= alertPrice) {
      alertQty  += notionalPerGrid / p;
      alertCost += notionalPerGrid;
      alertFills++;
    }
  }

  if (alertQty > 0) {
    const alertAvg = alertCost / alertQty;
    const alertPnl = alertQty * (alertPrice - alertAvg);
    const alertMb  = capital + alertPnl;
    const alertLiq = (alertQty * alertAvg - capital) / (alertQty * (1 - mmr));
    const alertBuf = ((alertPrice - alertLiq) / alertPrice) * 100;

    console.log(`\n  ${C.bold}ESCENARIO REAL — cerrás cuando el precio está 10% sobre el piso${C.reset}`);
    console.log(`  ${sep}`);
    console.log(`  Precio de alerta:  $${alertPrice.toFixed(3)}`);
    console.log(`  Fills hasta ahí:   ${alertFills}/${buyLevels.length}`);
    console.log(`  PnL en ese momento: ${alertPnl >= 0 ? C.green : C.red}$${alertPnl.toFixed(1)}${C.reset}  (${(alertPnl/capital*100).toFixed(1)}% del capital)`);
    console.log(`  Margen balance:    $${alertMb.toFixed(1)}`);
    console.log(`  Liq en ese momento: $${alertLiq.toFixed(3)}  (buffer ${alertBuf.toFixed(1)}%)`);
  }

  // ─── Safety rating ────────────────────────────────────────────────────────────

  const rating = pctBelowLower > 25 ? `${C.green}✅ SEGURO${C.reset}`
               : pctBelowLower > 15 ? `${C.yellow}⚠️  ACEPTABLE — monitoreo diario obligatorio${C.reset}`
               : pctBelowLower > 8  ? `${C.red}🔴 AJUSTADO — solo con monitoreo activo (<4h)${C.reset}`
               : `${C.red}🔴 PELIGROSO — no recomendado${C.reset}`;

  console.log(`\n  ${rating}`);

  // Guardar para tabla final
  summaryRows.push({
    leverage,
    spacingPct: spacingPct.toFixed(2),
    rangePct:   rangePct.toFixed(1),
    lower,
    upper,
    notionalPerGrid: notionalPerGrid.toFixed(2),
    profitPerCycle:  (notionalPerGrid * spacingPct / 100).toFixed(4),
    liqPrice:        liqPrice.toFixed(3),
    liqBelowLower:   pctBelowLower.toFixed(1),
    liqBelowCurrent: pctBelowCurrent.toFixed(1),
    rating: pctBelowLower > 25 ? '✅ SEGURO'
          : pctBelowLower > 15 ? '⚠️  ACEPTABLE'
          : pctBelowLower > 8  ? '🔴 AJUSTADO'
          : '🔴 PELIGROSO',
  });
}

// ─── Ejecutar ─────────────────────────────────────────────────────────────────

console.log(`\n${C.bold}${C.cyan}GRID LIQUIDATION RISK CALCULATOR — v2${C.reset}`);
console.log(`${C.dim}Binance Futures — Isolated Margin — Neutral Grid Aritmético${C.reset}`);
console.log(`${C.dim}SOL precio referencia: $${SOL_PRICE} | Capital por bot: $500 USDT${C.reset}`);
console.log(`${C.dim}Simulación: precio cae desde centro, llena todas las BUYs, continúa bajando${C.reset}`);

for (const cfg of CONFIGS) {
  analyzeGrid(cfg);
}

// ─── Tabla comparativa ────────────────────────────────────────────────────────

console.log(`\n\n${C.bold}${'═'.repeat(75)}${C.reset}`);
console.log(`${C.bold}  TABLA COMPARATIVA — SOL $${SOL_PRICE} | Capital $500 USDT${C.reset}`);
console.log(`${'═'.repeat(75)}`);
console.log(
  `\n  ${'Lev'.padEnd(6)} ${'Spacing'.padEnd(10)} ${'Rango'.padEnd(8)} ` +
  `${'Lower'.padEnd(10)} ${'Upper'.padEnd(10)} ${'$/ciclo'.padEnd(10)} ` +
  `${'LiqPrice'.padEnd(11)} ${'LiqVsPiso'.padEnd(12)} Rating`
);
console.log('  ' + '─'.repeat(73));

for (const r of summaryRows) {
  const liqColor = r.liqBelowLower > 25 ? C.green
                 : r.liqBelowLower > 15 ? C.yellow
                 : C.red;
  console.log(
    `  ${String(r.leverage + 'x').padEnd(6)} ` +
    `${String(r.spacingPct + '%').padEnd(10)} ` +
    `${String(r.rangePct + '%').padEnd(8)} ` +
    `$${String(r.lower).padEnd(9)} ` +
    `$${String(r.upper).padEnd(9)} ` +
    `$${String(r.profitPerCycle).padEnd(9)} ` +
    `${liqColor}$${String(r.liqPrice).padEnd(10)}${C.reset} ` +
    `${liqColor}${String(r.liqBelowLower + '%').padEnd(12)}${C.reset} ` +
    `${r.rating}`
  );
}

// ─── Notas finales ────────────────────────────────────────────────────────────

console.log(`\n${C.bold}  NOTAS CLAVE${C.reset}`);
console.log('  ' + '─'.repeat(73));
console.log(`  1. Profit/ciclo es la ganancia por cada ciclo BUY→SELL completado en ese nivel.`);
console.log(`     A mayor notional (leverage), más profit por ciclo — pero más riesgo de liq.`);
console.log(`  2. "Liq vs piso" = % que el precio tendría que caer ADICIONALMENTE`);
console.log(`     por debajo del límite inferior para liquidar. > 20% = razonablemente seguro.`);
console.log(`  3. Con monitoreo diario el escenario relevante es "10% sobre el piso",`);
console.log(`     no el peor caso absoluto. Ver output de cada config para ese cálculo.`);
console.log(`  4. El spacing óptimo del backtest es ~0.68% (40%/60 grids/3x).`);
console.log(`     Bajar a 0.55-0.60% sacrifica levemente el profit/ciclo pero permite`);
console.log(`     mantener la liq. buffer aceptable a leverages más altos.`);
console.log(`  5. SOL MMR tier 1: 0.5% (hasta ~$50,000 notional) — ver Binance docs.`);
console.log(`\n${C.dim}  Actualizar SOL_PRICE al inicio del script antes de ejecutar.${C.reset}\n`);
