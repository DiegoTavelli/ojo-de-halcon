/**
 * monitor.test.cjs — Dry-run del monitor post-entrada
 *
 * Simula el flujo completo de monitor.cjs sin llamar a Binance ni ejecutar órdenes.
 * Mismo formato de stdout que producción — sirve para validar que Claude Code Monitor
 * intercepta correctamente los ALERT: y que la lógica de condiciones funciona.
 *
 * Uso:
 *   node monitor.test.cjs --scenario=loss      → simula setup fallido (ALERT:LOSS_EXIT)
 *   node monitor.test.cjs --scenario=profit    → simula ganancia + reversión (ALERT:PROFIT_EXIT)
 *   node monitor.test.cjs --scenario=tp_closed → simula que Binance cerró por TP/TS
 *   node monitor.test.cjs --scenario=normal    → solo ticks normales (sin alerta)
 *
 * Parámetros opcionales (mismos que monitor.cjs para validar compatibilidad):
 *   --symbol=SOLUSDT --direction=SHORT --entry=90.50 --sl=94.20
 *   --tp1=82.00 --capital=100 --leverage=3
 *   --ticks=8          → cuántos ticks simular antes de terminar (default 8)
 *   --interval-ms=800  → milisegundos entre ticks (default 800)
 */

'use strict';

// ─── Parseo de args ───────────────────────────────────────────────────────────
function parseArgs() {
  const args = {};
  process.argv.slice(2).forEach(arg => {
    const [key, val] = arg.replace(/^--/, '').split('=');
    args[key] = val;
  });
  return {
    symbol:       args['symbol']    || 'SOLUSDT',
    direction:    (args['direction'] || 'SHORT').toUpperCase(),
    entry:        parseFloat(args['entry']   || 90.50),
    sl:           parseFloat(args['sl']      || 94.20),
    tp1:          parseFloat(args['tp1']     || 82.00),
    capital:      parseFloat(args['capital'] || 100),
    leverage:     parseFloat(args['leverage']|| 3),
    lossAlertPct:   parseFloat(args['loss-alert-pct']   || 2.5),
    profitAlertPct: parseFloat(args['profit-alert-pct'] || 5.0),
    rsiOverbought:  parseFloat(args['rsi-overbought']   || 65),
    rsiOversold:    parseFloat(args['rsi-oversold']     || 35),
    scenario:     args['scenario']   || 'loss',
    ticks:        parseInt(args['ticks']       || 8, 10),
    intervalMs:   parseInt(args['interval-ms'] || 800, 10),
  };
}

// ─── RSI Wilder (idéntico al de monitor.cjs) ─────────────────────────────────
function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  let ag = gains / period;
  let al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    ag = (ag * (period - 1) + g) / period;
    al = (al * (period - 1) + l) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── Lógica de alerta (idéntica a monitor.cjs) ───────────────────────────────
function evalConditions(cfg, price, rsi15m) {
  const isShort = cfg.direction === 'SHORT';
  const pctFromEntry = isShort
    ? (cfg.entry - price) / cfg.entry * 100
    : (price - cfg.entry) / cfg.entry * 100;
  const adversePct = -pctFromEntry;

  const rsiAgainstShort = isShort
    ? rsi15m !== null && rsi15m > cfg.rsiOverbought
    : rsi15m !== null && rsi15m < cfg.rsiOversold;

  if (adversePct >= cfg.lossAlertPct && rsiAgainstShort) {
    return {
      type: 'ALERT:LOSS_EXIT',
      msg: `precio=${price.toFixed(2)} rsi15m=${rsi15m?.toFixed(1)} — adverso +${adversePct.toFixed(1)}% + RSI confirma ${cfg.direction} fallido`,
    };
  }

  const rsiDivergence = isShort
    ? rsi15m !== null && rsi15m < cfg.rsiOversold
    : rsi15m !== null && rsi15m > cfg.rsiOverbought;

  if (pctFromEntry >= cfg.profitAlertPct && rsiDivergence) {
    return {
      type: 'ALERT:PROFIT_EXIT',
      msg: `precio=${price.toFixed(2)} rsi15m=${rsi15m?.toFixed(1)} — profit +${pctFromEntry.toFixed(1)}% + RSI divergencia (posible reversión)`,
    };
  }

  return { type: 'TICK', pctFromEntry, adversePct };
}

// ─── Generadores de escenario ─────────────────────────────────────────────────
function buildScenario(cfg) {
  const e = cfg.entry;
  const isShort = cfg.direction === 'SHORT';

  const scenarios = {
    // Precio se mueve en contra progresivamente → dispara ALERT:LOSS_EXIT en tick 5
    loss: [
      { price: e * 1.005, rsi: 52 },
      { price: e * 1.010, rsi: 55 },
      { price: e * 1.015, rsi: 58 },
      { price: e * 1.020, rsi: 61 },
      { price: e * 1.028, rsi: 67 }, // ← cruza lossAlertPct=2.5% + RSI>65 → ALERT:LOSS_EXIT
      { price: e * 1.030, rsi: 70 },
      { price: e * 1.032, rsi: 72 },
      { price: e * 1.035, rsi: 74 },
    ],
    // Precio baja bien → entra en profit → RSI diverge → ALERT:PROFIT_EXIT
    profit: [
      { price: e * 0.990, rsi: 48 },
      { price: e * 0.975, rsi: 43 },
      { price: e * 0.960, rsi: 38 },
      { price: e * 0.948, rsi: 34 }, // ← profit>5% + RSI<35 → ALERT:PROFIT_EXIT
      { price: e * 0.945, rsi: 32 },
      { price: e * 0.940, rsi: 30 },
      { price: e * 0.938, rsi: 29 },
      { price: e * 0.935, rsi: 28 },
    ],
    // Posición cerrada por TP/TS de Binance en tick 4 → INFO:POSITION_CLOSED
    tp_closed: [
      { price: e * 0.98,  rsi: 47, positionOpen: true  },
      { price: e * 0.965, rsi: 43, positionOpen: true  },
      { price: e * 0.940, rsi: 38, positionOpen: true  },
      { price: e * 0.912, rsi: 33, positionOpen: false }, // ← TP/TS disparó
      { price: e * 0.910, rsi: 32, positionOpen: false },
    ],
    // Solo ticks normales, sin alertas
    normal: [
      { price: e * 0.998, rsi: 50 },
      { price: e * 1.002, rsi: 51 },
      { price: e * 0.996, rsi: 49 },
      { price: e * 1.001, rsi: 50 },
      { price: e * 0.999, rsi: 50 },
      { price: e * 1.003, rsi: 52 },
      { price: e * 0.997, rsi: 49 },
      { price: e * 1.000, rsi: 50 },
    ],
  };

  return scenarios[cfg.scenario] || scenarios['normal'];
}

// ─── Runner ───────────────────────────────────────────────────────────────────
async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main() {
  const cfg = parseArgs();
  const ticks = buildScenario(cfg);

  console.log(`[INFO:START] ${new Date().toISOString().slice(0, 19)} | [DRY-RUN] Ojo de Halcón Monitor — escenario: ${cfg.scenario}`);
  console.log(`[INFO:START] ${cfg.symbol} ${cfg.direction} | entry=${cfg.entry} | sl=${cfg.sl} | tp1=${cfg.tp1}`);
  console.log(`[INFO:START] capital=$${cfg.capital} | leverage=${cfg.leverage}x | alertas: pérdida>=${cfg.lossAlertPct}% ganancia>=${cfg.profitAlertPct}%`);
  console.log(`[INFO:START] [DRY-RUN] Sin llamados a Binance — datos simulados`);

  for (let i = 0; i < Math.min(ticks.length, cfg.ticks); i++) {
    await sleep(cfg.intervalMs);
    const t = ticks[i];
    const now = new Date().toISOString().slice(0, 19);

    // Simular posición cerrada por TP/TS
    if (t.positionOpen === false) {
      console.log(`[INFO:POSITION_CLOSED] ${now} | ${cfg.symbol} ${cfg.direction} — posición cerrada por TP/TS de Binance. Terminando script.`);
      process.exit(0);
    }

    const result = evalConditions(cfg, t.price, t.rsi);

    if (result.type === 'TICK') {
      const sign = result.pctFromEntry >= 0 ? '+' : '';
      console.log(`[TICK] ${now} | precio=${t.price.toFixed(2)} | rsi15m=${t.rsi.toFixed(1)} | pnl=${sign}${result.pctFromEntry.toFixed(2)}% | estado=watching`);
    } else {
      console.log(`[${result.type}] ${now} | ${result.msg}`);
      console.log(`[INFO:DRY-RUN] → En producción: Claude Code Monitor intercepta esta línea y activa a Claude`);
      // En dry-run continúa (en producción Claude decide si cerrar o ignorar)
    }
  }

  console.log(`[INFO:DRY-RUN] Simulación completada — ${Math.min(ticks.length, cfg.ticks)} ticks procesados`);
}

main().catch(err => {
  console.error(`[ERROR FATAL] ${err.message}`);
  process.exit(1);
});
