/**
 * h79 — CIMA: ANCHOR vs VAV (3 símbolos)
 *
 * Hipótesis: M1A ANCHOR (drop gradual ≤2 velas) da WR 69.7% vs VAV 47.8%.
 * ¿Aplica lo mismo a CIMA?
 *
 * Approach:
 *   Track A = baseline: todas las señales CIMA del framework (todas son VAV por construcción,
 *             ya que scanSignals requiere drop≥5pp en 1 vela).
 *
 *   Track D = VAV puro: señales A donde el drop fue "violento" (≥7pp en 1 vela).
 *             Subconjunto extremo del VAV — el caso más brusco.
 *
 *   Track E = VAV moderado: señales A con drop entre 5pp y 7pp en 1 vela.
 *             Brusco pero no extremo.
 *
 *   Track B = ANCHOR (2 velas): señales NUEVAS detectadas manualmente donde
 *             drop1 < 5pp pero drop acumulado en 2 velas ≥ 5pp.
 *             Estas NO están en Track A (el framework no las captura).
 *             Entrada = 1 vela después del peak (precio más alto que VAV).
 *
 *   Track C = ANCHOR soft (2 velas, ≥3pp): igual que B pero umbral ≥3pp.
 *             Detecta declives aún más tempranos.
 *
 * Para B/C: el scan usa SOLO zona CIMA [48,62) + peak local (sin S1 gate)
 * para aislar el efecto de timing puro, comparable internamente entre sí.
 *
 * 3 símbolos | IS: 2023-01→2024-06 | OOS: 2024-06→2025-12
 * RR=1.2 | ATR×0.05 | maxBars=96
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h79-cima-anchor-vs-vav.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'WLDUSDT', 'INJUSDT'];

const IS_FROM  = new Date('2023-01-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;

const ATR_PARAMS = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;

const VAV_VIOLENT_PP = 7;   // drop muy brusco (extremo)
const ANCHOR_PP      = 5;   // acumulado en 2 velas (strict)
const ANCHOR_SOFT_PP = 3;   // acumulado en 2 velas (soft)

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev_ = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp * RR - c.sl) / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;
type Period = 'IS' | 'OOS';

type Track = 'A' | 'B' | 'C' | 'D' | 'E';
const acc: Record<Period, Record<Track, Cell>> = {
  IS:  { A: mkCell(), B: mkCell(), C: mkCell(), D: mkCell(), E: mkCell() },
  OOS: { A: mkCell(), B: mkCell(), C: mkCell(), D: mkCell(), E: mkCell() },
};

// Precio entry ANCHOR vs el close de la vela de detección VAV (para medir ventaja)
const priceAdvantage: { strict: number[]; soft: number[] } = { strict: [], soft: [] };

// Contadores debug
let totalPeaks = 0, anchorStrict = 0, anchorSoft = 0;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function addCell(c: Cell, r: 'TP' | 'SL') { if (r === 'TP') c.tp++; else c.sl++; }

// Simula desde un bar usando simulateTrade-compatible ATR SL.
// Reutiliza el mismo mecanismo que Track A (simulateTrade) para comparabilidad.
function simBarManual(
  b15m: Candle[],
  barIdx: number,
  dir: 'SHORT' | 'LONG',
  slPct: number,
): 'TP' | 'SL' | 'OPEN' {
  if (barIdx < 0 || barIdx >= b15m.length - 1) return 'OPEN';
  const entry = b15m[barIdx].c;
  const tpPct = slPct * RR;
  const sl = dir === 'SHORT' ? entry * (1 + slPct / 100) : entry * (1 - slPct / 100);
  const tp = dir === 'SHORT' ? entry * (1 - tpPct / 100) : entry * (1 + tpPct / 100);
  for (let i = barIdx + 1; i < Math.min(b15m.length, barIdx + 1 + MAX_BARS); i++) {
    const b = b15m[i];
    if (dir === 'SHORT') { if (b.l <= tp) return 'TP'; if (b.h >= sl) return 'SL'; }
    else                 { if (b.h >= tp) return 'TP'; if (b.l <= sl) return 'SL'; }
  }
  return 'OPEN';
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function runSym(sym: string): Promise<void> {
  const FETCH_FROM = IS_FROM - CTX;

  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, OOS_TO),
  ]);
  if (b15m.length < 300) return;

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const rsi15 = calcWilderRsi(b15m.map(c => c.c), 14);

  // ── Track A: baseline + subclasificación por magnitud de drop ────────────
  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;

    const period: Period = sig.ts >= OOS_FROM ? 'OOS' : 'IS';

    // Simular Track A (baseline)
    const rA = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (rA.result !== 'OPEN') addCell(acc[period].A, rA.result as 'TP' | 'SL');

    // Encontrar el bar index de la señal
    let sigBarIdx = -1;
    for (let i = 0; i < b15m.length; i++) {
      if (b15m[i].ts <= sig.ts) sigBarIdx = i; else break;
    }
    if (sigBarIdx < 1) continue;

    const peakBarIdx = sigBarIdx - 1;
    const peakRsi = rsi15[peakBarIdx];
    const sigRsi  = rsi15[sigBarIdx];
    if (isNaN(peakRsi) || isNaN(sigRsi)) continue;
    const drop1 = peakRsi - sigRsi;

    // Track D: VAV violento (drop ≥7pp en 1 vela) — el caso más brusco
    if (drop1 >= VAV_VIOLENT_PP) {
      if (rA.result !== 'OPEN') addCell(acc[period].D, rA.result as 'TP' | 'SL');
    }

    // Track E: VAV moderado (5pp ≤ drop < 7pp)
    if (drop1 >= 5 && drop1 < VAV_VIOLENT_PP) {
      if (rA.result !== 'OPEN') addCell(acc[period].E, rA.result as 'TP' | 'SL');
    }

    // Usar slPct del resultado para simular ANCHOR (misma distancia relativa)
    // simulateTrade calcula slPct internamente; extraemos via sl_pct que ya tiene el signal
    // De hecho: usamos el mismo slPct que hubiera tenido la entrada en peakBarIdx
    // Aproximación: si entráramos 1 vela antes (en peakBarIdx), el SL sería similar.
    // Para comparabilidad, usamos ATR_PARAMS × (ATR4h / precio) — mismo cálculo que Track A
    // pero aplicado al precio de peakBarIdx.
    // Simplificación: usamos el sl_pct del signal y ajustamos por ratio de precios.
    const priceAtSig  = b15m[sigBarIdx].c;
    const priceAtPeak = b15m[peakBarIdx].c;
    if (priceAtSig <= 0 || priceAtPeak <= 0) continue;

    // sl_pct approximado: Track A usa ATR 4h en el momento de la señal.
    // Para ANCHOR (1 vela antes), usamos el mismo sl_pct (ATR cambia poco en 15m).
    // La diferencia está en el PRECIO DE ENTRADA, no en el sl_pct.
    const slPct = rA.slPct ?? (ATR_PARAMS * 5);  // fallback si no hay slPct
    if (isNaN(slPct) || slPct <= 0) continue;

    // Track B: si la señal A (VAV) tuviera un ANCHOR equivalente,
    // ¿cómo habría performado si hubiéramos entrado 1 vela antes (en el peak)?
    // Esto mide: ¿qué pasa si entramos en el peak en vez de después del drop?
    const rPeak = simBarManual(b15m, peakBarIdx, 'SHORT', slPct);
    if (rPeak !== 'OPEN') addCell(acc[period].B, rPeak);

    // Ventaja de precio: entrar en peak vs en el close del drop
    if (priceAtSig > 0) {
      const pctAdv = (priceAtPeak - priceAtSig) / priceAtSig * 100;
      priceAdvantage.strict.push(pctAdv);
    }
  }

  // ── Tracks C: scan manual ANCHOR (peaks sin drop suficiente en 1 vela) ──
  // Peaks donde el drop1 < 5pp pero en 2 velas acumula ≥ 3pp.
  // Estos picos NO disparan en Track A (el framework no los captura).
  // Para SL/TP: usamos el mismo ATR_PARAMS pero calculado manualmente.
  // Como no tenemos un signal completo, usamos 2.7% como proxy (aprox ATR 4h típico).
  const PROXY_SL_PCT = ATR_PARAMS * 5; // ~2.5% proxy para simplificar

  for (let i = 2; i < b15m.length - 3; i++) {
    const tsMs = b15m[i - 1].ts;  // peak timestamp (ms)
    if (tsMs < IS_FROM || tsMs >= OOS_TO) continue;

    const prevPrevRsi = rsi15[i - 2];
    const prevRsi     = rsi15[i - 1];   // peak
    const curRsi      = rsi15[i];
    const nextRsi     = rsi15[i + 1];

    if (isNaN(prevPrevRsi) || isNaN(prevRsi) || isNaN(curRsi) || isNaN(nextRsi)) continue;

    // Peak local en zona CIMA SHORT [48, 62)
    const isPeak = prevRsi > prevPrevRsi && prevRsi > curRsi;
    const inZone = prevRsi >= 48 && prevRsi < 62;
    if (!isPeak || !inZone) continue;

    totalPeaks++;

    const drop1   = prevRsi - curRsi;
    if (drop1 >= 5) continue;  // VAV → ya está en Track A; no duplicar

    const accDrop  = prevRsi - nextRsi;  // drop acumulado en 2 velas
    const declines = nextRsi < curRsi;   // sigue bajando (no rebote)
    if (!declines) continue;

    const period: Period = tsMs >= OOS_FROM ? 'OOS' : 'IS';

    // Track C (ANCHOR soft ≥3pp acumulado): entrada en bar i+1
    if (accDrop >= ANCHOR_SOFT_PP) {
      anchorSoft++;
      const r = simBarManual(b15m, i + 1, 'SHORT', PROXY_SL_PCT);
      if (r !== 'OPEN') addCell(acc[period].C, r);

      // Ventaja de precio vs entrada en i (equivalente VAV hipotético)
      const pA = b15m[i + 1].c;
      const pV = b15m[i].c;
      if (pV > 0) priceAdvantage.soft.push((pA - pV) / pV * 100);
    }

    // ANCHOR strict ≥5pp: subset de soft
    if (accDrop >= ANCHOR_PP) {
      anchorStrict++;
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function fmt(c: Cell, ref?: Cell): string {
  if (nn(c) === 0) return '  n=0';
  const wrStr = isNaN(wr(c))  ? '  ─── ' : `${wr(c).toFixed(1)}%`;
  const evStr = isNaN(ev_(c)) ? ' ─────' : ev_(c).toFixed(3);
  const dStr  = ref && nn(ref) > 0 ? (wr(c) - wr(ref) >= 0 ? '+' : '') + (wr(c) - wr(ref)).toFixed(1) + 'pp' : '';
  return `n=${String(nn(c)).padStart(5)}  WR=${wrStr.padStart(6)}  EV=${evStr}  Δ=${dStr.padStart(7)}  ${c.tp}/${c.sl}`;
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  h79 — CIMA: ANCHOR vs VAV (3 símbolos)');
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log(`  Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(`  RR=${RR} | ATR_PARAMS=${ATR_PARAMS} | maxBars=${MAX_BARS}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...\r`);
    try { await runSym(sym); } catch (e) { console.error(`  ✗ ${sym}: ${(e as Error).message}`); }
  }
  console.log('  Listo.                    \n');

  for (const period of ['IS', 'OOS'] as Period[]) {
    const ref = acc[period].A;
    console.log(`─── ${period} ─────────────────────────────────────────────────────────`);
    console.log(`  A  baseline (framework VAV)       ${fmt(ref)}`);
    console.log(`  D  VAV violento ≥7pp/1v           ${fmt(acc[period].D, ref)}`);
    console.log(`  E  VAV moderado 5-7pp/1v          ${fmt(acc[period].E, ref)}`);
    console.log(`  B  Entrar en PEAK (no drop)       ${fmt(acc[period].B, ref)}`);
    console.log(`  C  ANCHOR soft ≥3pp/2v (nuevo)   ${fmt(acc[period].C, ref)}`);
    console.log();
  }

  console.log(`─── Ventaja de precio: entrar antes vs entry estándar ─────────────`);
  const avgS = priceAdvantage.strict.length
    ? priceAdvantage.strict.reduce((a, b) => a + b, 0) / priceAdvantage.strict.length : NaN;
  const avgSoft = priceAdvantage.soft.length
    ? priceAdvantage.soft.reduce((a, b) => a + b, 0) / priceAdvantage.soft.length : NaN;
  console.log(`  B (entry en peak vs drop bar):  avg Δ = ${isNaN(avgS) ? '─' : (avgS > 0 ? '+' : '') + avgS.toFixed(3) + '%'}  (n=${priceAdvantage.strict.length})`);
  console.log(`  C (ANCHOR soft vs drop-1 bar):  avg Δ = ${isNaN(avgSoft) ? '─' : (avgSoft > 0 ? '+' : '') + avgSoft.toFixed(3) + '%'}  (n=${priceAdvantage.soft.length})`);
  console.log(`  (SHORT: positivo = entry más arriba = más margen al rebote)`);

  console.log(`\n─── Cobertura scan ANCHOR ──────────────────────────────────────────`);
  console.log(`  Peaks CIMA sin VAV detectados:  ${totalPeaks}`);
  console.log(`  → Con acumulado ≥3pp/2v (soft): ${anchorSoft}`);
  console.log(`  → Con acumulado ≥5pp/2v (strict): ${anchorStrict}`);

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  Interpretación:');
  console.log('  D << E → caída violenta (1v) peor que moderada → timing importa');
  console.log('  B > A  → entrar en el PEAK (sin esperar drop) tiene más WR');
  console.log('  C > A  → ANCHOR soft da señales nuevas con edge positivo');
  console.log('  Δ precio positivo → entrada más temprana = más arriba en SHORT');
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
