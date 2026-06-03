import * as path from 'path';
import * as fs from 'fs';
import { SymbolScheduler } from './scheduler/symbol-scheduler';
import { log } from './logger/scanner-logger';

// ─── Env ─────────────────────────────────────────────────────────────────────
for (const file of [
  '../../../build/.env',
  `../../../build/.env.${process.env['BINANCE_ENV'] ?? 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
      const [k, ...v] = line.split('=');
      if (k?.trim() && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

// ─── CLI ─────────────────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);

const motorUrl = (argv['motor'] as string | undefined)
  ?? process.env['MOTOR_URL']
  ?? 'http://localhost:7331';

const runOnce = argv['mode'] === 'once';

// ─── Bootstrap ───────────────────────────────────────────────────────────────
async function bootstrap(): Promise<void> {
  const scheduler = new SymbolScheduler();

  if (runOnce) {
    log.start(`EMA Scanner v2 — mode=once | motor=${motorUrl}`);
    await scheduler.tick(motorUrl);
    return;
  }

  scheduler.start(motorUrl);
}

bootstrap().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  log.err('FATAL', msg);
  process.exit(1);
});
