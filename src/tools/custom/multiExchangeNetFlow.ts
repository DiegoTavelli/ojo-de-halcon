// src/tools/custom/multiExchangeNetFlow.ts
// Calcula net flow real (buy vs sell trades) en Gate y Bitget para un símbolo.
// A diferencia del OB bid/ask ratio, esto mide trades ejecutados — diferencia
// entre volumen comprador y vendedor en los últimos N trades de cada exchange.
// Útil para Bomb/Alpes: detecta distribución activa en tiempo real.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

interface NetFlowResult {
    exchange: string;
    buyLAB: number;
    sellLAB: number;
    netLAB: number;
    buyUSD: number;
    sellUSD: number;
    netUSD: number;
    lastPrice: number;
    tradeCount: number;
    error?: string;
}

function fmtLAB(n: number): string {
    if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M LAB";
    if (Math.abs(n) >= 1_000) return (n / 1_000).toFixed(1) + "K LAB";
    return n.toFixed(0) + " LAB";
}

function fmtUsd(n: number): string {
    const sign = n >= 0 ? "+" : "";
    if (Math.abs(n) >= 1_000_000) return sign + "$" + (n / 1_000_000).toFixed(2) + "M";
    if (Math.abs(n) >= 1_000) return sign + "$" + (n / 1_000).toFixed(1) + "K";
    return sign + "$" + n.toFixed(0);
}

function netLabel(net: number): string {
    if (net > 0) return "🟢 neto comprador";
    if (net < 0) return "🔴 neto vendedor (distribución)";
    return "⚪ neutro";
}

// ── Gate ──────────────────────────────────────────────────────────────────────
async function fetchGateNetFlow(symbol: string, limit: number): Promise<NetFlowResult> {
    try {
        const base = symbol.replace("USDT", "");
        const pair = `${base}_USDT`;
        const res = await fetch(`https://api.gateio.ws/api/v4/spot/trades?currency_pair=${pair}&limit=${limit}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const trades = await res.json() as any[];
        if (!trades.length) throw new Error("sin trades");

        let buyLAB = 0, sellLAB = 0;
        for (const t of trades) {
            const qty = parseFloat(t.amount);
            if (t.side === "buy") buyLAB += qty;
            else sellLAB += qty;
        }
        const lastPrice = parseFloat(trades[0].price);
        const netLAB = buyLAB - sellLAB;

        return {
            exchange: "Gate",
            buyLAB, sellLAB, netLAB,
            buyUSD: buyLAB * lastPrice,
            sellUSD: sellLAB * lastPrice,
            netUSD: netLAB * lastPrice,
            lastPrice,
            tradeCount: trades.length,
        };
    } catch (e: any) {
        return { exchange: "Gate", buyLAB: 0, sellLAB: 0, netLAB: 0, buyUSD: 0, sellUSD: 0, netUSD: 0, lastPrice: 0, tradeCount: 0, error: e.message };
    }
}

// ── Bitget ────────────────────────────────────────────────────────────────────
async function fetchBitgetNetFlow(symbol: string, limit: number): Promise<NetFlowResult> {
    try {
        const res = await fetch(`https://api.bitget.com/api/v2/spot/market/fills?symbol=${symbol}&limit=${limit}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = await res.json() as any;
        const trades = j.data;
        if (!trades?.length) throw new Error("sin trades");

        let buyLAB = 0, sellLAB = 0;
        for (const t of trades) {
            const qty = parseFloat(t.size);
            if (t.side === "buy") buyLAB += qty;
            else sellLAB += qty;
        }
        const lastPrice = parseFloat(trades[0].price);
        const netLAB = buyLAB - sellLAB;

        return {
            exchange: "Bitget",
            buyLAB, sellLAB, netLAB,
            buyUSD: buyLAB * lastPrice,
            sellUSD: sellLAB * lastPrice,
            netUSD: netLAB * lastPrice,
            lastPrice,
            tradeCount: trades.length,
        };
    } catch (e: any) {
        return { exchange: "Bitget", buyLAB: 0, sellLAB: 0, netLAB: 0, buyUSD: 0, sellUSD: 0, netUSD: 0, lastPrice: 0, tradeCount: 0, error: e.message };
    }
}

// ── Registro MCP ──────────────────────────────────────────────────────────────
export function registerBinanceMultiExchangeNetFlow(server: McpServer) {
    server.tool(
        "BinanceCustomMultiExchangeNetFlow",
        "Calcula net flow real (buy vs sell de trades ejecutados) en Gate y Bitget. Diferencia distribución activa de soporte real. Más fresco que el OB bid/ask ratio — mide lo que realmente se ejecutó. Usar en Bomb/Alpes para detectar si están distribuyendo ahora mismo.",
        {
            symbol: z.string().describe("Par en formato Binance Futures, ej: LABUSDT"),
            limit: z.number().optional().describe("Últimos N trades por exchange (default 100, max 500)"),
        },
        async ({ symbol, limit = 100 }) => {
            try {
                const [gate, bitget] = await Promise.all([
                    fetchGateNetFlow(symbol, Math.min(limit, 500)),
                    fetchBitgetNetFlow(symbol, Math.min(limit, 500)),
                ]);

                const results = [gate, bitget];
                const totalNetUSD = results.reduce((s, r) => s + (r.error ? 0 : r.netUSD), 0);
                const totalSellUSD = results.reduce((s, r) => s + (r.error ? 0 : r.sellUSD), 0);
                const totalBuyUSD = results.reduce((s, r) => s + (r.error ? 0 : r.buyUSD), 0);

                const rows = results.map(r => {
                    if (r.error) return `  ${r.exchange.padEnd(8)} ❌ ${r.error}`;
                    return [
                        `  ${r.exchange.padEnd(8)} precio: $${r.lastPrice.toFixed(4)}  (últimos ${r.tradeCount} trades)`,
                        `           Buy:  ${fmtLAB(r.buyLAB).padStart(14)}  ${fmtUsd(r.buyUSD)}`,
                        `           Sell: ${fmtLAB(r.sellLAB).padStart(14)}  ${fmtUsd(-r.sellUSD)}`,
                        `           Net:  ${fmtLAB(r.netLAB).padStart(14)}  ${fmtUsd(r.netUSD)}  ${netLabel(r.netLAB)}`,
                    ].join("\n");
                });

                const combinedLabel = netLabel(totalNetUSD);
                const summary = [
                    ``,
                    `─────────────────────────────────────────`,
                    `  COMBINADO`,
                    `  Buy total:  ${fmtUsd(totalBuyUSD)}`,
                    `  Sell total: ${fmtUsd(-totalSellUSD)}`,
                    `  Net total:  ${fmtUsd(totalNetUSD)}  ${combinedLabel}`,
                ].join("\n");

                const dominance = (() => {
                    const valid = results.filter(r => !r.error);
                    if (!valid.length) return "";
                    const top = valid.sort((a, b) => Math.abs(b.netUSD) - Math.abs(a.netUSD))[0];
                    if (top.netUSD < -1000) return `\n🔍 Mayor distribución: ${top.exchange} (${fmtUsd(top.netUSD)} net)`;
                    if (top.netUSD > 1000) return `\n🔍 Mayor compra: ${top.exchange} (${fmtUsd(top.netUSD)} net)`;
                    return "";
                })();

                const text = [
                    `=== NET FLOW SPOT — ${symbol} ===`,
                    ``,
                    ...rows,
                    summary,
                    dominance,
                ].join("\n");

                return { content: [{ type: "text", text }] };

            } catch (err: any) {
                return { content: [{ type: "text", text: `❌ Error: ${err.message}` }] };
            }
        }
    );
}
