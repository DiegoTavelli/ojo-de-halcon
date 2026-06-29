/**
 * tests/chain-window-analysis.ts
 *
 * ¿En qué vela 15m post-pico entra el sistema productivo, y cuál es el WR por ventana?
 *
 * Contexto:
 *   El trigger en producción tiene 3 ventanas (chains) de 15 minutos después del pico M1:
 *     c1 = vela inmediata post-pico (primera oportunidad)
 *     c2 = segunda vela 15m (TIMEOUT_CONTINUE si M1 intacto)
 *     c3 = tercera vela 15m (segundo TIMEOUT_CONTINUE)
 *
 *   El sistema entra al PRIMER tick limpio de cada ventana activa.
 *   Si c1 expira sin entrada → verifica M1 intacto → c2 (TIMEOUT_CONTINUE).
 *   Si c2 expira sin entrada → verifica M1 intacto → c3.
 *   Si c3 expira → TIMEOUT definitivo.
 *
 *   La pregunta: ¿cuántas señales entran en cada ventana y cuál es el WR?
 *   Hipótesis: c2/c3 tiene WR más alto por "false-breakout confirmado".
 *
 * Metodología (proxy en 15m):
 *   - PRICE_BREACH en vela Cx: HIGH >= m1High (SHORT) o LOW <= m1Low (LONG)
 *   - M1 INTACTO para TIMEOUT_CONTINUE: RSI 15m cierre Cx <= m1Rsi (SHORT) / >= m1Rsi (LONG)
 *   - Si Cx no breachó → entrada en Cx. WR simulado desde esa vela.
 *   - Si Cx breachó Y M1 intacto → TIMEOUT_CONTINUE a Cx+1.
 *   - Si Cx breachó Y M1 roto → no entra (INVALIDADO).
 *
 * Gate Lupa aplicado: lupaScoreV3 >= 5 (rsi1h<55) o >= 7 (rsi1h>=55).
 * Universo: 49 símbolos productivos, 2024-06-01 → hoy.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/chain-window-analysis.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// Gate Lupa productivo (mismo umbral que producción)
function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const isLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (isLow ? 5 : 7);
}
function lupaCIMAOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const isLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (isLow ? 3 : 4);
}

// ─── Buckets ──────────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number }
const empty = (): B => ({ tp: 0, sl: 0, open: 0 });
const addR  = (b: B, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; };
const N     = (b: B) => b.tp + b.sl + b.open;
const WR    = (b: B) => N(b) ? (b.tp / N(b) * 100) : NaN;
const fmt   = (b: B, minN = 20) =>
  N(b) >= minN
    ? `WR ${WR(b).toFixed(1)}%  (TP=${b.tp} SL=${b.sl} open=${b.open} n=${N(b)})`
    : `─── n=${N(b)} (insuficiente)`;

interface Grid { c1: B; c2: B; c3: B; invalidado: B }
const emptyGrid = (): Grid => ({ c1: empty(), c2: empty(), c3: empty(), invalidado: empty() });

const M1A  = emptyGrid();
const CIMA = emptyGrid();

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nChain Window Analysis — ${SYMBOLS.length} símbolos — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} ...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const sigs   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, anchorCap: 2 });

    // Arrays pre-calculados para extractFeatures (patrón de lupa-full-matrix.ts)
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const closes4h  = b4h.map((c: Candle) => c.c);
    const atr4hArr  = calcAtrRatio(new Array(closes4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) => {
      const ts = b4h[i].ts;
      return map4h.get(ts - 14_400_000)?.s1 ?? 'NEUTRAL';
    });
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    let count = 0;

    for (const sig of sigs) {
      const dir    = sig.dir as 'SHORT' | 'LONG';
      const rsi1h  = sig.ctx1h?.rsi1h ?? 50;
      const isCima = sig.mechanism === 'CIMA';
      const grid   = isCima ? CIMA : M1A;

      // Gate Lupa con extractFeatures completo
      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft) continue;

      if (isCima) {
        if (!lupaCIMAOk(ft.lupaScoreV3 ?? 0, rsi1h, dir)) continue;
      } else {
        if (!lupaM1AOk(ft.lupaScoreV3, rsi1h, dir)) continue;
      }

      const m1Idx = sig.m1Idx;
      const m1Rsi = sig.m1Rsi;
      // m1High = extremo del pico (SHORT: high, LONG: low)
      const m1Extreme = dir === 'SHORT' ? b15m[m1Idx].h : b15m[m1Idx].l;

      let entered = false;

      for (let chain = 0; chain < 3; chain++) {
        const cIdx = m1Idx + chain + 1;
        const cBar = b15m[cIdx];
        if (!cBar) break;

        // Precio breach en esta vela
        const breached = dir === 'SHORT' ? cBar.h >= m1Extreme : cBar.l <= m1Extreme;

        if (breached) {
          // Verificar si M1 sigue intacto al cierre de esta vela
          const rsiC = rsi15m[cIdx] ?? NaN;
          const m1Intact = dir === 'SHORT' ? rsiC <= m1Rsi : rsiC >= m1Rsi;

          if (m1Intact && chain < 2) {
            // TIMEOUT_CONTINUE → intenta siguiente vela
            continue;
          } else {
            // M1 roto o última ventana → invalidado
            addR(grid.invalidado, simulateTrade(sig, b15m).result);
            entered = true;
            break;
          }
        }

        // Sin breach → entra en esta ventana
        // Para c2/c3 simulamos desde esa vela ajustando m1Idx proxy
        // (simulateTrade usa m1Idx+1 como triggerIdx, así que pasamos cIdx-1)
        const simSig = chain === 0 ? sig : { ...sig, m1Idx: cIdx - 1 };
        const r = simulateTrade(simSig as any, b15m).result;

        if (chain === 0) addR(grid.c1, r);
        else if (chain === 1) addR(grid.c2, r);
        else addR(grid.c3, r);

        entered = true;
        break;
      }

      if (!entered) {
        // Expiró sin breach en ninguna ventana (raro)
        addR(grid.invalidado, simulateTrade(sig, b15m).result);
      }

      count++;
    }

    console.log(`${count} señales Lupa-ok`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  function printGrid(label: string, g: Grid) {
    const total = N(g.c1) + N(g.c2) + N(g.c3) + N(g.invalidado);
    console.log(`\n${'═'.repeat(72)}`);
    console.log(` ${label} — total señales Lupa-ok: ${total}`);
    console.log('═'.repeat(72));

    const pct = (b: B) => total ? `${(N(b)/total*100).toFixed(1)}%`.padStart(6) : '     ─';

    console.log(`\n  ENTRADAS POR VENTANA:`);
    console.log(`  c1  (primera vela post-pico)   : ${pct(g.c1)}  ${fmt(g.c1)}`);
    console.log(`  c2  (TTC — segunda vela)       : ${pct(g.c2)}  ${fmt(g.c2)}`);
    console.log(`  c3  (TTC×2 — tercera vela)     : ${pct(g.c3)}  ${fmt(g.c3)}`);
    console.log(`\n  NO-ENTRADAS:`);
    console.log(`  invalidado (M1 roto o breach)  : ${pct(g.invalidado)}  ${fmt(g.invalidado, 5)}`);

    const c2c3: B = { tp: g.c2.tp + g.c3.tp, sl: g.c2.sl + g.c3.sl, open: g.c2.open + g.c3.open };
    console.log(`\n  RESUMEN c1 vs c2+c3:`);
    console.log(`  c1    : ${fmt(g.c1)}`);
    console.log(`  c2+c3 : ${fmt(c2c3)}`);
    if (N(g.c1) >= 20 && N(c2c3) >= 20) {
      console.log(`  Gap   : ${(WR(c2c3) - WR(g.c1)).toFixed(1)}pp a favor de c2+c3`);
    }
  }

  printGrid('M1A', M1A);
  printGrid('CIMA', CIMA);

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` CONDICIÓN EXACTA DE TIMEOUT_CONTINUE`);
  console.log('═'.repeat(72));
  console.log(`
  M1A:  RSI 15m [cierre Cx] ≤ m1Rsi (SHORT) / ≥ m1Rsi (LONG)
        → precio puede haber breachado y bajado — lo que importa es el RSI

  CIMA: ídem + en producción también verifica que precio no viajó más
        de slDistAbs desde m1Price (protege RR negativo)
  `);
}

main().catch(console.error);
