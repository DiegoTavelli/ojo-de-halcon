import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { TradeRecord } from '../types';
import { NotifyService } from '../notify/notify.service';
import { ExecutorService } from '../executor/executor.service';

const DATA_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/trades.json',
);

@Injectable()
export class TradesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TradesService.name);
  private records: TradeRecord[] = [];
  private cronHandle: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly notify: NotifyService,
    private readonly executor: ExecutorService,
  ) {}

  onModuleInit(): void {
    this.loadFromDisk();
    this.cronHandle = setInterval(() => void this.checkMaxTime(), 60_000);
  }

  onModuleDestroy(): void {
    if (this.cronHandle) clearInterval(this.cronHandle);
  }

  // ─── Persistencia ────────────────────────────────────────────────────────────

  private loadFromDisk(): void {
    try {
      const dir = path.dirname(DATA_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(DATA_PATH)) {
        this.records = JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'));
        const open = this.records.filter((r) => r.status === 'OPEN').length;
        this.logger.log(
          `Trades cargados: ${this.records.length} total, ${open} abiertos`,
        );
      } else {
        this.logger.log('No hay trades.json previo — iniciando vacío');
      }
    } catch (e) {
      this.logger.error(`Error cargando trades.json: ${e}`);
    }
  }

  private saveToDisk(): void {
    try {
      fs.writeFileSync(DATA_PATH, JSON.stringify(this.records, null, 2));
    } catch (e) {
      this.logger.error(`Error guardando trades.json: ${e}`);
    }
  }

  // ─── CRUD ────────────────────────────────────────────────────────────────────

  add(record: TradeRecord): void {
    this.records.push(record);
    this.saveToDisk();
  }

  update(signal_id: string, updates: Partial<TradeRecord>): void {
    const idx = this.records.findIndex((r) => r.signal_id === signal_id);
    if (idx === -1) return;
    this.records[idx] = { ...this.records[idx], ...updates };
    this.saveToDisk();
  }

  open(): TradeRecord[] {
    return this.records.filter(
      (r) => r.status === 'OPEN' && r.decision === 'ENTRAR',
    );
  }

  today(): TradeRecord[] {
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    return this.records.filter(
      (r) => r.executed_at && r.executed_at >= todayStart.getTime(),
    );
  }

  all(): TradeRecord[] {
    return this.records;
  }

  countTodayExecuted(): number {
    return this.today().filter((r) => r.decision === 'ENTRAR').length;
  }

  // ─── MAX_TIME cron ───────────────────────────────────────────────────────────

  private async checkMaxTime(): Promise<void> {
    const now = Date.now();
    const expired = this.open().filter(
      (r) => r.max_time_at && r.max_time_at <= now,
    );

    for (const trade of expired) {
      const hoursOpen = Math.round(
        (now - (trade.executed_at ?? now)) / 3_600_000,
      );
      this.logger.warn(
        `MAX_TIME vencido: ${trade.signal_id} ${trade.direction} ${trade.symbol} (${hoursOpen}h)`,
      );

      if (!trade.qty) {
        await this.notify.send(
          `⏱ <b>MAX_TIME vencido — qty desconocido</b>\n` +
            `${trade.direction} ${trade.symbol} — ${hoursOpen}h abierto\n` +
            `Entry: ${trade.entry_price} | Cerrá manualmente`,
        );
        this.update(trade.signal_id, {
          status: 'CLOSED',
          exit_reason: 'MAX_TIME_MANUAL',
          closed_at: now,
        });
        continue;
      }

      try {
        const exitPrice = await this.executor.closeMarket(
          trade.symbol,
          trade.direction,
          trade.qty,
        );
        const leverage = (trade.snapshot_at_entry?.leverage as number) || 1;
        const pnlRaw = trade.entry_price
          ? trade.direction === 'SHORT'
            ? (trade.entry_price - exitPrice) * trade.qty * leverage
            : (exitPrice - trade.entry_price) * trade.qty * leverage
          : 0;
        const pnlStr =
          pnlRaw >= 0
            ? `+$${pnlRaw.toFixed(2)}`
            : `-$${Math.abs(pnlRaw).toFixed(2)}`;

        this.update(trade.signal_id, {
          status: 'CLOSED',
          exit_reason: 'MAX_TIME',
          exit_price: exitPrice,
          pnl: parseFloat(pnlRaw.toFixed(2)),
          closed_at: now,
        });

        process.stdout.write(
          `[INFO:MAX_TIME_CLOSE] ${trade.signal_id} — ${trade.direction} ${trade.symbol} exit=${exitPrice} pnl=${pnlStr}\n`,
        );

        await this.notify.send(
          `⏱ <b>MAX_TIME — Cerrado automático</b>\n` +
            `${trade.direction} ${trade.symbol}\n` +
            `Entry: $${trade.entry_price} → Exit: $${exitPrice}\n` +
            `PnL: ${pnlStr} (${hoursOpen}h abierto)`,
        );
      } catch (e) {
        this.logger.error(`Error cerrando MAX_TIME ${trade.signal_id}: ${e}`);
        this.executor.logTradeError(
          `MAX_TIME_CLOSE ${trade.symbol} ${trade.direction} ${trade.signal_id}`,
          String(e),
        );
        await this.notify.send(
          `❌ <b>MAX_TIME — Error al cerrar</b>\n` +
            `${trade.direction} ${trade.symbol} — cerrá manualmente\n${e}`,
        );
      }
    }
  }
}
