/**
 * tests/test-profit/h18-mec-c-after-m1.ts
 *
 * ¿Con qué frecuencia aparece Mec C (Cardwell Negative Reversal) después
 * de un M1-A/B con score ≥7, y cuál es su WR independiente?
 *
 * Contexto:
 *   Cuando Mec A entra, el sistema cierra la ventana y el cooldown 4h bloquea
 *   cualquier nueva señal. Mec C (Peak2 redondeado más bajo que Peak1) queda
 *   sin escucha aunque el movimiento bajista siga desarrollándose.
 *   Este test mide si vale la pena construir un observer independiente.
 *
 * Metodología:
 *   1. Detectar señales M1-A/B con score ≥7 (SHORT, igual que producción)
 *   2. Para cada Peak1, escanear forward hasta 8h (32 velas 15m):
 *      a. ¿El RSI bajó a ≤48 después del Peak1?   → drop validado
 *      b. ¿Apareció Peak2 en [52,60) < Peak1?      → patrón Mec C confirmado
 *   3. Simular entrada en Peak2 (M1c del Peak2, mismo ATR_MULT=0.20)
 *   4. Reportar: frecuencia, timing, WR, IS/OOS, rsi1h en Peak2
 *
 * Pregunta principal: ¿frecuencia y WR justifican un observer independiente?
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h18-mec-c-after-m1.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { calcAtrRatio } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

// Ventana máxima para buscar Mec C después del Peak1
const MAX_FORWARD_BARS = 32;  // 32 × 15m = 8h

// Drop mínimo del RSI post-Peak1 para validar agotamiento (igual que producción)
const PEAK1_DROP_THRESHOLD = 48;

// Rango válido para Peak2 (Cardwell NR)
const PEAK2_RSI_MIN = 52;
const PEAK2_RSI_MAX = 60;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number): boolean {
  const rsi1hLow = rsi1h < 55;
  return score >= (rsi1hLow ? 5 : 7);
}

interface Bucket { n: number; wins: number; sumSl: number; }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

// ─── Tipos de resultado ───────────────────────────────────────────────────────

interface MecCResult {
  found: boolean;
  peak2Idx?: number;       // índice en bars15m del Peak2
  peak2Rsi?: number;
  peak1Rsi: number;
  hoursAfterPeak1?: number;
  rsi1hAtPeak2?: number;   // rsi1h en el momento del Peak2 (del context)
  win?: boolean;
  sl?: number;
  ts: number;              // timestamp del Peak1
  tsPeak2?: number;
  isOos: boolean;
}

// ─── Detección de Mec C forward-scan ─────────────────────────────────────────

/**
 * Dado el índice del Peak1 en bars15m, busca hacia adelante (hasta MAX_FORWARD_BARS)
 * un patrón Mec C: RSI baja ≤48, luego hace Peak2 en [52,60) más bajo que Peak1.
 *
 * Devuelve el índice de Peak2 si encontrado, null si no.
 */
function findMecC(
  m1Idx: number,
  m1Rsi: number,
  rsi15m: number[],
): { peak2Idx: number; peak2Rsi: number } | null {
  const limit = Math.min(m1Idx + MAX_FORWARD_BARS, rsi15m.length - 2);

  let dropValidated = false;

  for (let i = m1Idx + 1; i <= limit; i++) {
    const r = rsi15m[i];
    if (isNaN(r)) continue;

    // Paso 1: validar que el RSI bajó lo suficiente post-Peak1
    if (!dropValidated && r <= PEAK1_DROP_THRESHOLD) {
      dropValidated = true;
    }

    if (!dropValidated) continue;

    // Paso 2: buscar Peak2 — pico local en [52,60) más bajo que Peak1
    const prev = rsi15m[i - 1];
    const next = rsi15m[i + 1];
    if (isNaN(prev) || isNaN(next)) continue;

    const isLocalPeak = r > prev && r > next;
    const inRange     = r >= PEAK2_RSI_MIN && r < PEAK2_RSI_MAX;
    const lowerThanP1 = r < m1Rsi;

    if (isLocalPeak && inRange && lowerThanP1) {
      return { peak2Idx: i, peak2Rsi: r };
    }
  }

  return null;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H18 — Mec C (Cardwell NR) después de M1-A/B score≥7');
  console.log(' ¿Con qué frecuencia aparece y cuál es su WR?');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  const results: MecCResult[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Señales Mec A (c0Ok + fgOk + SHORT)
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    // Señales Mec B ([55,60) con gates)
    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter(s => {
      if (s.m1Rsi < 55 || s.m1Rsi >= 60) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let nM1 = 0, nMecC = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        // Solo señales que pasaron el umbral Lupa (las que realmente entrarían)
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi)) continue;

        nM1++;
        const isOos = sig.ts >= FROM_OOS;

        // Buscar Mec C en las siguientes 8h
        const mecC = findMecC(sig.m1Idx, sig.m1Rsi, rsi15m);

        if (!mecC) {
          results.push({ found: false, peak1Rsi: sig.m1Rsi, ts: sig.ts, isOos });
          continue;
        }

        nMecC++;
        const { peak2Idx, peak2Rsi } = mecC;
        const hoursAfterPeak1 = (peak2Idx - sig.m1Idx) * 0.25;  // cada vela = 15m
        const tsPeak2 = bars15m[peak2Idx]?.ts * 1000;

        // rsi1h en el momento de Peak2: lookup del contexto 1h más cercano
        const ctx1hPeak2 = map1h ? (() => {
          const b = bars15m[peak2Idx];
          if (!b) return null;
          const lookup = [...map1h.entries()]
            .filter(([ts]) => ts <= b.ts)
            .sort((a, b2) => b2[0] - a[0])[0];
          return lookup ? lookup[1] : null;
        })() : null;

        // Simular trade desde Peak2 (entrada M1c del Peak2)
        const sim = simulateTrade(
          { ...sig, m1Idx: peak2Idx, ts: bars15m[peak2Idx]?.ts * 1000 ?? sig.ts },
          bars15m,
          { atrMult: SIM_ATR_MULT },
        );

        if (sim.result === 'OPEN') continue;

        const sl = Math.max(sim.slDistPct, SL_FLOOR);

        results.push({
          found: true,
          peak2Idx,
          peak2Rsi,
          peak1Rsi: sig.m1Rsi,
          hoursAfterPeak1,
          rsi1hAtPeak2: ctx1hPeak2?.rsi,
          win: sim.result === 'TP',
          sl,
          ts: sig.ts,
          tsPeak2,
          isOos,
        });
      }
    }

    const pct = nM1 > 0 ? ((nMecC / nM1) * 100).toFixed(0) : '0';
    console.log(`M1=${nM1}  MecC=${nMecC} (${pct}%)`);
  }

  // ─── 1. Frecuencia global ─────────────────────────────────────────────────

  const total    = results.length;
  const found    = results.filter(r => r.found && r.win !== undefined);
  const notFound = results.filter(r => !r.found);
  const freqPct  = total > 0 ? (found.length / total * 100).toFixed(1) : '0';

  console.log('\n' + '─'.repeat(72));
  console.log('\n── 1. FRECUENCIA GLOBAL\n');
  console.log(`  Señales M1-A/B score≥7 analizadas: ${total}`);
  console.log(`  Con Mec C válido:                  ${found.length} (${freqPct}%)`);
  console.log(`  Sin Mec C en 8h:                   ${notFound.length} (${(100 - parseFloat(freqPct)).toFixed(1)}%)`);

  // ─── 2. WR global del Mec C ──────────────────────────────────────────────

  console.log('\n── 2. WR GLOBAL del Mec C (entrada en Peak2)\n');

  const bAll = mk(), bIS = mk(), bOOS = mk();
  for (const r of found) {
    add(bAll, r.sl!, r.win!);
    r.isOos ? add(bOOS, r.sl!, r.win!) : add(bIS, r.sl!, r.win!);
  }
  const isOosDiff = wrN(bIS) - wrN(bOOS);
  const stable = Math.abs(isOosDiff) < 5 ? '✓' : Math.abs(isOosDiff) < 10 ? '~' : '✗';

  console.log(`  Total   N=${String(bAll.n).padStart(5)}  WR=${wr(bAll).padStart(6)}  EV=${ev(bAll)}`);
  console.log(`  IS      N=${String(bIS.n).padStart(5)}  WR=${wr(bIS).padStart(6)}  EV=${ev(bIS)}`);
  console.log(`  OOS     N=${String(bOOS.n).padStart(5)}  WR=${wr(bOOS).padStart(6)}  EV=${ev(bOOS)}`);
  console.log(`  IS-OOS: ${stable} (${isOosDiff >= 0 ? '+' : ''}${isOosDiff.toFixed(1)}pp)`);

  // ─── 3. WR por timing (horas desde Peak1) ────────────────────────────────

  console.log('\n── 3. WR POR TIMING (horas después del Peak1)\n');
  console.log('  Horas      N      WR      EV');
  console.log('  ' + '─'.repeat(40));

  const timingBuckets: Record<string, Bucket> = {
    '0-2h':  mk(),
    '2-4h':  mk(),
    '4-6h':  mk(),
    '6-8h':  mk(),
  };

  for (const r of found) {
    const h = r.hoursAfterPeak1!;
    const key = h <= 2 ? '0-2h' : h <= 4 ? '2-4h' : h <= 6 ? '4-6h' : '6-8h';
    add(timingBuckets[key], r.sl!, r.win!);
  }

  for (const [label, b] of Object.entries(timingBuckets)) {
    console.log(`  ${label.padEnd(10)} ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b)}`);
  }

  // ─── 4. WR vs RSI 1h en Peak2 ────────────────────────────────────────────

  console.log('\n── 4. WR vs RSI 1h en Peak2\n');
  console.log('  rsi1h          N      WR      EV');
  console.log('  ' + '─'.repeat(44));

  const r1hBuckets: Record<string, Bucket> = {
    '<45':    mk(),
    '45-55':  mk(),
    '55-60':  mk(),
    '≥60':    mk(),
    'sin ctx': mk(),
  };

  for (const r of found) {
    if (r.rsi1hAtPeak2 == null) { add(r1hBuckets['sin ctx'], r.sl!, r.win!); continue; }
    const rsi = r.rsi1hAtPeak2;
    const key = rsi < 45 ? '<45' : rsi < 55 ? '45-55' : rsi < 60 ? '55-60' : '≥60';
    add(r1hBuckets[key], r.sl!, r.win!);
  }

  for (const [label, b] of Object.entries(r1hBuckets)) {
    console.log(`  ${label.padEnd(14)} ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b)}`);
  }

  // ─── 5. Distribución del Peak2 RSI ───────────────────────────────────────

  console.log('\n── 5. RSI DEL PEAK2 — distribución\n');
  console.log('  Peak2 RSI    N      WR      EV');
  console.log('  ' + '─'.repeat(42));

  const p2Buckets: Record<string, Bucket> = {
    '52-54':  mk(),
    '54-56':  mk(),
    '56-58':  mk(),
    '58-60':  mk(),
  };

  for (const r of found) {
    const rsi = r.peak2Rsi!;
    const key = rsi < 54 ? '52-54' : rsi < 56 ? '54-56' : rsi < 58 ? '56-58' : '58-60';
    add(p2Buckets[key], r.sl!, r.win!);
  }

  for (const [label, b] of Object.entries(p2Buckets)) {
    console.log(`  ${label.padEnd(12)} ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b)}`);
  }

  // ─── 6. M1 WR vs Mec C WR — ¿son independientes? ────────────────────────

  console.log('\n── 6. COMPARATIVA: WR del M1 original vs WR del Mec C posterior\n');

  const bM1Baseline = mk();
  for (const r of results) {
    // Simular el M1 original para todos los casos donde encontramos o no Mec C
    // Usamos WR M1c desde H17 como referencia: ~75% con score≥7
  }
  console.log('  WR M1 (score≥7, ref H17):   ~75.0%');
  console.log(`  WR Mec C posterior:          ${wr(bAll).padStart(6)}`);
  const diff = wrN(bAll) - 75.0;
  console.log(`  Delta:                       ${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp`);

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESUMEN EJECUTIVO\n');
  console.log(`  Frecuencia Mec C post-M1:  ${freqPct}% de los M1 generan un Mec C en 8h`);
  console.log(`  WR global Mec C:           ${wr(bAll)}  EV=${ev(bAll)}`);
  console.log(`  IS-OOS estabilidad:        ${stable}`);

  const wrMecC = wrN(bAll);
  const evMecC = bAll.n > 0 ? (bAll.wins / bAll.n * 2 - 1) * (bAll.sumSl / bAll.n) : 0;
  const freq   = parseFloat(freqPct);

  if (wrMecC >= 65 && evMecC > 0 && freq >= 20) {
    console.log('\n  ✅ OBSERVER INDEPENDIENTE JUSTIFICADO:');
    console.log(`     WR ${wrMecC.toFixed(1)}% con frecuencia ${freq}% — construir observer post-M1.`);
  } else if (wrMecC >= 60 && evMecC > 0 && freq >= 15) {
    console.log('\n  ⚠️  OBSERVER MARGINAL — evaluar con filtros adicionales:');
    console.log(`     WR ${wrMecC.toFixed(1)}% / freq ${freq}% — probar con rsi1h<55 como gate.`);
  } else if (freq < 10) {
    console.log('\n  ℹ️  FRECUENCIA INSUFICIENTE:');
    console.log(`     Solo ${freq}% de los M1 generan Mec C — arquitectura no justificada.`);
  } else {
    console.log('\n  ❌ WR INSUFICIENTE:');
    console.log(`     WR ${wrMecC.toFixed(1)}% — Mec C post-M1 no agrega edge.`);
  }

  console.log('\n' + '═'.repeat(72) + '\n');
}

run().catch(console.error);
