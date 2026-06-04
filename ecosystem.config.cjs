// PM2 ecosystem — arrancar todo con: pm2 start ecosystem.config.cjs
// Para recargar después de cambios:   pm2 reload ecosystem.config.cjs
// Para ver estado:                    pm2 list
// Rotación de logs: pm2 install pm2-logrotate  (una sola vez)
//   pm2 set pm2-logrotate:max_size 20M
//   pm2 set pm2-logrotate:retain 14
//   pm2 set pm2-logrotate:dateFormat YYYY-MM-DD
//   pm2 set pm2-logrotate:rotateInterval '0 0 * * *'

const ROOT = 'd:\\PROGRAMACION\\binance bot\\binance-mcp';

module.exports = {
  apps: [
    // ── Motor NestJS ──────────────────────────────────────────────────────────
    {
      name: 'motor',
      script: 'scripts/motor/dist/main.js',
      cwd: ROOT,
      autorestart: true,
      watch: false,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: 'logs/motor-out.log',
      error_file: 'logs/motor-error.log',
      merge_logs: false,
    },

    // ── EMA Scanner v2 (reemplaza colibri-scanner.cjs) ────────────────────────
    {
      name: 'ema-scanner-v2',
      script: 'scripts/scanner/dist/main.js',
      cwd: ROOT,
      autorestart: true,
      watch: false,
      max_restarts: 5,
      restart_delay: 5000,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: 'logs/scanner-out.log',
      error_file: 'logs/scanner-error.log',
      merge_logs: false,
      env: {
        NODE_ENV: 'production',
        MOTOR_URL: 'http://localhost:7331',
      },
    },

    // ── BB Scanner v2 (BB_DUAL_V2 — mean-reversion lateral CI>50) ─────────────
    {
      name: 'bb-scanner-v2',
      script: 'scripts/bb-scanner/dist/main.js',
      cwd: ROOT,
      autorestart: true,
      watch: false,
      max_restarts: 5,
      restart_delay: 5000,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: 'logs/bb-scanner-out.log',
      error_file: 'logs/bb-scanner-error.log',
      merge_logs: false,
      env: {
        NODE_ENV: 'production',
        MOTOR_URL: 'http://localhost:7331',
      },
    },
  ],
};
