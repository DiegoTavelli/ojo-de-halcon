module.exports = {
  apps: [{
    name: 'ema-scanner-v2',
    script: 'dist/main.js',
    cwd: __dirname,
    watch: false,
    autorestart: true,
    max_restarts: 5,
    restart_delay: 5000,
    env: {
      NODE_ENV: 'production',
      MOTOR_URL: 'http://localhost:7331',
    },
  }],
};
