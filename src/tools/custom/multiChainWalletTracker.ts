// src/tools/custom/multiChainWalletTracker.ts
// Monitorea wallets insider en BSC y ETH via RPCs públicos (sin API key).
// Detecta transfers grandes hacia exchanges (distribución coordinada).
// Chain detectada automáticamente via CoinGecko.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const CHAIN_RPCS: Record<string, { rpc: string; name: string; explorer: string; chunkSize: number }> = {
    "binance-smart-chain": {
        rpc: "https://bsc-rpc.publicnode.com",
        name: "BSC",
        explorer: "https://bscscan.com",
        chunkSize: 500,
    },
    "ethereum": {
        rpc: "https://eth.llamarpc.com",
        name: "ETH",
        explorer: "https://etherscan.io",
        chunkSize: 2000,
    },
    "polygon-pos": {
        rpc: "https://polygon.llamarpc.com",
        name: "POL",
        explorer: "https://polygonscan.com",
        chunkSize: 2000,
    },
};

// Wallets de exchanges conocidos — depósito a estas = distribución
const CEX_WALLETS: Record<string, string> = {
    "0x3f5ce5fbfe3e9af3971dd833d26ba9b5c936f0be": "Binance Hot",
    "0xd551234ae421e3bcba99a0da6d736074f22192ff": "Binance Hot 2",
    "0x564286362092d8e7936f0549571a803b203aaced": "Binance Hot 3",
    "0xbe0eb53f46cd790cd13851d5eff43d12404d33e8": "Binance Cold",
    "0xf977814e90da44bfa03b6295a0616a897441acec": "Binance Cold 2",
    "0x1db92e2eebc8e0c075a02bea49a2935bcd2dfcf4": "Bybit Hot",
    "0xf89d7b9c864f589bbf53a82105107622b35eaa40": "Bybit Hot 2",
    "0x77134cbc06cb00b66f4c7e623d5fdbf6777635ec": "OKX Hot",
    "0x6cc5f688a315f3dc28a7781717a9a798a59fda7b": "OKX Hot 2",
    "0x0d0707963952f2fba59dd06f2b425ace40b492fe": "Gate.io",
    "0x7ee5010cbd5e499b7d584a47236148cf7aba8e59": "Gate.io 2",
    "0x8894e0a0c962cb723c1976a4421c95949be2d4e3": "Bitget Hot",
    "0x1ab4973a48dc892cd9971ece8e01dcc7688f8f23": "KuCoin Hot",
    "0xe176ebe47d621b984a73036b9da5d834411ef734": "KuCoin Hot 2",
};

async function rpcCall(rpc: string, method: string, params: any[]): Promise<any> {
    const res = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
    });
    const d = await res.json() as any;
    if (d.error) throw new Error(d.error.message);
    return d.result;
}

async function getTokenInfo(coinId: string): Promise<{ chain: string; contract: string } | null> {
    try {
        const res = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}`);
        const d = await res.json() as any;
        for (const chain of Object.keys(CHAIN_RPCS)) {
            if (d.platforms?.[chain]) return { chain, contract: d.platforms[chain].toLowerCase() };
        }
        return null;
    } catch { return null; }
}

async function getLogsChunked(rpc: string, contract: string, fromBlock: number, toBlock: number, chunkSize: number): Promise<any[]> {
    let all: any[] = [];
    for (let b = fromBlock; b <= toBlock; b += chunkSize) {
        const end = Math.min(b + chunkSize - 1, toBlock);
        const logs = await rpcCall(rpc, "eth_getLogs", [{
            fromBlock: "0x" + b.toString(16),
            toBlock: "0x" + end.toString(16),
            address: contract,
            topics: [TRANSFER_TOPIC],
        }]);
        all = all.concat(logs ?? []);
    }
    return all;
}

function fmtAmt(raw: bigint, decimals = 18): string {
    const val = Number(raw) / Math.pow(10, decimals);
    if (val >= 1_000_000) return (val / 1_000_000).toFixed(2) + "M";
    if (val >= 1_000) return (val / 1_000).toFixed(1) + "K";
    return val.toFixed(0);
}

export function registerBinanceMultiChainWalletTracker(server: McpServer) {
    server.tool(
        "BinanceCustomMultiChainWalletTracker",
        "Monitorea wallets insider en BSC/ETH via RPC público (sin API key). Detecta transfers grandes de tokens hacia exchanges (distribución coordinada). Puede analizar wallets conocidas o descubrir top vendedores en un rango de bloques.",
        {
            coinId: z.string().describe("coin_id de CoinGecko, ej: 'lab'"),
            wallets: z.array(z.string()).optional().describe("Wallets específicas a vigilar. Si se omite, descubre las top vendedoras en el rango."),
            blocksBack: z.number().optional().describe("Cuántos bloques hacia atrás analizar (BSC: ~3s/bloque, ETH: ~12s/bloque). Default: 2000 (~100min en BSC)."),
            minAmountK: z.number().optional().describe("Mínimo en miles de tokens para filtrar transfers pequeños. Default: 10 (= 10K tokens)."),
        },
        async ({ coinId, wallets, blocksBack = 2000, minAmountK = 10 }) => {
            try {
                const tokenInfo = await getTokenInfo(coinId);
                if (!tokenInfo) {
                    return { content: [{ type: "text", text: `❌ Token '${coinId}' no encontrado en chains soportadas (BSC, ETH, POL).` }] };
                }

                const { chain, contract } = tokenInfo;
                const cfg = CHAIN_RPCS[chain];

                // Bloque actual
                const currentBlockHex = await rpcCall(cfg.rpc, "eth_blockNumber", []);
                const currentBlock = parseInt(currentBlockHex, 16);
                const fromBlock = currentBlock - blocksBack;

                const logs = await getLogsChunked(cfg.rpc, contract, fromBlock, currentBlock, cfg.chunkSize);

                const minAmount = BigInt(minAmountK) * BigInt("1000000000000000000000"); // minAmountK * 1e3 * 1e18

                // Filtrar transfers grandes
                const bigLogs = logs.filter(l => BigInt(l.data) >= minAmount);

                const header = [
                    `=== WALLET TRACKER — ${coinId.toUpperCase()} (${cfg.name}) ===`,
                    `Contrato: ${contract}`,
                    `Rango: ${blocksBack} bloques | Bloque actual: ${currentBlock}`,
                    `Transfers totales: ${logs.length} | Grandes (>${minAmountK}K): ${bigLogs.length}`,
                    ``,
                ];

                // Modo 1: wallets específicas pasadas por el usuario
                if (wallets && wallets.length > 0) {
                    const watchSet = new Set(wallets.map(w => w.toLowerCase()));
                    const relevant = bigLogs.filter(l =>
                        watchSet.has("0x" + l.topics[1].slice(26)) ||
                        watchSet.has("0x" + l.topics[2].slice(26))
                    );

                    if (relevant.length === 0) {
                        return { content: [{ type: "text", text: [...header, `✅ Sin movimientos grandes de las wallets vigiladas en los últimos ${blocksBack} bloques.`].join("\n") }] };
                    }

                    const rows: string[] = [`  ${"Cantidad".padStart(10)}  ${"De".padEnd(14)}  ${"Hacia".padEnd(25)}  Alerta`];
                    rows.push("  " + "─".repeat(70));
                    let cexCount = 0;

                    for (const log of relevant) {
                        const from = "0x" + log.topics[1].slice(26).toLowerCase();
                        const to = "0x" + log.topics[2].slice(26).toLowerCase();
                        const amt = fmtAmt(BigInt(log.data));
                        const cexLabel = CEX_WALLETS[to];
                        if (cexLabel) cexCount++;
                        const alert = cexLabel ? `🚨 → ${cexLabel}` : `→ ${to.substring(0, 14)}...`;
                        rows.push(`  ${amt.padStart(10)}  ${from.substring(0, 14)}  ${alert}`);
                    }

                    const summary = cexCount > 0
                        ? `\n🚨 ${cexCount} depósitos a CEX detectados — distribución activa.`
                        : `\n✅ Sin depósitos a CEX en estas wallets.`;

                    return { content: [{ type: "text", text: [...header, ...rows, summary].join("\n") }] };
                }

                // Modo 2: descubrir top vendedores
                const walletVol: Record<string, bigint> = {};
                const walletCex: Record<string, string[]> = {};

                for (const log of bigLogs) {
                    const from = "0x" + log.topics[1].slice(26).toLowerCase();
                    const to = "0x" + log.topics[2].slice(26).toLowerCase();
                    const val = BigInt(log.data);
                    walletVol[from] = (walletVol[from] ?? 0n) + val;
                    const cexLabel = CEX_WALLETS[to];
                    if (cexLabel) {
                        if (!walletCex[from]) walletCex[from] = [];
                        walletCex[from].push(cexLabel);
                    }
                }

                const sorted = Object.entries(walletVol)
                    .sort((a, b) => (b[1] > a[1] ? 1 : -1))
                    .slice(0, 15);

                const rows: string[] = [
                    `  ${"Volumen saliente".padStart(14)}  ${"Wallet".padEnd(44)}  CEX detectado`,
                    "  " + "─".repeat(80),
                ];

                for (const [addr, vol] of sorted) {
                    const amt = fmtAmt(vol);
                    const cex = walletCex[addr]?.join(", ") ?? "—";
                    const cexAlert = walletCex[addr] ? `🚨 ${cex}` : "—";
                    rows.push(`  ${amt.padStart(14)}  ${addr}  ${cexAlert}`);
                }

                const cexWallets = Object.keys(walletCex);
                const summary = cexWallets.length > 0
                    ? `\n🚨 ${cexWallets.length} wallets depositaron en CEX — posible distribución coordinada.\nWallets para vigilar: ${cexWallets.slice(0,3).join(", ")}`
                    : `\n✅ Sin depósitos directos a CEX detectados en el rango analizado.`;

                return { content: [{ type: "text", text: [...header, ...rows, summary].join("\n") }] };

            } catch (err: any) {
                return { content: [{ type: "text", text: `❌ Error: ${err.message}` }] };
            }
        }
    );
}
