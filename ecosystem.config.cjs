// PM2 ecosystem — arrancar todo con: pm2 start ecosystem.config.js
// Para recargar después de cambios:   pm2 reload ecosystem.config.js
// Para ver estado:                    pm2 list

module.exports = {
  apps: [
    {
      name: 'motor',
      script: 'scripts/motor/dist/main.js',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      autorestart: true,
      watch: false,
    },
    {
      name: 'colibri-scanner',
      script: 'scripts/monitor/colibri-scanner.cjs',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      args: '--symbols=SOLUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,LINKUSDT',
      autorestart: true,
      watch: false,
    },
  ],
};
