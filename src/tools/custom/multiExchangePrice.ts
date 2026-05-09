// src/tools/custom/multiExchangePrice.ts
// Compara precio y volumen de un token en múltiples exchanges via CoinGecko.
// Detecta gaps de precio entre exchanges que pueden indicar soporte artificial coordinado.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const COINGECKO_BASE = "https://api.coingecko.com/api/v3";

// Mapeo de símbolos de Binance a coin_id de CoinGecko
const SYMBOL_TO_COINGECKO: Record<string, string> = {
    LABUSDT: "lab",
    RAVEUSDT: "rave",
    SOLUSDT: "solana",
    ADAUSDT: "cardano",
    BTCUSDT: "bitcoin",
    ETHUSDT: "ethereum",
    XRPUSDT: "ripple",
    AVAXUSDT: "avalanche-2",
    DOGEUSDT: "dogecoin",
    BNBUSDT: "binancecoin",
};

function fmtPrice(n: number): string {
    if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (n >= 1) return "$" + n.toFixed(4);
    return "$" + n.toFixed(6);
}

function fmtVol(n: number): string {
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
    if (n >= 1_000) return (n / 1_000).toFixed(0) + "K";
    return n.toFixed(0);
}

export function registerBinanceMultiExchangePrice(server: McpServer) {
    server.tool(
        "BinanceCustomMultiExchangePrice",
        "Compara precio y volumen de un token en múltiples exchanges via CoinGecko. Detecta gaps de precio que indican soporte artificial coordinado entre exchanges (ej: Bitget sosteniendo precio vs Binance).",
        {
            symbol: z.string().describe("Par de Binance Futures, ej: LABUSDT"),
            coinId: z.string().optional().describe("coin_id de CoinGecko si el símbolo no está en el mapeo conocido, ej: 'lab'"),
        },
        async ({ symbol, coinId }) => {
            try {
                const id = coinId ?? SYMBOL_TO_COINGECKO[symbol.toUpperCase()];
                if (!id) {
                    return {
                        content: [{
                            type: "text",
                            text: `❌ No se encontró coin_id para ${symbol}. Pasá coinId manualmente (buscar en coingecko.com el id del token).`,
                        }],
                    };
                }

                const res = await fetch(`${COINGECKO_BASE}/coins/${id}/tickers?depth=false`);
                if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
                const data = await res.json() as any;

                const tickers: any[] = (data.tickers ?? [])
                    .filter((t: any) => t.target === "USDT" && t.volume > 0)
                    .sort((a: any, b: any) => b.volume - a.volume);

                if (tickers.length === 0) {
                    return {
                        content: [{
                            type: "text",
                            text: `Sin datos USDT disponibles para ${symbol} (coin_id: ${id}).`,
                        }],
                    };
                }

                // Precio de referencia: mayor volumen (generalmente Binance o el más líquido)
                const refPrice = tickers[0].last;
                const refExchange = tickers[0].market.name;

                const rows = tickers.map((t: any) => {
                    const diff = ((t.last - refPrice) / refPrice) * 100;
                    const diffStr = diff > 0.1 ? `⬆️ +${diff.toFixed(2)}%` :
                        diff < -0.1 ? `⬇️ ${diff.toFixed(2)}%` : "≈ igual";
                    const staleness = t.is_stale ? " ⚠️stale" : "";
                    return `  ${t.market.name.padEnd(20)} ${fmtPrice(t.last).padStart(12)}  vol:${fmtVol(t.volume).padStart(8)}  ${diffStr}${staleness}`;
                });

                // Detección de gap significativo
                const prices = tickers.map((t: any) => t.last);
                const maxPrice = Math.max(...prices);
                const minPrice = Math.min(...prices);
                const spread = ((maxPrice - minPrice) / minPrice) * 100;

                let gapAlert = "";
                if (spread > 3) {
                    const highEx = tickers.find((t: any) => t.last === maxPrice)?.market.name;
                    const lowEx = tickers.find((t: any) => t.last === minPrice)?.market.name;
                    gapAlert = `\n🚨 GAP SIGNIFICATIVO: ${spread.toFixed(2)}% entre ${highEx} (${fmtPrice(maxPrice)}) y ${lowEx} (${fmtPrice(minPrice)})\n   → Posible soporte artificial en ${highEx} o arbitraje coordinado.`;
                } else if (spread > 1) {
                    gapAlert = `\n⚠️  Gap moderado: ${spread.toFixed(2)}% entre exchanges — monitorear.`;
                }

                const text = [
                    `=== PRECIOS MULTI-EXCHANGE — ${symbol} (${id}) ===`,
                    `Referencia: ${refExchange} ${fmtPrice(refPrice)} (mayor volumen)`,
                    ``,
                    `${"Exchange".padEnd(22)} ${"Precio".padStart(12)}  ${"Volumen".padStart(10)}  Vs referencia`,
                    `${"─".repeat(70)}`,
                    ...rows,
                    `${"─".repeat(70)}`,
                    `Spread total: ${spread.toFixed(2)}%  |  Exchanges: ${tickers.length}`,
                    gapAlert,
                ].join("\n");

                return { content: [{ type: "text", text }] };

            } catch (err: any) {
                return {
                    content: [{ type: "text", text: `❌ Error CoinGecko: ${err.message}` }],
                };
            }
        }
    );
}
