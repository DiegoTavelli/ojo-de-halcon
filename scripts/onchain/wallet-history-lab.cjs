#!/usr/bin/env node
/**
 * Historial completo de transfers LAB de una wallet via Etherscan V2
 * Soporta BSC (chainid=56) con la misma API key de Etherscan
 *
 * Uso: node scripts/monitor/wallet-history-lab.cjs [wallet]
 */

require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });

const WALLET   = process.argv[2] || '0x1664535C2F4eb4D32c6591a1Ba36eA19682EB55D';
const LAB_CONTRACT = '0x7ec43cf65f1663f820427c62a5780b8f2e25593a';
const CHAIN_ID = 56; // BSC
const API_KEY  = process.env.ETHERSCAN_API_KEY;
const FROM_DATE = new Date('2026-05-01T00:00:00Z');

// Exchanges conocidos
const CEX_LABELS = {
  '0x1ab4973a48dc892cd9971ece8e01dcc7688f8f23': 'Bitget',
  '0x0d0707963952f2fba59dd06f2b425ace40b492fe': 'Gate.io',
  '0x4982085c9e2f89f2ecb8131eca71afad896e89cb': 'KuCoin',
  '0xd6216fc19db775df9774a6e33526131da7d19a2c': 'KuCoin 2',
  '0x5a52e96bacdabb82fd05763e25335261b270efcb': 'Binance',
  '0xbe0eb53f46cd790cd13851d5eff43d12404d33e8': 'Binance 2',
  '0xf89d7b9c864f589bbF53a82105107622B35EaA40': 'Bybit',
};

function labelAddr(addr) {
  const low = addr.toLowerCase();
  for (const [k, v] of Object.entries(CEX_LABELS)) {
    if (k.toLowerCase() === low) return v;
  }
  return addr.slice(0, 6) + '...' + addr.slice(-4);
}

async function rpcCall(method, params) {
  // RPC público BSC — sin API key
  const RPCS = [
    'https://bsc-rpc.publicnode.com',
    'https://bsc-dataseed1.binance.org',
    'https://bsc-dataseed2.binance.org',
  ];
  for (const rpc of RPCS) {
    try {
      const res = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const json = await res.json();
      if (json.result !== undefined) return json.result;
    } catch {}
  }
  throw new Error('Todos los RPCs fallaron');
}

// Transfer(address,address,uint256) topic
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function padAddr(addr) {
  return '0x' + addr.replace('0x', '').toLowerCase().padStart(64, '0');
}

async function getLogs(fromBlock, toBlock, topics) {
  return rpcCall('eth_getLogs', [{
    fromBlock: '0x' + fromBlock.toString(16),
    toBlock:   '0x' + toBlock.toString(16),
    address: LAB_CONTRACT,
    topics,
  }]);
}

async function getLogsChunked(fromBlock, toBlock, topics, chunkSize = 4500) {
  const all = [];
  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = Math.min(start + chunkSize - 1, toBlock);
    process.stdout.write(`  Bloque ${start.toLocaleString()} → ${end.toLocaleString()}...\r`);
    const logs = await getLogs(start, end, topics);
    all.push(...logs);
  }
  return all;
}

async function fetchTransfers() {
  const currentBlock = parseInt(await rpcCall('eth_blockNumber', []), 16);
  // BSC: ~3s por bloque. May 1 = 9 días atrás = ~259,200 bloques
  const fromBlock = currentBlock - 270000;

  const walletTopic = padAddr(WALLET);
  console.log(`Escaneando bloques ${fromBlock.toLocaleString()} → ${currentBlock.toLocaleString()} en chunks de 4500...`);

  const [logsOut, logsIn] = await Promise.all([
    getLogsChunked(fromBlock, currentBlock, [TRANSFER_TOPIC, walletTopic, null]),
    getLogsChunked(fromBlock, currentBlock, [TRANSFER_TOPIC, null, walletTopic]),
  ]);

  console.log(`\nTransfers encontrados: ${logsOut.length} salidas, ${logsIn.length} entradas`);

  // Timestamps de bloques únicos
  const blockNums = [...new Set([...logsOut, ...logsIn].map(l => l.blockNumber))];
  const timestamps = {};
  for (const bn of blockNums) {
    const block = await rpcCall('eth_getBlockByNumber', [bn, false]);
    timestamps[bn] = parseInt(block.timestamp, 16);
  }

  const parse = (logs, isOut) => logs.map(log => ({
    timeStamp: timestamps[log.blockNumber],
    from: isOut ? WALLET : '0x' + log.topics[1].slice(26),
    to:   isOut ? '0x' + log.topics[2].slice(26) : WALLET,
    value: BigInt(log.data).toString(),
    isOut,
  }));

  return [...parse(logsOut, true), ...parse(logsIn, false)]
    .sort((a, b) => a.timeStamp - b.timeStamp)
    .filter(tx => new Date(tx.timeStamp * 1000) >= FROM_DATE);
}

async function main() {
  if (!API_KEY) { console.error('ETHERSCAN_API_KEY no encontrada en .env'); process.exit(1); }

  console.log(`\nHistorial LAB — ${WALLET}`);
  console.log(`Desde: ${FROM_DATE.toISOString().slice(0,10)}`);
  console.log('─'.repeat(80));

  const filtered = await fetchTransfers();

  if (filtered.length === 0) {
    console.log('Sin transfers de LAB desde el 1 de mayo.');
    return;
  }

  let totalIn = 0, totalOut = 0;
  const cexDeposits = [];

  for (const tx of filtered) {
    const date = new Date(tx.timeStamp * 1000).toISOString().replace('T', ' ').slice(0, 16);
    const qty  = parseFloat(tx.value) / 1e18;
    const isOut = tx.from.toLowerCase() === WALLET.toLowerCase();
    const counterpart = isOut ? tx.to : tx.from;
    const label = labelAddr(counterpart);
    const dir = isOut ? '→ OUT' : '← IN ';
    const isCex = Object.keys(CEX_LABELS).some(k => k.toLowerCase() === counterpart.toLowerCase());

    if (isOut) totalOut += qty;
    else totalIn += qty;

    const flag = isCex ? ' 🏦 CEX' : '';
    console.log(`${date}  ${dir}  ${qty.toLocaleString('en', {maximumFractionDigits:0}).padStart(12)} LAB  →  ${label}${flag}`);

    if (isCex && isOut) {
      cexDeposits.push({ date, qty, exchange: label });
    }
  }

  console.log('─'.repeat(80));
  console.log(`Total recibido: ${totalIn.toLocaleString('en', {maximumFractionDigits:0})} LAB`);
  console.log(`Total enviado:  ${totalOut.toLocaleString('en', {maximumFractionDigits:0})} LAB`);
  console.log(`Balance neto:   ${(totalIn - totalOut).toLocaleString('en', {maximumFractionDigits:0})} LAB`);

  if (cexDeposits.length > 0) {
    console.log('\n🚨 DEPÓSITOS A CEX DETECTADOS:');
    for (const d of cexDeposits) {
      console.log(`   ${d.date}  ${d.exchange}  ${d.qty.toLocaleString('en', {maximumFractionDigits:0})} LAB`);
    }
  } else {
    console.log('\n✅ Sin depósitos directos a CEX en este período.');
  }
}

main().catch(console.error);
