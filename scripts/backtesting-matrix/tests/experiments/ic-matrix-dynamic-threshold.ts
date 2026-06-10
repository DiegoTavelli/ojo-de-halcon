/**
 * tests/ic-matrix-dynamic-threshold.ts
 *
 * Hipótesis: En tendencias 4h establecidas (barsSinceFlip4h ≥ 4/6), los rebotes
 * RSI 15m son más débiles — M1 válidos ocurren antes del umbral clásico 60/40.
 * El "abrazo del RSI" (Cardwell range shift) produce peaks en 52-55 que son igualmente
 * válidos en downtrends/uptrends fuertes.
 *
 * Variantes:
 *   Baseline  → RSI M1 ≥60 SHORT / ≤40 LONG, score≥4 (producción actual)
 *   Nueva A   → RSI M1 54-59 SHORT / 41-46 LONG + barsSince4h ≥ 4
 *   Nueva B   → RSI M1 52-53 SHORT / 47-48 LONG + barsSince4h ≥ 6  ← abrazo
 *   Control   → RSI M1 54-59 SHORT / 41-46 LONG + barsSince4h < 4  ← ruido
 *
 * Todos con: c0=true, h3Veto=true, freshGate=true
 * SHORT y LONG reportados por separado → validar simetría
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

// ─── Universo y período ───────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// ─── Tipos internos ───────────────────────────────────────────────────────────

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
  if (b.n === 0) return '    0      —       —    ' + label;
  const wr  = (b.wins / b.n * 100).toFixed(1) + '%';
  const pnl = (b.wins * 1.5 - (b.n - b.wins)) * 5;
  return `${String(b.n).padStart(4)}   ${wr.padStart(5)}   ${(pnl >= 0 ? '+' : '') + pnl.toFixed(0).padStart(5)}   ${label}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const baseline = mkBuckets();  // RSI ≥60/≤40, score≥4 — producción actual
  const newA     = mkBuckets();  // RSI 54-59/41-46, barsSince≥4
  const newB     = mkBuckets();  // RSI 52-53/47-48, barsSince≥6  (abrazo)
  const control  = mkBuckets();  // RSI 54-59/41-46, barsSince<4  (ruido como control)

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,        TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,        TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000,     TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    // Indicadores 15m para feature extractor
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // Escanear con threshold bajo para capturar M1 en rango amplio
    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS,
      to:   TO_OOS,
      thresholdShort: 52,
      thresholdLong:  48,
    });

    let nSig = 0;

    for (const sig of signals) {
      // Filtros base comunes a todas las variantes
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(
        sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs,
      );
      if (!features) continue;

      const rsi   = sig.m1Rsi;
      const bars  = features.barsSinceFlip4h ?? 0;
      const dir   = sig.dir;
      const res   = sim.result as 'TP' | 'SL';

      if (dir === 'SHORT') {
        if (rsi >= 60) {
          if (sig.score >= 4) { add(baseline, dir, res); nSig++; }
        } else if (rsi >= 54) {
          if (bars >= 4) { add(newA, dir, res); nSig++; }
          else             add(control, dir, res);
        } else if (rsi >= 52) {
          if (bars >= 6) { add(newB, dir, res); nSig++; }
        }
      } else {
        if (rsi <= 40) {
          if (sig.score >= 4) { add(baseline, dir, res); nSig++; }
        } else if (rsi <= 46) {
          if (bars >= 4) { add(newA, dir, res); nSig++; }
          else             add(control, dir, res);
        } else if (rsi <= 48) {
          if (bars >= 6) { add(newB, dir, res); nSig++; }
        }
      }
    }

    console.log(`${String(nSig).padStart(4)} señales procesadas`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  console.log('\n');
  console.log('  ══════════════════════════════════════════════════════════════════════════');
  console.log('  DYNAMIC M1 THRESHOLD — OOS 2024-06-01 → hoy');
  console.log('  ══════════════════════════════════════════════════════════════════════════');
  console.log('  Variante                 Dir       N      WR%      PnL@5x');
  console.log('  ──────────────────────────────────────────────────────────────────────────');
  console.log(`  Baseline ≥60/≤40         SHORT  ${fmt(baseline.short, '← producción actual')}`);
  console.log(`  (score≥4, c0+h3+fg)      LONG   ${fmt(baseline.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────');
  console.log(`  Nueva A  54-59/41-46     SHORT  ${fmt(newA.short, '← barsSince4h ≥ 4')}`);
  console.log(`  (barsSince4h ≥ 4)        LONG   ${fmt(newA.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────');
  console.log(`  Nueva B  52-53/47-48     SHORT  ${fmt(newB.short, '← abrazo del RSI')}`);
  console.log(`  (barsSince4h ≥ 6)        LONG   ${fmt(newB.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────');
  console.log(`  Control  54-59/41-46     SHORT  ${fmt(control.short, '← barsSince4h < 4 (ruido)')}`);
  console.log(`  (barsSince4h < 4)        LONG   ${fmt(control.long)}`);
  console.log('  ══════════════════════════════════════════════════════════════════════════');

  // Resumen consolidado por variante
  const totalBase = baseline.short.n + baseline.long.n;
  const winsBase  = baseline.short.wins + baseline.long.wins;
  const totalNewA = newA.short.n + newA.long.n;
  const winsNewA  = newA.short.wins + newA.long.wins;
  const totalNewB = newB.short.n + newB.long.n;
  const winsNewB  = newB.short.wins + newB.long.wins;
  const totalCtrl = control.short.n + control.long.n;
  const winsCtrl  = control.short.wins + control.long.wins;

  console.log('\n  CONSOLIDADO (SHORT + LONG juntos):');
  console.log('  ──────────────────────────────────────────────────────────────────────────');
  if (totalBase > 0) console.log(`  Baseline   N=${totalBase}  WR=${(winsBase/totalBase*100).toFixed(1)}%  PnL=${((winsBase*1.5-(totalBase-winsBase))*5).toFixed(0)}`);
  if (totalNewA > 0) console.log(`  Nueva A    N=${totalNewA}  WR=${(winsNewA/totalNewA*100).toFixed(1)}%  PnL=${((winsNewA*1.5-(totalNewA-winsNewA))*5).toFixed(0)}`);
  if (totalNewB > 0) console.log(`  Nueva B    N=${totalNewB}  WR=${(winsNewB/totalNewB*100).toFixed(1)}%  PnL=${((winsNewB*1.5-(totalNewB-winsNewB))*5).toFixed(0)}`);
  if (totalCtrl > 0) console.log(`  Control    N=${totalCtrl}  WR=${(winsCtrl/totalCtrl*100).toFixed(1)}%  PnL=${((winsCtrl*1.5-(totalCtrl-winsCtrl))*5).toFixed(0)}  ← si WR alto, barsSince no importa`);

  console.log('\n  LECTURA DE RESULTADOS:');
  console.log('  • Nueva A viable → WR ≥ baseline −5% y N ≥ 15 (estadístico)');
  console.log('  • Nueva B viable → WR ≥ 70% (abrazo: menos trades, mayor convicción)');
  console.log('  • Control WR alto → barsSince4h no es el diferenciador, revisar otro criterio');
  console.log('  • Simetría SHORT/LONG → si divergen >10%, hay sesgo direccional en el universo');
  console.log('  • Si Nueva A < baseline WR → umbral 60 está bien, no bajar');
}

main().catch(e => { console.error(e.message); process.exit(1); });
