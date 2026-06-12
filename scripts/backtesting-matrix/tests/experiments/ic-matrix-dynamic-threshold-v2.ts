/**
 * tests/ic-matrix-dynamic-threshold-v2.ts
 *
 * Segunda iteración del test de umbral dinámico con dos mejoras:
 *
 * 1. UNIVERSO AMPLIADO: 25 símbolos incluyendo BTC, ETH, más alts
 *    → más N para Nueva B SHORT (que quedó con N=76 en v1, insuficiente)
 *
 * 2. CO-CONDICIÓN RSI 4h: en lugar de solo barsSince4h,
 *    exigir también rsi4h < 55 (SHORT) / rsi4h > 45 (LONG)
 *    → captura "range shift" de Cardwell, no solo duración de tendencia
 *
 * Hipótesis refinada:
 *   El M1 en RSI 54-59 es válido cuando:
 *     a) barsSince4h ≥ 4  (tendencia establecida)
 *     b) rsi4h < 55       (régimen 4h también en rango bajo)
 *   Si ambas condiciones mejoran WR vs solo barsSince → co-condición vale la pena
 *
 * Buckets:
 *   Baseline         → RSI ≥60, score≥4 (producción)
 *   Nueva A_solo     → RSI 54-59, barsSince≥4  (sin co-condición rsi4h)
 *   Nueva A_combo    → RSI 54-59, barsSince≥4 AND rsi4h<55  (con co-condición)
 *   Nueva A_ruido    → RSI 54-59, barsSince≥4 AND rsi4h≥55  (control negativo)
 *   Nueva B_combo    → RSI 52-53, barsSince≥6 AND rsi4h<55  (abrazo refinado)
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

// ─── Universo ampliado ────────────────────────────────────────────────────────

const SYMBOLS = [
  // Originales
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  // Ampliados — mayor liquidez y más historia
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface Bucket { n: number; wins: number }
interface DirBuckets { short: Bucket; long: Bucket }

function mkBuckets(): DirBuckets {
  return { short: { n: 0, wins: 0 }, long: { n: 0, wins: 0 } };
}

function add(b: DirBuckets, dir: 'SHORT' | 'LONG', result: 'TP' | 'SL'): void {
  const side = dir === 'SHORT' ? b.short : b.long;
  side.n++;
  if (result === 'TP') side.wins++;
}

function fmt(b: Bucket, label = ''): string {
  if (b.n === 0) return `     0      —         —     ${label}`;
  const wr  = (b.wins / b.n * 100).toFixed(1) + '%';
  const pnl = (b.wins * 1.5 - (b.n - b.wins)) * 5;
  const ci  = (1.96 * Math.sqrt((b.wins / b.n) * (1 - b.wins / b.n) / b.n) * 100).toFixed(1);
  return `${String(b.n).padStart(5)}  ${wr.padStart(5)} ±${ci.padStart(4)}%  ${(pnl >= 0 ? '+' : '') + pnl.toFixed(0).padStart(6)}  ${label}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const baseline    = mkBuckets();  // producción actual
  const newA_solo   = mkBuckets();  // 54-59, barsSince≥4  (sin rsi4h filter)
  const newA_combo  = mkBuckets();  // 54-59, barsSince≥4 AND rsi4h<55
  const newA_ruido  = mkBuckets();  // 54-59, barsSince≥4 AND rsi4h≥55 (control negativo)
  const newB_combo  = mkBuckets();  // 52-53, barsSince≥6 AND rsi4h<55 (abrazo refinado)

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS,
      to:   TO_OOS,
      thresholdShort: 52,
      thresholdLong:  48,
    });

    let nSig = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(
        sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs,
      );
      if (!features) continue;

      const rsi15 = sig.m1Rsi;
      const bars  = features.barsSinceFlip4h ?? 0;
      const rsi4h = sig.ctx4h.rsi;
      const dir   = sig.dir;
      const res   = sim.result as 'TP' | 'SL';

      // Para SHORT: rsi4h "bajo" = rsi4h < 55 (régimen bajista en 4h)
      // Para LONG:  rsi4h "bajo" = rsi4h > 45 (régimen alcista equivalente)
      const rsi4hAligned = dir === 'SHORT' ? rsi4h < 55 : rsi4h > 45;

      if (dir === 'SHORT') {
        if (rsi15 >= 60) {
          if (sig.score >= 4) { add(baseline, dir, res); nSig++; }
        } else if (rsi15 >= 54) {
          if (bars >= 4) {
            add(newA_solo, dir, res);
            if (rsi4hAligned) { add(newA_combo, dir, res); nSig++; }
            else               add(newA_ruido, dir, res);
          }
        } else if (rsi15 >= 52) {
          if (bars >= 6 && rsi4hAligned) { add(newB_combo, dir, res); nSig++; }
        }
      } else {
        if (rsi15 <= 40) {
          if (sig.score >= 4) { add(baseline, dir, res); nSig++; }
        } else if (rsi15 <= 46) {
          if (bars >= 4) {
            add(newA_solo, dir, res);
            if (rsi4hAligned) { add(newA_combo, dir, res); nSig++; }
            else               add(newA_ruido, dir, res);
          }
        } else if (rsi15 <= 48) {
          if (bars >= 6 && rsi4hAligned) { add(newB_combo, dir, res); nSig++; }
        }
      }
    }

    console.log(`${String(nSig).padStart(4)} señales`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  console.log('\n');
  console.log('  ════════════════════════════════════════════════════════════════════════════════');
  console.log('  DYNAMIC THRESHOLD v2 — 25 símbolos, OOS 2024-06-01 → hoy');
  console.log('  Co-condición: barsSince4h + RSI 4h alineado');
  console.log('  ════════════════════════════════════════════════════════════════════════════════');
  console.log('  Variante                  Dir      N       WR ±CI95      PnL@5x');
  console.log('  ────────────────────────────────────────────────────────────────────────────────');
  console.log(`  Baseline ≥60              SHORT  ${fmt(baseline.short,   '← producción actual')}`);
  console.log(`  score≥4, c0+h3+fg         LONG   ${fmt(baseline.long)}`);
  console.log('  ────────────────────────────────────────────────────────────────────────────────');
  console.log(`  Nueva A solo              SHORT  ${fmt(newA_solo.short,  '← barsSince≥4 sin rsi4h filter')}`);
  console.log(`  (barsSince≥4)             LONG   ${fmt(newA_solo.long)}`);
  console.log('  ────────────────────────────────────────────────────────────────────────────────');
  console.log(`  Nueva A combo             SHORT  ${fmt(newA_combo.short, '← barsSince≥4 AND rsi4h<55')}`);
  console.log(`  (barsSince≥4+rsi4h<55)    LONG   ${fmt(newA_combo.long)}`);
  console.log('  ────────────────────────────────────────────────────────────────────────────────');
  console.log(`  Ruido A                   SHORT  ${fmt(newA_ruido.short, '← barsSince≥4 pero rsi4h≥55')}`);
  console.log(`  (barsSince≥4+rsi4h≥55)    LONG   ${fmt(newA_ruido.long)}`);
  console.log('  ────────────────────────────────────────────────────────────────────────────────');
  console.log(`  Nueva B abrazo            SHORT  ${fmt(newB_combo.short, '← 52-53 + barsSince≥6 + rsi4h<55')}`);
  console.log(`  (barsSince≥6+rsi4h<55)    LONG   ${fmt(newB_combo.long)}`);
  console.log('  ════════════════════════════════════════════════════════════════════════════════');

  // Totales consolidados
  const tots = [
    { name: 'Baseline      ', b: baseline   },
    { name: 'Nueva A solo  ', b: newA_solo  },
    { name: 'Nueva A combo ', b: newA_combo },
    { name: 'Ruido A       ', b: newA_ruido },
    { name: 'Nueva B combo ', b: newB_combo },
  ];

  console.log('\n  CONSOLIDADO (SHORT + LONG):');
  console.log('  ──────────────────────────────────────────────────────────────────────────────');
  for (const { name, b } of tots) {
    const n = b.short.n + b.long.n;
    const w = b.short.wins + b.long.wins;
    if (n === 0) continue;
    const wr  = (w / n * 100).toFixed(1);
    const pnl = ((w * 1.5 - (n - w)) * 5).toFixed(0);
    const ci  = (1.96 * Math.sqrt((w/n) * (1 - w/n) / n) * 100).toFixed(1);
    console.log(`  ${name}  N=${String(n).padStart(5)}  WR=${wr}% ±${ci}%  PnL=${pnl}`);
  }

  console.log('\n  PREGUNTAS CLAVE:');
  console.log('  1. Nueva A combo > Nueva A solo → la co-condición rsi4h mejora la señal');
  console.log('  2. Ruido A << Nueva A combo     → rsi4h<55 es el diferenciador real');
  console.log('  3. Nueva B SHORT con más N      → ¿sigue siendo inconcluso o hay patrón?');
  console.log('  4. WR combo ≥ baseline −3%      → verde para implementar en producción');
  console.log('  5. Simetría SHORT/LONG ±5%      → estrategia simétrica, sin sesgo');
}

main().catch(e => { console.error(e.message); process.exit(1); });
