/**
 * h166 — Daily context como S0: ¿la vela diaria define qué dirección operar?
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * PREGUNTA CENTRAL
 * ────────────────────────────���───────────────────────────────��────────────────
 * El Elder Triple Screen dice: usar el timeframe superior como "marea macro".
 * Nunca lo testeamos en nuestro sistema.
 *
 * QuantPedia/CoinQuant lo validan en Bitcoin con MACD diario:
 *   - D1H1 filter duplicó el Sharpe (0.33 → 0.80)
 *   - RSI 4h + D1 MA200: retorno 27% → 35%, drawdown 42% → 24%
 *
 * HIPÓTESIS:
 *   daily BULL → acepta solo LONG  (marea macro sube)
 *   daily BEAR → acepta solo SHORT (marea macro baja)
 *   daily NEUTRAL → acepta ambos
 *
 * ────��───────────────────────────────────��────────────────────────────────────
 * VARIANTES TESTEADAS
 * ─────���─────────────────────────────────────────────���─────────────────────────
 *
 * V1 — DAILY_FILTER puro
 *   Solo filtro diario, sin S1 4h ni gate S2.
 *   → ¿el daily solo discrimina sobre el anchor baseline?
 *
 * V2 — DAILY × DIRECTION (SHORT vs LONG separados)
 *   daily BEAR → solo SHORT  (el caso más limpio: marea macro baja, opero short)
 *   daily BULL → solo LONG   (marea macro sube, opero long)
 *
 * V3 — DAILY_BEAR + gate S2 SHORT
 *   daily BEAR + rpr<30 AND rsiDiv<-5 → ¿mejora el 59.7% del gate?
 *   → La conjunción más restrictiva para SHORT
 *
 * V4 — DAILY_BULL + S1 4h (regime≥3 + consec=2) → LONG
 *   daily BULL + 4h también bullish (regime≥3 en dir LONG + consec=2) + anchor
 *   → ¿el daily BULL + 4h BULL tiene edge LONG que no encontramos solo con 4h?
 *
 * V5 — DAILY_BEAR + S1 4h BEAR (regime≥3 + consec=2) + gate S2 → SHORT COMPLETO
 *   La conjunción más restrictiva: macro + medio + micro todos alineados
 *
 * ───────���──────────────────────────────────��──────────────────────────────────
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md)
 * ────────���──────────────���─────────────────────────────────────────────────────
 *   ctxDaily.s1  → vela daily cerrada (lookupDaily busca slot anterior) ✓
 *   sig.ctx4h.s1 → vela 4h cerrada ✓
 *   sig.ctx1h    ��� vela 1h cerrada ✓
 *   anchorFired  → vela 15m cerrada ✓
 *   sim-1m       → post-fill ✓
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
  buildDailyContextMap,
  lookupDaily,
  BarContext4h,
  BarContext1h,
} from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcRpr1h }           from '../presets/s2/rpr-1h';
import { calcRsiDiv }          from '../presets/s2/rsidiv-1h';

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

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ─── S1 helpers (copiados de h161 — no tocar framework) ───────────────────────

function calcRegimeScoreShort(ctx: BarContext4h): number {
  const c1 = ctx.ema4hDistPct < 0;
  const c2 = ctx.ema4hSlope   < 0;
  const c3 = ctx.macdHist     < 0;
  const c4 = ctx.macdHistSlope < 0;
  const c5 = ctx.rsi          > 35;
  return [c1, c2, c3, c4, c5].filter(Boolean).length;
}

function calcRegimeScoreLong(ctx: BarContext4h): number {
  const c1 = ctx.ema4hDistPct > 0;
  const c2 = ctx.ema4hSlope   > 0;
  const c3 = ctx.macdHist     > 0;
  const c4 = ctx.macdHistSlope > 0;
  const c5 = ctx.rsi          < 65;
  return [c1, c2, c3, c4, c5].filter(Boolean).length;
}

function calcConsec4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

// ─── Acumuladores ─────────��────────────────────────────���──────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(5)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  const d  = ref && ref.n >= 5
    ? ` (${(w - ref.win / ref.n) * 100 >= 0 ? '+' : ''}${((w - ref.win / ref.n) * 100).toFixed(1)}pp)`
    : '';
  return `${(w * 100).toFixed(1).padStart(5)}%  N=${String(c.n).padStart(5)}  EV=${ev.padStart(7)}${d}`;
}

// Baseline
const ANCHOR_ONLY  = nc();  // anchorFired, sin ningún filtro

// V1 — daily filter puro
const DAILY_SHORT  = nc();  // daily BEAR → SHORT
const DAILY_LONG   = nc();  // daily BULL → LONG
const DAILY_NEUT   = nc();  // daily NEUTRAL → ambos

// V2 — distribución del daily (cuánto tiempo está en cada estado)
const dailyDist: Record<string, number> = { BULL: 0, BEAR: 0, NEUTRAL: 0, MISSING: 0 };

// V3 — daily BEAR + gate S2 SHORT
const D_BEAR_GATE  = nc();  // daily BEAR + rpr<30 AND rsiDiv<-5

// V4 — daily BULL + S1 4h BULL (regime≥3 + consec=2) → LONG
const D_BULL_S1L   = nc();  // daily BULL + 4h regime_long≥3 + consec=2 + anchor

// V5 — SHORT completo: daily BEAR + S1 4h SHORT (regime≥3 + consec=2) + gate S2
const D_BEAR_S1_GATE = nc(); // la conjunción más restrictiva SHORT

// V6 — SHORT base h161 SIN daily (referencia directa)
const S1_GATE_BASE = nc();  // h161 base: regime≥3 + consec=2 + gate S2 (sin daily)

// ─── Main por símbolo ───────────��─────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [cD, c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '1d',  FROM, TO, true),
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
  ]);
  if (!cD.length || !c4h.length || !c1h.length || !c15m.length) return;

  const mapD  = buildDailyContextMap(cD);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntilL = 0;
  let busyUntilS = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM)  continue;
    if (!sig.anchorFired)   continue;

    const busy = sig.dir === 'LONG' ? busyUntilL : busyUntilS;
    if (sig.ts < busy)      continue;

    const ctx4 = sig.ctx4h;
    const ctx1 = sig.ctx1h;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    // Daily context: vela diaria cerrada antes de la señal
    const ctxD = lookupDaily(sig.ts, mapD);
    const dailyS1 = ctxD?.s1 ?? null;

    // Simulación
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    if (sig.dir === 'LONG')  busyUntilL = wf.exitTs ?? 0;
    else                     busyUntilS = wf.exitTs ?? 0;

    const o = wf.outcome;

    // ── ANCHOR baseline ────────────────────────────────────────────────────────
    hit(ANCHOR_ONLY, o);

    // ── Conteo distribución daily ──────────────────────────────────────────────
    if (!dailyS1)                       dailyDist.MISSING++;
    else if (dailyS1 === 'BULL')        dailyDist.BULL++;
    else if (dailyS1 === 'BEAR')        dailyDist.BEAR++;
    else                                dailyDist.NEUTRAL++;

    // ── V1 — daily filter puro ────────���──────────────────────────────��─────────
    if (dailyS1 === 'BEAR'    && sig.dir === 'SHORT') hit(DAILY_SHORT, o);
    if (dailyS1 === 'BULL'    && sig.dir === 'LONG')  hit(DAILY_LONG,  o);
    if (dailyS1 === 'NEUTRAL')                        hit(DAILY_NEUT,  o);

    // ── V3 — daily BEAR + gate S2 SHORT ───────────────��───────────────────��───
    if (dailyS1 === 'BEAR' && sig.dir === 'SHORT') {
      const rpr  = calcRpr1h(map1h, ctx1);
      const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
      const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
      const divV = div.valid ? div.div : null;
      if (rprV !== null && rprV < 30 && divV !== null && divV < -5) {
        hit(D_BEAR_GATE, o);
      }
    }

    // ── V4 — daily BULL + S1 4h LONG (regime≥3 + consec=2) ───────────────────
    if (dailyS1 === 'BULL' && sig.dir === 'LONG') {
      const scoreL = calcRegimeScoreLong(ctx4);
      const consec = calcConsec4h(map4h, ctx4);
      if (scoreL >= 3 && consec === 2) {
        hit(D_BULL_S1L, o);
      }
    }

    // ── V5 — SHORT completo (daily BEAR + S1 4h SHORT + gate S2) ─────────────
    if (dailyS1 === 'BEAR' && sig.dir === 'SHORT') {
      const scoreS = calcRegimeScoreShort(ctx4);
      const consec = calcConsec4h(map4h, ctx4);
      if (scoreS >= 3 && consec === 2) {
        const rpr  = calcRpr1h(map1h, ctx1);
        const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
        const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
        const divV = div.valid ? div.div : null;
        if (rprV !== null && rprV < 30 && divV !== null && divV < -5) {
          hit(D_BEAR_S1_GATE, o);
        }
      }
    }

    // ── V6 — h161 base SIN daily (régimen SHORT + gate S2) ───────────────────
    if (sig.dir === 'SHORT') {
      const scoreS = calcRegimeScoreShort(ctx4);
      const consec = calcConsec4h(map4h, ctx4);
      if (scoreS >= 3 && consec === 2) {
        const rpr  = calcRpr1h(map1h, ctx1);
        const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
        const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
        const divV = div.valid ? div.div : null;
        if (rprV !== null && rprV < 30 && divV !== null && divV < -5) {
          hit(S1_GATE_BASE, o);
        }
      }
    }
  }

  console.log(`  ${symbol} completado`);
}

// ─��─ Main ────────���────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('h166 — Daily context como S0: dirección diaria como filtro superior');
  console.log(`  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0, 10)}  |  Símbolos: ${SYMBOLS.length}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  const oosMonths = (TO - OOS_FROM) / (1000 * 60 * 60 * 24 * 30.44);
  const totalAnch = ANCHOR_ONLY.n;

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' BASELINE — anchor puro sin ningún filtro');
  console.log('═════���════════════════════════════���═════════════════════���═════');
  console.log(`  ${fmt(ANCHOR_ONLY)}`);
  console.log(`  Frecuencia: ${(totalAnch / oosMonths).toFixed(1)} señales/mes`);

  // Distribución del daily en el universo de señales
  const totalD = Object.values(dailyDist).reduce((a, b) => a + b, 0);
  const pct = (k: string) => totalD > 0 ? ((dailyDist[k] / totalD) * 100).toFixed(1) + '%' : '--';
  console.log('\n════════��══════════════════════════════��══════════════════════');
  console.log(' DISTRIBUCIÓN — estado daily en el momento de las señales');
  console.log('═════���══════════════════════════════���════════════════════════��');
  console.log(`  BULL:    ${pct('BULL').padStart(5)}  (${dailyDist.BULL} señales anchor)`);
  console.log(`  BEAR:    ${pct('BEAR').padStart(5)}  (${dailyDist.BEAR} señales anchor)`);
  console.log(`  NEUTRAL: ${pct('NEUTRAL').padStart(5)}  (${dailyDist.NEUTRAL} señales anchor)`);
  console.log(`  MISSING: ${pct('MISSING').padStart(5)}  (${dailyDist.MISSING} señales anchor)`);

  console.log('\n══���═══════════════════════════════════════════════════���═══════');
  console.log(' V1 — DAILY FILTER PURO (sin S1 4h, sin gate S2)');
  console.log('═══════════════════════════════��══════════════════════════════');
  console.log(`  daily BEAR → SHORT solo:   ${fmt(DAILY_SHORT, ANCHOR_ONLY)}`);
  console.log(`  daily BULL → LONG  solo:   ${fmt(DAILY_LONG,  ANCHOR_ONLY)}`);
  console.log(`  daily NEUTRAL → ambos:     ${fmt(DAILY_NEUT,  ANCHOR_ONLY)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' V3 — daily BEAR + gate S2 SHORT');
  console.log('════════════════════════════════════════��═════════════════════');
  console.log(`  S1_GATE sin daily (ref h161):  ${fmt(S1_GATE_BASE)}`);
  console.log(`  daily BEAR + gate S2:          ${fmt(D_BEAR_GATE, S1_GATE_BASE)}`);

  console.log('\n═════════════════════════════════════════════════���════════════');
  console.log(' V4 — daily BULL + S1 4h LONG (regime≥3 + consec=2)');
  console.log('═════════════��═══════════════════════════��════════════════════');
  console.log(`  daily BULL + 4h BULL + consec=2: ${fmt(D_BULL_S1L, ANCHOR_ONLY)}`);

  console.log('\n═════════���═════════════════════════════════════��══════════════');
  console.log(' V5 — CONJUNCIÓN COMPLETA SHORT (daily + 4h + gate S2)');
  console.log('═══════���═════════════════════════════════════════════��════════');
  console.log(`  daily BEAR + S1 4h + gate:     ${fmt(D_BEAR_S1_GATE, S1_GATE_BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' RESUMEN COMPARATIVO');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Anchor puro (baseline):         ${fmt(ANCHOR_ONLY)}`);
  console.log(`  Gate S2 SHORT (h161, sin daily):${fmt(S1_GATE_BASE)}`);
  console.log(`  + daily BEAR filter:            ${fmt(D_BEAR_GATE)}`);
  console.log(`  + daily BEAR + S1 4h + gate:    ${fmt(D_BEAR_S1_GATE)}`);
  console.log(`  Daily BULL → LONG puro:         ${fmt(DAILY_LONG)}`);
  console.log(`  Daily BULL + S1 4h LONG:        ${fmt(D_BULL_S1L)}`);
  console.log('──────────────────────────────────────────────────────────────');
}

main().catch(console.error);
