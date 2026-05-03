/**
 * scan-market.cjs — Escaneo de oportunidades Pilar 2
 *
 * Filtra correctamente por status=TRADING desde exchangeInfo.
 * Símbolos en SETTLING tienen pumps artificiales (deslisting forzado) — siempre excluir.
 *
 * Uso:
 *   node scripts/scan-market.cjs              — scan normal 24h
 *   node scripts/scan-market.cjs --mantis     — modo Mantis: filtra FOMO vs squeeze
 *
 * Modo --mantis
 *   Para cada pump detectado agrega:
 *   · OI change 7d  (OI sube → longs nuevos = FOMO | OI baja → shorts cerrando = squeeze)
 *   · Funding max en los últimos 20 registros (~7d a 8h cada uno)
 *   · Funding actual
 *   · Veredicto: 🦗 CANDIDATO (OI↑ + funding≥0.10%) | ⚠️ REVISAR | ❌ SQUEEZE
 */

const https = require('https');

const MANTIS_MODE = process.argv.includes('--mantis');
// Umbral mínimo de funding_max para considerar FOMO real
const MANTIS_FUNDING_MIN = 0.10;

function get(url) {
  return new Promise((res, rej) => {
    https.get(url, r => {
      let d = '';
      r.on('data', c => d += c);
      r.on('end', () => {
        try { res(JSON.parse(d)); } catch(e) { res(null); }
      });
      r.on('error', rej);
    });
  });
}

/**
 * Obtiene OI histórico diario (últimos 8 días) y funding reciente (últimos 20).
 * Retorna { oiChangePct, fundingMax, fundingNow }
 */
async function getMantisData(symbol) {
  const [oiHist, funding] = await Promise.all([
    get(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${symbol}&period=1d&limit=8`),
    get(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symbol}&limit=20`),
  ]);

  // OI change: último valor vs hace 7 días (primer elemento del array)
  let oiChangePct = null;
  if (Array.isArray(oiHist) && oiHist.length >= 2) {
    const oldest = parseFloat(oiHist[0].sumOpenInterest);
    const newest = parseFloat(oiHist.at(-1).sumOpenInterest);
    if (oldest > 0) oiChangePct = ((newest - oldest) / oldest) * 100;
  }

  // Funding: max y último en la ventana
  let fundingMax = null;
  let fundingNow = null;
  if (Array.isArray(funding) && funding.length > 0) {
    const rates = funding.map(f => parseFloat(f.fundingRate) * 100);
    fundingMax = Math.max(...rates);
    fundingNow = rates.at(-1);
  }

  return { oiChangePct, fundingMax, fundingNow };
}

function mantisVerdict(oiChangePct, fundingMax) {
  const oiUp = oiChangePct !== null && oiChangePct > 0;
  const fundingOk = fundingMax !== null && fundingMax >= MANTIS_FUNDING_MIN;

  if (oiUp && fundingOk)  return '🦗 CANDIDATO';
  if (oiUp && !fundingOk) return '⚠️  REVISAR  (OI↑ pero funding bajo — pump joven o pausa)';
  if (!oiUp && fundingOk) return '⚠️  REVISAR  (funding OK pero OI cayó — mixed signals)';
  return '❌ SQUEEZE   (skip — shorts cerrando, longs no atrapados)';
}

async function main() {
  const [tickers, info] = await Promise.all([
    get('https://fapi.binance.com/fapi/v1/ticker/24hr'),
    get('https://fapi.binance.com/fapi/v1/exchangeInfo'),
  ]);

  // Solo símbolos activamente tradeables
  const tradingSet = new Set(
    info.symbols.filter(s => s.status === 'TRADING').map(s => s.symbol)
  );

  const usdt = tickers
    .filter(t => t.symbol.endsWith('USDT') && tradingSet.has(t.symbol));

  const pumps = usdt
    .filter(t => parseFloat(t.priceChangePercent) > 25 && parseFloat(t.quoteVolume) > 3000000)
    .sort((a, b) => parseFloat(b.priceChangePercent) - parseFloat(a.priceChangePercent))
    .slice(0, 15);

  const drops = usdt
    .filter(t => parseFloat(t.priceChangePercent) < -15 && parseFloat(t.quoteVolume) > 3000000)
    .sort((a, b) => parseFloat(a.priceChangePercent) - parseFloat(b.priceChangePercent))
    .slice(0, 10);

  // ─── Modo normal ─────────────────────────────────────────────────────────────
  console.log(`\n📈 PUMPS >25% (short candidates) — ${pumps.length} encontrados:`);
  pumps.forEach(t => {
    const vol = (parseFloat(t.quoteVolume) / 1e6).toFixed(0);
    console.log(`  ${t.symbol.padEnd(16)} +${parseFloat(t.priceChangePercent).toFixed(1)}%  vol:$${vol}M  last:$${t.lastPrice}`);
  });

  console.log(`\n📉 DROPS >-15% (long rebound candidates) — ${drops.length} encontrados:`);
  drops.forEach(t => {
    const vol = (parseFloat(t.quoteVolume) / 1e6).toFixed(0);
    console.log(`  ${t.symbol.padEnd(16)} ${parseFloat(t.priceChangePercent).toFixed(1)}%  vol:$${vol}M  last:$${t.lastPrice}`);
  });

  if (!MANTIS_MODE) return;

  // ─── Modo Mantis: FOMO vs Squeeze ────────────────────────────────────────────
  console.log(`\n${'─'.repeat(72)}`);
  console.log(`🦗 MANTIS SCOUT — FOMO vs Squeeze (OI 7d + funding max)`);
  console.log(`   Umbral funding mínimo: ${MANTIS_FUNDING_MIN}%  |  OI↑ = longs nuevos = FOMO`);
  console.log(`${'─'.repeat(72)}`);

  // Fetch en paralelo para todos los candidatos
  const results = await Promise.all(
    pumps.map(async t => {
      const data = await getMantisData(t.symbol);
      return { t, ...data };
    })
  );

  // Candidatos reales primero
  results.sort((a, b) => {
    const scoreA = (a.oiChangePct > 0 ? 2 : 0) + (a.fundingMax >= MANTIS_FUNDING_MIN ? 1 : 0);
    const scoreB = (b.oiChangePct > 0 ? 2 : 0) + (b.fundingMax >= MANTIS_FUNDING_MIN ? 1 : 0);
    return scoreB - scoreA;
  });

  results.forEach(({ t, oiChangePct, fundingMax, fundingNow }) => {
    const pct24 = parseFloat(t.priceChangePercent).toFixed(1);
    const vol   = (parseFloat(t.quoteVolume) / 1e6).toFixed(0);
    const oi    = oiChangePct !== null ? (oiChangePct >= 0 ? '+' : '') + oiChangePct.toFixed(1) + '%' : 'N/A';
    const oiDir = oiChangePct !== null ? (oiChangePct > 0 ? '↑' : '↓') : '?';
    const fMax  = fundingMax  !== null ? fundingMax.toFixed(4)  + '%' : 'N/A';
    const fNow  = fundingNow  !== null ? fundingNow.toFixed(4)  + '%' : 'N/A';
    const verdict = mantisVerdict(oiChangePct, fundingMax);

    console.log(`\n  ${t.symbol.padEnd(16)} +${pct24}%  vol:$${vol}M`);
    console.log(`    OI 7d: ${oi.padStart(8)} ${oiDir}  |  funding_max: ${fMax.padStart(8)}  funding_now: ${fNow.padStart(8)}`);
    console.log(`    → ${verdict}`);
  });

  const candidates = results.filter(r => mantisVerdict(r.oiChangePct, r.fundingMax).startsWith('🦗'));
  console.log(`\n${'─'.repeat(72)}`);
  console.log(`  Candidatos Mantis confirmados: ${candidates.length} / ${pumps.length}`);
  if (candidates.length > 0) {
    console.log(`  Próximos pasos:`);
    candidates.forEach(({ t }) => {
      console.log(`    · ${t.symbol} — verificar si funding_max ≥ 0.18% para activar scanner`);
    });
  }
  console.log(`${'─'.repeat(72)}\n`);
}

main().catch(console.error);
