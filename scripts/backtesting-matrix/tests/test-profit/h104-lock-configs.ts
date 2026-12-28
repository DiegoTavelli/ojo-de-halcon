/**
 * h104 — Configuraciones de LOCK: 5 escenarios × ATR/RR × M1A/CIMA
 *
 * Tres mecanismos de protección, testados solos y combinados:
 *
 *   LOCK A — Loss Guard (lado pérdida):
 *     Si precio cruza el 30% hacia SL, sigue más lejos, y VUELVE al 30% → salir con -30%
 *     Reduce pérdida de -100% SL a -30% SL dist
 *
 *   LOCK B — Break-Even al 30% de ganancia:
 *     Cuando precio llega al 30% del camino hacia TP → SL se mueve a entry (0)
 *     Peor caso desde ahí: breakeven
 *
 *   LOCK C — Profit Lock al 70%→60%:
 *     Cuando precio llega al 70% del camino hacia TP → SL se mueve al 60%
 *     Peor caso desde ahí: cerrar con +60% de la ganancia posible
 *
 * Escenarios:
 *   0. BASELINE — sin LOCK (SL estático)
 *   1. A only   — solo Loss Guard
 *   2. B only   — solo Break-Even 30%
 *   3. C only   — solo Profit Lock 70%→60%
 *   4. A+B+C    — los tres combinados (orden de prioridad: C > B > A > SL)
 *
 * EV = WR_TP × RR + WR_PL × (RR×0.60) + WR_BE × 0 + WR_LG × (-0.30) + WR_SL × (-1)
 *
 * ATR/RR probados (mejores de h103 + lo que el trader quiere comparar):
 *   CIMA: ATR=0.10 RR=2.5 | ATR=0.20 RR=2.0 | ATR=0.30 RR=1.5 | ATR=0.30 RR=2.5
 *   M1A:  ATR=0.30 RR=0.8 | ATR=0.30 RR=1.5 | ATR=0.40 RR=0.8 | ATR=0.30 RR=2.5
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h104-lock-configs.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];
const FROM    = new Date('2024-06-01').getTime();
const IS_END  = new Date('2025-06-01').getTime();
const TO      = new Date('2026-06-30').getTime();
const CTX     = 90 * 86_400_000;
const MAX_1M  = 96 * 15;  // 24h

const M1A_MIN  = 4;
const CIMA_MIN = 3;

// LOCK thresholds
const LOSS_GUARD_PCT   = 0.30;  // A: si precio va 30% hacia SL y vuelve → salir con -30%
const BE_TRIGGER_PCT   = 0.30;  // B: al 30% hacia TP → SL a entry
const PL_TRIGGER_PCT   = 0.70;  // C: al 70% hacia TP → SL a 60%
const PL_LOCK_PCT      = 0.60;  // C: SL se mueve a este % de ganancia

// Combinaciones ATR/RR a testear por mecanismo
const CIMA_COMBOS: Array<[number, number]> = [
  [0.10, 2.5],
  [0.20, 2.0],
  [0.30, 1.5],
  [0.30, 2.5],
];
const M1A_COMBOS: Array<[number, number]> = [
  [0.30, 0.8],
  [0.30, 1.5],
  [0.40, 0.8],
  [0.30, 2.5],
];

// Escenarios de LOCK
type LockScenario = 0 | 1 | 2 | 3 | 4;
const SCENARIO_NAMES = [
  'BASELINE (sin lock)',
  'A: Loss Guard',
  'B: BE al 30% TP',
  'C: Profit Lock 70%→60%',
  'A+B+C combinados',
];

// ─── Outcomes ─────────────────────────────────────────────────────────────────

type Outcome = 'TP' | 'PL' | 'BE' | 'LG' | 'SL' | 'OPEN';
// TP=full win, PL=profit lock (partial win), BE=breakeven, LG=loss guard (-30%), SL=full loss

interface Cell { tp: number; pl: number; be: number; lg: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, pl: 0, be: 0, lg: 0, sl: 0 });
const addR = (c: Cell, o: Outcome) => {
  if (o === 'TP') c.tp++; else if (o === 'PL') c.pl++;
  else if (o === 'BE') c.be++; else if (o === 'LG') c.lg++; else if (o === 'SL') c.sl++;
};
const nn = (c: Cell) => c.tp + c.pl + c.be + c.lg + c.sl;

function evCalc(c: Cell, rr: number): number {
  const n = nn(c); if (!n) return NaN;
  // TP=+RR, PL=+RR×0.60, BE=0, LG=-0.30, SL=-1
  return +((c.tp / n * rr) + (c.pl / n * rr * PL_LOCK_PCT) + (c.lg / n * -LOSS_GUARD_PCT) + (c.sl / n * -1)).toFixed(4);
}

// ─── Simulador 1m con LOCK configurable ───────────────────────────────────────

function simulate(
  sig:      RawSignal,
  b15m:     Candle[],
  b1m:      Candle[],
  atrMult:  number,
  rr:       number,
  scenario: LockScenario,
): Outcome {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = b15m[entryIdx];
  if (!entryBar) return 'OPEN';

  const entry   = entryBar.c;
  const m1Ext   = dir === 'SHORT' ? b15m[m1Idx].h : b15m[m1Idx].l;
  const slDist  = Math.abs(m1Ext - entry) + ctx4h.atr * atrMult;
  if (slDist <= 0 || entry <= 0) return 'OPEN';

  // Niveles base (SHORT: precios más altos = adverso)
  const originalSL = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice    = dir === 'SHORT' ? entry - slDist * rr : entry + slDist * rr;

  // Niveles de LOCK (en precio)
  // A: Loss Guard — nivel de precio al 30% hacia SL (adverso)
  const lossGuardLevel = dir === 'SHORT' ? entry + slDist * LOSS_GUARD_PCT : entry - slDist * LOSS_GUARD_PCT;
  // B: Break-Even trigger — al 30% del camino hacia TP (favorable)
  const beLevel = dir === 'SHORT' ? entry - slDist * rr * BE_TRIGGER_PCT : entry + slDist * rr * BE_TRIGGER_PCT;
  // C: Profit Lock trigger — al 70% hacia TP
  const plTrigger = dir === 'SHORT' ? entry - slDist * rr * PL_TRIGGER_PCT : entry + slDist * rr * PL_TRIGGER_PCT;
  // C: donde va el SL cuando se activa (60% de TP dist)
  const plSL = dir === 'SHORT' ? entry - slDist * rr * PL_LOCK_PCT : entry + slDist * rr * PL_LOCK_PCT;

  // Estado dinámico
  let currentSL   = originalSL;
  let beActive    = false;
  let plActive    = false;
  // Loss Guard state machine
  let lgState     = 0;  // 0=init, 1=touched_loss_zone, 2=recovered_below_zone
  let maxAdverse  = entry;

  const start = b1m.findIndex(b => b.ts >= entryBar.ts);
  if (start < 0) return 'OPEN';
  const limit = Math.min(start + MAX_1M, b1m.length);

  for (let i = start; i < limit; i++) {
    const b = b1m[i];

    if (dir === 'SHORT') {
      // 1. Check TP (siempre primera prioridad)
      if (b.l <= tpPrice) return 'TP';

      // 2. Check Profit Lock trigger (C)
      if ((scenario === 3 || scenario === 4) && !plActive && b.l <= plTrigger) {
        plActive  = true;
        currentSL = plSL;  // SL se mueve a 60% de ganancia
      }

      // 3. Check Break-Even trigger (B)
      if ((scenario === 2 || scenario === 4) && !beActive && !plActive && b.l <= beLevel) {
        beActive  = true;
        currentSL = entry;  // SL a entry
      }

      // 4. Check SL actual (puede ser original, BE o PL)
      if (b.h >= currentSL) {
        if (plActive) return 'PL';   // salimos con ganancia parcial
        if (beActive) return 'BE';   // salimos en cero
        return 'SL';                  // pérdida completa
      }

      // 5. Loss Guard (A) — state machine independiente
      if (scenario === 1 || scenario === 4) {
        maxAdverse = Math.max(maxAdverse, b.h);
        if (lgState === 0 && maxAdverse >= lossGuardLevel) {
          lgState = 1;  // tocó la zona de pérdida
        }
        if (lgState === 1 && b.h < lossGuardLevel) {
          lgState = 2;  // se recuperó (precio volvió bajo el umbral)
        }
        if (lgState === 2 && b.h >= lossGuardLevel) {
          return 'LG';  // tocó de nuevo la zona de pérdida → salir con -30%
        }
      }

    } else {
      // LONG — espejo del SHORT
      if (b.h >= tpPrice) return 'TP';

      if ((scenario === 3 || scenario === 4) && !plActive && b.h >= plTrigger) {
        plActive  = true;
        currentSL = plSL;
      }
      if ((scenario === 2 || scenario === 4) && !beActive && !plActive && b.h >= beLevel) {
        beActive  = true;
        currentSL = entry;
      }
      if (b.l <= currentSL) {
        if (plActive) return 'PL';
        if (beActive) return 'BE';
        return 'SL';
      }
      if (scenario === 1 || scenario === 4) {
        maxAdverse = Math.min(maxAdverse, b.l);
        if (lgState === 0 && maxAdverse <= lossGuardLevel) lgState = 1;
        if (lgState === 1 && b.l > lossGuardLevel) lgState = 2;
        if (lgState === 2 && b.l <= lossGuardLevel) return 'LG';
      }
    }
  }
  return 'OPEN';
}

// ─── Load signals ─────────────────────────────────────────────────────────────

interface SigData { sig: RawSignal; mech: 'M1A'|'CIMA'; period: 'is'|'oos'; b15m: Candle[]; b1m: Candle[]; }

async function loadSymbol(symbol: string): Promise<SigData[]> {
  process.stdout.write(`  ⏳ ${symbol}...`);
  const [b4h, b1h, b15m, b1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const all   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40 });
  const prod  = all.filter(s => s.c0Ok && s.fgOk && (
    (s.mechanism === 'M1A'  && s.score >= M1A_MIN) ||
    (s.mechanism === 'CIMA' && s.score >= CIMA_MIN)
  ));
  const out = prod.map(s => ({ sig: s, mech: s.mechanism as 'M1A'|'CIMA', period: s.ts < IS_END ? 'is' : 'oos' as 'is'|'oos', b15m, b1m }));
  console.log(` ${out.length} señales`);
  return out;
}

// ─── Formateo ─────────────────────────────────────────────────────────────────

function fPct(v: number, n: number): string {
  return isNaN(v) ? '  —' : (v / n * 100).toFixed(1) + '%';
}
function fEv(v: number): string {
  if (isNaN(v)) return '    —';
  return (v >= 0 ? '+' : '') + v.toFixed(3);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(88));
  console.log(' H104 — Configuraciones de LOCK: 5 escenarios × ATR/RR × M1A/CIMA');
  console.log(' EV = WR_TP×RR + WR_PL×(RR×0.60) + WR_BE×0 + WR_LG×(-0.30) + WR_SL×(-1)');
  console.log('='.repeat(88));
  console.log(` Escenarios: ${SCENARIO_NAMES.map((n, i) => `${i}=${n}`).join(' | ')}`);
  console.log(` LOCK thresholds: A=30%SL | B=30%TP→BE | C=70%TP→60%SL`);

  const allData: SigData[] = [];
  for (const sym of SYMBOLS) allData.push(...await loadSymbol(sym));
  console.log(`  Total señales: ${allData.length}\n`);

  for (const mech of ['CIMA', 'M1A'] as const) {
    const combos = mech === 'CIMA' ? CIMA_COMBOS : M1A_COMBOS;
    const data   = allData.filter(d => d.mech === mech);

    console.log('\n' + '='.repeat(88));
    console.log(` MECANISMO: ${mech} (score≥${mech === 'M1A' ? M1A_MIN : CIMA_MIN}) | ${data.length} señales totales`);
    console.log('='.repeat(88));

    for (const [atr, rr] of combos) {
      console.log(`\n  ATR=${atr.toFixed(2)}  RR=${rr.toFixed(1)}`);
      console.log('  ' + '─'.repeat(84));
      console.log(
        '  Escenario'.padEnd(28) +
        'N_OOS'.padStart(6) + ' │ ' +
        'TP%'.padStart(6) + 'PL%'.padStart(6) + 'BE%'.padStart(6) + 'LG%'.padStart(6) + 'SL%'.padStart(6) +
        ' │ ' + 'EV_OOS'.padStart(8) + '  IS↔OOS',
      );
      console.log('  ' + '─'.repeat(84));

      for (const scenario of [0, 1, 2, 3, 4] as LockScenario[]) {
        const cIs  = mkCell();
        const cOos = mkCell();

        for (const d of data) {
          const o = simulate(d.sig, d.b15m, d.b1m, atr, rr, scenario);
          if (o === 'OPEN') continue;
          addR(d.period === 'is' ? cIs : cOos, o);
        }

        const nOos = nn(cOos);
        const nIs  = nn(cIs);
        const evOos = evCalc(cOos, rr);
        const evIs  = evCalc(cIs, rr);
        const gap   = isNaN(evOos) || isNaN(evIs) ? NaN : evOos - evIs;
        const flag  = evOos > 0.15 ? ' ⭐' : evOos > 0.05 ? ' ✅' : evOos > 0 ? ' ~' : '';

        console.log(
          '  ' + SCENARIO_NAMES[scenario].padEnd(28) +
          nOos.toString().padStart(6) + ' │ ' +
          fPct(cOos.tp, nOos).padStart(6) +
          fPct(cOos.pl, nOos).padStart(6) +
          fPct(cOos.be, nOos).padStart(6) +
          fPct(cOos.lg, nOos).padStart(6) +
          fPct(cOos.sl, nOos).padStart(6) +
          ' │ ' + fEv(evOos).padStart(8) +
          (isNaN(gap) ? '  —' : `  (IS:${fEv(evIs)}, gap:${(gap>=0?'+':'')+gap.toFixed(3)})`) +
          flag,
        );
      }
    }
  }

  console.log('\n' + '='.repeat(88));
  console.log(' GUÍA DE INTERPRETACIÓN');
  console.log('='.repeat(88));
  console.log('  TP%  : % trades que llegaron al target completo');
  console.log('  PL%  : % trades cerrados con Profit Lock (salida con +RR×60% ganancia)');
  console.log('  BE%  : % trades cerrados en breakeven (Lock B activo)');
  console.log('  LG%  : % trades cerrados con Loss Guard (-30% en vez de -100% SL)');
  console.log('  SL%  : % trades con pérdida completa (SL original tocado)');
  console.log('  EV   : expectativa matemática por trade (1 unidad = 1× SL dist)');
  console.log('  Gap  : EV_OOS - EV_IS. Cercano a 0 = parámetro estable entre períodos.');
  console.log('');
}

main().catch(console.error);
