/**
 * failure-swing-entry.service.ts
 *
 * Mecanismo M1-only — Entry Executor para señales IC Matrix.
 * Trackea el RSI 15m buscando picos M1 de agotamiento (Wilder/Cardwell).
 *
 * Flujo:
 *   WAITING_M1            → RSI ≥60 y declina (SHORT) / ≤40 y sube (LONG)
 *   WAITING_M1_CONFIRMATION → 1 tick para confirmar que el pico no fue superado
 *   score ≥7 (v3) → Trigger 1m toma el control
 *   score <7 (SHORT o LONG) → BELOW_THRESHOLD → vuelve a WAITING_M1
 *
 * PPCO rescue (WAITING_PPCO): DESACTIVADO — H13 demostró WR 47.9% con EV negativo.
 * El código está preservado en el handler pero nunca se enruta a esa fase.
 * Ver: scripts/backtesting-matrix/tests/test-profit/h13-ppco-entry-at-m1plus2.ts
 *
 * SL/TP: ATR dinámico 4h × 0.20 (simétrico 1:1 R:R).
 * Capital: sizing Lupa v3 ($25 / $38 / $50 según score).
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor.service';
import { logMechanismTick } from '../ic-matrix.logger';
import { logLupaEvaluation, logM2Confirmed } from '../ic-matrix-user-logger';
import {
  IcMatrixLupaService,
  countRsiPeaks,
} from '../lupa/ic-matrix-lupa.service';
import { IcMatrixLupaMBService } from '../lupa/ic-matrix-lupa-m1b.service';
import { M1B_EXCLUDED_SYMBOLS } from '../ic-matrix.config';
import { IcMatrixTriggerService } from '../trigger/ic-matrix-trigger.service';
import { PeakMemoryService } from '../peak-memory/peak-memory.service';
import {
  calcClvBar,
  checkPpcoGate,
  extractPpcoMetrics,
  countClosedAfterM1,
} from '../post-peak-gate/post-peak-gate';
import type { EntryReadySignal, IcSignal } from '../ic-matrix.types';

// ─── Estado del failure swing por símbolo ────────────────────────────────────

interface SwingState {
  signal: IcSignal;
  m1Rsi: number;
  m1Price: number;
  /** High de la vela M1 — para calcular SL estructural */
  m1High: number;
  pullbackRsi: number;
  pullbackPrice: number;
  phase:
    | 'WAITING_M1'
    | 'WAITING_M1_CONFIRMATION'
    | 'WAITING_PULLBACK'
    | 'WAITING_M2'
    | 'WAITING_BREAK'
    | 'WAITING_PPCO';
  /** Score Lupa calculado al detectar M1 */
  lupaScore: number;
  /** true = score ≥ 4, entrar en M1 sin esperar M2 */
  enterOnM1: boolean;
  /** Ratio de capital Lupa (0.5/0.75/1.0 × max_capital_usd) */
  lupaCapitalRatio: number;
  /** Ticks acumulados en WAITING_M1 (1 tick = 60s) */
  m1WaitTicks: number;
  /** RSI extremo visto en WAITING_M1: máximo para SHORT, mínimo para LONG */
  m1RsiExtreme: number;
  /** RSI del pico ya evaluado por Lupa con BELOW_THRESHOLD — evita re-evaluar el mismo pico */
  lastEvaluatedPeakRsi?: number;
  /** Último RSI cerrado visto en WAITING_M1 — para exponer al endpoint de estado */
  lastTickRsi?: number;
  /** RSI de la vela anterior al último tick */
  lastTickPrevRsi?: number;
  /** Mecanismo que detectó M1: A (pico ≥60) o B (pico 55-60 + rsi1h gate) */
  m1Mechanism?: 'A' | 'B';
  /**
   * Ring buffer RSI 15m al momento del M1 — últimos 20 valores cerrados.
   * Persiste en pending.json para trazabilidad y generación de fixtures de test.
   * Índice [-1] = currentRsi, [-2] = prevRsi (pico M1), [-3] = prevPrevRsi.
   */
  m1RsiWindow?: number[];
  /**
   * PPCO rescue — contexto del pico BELOW_THRESHOLD esperando evaluación post-peak.
   * Solo activo en fase WAITING_PPCO (SHORT únicamente).
   */
  ppcoM1CandleTs?: number; // timestamp en segundos de la vela M1 (para localizar en fetches futuros)
  ppcoSlDistAbs?: number; // SL distance calculado al momento del M1
}

// ─── Helpers de indicadores ───────────────────────────────────────────────────

/** Devuelve array RSI completo (Wilder, period=14) */
export function calcRsiArray(closes: number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return out;
  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

/** EMA exponencial */
function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

/**
 * MACD histogram (12-26-9) — devuelve el array completo.
 * hist = macdLine - signalLine
 */
function calcMacdHist(closes: number[]): number[] {
  const m12 = ema(closes, 12);
  const m26 = ema(closes, 26);
  const line = m12.map((v, i) => v - m26[i]);
  const sig = ema(line, 9);
  return line.map((v, i) => v - sig[i]);
}

// ─── Detección M1 — funciones puras exportadas para testing ──────────────────

export interface M1Input {
  prevPrevRsi: number;
  prevRsi: number;
  currentRsi: number;
  direction: 'SHORT' | 'LONG';
}

export interface M1BInput extends M1Input {
  rsi1hAtSignal: number;
  s1AtSignal: 'BULL' | 'BEAR' | 'NEUTRAL';
}

/** Condición M1-A: pico RSI15m ≥60 (SHORT) / ≤40 (LONG) con drop ≥5pp */
export function checkM1A({
  prevPrevRsi,
  prevRsi,
  currentRsi,
  direction,
}: M1Input): boolean {
  return direction === 'SHORT'
    ? prevRsi >= 60 &&
        prevRsi > prevPrevRsi &&
        currentRsi < prevRsi &&
        prevRsi - currentRsi >= 5
    : prevRsi <= 40 &&
        prevRsi < prevPrevRsi &&
        currentRsi > prevRsi &&
        currentRsi - prevRsi >= 5;
}

/**
 * Condición M1-B: pico RSI15m [52,60) (SHORT) / (40,48] (LONG) con gates rsi1h y S1.
 *
 * Cambios vs versión anterior (h24–h29):
 *   - Floor bajado de 55 a 52 (validado en h26–h27: OOS estable hasta 52)
 *   - rsi1h gate: ≤55 → ≤50 (solo rsi1h muy bajista = edge real)
 *   - S1 gate: BEAR o NEUTRAL → solo BEAR (NEUTRAL añadía ruido sin edge)
 *
 * Nota: el gate barsSinceFlip≤5 se verifica en checkSwing() post-fetchLupaFeatures,
 * no aquí, porque requiere datos 4h que aún no están disponibles en este punto.
 */
export function checkM1B({
  prevPrevRsi,
  prevRsi,
  currentRsi,
  direction,
  rsi1hAtSignal,
  s1AtSignal,
}: M1BInput): boolean {
  if (checkM1A({ prevPrevRsi, prevRsi, currentRsi, direction })) return false;
  const rsi1hGate =
    direction === 'SHORT' ? rsi1hAtSignal <= 50 : rsi1hAtSignal >= 50;
  const s1Gate =
    direction === 'SHORT' ? s1AtSignal === 'BEAR' : s1AtSignal === 'BULL';
  if (!rsi1hGate || !s1Gate) return false;
  return direction === 'SHORT'
    ? prevRsi >= 52 &&
        prevRsi < 60 &&
        prevRsi > prevPrevRsi &&
        currentRsi < prevRsi &&
        prevRsi - currentRsi >= 5
    : prevRsi > 40 &&
        prevRsi <= 48 &&
        prevRsi < prevPrevRsi &&
        currentRsi > prevRsi &&
        currentRsi - prevRsi >= 5;
}

/**
 * Calcula el S1 (impulso Elder/IC Matrix) de la última vela cerrada.
 * BULL si EMA13 sube Y MACD hist sube. BEAR si ambos bajan. Resto NEUTRAL.
 */
function calcS1Last(closes: number[]): 'BULL' | 'BEAR' | 'NEUTRAL' {
  if (closes.length < 35) return 'NEUTRAL';
  const e13 = ema(closes, 13);
  const hist = calcMacdHist(closes);
  const last = closes.length - 1;
  const bullE = e13[last] > e13[last - 1];
  const bullH = hist[last] > hist[last - 1];
  if (bullE && bullH) return 'BULL';
  if (!bullE && !bullH) return 'BEAR';
  return 'NEUTRAL';
}

/**
 * Cuántas barras 4h consecutivas lleva en el mismo régimen S1.
 * Itera hacia atrás sobre el array de closes 4h.
 */
function calcBarsSinceFlip(closes4h: number[]): number {
  if (closes4h.length < 35) return 0;
  // Calculamos S1 para cada barra reciente de forma incremental
  // Miramos las últimas 50 barras máx para no calcular toda la historia
  const N = Math.min(closes4h.length, 50 + 35);
  const window = closes4h.slice(-N);
  const s1History: string[] = [];
  for (let i = 35; i <= window.length; i++) {
    s1History.push(calcS1Last(window.slice(0, i)));
  }
  const current = s1History[s1History.length - 1];
  let count = 0;
  for (let j = s1History.length - 2; j >= 0; j--) {
    if (s1History[j] === current) count++;
    else break;
  }
  return count;
}

/** ATR Wilder de 14 períodos, devuelve el último valor */
function calcAtr14(highs: number[], lows: number[], closes: number[]): number {
  const n = closes.length;
  if (n < 15) return (highs[n - 1] - lows[n - 1]) * 1.5;
  const tr0 = highs[0] - lows[0];
  let atr = tr0;
  for (let i = 1; i <= 14; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
    atr += tr;
  }
  atr /= 14;
  for (let i = 15; i < n; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
    atr = (atr * 13 + tr) / 14;
  }
  return atr;
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class FailureSwingEntryService {
  private readonly logger = new Logger(FailureSwingEntryService.name);

  private readonly activePolls = new Map<
    string,
    ReturnType<typeof setInterval>
  >();
  private readonly swingStates = new Map<string, SwingState>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly lupa: IcMatrixLupaService,
    private readonly lupaM1B: IcMatrixLupaMBService,
    private readonly trigger: IcMatrixTriggerService,
    private readonly peakMemory: PeakMemoryService,
    @Inject(forwardRef(() => EntryExecutorService))
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  startTracking(
    signal: IcSignal,
    restoredState?: {
      phase: SwingState['phase'];
      m1Rsi: number;
      m1Price: number;
      m1High: number;
      pullbackRsi: number;
      pullbackPrice: number;
      lupaScore: number;
      enterOnM1: boolean;
      lupaCapitalRatio: number;
      ppcoM1CandleTs?: number;
      ppcoSlDistAbs?: number;
      lastEvaluatedPeakRsi?: number;
    },
  ): void {
    if (this.activePolls.has(signal.symbol)) return;

    const restored = restoredState != null;
    this.logger.log(
      `[FAILURE_SWING] ${signal.symbol}: ${restored ? 'restaurando' : 'iniciando'} tracking ${signal.direction}`,
    );

    this.swingStates.set(signal.symbol, {
      signal,
      m1Rsi:
        restoredState?.phase === 'WAITING_M1' ? 0 : (restoredState?.m1Rsi ?? 0),
      m1Price:
        restoredState?.phase === 'WAITING_M1'
          ? 0
          : (restoredState?.m1Price ?? 0),
      m1High:
        restoredState?.phase === 'WAITING_M1'
          ? 0
          : (restoredState?.m1High ?? 0),
      pullbackRsi: restoredState?.pullbackRsi ?? 0,
      pullbackPrice: restoredState?.pullbackPrice ?? 0,
      phase: restoredState?.phase ?? 'WAITING_M1',
      lupaScore: restoredState?.lupaScore ?? 0,
      enterOnM1: restoredState?.enterOnM1 ?? false,
      lupaCapitalRatio: restoredState?.lupaCapitalRatio ?? 0.5,
      ppcoM1CandleTs: restoredState?.ppcoM1CandleTs,
      ppcoSlDistAbs: restoredState?.ppcoSlDistAbs,
      lastEvaluatedPeakRsi: restoredState?.lastEvaluatedPeakRsi,
      m1WaitTicks: 0,
      m1RsiExtreme: signal.direction === 'SHORT' ? 0 : 100,
    });

    const handle = setInterval(
      () => void this.checkSwing(signal.symbol),
      60_000,
    );
    this.activePolls.set(signal.symbol, handle);
    void this.checkSwing(signal.symbol);
  }

  /** Expone el estado del swing para persistencia */
  getSwingState(
    symbol: string,
  ):
    | Pick<
        SwingState,
        | 'phase'
        | 'm1Rsi'
        | 'm1Price'
        | 'm1High'
        | 'pullbackRsi'
        | 'pullbackPrice'
        | 'lupaScore'
        | 'enterOnM1'
        | 'lupaCapitalRatio'
        | 'ppcoM1CandleTs'
        | 'ppcoSlDistAbs'
        | 'lastEvaluatedPeakRsi'
      >
    | undefined {
    const s = this.swingStates.get(symbol);
    if (!s) return undefined;
    return {
      phase: s.phase,
      m1Rsi: s.m1Rsi,
      m1Price: s.m1Price,
      m1High: s.m1High,
      pullbackRsi: s.pullbackRsi,
      pullbackPrice: s.pullbackPrice,
      lupaScore: s.lupaScore,
      enterOnM1: s.enterOnM1,
      lupaCapitalRatio: s.lupaCapitalRatio,
      ppcoM1CandleTs: s.ppcoM1CandleTs,
      ppcoSlDistAbs: s.ppcoSlDistAbs,
      lastEvaluatedPeakRsi: s.lastEvaluatedPeakRsi,
    };
  }

  /** Expone el estado de todos los swings activos para el endpoint /ic-matrix/status */
  getAllSwingStates(): Map<
    string,
    {
      phase: string;
      m1Rsi: number;
      lupaScore: number;
      lupaCapitalRatio: number;
      mechanism: string;
      direction: string;
      currentRsi?: number;
      prevRsi?: number;
      lastEvaluatedPeakRsi?: number;
      rsi1hAtSignal?: number;
      s1AtSignal?: string;
      mecC?: {
        peakRsi: number;
        dropMin: number;
        dropValidated: boolean;
        expiresAt: number;
        ageMs: number;
      } | null;
    }
  > {
    const out = new Map<
      string,
      {
        phase: string;
        m1Rsi: number;
        lupaScore: number;
        lupaCapitalRatio: number;
        mechanism: string;
        direction: string;
        currentRsi?: number;
        prevRsi?: number;
        lastEvaluatedPeakRsi?: number;
        rsi1hAtSignal?: number;
        s1AtSignal?: string;
        mecC?: {
          peakRsi: number;
          dropMin: number;
          dropValidated: boolean;
          expiresAt: number;
          ageMs: number;
        } | null;
      }
    >();
    for (const [symbol, s] of this.swingStates) {
      out.set(symbol, {
        phase: s.phase,
        m1Rsi: s.m1Rsi,
        lupaScore: s.lupaScore,
        lupaCapitalRatio: s.lupaCapitalRatio,
        mechanism: s.signal.lookup.entryMechanism,
        direction: s.signal.direction,
        currentRsi: s.lastTickRsi,
        prevRsi: s.lastTickPrevRsi,
        lastEvaluatedPeakRsi: s.lastEvaluatedPeakRsi,
        rsi1hAtSignal: s.signal.context.rsi1h,
        s1AtSignal: s.signal.context.s1,
        mecC: this.peakMemory.getMecCDisplay(symbol, s.signal.direction),
      });
    }
    return out;
  }

  stopTracking(symbol: string): void {
    const handle = this.activePolls.get(symbol);
    if (handle) {
      clearInterval(handle);
      this.activePolls.delete(symbol);
      this.swingStates.delete(symbol);
      this.logger.log(`[FAILURE_SWING] ${symbol}: tracking detenido`);
    }
  }

  private async checkSwing(symbol: string): Promise<void> {
    const state = this.swingStates.get(symbol);
    if (!state) return;

    try {
      const candles = await this.fetcher.symKlines(symbol, '15m', 60);
      if (candles.length < 20) return;

      const closes = candles.map((c) => c.c);
      const { direction } = state.signal;

      // ── WAITING_M1 — buscar M1: RSI ≥60 y declinando ────────────────────────
      if (state.phase === 'WAITING_M1') {
        // Excluir la vela en formación — usar solo velas cerradas
        const closedCloses = closes.slice(0, -1);
        const rsiArr = calcRsiArray(closedCloses);
        const last = rsiArr.length - 1;
        const currentRsi = rsiArr[last];
        const prevRsi = rsiArr[last - 1];
        const prevPrevRsi = rsiArr[last - 2];
        const currentPrice = candles[candles.length - 2].c;
        const currentHigh = candles[candles.length - 2].h;
        const currentLow = candles[candles.length - 2].l;

        // Actualizar dropMin del peak activo en PeakMemory (si lo hay).
        // Se llama siempre, antes de cualquier evaluación — no importa si hay M1 o no.
        this.peakMemory.updateDrop(symbol, direction, currentRsi);

        // ── Mec C: prioridad máxima sobre M1A y M1B ─────────────────────────
        // Un pico local en [52,60) con Peak1≥60 activo (drop≤48) siempre dispara
        // Mec C, independientemente de si también calificaría como M1B.
        // Esto garantiza que el ciclo Peak1→caída→Peak2 Cardwell sea completo.
        {
          const isLocalPeak =
            direction === 'SHORT'
              ? prevRsi > prevPrevRsi && prevRsi > currentRsi
              : prevRsi < prevPrevRsi && prevRsi < currentRsi;

          if (
            isLocalPeak &&
            this.peakMemory.isWeakRecovery(symbol, direction, prevRsi)
          ) {
            const peakBar2 = candles[candles.length - 3];
            const peak2High = direction === 'SHORT' ? peakBar2.h : peakBar2.l;

            // Consumir peak antes de activar Trigger — evita doble disparo
            this.peakMemory.consumePeak(symbol, direction, prevRsi);

            const slDistAbs = await this.calcSlDistAbs(
              symbol,
              peak2High,
              currentPrice,
            );

            // Detener poll 15m — el Trigger 1m toma el control
            const pollHandle = this.activePolls.get(symbol);
            if (pollHandle) {
              clearInterval(pollHandle);
              this.activePolls.delete(symbol);
            }

            this.trigger.startTracking({
              signal: state.signal,
              m1Rsi: prevRsi,
              m1High: peak2High,
              m1Price: currentPrice,
              lupaScore: 0,
              lupaCapitalRatio: 0.5,
              slDistAbs,
              mechanism: 'WEAK_RECOVERY',
            });
            return;
          }
        }

        // ── Detección M1: dos paths (Mec C ya descartado arriba) ────────────
        const m1Base = { prevPrevRsi, prevRsi, currentRsi, direction };
        const isM1A = checkM1A(m1Base);
        // M1B: pico [52,60) + rsi1h≤50 + BEAR solo.
        // Validado h24–h29: OOS=84.6% (score≥5), floor en 52 confirmado en h27.
        const isM1B = checkM1B({
          ...m1Base,
          rsi1hAtSignal: state.signal.context.rsi1h,
          s1AtSignal: state.signal.context.s1,
        });

        const isM1 = isM1A || isM1B;
        const m1Mechanism: 'A' | 'B' = isM1B ? 'B' : 'A';

        if (!isM1) {
          // RSI zone exit: si en 2h el RSI nunca llegó a la zona media (50), la
          // oportunidad se consumió — el precio se movió sin generar el pico M1.
          state.m1WaitTicks += 1;
          if (direction === 'SHORT') {
            if (currentRsi > state.m1RsiExtreme)
              state.m1RsiExtreme = currentRsi;
          } else {
            if (currentRsi < state.m1RsiExtreme)
              state.m1RsiExtreme = currentRsi;
          }
          if (state.m1WaitTicks >= 120) {
            const reachedMidzone =
              direction === 'SHORT'
                ? state.m1RsiExtreme >= 50
                : state.m1RsiExtreme <= 50;
            if (!reachedMidzone) {
              this.logger.log(
                `[${symbol}] RSI zone exit: 2h sin llegar a zona media ` +
                  `(extremo visto: ${state.m1RsiExtreme.toFixed(1)}) — oportunidad consumida`,
              );
              this.entryExecutor.onRsiZoneReset(symbol);
              return;
            }
            // Llegó a la zona media pero no al extremo → dar otras 2h
            state.m1WaitTicks = 0;
            state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
          }

          // Mostrar distancia a zona A (60) y si B es posible (52 + rsi1h≤50 + BEAR)
          const rsi1hForLog = state.signal.context.rsi1h;
          const bGateActive =
            direction === 'SHORT' ? rsi1hForLog <= 50 : rsi1hForLog >= 50;
          const s1ForLog = state.signal.context.s1;
          const s1OkForB =
            direction === 'SHORT' ? s1ForLog === 'BEAR' : s1ForLog === 'BULL';
          const thresholdLabel =
            direction === 'SHORT'
              ? bGateActive && s1OkForB
                ? '≥52 [B: rsi1h≤50+BEAR ✓]'
                : bGateActive
                  ? '≥60 [B bloq: S1≠BEAR]'
                  : '≥60'
              : bGateActive && s1OkForB
                ? '≤48 [B: rsi1h≥50+BULL ✓]'
                : bGateActive
                  ? '≤40 [B bloq: S1≠BULL]'
                  : '≤40';
          const trend =
            direction === 'SHORT'
              ? currentRsi > prevRsi
                ? `▲ subiendo (${(currentRsi - prevRsi).toFixed(1)}pp)`
                : `▼ bajando (${(prevRsi - currentRsi).toFixed(1)}pp)`
              : currentRsi < prevRsi
                ? `▼ bajando (${(prevRsi - currentRsi).toFixed(1)}pp)`
                : `▲ subiendo (${(currentRsi - prevRsi).toFixed(1)}pp)`;
          const targetZone =
            direction === 'SHORT'
              ? bGateActive && s1OkForB
                ? 52
                : 60
              : bGateActive && s1OkForB
                ? 48
                : 40;
          const distToThreshold =
            direction === 'SHORT'
              ? currentRsi >= targetZone
                ? `en zona (${currentRsi.toFixed(1)}≥${targetZone})`
                : `faltan ${(targetZone - currentRsi).toFixed(1)}pp → ${targetZone}`
              : currentRsi <= targetZone
                ? `en zona (${currentRsi.toFixed(1)}≤${targetZone})`
                : `faltan ${(currentRsi - targetZone).toFixed(1)}pp → ${targetZone}`;
          state.lastTickRsi = currentRsi;
          state.lastTickPrevRsi = prevRsi;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `[${direction}] Esperando M1 (RSI ${thresholdLabel} declinando) | RSI=${currentRsi.toFixed(1)} ${trend} | ${distToThreshold}`,
            `prev=${prevRsi.toFixed(1)} | precio=$${currentPrice}`,
          );
          return;
        }

        // Guard: si este pico ya fue evaluado (mismo o más débil que el último evaluado), no llamar Lupa de nuevo.
        // Evita re-evaluar el mismo pico cada 60s mientras no cierra una nueva vela 15m.
        const lastPeak = state.lastEvaluatedPeakRsi;
        const isSameOrWeakerPeak =
          lastPeak != null &&
          (direction === 'SHORT' ? prevRsi <= lastPeak : prevRsi >= lastPeak);
        if (isSameOrWeakerPeak) {
          state.lastTickRsi = currentRsi;
          state.lastTickPrevRsi = prevRsi;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `BELOW_THRESHOLD (pico=${prevRsi.toFixed(1)} ya evaluado, esperando pico > ${lastPeak.toFixed(1)})`,
            `RSI=${currentRsi.toFixed(1)}`,
          );
          return;
        }

        // M1 detectado — el pico real es prevRsi (la vela i-1), no currentRsi (la vela confirmatoria)
        const peakCount = countRsiPeaks(rsiArr, direction);
        const peakBar = candles[candles.length - 3]; // vela del pico (i-1)
        const ts = peakBar.ts * 1000;
        const hInWindow = Math.floor(
          (ts - Math.floor(ts / 14_400_000) * 14_400_000) / 3_600_000,
        );

        // Features v3 — calculados sobre la vela del pico
        const m1Bar = peakBar;
        const range = m1Bar.h - m1Bar.l;
        const wickRatio =
          range > 0
            ? direction === 'SHORT'
              ? (m1Bar.h - Math.max(m1Bar.o, m1Bar.c)) / range
              : (Math.min(m1Bar.o, m1Bar.c) - m1Bar.l) / range
            : 0;
        const rsiSlope3 =
          rsiArr.length >= 4 ? (prevRsi - rsiArr[last - 3]) / 3 : undefined;

        // Features que requieren fetch 4h + 1h (paralelo)
        const lupaFeatures = await this.fetchLupaFeatures(symbol);

        // ── Gate barsSinceFlip≤5 para M1B (validado h25) ────────────────────
        // Si el régimen BEAR lleva más de 5 barras 4h, el edge de M1B desaparece.
        // 1000PEPEUSDT excluido del mecanismo M1B: OOS=60% en todos los thresholds.
        if (isM1B) {
          const flip = lupaFeatures.barsSinceFlip4h ?? 99;
          if (flip > 5 || M1B_EXCLUDED_SYMBOLS.has(symbol)) {
            state.lastEvaluatedPeakRsi = prevRsi;
            state.m1Rsi = 0;
            state.m1Price = 0;
            state.m1High = 0;
            const reason = flip > 5 ? `flip=${flip}>5` : 'símbolo excluido M1B';
            logMechanismTick(
              symbol,
              'FAILURE_SWING',
              `M1-B descartado (${reason}) — esperando M1-A ≥60`,
              `RSI=${currentRsi.toFixed(1)} prev=${prevRsi.toFixed(1)}`,
            );
            state.phase = 'WAITING_M1';
            state.m1WaitTicks = 0;
            state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
            return;
          }
        }

        // ── Evaluar Lupa según mecanismo ─────────────────────────────────────
        const lupaThreshold = isM1B ? 6 : 7;

        if (isM1B) {
          const m1bResult = this.lupaM1B.evaluate({
            rsiPeak: prevRsi,
            direction,
            hInWindow,
            rsi1h: state.signal.context.rsi1h,
            barsSinceFlip4h: lupaFeatures.barsSinceFlip4h ?? 5,
            wickRatio,
            macdHistSlope4h: lupaFeatures.macdHistSlope4h,
            macdHistSlope1h: lupaFeatures.macdHistSlope1h,
          });

          state.m1Rsi = prevRsi;
          state.m1Price = peakBar.c;
          state.m1High = direction === 'SHORT' ? peakBar.h : peakBar.l;
          state.lupaScore = m1bResult.score;
          state.enterOnM1 = m1bResult.enterOnM1;
          state.lupaCapitalRatio = m1bResult.capitalRatio;
          state.m1Mechanism = m1Mechanism;
          state.m1RsiWindow = rsiArr
            .slice(-20)
            .map((v) => Math.round(v * 100) / 100);

          this.logger.log(
            `[FAILURE_SWING] ${symbol} M1-B score=${m1bResult.score} (>${lupaThreshold}=${m1bResult.enterOnM1}) ` +
              `rsi1h=${state.signal.context.rsi1h.toFixed(1)} flip=${lupaFeatures.barsSinceFlip4h ?? '?'} ` +
              `wick=${wickRatio?.toFixed(2) ?? '?'} macd=${m1bResult.breakdown.macdScore} ` +
              `breakdown: rsi1h=${m1bResult.breakdown.rsi1hScore} flip=${m1bResult.breakdown.flipScore} ` +
              `zone=${m1bResult.breakdown.peakZoneScore} timing=${m1bResult.breakdown.timingScore} ` +
              `wick=${m1bResult.breakdown.wickScore} macdA=${m1bResult.breakdown.macdScore}`,
          );

          if (m1bResult.enterOnM1) {
            state.phase = 'WAITING_M1_CONFIRMATION';
            logMechanismTick(
              symbol,
              'FAILURE_SWING',
              `M1-B confirmado (score=${m1bResult.score}) — esperando 1 tick para descartar sub-pico`,
              `RSI=${currentRsi.toFixed(1)} prev=${prevRsi.toFixed(1)}`,
            );
            return;
          }

          state.lastEvaluatedPeakRsi = prevRsi;
          state.m1Rsi = 0;
          state.m1Price = 0;
          state.m1High = 0;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `BELOW_THRESHOLD M1-B (score=${m1bResult.score} <${lupaThreshold}) — esperando M1-A ≥60 o M1-B más fuerte`,
            `RSI=${currentRsi.toFixed(1)} prev=${prevRsi.toFixed(1)}`,
          );
          state.phase = 'WAITING_M1';
          state.m1WaitTicks = 0;
          state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
          return;
        }

        // ── M1-A: Lupa v3 ────────────────────────────────────────────────────
        const lupaResult = this.lupa.evaluate({
          rsiPeak: prevRsi,
          direction,
          peakCount,
          hInWindow,
          rsiSlope3,
          wickRatio,
          rsi1h: state.signal.context.rsi1h,
          ...lupaFeatures,
        });

        state.m1Rsi = prevRsi;
        state.m1Price = peakBar.c;
        state.m1High = direction === 'SHORT' ? peakBar.h : peakBar.l;
        state.lupaScore = lupaResult.score;
        state.enterOnM1 = lupaResult.enterOnM1;
        state.lupaCapitalRatio = lupaResult.capitalRatio as number;
        state.m1Mechanism = m1Mechanism;
        state.m1RsiWindow = rsiArr
          .slice(-20)
          .map((v) => Math.round(v * 100) / 100);

        logLupaEvaluation({
          symbol,
          direction,
          rsiPeak: prevRsi,
          peakCount,
          hInWindow,
          rsiSlope3,
          wickRatio,
          ...lupaFeatures,
          breakdown: lupaResult.breakdown,
          score: lupaResult.score,
          capitalRatio: lupaResult.capitalRatio,
          conviction: lupaResult.conviction,
          enterOnM1: lupaResult.enterOnM1,
          mechanism: m1Mechanism,
        });

        // Registrar Peak1 para Mec C siempre que sea M1-A (RSI ≥60), independiente
        // del score Lupa. El patrón geométrico es válido aunque Lupa no apruebe entrar:
        // si el precio hace un Peak2 débil después, Mec C puede disparar igual.
        if (m1Mechanism === 'A') {
          this.peakMemory.recordPeak(
            symbol,
            direction,
            prevRsi,
            peakBar.ts * 1000,
          );
        }

        if (lupaResult.enterOnM1) {
          state.phase = 'WAITING_M1_CONFIRMATION';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M1-${m1Mechanism} confirmado (score=${lupaResult.score}) — esperando 1 tick para descartar sub-pico`,
            `RSI=${currentRsi.toFixed(1)} prev=${prevRsi.toFixed(1)}`,
          );
          return;
        }

        // score < threshold → BELOW_THRESHOLD — reset y esperar pico más fuerte.
        // PPCO rescue desactivado (H13: WR 47.9%, EV negativo). Aplica igual a SHORT y LONG.
        state.lastEvaluatedPeakRsi = prevRsi;
        state.m1Rsi = 0;
        state.m1Price = 0;
        state.m1High = 0;
        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `BELOW_THRESHOLD (score=${lupaResult.score} <${lupaThreshold}) — esperando pico > ${prevRsi.toFixed(1)}`,
          `RSI=${currentRsi.toFixed(1)} mecanismo=M1-${m1Mechanism}`,
        );
        state.phase = 'WAITING_M1';
        state.m1WaitTicks = 0;
        state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
        return;
      }

      const closedRsiArr = calcRsiArray(closes.slice(0, -1));
      const closedLast = closedRsiArr.length - 1;
      const currentRsi = closedRsiArr[closedLast];
      const prevRsiClosed = closedRsiArr[closedLast - 1];
      const currentPrice = candles[candles.length - 2].c;
      const currentHigh2 = candles[candles.length - 2].h;
      const currentLow2 = candles[candles.length - 2].l;

      // ── WAITING_M1_CONFIRMATION — confirmar que RSI sigue declinando (no sub-pico) ──
      if (state.phase === 'WAITING_M1_CONFIRMATION') {
        const { direction } = state.signal;

        // RSI superó el M1 candidato → era un sub-pico, no el techo real
        const exceededCandidate =
          direction === 'SHORT'
            ? currentRsi >= state.m1Rsi
            : currentRsi <= state.m1Rsi;

        if (exceededCandidate) {
          // Actualizar referencia al nuevo máximo — el próximo pico tendrá más peakCount
          state.m1Rsi = currentRsi;
          state.m1Price = currentPrice;
          state.m1High = direction === 'SHORT' ? currentHigh2 : currentLow2;
          state.lupaScore = 0;
          state.enterOnM1 = false;
          state.phase = 'WAITING_M1';
          state.m1WaitTicks = 0;
          state.m1RsiExtreme = direction === 'SHORT' ? currentRsi : currentRsi;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M1 candidato superado → actualizando referencia M1=${currentRsi.toFixed(1)}, volviendo a WAITING_M1`,
            `precio=$${currentPrice}`,
          );
          return;
        }

        // RSI confirma decline → delegar al Trigger 1m
        const slDistAbs = await this.calcSlDistAbs(
          symbol,
          state.m1High,
          state.m1Price,
        );
        const pollHandle = this.activePolls.get(symbol);
        if (pollHandle) {
          clearInterval(pollHandle);
          this.activePolls.delete(symbol);
        }
        this.trigger.startTracking({
          signal: state.signal,
          m1Rsi: state.m1Rsi,
          m1High: state.m1High,
          m1Price: state.m1Price,
          lupaScore: state.lupaScore,
          lupaCapitalRatio: state.lupaCapitalRatio,
          slDistAbs,
        });
        return;
      }

      // ── WAITING_PULLBACK — esperar pullback de ≥5pts desde M1 ────────────────
      if (state.phase === 'WAITING_PULLBACK') {
        const pulledBack =
          direction === 'SHORT'
            ? currentRsi < state.m1Rsi - 5
            : currentRsi > state.m1Rsi + 5;

        if (pulledBack) {
          state.pullbackRsi = currentRsi;
          state.pullbackPrice = currentPrice;
          state.phase = 'WAITING_M2';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Pullback RSI=${currentRsi.toFixed(1)} @ $${currentPrice}`,
            `M1=${state.m1Rsi.toFixed(1)} — esperando M2`,
          );
        } else {
          const pullbackTarget =
            direction === 'SHORT' ? state.m1Rsi - 5 : state.m1Rsi + 5;
          const distToPullback =
            direction === 'SHORT'
              ? (currentRsi - pullbackTarget).toFixed(1)
              : (pullbackTarget - currentRsi).toFixed(1);
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `[${direction}] Esperando pullback (≥5pp desde M1) | RSI=${currentRsi.toFixed(1)} | necesita ${direction === 'SHORT' ? '<' : '>'}${pullbackTarget.toFixed(1)} | faltan ${distToPullback}pp`,
            `M1=${state.m1Rsi.toFixed(1)} @ $${state.m1Price} | precio actual=$${currentPrice}`,
          );
        }
        return;
      }

      // ── WAITING_M2 — buscar segundo pico menor que M1 ────────────────────────
      if (state.phase === 'WAITING_M2') {
        const isNewExtreme =
          direction === 'SHORT'
            ? currentRsi >= state.m1Rsi
            : currentRsi <= state.m1Rsi;

        if (isNewExtreme) {
          state.m1Rsi = currentRsi;
          state.m1Price = currentPrice;
          state.phase = 'WAITING_PULLBACK';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M2 superó M1 — actualizando M1=${currentRsi.toFixed(1)}`,
            'precio sigue subiendo, paciencia',
          );
          return;
        }

        const isDeclining =
          direction === 'SHORT'
            ? currentRsi < prevRsiClosed
            : currentRsi > prevRsiClosed;
        const failureConfirmed =
          isDeclining &&
          (direction === 'SHORT'
            ? currentRsi < state.m1Rsi && currentRsi >= state.pullbackRsi
            : currentRsi > state.m1Rsi && currentRsi <= state.pullbackRsi);

        if (failureConfirmed) {
          state.phase = 'WAITING_BREAK';
          logM2Confirmed({
            symbol,
            direction,
            m1Rsi: state.m1Rsi,
            m2Rsi: currentRsi,
            pullbackPrice: state.pullbackPrice,
          });
        }
        return;
      }

      // ── WAITING_BREAK — precio rompe el nivel del pullback → ENTRADA M2 ──────
      if (state.phase === 'WAITING_BREAK') {
        const broke =
          direction === 'SHORT'
            ? currentPrice < state.pullbackPrice
            : currentPrice > state.pullbackPrice;

        if (!broke) {
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Esperando break… precio=$${currentPrice} pullback=$${state.pullbackPrice}`,
          );
          return;
        }

        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `✓ BREAK confirmado @ $${currentPrice} — ejecutando M2`,
          `pullback=$${state.pullbackPrice}`,
        );

        await this.executeEntry(symbol, state, currentPrice);
      }

      /* ── WAITING_PPCO — DESACTIVADO ──────────────────────────────────────────
       * H13 demostró WR 47.9% con EV negativo al entrar en M1+2.
       * El sistema nunca enruta a esta fase desde el bloque BELOW_THRESHOLD.
       * Código preservado para referencia histórica.
       * Para re-activar: restaurar el bloque BELOW_THRESHOLD SHORT de arriba
       * y descomentar este handler.
       *
       * Backtests de referencia:
       *   h13-ppco-entry-at-m1plus2.ts — WR real 47.9%
       *   h17-score-entry-matrix.ts    — pérdida WR por delay: 20-29pp según score
       *
       * if (state.phase === 'WAITING_PPCO') { ... handler PPCO ... }
       */
    } catch (err) {
      this.logger.error(
        `[FAILURE_SWING] ${symbol}: error — ${(err as Error).message}`,
      );
    }
  }

  /**
   * Re-arma el swing a WAITING_M1 después de una entrada ejecutada.
   * Mantiene el loop 15m corriendo para detectar T2 (nuevo M1-A/B o Mec C).
   *
   * Diferencias vs resumeFrom:
   *  - Setea lastEvaluatedPeakRsi = m1Rsi del Peak1 → previene re-evaluar el mismo pico con Lupa
   *  - Reinicia el poll si estaba apagado (viene del path Trigger que lo apaga)
   *  - PeakMemory sigue recibiendo updateDrop() → Mec C puede validar el drop
   */
  rearmAfterEntry(symbol: string): void {
    const state = this.swingStates.get(symbol);
    if (!state) return;

    // Fijar el RSI del Peak1 como barrera: Lupa no re-evalúa el mismo nivel.
    // Un pico genuinamente más bajo (Mec C) o más alto (nuevo M1-A válido) sí pasa.
    state.lastEvaluatedPeakRsi = state.m1Rsi || state.lastEvaluatedPeakRsi;

    // Reset de campos de tracking al estado inicial
    state.m1Rsi = 0;
    state.m1Price = 0;
    state.m1High = 0;
    state.lupaScore = 0;
    state.enterOnM1 = false;
    state.ppcoM1CandleTs = undefined;
    state.ppcoSlDistAbs = undefined;
    state.m1WaitTicks = 0;
    state.m1RsiExtreme = state.signal.direction === 'SHORT' ? 0 : 100;
    state.phase = 'WAITING_M1';

    // Reiniciar poll si el Trigger lo apagó (path normal de Mec A/B)
    if (!this.activePolls.has(symbol)) {
      const handle = setInterval(() => void this.checkSwing(symbol), 60_000);
      this.activePolls.set(symbol, handle);
    }

    this.logger.log(
      `[FAILURE_SWING] ${symbol}: re-armado post-entrada — ` +
        `lastEvaluatedPeakRsi=${state.lastEvaluatedPeakRsi?.toFixed(1)} | ` +
        `PeakMemory activo para Mec C`,
    );
  }

  /**
   * Reanuda el tracking desde una fase específica.
   * Llamado por EntryExecutorService cuando el Trigger termina sin entrada
   * (timeout o M1 invalidado) para que FailureSwing continue hacia M2.
   */
  resumeFrom(symbol: string, phase: SwingState['phase']): void {
    const state = this.swingStates.get(symbol);
    if (!state) return; // ventana ya invalidada mientras Trigger corría

    if (phase === 'WAITING_M1') {
      state.m1Rsi = 0;
      state.m1Price = 0;
      state.m1High = 0;
      state.lupaScore = 0;
      state.enterOnM1 = false;
      state.ppcoM1CandleTs = undefined;
      state.ppcoSlDistAbs = undefined;
      state.m1WaitTicks = 0;
      state.m1RsiExtreme = state.signal.direction === 'SHORT' ? 0 : 100;
    }

    state.phase = phase;

    const handle = setInterval(() => void this.checkSwing(symbol), 60_000);
    this.activePolls.set(symbol, handle);
    this.logger.log(
      `[FAILURE_SWING] ${symbol}: reanudando desde ${phase} (Trigger devolvió control)`,
    );
  }

  /**
   * Fetch paralelo 4h + 1h para computar features Lupa v3.
   * Devuelve los campos opcionales de LupaInput.
   */
  private async fetchLupaFeatures(symbol: string): Promise<{
    rsi4hDirectional?: number;
    macdHistSlope4h?: number;
    macdHistSlope1h?: number;
    barsSinceFlip4h?: number;
  }> {
    try {
      const [candles4h, candles1h] = await Promise.all([
        this.fetcher.symKlines(symbol, '4h', 40),
        this.fetcher.symKlines(symbol, '1h', 35),
      ]);

      const result: {
        rsi4hDirectional?: number;
        macdHistSlope4h?: number;
        macdHistSlope1h?: number;
        barsSinceFlip4h?: number;
      } = {};

      if (candles4h.length >= 15) {
        const closes4h = candles4h.map((c) => c.c);
        const rsi4hArr = calcRsiArray(closes4h);
        const hist4h = calcMacdHist(closes4h);
        const last4h = closes4h.length - 1;

        const rsi4hRaw = rsi4hArr[last4h];
        const signalDir =
          this.swingStates.get(symbol)?.signal.direction ?? 'SHORT';
        result.rsi4hDirectional =
          signalDir === 'SHORT' ? rsi4hRaw : 100 - rsi4hRaw;
        result.macdHistSlope4h = hist4h[last4h] - hist4h[last4h - 1];
        result.barsSinceFlip4h = calcBarsSinceFlip(closes4h);
      }

      if (candles1h.length >= 30) {
        const closes1h = candles1h.map((c) => c.c);
        const hist1h = calcMacdHist(closes1h);
        const last1h = closes1h.length - 1;
        result.macdHistSlope1h = hist1h[last1h] - hist1h[last1h - 1];
      }

      return result;
    } catch {
      // Si falla el fetch extra, Lupa degrada a v1 sin penalización
      return {};
    }
  }

  /**
   * Calcula la distancia absoluta del SL en unidades de precio.
   * Usa: distancia estructural desde m1High al precio de entrada + buffer ATR 4h × 0.20.
   * El Trigger convierte esta distancia a % usando el entryPrice real al momento de entrar.
   */
  private async calcSlDistAbs(
    symbol: string,
    m1High: number,
    refPrice: number,
  ): Promise<number> {
    const candles4h = await this.fetcher.symKlines(symbol, '4h', 20);
    const atr = calcAtr14(
      candles4h.map((c) => c.h),
      candles4h.map((c) => c.l),
      candles4h.map((c) => c.c),
    );
    return m1High !== 0 ? Math.abs(m1High - refPrice) + atr * 0.2 : atr * 0.2;
  }

  /** Calcula SL/TP con ATR 4h y emite la señal de entrada (ruta M2) */
  private async executeEntry(
    symbol: string,
    state: SwingState,
    entryPrice: number,
  ): Promise<void> {
    // Limpiar peak: Mec C no debe disparar mientras hay posición Mec A activa
    this.peakMemory.clearPeak(symbol, state.signal.direction);
    this.stopTracking(symbol);

    const { direction } = state.signal;

    let slPct: number;
    let tpPct: number;

    try {
      const slDistAbs = await this.calcSlDistAbs(
        symbol,
        state.m1High,
        entryPrice,
      );
      const atrBased = (slDistAbs / entryPrice) * 100;
      slPct = Math.max(atrBased, 0.5);
      tpPct = slPct;
    } catch (e: unknown) {
      throw new Error(
        `ATR 4h fetch falló para ${symbol}: ${(e as Error).message}`,
      );
    }

    const entry: EntryReadySignal = {
      tradeId: this.entryExecutor.getTradeId(symbol),
      symbol,
      direction,
      entryPrice,
      sl_pct: slPct,
      tp_pct: tpPct,
      capitalRatio: state.lupaCapitalRatio,
      lupaScore: state.lupaScore,
      ic4h: state.signal.lookup.ic4h,
      icir: state.signal.lookup.icir,
      n: state.signal.lookup.n,
      leverage: state.signal.lookup.leverage,
      signalType: state.signal.lookup.entryMechanism,
      mechanism: 'FAILURE_SWING',
      icContext: state.signal.context,
      signalTs: state.signal.generatedAt,
      entryTs: Date.now(),
    };

    this.entryExecutor.onEntryFound(entry);
  }

  /**
   * Ejecuta entrada Mec C (Cardwell Negative Reversal / Recuperación débil).
   * Llamado cuando Peak2 [52,60) es detectado después de Peak1 ≥60.
   * Peak1 ya validó drop ≤48 y ventana ≤4h en PeakMemoryService.
   */
  private async executeMecCEntry(
    symbol: string,
    state: SwingState,
    peak2Bar: { ts: number; h: number; l: number; c: number; o: number },
    peak2Rsi: number,
    entryPrice: number,
  ): Promise<void> {
    const { direction } = state.signal;
    const peak2High = direction === 'SHORT' ? peak2Bar.h : peak2Bar.l;

    let slPct: number;
    let tpPct: number;
    try {
      const slDistAbs = await this.calcSlDistAbs(symbol, peak2High, entryPrice);
      const atrBased = (slDistAbs / entryPrice) * 100;
      slPct = Math.max(atrBased, 0.5);
      tpPct = slPct;
    } catch (e: unknown) {
      throw new Error(
        `ATR 4h fetch falló para ${symbol} (MecC): ${(e as Error).message}`,
      );
    }

    // Marcar peak como consumido antes de detener tracking
    this.peakMemory.consumePeak(symbol, direction, peak2Rsi);
    this.stopTracking(symbol);

    const entry: EntryReadySignal = {
      tradeId: this.entryExecutor.getTradeId(symbol),
      symbol,
      direction,
      entryPrice,
      sl_pct: slPct,
      tp_pct: tpPct,
      capitalRatio: 0.5, // Mec C no usa Lupa — sizing conservador fijo
      lupaScore: 0,
      ic4h: state.signal.lookup.ic4h,
      icir: state.signal.lookup.icir,
      n: state.signal.lookup.n,
      leverage: state.signal.lookup.leverage,
      signalType: state.signal.lookup.entryMechanism,
      mechanism: 'WEAK_RECOVERY',
      icContext: state.signal.context,
      signalTs: state.signal.generatedAt,
      entryTs: Date.now(),
    };

    this.logger.log(
      `[FAILURE_SWING] ${symbol} ${direction}: Mec C disparado — Peak2 RSI=${peak2Rsi.toFixed(1)} SL=${slPct.toFixed(2)}%`,
    );
    this.entryExecutor.onEntryFound(entry);
  }
}
