'use strict';
/**
 * env-switch.cjs — Cambia el entorno de Binance en .mcp.json
 *
 * Uso:
 *   node scripts/env-switch.cjs testnet
 *   node scripts/env-switch.cjs production
 *
 * Después de correrlo: recargar Claude Code (Ctrl+Shift+P → Reload Window)
 */

const fs   = require('fs');
const path = require('path');

const ENV_VALID = ['testnet', 'production'];
const target    = process.argv[2];

if (!ENV_VALID.includes(target)) {
  console.error(`❌  Uso: node scripts/env-switch.cjs [testnet|production]`);
  process.exit(1);
}

const mcpPath = path.resolve(__dirname, '../.mcp.json');
const mcp     = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));

const current = mcp.mcpServers.binance.env.BINANCE_ENV;

if (current === target) {
  console.log(`✅  Ya estás en ${target.toUpperCase()} — no hay nada que cambiar.`);
  process.exit(0);
}

mcp.mcpServers.binance.env.BINANCE_ENV = target;
fs.writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));

// También escribe BINANCE_ENV en build/.env para que el motor lo lea al arrancar
const envPath = path.resolve(__dirname, '../build/.env');
if (fs.existsSync(envPath)) {
  let envContent = fs.readFileSync(envPath, 'utf-8');
  if (envContent.includes('BINANCE_ENV=')) {
    envContent = envContent.replace(/BINANCE_ENV=.*/,  `BINANCE_ENV=${target}`);
  } else {
    envContent += `\nBINANCE_ENV=${target}`;
  }
  fs.writeFileSync(envPath, envContent);
}

console.log(`
✅  Entorno cambiado: ${current.toUpperCase()} → ${target.toUpperCase()}

${target === 'testnet'
  ? '🔵 TESTNET — testnet.binancefuture.com (dinero ficticio)'
  : '🔴 PRODUCCIÓN — fapi.binance.com (dinero real)'}

→ Recargá Claude Code para aplicar el cambio:
   Ctrl+Shift+P → "Developer: Reload Window"
`);
