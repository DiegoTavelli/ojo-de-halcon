import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FetcherService } from '../fetcher/fetcher.service';
import { SessionService } from '../session/session.service';
import {
  SignalEvent,
  FetchResponse,
  DecisionEvent,
  TradeRecord,
} from '../types';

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
  ) {}

  async registerSignal(signal: SignalEvent): Promise<SignalEvent> {
    const config = this.session.getConfig();

    // Auto-fetch keys definidas en session config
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

    // Stdout: Claude Code Monitor lo intercepta
    process.stdout.write(
      `[ALERT:SIGNAL] ${signal.id} — ${signal.direction} score=${signal.snapshot.score} — GET /signal/pending\n`,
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
    };

    if (decision.decision === 'ENTRAR' && decision.execute) {
      this.logger.log(
        `ENTRAR ${signal.direction} ${signal.symbol} — ejecutando orden`,
      );
      process.stdout.write(
        `[INFO:EXECUTING] ${id} — ${signal.direction} ${signal.symbol} capital=${decision.execute.capital} lev=${decision.execute.leverage}x\n`,
      );
      // La ejecución real via Binance API se integrará aquí
      // Por ahora registra la intención y lanza monitor-v2 via stdout
      process.stdout.write(
        `[INFO:LAUNCH_MONITOR] ${id} — ob_high=${decision.execute.monitor_params.ob_high} ob_low=${decision.execute.monitor_params.ob_low} rsi_entry=${decision.execute.monitor_params.rsi_entry}\n`,
      );
      record.sl_pct = decision.execute.sl_pct;
      record.tp_pct = decision.execute.tp_pct;
      record.executed_at = Date.now();
    } else {
      process.stdout.write(
        `[INFO:SKIP] ${id} — ${decision.decision}: ${decision.reasoning.slice(0, 80)}\n`,
      );
    }

    this.pending = null;
    return record;
  }

  clearPending(): void {
    this.pending = null;
  }
}
