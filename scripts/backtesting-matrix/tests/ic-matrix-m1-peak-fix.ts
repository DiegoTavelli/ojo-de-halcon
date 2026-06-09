/**
 * tests/ic-matrix-m1-peak-fix.ts
 *
 * Hipótesis: el threshold de M1 debe verificarse sobre la vela del pico (prevRsi),
 * no sobre la vela de confirmación (currentRsi).
 *
 * Condición ACTUAL en producción:
 *   currentRsi >= 60 && currentRsi < prevRsi
 *   → pierde señales donde el pico fue ≥60 pero la siguiente vela bajó abruptamente a <60
 *
 * Condición PROPUESTA (3 velas — pico real):
 *   prevRsi >= 60 && prevRsi > prevPrevRsi && currentRsi < prevRsi
 *   → verifica que prevRsi fue un pico local (venía subiendo Y ahora baja)
 *   → equivalente exacto a la condición del backtest con lookahead
 *
 * El backtest detecta en la vela del pico (bar i) con: rNow > rPrev && rNow > rNext
 * La producción detecta en la vela siguiente (bar i+1).
 * Traducción: bar i+1 ve → prevRsi=rsi[i], prevPrevRsi=rsi[i-1], currentRsi=rsi[i+1]
 *             prevRsi > prevPrevRsi ↔ rNow > rPrev ✓
 *             currentRsi < prevRsi  ↔ rNow > rNext ✓
 *
 * Clasificación de señales:
 *   NORMAL:   rsi[i+1] >= 60  → ambas condiciones capturan la señal
 *   BRUTE:    rsi[i+1] < 60   → condición ACTUAL pierde, PROPUESTA captura
 *
 * Medimos WR de las señales BRUTE para decidir si el fix es seguro.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

interface Bkt { n: number; wins: number }
const mk  = (): Bkt => ({ n: 0, wins: 0 });
const add = (b: Bkt, w: boolean) => { b.n++; if (w) b.wins++; };

function wr(b: Bkt): string {
  if (!b.n) return '     0  —';
  const p  = b.wins / b.n;
  const ci = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  return `N=${String(b.n).padStart(5)}  WR=${(p*100).toFixed(1)}% ±${ci}%`;
}

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '     0      —         —';
  const p   = b.wins / b.n;
  const ci  = (1.96 * Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const dn = ref ? '  ΔN='+(b.n>=ref.n?'+':'')+(b.n-ref.n) : '';
  return `N=${String(b.n).padStart(5)}  WR=${(p*100).toFixed(1)}% ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${dn}`;
}

const isLow = (rsi1h: number, dir: 'SHORT'|'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

async function main(): Promise<void> {
  // Grupos de señales
  const normal_base   = mk();  // NORMAL + score>=7 (producción actual, no afectadas por fix)
  const normal_boost  = mk();  // NORMAL + score>=5+bajo (Ajuste 1A)
  const brute_base    = mk();  // BRUTE  + score>=7 (señales PERDIDAS por bug actual)
  const brute_boost   = mk();  // BRUTE  + score>=5+bajo (señales PERDIDAS por bug actual)
  const brute_all     = mk();  // BRUTE  sin filtro score (todas las brute, para contexto)
  const combined_base = mk();  // NORMAL+BRUTE + score>=7 (resultado del fix con baseline)
  const combined_boost= mk();  // NORMAL+BRUTE + score>=5+bajo (resultado del fix con Ajuste 1A)

  // Desglose por dirección para brute
  const brute_short   = mk();
  const brute_long    = mk();

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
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
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nNorm = 0, nBrute = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const win  = sim.result === 'TP';
      const v3   = features.lupaScoreV3;
      const dir  = sig.dir;
      const low  = isLow(sig.ctx1h.rsi, dir);
      const i    = sig.m1Idx;

      // Clasificar: NORMAL (confirming candle still in zone) vs BRUTE (dropped out in one candle)
      // bar i = peak (m1Idx), bar i+1 = confirming candle
      // OLD production condition checks: rsi[i+1] >= 60 (SHORT)
      // BRUTE = rsi[i+1] < 60 (the case old production misses)
      const rsiConfirming = rsi15m[i + 1];  // la vela que confirma el pico en producción
      const isBrute = dir === 'SHORT'
        ? !isNaN(rsiConfirming) && rsiConfirming < 60
        : !isNaN(rsiConfirming) && rsiConfirming > 40;

      const enterThreshold = low ? 5 : 7;
      const passesScore    = v3 >= enterThreshold;
      const passesBase     = v3 >= 7;

      if (!isBrute) {
        // NORMAL: ambas condiciones (actual y propuesta) capturan esta señal
        nNorm++;
        if (passesBase)  { add(normal_base,  win); add(combined_base,  win); }
        if (passesScore) { add(normal_boost, win); add(combined_boost, win); }
      } else {
        // BRUTE: condición actual pierde esta señal; propuesta la captura
        nBrute++;
        add(brute_all, win);
        if (dir === 'SHORT') add(brute_short, win);
        else                 add(brute_long,  win);
        if (passesBase)  { add(brute_base,  win); add(combined_base,  win); }
        if (passesScore) { add(brute_boost, win); add(combined_boost, win); }
      }
    }

    console.log(`  normal=${String(nNorm).padStart(4)}  brute=${String(nBrute).padStart(3)}  brute%=${nBrute+nNorm > 0 ? ((nBrute/(nBrute+nNorm))*100).toFixed(1)+'%' : '—'}`);
  }

  const div = '  ' + '═'.repeat(96);
  const sep = '  ' + '─'.repeat(96);

  console.log('\n\n' + div);
  console.log('  FIX M1 PEAK DETECTION — prevRsi>=60 + 3-candle vs currentRsi>=60 + 2-candle');
  console.log('  25 símbolos | OOS 2024-06-01→hoy | filtros: c0+h3+fg');
  console.log(div);

  console.log('\n  SEÑALES NORMALES (capturadas por ambas condiciones)');
  console.log(sep);
  console.log(`  Baseline (score≥7)          ${fmt(normal_base)}`);
  console.log(`  Con Ajuste 1A (score≥5+bajo)${fmt(normal_boost, normal_base)}`);

  console.log('\n  SEÑALES BRUTE (solo capturadas por FIX — pico ≥60, confirming candle <60)');
  console.log(sep);
  console.log(`  Sin filtro score (todas)     ${wr(brute_all)}`);
  console.log(`  Baseline (score≥7)           ${fmt(brute_base)}`);
  console.log(`  Con Ajuste 1A (score≥5+bajo) ${fmt(brute_boost)}`);
  console.log(`  SHORT                        ${wr(brute_short)}`);
  console.log(`  LONG                         ${wr(brute_long)}`);

  console.log('\n  COMBINADO — resultado del fix aplicado (NORMAL + BRUTE)');
  console.log(sep);
  console.log(`  Baseline (score≥7)           ${fmt(combined_base,  normal_base)}`);
  console.log(`  Con Ajuste 1A (score≥5+bajo) ${fmt(combined_boost, normal_boost)}`);

  console.log('\n  INTERPRETACIÓN');
  console.log(sep);
  const brutePct = brute_all.n + normal_base.n > 0
    ? ((brute_all.n / (brute_all.n + normal_base.n)) * 100).toFixed(1)
    : '—';
  const brutePctFiltered = brute_base.n + normal_base.n > 0
    ? ((brute_base.n / (brute_base.n + normal_base.n)) * 100).toFixed(1)
    : '—';
  console.log(`  Señales BRUTE sobre total (sin filtro): ${brutePct}%`);
  console.log(`  Señales BRUTE sobre total (score≥7):    ${brutePctFiltered}%`);
  if (brute_base.n > 0) {
    const bruteWr = brute_base.wins / brute_base.n;
    const normWr  = normal_base.wins / normal_base.n;
    const diff    = (bruteWr - normWr) * 100;
    console.log(`  WR brute vs normal (score≥7):           ${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp`);
    if (bruteWr >= normWr - 0.05) {
      console.log('  → FIX SEGURO: señales brute tienen WR comparable a señales normales');
    } else {
      console.log('  → PRECAUCIÓN: señales brute tienen WR notablemente inferior — revisar antes de deploy');
    }
  }

  console.log('\n' + div + '\n');
}

main().catch(console.error);
