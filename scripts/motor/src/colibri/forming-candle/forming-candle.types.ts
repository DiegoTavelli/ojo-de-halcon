// ── Forming Candle Worker — tipos ─────────────────────────────────────────────
// Estado y snapshots del worker que monitorea la vela 15m en formación.
//
// Ciclo de vida:
//   activate()  → filters passed, worker toma el control de la entrada
//   polling 20s → captura snapshots, evalúa ventana deslizante
//   ENTER       → 2/4 snapshots confirman en minuto 5-12 → ejecutar orden
//   EXPIRED     → llegó al minuto 12+ sin confirmar → re-analizar vela cerrada
//   deactivate()→ posición abierta o signal cancelado externamente

import type { ColibriSignal } from '../colibri.config';

export interface FormingSnapshot {
  ts: number;
  minutesElapsed: number;
  // Señales del snapshot
  obRatio: number; // bid/ask — fresco cada 20s
  midClv: number; // CLV de última vela 5m cerrada: dónde cerró el precio en su rango
  volRate: number; // vol última vela 5m cerrada / (vol20avg/3) — baseline por período 5m
  bodyBias: boolean; // vela 15m: precio se movió en la dirección correcta desde el open
  // Patrón secuencial documentado (Volume Dry-Up — ATAS/Wyckoff)
  volDecline: boolean; // vol última 5m < vol penúltima 5m → agotamiento direccional
  // Score del snapshot: 0-4 (base) + bonus 0-1 por volDecline
  score: number;
  // RSI en el momento del snapshot — para calcular velocity entre snaps
  rsiAtSnapshot?: number;
}

export interface FormingCandleState {
  signal: ColibriSignal;
  direction: 'SHORT' | 'LONG';
  tradeId: string;
  enqueuedAt: number;
  ctxSnap: Record<string, unknown> | null;
  requirePeak2: boolean;
  triggerCandleScore: number; // score de la vela cerrada que disparó el signal
  /**
   * Umbral dinámico de confirmaciones requeridas en la ventana.
   * NONE/LOW (score 0-1) → 3/4  (setup débil, exige más confirmación)
   * MEDIUM/HIGH (score 2+) → 2/4 (setup sólido, umbral estándar)
   */
  confirmThreshold: number;
  /** Score mínimo por snapshot para contar como confirmación. Normal=2, M1_EARLY=3. */
  snapshotConfirmScore: number;
  /** Minuto mínimo de la vela 15m para empezar a evaluar. Default=5. LONG M1_EARLY=10. */
  minMinutes: number;
  /**
   * RSI del peak1 al momento de activación M1_EARLY.
   * Si definido: el worker chequea en cada snap que el live drop siga ≥ 5pts.
   * Si recupera (<5pts) → DEFER_TO_M2: tesis rota, engine retoma.
   */
  peak1Rsi?: number;
  vol20avg: number;
  snapshots: FormingSnapshot[];
  candleSlot: number; // slot 15m actual (Math.floor(ms/900_000))
  interval: NodeJS.Timeout | null;
  sessionId: string; // FORM-YYYYMMDD-SYMBOL-DIR-SUFFIX
  activatedAt: number; // Date.now() al activar
  onConfirmed: (signal: ColibriSignal) => void;
  onExpired: (symbol: string) => void;
  /**
   * Worker detectó RSI moviéndose contra la dirección del trade (M2 formándose).
   * El worker se apaga y devuelve el control al RSI pattern engine.
   * El pending signal sigue vivo — el orquestador reanuda el tracking de M2.
   */
  onDeferToM2: (symbol: string) => void;
}

// Parámetros del algoritmo de ventana deslizante
export const FORMING_CONFIG = {
  POLL_MS: 20_000, // polling cada 20s
  WINDOW_SIZE: 4, // ventana de N snapshots
  CONFIRM_THRESHOLD: 2, // M/N confirmaciones para entrada (laxo — ajustar con datos)
  MIN_MINUTES: 5, // mínimo tiempo en la vela antes de entrar
  MAX_MINUTES: 12, // después de este minuto → no entrar, esperar cierre
  // Score mínimo de snapshot para contar como confirmación
  SNAPSHOT_CONFIRM_SCORE: 2,
} as const;
