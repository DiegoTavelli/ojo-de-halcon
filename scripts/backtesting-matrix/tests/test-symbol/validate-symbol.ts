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
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio, freshGateOk } from '../../framework/indicators/index';
import type { ImpulseState, Candle } from '../../framework/indicators/index';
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
// Override con variables de entorno: FROM_OVERRIDE="2026-03-01" TO_OVERRIDE="2026-06-01"
const FROM = process.env['FROM_OVERRIDE']
  ? new Date(process.env['FROM_OVERRIDE'] + 'T00:00:00Z').getTime()
  : new Date('2024-06-01T00:00:00Z').getTime();
const TO = process.env['TO_OVERRIDE']
  ? new Date(process.env['TO_OVERRIDE'] + 'T00:00:00Z').getTime()
  : Date.now();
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

// ─── Mec C helpers (Cardwell Negative Reversal) ───────────────────────────────
const MEC_C_DROP   = 48;   // dropMin ≤48 SHORT / ≥52 LONG
const MEC_C_WEAK   = 52;   // Peak2 ≥52 SHORT / ≤48 LONG
const MEC_C_WIN_H  = 4;    // ventana máxima Peak1→Peak2 en horas
const MEC_C_BARS_H = 4;    // barras 15m por hora

interface PeakMem { rsi: number; ts: number; idx: number; dropMin: number }

function isLocalMax(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] > rsi[i - 1] && rsi[i] > rsi[i + 1];
}
function isLocalMin(rsi: number[], i: number): boolean {
  return i > 0 && i < rsi.length - 1 && rsi[i] < rsi[i - 1] && rsi[i] < rsi[i + 1];
}

/** Simula una trade Mec C: SL desde bar high (SHORT) / low (LONG), ATR floor */
function simMecC(
  entryBar: Candle,
  dir: 'SHORT' | 'LONG',
  atr: number,
  bars15m: Candle[],
  entryIdx: number,
): { result: 'TP' | 'SL' | 'OPEN'; slDistPct: number } {
  const entryPrice = entryBar.c;
  const structDist = dir === 'SHORT'
    ? Math.abs(entryBar.h - entryPrice)
    : Math.abs(entryPrice - entryBar.l);
  const slDistAbs = structDist + atr * 0.2;
  const slDistPct = Math.max((slDistAbs / entryPrice) * 100, SL_FLOOR_PCT);
  const slPrice = dir === 'SHORT'
    ? entryPrice * (1 + slDistPct / 100)
    : entryPrice * (1 - slDistPct / 100);
  const tpPrice = dir === 'SHORT'
    ? entryPrice * (1 - slDistPct / 100)
    : entryPrice * (1 + slDistPct / 100);
  for (let j = entryIdx + 1; j < bars15m.length; j++) {
    const b = bars15m[j];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { result: 'SL', slDistPct };
      if (b.l <= tpPrice) return { result: 'TP', slDistPct };
    } else {
      if (b.l <= slPrice) return { result: 'SL', slDistPct };
      if (b.h >= tpPrice) return { result: 'TP', slDistPct };
    }
  }
  return { result: 'OPEN', slDistPct };
}

interface SymResult {
  sym: string;
  a:      Bucket;
  bShort: Bucket;
  bLong:  Bucket;
  c:      Bucket;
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

  const res: SymResult = { sym, a: mk(), bShort: mk(), bLong: mk(), c: mk() };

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

  // ── Mecanismo C — Cardwell Negative Reversal (sin Lupa, capitalRatio=0.5) ───
  // Replica la lógica del motor: Peak1 ≥60 se registra en cada M1-A detectado
  // (independiente del score Lupa). Peak2 en [52,60) con drop previo ≤48 dispara.
  {
    const lastM1: Record<'SHORT' | 'LONG', PeakMem | null> = { SHORT: null, LONG: null };
    for (let i = 1; i < bars15m.length - 1; i++) {
      const bar    = bars15m[i];
      const rsiVal = rsi15m[i];
      if (isNaN(rsiVal) || bar.ts < FROM) {
        // Actualizar drop aunque sea antes del rango — el Peak1 puede estar en pre-FROM
        for (const dir of ['SHORT', 'LONG'] as const) {
          const mem = lastM1[dir];
          if (!mem) continue;
          if (dir === 'SHORT' && rsiVal < mem.dropMin) mem.dropMin = rsiVal;
          if (dir === 'LONG'  && rsiVal > mem.dropMin) mem.dropMin = rsiVal;
        }
        // Registrar Peak1 candidato aunque sea antes del rango
        const prevRsiPre = rsi15m[i - 1];
        if (!isNaN(prevRsiPre)) {
          if (isLocalMax(rsi15m, i - 1) && prevRsiPre >= 60)
            lastM1['SHORT'] = { rsi: prevRsiPre, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsiPre };
          if (isLocalMin(rsi15m, i - 1) && prevRsiPre <= 40)
            lastM1['LONG']  = { rsi: prevRsiPre, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsiPre };
        }
        continue;
      }

      const ctx4h = lookup4h(bar.ts, map4h);
      const ctx1h = lookup1h(bar.ts, map1h);
      if (!ctx4h || !ctx1h) continue;

      // Actualizar dropMin del peak activo
      for (const dir of ['SHORT', 'LONG'] as const) {
        const mem = lastM1[dir];
        if (!mem) continue;
        if (dir === 'SHORT' && rsiVal < mem.dropMin) mem.dropMin = rsiVal;
        if (dir === 'LONG'  && rsiVal > mem.dropMin) mem.dropMin = rsiVal;
      }

      // Registrar Peak1 (M1-A: RSI ≥60/≤40)
      const prevRsi = rsi15m[i - 1];
      if (!isNaN(prevRsi)) {
        if (isLocalMax(rsi15m, i - 1) && prevRsi >= 60)
          lastM1['SHORT'] = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsi };
        if (isLocalMin(rsi15m, i - 1) && prevRsi <= 40)
          lastM1['LONG']  = { rsi: prevRsi, ts: bars15m[i-1].ts, idx: i-1, dropMin: prevRsi };
      }

      if (!isLocalMax(rsi15m, i - 1) && !isLocalMin(rsi15m, i - 1)) continue;

      for (const dir of ['SHORT', 'LONG'] as const) {
        const mem = lastM1[dir];
        if (!mem) continue;

        const peak2Rsi = rsi15m[i - 1];
        if (isNaN(peak2Rsi)) continue;

        // ¿Es Peak2 débil?
        const isWeak = dir === 'SHORT'
          ? isLocalMax(rsi15m, i - 1) && peak2Rsi < 60 && peak2Rsi >= MEC_C_WEAK && peak2Rsi < mem.rsi
          : isLocalMin(rsi15m, i - 1) && peak2Rsi > 40 && peak2Rsi <= (100 - MEC_C_WEAK) && peak2Rsi > mem.rsi;
        if (!isWeak) continue;

        const dropOk = dir === 'SHORT' ? mem.dropMin <= MEC_C_DROP : mem.dropMin >= (100 - MEC_C_DROP);
        if (!dropOk) continue;

        const ageBars = (i - 1) - mem.idx;
        if (ageBars > MEC_C_WIN_H * MEC_C_BARS_H) continue;

        if (!freshGateOk(bars15m[i-1].ts, map1h, dir)) continue;
        const s1 = ctx4h.s1;
        if (dir === 'SHORT' && s1 !== 'BEAR' && s1 !== 'NEUTRAL') continue;
        if (dir === 'LONG'  && s1 !== 'BULL' && s1 !== 'NEUTRAL') continue;

        const sim = simMecC(bars15m[i-1], dir, ctx4h.atr, bars15m, i - 1);
        if (sim.result === 'OPEN') continue;

        res.c.n++;
        if (sim.result === 'TP') res.c.tp++;

        // Consumir Peak1 — un Peak1 genera como máximo un Mec C
        lastM1[dir] = null;
      }
    }
  }

  const bN = res.bShort.n + res.bLong.n;
  const total = res.a.n + bN + res.c.n;
  const combined = add(add(res.a, { n: bN, tp: res.bShort.tp + res.bLong.tp }), res.c);
  const wrVal = combined.n > 0 ? combined.tp / combined.n * 100 : 0;
  const verdict = combined.n >= N_MIN
    ? wrVal >= WR_MIN ? '✅' : '⚠️ '
    : '❓';
  console.log(`${verdict}  A=${res.a.n}(${wr(res.a)})  B=${bN}(${wr({ n: bN, tp: res.bShort.tp + res.bLong.tp })})  C=${res.c.n}(${wr(res.c)})  total=${total}  WR=${wr(combined)}`);

  return res;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const envSymbols = process.env['SYMBOL'];
  const symbols = envSymbols
    ? envSymbols.split(',').map(s => s.trim().toUpperCase())
    : PRODUCTION_SYMBOLS;

  const isSingle = symbols.length <= 4;
  const fromStr = new Date(FROM).toISOString().slice(0, 10);
  const toStr   = new Date(TO).toISOString().slice(0, 10);
  console.log(`\nIC Matrix — validación OOS (${fromStr} → ${toStr})`);
  console.log(`Modelo: A(≥60+1A) + B([55-60)+gates+1A) + C(Cardwell weak recovery)  |  Criterio: WR≥${WR_MIN}% N≥${N_MIN}`);
  console.log(`Símbolos: ${symbols.join(', ')}\n`);

  const results: SymResult[] = [];
  for (const sym of symbols) {
    results.push(await validateSymbol(sym));
  }

  if (!isSingle) {
    const totA  = results.reduce((acc, r) => add(acc, r.a), mk());
    const totBn = results.reduce((acc, r) => acc + r.bShort.n + r.bLong.n, 0);
    const totBt = results.reduce((acc, r) => acc + r.bShort.tp + r.bLong.tp, 0);
    const totB: Bucket  = { n: totBn, tp: totBt };
    const totMecC = results.reduce((acc, r) => add(acc, r.c), mk());
    const totComb = add(add(totA, totB), totMecC);

    console.log('\n' + '─'.repeat(60));
    console.log(`TOTAL ${results.length} símbolos`);
    console.log(`  A:    N=${totA.n}  WR=${wr(totA)}`);
    console.log(`  B:    N=${totB.n}  WR=${wr(totB)}`);
    console.log(`  C:    N=${totMecC.n}  WR=${wr(totMecC)}`);
    console.log(`  COMB: N=${totComb.n}  WR=${wr(totComb)}`);
    console.log('─'.repeat(60));
  }

  console.log('\nVeredicto:');
  for (const r of results) {
    const bTot: Bucket = { n: r.bShort.n + r.bLong.n, tp: r.bShort.tp + r.bLong.tp };
    const comb  = add(add(r.a, bTot), r.c);
    const wrVal = comb.n > 0 ? comb.tp / comb.n * 100 : 0;
    const ok    = comb.n >= N_MIN && wrVal >= WR_MIN;
    const label = comb.n < N_MIN ? '❓ INSUF. DATOS' : ok ? '✅ INCORPORAR' : '⚠️  NO CUMPLE';
    console.log(`  ${r.sym.padEnd(14)} ${label}  (WR=${wr(comb)} N=${comb.n})`);
  }
}

main().catch(console.error);
