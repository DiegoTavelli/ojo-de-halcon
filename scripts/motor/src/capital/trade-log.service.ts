import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

const LOG_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/trade-log.json',
);

export interface TradeLogEntry {
  date: string;
  symbol: string;
  model: string;
  direction: 'LONG' | 'SHORT';
  trade_id?: number;
  entry: number;
  exit_price: number;
  qty: number;
  margin: number;
  leverage: number;
  outcome: 'TP_HIT' | 'SL_HIT' | 'TRAILING_STOP' | 'MANUAL' | 'RECONCILER';
  pnl: number;
  note?: string;
}

interface TradeLog {
  _comment: string;
  trades: TradeLogEntry[];
}

@Injectable()
export class TradeLogService {
  private readonly logger = new Logger(TradeLogService.name);

  private read(): TradeLog {
    try {
      return JSON.parse(fs.readFileSync(LOG_PATH, 'utf-8')) as TradeLog;
    } catch {
      return {
        _comment:
          'Historial inmutable de operaciones cerradas. Solo append — nunca se edita ni se borra.',
        trades: [],
      };
    }
  }

  private write(log: TradeLog): void {
    fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2));
  }

  /** Agrega una operación cerrada al historial. Siempre append, nunca modifica. */
  append(entry: TradeLogEntry): void {
    const log = this.read();
    log.trades.push(entry);
    this.write(log);
    this.logger.log(
      `trade-log: ${entry.symbol} ${entry.direction} ${entry.outcome} pnl=${entry.pnl >= 0 ? '+' : ''}${entry.pnl.toFixed(2)}`,
    );
  }

  /** PnL neto del día actual */
  todayPnl(): number {
    const log = this.read();
    const today = new Date().toISOString().slice(0, 10);
    return log.trades
      .filter((t) => t.date === today)
      .reduce((sum, t) => sum + t.pnl, 0);
  }

  /** Todas las operaciones (readonly) */
  all(): TradeLogEntry[] {
    return this.read().trades;
  }
}
