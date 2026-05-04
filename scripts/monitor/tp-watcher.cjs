#!/usr/bin/env node
/**
 * tp-watcher.cjs -- thin launcher
 *
 * Lee los parametros CLI y los POST al motor en
 * http://localhost:7331/tp-watcher/start
 *
 * Todo el monitoreo corre dentro del motor (TpWatcherService).
 * Este script no tiene estado ni bucles: arranca, registra y sale.
 *
 * Uso:
 *   node tp-watcher.cjs --symbol=TAGUSDT --side=SHORT \
 *     --entry=0.022 --tp=0.016 --qty=50000 \
 *     --sl-algo-id=123456 --tp-algo-id=789012 \
 *     [--min-funding=-0.01]
 */

'use strict';

const http = require('http');

const MOTOR_HOST = 'localhost';
const MOTOR_PORT = 7331;
const ENDPOINT   = '/tp-watcher/start';

function parseArgs() {
  const args = {};
  for (const arg of process.argv.slice(2)) {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    if (key && rest.length) args[key] = rest.join('=');
  }
  return args;
}

function required(args, key) {
  const val = args[key];
  if (!val) {
    console.error(`[tp-watcher] Parametro requerido: --${key}`);
    process.exit(1);
  }
  return val;
}

function postJson(body) {
  return new Promise((resolve, reject) => {
    const json = JSON.stringify(body);
    const options = {
      hostname: MOTOR_HOST,
      port: MOTOR_PORT,
      path: ENDPOINT,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(json),
      },
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(data));
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${data}`));
        }
      });
    });
    req.on('error', reject);
    req.write(json);
    req.end();
  });
}

async function main() {
  const args = parseArgs();
  const body = {
    symbol:   required(args, 'symbol').toUpperCase(),
    side:     required(args, 'side').toUpperCase(),
    entry:    parseFloat(required(args, 'entry')),
    tp:       parseFloat(required(args, 'tp')),
    qty:      parseFloat(required(args, 'qty')),
    slAlgoId: parseInt(required(args, 'sl-algo-id'), 10),
    tpAlgoId: parseInt(required(args, 'tp-algo-id'), 10),
    ...(args['min-funding'] !== undefined
      ? { minFunding: parseFloat(args['min-funding']) }
      : {}),
  };

  console.log(`[tp-watcher] Registrando watcher en el motor: ${body.symbol} ${body.side}`);
  console.log(`             entry=${body.entry} tp=${body.tp} qty=${body.qty}`);

  try {
    const res = await postJson(body);
    console.log(`[tp-watcher] Motor respondio: ${JSON.stringify(res)}`);
    console.log('[tp-watcher] Done -- el monitoreo continua dentro del motor.');
    process.exit(0);
  } catch (e) {
    console.error(`[tp-watcher] Error al registrar en el motor: ${e.message}`);
    process.exit(1);
  }
}

main();
