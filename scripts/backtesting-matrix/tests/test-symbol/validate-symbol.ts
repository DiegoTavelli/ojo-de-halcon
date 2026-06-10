/**
 * tests/test-symbol/validate-symbol.ts
 *
 * Test consolidado del modelo IC Matrix en producción.
 * Usar para validar cualquier símbolo candidato antes de incorporarlo al motor.
 *
 * USO:
 *   SYMBOL=FETUSDT ts-node --transpile-only tests/test-symbol/validate-symbol.ts
 *   SYMBOL=AAVEUSDT,CRVUSDT ts-node --transpile-only tests/test-symbol/validate-symbol.ts
 *
 * Si no se pasa SYMBOL, corre sobre todos los símbolos del motor actual.
 *
 * ─── Modelo producción (junio 2026) ───────────────────────────────────────────
 *
 * Mecanismo A : pico RSI15m ≥60 SHORT / ≤40 LONG
 *               C0: S1 = BEAR | NEUTRAL (SHORT) / BULL | NEUTRAL (LONG)
 *               FreshGate obligatorio
 *               enterThreshold = rsi1hLow ? 5 : 7  (Ajuste 1A)
 *
 * Mecanismo B : pico RSI15m [55-60) SHORT / (40-45] LONG
 *               C0: S1 = BEAR estricto (SHORT) / BULL estricto (LONG)
 *               Gate RSI1h: ≤55 SHORT / ≥45 LONG
 *               FreshGate obligatorio
 *               enterThreshold = rsi1hLow ? 5 : 7  (Ajuste 1A, siempre aplica)
 *
 * SL/TP (actualizado 2026-06-09):
 *               atrMult = 0.20
 *               slPct   = max(atrBased, 0.5%)   ← floor solo casos extremos
 *               tpPct   = slPct                 ← siempre simétrico (R:R 1:1)
 *
 * Criterio de incorporación: WR combinado ≥ 72%, N ≥ 30 trades cerrados.
 *
 * Si el modelo cambia en producción, actualizar ESTE archivo.
 * No crear test nuevo — mantener uno canónico.
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';

// ─── Símbolos activos en producción (motor junio 2026) ───────────────────────
const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const WR_MIN = 72;
const N_MIN  = 30;

// SL/TP producción: atrMult=0.50, floors SL≥0.8% TP≥1.0%
const SIM_ATR_MULT = 0.20;
const SL_FLOOR_PCT = 0.5;
const TP_FLOOR_PCT = 0.5;

/**
 * Replica el cálculo productivo de SL/TP:
 * slPct = max(atrBased, SL_FLOOR_PCT)
 * tpPct = max(atrBased, TP_FLOOR_PCT)
 * Devuelve rrRatio efectivo para pasar al simulador.
 */
function calcProductionSlTp(slDistPctRaw: number): { slPct: number; tpPct: number; rrRatio: number } {
  const slPct = Math.max(slDistPctRaw, SL_FLOOR_PCT);
  const tpPct = Math.max(slDistPctRaw, TP_FLOOR_PCT);
  return { slPct, tpPct, rrRatio: tpPct / slPct };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
interface Bucket { n: number; tp: number }
const mk  = (): Bucket => ({ n: 0, tp: 0 });
const wr  = (b: Bucket) => b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '   -  ';
const add = (a: Bucket, b: Bucket) => ({ n: a.n + b.n, tp: a.tp + b.tp });

/** Replica exacta de ic-matrix-lupa.service.ts línea 165 */
function passesThreshold(lupaScoreV3: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return lupaScoreV3 >= (rsi1hLow ? 5 : 7);
}

interface SymResult {
  sym: string;
  a:      Bucket;
  bShort: Bucket;
  bLong:  Bucket;
}

// ─── Core ─────────────────────────────────────────────────────────────────────
async function validateSymbol(sym: string): Promise<SymResult> {
  process.stdout.write(`  ${sym.padEnd(14)}`);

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

  const res: SymResult = { sym, a: mk(), bShort: mk(), bLong: mk() };

  // ── Mecanismo A ─────────────────────────────────────────────────────────────
  const sigA = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  }).filter(s => s.c0Ok && s.fgOk);

  for (const sig of sigA) {
    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
    const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
    const { rrRatio } = calcProductionSlTp(probe.slDistPct);
    const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio });
    if (sim.result === 'OPEN') continue;
    res.a.n++;
    if (sim.result === 'TP') res.a.tp++;
  }

  // ── Mecanismo B ─────────────────────────────────────────────────────────────
  const sigAll55 = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 55, thresholdLong: 45,
  }).filter(s => s.fgOk);

  const sigB = sigAll55.filter(s =>
    s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60
                      : s.m1Rsi >  40 && s.m1Rsi <= 45,
  );

  for (const sig of sigB) {
    const rsi1h   = sig.ctx1h.rsi;
    const rsi1hOk = sig.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
    if (!rsi1hOk) continue;
    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    if (!passesThreshold(ft.lupaScoreV3, rsi1h, sig.dir)) continue;
    const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
    const { rrRatio } = calcProductionSlTp(probe.slDistPct);
    const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio });
    if (sim.result === 'OPEN') continue;
    const s1 = sig.ctx4h.s1;
    if (sig.dir === 'SHORT' && s1 === 'BEAR') {
      res.bShort.n++; if (sim.result === 'TP') res.bShort.tp++;
    } else if (sig.dir === 'LONG' && s1 === 'BULL') {
      res.bLong.n++; if (sim.result === 'TP') res.bLong.tp++;
    }
  }

  const bN = res.bShort.n + res.bLong.n;
  const total = res.a.n + bN;
  const combined = add(res.a, { n: bN, tp: res.bShort.tp + res.bLong.tp });
  const wrVal = combined.n > 0 ? combined.tp / combined.n * 100 : 0;
  const verdict = combined.n >= N_MIN
    ? wrVal >= WR_MIN ? '✅' : '⚠️ '
    : '❓';
  console.log(`${verdict}  A=${res.a.n}(${wr(res.a)})  B=${bN}(${wr({ n: bN, tp: res.bShort.tp + res.bLong.tp })})  total=${total}  WR=${wr(combined)}`);

  return res;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const envSymbols = process.env['SYMBOL'];
  const symbols = envSymbols
    ? envSymbols.split(',').map(s => s.trim().toUpperCase())
    : PRODUCTION_SYMBOLS;

  const isSingle = symbols.length <= 4;
  console.log(`\nIC Matrix — validación OOS (2024-06-01 → hoy)`);
  console.log(`Modelo: A(≥60+1A) + B([55-60)+gates+1A)  |  Criterio: WR≥${WR_MIN}% N≥${N_MIN}`);
  console.log(`Símbolos: ${symbols.join(', ')}\n`);

  const results: SymResult[] = [];
  for (const sym of symbols) {
    results.push(await validateSymbol(sym));
  }

  if (!isSingle) {
    // Tabla resumen solo cuando hay varios símbolos
    const totA  = results.reduce((acc, r) => add(acc, r.a), mk());
    const totBn = results.reduce((acc, r) => acc + r.bShort.n + r.bLong.n, 0);
    const totBt = results.reduce((acc, r) => acc + r.bShort.tp + r.bLong.tp, 0);
    const totB: Bucket  = { n: totBn, tp: totBt };
    const totC  = add(totA, totB);

    console.log('\n' + '─'.repeat(60));
    console.log(`TOTAL ${results.length} símbolos`);
    console.log(`  A:    N=${totA.n}  WR=${wr(totA)}`);
    console.log(`  B:    N=${totB.n}  WR=${wr(totB)}`);
    console.log(`  COMB: N=${totC.n}  WR=${wr(totC)}`);
    console.log('─'.repeat(60));
  }

  console.log('\nVeredicto:');
  for (const r of results) {
    const bTot: Bucket = { n: r.bShort.n + r.bLong.n, tp: r.bShort.tp + r.bLong.tp };
    const comb  = add(r.a, bTot);
    const wrVal = comb.n > 0 ? comb.tp / comb.n * 100 : 0;
    const ok    = comb.n >= N_MIN && wrVal >= WR_MIN;
    const label = comb.n < N_MIN ? '❓ INSUF. DATOS' : ok ? '✅ INCORPORAR' : '⚠️  NO CUMPLE';
    console.log(`  ${r.sym.padEnd(14)} ${label}  (WR=${wr(comb)} N=${comb.n})`);
  }
}

main().catch(console.error);
