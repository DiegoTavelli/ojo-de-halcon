/**
 * tests/test-profit/h96-m1-ungated-feature-matrix.ts
 *
 * Pedido del trader (2026-06-29/30): para M1A, dejar entrar TODAS las señales
 * detectadas por el scanner (sin gate ANCHOR/tier, sin gate de score), con
 * SL/TP fijos (rrRatio=1.2, atrMult=0.05 — DEFAULT_SIM_PARAMS, sin tocar) y
 * manteniendo la exclusividad "una operación a la vez" (busyUntil) tal cual
 * está hoy en producción. Por cada señal se capturan TODAS las variables
 * leading de feature-extractor.ts junto con el resultado (TP/SL/LOCK/OPEN),
 * para poder construir después una matriz de correlación variable↔resultado
 * sin depender de los pesos del score compuesto actual.
 *
 * Efecto secundario reconocido y diferido a propósito (instrucción explícita
 * del trader): al no gatear, señales más débiles pueden ocupar el slot de
 * busyUntil y bloquear señales mejores que llegan mientras una posición débil
 * sigue abierta. Esto NO se corrige acá — se documenta como pendiente.
 *
 * Output: CSV en scripts/backtesting-matrix/tests/test-profit/h96-output/
 * <SYMBOL>.csv con una fila por señal M1A (gateada o no) y todas las
 * variables + resultado, para análisis de correlación posterior.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h96-m1-ungated-feature-matrix.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fetchCandles } from '../../framework/data/fetcher';
import { fetch1mWindow } from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../../framework/engine/sim-1m';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators';
import type { Candle } from '../../framework/indicators';

// h96 PRUEBA: acotado a 1 símbolo para validar el mecanismo antes de correr
// el set completo (16 símbolos × 2 años de velas 1m es demasiado para una
// corrida ciega sin medir tiempos primero).
const SYMBOLS = [
  'ETHUSDT',
];

const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

const OUT_DIR = path.join(__dirname, 'h96-output');

const FEATURE_KEYS = [
  'rsiPeak', 'rsiDwellBars', 'rsiSlope3', 'rsiSlope5',
  'failureSwingPhase', 'bearishDivergence', 'rsiDivGap',
  'distanceToBBPct', 'priceVsMax20',
  'rsi4h', 'macdHist4h', 'macdHistSlope4h', 'atrRatio4h', 'barsSinceFlip4h',
  'wickRatio', 'bodyBearish',
  'rsi1h', 'macdHist1h', 'macdHistSlope1h',
  'volRatioM1', 'volTrend',
  'sessionUTC', 'peakCount',
  'rsi4hDirectional', 'wickRsi4hCombo',
  'macdComboA', 'macdComboB', 'macdComboC',
  'lupaScoreV1', 'lupaScoreV2', 'lupaScoreV3',
] as const;

const CSV_HEADER = [
  'symbol', 'ts', 'dir', 'mechanism', 'anchorFired',
  'hInWindow', 'fgOk', 'c0Ok', 'h3Ok', 'obDistPct',
  ...FEATURE_KEYS,
  'outcome', 'pct',
].join(',');

async function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`${'═'.repeat(100)}`);
  console.log(` h96 — M1A UNGATED — captura de variables para matriz correlativa (sin score gate)`);
  console.log(` SL/TP fijos: rrRatio=${DEFAULT_SIM_PARAMS.rrRatio}  atrMult=${DEFAULT_SIM_PARAMS.atrMult}  (sin cambios)`);
  console.log(` Exclusividad: busyUntil (una operación a la vez), igual que producción`);
  console.log(`${'═'.repeat(100)}\n`);

  let grandTotal = { n: 0, tp: 0, sl: 0, lock: 0, open: 0 };

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);

    const [c4h, c1h, c15m] = await Promise.all([
      fetchCandles(sym, '4h', FROM, TO, true),
      fetchCandles(sym, '1h', FROM, TO, true),
      fetchCandles(sym, '15m', FROM, TO, true),
    ]);
    if (c15m.length < 200) { console.log(' skip (datos insuficientes)'); continue; }

    const map4h = build4hContextMap(c4h);
    const map1h = build1hContextMap(c1h, map4h);

    // TODAS las señales M1A detectadas por el scanner — SIN gate de score/tier.
    const allSignals = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO });
    const m1aSignals = allSignals.filter((s) => s.mechanism === 'M1A');
    m1aSignals.sort((a, b) => a.m1Bar.ts - b.m1Bar.ts);

    if (m1aSignals.length === 0) { console.log(' sin señales M1A'); continue; }

    const allBars1m = await fetch1mWindow(sym, FROM, TO);

    // Inputs para extractFeatures — igual que lupa-full-matrix.ts
    const closes15m = c15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const closes4h  = c4h.map((c: Candle) => c.c);
    const atr4hArr  = calcAtrRatio(new Array(closes4h.length).fill(1));
    const s1Arr4h   = c4h.map((_: Candle, i: number) => {
      const ts = c4h[i].ts;
      return map4h.get(ts - 14_400_000)?.s1 ?? 'NEUTRAL';
    });
    const bars4hTs  = c4h.map((c: Candle) => c.ts);

    const rows: string[] = [];
    const bucket = { n: 0, tp: 0, sl: 0, lock: 0, open: 0 };
    let busyUntil = 0;

    for (const sig of m1aSignals) {
      // Único filtro respetado: exclusividad de UNA operación a la vez,
      // igual que producción (busyUntil) — instrucción explícita del trader.
      if (sig.m1Bar.ts < busyUntil) continue;

      const ft = extractFeatures(sig, c15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft) continue;

      const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS);
      if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') continue;

      const wf = walkForward1m(
        sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
        allBars1m, DEFAULT_SIM_PARAMS,
      );

      const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
      const tpPct = Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100;

      let pct = 0;
      bucket.n++; grandTotal.n++;
      if (wf.outcome === 'TP')        { pct = tpPct; bucket.tp++; grandTotal.tp++; }
      else if (wf.outcome === 'LOCK') { pct = tpPct * DEFAULT_SIM_PARAMS.lockFloorFrac; bucket.lock++; grandTotal.lock++; }
      else if (wf.outcome === 'SL')   { pct = -slPct; bucket.sl++; grandTotal.sl++; }
      else                            { bucket.open++; grandTotal.open++; }

      busyUntil = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);

      const featVals = FEATURE_KEYS.map((k) => {
        const v = (ft as any)[k];
        return typeof v === 'boolean' ? (v ? 1 : 0) : v;
      });

      rows.push([
        sym, sig.m1Bar.ts, sig.dir, sig.mechanism, sig.anchorFired ? 1 : 0,
        sig.hInWindow, sig.fgOk ? 1 : 0, sig.c0Ok ? 1 : 0, sig.h3Ok ? 1 : 0,
        sig.obDistPct !== undefined ? sig.obDistPct.toFixed(4) : '',
        ...featVals,
        wf.outcome, pct.toFixed(4),
      ].join(','));
    }

    fs.writeFileSync(path.join(OUT_DIR, `${sym}.csv`), CSV_HEADER + '\n' + rows.join('\n') + '\n');

    const closed = bucket.tp + bucket.sl + bucket.lock;
    const wr = closed > 0 ? ((bucket.tp + bucket.lock) / closed * 100).toFixed(1) : 'N/A';
    console.log(` N=${bucket.n} TP=${bucket.tp} SL=${bucket.sl} LOCK=${bucket.lock} OPEN=${bucket.open} WR=${wr}%`);
  }

  const closedAll = grandTotal.tp + grandTotal.sl + grandTotal.lock;
  const wrAll = closedAll > 0 ? ((grandTotal.tp + grandTotal.lock) / closedAll * 100).toFixed(1) : 'N/A';

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` TOTAL — N=${grandTotal.n}  TP=${grandTotal.tp}  SL=${grandTotal.sl}  LOCK=${grandTotal.lock}  OPEN=${grandTotal.open}  WR=${wrAll}%`);
  console.log(` (esto es M1A SIN gate de score/tier — solo busyUntil — no comparable directamente con el WR de producción gateada)`);
  console.log(` CSVs por símbolo en: ${OUT_DIR}`);
  console.log(`${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
