/**
 * h58-cima-v2-vs-v1.ts
 *
 * Backtest robusto CIMA v1 vs v2 — SIN look-ahead bias.
 *
 * Información disponible en tiempo real al detectar el pico:
 *   - rsi[peak]   = prevRsi  (pico confirmado como máximo local)
 *   - rsi[peak+1] = currentRsi (primera vela post-pico, YA CERRÓ → drop1 válido)
 *   - rsi[peak-N] = historia → ascentSlope3 válido
 *
 * V2 gate (OR):
 *   A: drop1 ≥ 5pp          (primera caída fuerte — más exigente que el actual ≥3pp)
 *   B: ascentSlope3 ≥ 1.5   (subió rápido → pico nítido → proxy de caída rápida)
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h58-cima-v2-vs-v1.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { evaluateLupaCima, evaluateLupaCimaV2 } from '../../framework/model/lupa-cima';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

interface Trade {
  sym:    string;
  ts:     number;
  isOos:  boolean;
  win:    boolean;
  // V1
  v1Fires:    boolean;
  v1Score:    number;
  v1CapRatio: number;
  // V2
  v2Fires:    boolean;
  v2Score:    number;
  v2CapRatio: number;
  v2GateA:    boolean;
  v2GateB:    boolean;
  // features crudos
  drop1:        number;
  ascentSlope3: number;
  rsi1h:        number;
  rsiPeak:      number;
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16 * 3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms;
  let best: Rsi1hExtreme | null = null;
  for (const e of ex) {
    if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wr(arr: Trade[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}
function fmt(n: number): string {
  return isNaN(n) ? '  N/A ' : n.toFixed(1) + '%';
}
function fmtN(n: number, w = 5): string { return String(n).padStart(w); }
function stab(is_: Trade[], oos: Trade[]): string {
  const d = Math.abs(wr(is_) - wr(oos));
  return d < 3 ? '✓✓' : d < 6 ? '✓ ' : '⚠ ';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,           TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,           TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const out: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;

      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;

      // Datos disponibles en tiempo real:
      // peak = rsi[i] en el scanner (scanner detecta peak en i, con i+1 ya cerrado para confirmar)
      // → drop1 = rsi[i] - rsi[i+1]: VÁLIDO (i+1 ya cerró cuando se confirma el pico)
      // → ascentSlope3 = (rsi[i] - rsi[i-3]) / 3: VÁLIDO (historia)
      if (i < 3 || i + 1 >= rsi15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      const rsiMinus3 = rsi15m[i - 3];
      if (isNaN(rsiNext) || isNaN(rsiMinus3)) continue;

      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
      // ascentSlope3: cuánto subió el RSI en las 3 velas previas al pico
      // SHORT: pico es máximo, queremos subida → rsi[peak] - rsi[peak-3]
      // LONG:  pico es mínimo, queremos bajada → rsi[peak-3] - rsi[peak]
      const ascentSlope3 = dir === 'SHORT'
        ? (m1Rsi - rsiMinus3) / 3
        : (rsiMinus3 - m1Rsi) / 3;

      // Gate B slope RSI 1h (producción — mismo en v1 y v2)
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      const prev1h = dir === 'SHORT'
        ? findPrev1h(peaks1h, signal.ts)
        : findPrev1h(troughs1h, signal.ts);

      const bar = bars15m[i];
      const range = bar.h - bar.l;
      const upperWick = bar.h - Math.max(bar.o, bar.c);
      const wickRatio = range > 0 ? upperWick / range : undefined;

      // ── V1
      const v1 = evaluateLupaCima({
        rsiPeak:         m1Rsi,
        direction:       dir,
        prev1hExtreme:   prev1h,
        rsi1h:           signal.ctx1h.rsi,
        wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });

      // ── V2 (sin look-ahead)
      const v2 = evaluateLupaCimaV2({
        rsiPeak:      m1Rsi,
        direction:    dir,
        rsi1h:        signal.ctx1h.rsi,
        drop1,
        ascentSlope3,
      });

      if (!v1.enterOnCima && !v2.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      out.push({
        sym, ts: signal.ts,
        isOos:   signal.ts >= FROM_OOS,
        win:     sim.result === 'TP',
        v1Fires: v1.enterOnCima, v1Score: v1.score, v1CapRatio: v1.capitalRatio,
        v2Fires: v2.enterOnCima, v2Score: v2.score, v2CapRatio: v2.capitalRatio,
        v2GateA: v2.breakdown.gateA,
        v2GateB: v2.breakdown.gateB,
        drop1, ascentSlope3,
        rsi1h:   signal.ctx1h.rsi,
        rsiPeak: m1Rsi,
      });
    }
    return out;
  } catch { return []; }
}

async function main() {
  console.log('h58 — CIMA v2 vs v1 — sin look-ahead bias\n');
  console.log(`Procesando ${SYMBOLS.length} símbolos...`);

  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }
  console.log('\n');

  const v1all = all.filter(t => t.v1Fires);
  const v2all = all.filter(t => t.v2Fires);
  const v1is  = v1all.filter(t => !t.isOos);
  const v1oos = v1all.filter(t => t.isOos);
  const v2is  = v2all.filter(t => !t.isOos);
  const v2oos = v2all.filter(t => t.isOos);

  // ── GLOBAL ──────────────────────────────────────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('GLOBAL — IS / OOS / Estabilidad');
  console.log('═══════════════════════════════════════════════════════════════');
  const v1oosWr = wr(v1oos), v2oosWr = wr(v2oos);
  const delta   = v2oosWr - v1oosWr;
  const vetoPct = ((v1oos.length - v2oos.length) / v1oos.length * 100).toFixed(1);
  console.log(`  Versión   IS_N     IS_WR    OOS_N    OOS_WR   Stab`);
  console.log(`  V1 (act) ${fmtN(v1is.length,6)}  ${fmt(wr(v1is))}   ${fmtN(v1oos.length,6)}  ${fmt(v1oosWr)}   ${stab(v1is,v1oos)}`);
  console.log(`  V2 (new) ${fmtN(v2is.length,6)}  ${fmt(wr(v2is))}   ${fmtN(v2oos.length,6)}  ${fmt(v2oosWr)}   ${stab(v2is,v2oos)}`);
  console.log(`\n  Δ WR OOS:       ${(delta>=0?'+':'')+delta.toFixed(1)}pp`);
  console.log(`  Volumen OOS:    ${v1oos.length} → ${v2oos.length}  (${vetoPct.startsWith('-')?'':'-'}${Math.abs(parseFloat(vetoPct)).toFixed(1)}% cambio)`);

  // ── GATES breakdown ─────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('GATES V2 — breakdown (OOS, solo candidatos CIMA con v1 activo)');
  console.log('═══════════════════════════════════════════════════════════════');
  const v1oosSet = v1oos;
  const gA_only  = v1oosSet.filter(t => t.v2GateA && !t.v2GateB);
  const gB_only  = v1oosSet.filter(t => !t.v2GateA && t.v2GateB);
  const gBoth    = v1oosSet.filter(t => t.v2GateA && t.v2GateB);
  const gNone    = v1oosSet.filter(t => !t.v2GateA && !t.v2GateB);
  console.log(`  Gate A only (drop1≥5, ascent<1.5)  N=${fmtN(gA_only.length)}  WR=${fmt(wr(gA_only))}`);
  console.log(`  Gate B only (ascent≥1.5, drop1<5)  N=${fmtN(gB_only.length)}  WR=${fmt(wr(gB_only))}`);
  console.log(`  Ambos gates                         N=${fmtN(gBoth.length)}  WR=${fmt(wr(gBoth))}`);
  console.log(`  Ningún gate (vetados por v2)        N=${fmtN(gNone.length)}  WR=${fmt(wr(gNone))}  ← eliminados`);

  // ── Gate A aislado (distintos umbrales de drop1) ─────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('GATE A — drop1 umbrales (OOS, sobre universo v1)');
  console.log('═══════════════════════════════════════════════════════════════');
  for (const thr of [3, 4, 5, 6, 7, 8] as const) {
    const passed = v1oosSet.filter(t => t.drop1 >= thr);
    const vetoed = v1oosSet.filter(t => t.drop1 < thr);
    console.log(`  drop1 ≥ ${thr}pp  passed N=${fmtN(passed.length)} WR=${fmt(wr(passed))}  |  vetoed N=${fmtN(vetoed.length)} WR=${fmt(wr(vetoed))}`);
  }

  // ── Gate B aislado (distintos umbrales de ascentSlope3) ─────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('GATE B — ascentSlope3 umbrales (OOS, sobre universo v1)');
  console.log('═══════════════════════════════════════════════════════════════');
  for (const thr of [0.5, 1.0, 1.5, 2.0, 2.5] as const) {
    const passed = v1oosSet.filter(t => t.ascentSlope3 >= thr);
    const vetoed = v1oosSet.filter(t => t.ascentSlope3 < thr);
    console.log(`  ascent ≥ ${thr.toFixed(1)}  passed N=${fmtN(passed.length)} WR=${fmt(wr(passed))}  |  vetoed N=${fmtN(vetoed.length)} WR=${fmt(wr(vetoed))}`);
  }

  // ── Score V2 distribution ────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('V2 — Score distribution (OOS)');
  console.log('═══════════════════════════════════════════════════════════════');
  for (let s = 0; s <= 4; s++) {
    const sub = v2oos.filter(t => t.v2Score === s);
    console.log(`  score=${s}  N=${fmtN(sub.length)}  WR=${fmt(wr(sub))}  capRatio=${sub[0]?.v2CapRatio ?? '-'}`);
  }

  // ── Tabla por símbolo ────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('POR SÍMBOLO (OOS)');
  console.log('Símbolo     V1_N  V1_WR     V2_N  V2_WR    Δpp    veto%  Stab');
  console.log('═══════════════════════════════════════════════════════════════');
  let better = 0, worse = 0;
  const syms = [...new Set(all.map(t => t.sym))].sort();
  for (const sym of syms) {
    const sv1 = v1oos.filter(t => t.sym === sym);
    const sv2 = v2oos.filter(t => t.sym === sym);
    if (sv1.length < 5) continue;
    const w1   = wr(sv1), w2 = wr(sv2);
    const d    = w2 - w1;
    const veto = ((sv1.length - sv2.length) / sv1.length * 100).toFixed(0);
    const sv2is = v2is.filter(t => t.sym === sym);
    const sv2oos2 = sv2;
    const stabSym = stab(sv2is, sv2oos2);
    if (d > 0.5) better++; else if (d < -0.5) worse++;
    console.log(
      `  ${sym.replace('USDT','').padEnd(10)} ` +
      `${fmtN(sv1.length)}  ${fmt(w1).padStart(7)}  ` +
      `${fmtN(sv2.length)}  ${fmt(w2).padStart(7)}  ` +
      `${(d>=0?'+':'')+d.toFixed(1)}pp  ${veto.padStart(3)}%   ${stabSym}  ${d>1?'↑':d<-1?'↓':'='}`
    );
  }
  console.log(`\n  Símbolos mejoran: ${better} | empeoran: ${worse}`);

  // ── Resumen ejecutivo ────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('RESUMEN EJECUTIVO');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`  V1: N=${v1oos.length}  IS=${fmt(wr(v1is))}  OOS=${fmt(v1oosWr)}  Stab=${stab(v1is,v1oos)}`);
  console.log(`  V2: N=${v2oos.length}  IS=${fmt(wr(v2is))}  OOS=${fmt(v2oosWr)}  Stab=${stab(v2is,v2oos)}`);
  console.log(`\n  WR gain:      ${(delta>=0?'+':'')+delta.toFixed(1)}pp OOS`);
  console.log(`  Robustez:     ${better}/49 símbolos mejoran, ${worse} empeoran`);
  console.log(`\n  Spec V2 (sin look-ahead):`);
  console.log(`    drop1    = rsi[peak] - rsi[peak+1]  (1 vela post-pico, ya cerró)`);
  console.log(`    ascent3  = (rsi[peak] - rsi[peak-3]) / 3  (historia, sin futuro)`);
  console.log(`    Gate:    drop1 ≥ 5pp  OR  ascent3 ≥ 1.5 pp/vela`);
  console.log(`    Score:   rsi1hScore(0-3) + drop1Score(0-1)`);
  console.log(`    Capital: score≥3→1.0 | score=2→0.75 | score≤1→0.50`);
}

main().catch(console.error);
