// src/tools/custom/multiExchangeSpot.ts
// Compara volumen spot, precio y presión direccional (bid/ask OB) en Gate, Bitget y KuCoin.
// Detecta qué exchange está distribuyendo (vol alto + precio bajo) vs sosteniendo (spread positivo).
// Útil para casos Alpes/Bomb donde los exchanges actúan como canal de distribución coordinado.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

interface SpotResult {
    exchange: string;
    price: number | null;
    vol24hUsd: number | null;
    change24h: number | null;
    bidAskRatio: number | null;
    error?: string;
}

function fmtUsd(n: number): string {
    if (n >= 1_000_000) return "$" + (n / 1_000_000).toFixed(2) + "M";
    if (n >= 1_000) return "$" + (n / 1_000).toFixed(0) + "K";
    return "$" + n.toFixed(0);
}

function fmtPrice(n: number): string {
    if (n >= 1) return "$" + n.toFixed(4);
    return "$" + n.toFixed(6);
}

function ratioLabel(r: number | null): string {
    if (r === null) return "N/A";
    if (r >= 2) return `${r.toFixed(2)} 🟢 presión compradora fuerte`;
    if (r >= 1.2) return `${r.toFixed(2)} 🟡 leve presión compradora`;
    if (r >= 0.8) return `${r.toFixed(2)} ⚪ neutral`;
    if (r >= 0.5) return `${r.toFixed(2)} 🟠 leve presión vendedora`;
    return `${r.toFixed(2)} 🔴 presión vendedora fuerte`;
}

// ── Gate ──────────────────────────────────────────────────────────────────────
async function fetchGateSpot(symbol: string): Promise<SpotResult> {
    try {
        const base = symbol.replace("USDT", "");
        const pair = `${base}_USDT`;

        const [tickerRes, obRes] = await Promise.all([
            fetch(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${pair}`),
            fetch(`https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${pair}&limit=20`),
        ]);

        if (!tickerRes.ok) throw new Error(`HTTP ${tickerRes.status}`);
        const tickers = await tickerRes.json() as any[];
        const t = tickers[0];
        if (!t) throw new Error("sin datos");

        let bidAskRatio: number | null = null;
        if (obRes.ok) {
            const ob = await obRes.json() as any;
            const bidVol = (ob.bids as any[]).reduce((s: number, [, qty]: [string, string]) => s + parseFloat(qty), 0);
            const askVol = (ob.asks as any[]).reduce((s: number, [, qty]: [string, string]) => s + parseFloat(qty), 0);
            if (askVol > 0) bidAskRatio = bidVol / askVol;
        }

        return {
            exchange: "Gate",
            price: parseFloat(t.last),
            vol24hUsd: parseFloat(t.quote_volume),
            change24h: parseFloat(t.change_percentage),
            bidAskRatio,
        };
    } catch (e: any) {
        return { exchange: "Gate", price: null, vol24hUsd: null, change24h: null, bidAskRatio: null, error: e.message };
    }
}

// ── Bitget ────────────────────────────────────────────────────────────────────
async function fetchBitgetSpot(symbol: string): Promise<SpotResult> {
    try {
        const [tickerRes, obRes] = await Promise.all([
            fetch(`https://api.bitget.com/api/v2/spot/market/tickers?symbol=${symbol}`),
            fetch(`https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${symbol}&limit=20`),
        ]);

        if (!tickerRes.ok) throw new Error(`HTTP ${tickerRes.status}`);
        const tj = await tickerRes.json() as any;
        const t = tj.data?.[0];
        if (!t) throw new Error("sin datos");

        let bidAskRatio: number | null = null;
        if (obRes.ok) {
            const ob = await obRes.json() as any;
            const bids: [string, string][] = ob.data?.bids ?? [];
            const asks: [string, string][] = ob.data?.asks ?? [];
            const bidVol = bids.reduce((s, [, q]) => s + parseFloat(q), 0);
            const askVol = asks.reduce((s, [, q]) => s + parseFloat(q), 0);
            if (askVol > 0) bidAskRatio = bidVol / askVol;
        }

        return {
            exchange: "Bitget",
            price: parseFloat(t.lastPr),
            vol24hUsd: parseFloat(t.usdtVolume),
            change24h: parseFloat(t.change24h) * 100,
            bidAskRatio,
        };
    } catch (e: any) {
        return { exchange: "Bitget", price: null, vol24hUsd: null, change24h: null, bidAskRatio: null, error: e.message };
    }
}

// ── KuCoin ────────────────────────────────────────────────────────────────────
async function fetchKucoinSpot(symbol: string): Promise<SpotResult> {
    try {
        const base = symbol.replace("USDT", "");
        const pair = `${base}-USDT`;

        const [tickerRes, obRes] = await Promise.all([
            fetch(`https://api.kucoin.com/api/v1/market/stats?symbol=${pair}`),
            fetch(`https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${pair}`),
        ]);

        if (!tickerRes.ok) throw new Error(`HTTP ${tickerRes.status}`);
        const tj = await tickerRes.json() as any;
        if (tj.code !== "200000") throw new Error(tj.msg || "error KuCoin");
        const t = tj.data;

        let bidAskRatio: number | null = null;
        if (obRes.ok) {
            const ob = await obRes.json() as any;
            const bids: [string, string][] = ob.data?.bids ?? [];
            const asks: [string, string][] = ob.data?.asks ?? [];
            const bidVol = bids.reduce((s, [, q]) => s + parseFloat(q), 0);
            const askVol = asks.reduce((s, [, q]) => s + parseFloat(q), 0);
            if (askVol > 0) bidAskRatio = bidVol / askVol;
        }

        const price = parseFloat(t.last);
        const vol24hUsd = parseFloat(t.volValue); // ya en USDT
        const change24h = parseFloat(t.changeRate) * 100;

        return { exchange: "KuCoin", price, vol24hUsd, change24h, bidAskRatio };
    } catch (e: any) {
        return { exchange: "KuCoin", price: null, vol24hUsd: null, change24h: null, bidAskRatio: null, error: e.message };
    }
}

// ── Registro MCP ──────────────────────────────────────────────────────────────
export function registerBinanceMultiExchangeSpot(server: McpServer) {
    server.tool(
        "BinanceCustomMultiExchangeSpot",
        "Compara volumen spot 24h, precio y presión direccional (bid/ask ratio del orderbook) en Gate, Bitget y KuCoin. Detecta qué exchange está distribuyendo (vol alto + precio bajo + OB vendedor) vs sosteniendo (spread positivo vs referencia). Complementa BinanceCustomMultiExchangeFunding para casos Alpes/Bomb.",
        {
            symbol: z.string().describe("Par en formato Binance Futures, ej: LABUSDT"),
        },
        async ({ symbol }) => {
            try {
                const results = await Promise.all([
                    fetchGateSpot(symbol),
                    fetchBitgetSpot(symbol),
                    fetchKucoinSpot(symbol),
                ]);

                // Precio de referencia: Binance spot
                let refPrice: number | null = null;
                try {
                    const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`);
                    if (r.ok) {
                        const d = await r.json() as any;
                        refPrice = parseFloat(d.price);
                    }
                } catch {}

                const volTotal = results.reduce((s, r) => s + (r.vol24hUsd ?? 0), 0);

                const rows = results.map(r => {
                    if (r.error || r.price === null) {
                        return `  ${r.exchange.padEnd(8)} N/A (${r.error})`;
                    }

                    const spreadStr = refPrice
                        ? (() => {
                            const diff = ((r.price! - refPrice) / refPrice) * 100;
                            if (diff > 1) return `⬆️ +${diff.toFixed(2)}% vs Binance`;
                            if (diff < -1) return `⬇️ ${diff.toFixed(2)}% vs Binance`;
                            return `≈ igual a Binance`;
                        })()
                        : "";

                    const volPct = volTotal > 0 ? ((r.vol24hUsd! / volTotal) * 100).toFixed(0) + "%" : "";
                    const change = r.change24h !== null
                        ? (r.change24h >= 0 ? `+${r.change24h.toFixed(2)}%` : `${r.change24h.toFixed(2)}%`)
                        : "N/A";

                    return [
                        `  ${r.exchange.padEnd(8)} ${fmtPrice(r.price!).padStart(10)}  24h: ${change.padStart(8)}`,
                        `           Vol: ${fmtUsd(r.vol24hUsd!).padStart(8)} (${volPct} del total)  ${spreadStr}`,
                        `           OB bid/ask: ${ratioLabel(r.bidAskRatio)}`,
                    ].join("\n");
                });

                // Análisis de distribución
                const sorted = [...results]
                    .filter(r => r.vol24hUsd !== null)
                    .sort((a, b) => b.vol24hUsd! - a.vol24hUsd!);

                const distAlert = sorted.length > 0
                    ? `\n🔍 Mayor volumen spot: ${sorted[0].exchange} (${fmtUsd(sorted[0].vol24hUsd!)}) — principal canal de distribución`
                    : "";

                // Spread alert
                const spreads = results.filter(r => r.price && refPrice).map(r => ({
                    ex: r.exchange,
                    diff: ((r.price! - refPrice!) / refPrice!) * 100,
                }));
                const maxSpread = spreads.reduce((m, s) => Math.abs(s.diff) > Math.abs(m.diff) ? s : m, { ex: "", diff: 0 });
                const spreadAlert = Math.abs(maxSpread.diff) > 1
                    ? `\n🚨 Spread significativo: ${maxSpread.ex} cotiza ${maxSpread.diff > 0 ? "+" : ""}${maxSpread.diff.toFixed(2)}% vs Binance — soporte artificial detectado`
                    : `\n✅ Precios alineados entre exchanges (spread <1%)`;

                const refStr = refPrice ? `Binance referencia: ${fmtPrice(refPrice)}` : "";

                const text = [
                    `=== SPOT MULTI-EXCHANGE — ${symbol} ===`,
                    refStr,
                    `Vol total combinado: ${fmtUsd(volTotal)}`,
                    ``,
                    ...rows,
                    ``,
                    distAlert,
                    spreadAlert,
                ].join("\n");

                return { content: [{ type: "text", text }] };

            } catch (err: any) {
                return { content: [{ type: "text", text: `❌ Error: ${err.message}` }] };
            }
        }
    );
}
