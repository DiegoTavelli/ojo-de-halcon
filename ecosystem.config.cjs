// PM2 ecosystem — arrancar todo con: pm2 start ecosystem.config.js
// Para recargar después de cambios:   pm2 reload ecosystem.config.js
// Para ver estado:                    pm2 list
// Rotación de logs: pm2 install pm2-logrotate  (una sola vez)
//   pm2 set pm2-logrotate:max_size 20M
//   pm2 set pm2-logrotate:retain 14
//   pm2 set pm2-logrotate:dateFormat YYYY-MM-DD
//   pm2 set pm2-logrotate:rotateInterval '0 0 * * *'

module.exports = {
  apps: [
    {
      name: 'motor',
      script: 'scripts/motor/dist/main.js',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      autorestart: true,
      watch: false,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: 'logs/motor-out.log',
      error_file: 'logs/motor-error.log',
      merge_logs: false,
    },
    {
      name: 'colibri-scanner',
      script: 'scripts/monitor/colibri-scanner.cjs',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      args: '--symbols=SOLUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,LINKUSDT,SUIUSDT,APTUSDT',
      autorestart: true,
      watch: false,
    },
  ],
};
