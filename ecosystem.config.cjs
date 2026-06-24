module.exports = {
  apps: [
    {
      name: 'motor',
      script: 'scripts/motor/dist/main.js',
      cwd: 'd:/PROGRAMACION/binance bot/binance-mcp',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
