/**
 * h53-combined-gate.ts
 *
 * Gate combinado: veto M1A SHORT si (ΔCI_15m > +6) OR (ER_1h_signed > +0.618)
 *
 * DEDUCCIÓN (basada en h48–h52):
 *   Causa 1 — Ruido entrando en 15m (ΔCI_15m): el mercado pierde estructura en el
 *   momento exacto de la entrada. El failure swing detecta bien el pico pero el
 *   precio no cae de forma limpia. → ΔCI_15m > +6
 *
 *   Causa 2 — Momentum 1h demasiado fuerte (ER_1h > +0.618): la 1h venía en uptrend
 *   con alta eficiencia. El SHORT entra contra un movimiento 1h que no agotó energía.
 *   → ER_1h_signed > +0.618
 *
 *   Son ortogonales: puedo tener mercado 15m choppy con 1h lateral (caso 1 sin 2)
 *   o 1h en fuerte uptrend con 15m ordenado (caso 2 sin 1). El OR captura ambos.
 *
 *   CIMA no necesita el gate: Gate B + ctx1h ya evitan el caso 2 estructuralmente.
 *   M1A es más permisivo — solo RSI≥60 + drop≥3pp.
 *
 * TABLAS:
 *   [1] Gate individual vs combinado — impacto OOS
 *   [2] Cuadrante 2×2: ΔCI_15m × ER_1h para M1A SHORT — ver solapamiento
 *   [3] Simulación final por mecanismo
 *   [4] Veredicto con umbral de implementación
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h53-combined-gate.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';
import { buildMarketMood, DEFAULT_MOOD_CONFIG } from '../../framework/model/market-mood';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS  = new Date('2025-06-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const ATR_MULT  = 0.20;
const SLOT_1H   = 3_600_000;
const ER_PERIOD = 10;

// ─── ER signed ────────────────────────────────────────────────────────────────

function calcERSigned(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(0);
  for (let i = period; i < closes.length; i++) {
    const netMove = closes[i] - closes[i - period];
    let totalPath = 0;
    for (let j = i - period + 1; j <= i; j++) {
      totalPath += Math.abs(closes[j] - closes[j - 1]);
    }
    out[i] = totalPath > 0 ? Math.max(-1, Math.min(1, netMove / totalPath)) : 0;
  }
  return out;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Mechanism = 'M1A' | 'CIMA';

interface Trade {
  ts:          number;
  dir:         'SHORT' | 'LONG';
  isOos:       boolean;
  win:         boolean;
  mechanism:   Mechanism;
  ciDelta15m:  number;
  er1hSigned:  number;
  // gate flags
  vetoCI:      boolean;  // ΔCI_15m > +6
  vetoER:      boolean;  // ER_1h_signed > +0.618 (solo aplica a M1A SHORT)
  vetoCombined:boolean;  // vetoCI OR vetoER (solo M1A SHORT)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], ts: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = ts - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < ts && e.ts >= cutoff && (!best || e.ts > best.ts)) best = e;
  }
  return best;
}

function wrOf(arr: Trade[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : NaN;
}

function ic(w: number, n: number): string {
  if (isNaN(w) || n < 10) return ' — ';
  return w >= 88 ? '✅' : w >= 82 ? '⚠️' : '❌';
}

function cell(arr: Trade[], pad = 22): string {
  const w = wrOf(arr), n = arr.length;
  if (n < 10) return '      —'.padEnd(pad);
  return `${ic(w, n)} ${w.toFixed(1)}% N=${n}`.padEnd(pad);
}

function lookup1hIdx(signalTs: number, bars1h: any[]): number {
  const slot = Math.floor(signalTs / SLOT_1H) * SLOT_1H;
  for (let j = bars1h.length - 1; j >= 0; j--) {
    if (bars1h[j].ts <= slot) return j;
  }
  return -1;
}

// ─── Procesar símbolo ─────────────────────────────────────────────────────────

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    if (bars15m.length < 500) return [];

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const rsi15m     = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr   = calcWilderRsi(bars1h.map(b => b.c));
    const er1hArr    = calcERSigned(bars1h.map(b => b.c), ER_PERIOD);
    const mood15m    = buildMarketMood(bars15m, DEFAULT_MOOD_CONFIG);

    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const allSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    const trades: Trade[] = [];

    for (const signal of allSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 1 >= bars15m.length) continue;

      const isM1A  = m1Rsi >= 60;
      const isCima = m1Rsi >= 48 && m1Rsi < 62;
      if (!isM1A && !isCima) continue;
      const mechanism: Mechanism = isM1A ? 'M1A' : 'CIMA';

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      const prev1h = dir === 'SHORT'
        ? findPeak(peaks1h, signal.ts) : findPeak(troughs1h, signal.ts);

      if (mechanism === 'CIMA') {
        const result = detectCima(
          signal, drop, prev1h, undefined,
          signal.ctx4h.macdHistSlope, signal.ctx1h.macdHistSlope,
        );
        if (!result?.fires) continue;
      } else {
        if (drop < 3) continue;
        if (!prev1h || prev1h.rsi < 60) continue;
      }

      // Gate B
      const slotMs = 4 * 3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow  === -1 && bars1h[j].ts <= signal.ts)            idxNow  = j;
        if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs)  { idxPrev = j; break; }
      }
      const slope = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope >= 0 : slope <= 0) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const ciDelta15m = mood15m[i].ciDelta;
      const idx1h      = lookup1hIdx(signal.ts, bars1h);
      const er1h       = idx1h >= 0 ? er1hArr[idx1h] : 0;

      // Gate flags — el veto ER solo aplica a M1A SHORT (CIMA no lo necesita estructuralmente)
      const vetoCI       = ciDelta15m > 6;
      const vetoER       = mechanism === 'M1A' && dir === 'SHORT' && er1h > 0.618;
      const vetoCombined = vetoCI || vetoER;

      trades.push({
        ts: signal.ts, dir: dir as 'SHORT' | 'LONG',
        isOos: signal.ts >= FROM_OOS, win: sim.result === 'TP',
        mechanism, ciDelta15m, er1hSigned: er1h,
        vetoCI, vetoER, vetoCombined,
      });
    }
    return trades;
  } catch {
    return [];
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(80));
  console.log(' H53 — Gate Combinado: ΔCI_15m > +6 OR ER_1h > +0.618 (M1A SHORT)');
  console.log(` Símbolos: ${SYMBOLS.length} | IS: 2024-06→2025-06 | OOS: 2025-06→hoy`);
  console.log('═'.repeat(80) + '\n');

  const all: Trade[] = [];
  let ok = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)}`);
    const t = await processSym(sym);
    if (!t.length) { console.log('sin datos'); continue; }
    all.push(...t);
    ok++;
    const oos = t.filter(x => x.isOos);
    console.log(`OOS: M1A=${oos.filter(x=>x.mechanism==='M1A').length} CIMA=${oos.filter(x=>x.mechanism==='CIMA').length}`);
  }

  const oos  = all.filter(t => t.isOos);
  const m1a  = oos.filter(t => t.mechanism === 'M1A');
  const cima = oos.filter(t => t.mechanism === 'CIMA');
  const m1aShort = m1a.filter(t => t.dir === 'SHORT');

  console.log('\n' + '═'.repeat(80));
  console.log(` Símbolos: ${ok}/${SYMBOLS.length} | OOS: ${oos.length}`);
  console.log(` M1A: ${m1a.length} WR%=${wrOf(m1a).toFixed(1)}%  |  CIMA: ${cima.length} WR%=${wrOf(cima).toFixed(1)}%`);
  console.log(` M1A SHORT (objetivo del gate): ${m1aShort.length} WR%=${wrOf(m1aShort).toFixed(1)}%`);

  // ── [1] Gates individuales vs combinado ───────────────────────────────────

  const W = 80;
  console.log('\n' + '═'.repeat(W));
  console.log(' [1] IMPACTO de cada gate sobre M1A SHORT (OOS)');
  console.log('─'.repeat(W));

  const showGate = (label: string, passing: Trade[], vetoed: Trade[]) => {
    const base = wrOf(m1aShort);
    const wPass = wrOf(passing), wVet = wrOf(vetoed);
    const mejora = wPass - base;
    console.log(` ${label}`);
    console.log(`   Sin gate:   WR%=${base.toFixed(1)}%  N=${m1aShort.length}`);
    console.log(`   Con gate:   WR%=${wPass.toFixed(1)}%  N=${passing.length}  (mejora: ${mejora>=0?'+':''}${mejora.toFixed(1)}pp)`);
    console.log(`   Vetados:    ${vetoed.length} (${(vetoed.length/m1aShort.length*100).toFixed(1)}%)  WR%_vetados=${wVet.toFixed(1)}%`);
  };

  showGate(
    'GATE A — ΔCI_15m > +6 (ruido entrando en 15m)',
    m1aShort.filter(t => !t.vetoCI),
    m1aShort.filter(t => t.vetoCI),
  );
  console.log('');
  showGate(
    'GATE B_ER — ER_1h > +0.618 (momentum 1h demasiado fuerte)',
    m1aShort.filter(t => !t.vetoER),
    m1aShort.filter(t => t.vetoER),
  );
  console.log('');
  showGate(
    'GATE COMBINADO — ΔCI_15m > +6 OR ER_1h > +0.618',
    m1aShort.filter(t => !t.vetoCombined),
    m1aShort.filter(t => t.vetoCombined),
  );

  // ── [2] Cuadrante 2×2: solapamiento entre los dos gates ──────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' [2] SOLAPAMIENTO — ΔCI_15m × ER_1h en M1A SHORT (OOS)');
  console.log('─'.repeat(W));
  console.log(` ${''.padEnd(28)}  ${'ER_1h ≤ 0.618'.padEnd(22)}  ${'ER_1h > 0.618'.padEnd(22)}`);
  console.log('─'.repeat(W));

  const quadrant = (ciCond: boolean, erCond: boolean) =>
    m1aShort.filter(t => (t.ciDelta15m > 6) === ciCond && (t.er1hSigned > 0.618) === erCond);

  for (const [label, ciCond] of [['ΔCI_15m > +6  (NOISY)', true], ['ΔCI_15m ≤ +6  (OK)', false]] as [string, boolean][]) {
    const a = quadrant(ciCond, false);
    const b = quadrant(ciCond, true);
    console.log(` ${label.padEnd(28)}  ${cell(a)}  ${cell(b)}`);
  }

  // ── [3] Simulación final — todos los mecanismos ───────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' [3] SIMULACIÓN FINAL — gate combinado aplicado al total OOS');
  console.log('─'.repeat(W));

  // Gate combinado solo veta M1A SHORT — CIMA y M1A LONG pasan siempre
  const finalPassing = oos.filter(t => !(t.mechanism === 'M1A' && t.dir === 'SHORT' && t.vetoCombined));
  const finalVetoed  = oos.filter(t =>   t.mechanism === 'M1A' && t.dir === 'SHORT' && t.vetoCombined);

  console.log(` Universo OOS total:   ${oos.length} trades  WR%=${wrOf(oos).toFixed(1)}%`);
  console.log(` M1A SHORT vetados:    ${finalVetoed.length} (${(finalVetoed.length/oos.length*100).toFixed(1)}% del total)  WR%_vet=${wrOf(finalVetoed).toFixed(1)}%`);
  console.log(` Resultado con gate:   ${finalPassing.length} trades  WR%=${wrOf(finalPassing).toFixed(1)}%`);
  console.log(` Mejora global:        ${(wrOf(finalPassing)-wrOf(oos))>=0?'+':''}${(wrOf(finalPassing)-wrOf(oos)).toFixed(1)}pp`);
  console.log('');

  // Por mecanismo
  const m1aPass  = finalPassing.filter(t => t.mechanism === 'M1A');
  const cimaPass = finalPassing.filter(t => t.mechanism === 'CIMA');
  console.log(` M1A con gate:   ${m1aPass.length} WR%=${wrOf(m1aPass).toFixed(1)}%  (antes: ${m1a.length} WR%=${wrOf(m1a).toFixed(1)}%)`);
  console.log(` CIMA sin gate:  ${cimaPass.length} WR%=${wrOf(cimaPass).toFixed(1)}%  (sin cambio)`);

  // ── [4] Distribución de pérdidas antes y después ──────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' [4] CONCENTRACIÓN DE PÉRDIDAS — antes y después del gate');
  console.log('─'.repeat(W));
  const losses     = oos.filter(t => !t.win);
  const lossesPost = finalPassing.filter(t => !t.win);
  console.log(` Pérdidas antes: ${losses.length} / ${oos.length} (${(losses.length/oos.length*100).toFixed(1)}%)`);
  console.log(` Pérdidas después: ${lossesPost.length} / ${finalPassing.length} (${(lossesPost.length/finalPassing.length*100).toFixed(1)}%)`);
  console.log(` Pérdidas eliminadas: ${losses.length - lossesPost.length} (${((losses.length-lossesPost.length)/losses.length*100).toFixed(1)}% del total de pérdidas)`);

  // ── [5] Veredicto ─────────────────────────────────────────────────────────

  const mejora    = wrOf(finalPassing) - wrOf(oos);
  const mejoraM1A = wrOf(m1aPass)      - wrOf(m1a);
  const pctVet    = finalVetoed.length / oos.length * 100;
  const wrVet     = wrOf(finalVetoed);

  console.log('\n' + '═'.repeat(W));
  console.log(' VEREDICTO');
  console.log('═'.repeat(W));
  console.log(` Mejora global:   ${mejora>=0?'+':''}${mejora.toFixed(1)}pp`);
  console.log(` Mejora M1A:      ${mejoraM1A>=0?'+':''}${mejoraM1A.toFixed(1)}pp`);
  console.log(` Vetando:         ${pctVet.toFixed(1)}% de trades globales`);
  console.log(` WR% vetados:     ${wrVet.toFixed(1)}% (confirma que son trades malos)`);

  const implementar = mejora >= 1.5 && wrVet < 85 && pctVet < 25;
  const revisar     = mejora >= 0.8 && wrVet < 87;

  if (implementar) {
    console.log('\n ✅ Gate combinado APROBADO para implementación.');
    console.log(`    Mejora ≥1.5pp, veta <25% de trades, WR% vetados <85%.`);
    console.log('    → Implementar en motor: M1A SHORT + (ΔCI_15m>+6 OR ER_1h>+0.618) = SKIP');
    console.log('    → CIMA: sin cambio (gate innecesario — estructuralmente alineado)');
  } else if (revisar) {
    console.log('\n ⚠️  Gate discrimina pero mejora marginal. Revisar:');
    console.log('    - ¿Son los trades vetados verdaderamente malos? (ver WR% vetados)');
    console.log('    - ¿Hay pérdida de oportunidades buenas? (ver N passing)');
    console.log('    → Implementar en LOG_ONLY primero para validar en producción');
  } else {
    console.log('\n ❌ Gate no justifica implementación. Mejora insuficiente.');
    console.log('    → Revisar hipótesis o explorar otras variables.');
  }

  console.log('\n' + '═'.repeat(W));
  console.log(' FIN H53');
  console.log('═'.repeat(W));
}

main().catch(console.error);
