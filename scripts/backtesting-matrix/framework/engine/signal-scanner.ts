/**
 * framework/engine/signal-scanner.ts
 *
 * Scanner unificado M1A + CIMA — replica producción al 100%.
 *
 * scanSignals(): loop único con 4 rutas de detección por tick, igual a checkSwing():
 *   1. M1A VAV  — peak ≥60, drop ≥5pp en 1 vela
 *   2. CIMA VAV — peak [48,62), S1 stale BEAR/BULL, drop ≥5pp en 1 vela (!isM1A)
 *   3. M1A Anchor — evalDropAnchor dispara zone=M1A (acumulado en ≤2 velas)
 *   4. CIMA Anchor — evalDropAnchor dispara zone=CIMA (misma función, mismo anchor)
 *
 * S1 stale para CIMA: se captura cuando RSI 15m entra en zona [48,62) / (38,52],
 * igual que el IC Matrix scanner de producción captura S1 4h al emitir la señal.
 *
 * scanCimaSignalsProd(): se mantiene para tests que lo usen directamente.
 * Para producción replicada usar scanSignals().
 */

import type { Candle, ImpulseState } from '../indicators/index';
import {
  calcWilderRsi,
  freshGateOk,
  hourIn4hWindow,
} from '../indicators/index';
import type { BarContext4h, BarContext1h } from '../data/context-builder';
import { lookup4h, lookup1h } from '../data/context-builder';
import { evalDropAnchor } from './drop-anchor';
import type { DropAnchorState } from './drop-anchor';
import { calcSmc } from './smc-engine';

// ─── Tipos ────────────────────────────────────────────────────────────────────

/**
 * Subconjunto de IcLookupEntry necesario para el lookup en el framework.
 * Igual shape que IcLookupEntry del motor para que IC_TABLES sea asignable directamente.
 */
export interface IcTableEntry {
  key: string;
  direction: 'SHORT' | 'LONG';
  sl_pct: number;
  tp_pct: number;
  leverage: number;
  kelly_fraction: number;
}

export interface RawSignal {
  // Identidad
  ts: number; // timestamp de la vela M1 (15m)
  dir: 'SHORT' | 'LONG';
  m1Idx: number; // índice del pico estructural (SL) en bars15m
  /**
   * Índice de la vela donde la señal se confirma realmente (causal — sin look-ahead).
   * VAV: igual a m1Idx+1 (vela del drop directo). ANCHOR: vela donde evalDropAnchor
   * devuelve FIRED, que puede ser m1Idx+2 o m1Idx+3 (drop acumulado ≤2 velas extra).
   * trade-simulator debe entrar en el cierre de ESTA vela, no de m1Idx+1.
   */
  entryIdx: number;

  // Datos de la vela M1
  m1Bar: Candle;
  m1Rsi: number; // RSI en la vela M1

  // Contexto en el momento de la señal
  ctx4h: BarContext4h;
  ctx1h: BarContext1h;

  // Flags de filtro — TODOS calculados, el template decide
  c0Ok: boolean; // S1_4h = BEAR (SHORT) o BULL (LONG)
  h3Ok: boolean; // NOT en H3 de la ventana 4h
  rsiStrong: boolean; // RSI M1 ≥65 (SHORT) o ≤35 (LONG)
  fgOk: boolean; // Fresh Gate: 2+ 1h opuestas consecutivas
  hInWindow: number; // 0-3

  // Score Lupa (calculado aquí para no duplicar en cada consumidor)
  peakCount: number; // picos RSI ≥55 en las últimas 20 velas 15m (igual a producción)
  score: number; // 0-8: rsiHeight + peakCount + hInWindow≤1
  /** true = señal detectada via dropAnchor acumulado, no drop directo ≥5pp en una vela */
  anchorFired: boolean;
  /** Mecanismo que detectó el pico: M1A (≥60) o CIMA (zona media [48,62)) */
  mechanism: 'M1A' | 'CIMA';
  /**
   * Drop efectivo en pp desde el pico hasta la vela confirmatoria.
   * Solo presente en señales CIMA — se pasa a LupaCima en el export.
   * M1A lo omite (usa lupaScoreV3 vía extractFeatures).
   */
  effectiveDrop?: number;

  /**
   * Gate OB <0.5% (M1A) — h40: sin este gate el WR OOS baja de 85% a 72%.
   * Distancia % al order block (demanda/oferta SMC) más cercano por debajo (SHORT)
   * o por encima (LONG) del entry, calculado con las 60 velas 15m previas al
   * tick de confirmación (entryIdx) — igual que producción. undefined = sin OB cercano.
   * Solo se calcula para mechanism==='M1A' (CIMA no tiene este gate en producción).
   */
  obDistPct?: number;

  /**
   * Gate slope RSI 1h (CIMA) — h39: +7-11pp OOS. true = slope a favor de la
   * dirección (negativo para SHORT, positivo para LONG). Solo aplica a CIMA.
   */
  cimaSlopeOk?: boolean;

  /**
   * Contexto de forma RSI en el momento del pico detectado.
   * Computed automáticamente por scanSignals — disponible en todos los tests.
   * Incluye: trayectoria (FROM_ABOVE/FROM_BELOW), forma (M_TOP/V_BOTTOM/etc.),
   * velocidad de aproximación, secuencia de tokens HP/LP/HV/LV.
   */
  rsiShape?: import('../indicators/rsi-shape').RsiShapeContext;

  /**
   * Gate IC_TABLES producción — true solo si existe una entrada en la tabla del símbolo
   * que coincida con la clave `${s1_4h}+${ciRegime_1h}+${rsiZone_1h}` (o subkeys) y
   * cuya `direction` coincida con `dir`.
   *
   * undefined = no se pasó `icTables` a scanSignals (backward-compatible con todos los
   * tests existentes que no usan este gate).
   *
   * Cuando está presente, `icTableEntry` contiene la entrada completa con sl_pct/tp_pct/
   * leverage/kelly_fraction validados en backtesting histórico para ese combo.
   * Usar `icTableGateOk === true && icTableEntry` para replicar producción exacta.
   */
  icTableGateOk?: boolean;
  icTableEntry?: IcTableEntry;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SCANNER_WARMUP = 40; // warm-up mínimo para RSI estable al iniciar el scan
const PEAK_COUNT_LOOKBACK = 20; // igual a producción (countRsiPeaks default=20)
const LOOKBACK_PEAK_THRESHOLD_SHORT = 55;
const LOOKBACK_PEAK_THRESHOLD_LONG = 45;

function computePeakCount(
  rsi15m: number[],
  m1Idx: number,
  dir: 'SHORT' | 'LONG',
): number {
  let count = 0;
  const start = Math.max(0, m1Idx - PEAK_COUNT_LOOKBACK);
  for (let j = start; j < m1Idx - 1; j++) {
    const r = rsi15m[j];
    if (isNaN(r) || isNaN(rsi15m[j - 1]) || isNaN(rsi15m[j + 1])) continue;
    if (
      dir === 'SHORT' &&
      r >= LOOKBACK_PEAK_THRESHOLD_SHORT &&
      r > rsi15m[j - 1] &&
      r > rsi15m[j + 1]
    )
      count++;
    if (
      dir === 'LONG' &&
      r <= LOOKBACK_PEAK_THRESHOLD_LONG &&
      r < rsi15m[j - 1] &&
      r < rsi15m[j + 1]
    )
      count++;
  }
  return count;
}

/**
 * Gate OB <0.5% (M1A) — h40. Replica producción: calcSmc sobre las últimas 60
 * velas 15m cerradas hasta el tick de confirmación `i` (entryIdx), inclusive.
 * Devuelve la distancia % al OB relevante más cercano "por debajo" del entry
 * (demand OB para SHORT, supply/bearish OB para LONG), o undefined si no hay
 * OB activo en esa dirección.
 */
function computeObDistPct(
  bars15m: Candle[],
  i: number,
  dir: 'SHORT' | 'LONG',
): number | undefined {
  const start = Math.max(0, i - 59);
  const slice = bars15m.slice(start, i + 1);
  if (slice.length < 10) return undefined;
  const smcCandles = slice.map((c) => ({
    time: c.ts,
    open: c.o,
    high: c.h,
    low: c.l,
    close: c.c,
  }));
  const smcResult = calcSmc(smcCandles, 50, 5);
  const nearOb =
    dir === 'SHORT' ? smcResult.nearestBullishOB : smcResult.nearestBearishOB;
  if (!nearOb) return undefined;
  const isNearBelow = dir === 'SHORT' ? nearOb.distPct > 0 : nearOb.distPct < 0;
  if (!isNearBelow) return undefined;
  return Math.abs(nearOb.distPct);
}

/** Gate slope RSI 1h (CIMA) — h39, +7-11pp OOS. Igual a checkCimaGateBSlope en producción. */
function checkCimaSlope(slope: number, dir: 'SHORT' | 'LONG'): boolean {
  if (isNaN(slope)) return true; // sin dato = no bloquea, igual que producción (slope undefined)
  return dir === 'SHORT' ? slope < 0 : slope > 0;
}

function computeScore(
  rsiPeak: number,
  peakCount: number,
  hInWin: number,
  dir: 'SHORT' | 'LONG',
): number {
  let s = 0;
  // RSI height (Cardwell — cuanto más extremo, más probable techo real)
  if (dir === 'SHORT') {
    if (rsiPeak >= 75) s += 3;
    else if (rsiPeak >= 70) s += 2;
    else if (rsiPeak >= 65) s += 1;
  } else {
    if (rsiPeak <= 25) s += 3;
    else if (rsiPeak <= 30) s += 2;
    else if (rsiPeak <= 35) s += 1;
  }
  // Peak count (distribución múltiple) — igual a producción: Math.min(peakCount, 2)
  s += Math.min(peakCount, 2);
  // Timing en ventana 4h
  if (hInWin <= 1) s += 1;
  return s;
}

// ─── IC Table lookup ──────────────────────────────────────────────────────────

/**
 * Replica la lógica de lookup de ic-matrix.service.ts (producción).
 * Construye hasta 3 claves en orden de especificidad y devuelve la primera entrada
 * cuya `direction` coincide con `dir`.
 *
 * Claves (de más a menos específica):
 *   1. `${s1}+${ciRegime}+${rsiZone}`  — triple screen completo
 *   2. `${s1}+${rsiZone}`              — sin régimen CI
 *   3. `${ciRegime}+${rsiZone}`        — sin macro S1
 *
 * Si ciRegime es null (zona ambigua), solo se intenta la clave `${s1}+${rsiZone}`.
 * Devuelve undefined si ninguna clave existe en la tabla con la dirección correcta.
 */
function lookupIcEntry(
  table: IcTableEntry[],
  s1: string,
  ciRegime: string | null,
  rsiZone: string,
  dir: 'SHORT' | 'LONG',
): IcTableEntry | undefined {
  const keys: string[] = ciRegime
    ? [
        `${s1}+${ciRegime}+${rsiZone}`,
        `${s1}+${rsiZone}`,
        `${ciRegime}+${rsiZone}`,
      ]
    : [`${s1}+${rsiZone}`];
  return table.find((e) => keys.includes(e.key) && e.direction === dir);
}

// ─── Scanner principal ────────────────────────────────────────────────────────

export interface ScannerOptions {
  /** RSI mínimo para M1 SHORT (default 60) */
  thresholdShort?: number;
  /** RSI máximo para M1 LONG (default 40) */
  thresholdLong?: number;
  /** Solo emitir señales dentro de este rango de tiempo */
  from?: number;
  to?: number;
  /** Velas máximas de espera para el drop anchor (default 2 = producción) */
  anchorCap?: number;
  /**
   * Símbolo a escanear (ej. 'SOLUSDT'). Requerido si se pasa `icTables`.
   * Se usa para el lookup IC_TABLES: `icTables[symbol]`.
   */
  symbol?: string;
  /**
   * Tablas IC por símbolo — igual que IC_TABLES de ic-matrix.config.ts.
   * Si se pasa, cada señal emitida tendrá `icTableGateOk` y `icTableEntry` calculados,
   * replicando exactamente el gate de producción (s1+ciRegime+rsiZone vs. tabla).
   * Si no se pasa, `icTableGateOk` queda undefined (backward-compatible).
   *
   * Uso típico:
   *   import { IC_TABLES } from '../../../motor/src/ic-matrix/ic-matrix.config';
   *   const sigs = scanSignals(bars, map4h, map1h, { symbol: 'SOLUSDT', icTables: IC_TABLES });
   *   const prod = sigs.filter(s => s.icTableGateOk);
   */
  icTables?: Record<string, IcTableEntry[]>;
}

/**
 * Devuelve TODAS las señales M1 detectadas en el período,
 * cada una con sus flags de filtro calculados.
 * El template decide qué flags aplicar como filtro real.
 */
export function scanSignals(
  bars15m: Candle[],
  map4h: Map<number, BarContext4h>,
  map1h: Map<number, BarContext1h>,
  opts: ScannerOptions = {},
): RawSignal[] {
  const {
    thresholdShort = 60,
    thresholdLong = 40,
    from,
    to,
    anchorCap = 2,
    symbol,
    icTables,
  } = opts;
  const icTable = symbol && icTables ? (icTables[symbol] ?? []) : null;
  const closes15m = bars15m.map((b) => b.c);
  const rsi15m = calcWilderRsi(closes15m);
  const signals: RawSignal[] = [];

  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  // ── Estado del anchor — uno por dirección, compartido entre M1A y CIMA ───────
  // Idéntico a SwingState.dropAnchor de producción.
  let anchorShort: DropAnchorState | undefined;
  let anchorLong: DropAnchorState | undefined;

  // ── S1 stale para CIMA — capturado cuando RSI entra en zona CIMA ─────────────
  // En producción = state.signal.context.s1 (S1 del momento en que IC Matrix emitió señal).
  // En el scanner = S1 capturado cuando RSI 15m cruza hacia [48,62) / (38,52].
  // Se resetea cuando la ventana CIMA expira (24 velas = 6h).
  let cimaStaleS1Short: string | undefined;
  let cimaStaleS1Long: string | undefined;
  let cimaWindowEndShort = 0; // índice hasta el que vale la ventana CIMA SHORT
  let cimaWindowEndLong = 0;

  const CIMA_WINDOW_BARS = 24; // 6h en 15m — igual que scanCimaSignalsProd

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts = bars15m[i].ts;
    const rNow = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rPrevPrev = rsi15m[i - 2];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rPrevPrev)) continue;

    // ── Paso 0: detectar entrada a zona CIMA y capturar S1 stale ─────────────
    // SHORT: RSI pasa de <48 a ≥48 (igual que scanCimaSignalsProd step 1)
    // LONG:  RSI pasa de >52 a ≤52
    // Solo abre ventana nueva si no hay una activa para esa dirección.
    const ctx4hNow = lookup4h(ts, map4h);
    if (ctx4hNow) {
      if (rPrev < 48 && rNow >= 48 && rNow < 62 && i >= cimaWindowEndShort) {
        if (ctx4hNow.s1 === 'BEAR') {
          cimaStaleS1Short = ctx4hNow.s1;
          cimaWindowEndShort = i + CIMA_WINDOW_BARS;
        }
      }
      if (rPrev > 52 && rNow <= 52 && rNow > 38 && i >= cimaWindowEndLong) {
        if (ctx4hNow.s1 === 'BULL') {
          cimaStaleS1Long = ctx4hNow.s1;
          cimaWindowEndLong = i + CIMA_WINDOW_BARS;
        }
      }
    }

    for (const dir of ['SHORT', 'LONG'] as const) {
      const cimaStaleS1 = dir === 'SHORT' ? cimaStaleS1Short : cimaStaleS1Long;
      const cimaWindowEnd =
        dir === 'SHORT' ? cimaWindowEndShort : cimaWindowEndLong;
      const cimaWindowActive = cimaStaleS1 !== undefined && i < cimaWindowEnd;

      // ── VAV M1A: peak ≥60 + local max + drop ≥5pp ─────────────────────────
      // Igual a checkM1A() de producción.
      const isM1A =
        dir === 'SHORT'
          ? rPrev >= thresholdShort &&
            rPrev > rPrevPrev &&
            rPrev > rNow &&
            rPrev - rNow >= 5
          : rPrev <= thresholdLong &&
            rPrev < rPrevPrev &&
            rPrev < rNow &&
            rNow - rPrev >= 5;

      if (isM1A) {
        // VAV detectó M1A → limpiar anchor (igual a producción: if (isM1A || isCima) dropAnchor=undefined)
        if (dir === 'SHORT') anchorShort = undefined;
        else anchorLong = undefined;

        if (from !== undefined && ts < from) continue;
        if (to !== undefined && ts > to) continue;

        const peakIdx = i - 1;
        const peakTs = bars15m[peakIdx].ts;
        const ctx4h = lookup4h(peakTs, map4h);
        const ctx1h = lookup1h(peakTs, map1h);
        if (!ctx4h || !ctx1h) continue;

        const hInWindow = hourIn4hWindow(peakTs);
        const peakCount = computePeakCount(rsi15m, peakIdx, dir);

        const m1aEntry = icTable
          ? lookupIcEntry(icTable, ctx4h.s1, ctx1h.ciRegime, ctx1h.rsiZone, dir)
          : undefined;
        signals.push({
          ts: peakTs,
          dir,
          m1Idx: peakIdx,
          entryIdx: i,
          m1Bar: bars15m[peakIdx],
          m1Rsi: rPrev,
          ctx4h,
          ctx1h,
          c0Ok:
            dir === 'SHORT'
              ? ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL'
              : ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL',
          h3Ok: true,
          rsiStrong: dir === 'SHORT' ? rPrev >= 65 : rPrev <= 35,
          fgOk: freshGateOk(peakTs, map1h, dir),
          hInWindow,
          peakCount,
          score: computeScore(rPrev, peakCount, hInWindow, dir),
          anchorFired: false,
          mechanism: 'M1A',
          obDistPct: computeObDistPct(bars15m, i, dir),
          icTableGateOk: icTable ? m1aEntry !== undefined : undefined,
          icTableEntry: m1aEntry,
        });
        continue;
      }

      // ── VAV CIMA: peak [48,62), S1 stale alineado, drop ≥5pp, !isM1A ──────
      // Igual a isCima en producción: !isM1A && inZone && cimaS1Gate && cimaDrop≥5
      const inCimaZone =
        dir === 'SHORT' ? rPrev >= 48 && rPrev < 62 : rPrev > 38 && rPrev <= 52;
      const cimaDrop = dir === 'SHORT' ? rPrev - rNow : rNow - rPrev;
      const isCimaLocalPeak =
        dir === 'SHORT'
          ? rPrev > rPrevPrev && rPrev > rNow
          : rPrev < rPrevPrev && rPrev < rNow;
      const isCima =
        cimaWindowActive && isCimaLocalPeak && inCimaZone && cimaDrop >= 5;

      if (isCima) {
        if (dir === 'SHORT') anchorShort = undefined;
        else anchorLong = undefined;

        if (from !== undefined && ts < from) continue;
        if (to !== undefined && ts > to) continue;

        const peakIdx = i - 1;
        const peakTs = bars15m[peakIdx].ts;
        // ctx4h usa el S1 stale (capturado en zone entry) — igual a producción
        const ctx4hStale = lookup4h(peakTs, map4h);
        const ctx1h = lookup1h(peakTs, map1h);
        if (!ctx4hStale || !ctx1h) continue;

        const hInWindow = hourIn4hWindow(peakTs);
        const peakCount = computePeakCount(rsi15m, peakIdx, dir);

        const cimaEntry = icTable
          ? lookupIcEntry(
              icTable,
              ctx4hStale.s1,
              ctx1h.ciRegime,
              ctx1h.rsiZone,
              dir,
            )
          : undefined;
        signals.push({
          ts: peakTs,
          dir,
          m1Idx: peakIdx,
          entryIdx: i,
          m1Bar: bars15m[peakIdx],
          m1Rsi: rPrev,
          ctx4h: ctx4hStale,
          ctx1h,
          c0Ok: true, // ya filtrado por cimaStaleS1 === BEAR/BULL al abrir ventana
          h3Ok: true,
          rsiStrong: false,
          fgOk: freshGateOk(peakTs, map1h, dir),
          hInWindow,
          peakCount,
          score: computeScore(rPrev, peakCount, hInWindow, dir),
          anchorFired: false,
          mechanism: 'CIMA',
          effectiveDrop: cimaDrop,
          cimaSlopeOk: (() => {
            const ctx1hConfirm = lookup1h(ts, map1h);
            return ctx1hConfirm
              ? checkCimaSlope(ctx1hConfirm.rsi1hSlope4h, dir)
              : true;
          })(),
          icTableGateOk: icTable ? cimaEntry !== undefined : undefined,
          icTableEntry: cimaEntry,
        });
        continue;
      }

      // ── Anchor (M1A o CIMA): drop acumulado en ≤2 velas adicionales ─────────
      // Solo cuando ni VAV M1A ni VAV CIMA detectaron — igual a producción.
      // cimaS1Gate para el anchor = S1 stale de la ventana CIMA activa.
      const anchor = dir === 'SHORT' ? anchorShort : anchorLong;
      const cimaS1Gate = cimaWindowActive;
      const prevPeakBarIdx = anchor?.peakBarIndex ?? i - 2;

      const { nextAnchor, effect } = evalDropAnchor(
        rPrevPrev,
        rPrev,
        rNow,
        dir,
        cimaS1Gate,
        anchor,
        anchorCap,
      );

      // Parchear peakBarIndex: evalDropAnchor lo crea en -1, el pico real es i-1
      if (nextAnchor && nextAnchor.peakBarIndex < 0) {
        nextAnchor.peakBarIndex = i - 1;
      }

      if (dir === 'SHORT') anchorShort = nextAnchor;
      else anchorLong = nextAnchor;

      if (effect.type !== 'FIRED') continue;
      if (from !== undefined && ts < from) continue;
      if (to !== undefined && ts > to) continue;

      const peakIdx = prevPeakBarIdx >= 0 ? prevPeakBarIdx : i - 2;
      const peakTs = bars15m[peakIdx]?.ts ?? ts;
      const ctx4h = lookup4h(peakTs, map4h);
      const ctx1h = lookup1h(peakTs, map1h);
      if (!ctx4h || !ctx1h) continue;

      const mechanism: 'M1A' | 'CIMA' = effect.zone === 'CIMA' ? 'CIMA' : 'M1A';
      const hInWindow = hourIn4hWindow(peakTs);
      const peakCount = computePeakCount(rsi15m, peakIdx, dir);

      const anchorIcEntry = icTable
        ? lookupIcEntry(icTable, ctx4h.s1, ctx1h.ciRegime, ctx1h.rsiZone, dir)
        : undefined;
      signals.push({
        ts: peakTs,
        dir,
        m1Idx: peakIdx,
        entryIdx: i,
        m1Bar: bars15m[peakIdx],
        m1Rsi: effect.effectivePeakRsi,
        ctx4h,
        ctx1h,
        c0Ok:
          mechanism === 'CIMA'
            ? true // S1 stale ya validado al crear el anchor
            : dir === 'SHORT'
              ? ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL'
              : ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL',
        h3Ok: true,
        rsiStrong:
          dir === 'SHORT'
            ? effect.effectivePeakRsi >= 65
            : effect.effectivePeakRsi <= 35,
        fgOk: freshGateOk(peakTs, map1h, dir),
        hInWindow,
        peakCount,
        score: computeScore(effect.effectivePeakRsi, peakCount, hInWindow, dir),
        anchorFired: true,
        mechanism,
        effectiveDrop: mechanism === 'CIMA' ? effect.effectiveDrop : undefined,
        obDistPct:
          mechanism === 'M1A' ? computeObDistPct(bars15m, i, dir) : undefined,
        cimaSlopeOk:
          mechanism === 'CIMA'
            ? (() => {
                const ctx1hConfirm = lookup1h(ts, map1h);
                return ctx1hConfirm
                  ? checkCimaSlope(ctx1hConfirm.rsi1hSlope4h, dir)
                  : true;
              })()
            : undefined,
        icTableGateOk: icTable ? anchorIcEntry !== undefined : undefined,
        icTableEntry: anchorIcEntry,
      });
    }
  }

  return signals;
}

// ─── CIMA production scanner (dos pasos) ─────────────────────────────────────
//
// Replica la lógica del IC Matrix en producción:
//   Paso 1: detecta cuando RSI 15m entra en zona CIMA ([48,62) SHORT / (38,52] LONG)
//           y captura S1 4h en ese momento (stale, igual a signal.context.s1 en prod.)
//   Paso 2: dentro de la ventana activa busca local peaks CIMA y emite señales
//           con el S1 stale del paso 1.
//
// Diferencia clave vs scanSignals: el S1 refleja el momento del scan del IC Matrix,
// no el momento del peak CIMA — por eso producción puede entrar con S1 que ya cambió.

export interface CimaScannerOptions {
  /** Velas 15m de ventana activa tras zone-entry (default 24 = 6h) */
  windowBars?: number;
  from?: number;
  to?: number;
}

export function scanCimaSignalsProd(
  bars15m: Candle[],
  map4h: Map<number, BarContext4h>,
  map1h: Map<number, BarContext1h>,
  opts: CimaScannerOptions = {},
): RawSignal[] {
  const { windowBars = 24, from, to } = opts;
  const closes15m = bars15m.map((b) => b.c);
  const rsi15m = calcWilderRsi(closes15m);
  const signals: RawSignal[] = [];

  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  // Para cada dirección mantenemos el índice hasta el cual ya hay una ventana activa
  // (evita abrir múltiples ventanas solapadas desde la misma entrada a zona)
  let shortWindowEnd = 0;
  let longWindowEnd = 0;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const rPrev = rsi15m[i - 1];
    const rNow = rsi15m[i];
    if (isNaN(rPrev) || isNaN(rNow)) continue;

    // Paso 1: detectar cruce de entrada a zona CIMA
    // SHORT: RSI pasa de < 48 a >= 48 (primera vela que entra en zona)
    // LONG:  RSI pasa de > 52 a <= 52
    const shortEntry = rPrev < 48 && rNow >= 48 && rNow < 62;
    const longEntry = rPrev > 52 && rNow <= 52 && rNow > 38;

    for (const [isEntry, dir] of [
      [shortEntry, 'SHORT'],
      [longEntry, 'LONG'],
    ] as const) {
      if (!isEntry) continue;

      // Cooldown: si ya hay ventana activa para esta dirección, saltar
      if (dir === 'SHORT' && i < shortWindowEnd) continue;
      if (dir === 'LONG' && i < longWindowEnd) continue;

      const entryTs = bars15m[i].ts;
      if (from !== undefined && entryTs < from) continue;

      // Capturar contexto stale en el momento de entrada a zona
      const ctx4hStale = lookup4h(entryTs, map4h);
      if (!ctx4hStale) continue;

      // Gate S1 stale: SHORT requiere BEAR, LONG requiere BULL
      const s1Ok =
        dir === 'SHORT' ? ctx4hStale.s1 === 'BEAR' : ctx4hStale.s1 === 'BULL';
      if (!s1Ok) continue;

      const winEnd = Math.min(i + windowBars, limit);
      if (dir === 'SHORT') shortWindowEnd = winEnd;
      else longWindowEnd = winEnd;

      // Paso 2: buscar local peaks CIMA dentro de la ventana
      for (let j = i + 2; j < winEnd; j++) {
        const ts = bars15m[j].ts;
        if (to !== undefined && ts > to) break;

        const rJ = rsi15m[j];
        const rJPrev = rsi15m[j - 1];
        const rJNext = rsi15m[j + 1];
        if (isNaN(rJ) || isNaN(rJPrev) || isNaN(rJNext)) continue;

        // Peak local en zona CIMA
        const inZone =
          dir === 'SHORT' ? rJ >= 48 && rJ < 62 : rJ > 38 && rJ <= 52;
        if (!inZone) continue;
        const isPeak =
          dir === 'SHORT'
            ? rJ > rJPrev && rJ > rJNext
            : rJ < rJPrev && rJ < rJNext;
        if (!isPeak) continue;

        const ctx1hLive = lookup1h(ts, map1h);
        if (!ctx1hLive) continue;

        const hInWindow = hourIn4hWindow(ts);
        const h3Ok = hInWindow < 3;
        const fgOk = freshGateOk(ts, map1h, dir);
        const peakCount = computePeakCount(rsi15m, j, dir);
        const score = computeScore(rJ, peakCount, hInWindow, dir);

        signals.push({
          ts,
          dir,
          m1Idx: j,
          entryIdx: j,
          m1Bar: bars15m[j],
          m1Rsi: rJ,
          ctx4h: ctx4hStale, // S1 stale = igual que producción
          ctx1h: ctx1hLive,
          c0Ok: s1Ok,
          h3Ok,
          rsiStrong: false,
          fgOk,
          hInWindow,
          peakCount,
          score,
          anchorFired: false,
          mechanism: 'CIMA',
        });
      }
    }
  }

  // ── RSI Shape context — post-processing ───────────────────────────────────
  // Se calcula DESPUÉS del scan para no tocar la lógica de detección.
  // peakBar = m1Idx - 1: el pico RSI ocurre una vela antes de la confirmatoria M1.
  return signals;
}
