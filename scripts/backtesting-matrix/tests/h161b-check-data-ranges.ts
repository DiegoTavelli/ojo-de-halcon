/**
 * h161b — Verificar rangos de datos disponibles por símbolo
 * Cuántas velas 4h/1h/15m hay en OOS (2024-12-01 → hoy) por símbolo
 */

import { fetchCandles } from '../framework/data/fetcher';

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT',
  'PENDLEUSDT', 'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'SEIUSDT', 'LDOUSDT',
  'RUNEUSDT', 'TIAUSDT', 'ENAUSDT', 'JUPUSDT', 'WIFUSDT',
  'BNBUSDT', 'RENDERUSDT', 'STRKUSDT', 'XRPUSDT', 'ETHUSDT',
  'FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'ADAUSDT', 'DOGEUSDT',
  'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT', 'VETUSDT',
  'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT',
  'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT',
  'ZECUSDT', 'KSMUSDT', 'FILUSDT',
];

const FROM     = Date.UTC(2024, 5, 1);   // Jun 2024
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);  // Dic 2024

function monthsOfData(firstTs: number, lastTs: number): string {
  const months = (lastTs - firstTs) / (30 * 24 * 60 * 60 * 1000);
  return months.toFixed(1);
}

async function main() {
  console.log('h161b — Rangos de datos disponibles por símbolo');
  console.log(`OOS desde: 2024-12-01\n`);
  console.log(`${'SYMBOL'.padEnd(14)} ${'PRIMER_DATO'.padEnd(12)} ${'ÚLTIMO_DATO'.padEnd(12)} ${'MESES_TOTAL'.padEnd(12)} ${'BARS_OOS_4H'.padEnd(12)} ${'BARS_OOS_15m'}`);
  console.log('─'.repeat(90));

  for (const sym of SYMBOLS) {
    const [c4h, c15m] = await Promise.all([
      fetchCandles(sym, '4h',  FROM, TO, true),
      fetchCandles(sym, '15m', OOS_FROM, TO, true),
    ]);

    if (!c4h.length) {
      console.log(`${sym.padEnd(14)} SIN DATOS`);
      continue;
    }

    const firstDate = new Date(c4h[0].ts).toISOString().slice(0, 10);
    const lastDate  = new Date(c4h[c4h.length - 1].ts).toISOString().slice(0, 10);
    const months    = monthsOfData(c4h[0].ts, c4h[c4h.length - 1].ts);
    const bars4hOos = c4h.filter(b => b.ts >= OOS_FROM).length;
    const bars15mOos = c15m.length;

    const warning = bars4hOos < 100 ? ' ⚠️ CORTO' : '';
    console.log(`${sym.padEnd(14)} ${firstDate.padEnd(12)} ${lastDate.padEnd(12)} ${(months + 'm').padEnd(12)} ${String(bars4hOos).padEnd(12)} ${bars15mOos}${warning}`);
  }
}

main().catch(console.error);
