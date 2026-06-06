import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../../executor/executor.service';
import { CapitalStateService } from '../../capital/capital-state.service';
import type { ColibriPosition } from '../colibri.service';

// ─── Paths ────────────────────────────────────────────────────────────────────

const TRADES_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/colibri/trades',
);

const EVENTS_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/colibri/events',
);

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type BbDualCloseOutcome =
  | 'TP_HIT'
  | 'SL_HIT'
  | 'THESIS_CLOSE'
  | 'PRESSURE_EXIT'
  | 'RECONCILER';

// ─── Service ──────────────────────────────────────────────────────────────────

/**
 * Centraliza toda la lógica de lifecycle de posiciones BB_DUAL_V2:
 * apertura (live-op JSON), cierre (PnL real de Binance, capitalState, trades log).
 *
 * ColibribbdualService delega acá — no escala con lógica propia de persistencia.
 */
@Injectable()
export class BbDualTradeService {
  private readonly logger = new Logger(BbDualTradeService.name);

  constructor(
    private readonly executor: ExecutorService,
    private readonly capitalState: CapitalStateService,
  ) {}

  // ─── Apertura ─────────────────────────────────────────────────────────────

  /**
   * Registra la apertura de una posición BB_DUAL en live-ops y events.
   * Llamar inmediatamente después de que la orden de entrada se ejecute.
   */
  onOpen(symbol: string, pos: ColibriPosition, tradeId: string): void {
    this.appendOpenOp(symbol, pos, tradeId);
    this.appendEvent(tradeId, 'BB_DUAL_ENTRY', {
      symbol,
      direction: pos.direction,
      entry: pos.entry,
      tp: pos.tp,
      sl: pos.sl,
      score: pos.score,
      conviction: pos.conviction,
    });
  }

  // ─── Cierre ───────────────────────────────────────────────────────────────

  /**
   * Gestiona el cierre completo de una posición BB_DUAL:
   * 1. Cancela órdenes contrarias (TP o SL según outcome)
   * 2. Limpia el sharedState inmediatamente (evita re-entradas)
   * 3. Persiste el estado
   * 4. Fetchea PnL real de Binance con 3 reintentos
   * 5. Actualiza capitalState
   * 6. Registra el trade en el historial (trades/YYYY-MM-DD.json)
   * 7. Emite ALERT machine-readable
   */
  async onClose(
    symbol: string,
    pos: ColibriPosition,
    exitPrice: number,
    outcome: BbDualCloseOutcome,
  ): Promise<void> {
    if (!pos?.open) return;

    // 1. Cancelar órdenes contrarias — el llamador limpia sharedState
    const toCancel: number[] = [];
    if (outcome === 'TP_HIT' && pos.slAlgoId) toCancel.push(pos.slAlgoId);
    if (outcome === 'SL_HIT' && pos.tpAlgoId) toCancel.push(pos.tpAlgoId);
    if (
      outcome === 'THESIS_CLOSE' ||
      outcome === 'PRESSURE_EXIT' ||
      outcome === 'RECONCILER'
    ) {
      if (pos.slAlgoId) toCancel.push(pos.slAlgoId);
      if (pos.tpAlgoId) toCancel.push(pos.tpAlgoId);
    }
    await Promise.allSettled(
      toCancel.map((id) => this.executor.cancelAlgoOrder(symbol, id)),
    );

    // 4. PnL estimado como fallback
    let realExitPrice = exitPrice;
    const entryForPnl = pos.entry ?? 0;
    let pnl =
      pos.direction === 'SHORT'
        ? (entryForPnl - exitPrice) * (pos.qty ?? 0)
        : (exitPrice - entryForPnl) * (pos.qty ?? 0);
    let fees = 0;
    let pnlSource: 'binance' | 'estimated' = 'estimated';

    if (pos.openTs) {
      const startTime = new Date(pos.openTs).getTime();
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await new Promise<void>((r) => setTimeout(r, 1500));
          const result = await this.executor.getTradeResult(symbol, startTime);
          if (result) {
            realExitPrice = result.exitPrice;
            pnl = result.netPnl;
            fees = result.fees;
            pnlSource = 'binance';
            break;
          }
          this.logger.warn(
            `[${symbol}] BB_DUAL onClose intento ${attempt}/3: sin fills — reintentando`,
          );
        } catch (e: unknown) {
          this.logger.warn(
            `[${symbol}] BB_DUAL onClose intento ${attempt}/3 error: ${(e as Error).message}`,
          );
        }
      }
      if (pnlSource === 'estimated') {
        process.stdout.write(
          `ALERT:COLIBRI_BBD:PNL_ESTIMATED sym=${symbol} — Binance sin fills tras 3 intentos. pnl estimado=${pnl.toFixed(2)}\n`,
        );
      }
    }

    const netPnl = pnl - fees;

    // 5. Actualizar capital state
    try {
      this.capitalState.onClose('colibri', symbol, netPnl, outcome);
    } catch (e: unknown) {
      this.logger.error(
        `BB_DUAL capitalState.onClose falló para ${symbol}: ${(e as Error).message}`,
      );
      process.stdout.write(
        `ALERT:TRADE_ERROR: BBD capitalState.onClose ${symbol} ${outcome} — capital no actualizado\n`,
      );
    }

    // 6. Registrar trade en historial
    this.appendCloseOp(
      symbol,
      pos,
      realExitPrice,
      pnl,
      fees,
      netPnl,
      pnlSource,
      outcome,
    );

    // 7. Emit + event
    const closeLine =
      `ALERT:COLIBRI_BBD:${outcome} sym=${symbol} dir=${pos.direction}` +
      ` entry=${pos.entry?.toFixed(4)} exit=${realExitPrice.toFixed(4)}` +
      ` pnl=${netPnl.toFixed(2)} fees=${fees.toFixed(4)} src=${pnlSource}`;
    process.stdout.write(`${closeLine}\n`);

    this.appendEvent(pos.trade_id ?? symbol, `BB_DUAL_${outcome}`, {
      symbol,
      direction: pos.direction,
      entry: pos.entry,
      exit: realExitPrice,
      pnl_net: netPnl,
      fees,
      pnl_source: pnlSource,
    });
  }

  // ─── Persistencia interna ─────────────────────────────────────────────────

  /** Escribe el JSON de apertura en live-operations/colibri/trades/ */
  private appendOpenOp(
    symbol: string,
    pos: ColibriPosition,
    tradeId: string,
  ): void {
    try {
      if (!fs.existsSync(TRADES_DIR))
        fs.mkdirSync(TRADES_DIR, { recursive: true });
      const filePath = path.resolve(TRADES_DIR, `${tradeId}.json`);
      fs.writeFileSync(
        filePath,
        JSON.stringify(
          { ...pos, source: 'BB_DUAL_V2', trade_id: tradeId },
          null,
          2,
        ),
      );
    } catch {
      // no bloquear entrada
    }
  }

  /** Agrega el cierre al trades/YYYY-MM-DD.json (mismo formato que T1+ET) */
  private appendCloseOp(
    symbol: string,
    pos: ColibriPosition,
    exitPrice: number,
    pnl: number,
    fees: number,
    netPnl: number,
    pnlSource: 'binance' | 'estimated',
    outcome: BbDualCloseOutcome,
  ): void {
    try {
      if (!fs.existsSync(TRADES_DIR))
        fs.mkdirSync(TRADES_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(TRADES_DIR, `${date}.json`);
      const trades = fs.existsSync(filePath)
        ? (JSON.parse(fs.readFileSync(filePath, 'utf-8')) as object[])
        : [];
      trades.push({
        trade_id: pos.trade_id,
        source: 'BB_DUAL_V2',
        exit_source: outcome.toLowerCase(),
        exit_class:
          outcome === 'TP_HIT'
            ? 'profit'
            : outcome === 'SL_HIT'
              ? 'loss'
              : 'unknown',
        ts_open: pos.openTs,
        ts_close: new Date().toISOString(),
        symbol,
        direction: pos.direction,
        entry: pos.entry,
        exit: parseFloat(exitPrice.toFixed(6)),
        tp: pos.tp,
        sl: pos.sl,
        qty: pos.qty,
        pnl_usd: parseFloat(pnl.toFixed(2)),
        pnl_net_usd: parseFloat(netPnl.toFixed(2)),
        fees_usd: fees > 0 ? parseFloat(fees.toFixed(4)) : undefined,
        pnl_source: pnlSource,
        outcome,
        score: pos.score,
        conviction: pos.conviction,
        rsi_1h_entry: pos.rsi_1h_entry ?? null,
        vol_entry: pos.vol_entry ? parseFloat(pos.vol_entry.toFixed(2)) : null,
        mecha_entry: pos.mecha_entry
          ? parseFloat(pos.mecha_entry.toFixed(1))
          : null,
        btc_bias: pos.btc_bias,
        hour_utc: pos.hour_utc,
        funding_entry:
          pos.funding_entry != null
            ? parseFloat(pos.funding_entry.toFixed(4))
            : null,
        bb_pct_entry:
          pos.bb_pct_entry != null
            ? parseFloat(pos.bb_pct_entry.toFixed(3))
            : null,
      });
      fs.writeFileSync(filePath, JSON.stringify(trades, null, 2));
    } catch (err) {
      this.logger.error(`appendCloseOp error: ${(err as Error).message}`);
    }
  }

  /** Agrega evento al events/YYYY-MM-DD.jsonl */
  private appendEvent(
    tradeId: string,
    event: string,
    data: Record<string, unknown>,
  ): void {
    try {
      if (!fs.existsSync(EVENTS_DIR))
        fs.mkdirSync(EVENTS_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(EVENTS_DIR, `${date}.jsonl`);
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        trade_id: tradeId,
        event,
        ...data,
      });
      fs.appendFileSync(filePath, line + '\n', 'utf8');
    } catch {
      // no bloquear
    }
  }
}
