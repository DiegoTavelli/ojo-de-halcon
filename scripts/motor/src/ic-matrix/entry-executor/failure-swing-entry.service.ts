/**
 * failure-swing-entry.service.ts
 *
 * Detecta picos de agotamiento RSI 15m y delega al Trigger 1m cuando la calidad es suficiente.
 *
 * Mecanismos activos:
 *   M1A  — pico RSI ≥60 (SHORT) / ≤40 (LONG), drop≥5pp
 *           Gate: ANCHOR (drop acumulado ≤2 velas) → tiers 1-4 por rsi1hNorm
 *           VAV + rsi1hNorm≤40 → VAV_RESCUE (capitalRatio 0.50)
 *           VAV + rsi1hNorm>40 → DESCARTADO
 *   CIMA — pico RSI [48,62) (SHORT) / (38,52] (LONG), drop≥5pp, S1 4h alineado, slope 1h alineado
 *           Lupa CIMA V3: rsi1hScore + drop1Score + shape1hScore — gate score≥3
 *           capitalRatio: score≥4→1.0 (PREMIUM), score=3→0.70 (BASE), score<3→descartada
 *
 * Flujo M1A:
 *   WAITING_M1 → WATCHING_FRESH_DROP → Trigger 1m (con invalidationLevel)
 *   Trigger FRESH_RECOVERED → WATCHING_FRESH_DROP (misma vela, re-lanza Trigger)
 *   Trigger TIMEOUT/M1_INVALIDATED → WAITING_M1 (reset completo)
 *
 * Flujo CIMA:
 *   WAITING_M1 → WAITING_M1_CONFIRMATION → Trigger 1m (sin invalidationLevel)
 *   Trigger TIMEOUT/M1_INVALIDATED → WAITING_M1 (reset completo)
 *
 * SL/TP: ATR dinámico 4h × 0.20 (simétrico 1:1 R:R).
 * Capital: M1A sizing ($25/$38/$50), CIMA capitalRatio (0.50/0.75/1.00).
 */

import * as fs from 'fs';
import * as path from 'path';
import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor.service';
import { logMechanismTick } from '../ic-matrix.logger';
import { logM2Confirmed } from '../ic-matrix-user-logger';
import {
  IcMatrixLupaService,
  countRsiPeaks,
} from '../lupa/ic-matrix-lupa.service';
import { IcMatrixLupaCimaService } from '../lupa/ic-matrix-lupa-cima.service';
import { computeShape1h, getPrevPeakRsi1h } from '../lupa/rsi-shape-classifier';
import { IcMatrixTriggerService } from '../trigger/ic-matrix-trigger.service';
import type { EntryReadySignal, IcSignal } from '../ic-matrix.types';
import { calcSmc } from '../../smc/smc-engine';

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
    | 'WATCHING_FRESH_DROP'
    | 'WAITING_M1_CONFIRMATION'
    | 'WAITING_PULLBACK'
    | 'WAITING_M2'
    | 'WAITING_BREAK';
  /** Score Lupa calculado al detectar M1 */
  lupaScore: number;
  /** true = score ≥ 4, entrar en M1 sin esperar M2 */
  enterOnM1: boolean;
  /** Ratio de capital Lupa (0.5/0.75/1.0 × max_capital_usd) */
  lupaCapitalRatio: number;
  /** Ticks acumulados en WAITING_M1 (1 tick = 60s) */
  m1WaitTicks: number;
  /** RSI del pico M1A que activó WATCHING_FRESH_DROP */
  freshDropPeakRsi?: number;
  /** Nivel de invalidación para el Trigger 1m: peakRsi - 4.5 (SHORT) / + 4.5 (LONG) */
  invalidationLevel?: number;
  /** Timestamp (ms) de inicio de la vela 15m que se monitorea en WATCHING_FRESH_DROP */
  freshDropCandleTs?: number;
  /** RSI extremo visto en WAITING_M1: máximo para SHORT, mínimo para LONG */
  m1RsiExtreme: number;
  /** RSI del pico ya evaluado por Lupa con BELOW_THRESHOLD — evita re-evaluar el mismo pico */
  lastEvaluatedPeakRsi?: number;
  /** Último RSI cerrado visto en WAITING_M1 — para exponer al endpoint de estado */
  lastTickRsi?: number;
  /** RSI de la vela anterior al último tick */
  lastTickPrevRsi?: number;
  /** Mecanismo que detectó M1: A (pico ≥60), CIMA (zona media [48,62)) */
  m1Mechanism?: 'A' | 'CIMA';
  /** true = el M1 fue detectado via dropAnchor acumulado, no drop directo */
  anchorFired?: boolean;
  /** # picos RSI previos en las últimas 20 velas — capturado en el M1 */
  m1PeakCount?: number;
  /** Timestamp (ms) de la vela M1 (peakBar) — anchor para lookback de price breach en Trigger */
  m1Ts: number;
  /**
   * Ring buffer RSI 15m al momento del M1 — últimos 20 valores cerrados.
   * Persiste en pending.json para trazabilidad y generación de fixtures de test.
   * Índice [-1] = currentRsi, [-2] = prevRsi (pico M1), [-3] = prevPrevRsi.
   */
  m1RsiWindow?: number[];
  /**
   * Accumulated drop anchor — cap=2 ticks (30 min).
   * Se setea cuando se detecta un pico válido (M1A ≥60 o CIMA [48,62)) pero el drop
   * vela-a-vela aún no llega a 5pp. En el siguiente tick se mide el drop acumulado
   * desde este anchor. Si supera 5pp → dispara el mecanismo correspondiente.
   * Se limpia si: RSI supera el peak, cap expira, o el mecanismo dispara.
   */
  dropAnchor?: {
    peakRsi: number; // RSI del pico anclado
    peakBarIndex: number; // índice en candles[] de la vela del pico (para m1High/m1Price)
    zone: 'M1A' | 'CIMA';
    ticksActive: number; // cuántos ticks lleva activo (cap = 2)
  };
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

// ─── Gate B CIMA — función pura exportada para testing ───────────────────────

/**
 * Gate RSI 1h slope (validado h39: +7-11pp OOS).
 * SHORT requiere slope < 0 (RSI 1h declinando en las últimas 4h).
 * LONG  requiere slope > 0.
 * undefined → true (degradación segura: sin dato no se veta).
 */
export function checkCimaGateBSlope(
  slope: number | undefined,
  direction: 'SHORT' | 'LONG',
): boolean {
  if (slope === undefined) return true;
  return direction === 'SHORT' ? slope < 0 : slope > 0;
}

// ─── Detección M1 — funciones puras exportadas para testing ──────────────────

export interface M1Input {
  prevPrevRsi: number;
  prevRsi: number;
  currentRsi: number;
  direction: 'SHORT' | 'LONG';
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
/**
 * Lógica pura del cálculo de slDistAbs — exportada para unit testing.
 * m1High=0 → sin componente estructural, solo buffer ATR.
 */
export function computeSlDist(
  m1High: number,
  refPrice: number,
  atr: number,
  atrMult: number,
): number {
  return m1High !== 0
    ? Math.abs(m1High - refPrice) + atr * atrMult
    : atr * atrMult;
}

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

// ─── Accumulated drop anchor — lógica pura exportada para testing ─────────────

/** Estado del anchor en WAITING_M1 (subset testeable de SwingState.dropAnchor) */
export interface DropAnchorState {
  peakRsi: number;
  peakBarIndex: number;
  zone: 'M1A' | 'CIMA';
  ticksActive: number;
}

/** Resultado de evalDropAnchor — qué hacer con el anchor este tick */
export type DropAnchorEffect =
  | { type: 'NONE' }
  | { type: 'CREATED'; zone: 'M1A' | 'CIMA'; peakRsi: number; drop1: number }
  | { type: 'INCREMENTED' }
  | {
      type: 'FIRED';
      zone: 'M1A' | 'CIMA';
      effectivePeakRsi: number;
      effectiveDrop: number;
    }
  | { type: 'INVALIDATED'; reason: 'RSI_EXCEEDED' | 'EXPIRED' | 'S1_FAILED' };

/**
 * Función pura que implementa la lógica del accumulated drop anchor (cap=2).
 *
 * Precondiciones: solo llamar cuando !isVavM1A && !isVavCima (VAV no detectó M1).
 * El caller es responsable de limpiar el anchor cuando VAV detecta directamente.
 *
 * @param prevPrevRsi  RSI de la vela i-2 (velas cerradas)
 * @param prevRsi      RSI de la vela i-1 (candidato pico)
 * @param currentRsi   RSI de la vela i (confirmatoria actual)
 * @param direction    Dirección de la señal
 * @param cimaS1Gate   true si S1 4h alineado para CIMA (validado al momento de firing)
 * @param anchor       Estado actual del anchor (undefined = sin anchor)
 * @param cap          Ticks máximos que el anchor puede esperar (default 2)
 */
export function evalDropAnchor(
  prevPrevRsi: number,
  prevRsi: number,
  currentRsi: number,
  direction: 'SHORT' | 'LONG',
  cimaS1Gate: boolean,
  anchor: DropAnchorState | undefined,
  cap = 2,
): { nextAnchor: DropAnchorState | undefined; effect: DropAnchorEffect } {
  const DROP_THRESHOLD = 5;

  // ── Si hay anchor activo: procesar primero ───────────────────────────────────
  if (anchor) {
    // RSI superó el peak → el mercado siguió subiendo, anchor inválido
    const rsiExceeded =
      direction === 'SHORT'
        ? currentRsi > anchor.peakRsi
        : currentRsi < anchor.peakRsi;
    if (rsiExceeded) {
      return {
        nextAnchor: undefined,
        effect: { type: 'INVALIDATED', reason: 'RSI_EXCEEDED' },
      };
    }

    // Cap expirado
    if (anchor.ticksActive > cap) {
      return {
        nextAnchor: undefined,
        effect: { type: 'INVALIDATED', reason: 'EXPIRED' },
      };
    }

    // Drop acumulado desde el anchor
    const accDrop =
      direction === 'SHORT'
        ? anchor.peakRsi - currentRsi
        : currentRsi - anchor.peakRsi;
    const rsiDeclining =
      direction === 'SHORT' ? currentRsi < prevRsi : currentRsi > prevRsi;

    if (accDrop >= DROP_THRESHOLD && rsiDeclining) {
      if (anchor.zone === 'CIMA' && !cimaS1Gate) {
        return {
          nextAnchor: undefined,
          effect: { type: 'INVALIDATED', reason: 'S1_FAILED' },
        };
      }
      return {
        nextAnchor: undefined,
        effect: {
          type: 'FIRED',
          zone: anchor.zone,
          effectivePeakRsi: anchor.peakRsi,
          effectiveDrop: accDrop,
        },
      };
    }

    // Aún no llega al threshold — esperar
    return {
      nextAnchor: { ...anchor, ticksActive: anchor.ticksActive + 1 },
      effect: { type: 'INCREMENTED' },
    };
  }

  // ── Sin anchor: detectar si hay pico válido para crear uno ──────────────────
  const isLocalPeakM1A =
    direction === 'SHORT'
      ? prevRsi >= 60 && prevRsi > prevPrevRsi && prevRsi > currentRsi
      : prevRsi <= 40 && prevRsi < prevPrevRsi && prevRsi < currentRsi;

  const isLocalPeakCima =
    direction === 'SHORT'
      ? prevRsi > prevPrevRsi &&
        prevRsi > currentRsi &&
        prevRsi >= 48 &&
        prevRsi < 62
      : prevRsi < prevPrevRsi &&
        prevRsi < currentRsi &&
        prevRsi > 38 &&
        prevRsi <= 52;

  const inCimaForAnchor = isLocalPeakCima && cimaS1Gate;

  if (isLocalPeakM1A || inCimaForAnchor) {
    const zone: 'M1A' | 'CIMA' = isLocalPeakM1A ? 'M1A' : 'CIMA';
    const drop1 =
      direction === 'SHORT' ? prevRsi - currentRsi : currentRsi - prevRsi;
    if (drop1 < DROP_THRESHOLD) {
      return {
        nextAnchor: {
          peakRsi: prevRsi,
          peakBarIndex: -1,
          zone,
          ticksActive: 1,
        },
        effect: { type: 'CREATED', zone, peakRsi: prevRsi, drop1 },
      };
    }
  }

  return { nextAnchor: undefined, effect: { type: 'NONE' } };
}

// ─── M1A Gate (ANCHOR model) ─────────────────────────────────────────────────

export interface M1AGateResult {
  gate: boolean;
  tier: 1 | 2 | 3 | 4 | 'VAV_RESCUE' | 'DISCARD';
  capitalRatio: number;
  rsi1hNorm: number;
}

/**
 * Gate M1A validado OOS (16 sym, 2024-06 → 2026-06, n=101657 señales):
 *   ANCHOR (drop ≤2 velas)  → tiers 1-4 por rsi1hNorm → WR 69.7% (+14pp)
 *   VAV + rsi1hNorm≤40      → VAV_RESCUE               → WR ~60%
 *   VAV + rsi1hNorm>40      → DISCARD                  → WR 47.8%
 *
 * Capital ratio:
 *   Tier 1 (rsi1hNorm≤45): 1.00 | Tier 2 (≤50): 0.85
 *   Tier 3 (≤55): 0.80           | Tier 4 (>55): 0.75
 *   VAV_RESCUE: 0.50
 */
export function evaluateM1AGate(
  anchorFired: boolean,
  rsi1h: number,
  direction: 'SHORT' | 'LONG',
): M1AGateResult {
  const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;

  if (anchorFired) {
    const tier: 1 | 2 | 3 | 4 =
      rsi1hNorm <= 45 ? 1 : rsi1hNorm <= 50 ? 2 : rsi1hNorm <= 55 ? 3 : 4;
    const capitalRatio =
      rsi1hNorm <= 45
        ? 1.0
        : rsi1hNorm <= 50
          ? 0.85
          : rsi1hNorm <= 55
            ? 0.8
            : 0.75;
    return { gate: true, tier, capitalRatio, rsi1hNorm };
  }

  if (rsi1hNorm <= 40) {
    return { gate: true, tier: 'VAV_RESCUE', capitalRatio: 0.5, rsi1hNorm };
  }

  return { gate: false, tier: 'DISCARD', capitalRatio: 0, rsi1hNorm };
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
    private readonly lupaCima: IcMatrixLupaCimaService,
    private readonly trigger: IcMatrixTriggerService,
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
      m1Ts?: number;
      pullbackRsi: number;
      pullbackPrice: number;
      lupaScore: number;
      enterOnM1: boolean;
      lupaCapitalRatio: number;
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
      m1Ts:
        restoredState?.phase === 'WAITING_M1' ? 0 : (restoredState?.m1Ts ?? 0),
      pullbackRsi: restoredState?.pullbackRsi ?? 0,
      pullbackPrice: restoredState?.pullbackPrice ?? 0,
      phase: restoredState?.phase ?? 'WAITING_M1',
      lupaScore: restoredState?.lupaScore ?? 0,
      enterOnM1: restoredState?.enterOnM1 ?? false,
      lupaCapitalRatio: restoredState?.lupaCapitalRatio ?? 0.5,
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
        | 'm1Ts'
        | 'pullbackRsi'
        | 'pullbackPrice'
        | 'lupaScore'
        | 'enterOnM1'
        | 'lupaCapitalRatio'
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
      m1Ts: s.m1Ts,
      pullbackRsi: s.pullbackRsi,
      pullbackPrice: s.pullbackPrice,
      lupaScore: s.lupaScore,
      enterOnM1: s.enterOnM1,
      lupaCapitalRatio: s.lupaCapitalRatio,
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

        // ── Detección M1: M1A o CIMA ─────────────────────────────────────────
        const m1Base = { prevPrevRsi, prevRsi, currentRsi, direction };
        const isM1A = checkM1A(m1Base);

        // CIMA: pico local en zona [48,62) SHORT / (38,52] LONG + S1 4h alineado + drop≥5pp
        const isLocalPeakCima =
          direction === 'SHORT'
            ? prevRsi > prevPrevRsi && prevRsi > currentRsi
            : prevRsi < prevPrevRsi && prevRsi < currentRsi;
        const inCimaZone =
          direction === 'SHORT'
            ? prevRsi >= 48 && prevRsi < 62
            : prevRsi > 38 && prevRsi <= 52;
        const cimaS1Gate =
          direction === 'SHORT'
            ? state.signal.context.s1 === 'BEAR'
            : state.signal.context.s1 === 'BULL';
        const cimaDrop =
          direction === 'SHORT' ? prevRsi - currentRsi : currentRsi - prevRsi;
        const isCima =
          !isM1A && // M1A tiene precedencia
          isLocalPeakCima &&
          inCimaZone &&
          cimaS1Gate &&
          cimaDrop >= 5; // v2: pico redondeado filtrado (h58 — 49/49 símbolos mejoran)

        // ── Accumulated drop anchor — cap=2 ticks (30 min) ───────────────────
        // Cuando VAV detecta M1A/CIMA directamente → tienen precedencia, limpiar anchor.
        // Cuando no → delegar a evalDropAnchor (función pura, testeable unitariamente).
        let isM1A_final = isM1A;
        let isCima_final = isCima;
        let anchorPrevRsi = prevRsi;
        let anchorCimaDrop = cimaDrop;
        let anchorPeakBarIndex = candles.length - 3;

        if (isM1A || isCima) {
          state.dropAnchor = undefined;
        } else {
          const anchorCimaS1Gate =
            direction === 'SHORT'
              ? state.signal.context.s1 === 'BEAR'
              : state.signal.context.s1 === 'BULL';

          // Guardar peakBarIndex antes de llamar a evalDropAnchor — se necesita si dispara (FIRED)
          const prevAnchorBarIndex =
            state.dropAnchor?.peakBarIndex ?? candles.length - 3;

          const { nextAnchor, effect } = evalDropAnchor(
            prevPrevRsi,
            prevRsi,
            currentRsi,
            direction,
            anchorCimaS1Gate,
            state.dropAnchor,
          );

          state.dropAnchor = nextAnchor
            ? {
                ...nextAnchor,
                peakBarIndex:
                  nextAnchor.peakBarIndex === -1
                    ? candles.length - 3
                    : nextAnchor.peakBarIndex,
              }
            : undefined;

          if (effect.type === 'CREATED') {
            this.logger.log(
              `[${symbol}] dropAnchor creado: zone=${effect.zone} peakRsi=${effect.peakRsi.toFixed(1)} drop1=${effect.drop1.toFixed(1)}pp (< 5pp, esperando acumulado)`,
            );
          } else if (effect.type === 'INVALIDATED') {
            const reasons: Record<string, string> = {
              RSI_EXCEEDED: `RSI (${currentRsi.toFixed(1)}) superó peak`,
              EXPIRED: `cap=2 ticks expirado`,
              S1_FAILED: `S1 ya no alineado`,
            };
            this.logger.log(
              `[${symbol}] dropAnchor invalidado: ${reasons[effect.reason] ?? effect.reason}`,
            );
          } else if (effect.type === 'FIRED') {
            anchorPrevRsi = effect.effectivePeakRsi;
            anchorCimaDrop = effect.effectiveDrop;
            anchorPeakBarIndex = prevAnchorBarIndex;
            if (effect.zone === 'M1A') {
              isM1A_final = true;
            } else {
              isCima_final = true;
            }
            this.logger.log(
              `[${symbol}] dropAnchor → ${effect.zone} acumulado: peak=${effect.effectivePeakRsi.toFixed(1)} accDrop=${effect.effectiveDrop.toFixed(1)}pp`,
            );
          }
        }

        const isM1 = isM1A_final || isCima_final;
        const m1Mechanism: 'A' | 'CIMA' = isCima_final ? 'CIMA' : 'A';

        const anchorFired =
          (isM1A_final && !isM1A) || (isCima_final && !isCima);
        const effectivePrevRsi = anchorFired ? anchorPrevRsi : prevRsi;
        const effectiveCimaDrop = anchorFired ? anchorCimaDrop : cimaDrop;
        const effectivePeakBarIndex = anchorFired
          ? anchorPeakBarIndex
          : candles.length - 3;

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
          (direction === 'SHORT'
            ? effectivePrevRsi <= lastPeak
            : effectivePrevRsi >= lastPeak);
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

        // M1 detectado — el pico real es effectivePrevRsi, la vela está en effectivePeakBarIndex.
        // En VAV: effectivePeakBarIndex = candles.length-3 (= prevRsi). En anchor: el índice del peak anclado.
        const peakCount = countRsiPeaks(rsiArr, direction);
        const peakBar = candles[effectivePeakBarIndex];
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
          rsiArr.length >= 4
            ? (effectivePrevRsi - rsiArr[last - 3]) / 3
            : undefined;

        // Features que requieren fetch 4h + 1h (paralelo)
        const lupaFeatures = await this.fetchLupaFeatures(symbol);

        // ── Evaluar Lupa según mecanismo ─────────────────────────────────────

        // ── CIMA: Lupa CIMA V3 (zona media [48,62) / (38,52]) ────────────────
        if (isCima_final) {
          // Gate RSI 1h slope — validado h39: +7-11pp OOS vs entradas contra tendencia 1h.
          // SHORT requiere slope negativo (RSI 1h bajando en las últimas 4h).
          // LONG  requiere slope positivo (RSI 1h subiendo en las últimas 4h).
          const slope = lupaFeatures.rsi1hSlope4h;
          const slopeOk = checkCimaGateBSlope(slope, direction);

          if (!slopeOk) {
            logMechanismTick(
              symbol,
              'FAILURE_SWING',
              `CIMA bloqueada — RSI 1h slope en contra (slope=${slope?.toFixed(1)}pp, dir=${direction})`,
              `RSI=${currentRsi.toFixed(1)} prev=${effectivePrevRsi.toFixed(1)}`,
            );
            state.phase = 'WAITING_M1';
            state.m1WaitTicks = 0;
            state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
            return;
          }

          // ANCHOR gate — VAV CIMA (drop en 1 vela) WR≈53% OOS → descartar
          // Solo ANCHOR (drop acumulado ≤2 velas) pasa → WR≈82% OOS (h80 v2, 3 sym)
          if (!anchorFired) {
            logMechanismTick(
              symbol,
              'FAILURE_SWING',
              `CIMA VAV DESCARTADA — anchorFired=false (drop en 1 vela, WR≈53%) peak=${effectivePrevRsi.toFixed(1)} drop=${effectiveCimaDrop.toFixed(1)}pp`,
              `RSI=${currentRsi.toFixed(1)} — esperando acumulado ANCHOR ≤2 velas`,
            );
            state.phase = 'WAITING_M1';
            state.m1WaitTicks = 0;
            state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
            return;
          }

          // V3a: rsi1h(≤45→+2,≤50→+1) + drop1(≥8pp→+1) + lower-high 1h(+1), gate≥4
          const cimaResult = this.lupaCima.evaluate({
            direction,
            rsi1h: state.signal.context.rsi1h,
            drop1: effectiveCimaDrop,
            prevPeakRsi1h: lupaFeatures.prevPeakRsi1h,
            dropInATRs: lupaFeatures.dropInATRs,
          });

          state.m1Rsi = effectivePrevRsi;
          state.m1Price = peakBar.c;
          state.m1High = direction === 'SHORT' ? peakBar.h : peakBar.l;
          state.m1Ts = peakBar.ts * 1000;
          state.lupaScore = cimaResult.score;
          state.enterOnM1 = cimaResult.enterOnCima;
          state.lupaCapitalRatio = cimaResult.capitalRatio;
          state.m1Mechanism = 'CIMA';
          state.anchorFired = anchorFired;
          state.m1RsiWindow = rsiArr
            .slice(-20)
            .map((v) => Math.round(v * 100) / 100);

          this.logger.log(
            `[FAILURE_SWING] ${symbol} CIMA V3a score=${cimaResult.score} conviction=${cimaResult.conviction} ` +
              `capitalRatio=${cimaResult.capitalRatio} rsi1h=${state.signal.context.rsi1h.toFixed(1)} ` +
              `drop1=${effectiveCimaDrop.toFixed(1)}pp prevPeak=${lupaFeatures.prevPeakRsi1h?.toFixed(1) ?? 'n/a'} ` +
              `dropInATRs=${lupaFeatures.dropInATRs?.toFixed(1) ?? 'n/a'} ` +
              `breakdown: rsi1h=${cimaResult.breakdown.rsi1hScore} drop1=${cimaResult.breakdown.drop1Score} lh=${cimaResult.breakdown.lhScore}`,
          );

          if (!cimaResult.enterOnCima) {
            logMechanismTick(
              symbol,
              'FAILURE_SWING',
              `CIMA V3a DESCARTADA — score=${cimaResult.score} conviction=${cimaResult.conviction}` +
                (lupaFeatures.dropInATRs != null &&
                lupaFeatures.dropInATRs > 12 &&
                cimaResult.score === 3
                  ? ` ATR_DISCARD dropInATRs=${lupaFeatures.dropInATRs.toFixed(1)}>12`
                  : ` < 4 (rsi1h=${cimaResult.breakdown.rsi1hScore} drop1=${cimaResult.breakdown.drop1Score} lh=${cimaResult.breakdown.lhScore})`),
              `RSI=${currentRsi.toFixed(1)} drop1=${effectiveCimaDrop.toFixed(1)}pp`,
            );
            state.phase = 'WAITING_M1';
            state.m1WaitTicks = 0;
            state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
            return;
          }

          state.phase = 'WAITING_M1_CONFIRMATION';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `CIMA V3a confirmada (score=${cimaResult.score} conviction=${cimaResult.conviction} capitalRatio=${cimaResult.capitalRatio}) — esperando 1 tick`,
            `RSI=${currentRsi.toFixed(1)} prev=${effectivePrevRsi.toFixed(1)} drop1=${effectiveCimaDrop.toFixed(1)}pp lh=${cimaResult.breakdown.lhScore} prevPeak=${lupaFeatures.prevPeakRsi1h?.toFixed(1) ?? 'n/a'}`,
          );
          return;
        }

        // ── M1-A: Gate ANCHOR (validado OOS 16 sym, junio 2026) ─────────────
        // ANCHOR = drop acumulado ≤2 velas tras el pico → WR 69.7% (+14pp vs VAV)
        // VAV   = drop en 1 sola vela 15m → WR 47.8% (ruido de liquidez)
        // VAV rescate: rsi1hNorm ≤ 40 → WR ~60% (capitalRatio 0.50)
        const rsi1h = state.signal.context.rsi1h;
        const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;

        const m1aGate = anchorFired || rsi1hNorm <= 40;
        const m1aTierNum = anchorFired
          ? rsi1hNorm <= 45
            ? 1
            : rsi1hNorm <= 50
              ? 2
              : rsi1hNorm <= 55
                ? 3
                : 4
          : 0;
        const m1aTierLabel = anchorFired ? `Tier${m1aTierNum}` : 'VAV_RESCUE';
        const m1aCapitalRatio = anchorFired
          ? rsi1hNorm <= 45
            ? 1.0
            : rsi1hNorm <= 50
              ? 0.85
              : rsi1hNorm <= 55
                ? 0.8
                : 0.75
          : 0.5;

        state.m1Rsi = effectivePrevRsi;
        state.m1Price = peakBar.c;
        state.m1High = direction === 'SHORT' ? peakBar.h : peakBar.l;
        state.m1Ts = peakBar.ts * 1000;
        state.lupaScore = m1aTierNum;
        state.enterOnM1 = m1aGate;
        state.lupaCapitalRatio = m1aCapitalRatio;
        state.m1Mechanism = m1Mechanism;
        state.anchorFired = anchorFired;
        state.m1PeakCount = peakCount;
        state.m1RsiWindow = rsiArr
          .slice(-20)
          .map((v) => Math.round(v * 100) / 100);

        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `M1A ${anchorFired ? `ANCHOR ${m1aTierLabel} capitalRatio=${m1aCapitalRatio}` : `VAV ${m1aGate ? 'RESCATE capitalRatio=0.50' : 'DESCARTADO'}`} | rsi1hNorm=${rsi1hNorm.toFixed(1)} peak=${effectivePrevRsi.toFixed(1)}`,
          `RSI=${currentRsi.toFixed(1)} anchor=${anchorFired} peakCount=${peakCount}`,
        );

        if (m1aGate) {
          // Gate OB <0.5%: h40 — demand OB muy cerca del entry baja WR OOS de 85% a 72%.
          // Usar candles disponibles (60×15m = 15h); OB tan cerca siempre visible en esa ventana.
          try {
            const smcCandles = candles.map((c) => ({
              time: c.ts,
              open: c.o,
              high: c.h,
              low: c.l,
              close: c.c,
            }));
            const smcResult = calcSmc(smcCandles, 50, 5);
            const nearOb =
              direction === 'SHORT'
                ? smcResult.nearestBullishOB
                : smcResult.nearestBearishOB;
            const isNearBelow =
              direction === 'SHORT'
                ? (nearOb?.distPct ?? -1) > 0
                : (nearOb?.distPct ?? 1) < 0;
            const distPct = nearOb ? Math.abs(nearOb.distPct) : Infinity;
            if (nearOb && isNearBelow && distPct < 0.5) {
              logMechanismTick(
                symbol,
                'FAILURE_SWING',
                `M1A gate OB — demand OB a ${distPct.toFixed(2)}% del entry (< 0.5%) → WAITING_M1`,
                `RSI=${currentRsi.toFixed(1)} tier=${m1aTierLabel}`,
              );
              state.phase = 'WAITING_M1';
              state.m1WaitTicks = 0;
              state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
              return;
            }
          } catch {
            /* SMC con pocas velas — permitir entrada */
          }

          // WATCHING_FRESH_DROP: monitorear vela abierta sin esperar cierre de 15m
          state.phase = 'WATCHING_FRESH_DROP';
          state.freshDropPeakRsi = prevRsi;
          state.invalidationLevel =
            direction === 'SHORT' ? prevRsi - 4.5 : prevRsi + 4.5;
          // Timestamp de la vela abierta actual — si en el próximo tick ya cerró, expire
          state.freshDropCandleTs = candles[candles.length - 1].ts * 1000;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M1-A tier=${m1aTierLabel} → WATCHING_FRESH_DROP | peak=${prevRsi.toFixed(1)} invalidation=${state.invalidationLevel.toFixed(1)}`,
            `RSI_cerrado=${currentRsi.toFixed(1)} drop_cerrado=${(prevRsi - currentRsi).toFixed(1)}pp candleTs=${new Date(state.freshDropCandleTs).toISOString()}`,
          );
          return;
        }

        // VAV sin rsi1hNorm≤40 → DESCARTADO — reset y esperar pico más fuerte.
        state.lastEvaluatedPeakRsi = prevRsi;
        state.m1Rsi = 0;
        state.m1Price = 0;
        state.m1High = 0;
        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `VAV DESCARTADO — rsi1hNorm=${rsi1hNorm.toFixed(1)} > 40 | esperando pico > ${prevRsi.toFixed(1)}`,
          `RSI=${currentRsi.toFixed(1)} mecanismo=M1-${m1Mechanism}`,
        );
        state.phase = 'WAITING_M1';
        state.m1WaitTicks = 0;
        state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
        return;
      }

      // ── WATCHING_FRESH_DROP — RSI fresco de la vela abierta ─────────────────
      if (state.phase === 'WATCHING_FRESH_DROP') {
        const { direction } = state.signal;
        const peakRsi = state.freshDropPeakRsi!;
        const openCandle = candles[candles.length - 1];

        // Si la vela que monitoreamos ya cerró (nueva vela abrió) → expire.
        // Ir a WAITING_M1: el peak fresco pasó a cerrado y se evalúa por mecanismo normal.
        if (
          state.freshDropCandleTs !== undefined &&
          openCandle.ts * 1000 !== state.freshDropCandleTs
        ) {
          state.phase = 'WAITING_M1';
          state.freshDropPeakRsi = undefined;
          state.invalidationLevel = undefined;
          state.freshDropCandleTs = undefined;
          state.lastEvaluatedPeakRsi = undefined; // permitir re-evaluar el peak ahora cerrado
          state.m1WaitTicks = 0;
          state.m1RsiExtreme = direction === 'SHORT' ? 0 : 100;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `WATCHING_FRESH_DROP: vela cerró → WAITING_M1 (peak=${peakRsi.toFixed(1)} ahora cerrado, se re-evalúa)`,
            '',
          );
          return;
        }

        // RSI incluyendo la vela en formación (closes completo)
        const freshRsiArr = calcRsiArray(closes);
        const freshRsi = freshRsiArr[freshRsiArr.length - 1];
        const freshDrop =
          direction === 'SHORT' ? peakRsi - freshRsi : freshRsi - peakRsi;

        // Si el RSI fresco superó el pico → el peak no era el techo real, reset
        const peakExceeded =
          direction === 'SHORT' ? freshRsi >= peakRsi : freshRsi <= peakRsi;

        // Gate estructural: el HIGH (SHORT) o LOW (LONG) de la vela abierta tocó m1High.
        // Si el precio alcanzó el nivel del pico M1, la tesis está rota aunque RSI no lo refleje.
        const priceBreach =
          state.m1High !== 0 &&
          (direction === 'SHORT'
            ? openCandle.h >= state.m1High
            : openCandle.l <= state.m1High);

        if (peakExceeded || priceBreach) {
          state.phase = 'WAITING_M1';
          state.freshDropPeakRsi = undefined;
          state.invalidationLevel = undefined;
          state.lastEvaluatedPeakRsi = peakRsi; // no re-evaluar el mismo pico con Lupa
          state.m1Rsi = 0;
          state.m1Price = 0;
          state.m1High = 0;
          state.m1WaitTicks = 0;
          state.m1RsiExtreme = direction === 'SHORT' ? freshRsi : freshRsi;
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            priceBreach
              ? `PRICE_BREACH_M1H — high=$${openCandle.h} tocó m1High=$${state.m1High} → WAITING_M1`
              : `WATCHING_FRESH_DROP: RSI fresco=${freshRsi.toFixed(1)} superó peak=${peakRsi.toFixed(1)} → WAITING_M1`,
            '',
          );
          return;
        }

        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `WATCHING_FRESH_DROP | RSI_fresco=${freshRsi.toFixed(1)} drop=${freshDrop.toFixed(1)}pp (necesita ≥5pp) peak=${peakRsi.toFixed(1)}`,
          `invalidation=${state.invalidationLevel?.toFixed(1)}`,
        );

        if (freshDrop >= 5) {
          const openCandle = candles[candles.length - 1];
          const slDistAbs = await this.calcSlDistAbs(
            symbol,
            state.m1High,
            openCandle.c,
          );
          const pollHandle = this.activePolls.get(symbol);
          if (pollHandle) {
            clearInterval(pollHandle);
            this.activePolls.delete(symbol);
          }
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `WATCHING_FRESH_DROP → Trigger 1m | drop_fresco=${freshDrop.toFixed(1)}pp peak=${peakRsi.toFixed(1)} inv=${state.invalidationLevel?.toFixed(1)}`,
            `precio_abierto=$${openCandle.c}`,
          );
          this.trigger.startTracking({
            signal: state.signal,
            m1Rsi: peakRsi,
            m1High: state.m1High,
            m1Price: state.m1Price,
            m1Ts: state.m1Ts,
            lupaScore: state.lupaScore,
            lupaCapitalRatio: state.lupaCapitalRatio,
            slDistAbs,
            invalidationLevel: state.invalidationLevel,
            lupaMechanism: state.m1Mechanism,
            anchorFired: state.anchorFired,
            m1PeakCount: state.m1PeakCount,
          });
        }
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
          m1Ts: state.m1Ts,
          lupaScore: state.lupaScore,
          lupaCapitalRatio: state.lupaCapitalRatio,
          slDistAbs,
          lupaMechanism: state.m1Mechanism,
          anchorFired: state.anchorFired,
          m1PeakCount: state.m1PeakCount,
          ...(state.m1Mechanism === 'CIMA' && {
            cimaPivotRsi: currentRsi,
            cimaCancelTolerance: 2.5,
            cimaEntryBuffer: 0.5,
          }),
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
    } catch (err) {
      this.logger.error(
        `[FAILURE_SWING] ${symbol}: error — ${(err as Error).message}`,
      );
    }
  }

  /**
   * Re-arma el swing a WAITING_M1 después de una entrada ejecutada.
   * Mantiene el loop 15m corriendo para detectar T2 (nuevo M1A o CIMA).
   *
   * Diferencias vs resumeFrom:
   *  - Setea lastEvaluatedPeakRsi = m1Rsi del Peak1 → previene re-evaluar el mismo pico con Lupa
   *  - Reinicia el poll si estaba apagado (viene del path Trigger que lo apaga)
   */
  rearmAfterEntry(symbol: string): void {
    const state = this.swingStates.get(symbol);
    if (!state) return;

    // Fijar el RSI del Peak1 como barrera: Lupa no re-evalúa el mismo nivel.
    state.lastEvaluatedPeakRsi = state.m1Rsi || state.lastEvaluatedPeakRsi;

    state.m1Rsi = 0;
    state.m1Price = 0;
    state.m1High = 0;
    state.m1Ts = 0;
    state.lupaScore = 0;
    state.enterOnM1 = false;
    state.m1WaitTicks = 0;
    state.m1RsiExtreme = state.signal.direction === 'SHORT' ? 0 : 100;
    state.phase = 'WAITING_M1';

    if (!this.activePolls.has(symbol)) {
      const handle = setInterval(() => void this.checkSwing(symbol), 60_000);
      this.activePolls.set(symbol, handle);
    }

    this.logger.log(
      `[FAILURE_SWING] ${symbol}: re-armado post-entrada — ` +
        `lastEvaluatedPeakRsi=${state.lastEvaluatedPeakRsi?.toFixed(1)}`,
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
      // WAITING_M1 real: reset completo incluyendo el contexto WATCHING_FRESH_DROP.
      // Llega aquí por TIMEOUT (vela cerró) o M1_INVALIDATED (RSI cerrado superó peak).
      // En ambos casos el peak viejo ya no es válido.
      state.m1Rsi = 0;
      state.m1Price = 0;
      state.m1High = 0;
      state.m1Ts = 0;
      state.lupaScore = 0;
      state.enterOnM1 = false;
      state.m1WaitTicks = 0;
      state.m1RsiExtreme = state.signal.direction === 'SHORT' ? 0 : 100;
      state.freshDropPeakRsi = undefined;
      state.invalidationLevel = undefined;
    }
    // WATCHING_FRESH_DROP: mantiene freshDropPeakRsi e invalidationLevel intactos
    // para poder relanzar el Trigger en la misma vela 15m.

    if (phase === 'WATCHING_FRESH_DROP') {
      // Al volver a WATCHING_FRESH_DROP desde el Trigger (TIMEOUT_CONTINUE o FRESH_RECOVERED),
      // limpiar freshDropCandleTs para que la nueva vela 15m sea monitoreada directamente.
      // freshDropPeakRsi e invalidationLevel se preservan (contienen el contexto del M1 original).
      state.freshDropCandleTs = undefined;
    }

    state.phase = phase;

    const existing = this.activePolls.get(symbol);
    if (existing) clearInterval(existing);
    const handle = setInterval(() => void this.checkSwing(symbol), 60_000);
    this.activePolls.set(symbol, handle);
    this.logger.log(
      `[FAILURE_SWING] ${symbol}: reanudando desde ${phase} (Trigger devolvió control)`,
    );
  }

  /**
   * CIMA — CIMA_TIMEOUT_CONTINUE.
   * Llamado por EntryExecutorService cuando el Trigger CIMA hace TIMEOUT con M1 intacto
   * y precio no consumido (ver onCimaTriggerTimeoutContinue).
   *
   * Preserva todo el contexto CIMA del SwingState:
   *   m1Rsi, m1Price, m1High, m1Ts, lupaScore, lupaCapitalRatio, m1Mechanism='CIMA'
   *
   * Solo restaura la fase a WAITING_M1_CONFIRMATION y reinicia el poll 60s.
   * En el próximo tick, checkSwing verá phase=WAITING_M1_CONFIRMATION y ejecutará
   * la lógica normal: si RSI sigue bajando → re-lanza Trigger; si recuperó → WAITING_M1.
   *
   * No toca nada de M1A (freshDropPeakRsi, invalidationLevel, freshDropCandleTs).
   * No aplica lastEvaluatedPeakRsi — CIMA nunca usa BELOW_THRESHOLD.
   */
  resumeFromCimaConfirmation(symbol: string): void {
    const state = this.swingStates.get(symbol);
    if (!state) return; // ventana invalidada mientras el Trigger corría

    // Restaurar solo la fase — todo el contexto CIMA se preserva intacto
    state.phase = 'WAITING_M1_CONFIRMATION';

    const existing = this.activePolls.get(symbol);
    if (existing) clearInterval(existing);
    const handle = setInterval(() => void this.checkSwing(symbol), 60_000);
    this.activePolls.set(symbol, handle);

    this.logger.log(
      `[FAILURE_SWING] ${symbol}: CIMA timeout-continue → WAITING_M1_CONFIRMATION ` +
        `(m1Rsi=${state.m1Rsi.toFixed(1)} m1Price=$${state.m1Price} score=${state.lupaScore})`,
    );
  }

  /**
   * Soft reset con barrera RSI — Option B para price breach.
   * Igual que resumeFrom('WAITING_M1') pero setea lastEvaluatedPeakRsi = barrierRsi
   * antes de resetear, forzando que el próximo M1A/CIMA tenga RSI más extremo.
   */
  resumeFromWithBarrier(
    symbol: string,
    phase: SwingState['phase'],
    barrierRsi: number,
  ): void {
    const state = this.swingStates.get(symbol);
    if (!state) return;

    state.lastEvaluatedPeakRsi = barrierRsi;
    this.resumeFrom(symbol, phase);
    this.logger.log(
      `[FAILURE_SWING] ${symbol}: barrera RSI=${barrierRsi.toFixed(1)} seteada — próximo M1 debe ser más extremo`,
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
    prev1hExtremeRsi?: number | null;
    rsi1hSlope4h?: number;
    shape1h?: string;
    prevPeakRsi1h?: number | null;
    /** dropInATRs: distancia precio actual → high 30d (168 velas 4h) en unidades ATR4h.
     *  DISCARD si score=3 y dropInATRs>12 (h76, OOS 16 sym: WR 60.8% → sin edge). */
    dropInATRs?: number;
  }> {
    try {
      const [candles4h, candles1h] = await Promise.all([
        this.fetcher.symKlines(symbol, '4h', 170), // 170 = 30d (~168) + buffer ATR warmup
        this.fetcher.symKlines(symbol, '1h', 100), // 100 velas = ~4 días, cubre ventana 16h + warmup RSI
      ]);

      const result: {
        rsi4hDirectional?: number;
        macdHistSlope4h?: number;
        macdHistSlope1h?: number;
        barsSinceFlip4h?: number;
        prev1hExtremeRsi?: number | null;
        /** Slope RSI 1h: valor actual menos valor hace 4h. Negativo = declive (validado h39: +7-11pp OOS para CIMA). */
        rsi1hSlope4h?: number;
        /** Forma del RSI 1h (ZigZag + shape classifier) — legacy, no usada en V3a */
        shape1h?: string;
        /** RSI del pico previo en 1h (zigzag) — lower-high gate CIMA V3a */
        prevPeakRsi1h?: number | null;
        /** Distancia precio→high 30d en unidades ATR 4h — filtro DISCARD score=3 h76 */
        dropInATRs?: number;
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

        // dropInATRs: distancia precio→high 30d normalizada por ATR 4h
        // Ventana 30d = 168 velas 4h. Con 170 velas disponibles hay margen.
        if (candles4h.length >= 28 && signalDir === 'SHORT') {
          const win30d = candles4h.slice(-168);
          const high30d = Math.max(...win30d.map((c) => c.h));
          const currentPrice = candles4h[last4h].c;
          const atr4h = calcAtr14(
            candles4h.map((c) => c.h),
            candles4h.map((c) => c.l),
            candles4h.map((c) => c.c),
          );
          result.dropInATRs =
            atr4h > 0 ? Math.abs(currentPrice - high30d) / atr4h : 0;
        }
      }

      if (candles1h.length >= 30) {
        const closes1h = candles1h.map((c) => c.c);
        const hist1h = calcMacdHist(closes1h);
        const last1h = closes1h.length - 1;
        result.macdHistSlope1h = hist1h[last1h] - hist1h[last1h - 1];

        // ── Extremo 1h para CIMA (pico para SHORT, trough para LONG) ─────────
        const direction =
          this.swingStates.get(symbol)?.signal.direction ?? 'SHORT';
        const rsi1hArr = calcRsiArray(closes1h);
        const nowMs = candles1h[candles1h.length - 1].ts * 1000;
        const cutoffMs = nowMs - 16 * 3_600_000;
        const RSI_PEAK_MIN = 48;
        const RSI_TROUGH_MAX = 52;

        let bestTs = 0;
        let bestRsi: number | null = null;

        for (let i = 1; i < candles1h.length - 1; i++) {
          const ts = candles1h[i].ts * 1000;
          if (ts < cutoffMs || ts >= nowMs) continue;
          const r = rsi1hArr[i];
          if (isNaN(r)) continue;

          if (direction === 'SHORT') {
            // Pico local: máximo local RSI ≥ 48
            if (
              r > rsi1hArr[i - 1] &&
              r > rsi1hArr[i + 1] &&
              r >= RSI_PEAK_MIN
            ) {
              if (ts > bestTs) {
                bestTs = ts;
                bestRsi = r;
              }
            }
          } else {
            // Trough local: mínimo local RSI ≤ 52
            if (
              r < rsi1hArr[i - 1] &&
              r < rsi1hArr[i + 1] &&
              r <= RSI_TROUGH_MAX
            ) {
              if (ts > bestTs) {
                bestTs = ts;
                bestRsi = r;
              }
            }
          }
        }

        result.prev1hExtremeRsi = bestRsi;

        // Slope RSI 1h: RSI actual vs hace 4 velas (4h). Validado h39.
        if (last1h >= 4) {
          result.rsi1hSlope4h = rsi1hArr[last1h] - rsi1hArr[last1h - 4];
        }

        // Shape RSI 1h (legacy, no usada en V3a)
        result.shape1h = computeShape1h(rsi1hArr);
        // Pico previo RSI 1h para lower-high gate (CIMA Score V3a)
        result.prevPeakRsi1h = getPrevPeakRsi1h(rsi1hArr);
      }

      return result;
    } catch {
      // Si falla el fetch extra, Lupa degrada sin penalización
      return {};
    }
  }

  /**
   * Calcula la distancia absoluta del SL en unidades de precio.
   * Fórmula: |m1High - refPrice| + ATR_4h × atr_mult (leído de matrix-params.json).
   * El IcMatrixExecutorService convierte esta distancia a % usando el fill price real.
   */
  async calcSlDistAbs(
    symbol: string,
    m1High: number,
    refPrice: number,
  ): Promise<number> {
    const paramsPath = path.resolve(
      __dirname,
      '../../../../../scripts/motor/data/matrix-params.json',
    );
    const params = JSON.parse(fs.readFileSync(paramsPath, 'utf-8')) as {
      global?: { atr_mult?: number };
    };
    const atrMult: number = params?.global?.atr_mult ?? 0.2;

    const candles4h = await this.fetcher.symKlines(symbol, '4h', 20);
    const atr = calcAtr14(
      candles4h.map((c) => c.h),
      candles4h.map((c) => c.l),
      candles4h.map((c) => c.c),
    );
    return computeSlDist(m1High, refPrice, atr, atrMult);
  }

  /** Emite la señal de entrada (ruta M2 — sin Trigger 1m) con slDistAbs para el executor */
  private async executeEntry(
    symbol: string,
    state: SwingState,
    entryPrice: number,
  ): Promise<void> {
    this.stopTracking(symbol);

    const { direction } = state.signal;

    let slDistAbs: number;
    try {
      slDistAbs = await this.calcSlDistAbs(symbol, state.m1High, entryPrice);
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
      slDistAbs,
      sl_pct: 0,
      tp_pct: 0,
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
}
