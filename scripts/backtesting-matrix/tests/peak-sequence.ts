/**
 * tests/peak-sequence.ts
 *
 * Análisis de secuencia de peaks: para cada señal, ¿qué viene después?
 *
 * Pregunta central: cuando CIMA entra en RSI alto (58-60), ¿viene un M1A luego
 * que hubiera sido mejor entrada? ¿Y cuando M1A entra bajo (60-65), viene
 * otro M1A más alto que hubiera ganado más?
 *
 * Para cada señal pasada por lupa gate:
 *   1. WR de entrar AHORA (resultado base)
 *   2. ¿Qué señal viene después en ≤24 barras (6h)?
 *      - Ninguna
 *      - CIMA a RSI más alto
 *      - M1A
 *   3. WR de esa señal posterior
 *   4. Comparación: ¿hubiera valido esperar?
 *
 * Output: tabla por RSI bucket mostrando WR ahora vs WR posterior
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { RawSignal }                        from '../framework/engine/signal-scanner';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM         = new Date('2024-06-01T00:00:00Z').getTime();
const TO           = Date.now();
const CTX          = 60 * 86_400_000;
const NEXT_WINDOW  = 24;  // barras 15m = 6h

// ─── Buckets RSI ─────────────────────────────────────────────────────────────

const CIMA_BUCKETS = ['48-50','50-52','52-54','54-56','56-58','58-60'] as const;
const M1A_BUCKETS  = ['60-65','65-70','70-75','75-80','>80']           as const;
type CimaBkt = typeof CIMA_BUCKETS[number];
type M1aBkt  = typeof M1A_BUCKETS[number];

function cimaBkt(rsi: number): CimaBkt | null {
  if (rsi >= 48 && rsi < 50) return '48-50';
  if (rsi >= 50 && rsi < 52) return '50-52';
  if (rsi >= 52 && rsi < 54) return '52-54';
  if (rsi >= 54 && rsi < 56) return '54-56';
  if (rsi >= 56 && rsi < 58) return '56-58';
  if (rsi >= 58 && rsi < 60) return '58-60';
  return null;
}

function m1aBkt(rsi: number): M1aBkt | null {
  if (rsi >= 60 && rsi < 65) return '60-65';
  if (rsi >= 65 && rsi < 70) return '65-70';
  if (rsi >= 70 && rsi < 75) return '70-75';
  if (rsi >= 75 && rsi < 80) return '75-80';
  if (rsi >= 80)              return '>80';
  return null;
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const n     = (b: Bucket) => b.tp + b.sl + b.lock;
const wr    = (b: Bucket) => n(b) ? ((b.tp+b.lock)/n(b)*100) : NaN;
const wrS   = (b: Bucket) => n(b) >= 10 ? `${wr(b).toFixed(1)}%` : `(${wr(b).toFixed(0)}% n=${n(b)})`;
const slR   = (b: Bucket) => n(b) ? `${(b.sl/n(b)*100).toFixed(1)}%` : '—';

// ─── Registro por signal ──────────────────────────────────────────────────────

interface SigRecord {
  mechanism: 'CIMA' | 'M1A';
  m1Rsi:     number;
  dir:        string;
  m1Idx:      number;
  result:     'TP' | 'SL' | 'LOCK';
}

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {

  // Acumuladores para CIMA: por bucket → {self, nextCima, nextM1a, nothing}
  type CimaStats = {
    self:     Bucket;             // WR de entrar en este CIMA
    nextCima: Bucket;             // WR del siguiente CIMA (si viene)
    nextM1a:  Bucket;             // WR del siguiente M1A (si viene)
    nNextCima: number;
    nNextM1a:  number;
    nNothing:  number;
    // conversión del propio resultado cuando hay siguiente
    selfIfNextM1a: Bucket;        // WR de este CIMA cuando SÍ viene M1A
    selfIfNothing: Bucket;        // WR de este CIMA cuando no viene nada
  };

  const cimaByBkt: Record<CimaBkt, CimaStats> = {} as any;
  for (const bkt of CIMA_BUCKETS) {
    cimaByBkt[bkt] = {
      self: empty(), nextCima: empty(), nextM1a: empty(),
      nNextCima: 0, nNextM1a: 0, nNothing: 0,
      selfIfNextM1a: empty(), selfIfNothing: empty(),
    };
  }

  // Para M1A: por bucket → {self, nextHigherM1a, nothing}
  type M1aStats = {
    self:          Bucket;
    nextHigherM1a: Bucket;    // M1A posterior con RSI MÁS ALTO
    selfIfNextM1a: Bucket;    // este M1A cuando sí viene otro
    selfIfNothing: Bucket;    // este M1A cuando no viene otro
    nNextM1a:      number;
    nNothing:      number;
  };

  const m1aByBkt: Record<M1aBkt, M1aStats> = {} as any;
  for (const bkt of M1A_BUCKETS) {
    m1aByBkt[bkt] = {
      self: empty(), nextHigherM1a: empty(),
      selfIfNextM1a: empty(), selfIfNothing: empty(),
      nNextM1a: 0, nNothing: 0,
    };
  }

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    // Pasar todas las señales por lupa gate
    const passed: SigRecord[] = [];
    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      let passes = false;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx+1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima?.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;
      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;
      passed.push({
        mechanism: sig.mechanism as 'CIMA'|'M1A',
        m1Rsi: sig.m1Rsi,
        dir: sig.dir,
        m1Idx: sig.m1Idx,
        result: sim.result as 'TP'|'SL'|'LOCK',
      });
    }

    // Para cada señal, buscar la siguiente en la misma dirección dentro de 6h
    for (let i = 0; i < passed.length; i++) {
      const cur = passed[i];

      // Señales posteriores del mismo símbolo/dirección dentro de NEXT_WINDOW barras
      const nexts = passed.filter((p, j) =>
        j > i &&
        p.dir === cur.dir &&
        p.m1Idx > cur.m1Idx &&
        p.m1Idx <= cur.m1Idx + NEXT_WINDOW
      );

      if (cur.mechanism === 'CIMA') {
        const bkt = cimaBkt(cur.m1Rsi);
        if (!bkt) continue;
        const st = cimaByBkt[bkt];
        add(st.self, cur.result);

        // ¿Hay CIMA posterior con RSI más alto?
        const nextC = nexts.find(p => p.mechanism === 'CIMA' && p.m1Rsi > cur.m1Rsi);
        // ¿Hay M1A posterior?
        const nextM = nexts.find(p => p.mechanism === 'M1A');

        if (nextM) {
          // Priorizar M1A sobre CIMA (M1A es más fuerte)
          st.nNextM1a++;
          add(st.nextM1a, nextM.result);
          add(st.selfIfNextM1a, cur.result);
        } else if (nextC) {
          st.nNextCima++;
          add(st.nextCima, nextC.result);
        } else {
          st.nNothing++;
          add(st.selfIfNothing, cur.result);
        }

      } else { // M1A
        const bkt = m1aBkt(cur.m1Rsi);
        if (!bkt) continue;
        const st = m1aByBkt[bkt];
        add(st.self, cur.result);

        // ¿Hay M1A posterior con RSI MÁS ALTO?
        const nextM = nexts.find(p => p.mechanism === 'M1A' && p.m1Rsi > cur.m1Rsi);
        if (nextM) {
          st.nNextM1a++;
          add(st.nextHigherM1a, nextM.result);
          add(st.selfIfNextM1a, cur.result);
        } else {
          st.nNothing++;
          add(st.selfIfNothing, cur.result);
        }
      }
    }

    process.stdout.write(`${passed.length}\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const L = '═'.repeat(100);
  const l = '─'.repeat(100);
  console.log(`\n${L}`);
  console.log('  SECUENCIA DE PEAKS: WR de entrar AHORA vs esperar el SIGUIENTE');
  console.log(`${L}\n`);

  // ── CIMA ──────────────────────────────────────────────────────────────────
  console.log('  ── CIMA POR BUCKET RSI ──\n');
  console.log('  Bkt      n_self  WR_self  │  n_M1A_sigue  WR_M1A_posterior  WR_self_si_M1A  │  n_CIMA_sigue  WR_CIMA_posterior  │  n_nada  WR_self_si_nada');
  console.log('  ' + '─'.repeat(98));

  for (const bkt of CIMA_BUCKETS) {
    const st = cimaByBkt[bkt];
    const nSelf = n(st.self);
    if (!nSelf) continue;

    const hasSig = (nSelf >= 20);
    const pctM1a  = nSelf ? `${(st.nNextM1a/nSelf*100).toFixed(0)}%` : '—';
    const pctCima = nSelf ? `${(st.nNextCima/nSelf*100).toFixed(0)}%` : '—';
    const pctNone = nSelf ? `${(st.nNothing/nSelf*100).toFixed(0)}%` : '—';

    const flag = !isNaN(wr(st.self)) && wr(st.self) < 95 ? ' ◄' : '';
    const m1aFlip = !isNaN(wr(st.nextM1a)) && wr(st.nextM1a) > wr(st.selfIfNextM1a) ? ' ↑MEJOR' : '';

    console.log(
      `  ${bkt.padEnd(8)} ${String(nSelf).padStart(6)}  ${wrS(st.self).padEnd(8)}${flag}  │` +
      `  ${String(st.nNextM1a).padStart(6)} (${pctM1a.padEnd(3)})  ${wrS(st.nextM1a).padEnd(16)}  ${wrS(st.selfIfNextM1a).padEnd(14)}${m1aFlip}  │` +
      `  ${String(st.nNextCima).padStart(6)} (${pctCima.padEnd(3)}) ${wrS(st.nextCima).padEnd(18)} │` +
      `  ${String(st.nNothing).padStart(6)} (${pctNone.padEnd(3)}) ${wrS(st.selfIfNothing)}`
    );
  }

  // ── M1A ───────────────────────────────────────────────────────────────────
  console.log(`\n  ── M1A POR BUCKET RSI ──\n`);
  console.log('  Bkt      n_self  WR_self  │  n_M1A_superior_sigue  WR_M1A_superior  WR_self_si_sigue  │  n_nada  WR_self_si_nada');
  console.log('  ' + '─'.repeat(98));

  for (const bkt of M1A_BUCKETS) {
    const st = m1aByBkt[bkt];
    const nSelf = n(st.self);
    if (!nSelf) continue;

    const pctNext = nSelf ? `${(st.nNextM1a/nSelf*100).toFixed(0)}%` : '—';
    const pctNone = nSelf ? `${(st.nNothing/nSelf*100).toFixed(0)}%` : '—';

    const flag     = !isNaN(wr(st.self)) && wr(st.self) < 93 ? ' ◄' : '';
    const flipFlag = !isNaN(wr(st.nextHigherM1a)) && wr(st.nextHigherM1a) > wr(st.selfIfNextM1a) ? ' ↑MEJOR' : '';

    console.log(
      `  ${bkt.padEnd(8)} ${String(nSelf).padStart(6)}  ${wrS(st.self).padEnd(8)}${flag}  │` +
      `  ${String(st.nNextM1a).padStart(6)} (${pctNext.padEnd(3)})           ${wrS(st.nextHigherM1a).padEnd(17)}  ${wrS(st.selfIfNextM1a).padEnd(16)}${flipFlag}  │` +
      `  ${String(st.nNothing).padStart(6)} (${pctNone.padEnd(3)}) ${wrS(st.selfIfNothing)}`
    );
  }

  // ── Resumen decisorio ─────────────────────────────────────────────────────
  console.log(`\n${l}`);
  console.log('  RESUMEN DECISORIO\n');
  console.log('  Pregunta: ¿en qué buckets conviene ESPERAR en lugar de entrar ahora?\n');
  console.log('  Criterio: "vale esperar" si:');
  console.log('    a) El siguiente peak tiene WR significativamente mayor (>1.5 pts)');
  console.log('    b) El siguiente peak llega con frecuencia razonable (>20% de los casos)');
  console.log('    c) El propio WR cuando hay siguiente es notablemente peor que cuando no hay\n');

  // CIMA buckets
  for (const bkt of CIMA_BUCKETS) {
    const st = cimaByBkt[bkt];
    if (n(st.self) < 10) continue;
    const pctM1a = st.nNextM1a / n(st.self);
    const gainM1a = !isNaN(wr(st.nextM1a)) && n(st.nextM1a) >= 10
      ? wr(st.nextM1a) - wr(st.selfIfNextM1a)
      : NaN;
    const selfWorse = !isNaN(wr(st.selfIfNextM1a)) && !isNaN(wr(st.selfIfNothing))
      ? wr(st.selfIfNothing) - wr(st.selfIfNextM1a)
      : NaN;

    let verdict = '';
    if (pctM1a > 0.20 && !isNaN(gainM1a) && gainM1a > 1.5) {
      verdict = `⚡ ESPERAR M1A tiene sentido (M1A llega ${(pctM1a*100).toFixed(0)}% veces, gana +${gainM1a.toFixed(1)}pts WR)`;
    } else if (!isNaN(selfWorse) && selfWorse > 2) {
      verdict = `⚠ CIMA ${bkt} cuando viene M1A tiende a ser peor (${selfWorse.toFixed(1)}pts diff) — señal de que el pico era prematuro`;
    } else {
      verdict = `✓ ENTRAR CIMA ahora es óptimo (no hay ventaja en esperar)`;
    }
    console.log(`  CIMA ${bkt}: ${verdict}`);
  }

  for (const bkt of M1A_BUCKETS) {
    const st = m1aByBkt[bkt];
    if (n(st.self) < 10) continue;
    const pctNext = st.nNextM1a / n(st.self);
    const gainNext = !isNaN(wr(st.nextHigherM1a)) && n(st.nextHigherM1a) >= 10
      ? wr(st.nextHigherM1a) - wr(st.selfIfNextM1a)
      : NaN;

    let verdict = '';
    if (pctNext > 0.20 && !isNaN(gainNext) && gainNext > 1.5) {
      verdict = `⚡ ESPERAR M1A superior tiene sentido (llega ${(pctNext*100).toFixed(0)}% veces, +${gainNext.toFixed(1)}pts WR)`;
    } else {
      verdict = `✓ ENTRAR M1A ahora es óptimo`;
    }
    console.log(`  M1A  ${bkt}: ${verdict}`);
  }

  console.log(`\n${L}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
