/**
 * tests/cima-score-v2.ts
 *
 * Score V2 para CIMA — incorpora shape1h extras validados en la matriz.
 *
 * Score actual (producción):
 *   rsi1hScore  0-3   (RSI 1h normalizado)
 *   dropScore   0-1   (drop ≥8pp)
 *   shape1hMod -1/0/+1 (W→+1, ASC_VALLEYS→-1, V_BOTTOM→-1)
 *   shape15mMod 0/-1  (V_BOTTOM_15m→-1)
 *   Gate actual: ≥3
 *
 * Score V2 — agrega shape1h discoveries de la matriz:
 *   FAILURE_SWING_1h  → +1  (era 0, datos muestran +6.3pp, n=6698)
 *   DESCENDING_PEAKS  → -1  (era 0, datos muestran -6.2pp, n=4058)
 *   (ASCENDING_VALLEYS ya estaba en -1, se mantiene)
 *
 * Rango V2: -3 a +5
 *
 * Output:
 *   Sección A — distribución exacta score actual vs score V2
 *   Sección B — acumulado ≥X para ambos scores
 *   Sección C — cuántas señales cambian de bucket entre V1 y V2
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { computeZoneLupa }                      from '../framework/engine/apex-zone-lupa';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const SLOT1H = 3_600_000;

// ─── Score V2 ─────────────────────────────────────────────────────────────────

function scoreCimaV2(
  rsi1h:        number,
  effectiveDrop: number,
  dir:          'SHORT' | 'LONG',
  shape1h:      ShapeType,
  shape15m:     ShapeType,
  ci1h:         number,
): { scoreV1: number; scoreV2: number } {
  // ── V1 (producción actual) ──────────────────────────────────────────────
  const norm      = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore  = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  const dropScore = effectiveDrop >= 8 ? 1 : 0;
  const sh1Mod_v1 = shape1h === 'W_BOTTOM'          ? +1
                  : shape1h === 'ASCENDING_VALLEYS'  ? -1
                  : shape1h === 'V_BOTTOM'            ? -1
                  : 0;
  const sh15Mod   = shape15m === 'V_BOTTOM' ? -1 : 0;
  const scoreV1   = rsiScore + dropScore + sh1Mod_v1 + sh15Mod;

  // ── V2 — agrega FAILURE_SWING y DESCENDING_PEAKS ───────────────────────
  const sh1Mod_v2 = shape1h === 'W_BOTTOM'          ? +1
                  : shape1h === 'ASCENDING_VALLEYS'  ? -1
                  : shape1h === 'V_BOTTOM'            ? -1
                  : shape1h === 'FAILURE_SWING'       ? +1   // nuevo
                  : shape1h === 'DESCENDING_PEAKS'    ? -1   // nuevo
                  : 0;
  const scoreV2   = rsiScore + dropScore + sh1Mod_v2 + sh15Mod;

  return { scoreV1, scoreV2 };
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slrA  = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// Rango de scores: -3 a +5 → offset = 3 → índices 0..8
const OFFSET = 3;
const SLOTS  = 9;
const byV1: Acc[] = Array.from({ length: SLOTS }, mkAcc);
const byV2: Acc[] = Array.from({ length: SLOTS }, mkAcc);
const allCima   = mkAcc();
const baseGate3 = mkAcc(); // V1 ≥3 (producción actual)

// Para rastrear movimiento de señales entre versiones
const movedUp:   Acc = mkAcc(); // V1 < 3 pero V2 ≥ 3  (recuperadas)
const movedDown: Acc = mkAcc(); // V1 ≥ 3 pero V2 < 3  (descartadas)
const stable_in: Acc = mkAcc(); // ambas ≥ 3            (estables dentro)
const stable_out:Acc = mkAcc(); // ambas < 3             (estables fuera)

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h   = build4hContextMap(b4h);
    const map1h   = build1hContextMap(b1h);

    const closes1h  = b1h.map((c: Candle) => c.c);
    const rsi1hArr  = calcWilderRsi(closes1h, 14);

    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal:  5.0,
      zigzagMinBars:      2,
      overboughtThresh:   60,
      oversoldThresh:     40,
      trajectoryLookback: 20,
    });
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'CIMA');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(allCima, result);

      const ctx1h       = sig.ctx1h as any;
      const rsi1h       = ctx1h?.rsi ?? 50;
      const ci1h        = ctx1h?.ci  ?? NaN;
      const effectiveDrop = (sig as any).effectiveDrop ?? 0;

      // Shape 1h
      const ts15m  = b15m[sig.m1Idx]?.ts ?? 0;
      const slot1h = Math.floor(ts15m / SLOT1H) * SLOT1H;
      const idx1h  = ts1hToIdx.get(slot1h) ?? -1;
      const shape1h = (idx1h >= 20 ? shapeIdx1h(idx1h).shape : 'UNDEFINED') as ShapeType;

      // Shape 15m: usamos UNDEFINED como placeholder (no tenemos buildShapeIndex 15m aquí)
      // Para mantenerlo simple: shape15m = 'UNDEFINED' (impacto: no se resta V_BOTTOM_15m)
      // Si se quiere precisión total, agregar shapeIdx15m como en apex
      const shape15m: ShapeType = 'UNDEFINED';

      const { scoreV1, scoreV2 } = scoreCimaV2(
        rsi1h, effectiveDrop, sig.dir, shape1h, shape15m, ci1h
      );

      // Acumuladores por score
      const i1 = Math.max(0, Math.min(SLOTS - 1, scoreV1 + OFFSET));
      const i2 = Math.max(0, Math.min(SLOTS - 1, scoreV2 + OFFSET));
      addR(byV1[i1], result);
      addR(byV2[i2], result);

      // Baseline producción
      if (scoreV1 >= 3) addR(baseGate3, result);

      // Movimiento entre versiones
      const inV1 = scoreV1 >= 3;
      const inV2 = scoreV2 >= 3;
      if ( inV1 &&  inV2) addR(stable_in,   result);
      if (!inV1 && !inV2) addR(stable_out,  result);
      if (!inV1 &&  inV2) addR(movedUp,     result);
      if ( inV1 && !inV2) addR(movedDown,   result);
    }

    console.log(`ok (${sigs.length} señales CIMA)`);
  }

  // ─── Output ───────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(84);
  const SEP2 = '═'.repeat(84);
  const base = wrA(allCima);

  const fmtRow = (sc: number, acc: Acc, base: number) => {
    if (nA(acc) === 0) return null;
    const wr = wrA(acc);
    const d  = wr - base;
    const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    const pct = (nA(acc) / nA(allCima) * 100).toFixed(1);
    return (
      `  ${String(sc).padStart(3)}  │ ${String(nA(acc)).padStart(5)} │` +
      `  ${wr.toFixed(1)}%  ${slrA(acc).toFixed(1)}%  │` +
      `  ${(d >= 0 ? '+' : '')}${d.toFixed(1)}pp${mk}         │` +
      ` ${pct.padStart(5)}%`
    );
  };

  // ── Sección A: distribución exacta lado a lado ─────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` CIMA — distribución EXACTA   base: WR ${base.toFixed(1)}%  n=${nA(allCima)}`);
  console.log(`${SEP2}`);
  console.log(` ── Score V1 (actual) ─────────────────────────────────────`);
  console.log(` score │    n  │   WR    SL   │  delta vs base  │ % total`);
  console.log(SEP);
  for (let i = 0; i < SLOTS; i++) {
    const r = fmtRow(i - OFFSET, byV1[i], base);
    if (r) console.log(r);
  }
  console.log(`\n ── Score V2 (+ FAILURE_SWING→+1 / DESCENDING_PEAKS→-1) ─`);
  console.log(` score │    n  │   WR    SL   │  delta vs base  │ % total`);
  console.log(SEP);
  for (let i = 0; i < SLOTS; i++) {
    const r = fmtRow(i - OFFSET, byV2[i], base);
    if (r) console.log(r);
  }

  // ── Sección B: acumulados ≥X lado a lado ───────────────────────────────────
  const prodWr = wrA(baseGate3);
  console.log(`\n${SEP2}`);
  console.log(` CIMA — ACUMULADO ≥ X   prod actual: WR ${prodWr.toFixed(1)}%  n=${nA(baseGate3)}`);
  console.log(`${SEP2}`);
  console.log(` gate  │ ── Score V1 ────────────────────────── │ ── Score V2 ───────────────────────────`);
  console.log(`       │    n     WR    delta   cov             │    n     WR    delta   cov`);
  console.log(SEP);

  for (let th = 5; th >= -2; th--) {
    const cumV1 = mkAcc(); const cumV2 = mkAcc();
    for (let i = Math.max(0, th + OFFSET); i < SLOTS; i++) {
      cumV1.tp += byV1[i].tp; cumV1.sl += byV1[i].sl; cumV1.open += byV1[i].open;
      cumV2.tp += byV2[i].tp; cumV2.sl += byV2[i].sl; cumV2.open += byV2[i].open;
    }
    const fmtCum = (cum: Acc) => {
      if (nA(cum) < 10) return '   —          —      —  ';
      const wr = wrA(cum);
      const d  = wr - base;
      const mk = Math.abs(d) >= 5 ? '◄' : Math.abs(d) >= 3 ? '·' : ' ';
      const cov = (nA(cum) / nA(allCima) * 100).toFixed(0);
      return `${String(nA(cum)).padStart(6)} ${wr.toFixed(1)}%  ${(d>=0?'+':'')}${d.toFixed(1)}pp${mk}  ${cov.padStart(3)}%`;
    };
    console.log(` ≥ ${String(th).padStart(2)}  │ ${fmtCum(cumV1)}  │ ${fmtCum(cumV2)}`);
  }

  // ── Sección C: movimiento de señales ───────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` CIMA — impacto del cambio V1→V2 (gate ≥3 en ambos)`);
  console.log(`${SEP2}`);
  const mkLine = (label: string, acc: Acc) => {
    const n   = nA(acc);
    const pct = nA(allCima) ? (n / nA(allCima) * 100).toFixed(1) : '0';
    const wr  = n >= 10 ? `WR ${wrA(acc).toFixed(1)}%` : 'n insuf.';
    return ` ${label.padEnd(35)} n=${String(n).padStart(5)}  (${pct}%)  ${wr}`;
  };
  console.log(mkLine('Estables DENTRO (V1≥3 y V2≥3)',         stable_in));
  console.log(mkLine('Recuperadas (V1<3 pero V2≥3)',           movedUp));
  console.log(mkLine('Descartadas (V1≥3 pero V2<3)',           movedDown));
  console.log(mkLine('Estables FUERA (V1<3 y V2<3)',           stable_out));
  console.log('');

  // Balance neto
  const netGain = nA(movedUp) - nA(movedDown);
  console.log(` Balance neto gate ≥3: ${netGain >= 0 ? '+' : ''}${netGain} señales`);
  console.log(` Recuperadas WR: ${nA(movedUp) >= 10 ? wrA(movedUp).toFixed(1) + '%' : 'n insuf.'}`);
  console.log(` Descartadas WR: ${nA(movedDown) >= 10 ? wrA(movedDown).toFixed(1) + '%' : 'n insuf.'}`);
  console.log('');
}

main().catch(console.error);
