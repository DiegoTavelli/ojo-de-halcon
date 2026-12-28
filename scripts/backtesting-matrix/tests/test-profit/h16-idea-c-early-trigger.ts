/**
 * tests/test-profit/h16-idea-c-early-trigger.ts
 *
 * Idea C: entrada temprana en M1+1 vía Trigger 1m.
 *
 * El Trigger 1m ya existe en producción. La pregunta es si activarlo
 * INMEDIATAMENTE al detectar M1 (sin esperar cierre de M1+1) aprovecha
 * el movimiento antes de que ocurra.
 *
 * Sin datos 1m, aproximamos con la estructura OHLC de M1+1:
 *   - M1+1 open ≈ M1 close (el primer precio disponible = lo que ve el Trigger)
 *   - Distintos "filtros de momentum" como proxy de cuándo dispararía el Trigger:
 *       * Inmediato: entra al open de M1+1 (mejor caso teórico)
 *       * Momentum -0.2%: entra solo si M1+1 baja >= 0.2% desde su open
 *       * Momentum -0.4%: entra solo si M1+1 baja >= 0.4% desde su open
 *       * Confirmado: entra solo si M1+1 cierra bajista (close < open)
 *
 * La diferencia entre "inmediato" y "confirmado" es el rango de WR
 * dentro del cual caería el Trigger 1m real.
 *
 * También compara con el baseline M1 (H11) y M1+2 (H13) para ubicar
 * dónde se encuentra Idea C en la curva slip vs WR.
 *
 * NOTA: los filtros de momentum usan datos de M1+1 — hay mirada hacia adelante
 * implícita en "momentum -0.2%". Lo que modela es: el Trigger 1m HABRÍA disparado
 * si el precio llegó a ese nivel durante M1+1. Es el proxy más realista sin 1m data.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h16-idea-c-early-trigger.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

function clvBar(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  return range === 0 ? 0 : (2 * bar.c - bar.l - bar.h) / range;
}

/**
 * Simula trade con entry price personalizado.
 * Arranca desde idxStart+1 (la vela siguiente al entry) buscando SL/TP.
 * El SL/TP se calcula sobre el entryPrice y el ATR de la señal original.
 */
function simulateFromPrice(
  entryPrice: number,
  entryIdx: number,
  bars: { h: number; l: number; c: number }[],
  slPct: number,
  dir: 'SHORT' | 'LONG',
  maxBars = 96,
): 'TP' | 'SL' | 'OPEN' {
  const slPrice = dir === 'SHORT'
    ? entryPrice * (1 + slPct / 100)
    : entryPrice * (1 - slPct / 100);
  const tpPrice = dir === 'SHORT'
    ? entryPrice * (1 - slPct / 100)
    : entryPrice * (1 + slPct / 100);

  for (let k = 1; k <= maxBars && entryIdx + k < bars.length; k++) {
    const b = bars[entryIdx + k];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return 'SL';
      if (b.l <= tpPrice) return 'TP';
    } else {
      if (b.l <= slPrice) return 'SL';
      if (b.h >= tpPrice) return 'TP';
    }
  }
  return 'OPEN';
}

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

interface TradeRec {
  ts: number; score: number; lupaApproved: boolean;
  slPct: number;
  // Resultados por escenario de entrada
  winM1: boolean;           // M1 close — H11 referencia
  winM1p1Open: boolean;     // M1+1 open (= M1 close, primer precio de M1+1)
  winM1p1Bearish: boolean;  // M1+1 close solo si M1+1 cerró bajista
  winM1p1Mom02: boolean;    // M1+1 momentum -0.2%: entró si low < open-0.2%
  winM1p1Mom04: boolean;    // M1+1 momentum -0.4%: entró si low < open-0.4%
  winM1p2: boolean;         // M1+2 close — H13 referencia
  // flags de si el filtro aplicó
  m1p1IsBearish: boolean;
  m1p1Mom02: boolean;
  m1p1Mom04: boolean;
  // slip aproximado por escenario
  slipM1p1Open: number;
  slipM1p1Mom02: number;
  slipM1p1Mom04: number;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(74));
  console.log(' H16 — Idea C: entrada temprana en M1+1 vía Trigger 1m');
  console.log(' ¿Cuánto WR se recupera entrando al inicio de M1+1 vs esperando M1+2?');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(74) + '\n');

  const approved: TradeRec[]    = [];
  const belowThresh: TradeRec[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter((s: RawSignal) => {
      if (s.m1Rsi < 55 || s.m1Rsi >= 60) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let nApp = 0, nBel = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (ft.lupaScoreV3 < 2) continue;

        const m1Idx = sig.m1Idx;
        const barM1   = bars15m[m1Idx];
        const barM1p1 = bars15m[m1Idx + 1];
        const barM1p2 = bars15m[m1Idx + 2];
        if (!barM1 || !barM1p1 || !barM1p2) continue;

        // SL% basado en ATR (mismo que simulateTrade)
        const simRef = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (simRef.result === 'OPEN') continue;
        const slPct = Math.max(simRef.slDistPct, SL_FLOOR);

        // Precios de referencia
        const entryM1      = barM1.c;          // M1 close = H11
        const entryM1p1    = barM1.c;          // M1+1 open ≈ M1 close (primer precio M1+1)
        const entryM1p2    = barM1p2.c;        // M1+2 close = H13

        // Estructuras de M1+1
        const openM1p1     = barM1.c;          // open de M1+1 ≈ close de M1
        const lowM1p1      = barM1p1.l;
        const closeM1p1    = barM1p1.c;

        const isBearish    = closeM1p1 < openM1p1;
        const hasMom02     = lowM1p1 < openM1p1 * (1 - 0.002); // bajó >= 0.2%
        const hasMom04     = lowM1p1 < openM1p1 * (1 - 0.004); // bajó >= 0.4%

        // Slip aproximado (cuánto del movimiento ya captura el precio al entrar)
        const slipOpen = ((entryM1 - entryM1p1) / entryM1) * 100; // ≈ 0 siempre
        // Para momentum: el entry aproximado es el nivel de trigger
        const entryMom02 = openM1p1 * (1 - 0.002);
        const entryMom04 = openM1p1 * (1 - 0.004);
        const slipMom02  = ((entryM1 - entryMom02) / entryM1) * 100;
        const slipMom04  = ((entryM1 - entryMom04) / entryM1) * 100;

        // Simulaciones
        const winM1        = simRef.result === 'TP';

        // M1+1 open (mismo que M1 close — el Trigger ve este precio al inicio)
        const resM1p1Open  = simulateFromPrice(entryM1p1, m1Idx, bars15m as any, slPct, 'SHORT');
        if (resM1p1Open === 'OPEN') continue;

        // M1+1 bearish filter (solo si cerró bajista — el Trigger confirmó al cierre)
        const winM1p1Bearish = isBearish
          ? simulateFromPrice(entryM1p1, m1Idx, bars15m as any, slPct, 'SHORT') === 'TP'
          : false;

        // M1+1 momentum -0.2% (el Trigger disparó cuando el precio tocó open-0.2%)
        const resM1p1Mom02 = hasMom02
          ? simulateFromPrice(entryMom02, m1Idx, bars15m as any, slPct, 'SHORT')
          : 'OPEN';
        if (resM1p1Mom02 === 'OPEN' && hasMom02) continue;

        // M1+1 momentum -0.4%
        const resM1p1Mom04 = hasMom04
          ? simulateFromPrice(entryMom04, m1Idx, bars15m as any, slPct, 'SHORT')
          : 'OPEN';

        // M1+2 (H13)
        const simM1p2 = simulateTrade({ ...sig, m1Idx: m1Idx + 2 }, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1p2.result === 'OPEN') continue;

        const rec: TradeRec = {
          ts: sig.ts, score: ft.lupaScoreV3,
          lupaApproved: passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir),
          slPct,
          winM1,
          winM1p1Open:    resM1p1Open    === 'TP',
          winM1p1Bearish: winM1p1Bearish,
          winM1p1Mom02:   resM1p1Mom02   === 'TP',
          winM1p1Mom04:   hasMom04 ? resM1p1Mom04 === 'TP' : false,
          winM1p2:        simM1p2.result === 'TP',
          m1p1IsBearish:  isBearish,
          m1p1Mom02:      hasMom02,
          m1p1Mom04:      hasMom04,
          slipM1p1Open:   slipOpen,
          slipM1p1Mom02:  slipMom02,
          slipM1p1Mom04:  slipMom04,
        };

        if (rec.lupaApproved) { approved.push(rec); nApp++; }
        else                  { belowThresh.push(rec); nBel++; }
      }
    }
    console.log(`aprobadas=${nApp} below=${nBel}`);
  }

  const all = [...approved, ...belowThresh];

  // ─── 1. Curva de WR a lo largo del tiempo ─────────────────────────────────

  console.log('\n' + '─'.repeat(74));
  console.log('\n── 1. CURVA WR: desde M1 hasta M1+2 (todos los scores)\n');
  console.log('  Escenario de entrada                  N_base  WR      EV          slip_aprox');
  console.log('  ' + '─'.repeat(72));

  // H11 ref: M1 close
  const bM1 = mk();
  for (const t of all) add(bM1, t.slPct, t.winM1);

  // M1+1 open (mejor caso Idea C)
  const bM1p1Open = mk();
  for (const t of all) add(bM1p1Open, t.slPct, t.winM1p1Open);

  // M1+1 bearish filter
  const bM1p1Bear = mk();
  for (const t of all) if (t.m1p1IsBearish) add(bM1p1Bear, t.slPct, t.winM1p1Bearish);

  // M1+1 momentum -0.2%
  const bM1p1Mom02 = mk();
  for (const t of all) if (t.m1p1Mom02) add(bM1p1Mom02, t.slPct, t.winM1p1Mom02);

  // M1+1 momentum -0.4%
  const bM1p1Mom04 = mk();
  for (const t of all) if (t.m1p1Mom04) add(bM1p1Mom04, t.slPct, t.winM1p1Mom04);

  // H13 ref: M1+2 close
  const bM1p2 = mk();
  for (const t of all) add(bM1p2, t.slPct, t.winM1p2);

  const scenarios: { label: string; b: Bucket; slip: string; note: string }[] = [
    { label: 'M1 close       (H11 ref, optimista)', b: bM1,        slip: '0.00%', note: '' },
    { label: 'M1+1 open      (Idea C mejor caso)',  b: bM1p1Open,  slip: '~0%',   note: '≈ M1 close' },
    { label: 'M1+1 bearish   (Trigger al cierre)',  b: bM1p1Bear,  slip: '~0.3%', note: `${(bM1p1Bear.n/all.length*100).toFixed(0)}% de trades` },
    { label: 'M1+1 mom -0.2% (Trigger 1m proxy)',  b: bM1p1Mom02, slip: '0.20%', note: `${(bM1p1Mom02.n/all.length*100).toFixed(0)}% de trades` },
    { label: 'M1+1 mom -0.4% (Trigger 1m proxy)',  b: bM1p1Mom04, slip: '0.40%', note: `${(bM1p1Mom04.n/all.length*100).toFixed(0)}% de trades` },
    { label: 'M1+2 close     (H13 ref, actual)',   b: bM1p2,      slip: '~0.7%', note: '' },
  ];

  for (const { label, b, slip, note } of scenarios) {
    console.log(
      `  ${label.padEnd(38)}  ${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ${slip.padStart(6)}  ${note}`
    );
  }

  // ─── 2. Lo mismo solo para Lupa BELOW_THRESHOLD ──────────────────────────

  console.log('\n── 2. SOLO BELOW_THRESHOLD (el universo que más nos interesa)\n');
  console.log('  Escenario de entrada                  N       WR      EV');
  console.log('  ' + '─'.repeat(58));

  const scenarios2: { label: string; fn: (t: TradeRec) => boolean; win: (t: TradeRec) => boolean }[] = [
    { label: 'M1 close (H11)',         fn: _ => true,          win: t => t.winM1 },
    { label: 'M1+1 open (Idea C)',     fn: _ => true,          win: t => t.winM1p1Open },
    { label: 'M1+1 bearish',           fn: t => t.m1p1IsBearish, win: t => t.winM1p1Bearish },
    { label: 'M1+1 mom -0.2%',         fn: t => t.m1p1Mom02,   win: t => t.winM1p1Mom02 },
    { label: 'M1+1 mom -0.4%',         fn: t => t.m1p1Mom04,   win: t => t.winM1p1Mom04 },
    { label: 'M1+2 close (H13)',       fn: _ => true,          win: t => t.winM1p2 },
  ];

  for (const { label, fn, win } of scenarios2) {
    const b = mk();
    for (const t of belowThresh) if (fn(t)) add(b, t.slPct, win(t));
    console.log(`  ${label.padEnd(36)}  ${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b)}`);
  }

  // ─── 3. Porcentaje de candles M1+1 que alcanzan el nivel de momentum ──────

  console.log('\n── 3. COBERTURA: ¿cuántos M1+1 alcanzan el nivel de momentum?\n');

  const nBearish = all.filter(t => t.m1p1IsBearish).length;
  const nMom02   = all.filter(t => t.m1p1Mom02).length;
  const nMom04   = all.filter(t => t.m1p1Mom04).length;
  console.log(`  M1+1 cierra bajista:    ${nBearish} / ${all.length} = ${(nBearish/all.length*100).toFixed(1)}%`);
  console.log(`  M1+1 baja >= 0.2%:      ${nMom02} / ${all.length} = ${(nMom02/all.length*100).toFixed(1)}%`);
  console.log(`  M1+1 baja >= 0.4%:      ${nMom04} / ${all.length} = ${(nMom04/all.length*100).toFixed(1)}%`);

  // ─── 4. WR desglosado por momentum: ¿candles que SÍ alcanzan el nivel vs las que no? ──

  console.log('\n── 4. WR CUANDO M1+1 ALCANZA EL NIVEL vs CUANDO NO\n');
  console.log('  Condición M1+1      N_sí   WR_sí   N_no   WR_no   delta');
  console.log('  ' + '─'.repeat(58));

  for (const [label, flagFn, winFn] of [
    ['M1+1 bajó >=0.2%', (t: TradeRec) => t.m1p1Mom02, (t: TradeRec) => t.winM1p1Mom02],
    ['M1+1 bajó >=0.4%', (t: TradeRec) => t.m1p1Mom04, (t: TradeRec) => t.winM1p1Mom04],
    ['M1+1 bajista',     (t: TradeRec) => t.m1p1IsBearish, (t: TradeRec) => t.winM1p1Bearish],
  ] as [string, (t: TradeRec) => boolean, (t: TradeRec) => boolean][]) {
    const bYes = mk(), bNo = mk();
    for (const t of all) {
      if (flagFn(t)) add(bYes, t.slPct, winFn(t));
      else           add(bNo,  t.slPct, t.winM1p1Open);
    }
    const delta = wrN(bYes) - wrN(bNo);
    console.log(
      `  ${label.padEnd(20)}  ${String(bYes.n).padStart(6)}  ${wr(bYes).padStart(6)}  ${String(bNo.n).padStart(6)}  ${wr(bNo).padStart(6)}  ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
    );
  }

  // ─── 5. IS vs OOS ─────────────────────────────────────────────────────────

  console.log('\n── 5. IS vs OOS\n');
  console.log('  Escenario                  IS_WR  IS_n   OOS_WR OOS_n  diff');
  console.log('  ' + '─'.repeat(60));

  for (const { label, fn, win } of scenarios2) {
    const is = mk(), oos = mk();
    for (const t of all) {
      if (!fn(t)) continue;
      t.ts < FROM_OOS ? add(is, t.slPct, win(t)) : add(oos, t.slPct, win(t));
    }
    const diff = wrN(is) - wrN(oos);
    const stable = Math.abs(diff) < 5 ? '✓' : Math.abs(diff) < 10 ? '~' : '✗';
    console.log(
      `  ${label.padEnd(26)} ${wr(is).padStart(6)} ${String(is.n).padStart(5)}` +
      `   ${wr(oos).padStart(6)} ${String(oos.n).padStart(5)}  ${stable} (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp)`
    );
  }

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(74));
  console.log(' RESUMEN EJECUTIVO\n');

  const wrM1     = wrN(bM1);
  const wrOpen   = wrN(bM1p1Open);
  const wrMom02  = wrN(bM1p1Mom02);
  const wrMom04  = wrN(bM1p1Mom04);
  const wrM1p2   = wrN(bM1p2);

  console.log(`  M1 close  (H11 techo):    WR=${wrM1.toFixed(1)}%`);
  console.log(`  M1+1 open (Idea C ideal): WR=${wrOpen.toFixed(1)}%  ← mismo que M1 close (sin gap)`);
  console.log(`  M1+1 mom -0.2% (Trigger): WR=${wrMom02.toFixed(1)}%  cobertura=${(nMom02/all.length*100).toFixed(0)}%`);
  console.log(`  M1+1 mom -0.4% (Trigger): WR=${wrMom04.toFixed(1)}%  cobertura=${(nMom04/all.length*100).toFixed(0)}%`);
  console.log(`  M1+2 close (H13 piso):    WR=${wrM1p2.toFixed(1)}%\n`);

  const recov02 = wrMom02 - wrM1p2;
  const recov04 = wrMom04 - wrM1p2;

  if (wrMom02 >= 75 && recov02 >= 20) {
    console.log('  ✅ IDEA C VIABLE — implementar Trigger 1m desde M1:');
    console.log(`     Entrando cuando el precio baja 0.2% en M1+1: WR ${wrMom02.toFixed(1)}% (+${recov02.toFixed(1)}pp vs H13).`);
    console.log('     El Trigger 1m actual puede hacer esto sin cambios de arquitectura.');
    console.log('     → Activar Trigger inmediatamente al detectar M1, sin esperar confirmación de Lupa.');
  } else if (wrMom02 >= 60 && recov02 >= 10) {
    console.log('  ⚠️  IDEA C MEJORA PARCIALMENTE:');
    console.log(`     WR ${wrMom02.toFixed(1)}% — recupera ${recov02.toFixed(1)}pp vs H13 pero no llega al techo H11.`);
    console.log('     Vale implementar si el Trigger filtra bien la entrada.');
  } else {
    console.log('  ❌ IDEA C NO RECUPERA EL EDGE:');
    console.log(`     WR ${wrMom02.toFixed(1)}% — la brecha con H11 (${(wrM1 - wrMom02).toFixed(1)}pp) no se cierra.`);
    console.log('     El movimiento ocurre demasiado rápido — ni el Trigger 1m llega a tiempo.');
    console.log(`     M1+1 open ≈ M1 close (WR ${wrOpen.toFixed(1)}%) confirma: no hay gap que aprovechar.`);
    console.log('     → El edge está en M1 y el sistema necesita CONFIRMAR antes de entrar.');
    console.log('     → Revisar si la confirmación de 1 tick es evitable o si el techo real es ~76%.');
  }

  console.log('\n' + '═'.repeat(74) + '\n');
}

run().catch(console.error);
