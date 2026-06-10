/**
 * test-profit/h5-fresh-1h-context.ts
 *
 * H5 — Contexto 1h fresco vs contexto 1h stale
 *
 * Compara el gate C1 usando:
 *   STALE: ctx1h.rsi + ctx1h.macdHist  (vela 1h cerrada — hasta 59 min de latencia)
 *   FRESH: rsi1hFresh + macdHist1hFresh (serie sintética rodante 4×15m — latencia ~0)
 *
 * El gate C1 actual exige:
 *   SHORT: rsi1h ≤ 55
 *   LONG:  rsi1h ≥ 45
 *
 * Con FRESH además se agrega gate MACD:
 *   SHORT: macdHist1hFresh < 0  (momentum bajista confirmado en 1h sintético)
 *   LONG:  macdHist1hFresh > 0
 *
 * Cuatro variantes comparadas:
 *   BASELINE   — RSI 1h stale, sin gate MACD          ← producción actual
 *   FRESH_RSI  — RSI 1h fresco (sintético), sin MACD
 *   MACD_STALE — RSI stale + MACD 1h stale
 *   MACD_FRESH — RSI fresco + MACD 1h fresco          ← candidato a producción
 *
 * Métricas por modelo: N | WR | EV | ΔN_vs_M0 | ΔWR_vs_M0 | ΔEV_vs_M0
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h5-fresh-1h-context.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { buildRolling1hContext } from '../../framework/engine/rolling-1h-context';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SIM_ATR_MULT = 0.20;
const SL_FLOOR    = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Gate C1 — cuatro variantes ──────────────────────────────────────────────
function gateStaleRsi(rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  return dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
}

function gateFreshRsi(rsi1hFresh: number, dir: 'SHORT' | 'LONG'): boolean {
  if (isNaN(rsi1hFresh)) return false;
  return dir === 'SHORT' ? rsi1hFresh <= 55 : rsi1hFresh >= 45;
}

function gateStaleMacd(macdHist: number, dir: 'SHORT' | 'LONG'): boolean {
  if (isNaN(macdHist)) return false;
  return dir === 'SHORT' ? macdHist < 0 : macdHist > 0;
}

function gateFreshMacd(macdHistFresh: number, dir: 'SHORT' | 'LONG'): boolean {
  if (isNaN(macdHistFresh)) return false;
  return dir === 'SHORT' ? macdHistFresh < 0 : macdHistFresh > 0;
}

function passesLupa(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Acumuladores ────────────────────────────────────────────────────────────
interface Bucket { n: number; wins: number; sumSl: number }
const mk = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wrPct = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const evPct = (b: Bucket) => b.n > 0 ? (wrPct(b) / 100 * 2 - 1) * (b.sumSl / b.n) : 0;

interface ModelBuckets { baseline: Bucket; freshRsi: Bucket; macdStale: Bucket; macdFresh: Bucket }
const mkModels = (): ModelBuckets => ({ baseline: mk(), freshRsi: mk(), macdStale: mk(), macdFresh: mk() });

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════════');
  console.log(' H5 — Contexto 1h fresco vs stale');
  console.log(' M0: stale RSI (baseline)  |  M1: fresh RSI');
  console.log(' M2: stale RSI + stale MACD  |  M3: fresh RSI + fresh MACD');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  const global = mkModels();
  const byMec: Record<'A'|'B', ModelBuckets> = { A: mkModels(), B: mkModels() };
  const byDir: Record<'SHORT'|'LONG', ModelBuckets> = { SHORT: mkModels(), LONG: mkModels() };

  // Contadores de acuerdo/desacuerdo entre stale y fresh
  let rsiAgree = 0, rsiDisagree_stalePasses = 0, rsiDisagree_freshPasses = 0;
  let macdAgree = 0, macdDisagree_stalePasses = 0, macdDisagree_freshPasses = 0;

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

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

    // ── Contexto 1h fresco ────────────────────────────────────────────────
    const fresh1h = buildRolling1hContext(bars15m);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? r1h <= 55 : r1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    const tagged: Array<{ sig: RawSignal; mec: 'A' | 'B' }> = [
      ...sigA.map(s => ({ sig: s, mec: 'A' as const })),
      ...sigB.map(s => ({ sig: s, mec: 'B' as const })),
    ];

    // Contar señales por modelo para este símbolo
    let symN: Record<string, number> = { m0: 0, m1: 0, m2: 0, m3: 0 };
    let symW: Record<string, number> = { m0: 0, m1: 0, m2: 0, m3: 0 };

    for (const { sig, mec } of tagged) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;

      const dir       = sig.dir;
      const staleRsi  = sig.ctx1h.rsi;
      const staleMacd = sig.ctx1h.macdHist;
      const freshRsi  = fresh1h.rsi[sig.m1Idx];
      const freshMacd = fresh1h.macdHist[sig.m1Idx];

      // Acuerdo/desacuerdo entre stale y fresh RSI
      const staleRsiOk = gateStaleRsi(staleRsi, dir);
      const freshRsiOk = gateFreshRsi(freshRsi, dir);
      if (staleRsiOk === freshRsiOk) rsiAgree++;
      else if (staleRsiOk) rsiDisagree_stalePasses++;
      else                 rsiDisagree_freshPasses++;

      // Acuerdo/desacuerdo entre stale y fresh MACD
      const staleMacdOk = gateStaleMacd(staleMacd, dir);
      const freshMacdOk = gateFreshMacd(freshMacd, dir);
      if (staleMacdOk === freshMacdOk) macdAgree++;
      else if (staleMacdOk) macdDisagree_stalePasses++;
      else                  macdDisagree_freshPasses++;

      // Determinar si la señal pasa cada variante
      const passBaseline  = staleRsiOk && passesLupa(ft.lupaScoreV3, staleRsi, dir);
      const passFreshRsi  = freshRsiOk && passesLupa(ft.lupaScoreV3, staleRsi, dir);
      const passMacdStale = staleRsiOk && staleMacdOk && passesLupa(ft.lupaScoreV3, staleRsi, dir);
      const passMacdFresh = freshRsiOk && freshMacdOk && passesLupa(ft.lupaScoreV3, staleRsi, dir);

      if (!passBaseline && !passFreshRsi && !passMacdStale && !passMacdFresh) continue;

      // Simular la operación (una vez — el resultado no cambia por el gate)
      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const slPct = Math.max(probe.slDistPct, SL_FLOOR);
      const rr    = slPct / probe.slDistPct;
      const sim   = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rr });
      if (sim.result === 'OPEN') continue;

      const win = sim.result === 'TP';

      const variants: Array<[keyof ModelBuckets, boolean]> = [
        ['baseline',  passBaseline],
        ['freshRsi',  passFreshRsi],
        ['macdStale', passMacdStale],
        ['macdFresh', passMacdFresh],
      ];

      for (const [key, passes] of variants) {
        if (!passes) continue;
        add(global[key], slPct, win);
        add(byMec[mec][key], slPct, win);
        add(byDir[dir][key], slPct, win);
        symN[key]++;
        if (win) symW[key]++;
      }
    }

    console.log(
      `BASE:N=${String(symN.baseline).padStart(4)}(${(symN.baseline>0?symW.baseline/symN.baseline*100:0).toFixed(0)}%)  ` +
      `FRSI:N=${String(symN.freshRsi).padStart(4)}(${(symN.freshRsi>0?symW.freshRsi/symN.freshRsi*100:0).toFixed(0)}%)  ` +
      `MSTALE:N=${String(symN.macdStale).padStart(4)}(${(symN.macdStale>0?symW.macdStale/symN.macdStale*100:0).toFixed(0)}%)  ` +
      `MFRESH:N=${String(symN.macdFresh).padStart(4)}(${(symN.macdFresh>0?symW.macdFresh/symN.macdFresh*100:0).toFixed(0)}%)`
    );
  }

  // ─── Tabla global ────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(78));
  console.log('RESUMEN GLOBAL\n');

  console.log('  Variante                   N       WR       EV         ΔN      ΔWR     ΔEV');
  console.log('  ' + '─'.repeat(76));

  const variants: Array<{ key: keyof ModelBuckets; label: string }> = [
    { key: 'baseline',  label: 'BASELINE  stale RSI' },
    { key: 'freshRsi',  label: 'FRESH_RSI fresco' },
    { key: 'macdStale', label: 'MACD_STALE stale RSI+MACD' },
    { key: 'macdFresh', label: 'MACD_FRESH fresco RSI+MACD' },
  ];

  const base = global.baseline;
  for (const { key, label } of variants) {
    const bk   = global[key];
    const dN   = bk.n - base.n;
    const dWr  = wrPct(bk) - wrPct(base);
    const dEv  = evPct(bk) - evPct(base);
    console.log(
      `  ${label.padEnd(26)}  ${String(bk.n).padStart(6)}  ${wrPct(bk).toFixed(1)}%  ` +
      `${evPct(bk) >= 0 ? '+' : ''}${evPct(bk).toFixed(4)}%  ` +
      `${key === 'baseline' ? '  base' : (dN>=0?'+':'')+String(dN).padStart(5)}  ` +
      `${key === 'baseline' ? '  base' : (dWr>=0?'+':'')+dWr.toFixed(1)+'pp'}  ` +
      `${key === 'baseline' ? '  base' : (dEv>=0?'+':'')+dEv.toFixed(4)+'%'}`
    );
  }

  // ─── Por dirección ───────────────────────────────────────────────────────
  console.log('\n─── POR DIRECCIÓN ──────────────────────────────────────────────────────');
  for (const dir of ['SHORT', 'LONG'] as const) {
    console.log(`\n  ${dir}:`);
    const base = byDir[dir].baseline;
    for (const { key, label } of variants) {
      const bk  = byDir[dir][key];
      const dWr = wrPct(bk) - wrPct(base);
      const s   = dWr >= 0 ? '+' : '';
      console.log(`    ${label.padEnd(26)}  N=${String(bk.n).padStart(5)}  WR=${wrPct(bk).toFixed(1)}%  ${key==='baseline'?'(base)':s+dWr.toFixed(1)+'pp'}`);
    }
  }

  // ─── Por mecanismo ───────────────────────────────────────────────────────
  console.log('\n─── POR MECANISMO ──────────────────────────────────────────────────────');
  for (const mec of ['A', 'B'] as const) {
    console.log(`\n  Mec ${mec}:`);
    const base = byMec[mec].baseline;
    for (const { key, label } of variants) {
      const bk  = byMec[mec][key];
      const dWr = wrPct(bk) - wrPct(base);
      const s   = dWr >= 0 ? '+' : '';
      console.log(`    ${label.padEnd(26)}  N=${String(bk.n).padStart(5)}  WR=${wrPct(bk).toFixed(1)}%  ${key==='baseline'?'(base)':s+dWr.toFixed(1)+'pp'}`);
    }
  }

  // ─── Análisis de divergencia stale vs fresh ──────────────────────────────
  const totalRsi  = rsiAgree + rsiDisagree_stalePasses + rsiDisagree_freshPasses;
  const totalMacd = macdAgree + macdDisagree_stalePasses + macdDisagree_freshPasses;

  console.log('\n─── DIVERGENCIA STALE vs FRESH ─────────────────────────────────────────');
  console.log('\n  RSI 1h (stale vs fresh):');
  console.log(`    Acuerdan:                  ${rsiAgree} (${(rsiAgree/totalRsi*100).toFixed(1)}%)`);
  console.log(`    Solo stale pasa el gate:   ${rsiDisagree_stalePasses} (${(rsiDisagree_stalePasses/totalRsi*100).toFixed(1)}%) ← stale habría dejado entrar, fresh no`);
  console.log(`    Solo fresh pasa el gate:   ${rsiDisagree_freshPasses} (${(rsiDisagree_freshPasses/totalRsi*100).toFixed(1)}%) ← fresh ve oportunidad que stale no ve`);

  console.log('\n  MACD 1h (stale vs fresh):');
  console.log(`    Acuerdan:                  ${macdAgree} (${(macdAgree/totalMacd*100).toFixed(1)}%)`);
  console.log(`    Solo stale pasa el gate:   ${macdDisagree_stalePasses} (${(macdDisagree_stalePasses/totalMacd*100).toFixed(1)}%)`);
  console.log(`    Solo fresh pasa el gate:   ${macdDisagree_freshPasses} (${(macdDisagree_freshPasses/totalMacd*100).toFixed(1)}%)`);

  // ─── Síntesis final ──────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(78));
  console.log('SÍNTESIS\n');

  const baseSyn   = global.baseline;
  const mfresh = global.macdFresh;
  const mstale = global.macdStale;

  for (const [label, variant] of [['FRESH_RSI', global.freshRsi], ['MACD_STALE', mstale], ['MACD_FRESH', mfresh]] as [string, Bucket][]) {
    const wrDelta = wrPct(variant) - wrPct(baseSyn);
    const evDelta = evPct(variant) - evPct(baseSyn);
    const nDelta  = variant.n - baseSyn.n;
    console.log(`  ${label.padEnd(12)} ΔN=${String(nDelta).padStart(6)}  ΔWR=${(wrDelta >= 0 ? '+' : '')}${wrDelta.toFixed(2)}pp  ΔEV=${(evDelta >= 0 ? '+' : '')}${evDelta.toFixed(4)}%`);
  }

  console.log('');
  const wrDeltaMs = wrPct(mstale) - wrPct(baseSyn);
  const evDeltaMs = evPct(mstale) - evPct(baseSyn);
  if (wrDeltaMs > 2 && evDeltaMs > 0) {
    console.log(`  → MACD_STALE: mejora real (+${wrDeltaMs.toFixed(1)}pp WR, +${evDeltaMs.toFixed(4)}% EV)`);
    console.log(`    Pero N=${mstale.n} es solo ${(mstale.n/baseSyn.n*100).toFixed(1)}% del volumen base.`);
    console.log(`    El MACD stale actúa como filtro muy selectivo — evaluar si el volumen es viable.`);
  } else if (wrDeltaMs > 0) {
    console.log(`  → MACD_STALE: mejora marginal, no suficiente para producción.`);
  } else {
    console.log(`  → Sin mejora neta con ninguna variante.`);
  }

  console.log('\n  INTERPRETACIÓN DE DIVERGENCIA:');
  console.log('  Si "solo fresh pasa" es alto → el fresh ve oportunidades que stale bloquea.');
  console.log('  Si "solo stale pasa" es alto → stale es más permisivo; fresh filtra señales.');
  console.log('  La WR de cada grupo determina si esa diferencia es edge o ruido.');
  console.log('═'.repeat(78));
}

run().catch(console.error);
