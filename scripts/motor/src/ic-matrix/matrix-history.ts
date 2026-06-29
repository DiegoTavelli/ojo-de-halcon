/**
 * matrix-history.ts
 *
 * Writer append-only para el historial de ventanas IC Matrix.
 * Escribe en scripts/motor/data/history/YYYY-MM-DD.jsonl
 *
 * Ciclo de vida de un record:
 *   1. writeHistory()   — cuando la ventana sale de pending (sellado)
 *   2. updateHistory()  — cuando closePosition() obtiene el resultado TP/SL
 */

import * as fs from 'fs';
import * as path from 'path';
import type { IcSignal, InvalidationReason } from './ic-matrix.types';

// ─── Schema ───────────────────────────────────────────────────────────────────

export type HistoryStatus =
  | 'ENTERED' // entró al exchange — pendiente de resultado
  | 'TP' // cerró con ganancia
  | 'SL' // cerró con pérdida
  | 'INVALIDATED' // S1_FLIP / OPPOSITE_SIGNAL
  | 'EXPIRED' // H3_EXPIRED / TIMEOUT
  | 'LUPA_FAIL'; // llegó a M1 pero Lupa rechazó el score

export interface MatrixHistoryRecord {
  _schema: 'matrix_history_v1';
  trade_id: string;
  date: string; // YYYY-MM-DD (ART)
  symbol: string;
  direction: 'SHORT' | 'LONG';
  status: HistoryStatus;
  // Invalidación
  invalidation_reason?: InvalidationReason;
  // Señal completa al momento de sellado
  signal: IcSignal;
  // Lupa (si llegó a ese punto)
  lupa_score?: number;
  lupa_mechanism?: 'M1A' | 'CIMA' | null;   // mecanismo que detectó el M1
  lupa_capital_ratio?: number;               // ratio de capital calculado por Lupa
  lupa_rsi1h?: number;                       // RSI 1h en el momento del M1
  m1_rsi?: number;                           // RSI 15m en el pico M1
  m1_ts?: string;                            // ISO — timestamp del pico M1
  // Entrada (si entró — enriquecido por ic-matrix-executor tras colocar la orden)
  entry_price?: number;
  tp_price?: number;
  sl_price?: number;
  capital_usd?: number;
  leverage?: number;
  // Cierre (si cerró)
  exit_price?: number;
  outcome?: 'TP_HIT' | 'SL_HIT' | 'RECONCILER' | 'MANUAL';
  pnl_usd?: number;
  duration_ms?: number;
  // Timestamps
  opened_at: string; // ISO — cuando se abrió la ventana
  sealed_at: string; // ISO — cuando salió de pending
  closed_at?: string; // ISO — cuando cerró la posición (si aplica)
}

// ─── Path ─────────────────────────────────────────────────────────────────────

const HISTORY_DIR = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/history',
);

function todayArt(): string {
  // ART = UTC-3
  const d = new Date(Date.now() - 3 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function historyPath(date: string): string {
  return path.join(HISTORY_DIR, `${date}.jsonl`);
}

function ensureDir(): void {
  if (!fs.existsSync(HISTORY_DIR)) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
  }
}

// ─── API pública ──────────────────────────────────────────────────────────────

/** Sella una ventana que acaba de salir de pending. */
export function writeHistory(record: MatrixHistoryRecord): void {
  try {
    ensureDir();
    const file = historyPath(record.date);
    fs.appendFileSync(file, JSON.stringify(record) + '\n');
  } catch {
    /* nunca romper el flujo principal */
  }
}

/**
 * Actualiza un record existente con datos de cierre (TP/SL).
 * Reescribe solo la línea del trade_id en el archivo del día.
 */
export function updateHistory(
  tradeId: string,
  patch:
    | {
        // Patch de ejecución — llamado tras colocar la orden en el exchange
        entry_price: number;
        tp_price: number;
        sl_price: number;
        capital_usd: number;
        leverage: number;
      }
    | {
        // Patch de cierre — llamado al cerrar la posición (TP/SL)
        status: 'TP' | 'SL';
        exit_price: number;
        outcome: 'TP_HIT' | 'SL_HIT' | 'RECONCILER' | 'MANUAL';
        pnl_usd: number | null;
        duration_ms: number;
        closed_at: string;
      },
): void {
  try {
    // Candidatos de fecha: primero la del trade_id, luego hoy y ayer ART.
    // Necesario porque señales generadas cerca de medianoche UTC tienen date
    // del día anterior en el trade_id pero el record se escribe en el día ART actual.
    const candidateDates: string[] = [];
    const datePart = tradeId.split('-').slice(1, 2)[0]; // '20260608'
    if (datePart && datePart.length === 8) {
      candidateDates.push(
        `${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6, 8)}`,
      );
    }
    const nowArt = Date.now() - 3 * 3600 * 1000;
    const todayArt = new Date(nowArt).toISOString().slice(0, 10);
    const yesterdayArt = new Date(nowArt - 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    for (const d of [todayArt, yesterdayArt]) {
      if (!candidateDates.includes(d)) candidateDates.push(d);
    }

    for (const date of candidateDates) {
      const file = historyPath(date);
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, 'utf-8').trim();
      if (!raw) continue;
      const lines = raw.split('\n');
      const hasMatch = lines.some((line) => {
        try {
          return (JSON.parse(line) as MatrixHistoryRecord).trade_id === tradeId;
        } catch {
          return false;
        }
      });
      if (!hasMatch) continue;
      const updated = lines.map((line) => {
        try {
          const rec = JSON.parse(line) as MatrixHistoryRecord;
          if (rec.trade_id !== tradeId) return line;
          return JSON.stringify({ ...rec, ...patch });
        } catch {
          return line;
        }
      });
      fs.writeFileSync(file, updated.join('\n') + '\n');
      return;
    }
  } catch {
    /* nunca romper el flujo principal */
  }
}

/** Lee todos los records de un día (para la UI). */
export function readHistoryDay(date: string): MatrixHistoryRecord[] {
  try {
    const file = historyPath(date);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf-8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as MatrixHistoryRecord)
      .reverse(); // más reciente primero
  } catch {
    return [];
  }
}

/** Lista los últimos N días que tienen archivo (para paginación en UI). */
export function listHistoryDates(limit = 30): string[] {
  try {
    ensureDir();
    return fs
      .readdirSync(HISTORY_DIR)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => f.replace('.jsonl', ''))
      .sort()
      .reverse()
      .slice(0, limit);
  } catch {
    return [];
  }
}
