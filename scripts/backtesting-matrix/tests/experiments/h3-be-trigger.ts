/**
 * test-profit/h3-be-trigger.ts
 *
 * Experimento H3 con máquina de estados real (partial-exit-simulator).
 *
 * Valida el modelo de salida parcial con BE automático contra el baseline 1:1.
 * Hace un sweep de parámetros para encontrar la configuración óptima.
 *
 * Sweep:
 *   beTriggerPct : [0.70, 0.80, 0.90]   ← cuándo mover SL a BE
 *   tp2Mult      : [1.5, 2.0, 3.0]       ← distancia del segundo TP
 *
 * Métricas por combinación:
 *   WR_base | outcomes | EV_base | EV_h3 | ΔEV | TP2_WR_condicional
 *
 * Si una combinación supera ΔEV > 0 de forma consistente → candidata a producción.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h3-be-trigger.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { simulatePartialExit } from '../../framework/engine/partial-exit-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SIM_ATR_MULT = 0.20;
const SL_FLOOR    = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// Sweep de parámetros
const BE_TRIGGERS = [0.70, 0.80, 0.90];
const TP2_MULTS   = [1.5, 2.0, 3.0];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Estructuras de acumulación ──────────────────────────────────────────────
interface ParamKey { be: number; tp2: number }
interface Bucket {
  n:           number;
  baseWins:    number;
  baseSumSl:   number;
  fullLoss:    number;
  beReversed:  number;
  halfWin:     number;
  fullWin:     number;
  halfOpen:    number;
  sumRMult:    number;
  sumSlDist:   number;
  tp1Hit:      number;   // beReversed después de tp1 + halfWin + fullWin + halfOpen
}

function mkBucket(): Bucket {
  return { n:0, baseWins:0, baseSumSl:0, fullLoss:0, beReversed:0, halfWin:0, fullWin:0, halfOpen:0, sumRMult:0, sumSlDist:0, tp1Hit:0 };
}

function bucketKey(be: number, tp2: number): string {
  return `${be.toFixed(2)}_${tp2.toFixed(1)}`;
}

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════════');
  console.log(' H3 — Salida parcial con BE automático (máquina de estados)');
  console.log(` beTrigger sweep: ${BE_TRIGGERS.join(', ')}  |  tp2Mult sweep: ${TP2_MULTS.join(', ')}`);
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  // Mapa: clave → bucket acumulado para todos los símbolos
  const buckets = new Map<string, Bucket>();
  for (const be of BE_TRIGGERS) {
    for (const tp2 of TP2_MULTS) {
      buckets.set(bucketKey(be, tp2), mkBucket());
    }
  }

  // También bucket baseline global
  const baselineGlobal = mkBucket();

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── Recoger señales válidas ────────────────────────────────────────────
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    const validSigs: RawSignal[] = [];
    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
      // Pre-check: baseline no OPEN
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      validSigs.push(sig);
    }

    // ── Baseline para este símbolo ─────────────────────────────────────────
    let symBaseWins = 0;
    for (const sig of validSigs) {
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      const slPct = Math.max(probe.slDistPct, SL_FLOOR);
      const rr    = slPct / probe.slDistPct;
      const sim   = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rr });
      if (sim.result === 'OPEN') continue;
      baselineGlobal.n++;
      baselineGlobal.baseSumSl += slPct;
      if (sim.result === 'TP') { baselineGlobal.baseWins++; symBaseWins++; }
    }

    // ── Sweep de parámetros ───────────────────────────────────────────────
    for (const be of BE_TRIGGERS) {
      for (const tp2 of TP2_MULTS) {
        const bk = buckets.get(bucketKey(be, tp2))!;

        for (const sig of validSigs) {
          const res = simulatePartialExit(sig, bars15m, {
            atrMult:      SIM_ATR_MULT,
            slFloorPct:   SL_FLOOR,
            beTriggerPct: be,
            tp2Mult:      tp2,
          });

          bk.n++;
          bk.sumRMult  += res.rMultiple;
          bk.sumSlDist += res.slDistPct;

          switch (res.outcome) {
            case 'FULL_LOSS':   bk.fullLoss++;   break;
            case 'BE_REVERSED': bk.beReversed++; break;
            case 'HALF_WIN':    bk.halfWin++;    bk.tp1Hit++; break;
            case 'FULL_WIN':    bk.fullWin++;    bk.tp1Hit++; break;
            case 'HALF_OPEN':   bk.halfOpen++;   bk.tp1Hit++; break;
          }
        }
      }
    }

    const wrB = validSigs.length > 0 ? (symBaseWins / validSigs.length * 100).toFixed(1) : '-';
    console.log(`N=${String(validSigs.length).padStart(4)}  WR_base=${wrB}%`);
  }

  // ─── Tabla resumen global ─────────────────────────────────────────────────
  const totalN    = baselineGlobal.n;
  const baseWins  = baselineGlobal.baseWins;
  const avgSlBase = baselineGlobal.baseSumSl / totalN;
  const evBase    = (baseWins / totalN * 1.0 - (totalN - baseWins) / totalN * 1.0) * avgSlBase;

  console.log('\n' + '═'.repeat(95));
  console.log(`BASELINE — N=${totalN}  WR=${(baseWins/totalN*100).toFixed(1)}%  EV=${evBase >= 0 ? '+' : ''}${evBase.toFixed(4)}%/trade  avgSL=${avgSlBase.toFixed(3)}%`);
  console.log('═'.repeat(95));

  console.log('\n  be%   tp2×   N       FL%    BE_REV%  HW%    FW%    TP1_hit%   ΔEV        EV_h3     TP2_WR_cond');
  console.log('  ' + '─'.repeat(93));

  // Ordenar por ΔEV descendente
  const rows: Array<{ be: number; tp2: number; dev: number; line: string }> = [];

  for (const be of BE_TRIGGERS) {
    for (const tp2 of TP2_MULTS) {
      const bk  = buckets.get(bucketKey(be, tp2))!;
      if (bk.n === 0) continue;

      const n         = bk.n;
      const avgSl     = bk.sumSlDist / n;
      const avgRMult  = bk.sumRMult  / n;
      const evH3      = avgRMult * avgSl;
      const deltaEv   = evH3 - evBase;

      const flPct    = (bk.fullLoss   / n * 100).toFixed(1);
      const berPct   = (bk.beReversed / n * 100).toFixed(1);
      const hwPct    = (bk.halfWin    / n * 100).toFixed(1);
      const fwPct    = (bk.fullWin    / n * 100).toFixed(1);
      const tp1Pct   = (bk.tp1Hit     / n * 100).toFixed(1);

      // TP2 win rate condicional: dado TP1 tocado, ¿cuántos llegan a TP2?
      const tp1total  = bk.tp1Hit + bk.beReversed;  // todos los que activaron BE + pasaron TP1
      // más exacto: dado que TP1 fue tocado (halfWin + fullWin + halfOpen)
      const tp2WrCond = bk.tp1Hit > 0
        ? (bk.fullWin / bk.tp1Hit * 100).toFixed(1)
        : '-';

      const sign = deltaEv >= 0 ? '+' : '';
      const line =
        `  ${(be * 100).toFixed(0).padStart(3)}%  ${tp2.toFixed(1)}×  ` +
        `${String(n).padStart(6)}  ` +
        `${flPct.padStart(5)}%  ${berPct.padStart(6)}%  ${hwPct.padStart(5)}%  ${fwPct.padStart(5)}%  ` +
        `${tp1Pct.padStart(7)}%   ` +
        `${sign}${deltaEv.toFixed(4)}%   ` +
        `${evH3 >= 0 ? '+' : ''}${evH3.toFixed(4)}%  ` +
        `${tp2WrCond.padStart(7)}%`;

      rows.push({ be, tp2, dev: deltaEv, line });
    }
  }

  rows.sort((a, b) => b.dev - a.dev);
  for (const r of rows) console.log(r.line);

  // ─── Top combinación ─────────────────────────────────────────────────────
  const best = rows[0];
  console.log('\n' + '═'.repeat(95));
  console.log(`MEJOR COMBINACIÓN: beTrigger=${(best.be * 100).toFixed(0)}%  tp2Mult=${best.tp2}×  ΔEV=${best.dev >= 0 ? '+' : ''}${best.dev.toFixed(4)}%`);
  console.log('═'.repeat(95));

  console.log('\nLEYENDA:');
  console.log('  FL%       = FULL_LOSS     (SL tocado antes del trigger BE)');
  console.log('  BE_REV%   = BE_REVERSED   (precio revirtió al entry antes de TP1)');
  console.log('  HW%       = HALF_WIN      (TP1 OK + BE hit en segunda mitad)');
  console.log('  FW%       = FULL_WIN      (TP1 + TP2 tocados)');
  console.log('  TP1_hit%  = trades que llegaron al TP1 (HW + FW + HALF_OPEN)');
  console.log('  TP2_WR_cond = dado TP1 tocado → % que también tocaron TP2');
  console.log('  ΔEV       = EV_h3 - EV_baseline (positivo = mejora)');
}

run().catch(console.error);
