import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FetcherService } from '../fetcher/fetcher.service';
import { SessionService } from '../session/session.service';
import { ExecutorService } from '../executor/executor.service';
import { TradesService } from '../trades/trades.service';
import { NotifyService } from '../notify/notify.service';
import {
  SignalEvent,
  FetchResponse,
  DecisionEvent,
  TradeRecord,
} from '../types';
import * as fs from 'fs';
import * as path from 'path';

const SIGNAL_LOG = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/signal.log',
);
fs.mkdirSync(path.dirname(SIGNAL_LOG), { recursive: true });

export interface PendingSignal {
  signal: SignalEvent;
  fetchResponse?: FetchResponse;
  decision?: DecisionEvent;
  createdAt: number;
}

@Injectable()
export class SignalService {
  private readonly logger = new Logger(SignalService.name);
  private pending: PendingSignal | null = null;

  constructor(
    private readonly fetcher: FetcherService,
    private readonly session: SessionService,
    private readonly executor: ExecutorService,
    private readonly trades: TradesService,
    private readonly notify: NotifyService,
  ) {}

  async registerSignal(signal: SignalEvent): Promise<SignalEvent> {
    const config = this.session.getConfig();

    if (config && config.auto_fetch.length > 0) {
      this.logger.log(
        `Auto-fetching ${config.auto_fetch.length} keys para ${signal.id}`,
      );
      signal.auto_fetched = (await this.fetcher.fetchMany(
        config.auto_fetch,
        signal.symbol,
      )) as SignalEvent['auto_fetched'];
    }

    this.pending = { signal, createdAt: Date.now() };

    const minScore =
      signal.direction === 'SHORT'
        ? (config?.short_min_score ?? 8)
        : (config?.long_min_score ?? 10);

    if (signal.snapshot.score >= minScore) {
      fs.appendFileSync(
        SIGNAL_LOG,
        `${signal.id} ${signal.direction} score=${signal.snapshot.score} ts=${Date.now()}\n`,
      );
    }

    process.stdout.write(
      `[ALERT:SIGNAL] ${signal.id} — ${signal.direction} score=${signal.snapshot.score} — GET /signal/pending\n`,
    );

    await this.notify.send(
      `📡 <b>SEÑAL DETECTADA</b>\n` +
        `${signal.direction} ${signal.symbol} score=${signal.snapshot.score}\n` +
        `RSI=${signal.snapshot.rsi_15m} pump=${signal.snapshot.pump_24h}% vol=${signal.snapshot.vol_ratio}x\n` +
        `BTC 4h=${signal.snapshot.btc_bias_4h} SMC=${signal.snapshot.smc_bias_1h}\n` +
        `→ Evaluando con Claude...`,
    );

    return signal;
  }

  getPending(): PendingSignal {
    if (!this.pending) throw new NotFoundException('No hay señal pendiente');
    return this.pending;
  }

  async handleFetchRequest(id: string, keys: string[]): Promise<FetchResponse> {
    if (!this.pending || this.pending.signal.id !== id) {
      throw new NotFoundException(`Señal ${id} no encontrada`);
    }

    this.logger.log(`Fetch request para ${id}: ${keys.join(', ')}`);
    const data = await this.fetcher.fetchMany(keys, this.pending.signal.symbol);

    const response: FetchResponse = {
      event: 'FETCH_RESPONSE',
      signal_id: id,
      data,
    };
    this.pending.fetchResponse = response;
    return response;
  }

  async handleDecision(
    id: string,
    decision: DecisionEvent,
  ): Promise<TradeRecord> {
    if (!this.pending || this.pending.signal.id !== id) {
      throw new NotFoundException(`Señal ${id} no encontrada`);
    }

    this.pending.decision = decision;
    const signal = this.pending.signal;

    const record: TradeRecord = {
      signal_id: id,
      symbol: signal.symbol,
      direction: signal.direction,
      decision: decision.decision,
      confidence: decision.confidence,
      reasoning: decision.reasoning,
      status: 'CLOSED',
      snapshot_at_entry: {
        price: signal.snapshot.price,
        rsi_15m: signal.snapshot.rsi_15m,
        pump_24h: signal.snapshot.pump_24h,
        vol_ratio: signal.snapshot.vol_ratio,
        smc_bias_1h: signal.snapshot.smc_bias_1h,
        btc_bias_4h: signal.snapshot.btc_bias_4h,
        choch: signal.snapshot.choch,
        score: signal.snapshot.score,
        ...signal.auto_fetched,
      },
    };

    if (decision.decision === 'ENTRAR' && decision.execute) {
      this.logger.log(
        `ENTRAR ${signal.direction} ${signal.symbol} — ejecutando orden`,
      );
      process.stdout.write(
        `[INFO:EXECUTING] ${id} — ${signal.direction} ${signal.symbol} capital=${decision.execute.capital} lev=${decision.execute.leverage}x\n`,
      );
      try {
        const result = await this.executor.execute(
          signal.symbol,
          decision.execute,
        );

        const entryPrice = result.fill.price;
        const maxTimeH = decision.execute.max_time_h ?? 24;
        const maxTimeAt = Date.now() + maxTimeH * 3_600_000;

        record.status = 'OPEN';
        record.entry_price = entryPrice;
        record.qty = result.fill.qty;
        record.sl_pct = decision.execute.sl_pct;
        record.tp_pct = decision.execute.tp_pct;
        record.sl_algo_id = result.slAlgoId;
        record.tp_algo_id = result.tpAlgoId;
        record.max_time_at = maxTimeAt;
        record.executed_at = Date.now();
        if (record.snapshot_at_entry) {
          record.snapshot_at_entry.leverage = decision.execute.leverage;
        }

        process.stdout.write(
          `[INFO:FILLED] ${id} — entry=${entryPrice} SL=${result.slPrice} TP=${result.tpPrice} maxTime=${maxTimeH}h sl_algo=${result.slAlgoId} tp_algo=${result.tpAlgoId}\n`,
        );

        await this.notify.send(
          `✅ <b>ORDEN EJECUTADA</b>\n` +
            `${signal.direction} ${signal.symbol}\n` +
            `Entry: $${entryPrice} | Qty: ${result.fill.qty}\n` +
            `SL: $${result.slPrice} | TP: $${result.tpPrice}\n` +
            `MAX_TIME: ${maxTimeH}h | Capital: $${decision.execute.capital} × ${decision.execute.leverage}x`,
        );

        this.executor.launchMonitor(
          id,
          signal.symbol,
          decision.execute,
          result,
        );
      } catch (e) {
        this.logger.error(`Error ejecutando orden: ${e}`);
        process.stdout.write(`[ERROR:EXECUTION] ${id} — ${e}\n`);
        await this.notify.send(
          `❌ <b>ERROR EN EJECUCIÓN</b>\n${signal.direction} ${signal.symbol}\n${e}`,
        );
      }
    } else {
      process.stdout.write(
        `[INFO:SKIP] ${id} — ${decision.decision}: ${decision.reasoning.slice(0, 80)}\n`,
      );
    }

    this.trades.add(record);
    this.pending = null;
    return record;
  }

  clearPending(): void {
    this.pending = null;
  }
}
