/**
 * tests/test-profit/h9-btc-freshgate.ts
 *
 * Pregunta: ¿agrega edge vetar señales cuando BTC tiene 2+ velas 1h consecutivas
 * con S1 opuesto a la dirección de la operación?
 *
 * Regla espejada del FreshGate por símbolo (ya en producción):
 *   SHORT bloqueado si BTC s1_1h_last == BULL && s1_1h_prev == BULL
 *   LONG  bloqueado si BTC s1_1h_last == BEAR && s1_1h_prev == BEAR
 *
 * Métricas clave:
 *   1. WR base (sin veto BTC) vs WR con veto BTC
 *   2. N bloqueado por veto BTC
 *   3. WR de las señales bloqueadas (si WR_bloqueadas < WR_base → el veto es válido)
 *   4. Overlap: ¿cuántas señales bloqueadas por BTC ya estaban bloqueadas por FreshGate símbolo?
 *      Si overlap alto → veto BTC es redundante. Si overlap bajo → capa genuinamente nueva.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h9-btc-freshgate.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import {
  build4hContextMap, build1hContextMap,
  lookup4h, lookup1h,
} from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, calcAtrRatio, freshGateOk,
  calcImpulseArray,
} from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

// ─── Config ──────────────────────────────────────────────────────────────────

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const FROM_RECENT = new Date('2026-03-01T00:00:00Z').getTime();

const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const ev  = (b: Bucket) => {
  if (b.n === 0) return '       -      ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── BTC 1h impulse map ───────────────────────────────────────────────────────
// Para cada timestamp, guardamos el S1 calculado sobre las últimas N velas 1h cerradas.
// Usamos el mismo calcImpulseArray que el motor productivo.

interface BtcImpulsePoint { ts: number; s1: ImpulseState }

function buildBtcImpulseMap(btc1hBars: { ts: number; c: number }[]): Map<number, ImpulseState> {
  const closes = btc1hBars.map(b => b.c);
  const s1Arr  = calcImpulseArray(closes);
  const map    = new Map<number, ImpulseState>();
  for (let i = 0; i < btc1hBars.length; i++) {
    map.set(btc1hBars[i].ts, s1Arr[i]);
  }
  return map;
}

/**
 * Dado el timestamp de una señal 15m, encuentra el S1 de BTC en las últimas
 * 2 velas 1h CERRADAS antes de ese timestamp.
 * Retorna [s1_last, s1_prev] o null si no hay datos suficientes.
 */
function getBtcS1Last2(
  sigTs: number,
  btcS1Map: Map<number, ImpulseState>,
  btc1hTs: number[],
): [ImpulseState, ImpulseState] | null {
  // Buscar las 2 velas 1h que cerraron ANTES de sigTs
  const closed = btc1hTs.filter(t => t < sigTs);
  if (closed.length < 2) return null;
  const last = closed[closed.length - 1];
  const prev = closed[closed.length - 2];
  const s1Last = btcS1Map.get(last);
  const s1Prev = btcS1Map.get(prev);
  if (!s1Last || !s1Prev) return null;
  return [s1Last, s1Prev];
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H9 — BTC FreshGate: ¿agrega edge vetar cuando BTC flipa?');
  console.log(' Regla: SHORT bloqueado si BTC s1_1h últimas 2 = BULL');
  console.log('        LONG  bloqueado si BTC s1_1h últimas 2 = BEAR');
  console.log(' Baseline: Mec A+B+C con FreshGate símbolo (producción actual)');
  console.log(' Período: 2024-06-01 → hoy');
  console.log('═'.repeat(72) + '\n');

  // Cargar BTC 1h una sola vez para todos los símbolos
  process.stdout.write('  Cargando BTC 1h... ');
  const btc1hBars = await fetchCandles('BTCUSDT', '1h', FROM - CTX, TO, false);
  const btcS1Map  = buildBtcImpulseMap(btc1hBars);
  const btc1hTs   = btc1hBars.map(b => b.ts);
  console.log(`${btc1hBars.length} velas\n`);

  // Buckets globales
  const base       = mk();  // todas las señales válidas (producción actual)
  const withBtcFG  = mk();  // señales que pasan además el veto BTC
  const btcBlocked = mk();  // señales bloqueadas SOLO por BTC FreshGate (no por símbolo FG)
  const symBlocked = mk();  // señales bloqueadas por FreshGate símbolo (referencia)
  const bothBlocked = mk(); // bloqueadas por ambos (overlap)

  // Período reciente
  const base_r      = mk();
  const withBtcFG_r = mk();
  const btcBlocked_r = mk();

  // Desglose por dirección
  const base_s = mk(); const withBtcFG_s = mk(); const btcBlocked_s = mk();
  const base_l = mk(); const withBtcFG_l = mk(); const btcBlocked_l = mk();

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const closes = bars15m.map(b => b.c);
    const rsi    = calcWilderRsi(closes);
    const bb     = calcBB(closes);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // S1 1h del propio símbolo — para comparar el FreshGate símbolo con el BTC
    const s1_1h_sym = calcImpulseArray(bars1h.map(b => b.c));
    const sym1hTs   = bars1h.map(b => b.ts);

    function getSymS1Last2(sigTs: number): [ImpulseState, ImpulseState] | null {
      const closed = sym1hTs.filter(t => t < sigTs);
      if (closed.length < 2) return null;
      const iLast = sym1hTs.indexOf(closed[closed.length - 1]);
      const iPrev = sym1hTs.indexOf(closed[closed.length - 2]);
      if (iLast < 0 || iPrev < 0) return null;
      return [s1_1h_sym[iLast], s1_1h_sym[iPrev]];
    }

    // Señales Mec A+B con Lupa
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? r1h <= 55 : r1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    let symN = 0;
    let symBtcBlockedN = 0;
    let symSymBlockedN = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi, bb, atrRatioArr, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const slPct = Math.max(sim.slDistPct, SL_FLOOR);
      const win   = sim.result === 'TP';
      const sigTs = sig.ts;
      const dir   = sig.dir;

      // FreshGate símbolo (espejo exacto del motor)
      const symS1 = getSymS1Last2(sigTs);
      const blockedBySym = symS1
        ? (dir === 'SHORT' ? symS1[0] === 'BULL' && symS1[1] === 'BULL'
                           : symS1[0] === 'BEAR' && symS1[1] === 'BEAR')
        : false;

      // FreshGate BTC
      const btcS1 = getBtcS1Last2(sigTs, btcS1Map, btc1hTs);
      const blockedByBtc = btcS1
        ? (dir === 'SHORT' ? btcS1[0] === 'BULL' && btcS1[1] === 'BULL'
                           : btcS1[0] === 'BEAR' && btcS1[1] === 'BEAR')
        : false;

      // Acumular base (señales que pasan FreshGate símbolo — producción actual)
      if (!blockedBySym) {
        add(base, slPct, win);
        if (dir === 'SHORT') add(base_s, slPct, win);
        else                 add(base_l, slPct, win);
        if (sigTs >= FROM_RECENT) add(base_r, slPct, win);

        if (!blockedByBtc) {
          // Pasa ambos filtros
          add(withBtcFG, slPct, win);
          if (dir === 'SHORT') add(withBtcFG_s, slPct, win);
          else                 add(withBtcFG_l, slPct, win);
          if (sigTs >= FROM_RECENT) add(withBtcFG_r, slPct, win);
        } else {
          // Bloqueada por BTC pero NO por símbolo → capa genuinamente nueva
          add(btcBlocked, slPct, win);
          if (dir === 'SHORT') add(btcBlocked_s, slPct, win);
          else                 add(btcBlocked_l, slPct, win);
          if (sigTs >= FROM_RECENT) add(btcBlocked_r, slPct, win);
          symBtcBlockedN++;
        }
      } else {
        add(symBlocked, slPct, win);
        if (blockedByBtc) add(bothBlocked, slPct, win);
        symSymBlockedN++;
      }

      symN++;
    }

    const btcAddedPct = symN > 0 ? (symBtcBlockedN / (symN - symSymBlockedN) * 100).toFixed(0) : '0';
    console.log(
      `base=${base.n} +BtcFG=${withBtcFG.n}(${wr(withBtcFG)}) btcBlock=${btcBlocked.n}(${wr(btcBlocked)}) symBlock=${symBlocked.n}(${wr(symBlocked)})`
    );
  }

  // ─── Tabla principal ──────────────────────────────────────────────────────

  const wrDiff = base.n > 0 && withBtcFG.n > 0
    ? (withBtcFG.wins / withBtcFG.n - base.wins / base.n) * 100
    : 0;

  const overlapPct = symBlocked.n > 0
    ? (bothBlocked.n / symBlocked.n * 100).toFixed(1)
    : '-';

  const btcNewPct = base.n > 0
    ? (btcBlocked.n / base.n * 100).toFixed(1)
    : '-';

  console.log('\n' + '═'.repeat(72));
  console.log(' TABLA — 2024-06-01 → hoy\n');
  console.log('  Universo              N        WR       EV/trade');
  console.log('  ' + '─'.repeat(54));

  function row(label: string, b: Bucket) {
    console.log(`  ${label.padEnd(21)} ${String(b.n).padStart(6)}   ${wr(b).padStart(6)}   ${ev(b)}`);
  }

  row('Base (prod actual)',   base);
  row('  SHORT',              base_s);
  row('  LONG',               base_l);
  row('+ BTC FreshGate',     withBtcFG);
  row('  SHORT',              withBtcFG_s);
  row('  LONG',               withBtcFG_l);
  console.log('  ' + '─'.repeat(54));
  row('Bloq solo por BTC',   btcBlocked);
  row('  SHORT',              btcBlocked_s);
  row('  LONG',               btcBlocked_l);
  row('Bloq por símbolo FG', symBlocked);
  row('Bloq por ambos',      bothBlocked);

  console.log('\n' + '─'.repeat(72));
  console.log(' PERÍODO RECIENTE — 2026-03-01 → hoy\n');
  row('Base (prod actual)',   base_r);
  row('+ BTC FreshGate',     withBtcFG_r);
  row('Bloq solo por BTC',   btcBlocked_r);

  // ─── Análisis de overlap ──────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(72));
  console.log(' ANÁLISIS\n');

  console.log(`  Señales base (pasan FG símbolo):    ${base.n}`);
  console.log(`  Bloqueadas además por BTC FG:        ${btcBlocked.n} (${btcNewPct}% del base)`);
  console.log(`  Bloqueadas por FG símbolo:           ${symBlocked.n}`);
  console.log(`  Overlap (ambos bloquean):            ${bothBlocked.n} (${overlapPct}% de las bloq. símbolo)`);
  console.log(`  Delta WR base → +BTC FG:             ${wrDiff >= 0 ? '+' : ''}${wrDiff.toFixed(2)}pp`);

  console.log('\n  WR señales que BTC bloquearía:');
  const btcBlockedWr = btcBlocked.n > 0 ? btcBlocked.wins / btcBlocked.n * 100 : 0;
  const baseWr       = base.n > 0 ? base.wins / base.n * 100 : 0;
  console.log(`    WR bloqueadas BTC: ${btcBlockedWr.toFixed(1)}%  vs  WR base: ${baseWr.toFixed(1)}%`);

  if (btcBlockedWr < baseWr - 3) {
    console.log(`    → Las señales que BTC veta tienen WR ${(baseWr - btcBlockedWr).toFixed(1)}pp más bajo.`);
    console.log('    → El veto BTC tiene edge genuino — filtra señales peores.');
  } else if (btcBlockedWr < baseWr) {
    console.log('    → Las señales vetadas son levemente peores — edge marginal.');
    console.log('      Evaluar si el costo en N justifica el gain en WR.');
  } else {
    console.log('    → Las señales vetadas tienen WR similar o mejor que el base.');
    console.log('      El veto BTC no tiene edge — bloquea señales válidas.');
  }

  // ─── Veredicto ────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(72));
  console.log(' VEREDICTO\n');

  const btcPctNum = parseFloat(btcNewPct);
  if (wrDiff >= 1.5 && btcBlockedWr < baseWr - 3) {
    console.log('  ✅ AGREGAR — el veto BTC mejora WR sin ser redundante con FG símbolo.');
    console.log(`     Implementación: en ic-matrix.service.ts, calcular BTC s1_1h_last/prev`);
    console.log(`     y bloquear la señal si ambas = flipTarget, igual que FreshGate símbolo.`);
  } else if (wrDiff >= 0.5) {
    console.log('  ⚠️  MARGINAL — mejora pequeña. Evaluar si el N perdido vale la pena.');
  } else {
    console.log('  ❌ NO AGREGAR — el veto BTC no tiene edge estadístico suficiente.');
  }

  if (btcPctNum < 5) {
    console.log(`  Nota: solo bloquea el ${btcNewPct}% del base — impacto operativo mínimo.`);
  } else if (btcPctNum > 15) {
    console.log(`  Nota: bloquea el ${btcNewPct}% del base — impacto operativo significativo.`);
  }

  console.log('\n' + '═'.repeat(72));
}

run().catch(console.error);
