const https = require("https");
function get(url) {
  return new Promise((r, e) => {
    https.get(url, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => r(JSON.parse(d))); }).on("error", e);
  });
}
function calcRSI(closes, period) {
  period = period || 14;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i-1]; if (d >= 0) gains += d; else losses += (-d); }
  let avgG = gains / period, avgL = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    avgG = (avgG * (period - 1) + (d > 0 ? d : 0)) / period;
    avgL = (avgL * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  return avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
}
async function main() {
  const [sol1h, btc4h, sol4h, btc4hL, solF, btcF] = await Promise.all([
    get("https://fapi.binance.com/fapi/v1/klines?symbol=SOLUSDT&interval=1h&limit=30"),
    get("https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=20"),
    get("https://fapi.binance.com/fapi/v1/klines?symbol=SOLUSDT&interval=4h&limit=20"),
    get("https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=200"),
    get("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=SOLUSDT"),
    get("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT"),
  ]);
  const solC1h = sol1h.map(k => +k[4]);
  const btcC4h = btc4h.map(k => +k[4]);
  const solC4h = sol4h.map(k => +k[4]);
  const btcM   = btc4hL.map(k => +k[4]);

  const btc7d  = ((btcC4h[btcC4h.length-1] - btcC4h[btcC4h.length-1-14]) / btcC4h[btcC4h.length-1-14] * 100);
  const btc30d = ((btcM[btcM.length-1] - btcM[0]) / btcM[0] * 100);
  const solFR  = (+solF.lastFundingRate * 100).toFixed(4);
  const btcFR  = (+btcF.lastFundingRate * 100).toFixed(4);

  console.log("=== CLIMA DE MERCADO ===");
  console.log("SOL precio:  $" + solC1h[solC1h.length-1]);
  console.log("SOL RSI 1h:  " + calcRSI(solC1h).toFixed(1));
  console.log("SOL RSI 4h:  " + calcRSI(solC4h).toFixed(1));
  console.log("SOL funding: " + solFR + "%");
  console.log("");
  console.log("BTC precio:  $" + btcC4h[btcC4h.length-1]);
  console.log("BTC RSI 4h:  " + calcRSI(btcC4h).toFixed(1));
  console.log("BTC 7d:      " + btc7d.toFixed(2) + "%");
  console.log("BTC 30d:     " + btc30d.toFixed(2) + "%");
  console.log("BTC funding: " + btcFR + "%");
  console.log("");
  console.log("Ultimas 3 velas BTC 4h:");
  for (let i = btc4h.length - 3; i < btc4h.length; i++) {
    const k = btc4h[i]; const dir = +k[4] > +k[1] ? "UP" : "DN";
    console.log("  " + dir + "  O:" + k[1] + "  H:" + k[2] + "  L:" + k[3] + "  C:" + k[4]);
  }
  console.log("Ultimas 3 velas SOL 4h:");
  for (let i = sol4h.length - 3; i < sol4h.length; i++) {
    const k = sol4h[i]; const dir = +k[4] > +k[1] ? "UP" : "DN";
    console.log("  " + dir + "  O:" + k[1] + "  H:" + k[2] + "  L:" + k[3] + "  C:" + k[4]);
  }
}
main().catch(e => console.error("ERROR:", e.message));
