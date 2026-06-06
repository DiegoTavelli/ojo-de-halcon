// signal-emitter — usa http nativo (sin @nestjs/axios)
import { Injectable, Logger } from '@nestjs/common';
import * as http from 'http';
import type { ColibriSignal } from '../colibri/colibri.config';

export interface EmaPullbackSignalInput {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entry: number;
  ema20: number;
  rsi15m: number;
  rsi1h: number;
  bbPct: number;
  funding: number;
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  volRatio: number;
  score: number;
  hourUTC: number;
  monthUTC: number;
}

const MOTOR_PORT = 7331;
const TP_PCT = 0.01;
const SL_PCT = 0.01;

@Injectable()
export class SignalEmitter {
  private readonly logger = new Logger(SignalEmitter.name);

  async emit(input: EmaPullbackSignalInput): Promise<boolean> {
    const { direction, entry } = input;
    const tp =
      direction === 'SHORT'
        ? parseFloat((entry * (1 - TP_PCT)).toFixed(6))
        : parseFloat((entry * (1 + TP_PCT)).toFixed(6));
    const sl =
      direction === 'SHORT'
        ? parseFloat((entry * (1 + SL_PCT)).toFixed(6))
        : parseFloat((entry * (1 - SL_PCT)).toFixed(6));

    const signal: ColibriSignal & { signal_source: string } = {
      symbol: input.symbol,
      direction,
      score: input.score,
      entry,
      tp,
      sl,
      volRatio: input.volRatio,
      mechaPct: input.bbPct,
      btcBias: input.btcBias,
      rsi15m: input.rsi15m,
      rsi1h: input.rsi1h,
      hourUTC: input.hourUTC,
      monthUTC: input.monthUTC,
      funding: input.funding,
      bb_pct: direction === 'SHORT' ? input.bbPct : -input.bbPct,
      signal_source: 'EMA_PULLBACK',
    };

    return new Promise((resolve) => {
      const body = JSON.stringify(signal);
      const req = http.request(
        {
          hostname: 'localhost',
          port: MOTOR_PORT,
          path: '/colibri/signal',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          const ok = res.statusCode !== undefined && res.statusCode < 400;
          if (ok)
            this.logger.log(
              `[EMA] Señal emitida ${input.symbol} ${direction} score=${input.score} bb_pct=${input.bbPct.toFixed(2)}`,
            );
          else
            this.logger.warn(
              `[EMA] Motor respondió HTTP ${res.statusCode} para ${input.symbol}`,
            );
          resolve(ok);
        },
      );
      req.on('error', (err) => {
        this.logger.error(
          `[EMA] Error al emitir señal para ${input.symbol}:`,
          err,
        );
        resolve(false);
      });
      req.write(body);
      req.end();
    });
  }
}
