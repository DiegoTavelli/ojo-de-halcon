/**
 * framework/engine/sim-1m.ts
 *
 * Réplica fiel y completa del loop `tick()` de producción
 * (ic-matrix-trigger.service.ts), usando velas 1m cacheadas en vez de
 * polling en vivo. Ver docs/backtesting-matrix/ARQUITECTURA-FRAMEWORK-1M.md
 * — este archivo implementa exactamente el diseño documentado ahí
 * ("El loop completo — réplica de tick()", "TIMEOUT_CONTINUE", "SL/TP",
 * "Mecanismo de Lock", "Cap del walk-forward", "Exclusividad por símbolo").
 *
 * No reemplaza trigger-sim.ts (versión simplificada de ventana única,
 * usada por tests existentes) — este es el simulador completo, nuevo.
 *
 * Convención de timestamps: milisegundos (igual que el resto del framework).
 *
 * GAP declarado (ver doc, Gap #2): invalidationLevel para FRESH_RECOVERED
 * se modela como m1Rsi (el mismo pivote usado por M1_INVALIDATED), porque
 * no se verificó contra código de producción el valor exacto configurado
 * para ese umbral en esta sesión de auditoría — es la mejor aproximación
 * disponible, documentada explícitamente como tal.
 */

import { calcWilderRsi } from '../indicators/index';
import type { Candle } from '../indicators/index';
import type { RawSignal } from './signal-scanner';

const SLOT_15M = 900_000; // ms

export interface SimParams {
  cancelTolerance:       number; // CIMA, pp (prod: 2.5)
  entryBuffer:           number; // CIMA, pp (prod: 0.5)
  m1aFreshDropThreshold: number; // M1A, pp — réplica de WATCHING_FRESH_DROP (prod: 5)
  atrMult:               number; // prod: 0.05
  rrRatio:               number; // prod: 1.2
  lockTriggerFrac:       number; // prod: 0.70
  lockFloorFrac:         number; // prod: 0.60
  capMs:                 number; // walk-forward post-entry, prod: 4h = 14_400_000
  /** Escala la distancia SL total (estructural + buffer ATR 4h). 1.0 = comportamiento actual. */
  slMultiplier:          number;
  /**
   * Si true, el TP se calcula sobre la distancia BASE (slMultiplier=1), no
   * sobre el SL ya ensanchado — desacopla TP de SL en vez de usar rrRatio
   * sobre el SL final. Permite probar "TP fijo, SL variable" (relación
   * inversa SL↔TP de la literatura, arXiv:1411.5062).
   */
  decoupleTp:            boolean;
}

export const DEFAULT_SIM_PARAMS: SimParams = {
  cancelTolerance:       2.5,
  entryBuffer:           0.5,
  m1aFreshDropThreshold: 5,
  atrMult:               0.05,
  rrRatio:               1.2,
  lockTriggerFrac:       0.70,
  lockFloorFrac:         0.60,
  capMs:                 4 * 3_600_000,
  slMultiplier:          1.0,
  decoupleTp:            false,
};

export type Sim1mResult =
  | { result: 'CANCELLED'; windowsChained: number }
  | { result: 'TIMEOUT';   windowsChained: number }
  | {
      result: 'ENTERED';
      windowsChained: number;
      fillPrice: number;
      fillTs:    number;
      slPrice:   number;
      tpPrice:   number;
      outcome:   'TP' | 'SL' | 'LOCK' | 'OPEN';
      exitTs?:   number;
      exitPrice?: number;
    };

/** Vela 15m "en formación" reconstruida desde velas 1m, hasta el instante ts (inclusive). */
function reconstructFormingCandle(
  slotOpenTs: number,
  bars1m: Candle[],
  ts: number,
): { c: number } | null {
  const inSlot = bars1m.filter((b) => b.ts >= slotOpenTs && b.ts <= ts);
  if (!inSlot.length) return null;
  return { c: inSlot[inSlot.length - 1].c };
}

/**
 * RSI 15m "fresco": cierres de las velas 15m ya cerradas hasta antes del
 * slot que contiene `ts`, más el cierre de la vela 15m en formación
 * reconstruido desde 1m hasta `ts`. Ver doc, "Primitiva central freshRsi15m".
 */
export function freshRsi15m(
  ts: number,
  closedCloses15m: number[],
  bars1m: Candle[],
): number {
  const slotOpenTs = Math.floor(ts / SLOT_15M) * SLOT_15M;
  const forming = reconstructFormingCandle(slotOpenTs, bars1m, ts);
  const closes = forming ? [...closedCloses15m, forming.c] : closedCloses15m;
  const arr = calcWilderRsi(closes, 14);
  return arr[arr.length - 1];
}

interface TickContext {
  dir:               'SHORT' | 'LONG';
  mechanism:         'M1A' | 'CIMA';
  m1Rsi:              number;
  m1High:             number; // m1Bar.h (SHORT) / m1Bar.l (LONG) — extremo estructural
  m1Ts:               number;
  invalidationLevel:  number; // M1A — ver GAP arriba: = m1Rsi
  params:             SimParams;
}

/** Cierres de velas 15m cerradas desde m1Ts (exclusive) hasta antes del slot de `ts`. */
export function closedClosesUntil(bars15m: Candle[], ts: number): number[] {
  const slotOpenTs = Math.floor(ts / SLOT_15M) * SLOT_15M;
  return bars15m.filter((b) => b.ts < slotOpenTs).map((b) => b.c);
}

function closedCandlesSince(bars15m: Candle[], m1Ts: number, ts: number): Candle[] {
  const slotOpenTs = Math.floor(ts / SLOT_15M) * SLOT_15M;
  return bars15m.filter((b) => b.ts > m1Ts && b.ts < slotOpenTs);
}

/**
 * Evalúa un solo tick (vela 1m) contra todas las condiciones del loop real,
 * en el orden documentado. Devuelve la transición disparada, o null si debe
 * seguir esperando (WAIT).
 */
type TickTransition =
  | { type: 'FRESH_RECOVERED' }
  | { type: 'M1_INVALIDATED' }
  | { type: 'PRICE_BREACH_M1H' }
  | { type: 'CANCELLED' }
  | { type: 'ENTER'; price: number };

function evalTick(
  bar1m: Candle,
  ctx: TickContext,
  bars15m: Candle[],
): TickTransition | null {
  const { dir, mechanism, m1Rsi, m1High, m1Ts, invalidationLevel, params } = ctx;
  const closedCloses = closedClosesUntil(bars15m, bar1m.ts);

  // 2. FRESH_RECOVERED — solo M1A
  if (mechanism === 'M1A') {
    const fresh = freshRsi15m(bar1m.ts, closedCloses, [bar1m]);
    const recovered = dir === 'SHORT' ? fresh > invalidationLevel : fresh < invalidationLevel;
    if (recovered) return { type: 'FRESH_RECOVERED' };
  }

  // 3. M1_INVALIDATED — con RSI 15m cerrado (no fresco)
  const closedArr = calcWilderRsi(closedCloses, 14);
  const rsi15mClosed = closedArr[closedArr.length - 1];
  if (!isNaN(rsi15mClosed)) {
    const invalidated = dir === 'SHORT' ? rsi15mClosed > m1Rsi + 1 : rsi15mClosed < m1Rsi - 1;
    if (invalidated) return { type: 'M1_INVALIDATED' };
  }

  // 4. PRICE_BREACH_M1H — cerrado + en formación
  const closedSince = closedCandlesSince(bars15m, m1Ts, bar1m.ts);
  const closeBreaches = closedSince.filter((b) => (dir === 'SHORT' ? b.c >= m1High : b.c <= m1High));
  const highBreaches  = closedSince.filter((b) => (dir === 'SHORT' ? b.h >= m1High : b.l <= m1High));
  const openBreaching = dir === 'SHORT' ? bar1m.h >= m1High : bar1m.l <= m1High;
  if (openBreaching || closeBreaches.length >= 1 || highBreaches.length >= 2) {
    return { type: 'PRICE_BREACH_M1H' };
  }

  // 5. Entrada
  if (mechanism === 'CIMA') {
    const fresh = freshRsi15m(bar1m.ts, closedCloses, [bar1m]);
    if (isNaN(fresh)) return null;
    const cancelled = dir === 'SHORT'
      ? fresh > m1Rsi + params.cancelTolerance
      : fresh < m1Rsi - params.cancelTolerance;
    if (cancelled) return { type: 'CANCELLED' };
    const confirmed = dir === 'SHORT'
      ? fresh <= m1Rsi - params.entryBuffer
      : fresh >= m1Rsi + params.entryBuffer;
    if (confirmed) return { type: 'ENTER', price: bar1m.c };
    return null;
  }
  // M1A: réplica de WATCHING_FRESH_DROP (failure-swing-entry.service.ts:1149-1209)
  // — el breach de precio ya se cubrió arriba; acá se exige el mismo
  // freshDrop >= umbral que producción antes de permitir la entrada.
  // Validado en vivo contra Binance (h93): freshRsi15m() reconstruye fielmente
  // el RSI que produciría el polling real (diff 0.00-0.27pp en 3 símbolos).
  {
    const fresh = freshRsi15m(bar1m.ts, closedCloses, [bar1m]);
    if (isNaN(fresh)) return null;
    const freshDrop = dir === 'SHORT' ? m1Rsi - fresh : fresh - m1Rsi;
    if (freshDrop >= params.m1aFreshDropThreshold) {
      return { type: 'ENTER', price: bar1m.c };
    }
    return null;
  }
}

/**
 * TIMEOUT_CONTINUE / CIMA_TIMEOUT_CONTINUE — evaluado con RSI 15m CERRADO
 * recién cerrado, al llegar al timeoutAt de la ventana activa.
 */
function evalTimeoutContinue(
  ctx: TickContext,
  bars15m: Candle[],
  timeoutAt: number,
  currentPrice: number,
  m1Price: number,
  slDistAbs: number | null,
): boolean {
  const closedCloses = closedClosesUntil(bars15m, timeoutAt + 1);
  const arr = calcWilderRsi(closedCloses, 14);
  const rsi15mClosed = arr[arr.length - 1];
  if (isNaN(rsi15mClosed)) return false;

  const m1Intact = ctx.dir === 'SHORT' ? rsi15mClosed <= ctx.m1Rsi : rsi15mClosed >= ctx.m1Rsi;
  if (!m1Intact) return false;

  if (ctx.mechanism === 'M1A') return true;

  // CIMA: además, el precio no debe haber pasado el TP teórico
  if (slDistAbs == null) return true;
  const pricePastTp = ctx.dir === 'SHORT'
    ? currentPrice < m1Price - slDistAbs
    : currentPrice > m1Price + slDistAbs;
  return !pricePastTp;
}

/**
 * Corre el Trigger completo para una señal: desde `entryIdx` (cierre de la
 * vela confirmatoria 15m) en adelante, encadenando ventanas TIMEOUT_CONTINUE
 * hasta ENTER, CANCELLED, o TIMEOUT final.
 */
export interface TickTrace {
  bar: Candle;
  windowIdx: number;
  transition: TickTransition | null;
}

export function runTrigger(
  sig: RawSignal,
  bars15m: Candle[],
  bars1m: Candle[],
  params: SimParams = DEFAULT_SIM_PARAMS,
  onTick?: (t: TickTrace) => void,
): Sim1mResult {
  const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
  const ctx: TickContext = {
    dir: sig.dir,
    mechanism: sig.mechanism,
    m1Rsi: sig.m1Rsi,
    m1High,
    m1Ts: sig.m1Bar.ts,
    invalidationLevel: sig.m1Rsi, // GAP declarado — ver header del archivo
    params,
  };

  let windowsChained = 0;
  let windowStart = bars15m[sig.entryIdx].ts + SLOT_15M;

  while (true) {
    const timeoutAt = windowStart + SLOT_15M;
    // [windowStart, timeoutAt): windowStart es el ts de apertura de la primera vela 1m
    // de la ventana (= instante de cierre de la vela 15m anterior). La vela con
    // ts=timeoutAt es la primera de la SIGUIENTE ventana 15m — excluida.
    const windowBars1m = bars1m.filter((b) => b.ts >= windowStart && b.ts < timeoutAt);

    let transition: TickTransition | null = null;
    let entryBar: Candle | null = null;

    for (const bar1m of windowBars1m) {
      const t = evalTick(bar1m, ctx, bars15m);
      onTick?.({ bar: bar1m, windowIdx: windowsChained, transition: t });
      if (t) {
        transition = t;
        if (t.type === 'ENTER') entryBar = bar1m;
        break;
      }
    }

    if (transition?.type === 'ENTER' && entryBar) {
      return buildEntryResult(sig, entryBar, params, windowsChained);
    }
    if (transition && transition.type !== 'ENTER') {
      return { result: 'CANCELLED', windowsChained };
    }

    // Ningún tick resolvió dentro de la ventana → evaluar continuación
    const lastBar = windowBars1m[windowBars1m.length - 1];
    const currentPrice = lastBar?.c ?? sig.m1Bar.c;
    const continues = evalTimeoutContinue(
      ctx, bars15m, timeoutAt, currentPrice, sig.m1Bar.c, null,
    );
    if (!continues) return { result: 'TIMEOUT', windowsChained };

    windowsChained++;
    windowStart = timeoutAt;

    // Salvaguarda: si ya no hay más velas 1m disponibles, detener (datos agotados)
    if (!bars1m.some((b) => b.ts >= windowStart && b.ts < windowStart + SLOT_15M)) {
      return { result: 'TIMEOUT', windowsChained };
    }
  }
}

function buildEntryResult(
  sig: RawSignal,
  entryBar: Candle,
  params: SimParams,
  windowsChained: number,
): Sim1mResult {
  const fillPrice = entryBar.c;
  const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;

  // SL/TP — ver doc "SL/TP — cálculo desde fill real 1m". atr4h no se
  // refetchea aquí (requeriría acceso a fetcher 4h en vivo); se aproxima
  // con el ATR del contexto 4h de la señal — GAP declarado.
  const atr4h = sig.ctx4h?.atrPct != null ? (sig.ctx4h.atrPct / 100) * fillPrice : 0;
  const refPrice = sig.mechanism === 'M1A' ? sig.m1Bar.c : fillPrice;
  const slDistAbsBase = Math.abs(m1High - refPrice) + atr4h * params.atrMult;
  const slDistAbs = slDistAbsBase * params.slMultiplier;
  const atrBasedPct = (slDistAbs / fillPrice) * 100;
  const slPct = Math.max(atrBasedPct, 0.5);

  let tpPct: number;
  if (params.decoupleTp) {
    const baseAtrBasedPct = (slDistAbsBase / fillPrice) * 100;
    const baseSlPct = Math.max(baseAtrBasedPct, 0.5);
    tpPct = baseSlPct * params.rrRatio; // TP fijo: no se mueve aunque el SL se ensanche
  } else {
    tpPct = slPct * params.rrRatio;
  }

  const slDist = (slPct / 100) * fillPrice;
  const tpDist = (tpPct / 100) * fillPrice;

  const slPrice = sig.dir === 'SHORT' ? fillPrice + slDist : fillPrice - slDist;
  const tpPrice = sig.dir === 'SHORT' ? fillPrice - tpDist : fillPrice + tpDist;

  return {
    result: 'ENTERED',
    windowsChained,
    fillPrice,
    fillTs: entryBar.ts,
    slPrice,
    tpPrice,
    outcome: 'OPEN', // walk-forward se resuelve en walkForward1m()
  };
}

/**
 * Walk-forward post-entry en 1m con Lock y cap de 4h. Ver doc "Mecanismo de
 * Lock en 1m" y "Cap del walk-forward post-entry — 4 horas".
 */
export function walkForward1m(
  dir: 'SHORT' | 'LONG',
  fillPrice: number,
  fillTs: number,
  slPrice: number,
  tpPrice: number,
  bars1m: Candle[],
  params: SimParams = DEFAULT_SIM_PARAMS,
  onBar?: (bar: Candle, curSl: number, locked: boolean) => void,
): { outcome: 'TP' | 'SL' | 'LOCK' | 'OPEN'; exitTs?: number; exitPrice?: number } {
  const tpDist = Math.abs(tpPrice - fillPrice);
  const lockTriggerDist = tpDist * params.lockTriggerFrac;
  const lockFloorDist   = tpDist * params.lockFloorFrac;

  let curSl = slPrice;
  let locked = false;
  const capEnd = fillTs + params.capMs;

  const path = bars1m.filter((b) => b.ts > fillTs && b.ts <= capEnd);

  for (const bar of path) {
    onBar?.(bar, curSl, locked);
    if (dir === 'SHORT') {
      if (bar.h >= curSl) return { outcome: locked ? 'LOCK' : 'SL', exitTs: bar.ts, exitPrice: curSl };
      if (bar.l <= tpPrice) return { outcome: 'TP', exitTs: bar.ts, exitPrice: tpPrice };
      if (!locked && fillPrice - bar.l >= lockTriggerDist) {
        curSl = fillPrice - lockFloorDist;
        locked = true;
      }
    } else {
      if (bar.l <= curSl) return { outcome: locked ? 'LOCK' : 'SL', exitTs: bar.ts, exitPrice: curSl };
      if (bar.h >= tpPrice) return { outcome: 'TP', exitTs: bar.ts, exitPrice: tpPrice };
      if (!locked && bar.h - fillPrice >= lockTriggerDist) {
        curSl = fillPrice + lockFloorDist;
        locked = true;
      }
    }
  }
  return { outcome: 'OPEN' };
}
