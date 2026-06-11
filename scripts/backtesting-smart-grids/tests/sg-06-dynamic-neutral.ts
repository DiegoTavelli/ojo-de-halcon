/**
 * SG-06: Grid neutral dinámico con re-anchoring
 *
 * IDEA CENTRAL:
 *   - El grid NUNCA está estático: cuando el precio llega al 80% del rango,
 *     se cierra y se reabre centrado en el precio actual.
 *   - En régimen TRENDING → cambia a grid direccional (ya validado en sg-05)
 *   - En NO_GRID → pausa (sin órdenes)
 *   - El resto del tiempo → grid neutral corriendo siempre
 *
 * MECÁNICA DE RE-ANCHOR:
 *   range_half = ATR × reanchorMult   (ej: ATR × 8 = ~20% para altcoins)
 *   trigger = range_half × 0.80       (precio llega al 80% del camino)
 *   → límites efectivos = ±trigger desde centro
 *   → cuando el simulador cierra por DGT (límite tocado), reabrimos en precio actual
 *   → no se transfiere inventario: cada re-anchor es un grid nuevo con capital fresco
 *
 * PAUSA POR TENDENCIA:
 *   ADX > 25 + DI confirmado → TRENDING: switch a directional
 *   CI < 38.2 + ADX > 20 → NOISY: capital reducido al 30%
 *
 * SCAN DE CONFIGURACIONES:
 *   Variamos: spacingMult (0.3–1.2×ATR), reanchorMult (6–12×ATR), capitalRatio (0.4–0.8)
 *   Objetivo: qué combo maximiza PnL en los regímenes no-trending
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-06-dynamic-neutral.ts
 */

import { fetchCandles }         from '../framework/data/fetcher';
import { calcRegime }           from '../framework/engine/regime';
import { simulateGrid }         from '../framework/engine/simulator';
import { buildTrending }        from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar }       from '../framework/engine/regime';
import type { Candle }          from '../framework/indicators/index';
import { calcAtr }              from '../framework/indicators/index';

// ─── Parámetros fijos ────────────────────────────────────────────────────────

const CAPITAL      = 1000;
const LEVERAGE     = 5;
const FUNDING_DAY  = 0.0001;
const SYMBOLS      = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ADAUSDT', 'LINKUSDT'];
const FROM         = new Date('2020-01-01').getTime();
const TO           = Date.now();

// ─── Configuraciones a testear ───────────────────────────────────────────────

interface DynConfig {
  id:            string;
  spacingMult:   number;   // spacing = ATR × mult  (0.3–1.2)
  reanchorMult:  number;   // rango desde centro = ATR × mult → trigger al 80% (6–14)
  capitalRatio:  number;   // % del capital en el grid neutral (0.4–1.0)
  levels:        number;   // fijo o derivado: range / spacing
}

const CONFIGS: DynConfig[] = [
  // Referencia Pilar-1B: spacing ~0.69%, rango 20% → reanchorMult depende del ATR del símbolo
  { id: 'P1-REF',   spacingMult: 0.25, reanchorMult:  8, capitalRatio: 1.0, levels: 0 },

  // Variantes de spacing (narrow → wide)
  { id: 'SP-NAR',   spacingMult: 0.30, reanchorMult:  8, capitalRatio: 0.8, levels: 0 },
  { id: 'SP-MED',   spacingMult: 0.50, reanchorMult:  8, capitalRatio: 0.8, levels: 0 },
  { id: 'SP-WIDE',  spacingMult: 0.80, reanchorMult:  8, capitalRatio: 0.8, levels: 0 },
  { id: 'SP-XWIDE', spacingMult: 1.20, reanchorMult:  8, capitalRatio: 0.8, levels: 0 },

  // Variantes de rango (más estrecho → más amplio antes de re-anchor)
  { id: 'RA-TIGHT', spacingMult: 0.50, reanchorMult:  5, capitalRatio: 0.8, levels: 0 },
  { id: 'RA-MED',   spacingMult: 0.50, reanchorMult:  8, capitalRatio: 0.8, levels: 0 },
  { id: 'RA-WIDE',  spacingMult: 0.50, reanchorMult: 12, capitalRatio: 0.8, levels: 0 },

  // Variantes de capital
  { id: 'CAP-40',   spacingMult: 0.50, reanchorMult:  8, capitalRatio: 0.4, levels: 0 },
  { id: 'CAP-60',   spacingMult: 0.50, reanchorMult:  8, capitalRatio: 0.6, levels: 0 },
  { id: 'CAP-100',  spacingMult: 0.50, reanchorMult:  8, capitalRatio: 1.0, levels: 0 },

  // Mejor candidato teórico: spacing medio, rango amplio, capital alto
  { id: 'BEST-A',   spacingMult: 0.50, reanchorMult: 10, capitalRatio: 0.8, levels: 0 },
  { id: 'BEST-B',   spacingMult: 0.40, reanchorMult: 10, capitalRatio: 0.8, levels: 0 },
  { id: 'BEST-C',   spacingMult: 0.60, reanchorMult: 10, capitalRatio: 0.8, levels: 0 },
];

// ─── Builder dinámico ────────────────────────────────────────────────────────

function buildDynNeutral(
  candles: Candle[],
  idx:     number,
  cfg:     DynConfig,
  atrArr:  number[],
): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct   = atr / price;
  const spacing  = Math.min(Math.max(atrPct * cfg.spacingMult, 0.004), 0.025);
  const rangePct = atrPct * cfg.reanchorMult;       // total range desde centro
  const trigger  = rangePct * 0.80;                 // cierre al 80% del rango

  // Niveles: cuántos caben en el rango. Si levels=0 se calcula, si >0 se usa fijo.
  const levels   = cfg.levels > 0 ? cfg.levels : Math.max(Math.floor(trigger / spacing), 3);

  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + trigger),
    lowerLimit:    price * (1 - trigger),
    spacingPct:    spacing,
    levels:        Math.min(levels, 60),
    capitalUSD:    CAPITAL * cfg.capitalRatio,
    leverage:      LEVERAGE,
    wel:           0.50,
    fundingPerDay: FUNDING_DAY,
  };
}

// ─── Runner híbrido: neutral dinámico + trending direccional ─────────────────

interface RunResult {
  totalPnl:       number;
  neutralEps:     number;
  neutralDays:    number;
  neutralPnl:     number;
  trendEps:       number;
  trendDays:      number;
  trendPnl:       number;
  reanchors:      number;   // cuántas veces se re-ancló el grid
  noGridDays:     number;
}

function runHybrid(
  candles:    Candle[],
  regimeBars: RegimeBar[],
  cfg:        DynConfig,
  atrArr:     number[],
): RunResult {
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const res: RunResult = {
    totalPnl: 0, neutralEps: 0, neutralDays: 0, neutralPnl: 0,
    trendEps: 0, trendDays: 0, trendPnl: 0, reanchors: 0, noGridDays: 0,
  };

  const base = { capitalUSD: CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };
  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    // ── NO_GRID: esperar ──────────────────────────────────────────────────────
    if (rb.regime === 'NO_GRID') {
      res.noGridDays++;
      i++;
      continue;
    }

    // ── TRENDING: grid direccional (ya validado) ──────────────────────────────
    if (rb.regime === 'TRENDING') {
      const dir = rb.trendDir ?? 'LONG';
      const tCfg = buildTrending(candles, i, {
        ...base, levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: dir, requireAboveSma50: true,
      });
      if (!tCfg) { i++; continue; }

      const result   = simulateGrid(candles, tCfg, i, regimeStr);
      const closeIdx = Math.min(result.closeDay, candles.length - 1);
      res.trendPnl  += result.totalPnl;
      res.trendDays += result.daysActive;
      res.trendEps++;
      res.totalPnl  += result.totalPnl;
      i = closeIdx + 1;
      continue;
    }

    // ── LATERAL / GRIS_CLEAN / GRIS_NOISY: neutral dinámico ──────────────────
    const gridCfg = buildDynNeutral(candles, i, cfg, atrArr);
    if (!gridCfg) { i++; continue; }

    const result   = simulateGrid(candles, gridCfg, i, regimeStr);
    const closeIdx = Math.min(result.closeDay, candles.length - 1);

    res.neutralPnl  += result.totalPnl;
    res.neutralDays += result.daysActive;
    res.neutralEps++;
    res.totalPnl    += result.totalPnl;

    // Si cerró por DGT (tocó límite) → re-anchor: contar y continuar desde closeDay
    if (result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE') {
      res.reanchors++;
    }

    i = closeIdx + 1;
  }

  return res;
}

// ─── Calcular ATR promedio del símbolo (para referencia) ─────────────────────

function avgAtrPct(candles: Candle[], atrArr: number[]): number {
  const valid = atrArr.filter((a) => !isNaN(a));
  const sum   = valid.reduce((s, a, i) => s + a / candles[i + (atrArr.length - valid.length)].c, 0);
  return sum / valid.length * 100;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-06: Grid neutral dinámico + trending direccional               ║');
  console.log('║  Neutral se re-ancla al 80% del rango | Trending activa en ADX>25  ║');
  console.log('║  Scan de configuraciones: spacing × rango × capital                ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  // Resultados globales por config (suma de todos los símbolos)
  const globalByConfig: Record<string, { neutralPnl: number; trendPnl: number; total: number; reanchors: number }> = {};
  for (const c of CONFIGS) {
    globalByConfig[c.id] = { neutralPnl: 0, trendPnl: 0, total: 0, reanchors: 0 };
  }

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ ${symbol}...`);
    const candles    = await fetchCandles(symbol, '1d', FROM, TO);
    const regimeBars = calcRegime(candles);
    const atrArr     = calcAtr(candles, 14);
    const avgAtr     = avgAtrPct(candles, atrArr);
    process.stdout.write(` ${candles.length} velas  ATR promedio: ${avgAtr.toFixed(2)}%\n`);

    // Referencia: días por régimen
    const regCount: Record<string, number> = {};
    for (const r of regimeBars) regCount[r.regime] = (regCount[r.regime] ?? 0) + 1;
    const trendPct = ((regCount['TRENDING'] ?? 0) / candles.length * 100).toFixed(0);
    const noGridPct = ((regCount['NO_GRID'] ?? 0) / candles.length * 100).toFixed(0);
    const neutralPct = (100 - Number(trendPct) - Number(noGridPct)).toFixed(0);
    console.log(`  Régimen: TRENDING ${trendPct}%  NO_GRID ${noGridPct}%  NEUTRAL ${neutralPct}%`);

    console.log(`\n  ${'Config'.padEnd(10)} ${'NeutPnl'.padStart(9)} ${'TrendPnl'.padStart(9)} ${'Total'.padStart(9)} ${'N-eps'.padStart(6)} ${'T-eps'.padStart(6)} ${'Re-anc'.padStart(7)} ${'Spacing'.padStart(8)} ${'Rango'.padStart(7)}`);
    console.log(`  ${'─'.repeat(78)}`);

    for (const cfg of CONFIGS) {
      // Calcular spacing y rango reales para mostrar (con ATR promedio)
      const atrDecimal   = avgAtr / 100;
      const spacingReal  = Math.min(Math.max(atrDecimal * cfg.spacingMult, 0.004), 0.025) * 100;
      const triggerReal  = atrDecimal * cfg.reanchorMult * 0.80 * 100;

      const r = runHybrid(candles, regimeBars, cfg, atrArr);

      const nPnlStr = `${r.neutralPnl >= 0 ? '+' : ''}$${Math.abs(r.neutralPnl).toFixed(0)}`;
      const tPnlStr = `${r.trendPnl >= 0 ? '+' : ''}$${Math.abs(r.trendPnl).toFixed(0)}`;
      const totStr  = `${r.totalPnl >= 0 ? '+' : ''}$${Math.abs(r.totalPnl).toFixed(0)}`;

      console.log(
        `  ${cfg.id.padEnd(10)}` +
        ` ${nPnlStr.padStart(9)}` +
        ` ${tPnlStr.padStart(9)}` +
        ` ${totStr.padStart(9)}` +
        ` ${r.neutralEps.toString().padStart(6)}` +
        ` ${r.trendEps.toString().padStart(6)}` +
        ` ${r.reanchors.toString().padStart(7)}` +
        ` ${spacingReal.toFixed(2).padStart(7)}%` +
        ` ${triggerReal.toFixed(1).padStart(6)}%`,
      );

      globalByConfig[cfg.id].neutralPnl += r.neutralPnl;
      globalByConfig[cfg.id].trendPnl   += r.trendPnl;
      globalByConfig[cfg.id].total      += r.totalPnl;
      globalByConfig[cfg.id].reanchors  += r.reanchors;
    }
  }

  // ── Ranking global ────────────────────────────────────────────────────────
  console.log(`\n\n${'═'.repeat(72)}`);
  console.log(` RANKING GLOBAL — 5 símbolos combinados`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  ${'Config'.padEnd(10)} ${'Neutral'.padStart(9)} ${'Trending'.padStart(10)} ${'TOTAL'.padStart(9)} ${'% $5k'.padStart(8)} ${'Re-ancs'.padStart(8)}`);
  console.log(`  ${'─'.repeat(60)}`);

  const sorted = Object.entries(globalByConfig).sort((a, b) => b[1].total - a[1].total);
  for (const [id, g] of sorted) {
    const pct   = (g.total / (CAPITAL * SYMBOLS.length) * 100).toFixed(1);
    const nStr  = `${g.neutralPnl >= 0 ? '+' : ''}$${Math.abs(g.neutralPnl).toFixed(0)}`;
    const tStr  = `${g.trendPnl >= 0 ? '+' : ''}$${Math.abs(g.trendPnl).toFixed(0)}`;
    const totStr= `${g.total >= 0 ? '+' : ''}$${Math.abs(g.total).toFixed(0)}`;
    const pctStr= `${g.total >= 0 ? '+' : ''}${pct}%`;
    console.log(
      `  ${id.padEnd(10)} ${nStr.padStart(9)} ${tStr.padStart(10)} ${totStr.padStart(9)} ${pctStr.padStart(8)} ${g.reanchors.toString().padStart(8)}`
    );
  }

  console.log(`\n  📌 sg-05 (TRENDING solo, sin neutral):  +$4,041  (+80.8% sobre $5k)`);
  console.log(`  📌 sg-03 (mezcla regímenes, sin dynamic): +$5,581  (+111.6% sobre $5k)`);
  console.log(`\n✅ SG-06 completado.`);
  console.log(`   Próximo: sg-07 — variantes del mejor config con fine-tuning de spacing/rango`);
}

main().catch(console.error);
