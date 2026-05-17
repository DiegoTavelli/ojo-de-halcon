// src/tools/custom/multiExchangeFunding.ts
// Compara funding rate en múltiples exchanges via APIs públicas.
// Detecta longs coordinados no visibles en Binance (ej: Bitget funding alto = presión coordinada).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

interface FundingResult {
    exchange: string;
    rate: number | null;
    error?: string;
}

async function fetchBinanceFunding(symbol: string): Promise<FundingResult> {
    try {
        const res = await fetch(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symbol}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        return { exchange: "Binance", rate: parseFloat(d.lastFundingRate) * 100 };
    } catch (e: any) {
        return { exchange: "Binance", rate: null, error: e.message };
    }
}

async function fetchBybitFunding(symbol: string): Promise<FundingResult> {
    try {
        const res = await fetch(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${symbol}&limit=1`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        if (d.retCode !== 0) throw new Error(d.retMsg);
        const list = d.result?.list ?? [];
        if (list.length === 0) throw new Error("sin datos");
        return { exchange: "Bybit", rate: parseFloat(list[0].fundingRate) * 100 };
    } catch (e: any) {
        return { exchange: "Bybit", rate: null, error: e.message };
    }
}

async function fetchOkxFunding(symbol: string): Promise<FundingResult> {
    try {
        // OKX usa formato LAB-USDT-SWAP desde LABUSDT
        const base = symbol.replace("USDT", "");
        const instId = `${base}-USDT-SWAP`;
        const res = await fetch(`https://www.okx.com/api/v5/public/funding-rate?instId=${instId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        if (d.code !== "0") throw new Error(d.msg || "error OKX");
        const data = d.data?.[0];
        if (!data) throw new Error("sin datos");
        return { exchange: "OKX", rate: parseFloat(data.fundingRate) * 100 };
    } catch (e: any) {
        return { exchange: "OKX", rate: null, error: e.message };
    }
}

async function fetchKucoinFunding(symbol: string): Promise<FundingResult> {
    try {
        // KuCoin usa formato LABUSDTM
        const base = symbol.replace("USDT", "");
        const kcSymbol = `${base}USDTM`;
        const res = await fetch(`https://api-futures.kucoin.com/api/v1/funding-rate/${kcSymbol}/current`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        if (d.code !== "200000") throw new Error(d.msg || "error KuCoin");
        return { exchange: "KuCoin", rate: (d.data?.value ?? 0) * 100 };
    } catch (e: any) {
        return { exchange: "KuCoin", rate: null, error: e.message };
    }
}

async function fetchGateFunding(symbol: string): Promise<FundingResult> {
    try {
        // Gate usa formato LAB_USDT
        const base = symbol.replace("USDT", "");
        const gateSymbol = `${base}_USDT`;
        const res = await fetch(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${gateSymbol}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        if (!d.funding_rate) throw new Error("sin datos");
        return { exchange: "Gate", rate: parseFloat(d.funding_rate) * 100 };
    } catch (e: any) {
        return { exchange: "Gate", rate: null, error: e.message };
    }
}

async function fetchBitgetFunding(symbol: string): Promise<FundingResult> {
    try {
        // Bitget usa formato LABUSDT (sin sufijo) en endpoint mix
        const res = await fetch(`https://api.bitget.com/api/v2/mix/market/current-fund-rate?symbol=${symbol}&productType=USDT-FUTURES`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json() as any;
        if (d.code !== "00000") throw new Error(d.msg || "error Bitget");
        const rate = d.data?.[0]?.fundingRate;
        if (rate === undefined) throw new Error("sin datos");
        return { exchange: "Bitget", rate: parseFloat(rate) * 100 };
    } catch (e: any) {
        return { exchange: "Bitget", rate: null, error: e.message };
    }
}

function fmtRate(r: number | null, error?: string): string {
    if (r === null) return `N/A (${error ?? "?"})`;
    const pct = r.toFixed(4) + "%";
    if (r > 0.05) return `🔴 ${pct} — longs pagando alto`;
    if (r > 0.01) return `🟡 ${pct} — longs pagando`;
    if (r > -0.01) return `⚪ ${pct} — neutro`;
    return `🟢 ${pct} — shorts pagando (longs en ventaja)`;
}

export function registerBinanceMultiExchangeFunding(server: McpServer) {
    server.tool(
        "BinanceCustomMultiExchangeFunding",
        "Compara funding rate en Binance, Bybit, OKX, KuCoin, Gate y Bitget para detectar longs coordinados no visibles solo en Binance. Si un exchange tiene funding muy distinto al de Binance, hay presión coordinada invisible.",
        {
            symbol: z.string().describe("Par de Binance Futures, ej: LABUSDT"),
        },
        async ({ symbol }) => {
            try {
                const results = await Promise.all([
                    fetchBinanceFunding(symbol),
                    fetchBybitFunding(symbol),
                    fetchOkxFunding(symbol),
                    fetchKucoinFunding(symbol),
                    fetchGateFunding(symbol),
                    fetchBitgetFunding(symbol),
                ]);

                const valid = results.filter(r => r.rate !== null);
                const rates = valid.map(r => r.rate as number);

                const rows = results.map(r =>
                    `  ${r.exchange.padEnd(10)} ${fmtRate(r.rate, r.error)}`
                );

                // Análisis de divergencia
                let divergenceAlert = "";
                if (rates.length >= 2) {
                    const maxRate = Math.max(...rates);
                    const minRate = Math.min(...rates);
                    const spread = maxRate - minRate;

                    if (spread > 0.05) {
                        const highEx = results.find(r => r.rate === maxRate)?.exchange;
                        const lowEx = results.find(r => r.rate === minRate)?.exchange;
                        divergenceAlert = [
                            ``,
                            `🚨 DIVERGENCIA SIGNIFICATIVA: ${spread.toFixed(4)}% entre exchanges`,
                            `   ${highEx}: ${maxRate.toFixed(4)}% vs ${lowEx}: ${minRate.toFixed(4)}%`,
                            `   → Si ${highEx} tiene funding alto y Binance plano: longs coordinados no visibles en Binance.`,
                            `   → Ese exchange puede estar sosteniendo el precio artificialmente.`,
                        ].join("\n");
                    } else if (spread > 0.02) {
                        divergenceAlert = `\n⚠️  Divergencia leve: ${spread.toFixed(4)}% — monitorear si se amplía.`;
                    } else {
                        divergenceAlert = `\n✅ Funding consistente entre exchanges (spread ${spread.toFixed(4)}%) — no hay presión coordinada detectada.`;
                    }
                }

                // Promedio
                const avg = rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
                const avgStr = avg !== null ? `Promedio: ${avg.toFixed(4)}%` : "";

                const text = [
                    `=== FUNDING MULTI-EXCHANGE — ${symbol} ===`,
                    ``,
                    ...rows,
                    ``,
                    avgStr,
                    divergenceAlert,
                ].join("\n");

                return { content: [{ type: "text", text }] };

            } catch (err: any) {
                return {
                    content: [{ type: "text", text: `❌ Error: ${err.message}` }],
                };
            }
        }
    );
}
