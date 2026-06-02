import * as http from 'http';
import { PARAMS } from '../scanner.config';
import { log } from '../logger/scanner-logger';
import type { ScannerSignal, MotorSignalPayload } from './signal.types';

interface MotorResponse {
  accepted: boolean;
  reason?:  string;
}

function buildPayload(sig: ScannerSignal): MotorSignalPayload {
  const now = new Date();
  return {
    symbol:    sig.symbol,
    direction: sig.direction,
    score:     sig.t1Score,
    entry:     sig.price,
    tp:        sig.tp,
    sl:        sig.sl,
    volRatio:  sig.volRatio,
    mechaPct:  sig.mechaPct ?? 0,
    btcBias:   sig.btcBias  ?? 'NEUTRAL',
    funding:   sig.funding  ?? 0,
    obRatio:   sig.obRatio  ?? 1,
    hourUTC:   now.getUTCHours(),
    monthUTC:  now.getUTCMonth() + 1,
    // Not computed by scanner — motor RSI engine handles these
    rsi15m:   0,
    rsi1h:    0,
    bb_pct:   0,
    // Extended fields for bb-ema-filter in motor
    source:   sig.source,
    ci14:     sig.ci14,
    sqzDur:   sig.sqzDur,
    macdHist: sig.macdHist,
  };
}

export class SignalEmitter {
  private readonly motorUrl: string;

  constructor(motorUrl = process.env['MOTOR_URL'] ?? 'http://localhost:7331') {
    this.motorUrl = motorUrl;
  }

  async emit(sig: ScannerSignal): Promise<void> {
    const payload = buildPayload(sig);
    const body    = JSON.stringify(payload);

    return new Promise((resolve) => {
      const url = new URL('/colibri/signal', this.motorUrl);

      const req = http.request(
        {
          hostname: url.hostname,
          port:     url.port ? parseInt(url.port, 10) : 7331,
          path:     url.pathname,
          method:   'POST',
          headers: {
            'Content-Type':   'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: PARAMS.POST_TIMEOUT_MS,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => {
            try {
              const resp = JSON.parse(data) as MotorResponse;
              log.post(sig.symbol, sig.direction, sig.source, resp.accepted ? 'accepted' : 'rejected', resp.reason);
              if (resp.accepted) {
                log.alert('SIGNAL', `sym=${sig.symbol} dir=${sig.direction} src=${sig.source} score=${sig.t1Score} ci=${sig.ci14.toFixed(1)} sqz=${sig.sqzDur}`);
              }
            } catch {
              log.post(sig.symbol, sig.direction, sig.source, 'parse_error');
            }
            resolve();
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        log.err(`SignalEmitter(${sig.symbol})`, `POST timeout after ${PARAMS.POST_TIMEOUT_MS}ms`);
        resolve();
      });

      req.on('error', (err: Error) => {
        log.err(`SignalEmitter(${sig.symbol})`, err.message);
        resolve();
      });

      req.write(body);
      req.end();
    });
  }
}
