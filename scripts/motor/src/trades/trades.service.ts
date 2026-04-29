import { Injectable } from '@nestjs/common';
import { TradeRecord } from '../types';

@Injectable()
export class TradesService {
  private records: TradeRecord[] = [];

  add(record: TradeRecord): void {
    this.records.push(record);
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
}
