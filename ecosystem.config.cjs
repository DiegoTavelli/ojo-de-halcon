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
      name: 'detector',
      script: 'scripts/monitor/detector-v2.cjs',
      args: '--symbol=SOLUSDT',
      cwd: 'd:\\PROGRAMACION\\binance bot\\binance-mcp',
      autorestart: true,
      watch: false,
      max_restarts: 20,
      restart_delay: 5000,
    },
  ],
};
