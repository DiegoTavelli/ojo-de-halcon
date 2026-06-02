// Patrón de log compatible con PM2 + Claude Code Monitor
// ALERT: patterns son detectados por el monitor para despertar a Claude

type LogLevel = 'START' | 'TICK' | 'POST' | 'ERR' | 'ALERT' | 'DEBUG';

function ts(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export const log = {
  start: (msg: string) =>
    process.stdout.write(`[START] ${ts()} ${msg}\n`),

  tick: (msg: string) =>
    process.stdout.write(`[TICK]  ${ts()} ${msg}\n`),

  post: (sym: string, dir: string, src: string, status: string, reason?: string) =>
    process.stdout.write(
      `[POST]  ${ts()} ${sym} ${dir} src=${src} → motor:${status}${reason ? ` — ${reason}` : ''}\n`
    ),

  err: (ctx: string, msg: string) =>
    process.stdout.write(`[ERR]   ${ts()} ${ctx} ${msg}\n`),

  alert: (type: string, payload: string) =>
    process.stdout.write(`ALERT:SCANNER:${type} ${payload}\n`),

  debug: (msg: string) => {
    if (process.env.DEBUG === '1')
      process.stdout.write(`[DEBUG] ${ts()} ${msg}\n`);
  },
};
