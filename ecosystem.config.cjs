module.exports = {
  apps: [
    {
      name: 'motor',
      script: 'scripts/motor/dist/main.js',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      autorestart: true,
      watch: false,
      max_restarts: 10,
      restart_delay: 3000,
    },
    {
      name: 'colibri-scanner',
      script: 'scripts/monitor/colibri-scanner.cjs',
      args: '--symbols=SOLUSDT,NEARUSDT,AVAXUSDT,DOTUSDT',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      autorestart: true,
      watch: false,
      max_restarts: 20,
      restart_delay: 5000,
    },
  ],
};
