'use strict';
/**
 * colibri-operador.cjs — Registra una posición Colibrí en el Operador (motor NestJS)
 *
 * Thin launcher específico para Colibrí. NO modifica tp-watcher.cjs (que usa Mantis/Halcón).
 *
 * Diferencias vs tp-watcher.cjs genérico:
 *   - fixedCallback = 0.3  (TP=1% → callback pequeño, no los 6-12% de Mantis)
 *   - La alerta TP_ZONE dispara cuando el precio llega al 40% del camino al TP (+0.4%)
 *   - Al recibir ALERT:TP_WATCHER:TP_ZONE → Claude cancela TP → pone TS 0.3% callback
 *
 * Uso (después de confirmar entrada en producción):
 *   node colibri-operador.cjs \
 *     --symbol=SOLUSDT \
 *     --side=LONG \
 *     --entry=146.30 \
 *     --tp=147.76 \
 *     --qty=0.34 \
 *     --sl-algo-id=300000001234 \
 *     --tp-algo-id=300000005678
 *
 * Verifica que el motor esté corriendo:
 *   pm2 status motor
 */

const http = require('http');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const MOTOR_URL = args.url || 'http://localhost:7331';

const required = ['symbol', 'side', 'entry', 'tp', 'qty'];
for (const f of required) {
  if (!args[f]) {
    console.error(`❌ Falta parámetro requerido: --${f}`);
    console.error(`\nUso:`);
    console.error(`  node colibri-operador.cjs --symbol=SOLUSDT --side=LONG --entry=146.30 --tp=147.76 --qty=0.34 --sl-algo-id=123 --tp-algo-id=456`);
    process.exit(1);
  }
}

const payload = {
  symbol:        args.symbol.toUpperCase(),
  side:          args.side.toUpperCase(),
  entry:         parseFloat(args.entry),
  tp:            parseFloat(args.tp),
  qty:           parseFloat(args.qty),
  slAlgoId:      parseInt(args['sl-algo-id'] || '0'),
  tpAlgoId:      parseInt(args['tp-algo-id'] || '0'),
  fixedCallback: 0.3,   // Colibrí: TP=1% → callback mínimo para capturar el 0.7%+ restante
};

const body = JSON.stringify(payload);
const url  = new URL('/tp-watcher/start', MOTOR_URL);

console.log(`\n🐦 Registrando posición Colibrí en Operador...`);
console.log(`   Symbol : ${payload.symbol} ${payload.side}`);
console.log(`   Entry  : $${payload.entry} → TP: $${payload.tp}`);
console.log(`   Qty    : ${payload.qty}`);
console.log(`   CB     : ${payload.fixedCallback}% (fijo Colibrí)`);
console.log(`   Motor  : ${MOTOR_URL}\n`);

const req = http.request(
  {
    hostname: url.hostname,
    port:     url.port || 7331,
    path:     url.pathname,
    method:   'POST',
    headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  },
  res => {
    let data = '';
    res.on('data', chunk => { data += chunk; });
    res.on('end', () => {
      if (res.statusCode === 200 || res.statusCode === 201) {
        console.log(`✅ Operador activo para ${payload.symbol}`);
        console.log(`   Alerta cuando precio llega a +${(Math.abs(payload.tp - payload.entry) / payload.entry * 0.4 * 100).toFixed(2)}% del entry`);
        console.log(`\n📡 Monitorear con:`);
        console.log(`   pm2 logs motor --raw | grep -E "TP_ZONE|TP_HIT|POSITION_CLOSED"\n`);
      } else {
        console.error(`❌ Error ${res.statusCode}: ${data}`);
        process.exit(1);
      }
    });
  }
);

req.on('error', e => {
  console.error(`❌ No se pudo conectar al motor: ${e.message}`);
  console.error(`   ¿Está corriendo? → pm2 status motor`);
  process.exit(1);
});

req.write(body);
req.end();
