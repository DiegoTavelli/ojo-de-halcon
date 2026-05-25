import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

const LIVE_OPS_DIR = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations',
);
const COLIBRI_OPS_DIR = path.resolve(LIVE_OPS_DIR, 'colibri');
const TRADES_DIR = path.resolve(COLIBRI_OPS_DIR, 'trades');

// Schema de cada trade tal como lo guarda appendLiveOp
interface LiveTrade {
  ts_open: string;
  ts_close: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entry: number;
  exit: number;
  tp: number;
  sl: number;
  qty: number;
  pnl_usd: number;
  pnl_net_usd?: number;
  fees_usd: number;
  pnl_source: string;
  outcome: string;
  score: number;
  conviction: string;
  rsi_entry: number;
  rsi_1h_entry: number;
  vol_entry: number;
  mecha_entry: number;
  btc_bias: string;
  hour_utc: number;
  funding_entry: number;
  bb_pct_entry: number;
  trade_id?: string;
  entry_trigger?: string;
  exit_source?: string;
  exit_class?: string;
}

// Schema que espera SmartChart
export interface AnalyticsTrade {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  tp: number;
  sl: number;
  result: 'TP' | 'SL' | 'TS' | 'PRESSURE' | 'MAX_TIME';
  pnl: number;
  pnlNet: number;
  fees: number;
  win: boolean;
  capitalUsed: number;
  score: number;
  conviction: string;
  rsi_entry: number;
  rsi_1h_entry: number;
  vol_entry: number;
  mecha_entry: number;
  btc_bias: string;
  hour_utc: number;
  funding_entry: number;
  bb_pct_entry: number;
  trade_id?: string;
  entry_trigger?: string;
  exit_source?: string;
  exit_class?: string;
}

export interface AnalyticsResponse {
  source: 'live';
  generatedAt: number;
  params: { capital: number; leverage: number; tp: number; sl: number };
  dateRange: { from: string; to: string };
  trades: AnalyticsTrade[];
  summary: {
    total: number;
    wins: number;
    losses: number;
    winRate: number;
    totalPnl: number;
    totalPnlNet: number;
    bySymbol: Record<string, { total: number; wins: number; pnl: number }>;
    byOutcome: Record<string, number>;
    byEntryTrigger: Record<string, { total: number; wins: number }>;
  };
}

function outcomeToResult(
  outcome: string,
  pnl_usd: number,
): AnalyticsTrade['result'] {
  if (outcome === 'TP_HIT') return pnl_usd >= 0 ? 'TP' : 'SL';
  // SL_HIT con PnL positivo = ColibriGuard movió el SL a zona de ganancia (PROFIT_LOCK real)
  if (outcome === 'SL_HIT' || outcome === 'SL_BE_HIT')
    return pnl_usd > 0 ? 'TS' : 'SL';
  if (outcome === 'PROFIT_LOCK_HIT') return 'TS';
  if (outcome === 'PRESSURE_EXIT') return 'PRESSURE';
  return 'MAX_TIME';
}

function mapTrade(raw: LiveTrade, idx: number): AnalyticsTrade {
  const result = outcomeToResult(raw.outcome, raw.pnl_usd);
  const pnlNet =
    raw.pnl_net_usd ?? parseFloat((raw.pnl_usd - raw.fees_usd).toFixed(2));
  return {
    id: raw.trade_id ?? `live-${idx}`,
    symbol: raw.symbol,
    direction: raw.direction,
    entryTime: Math.floor(new Date(raw.ts_open).getTime() / 1000),
    exitTime: Math.floor(new Date(raw.ts_close).getTime() / 1000),
    entryPrice: raw.entry,
    exitPrice: raw.exit,
    tp: raw.tp,
    sl: raw.sl,
    result,
    pnl: raw.pnl_usd,
    pnlNet,
    fees: raw.fees_usd,
    win: raw.pnl_usd > 0,
    capitalUsed: raw.qty * raw.entry,
    score: raw.score,
    conviction: raw.conviction,
    rsi_entry: raw.rsi_entry,
    rsi_1h_entry: raw.rsi_1h_entry,
    vol_entry: raw.vol_entry,
    mecha_entry: raw.mecha_entry,
    btc_bias: raw.btc_bias,
    hour_utc: raw.hour_utc,
    funding_entry: raw.funding_entry,
    bb_pct_entry: raw.bb_pct_entry,
    trade_id: raw.trade_id,
    entry_trigger: raw.entry_trigger,
    exit_source: raw.exit_source,
    exit_class: raw.exit_class,
  };
}

@Injectable()
export class ColibriAnalyticsService {
  getAnalytics(options: {
    symbol?: string;
    from?: string;
    to?: string;
  }): AnalyticsResponse {
    const allTrades: AnalyticsTrade[] = [];

    if (!fs.existsSync(COLIBRI_OPS_DIR)) {
      return this.buildResponse([], options);
    }

    const files = fs
      .readdirSync(TRADES_DIR)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();

    const fromDate = options.from ?? '2000-01-01';
    const toDate = options.to ?? '9999-12-31';

    for (const file of files) {
      const dateStr = file.replace('.json', '');
      if (dateStr < fromDate || dateStr > toDate) continue;

      try {
        const raw = JSON.parse(
          fs.readFileSync(path.join(TRADES_DIR, file), 'utf-8'),
        ) as LiveTrade[];

        for (const [i, t] of raw.entries()) {
          if (options.symbol && t.symbol !== options.symbol) continue;
          allTrades.push(mapTrade(t, allTrades.length + i));
        }
      } catch {
        // archivo malformado — saltar
      }
    }

    return this.buildResponse(allTrades, options);
  }

  private buildResponse(
    trades: AnalyticsTrade[],
    options: { symbol?: string; from?: string; to?: string },
  ): AnalyticsResponse {
    const wins = trades.filter((t) => t.win).length;
    const totalPnl = trades.reduce((s, t) => s + t.pnl, 0);
    const totalPnlNet = trades.reduce((s, t) => s + t.pnlNet, 0);

    const bySymbol: Record<
      string,
      { total: number; wins: number; pnl: number }
    > = {};
    const byOutcome: Record<string, number> = {};
    const byEntryTrigger: Record<string, { total: number; wins: number }> = {};

    for (const t of trades) {
      // por símbolo
      if (!bySymbol[t.symbol])
        bySymbol[t.symbol] = { total: 0, wins: 0, pnl: 0 };
      bySymbol[t.symbol].total++;
      if (t.win) bySymbol[t.symbol].wins++;
      bySymbol[t.symbol].pnl = parseFloat(
        (bySymbol[t.symbol].pnl + t.pnl).toFixed(2),
      );

      // por outcome
      byOutcome[t.result] = (byOutcome[t.result] ?? 0) + 1;

      // por entry_trigger
      const trigger = t.entry_trigger ?? 'legacy';
      if (!byEntryTrigger[trigger])
        byEntryTrigger[trigger] = { total: 0, wins: 0 };
      byEntryTrigger[trigger].total++;
      if (t.win) byEntryTrigger[trigger].wins++;
    }

    const dates = trades.map((t) => t.entryTime);
    const fromTs = dates.length
      ? new Date(Math.min(...dates) * 1000).toISOString().slice(0, 10)
      : (options.from ?? '-');
    const toTs = dates.length
      ? new Date(Math.max(...dates) * 1000).toISOString().slice(0, 10)
      : (options.to ?? '-');

    return {
      source: 'live',
      generatedAt: Date.now(),
      params: { capital: 200, leverage: 7, tp: 1.0, sl: 0.5 },
      dateRange: { from: fromTs, to: toTs },
      trades,
      summary: {
        total: trades.length,
        wins,
        losses: trades.length - wins,
        winRate: trades.length
          ? parseFloat(((wins / trades.length) * 100).toFixed(1))
          : 0,
        totalPnl: isFinite(totalPnl) ? parseFloat(totalPnl.toFixed(2)) : 0,
        totalPnlNet: isFinite(totalPnlNet)
          ? parseFloat(totalPnlNet.toFixed(2))
          : 0,
        bySymbol,
        byOutcome,
        byEntryTrigger,
      },
    };
  }
}
