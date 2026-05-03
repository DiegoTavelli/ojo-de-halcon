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
    // detector-SOLUSDT — deshabilitado, no productivo aún.
    // Para activar manualmente:
    //   pm2 start scripts/monitor/detector-v2.cjs --name "detector-SOLUSDT" -- --symbol=SOLUSDT

    // NOTA: los tp-watchers NO van aquí.
    // Son procesos efímeros (uno por trade, parámetros únicos, terminan solos).
    // El Operador los lanza dinámicamente con:
    //   pm2 start scripts/monitor/tp-watcher.cjs --name "tp-watcher-XXXX" --no-autorestart -- [args]
    // Ver protocolo completo en docs/estrategias/operador.md → sección "Integración con PM2"
  ],
};
