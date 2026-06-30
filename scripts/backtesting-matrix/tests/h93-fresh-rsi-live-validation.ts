/**
 * tests/h93-fresh-rsi-live-validation.ts
 *
 * Validación EN VIVO contra Binance (no backtest histórico) de si
 * `freshRsi15m()` del framework reconstruye fielmente el RSI "fresco" que
 * calcula producción en `WATCHING_FRESH_DROP`
 * (failure-swing-entry.service.ts:652-655, 1149-1150).
 *
 * Producción: cada 60s pide `symKlines(symbol, '15m', 60)` a Binance —
 * la última vela del array es la vela 15m AÚN ABIERTA, con close = último
 * precio operado real. Calcula RSI directo sobre esos closes.
 *
 * Esta prueba reproduce EXACTAMENTE esa llamada (mismo endpoint, mismo
 * parámetro `limit=60`, sin caché, ahora mismo) para obtener el "RSI fresco
 * real" — y por separado reconstruye el mismo valor usando velas 1m del
 * período actual + `freshRsi15m()` del framework, para medir la diferencia.
 *
 * Solo lectura de datos públicos de mercado (klines). No coloca, modifica
 * ni cancela ninguna orden.
 */

import * as https from 'https';
import { calcWilderRsi } from '../framework/indicators/index';
import { freshRsi15m } from '../framework/engine/sim-1m';
import type { Candle } from '../framework/indicators/index';

const SYMBOL = process.argv[2] || 'SOLUSDT';
const SLOT_15M = 900_000;

function fetchKlines(symbol: string, interval: string, limit: number): Promise<number[][]> {
  return new Promise((resolve, reject) => {
    const urlPath = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    https
      .get({ hostname: 'fapi.binance.com', path: urlPath }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw) as number[][]);
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

function toCandles(raw: number[][]): Candle[] {
  return raw.map((k) => ({
    ts: k[0],
    o: parseFloat(k[1] as unknown as string),
    h: parseFloat(k[2] as unknown as string),
    l: parseFloat(k[3] as unknown as string),
    c: parseFloat(k[4] as unknown as string),
    v: parseFloat(k[5] as unknown as string),
  }));
}

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

async function main() {
  console.log(`Símbolo: ${SYMBOL}\n`);

  // ── 1. Llamada IDÉNTICA a la que hace producción cada 60s ──────────────────
  const raw15m = await fetchKlines(SYMBOL, '15m', 60);
  const c15m = toCandles(raw15m);
  const openCandle = c15m[c15m.length - 1]; // vela 15m AÚN ABIERTA (igual que producción)
  const closedC15m = c15m.slice(0, -1);

  const prodCloses = c15m.map((c) => c.c); // incluye la abierta — igual que calcRsiArray(closes) en producción
  const prodRsiArr = calcWilderRsi(prodCloses, 14);
  const prodFreshRsi = prodRsiArr[prodRsiArr.length - 1];

  console.log(`Vela 15m abierta (la que produccion está monitoreando ahora):`);
  console.log(`  open=${fmtTs(openCandle.ts)}  O=${openCandle.o}  H=${openCandle.h}  L=${openCandle.l}  C(último precio operado)=${openCandle.c}`);
  console.log(`\nRSI FRESCO PRODUCCIÓN (símKlines 15m limit=60, RSI sobre closes incl. vela abierta):`);
  console.log(`  ${prodFreshRsi.toFixed(4)}`);

  // ── 2. Reconstrucción del framework: velas 1m del período de la vela abierta ──
  const slotOpenTs = openCandle.ts;
  const now = Date.now();
  const minutesElapsed = Math.ceil((now - slotOpenTs) / 60_000) + 2; // margen
  const raw1m = await fetchKlines(SYMBOL, '1m', Math.min(minutesElapsed, 20));
  const c1m = toCandles(raw1m).filter((b) => b.ts >= slotOpenTs);

  console.log(`\nVelas 1m dentro del período de la vela 15m abierta (${c1m.length} velas):`);
  for (const b of c1m) {
    console.log(`  [1m] ts=${fmtTs(b.ts)} close=${b.c}`);
  }

  const lastBar1m = c1m[c1m.length - 1];
  const closedCloses15m = closedC15m.map((c) => c.c);
  const frameworkFreshRsi = freshRsi15m(lastBar1m.ts, closedCloses15m, c1m);

  console.log(`\nRSI FRESCO FRAMEWORK (freshRsi15m sobre velas 1m del período + cerradas previas):`);
  console.log(`  ${frameworkFreshRsi.toFixed(4)}`);

  // ── 3. Comparación ──────────────────────────────────────────────────────────
  const diff = Math.abs(prodFreshRsi - frameworkFreshRsi);
  const closeDiff = Math.abs(openCandle.c - lastBar1m.c);

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` COMPARACIÓN`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Close vela 15m abierta (Binance, real):     ${openCandle.c}`);
  console.log(`  Close última vela 1m disponible (proxy):    ${lastBar1m.c}`);
  console.log(`  Diferencia de precio:                       ${closeDiff.toFixed(4)} (${(closeDiff / openCandle.c * 100).toFixed(4)}%)`);
  console.log(`  ─────────────────────────────────────────────────────`);
  console.log(`  RSI fresco PRODUCCIÓN (real, Binance):       ${prodFreshRsi.toFixed(4)}`);
  console.log(`  RSI fresco FRAMEWORK (reconstruido 1m):      ${frameworkFreshRsi.toFixed(4)}`);
  console.log(`  Diferencia RSI:                              ${diff.toFixed(4)} pp`);
  console.log(`${'═'.repeat(70)}\n`);

  if (diff < 0.05) {
    console.log(`✅ Diferencia despreciable (<0.05pp) — la reconstrucción del framework es fiel.`);
  } else if (diff < 0.5) {
    console.log(`⚠️  Diferencia pequeña (${diff.toFixed(2)}pp) — esperable por timing de polling vs cierre exacto de vela 1m, no invalida la lógica.`);
  } else {
    console.log(`❌ Diferencia significativa (${diff.toFixed(2)}pp) — revisar antes de confiar en freshRsi15m() como proxy de producción.`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
