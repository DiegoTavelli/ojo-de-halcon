/**
 * h170 — rsi_shape_1h como gate: SHORT y LONG
 *
 * HALLAZGO h169:
 *   SHORT: M_TOP / ASCENDING_VALLEYS / FAILURE_SWING → +2-3pp sobre baseline
 *   LONG:  V_BOTTOM (+5.3pp N=339) / W_BOTTOM (+2.1pp N=8827)
 *
 * PREGUNTAS:
 *   1. SHORT: rsi_shape FAVORABLE + gate S2 (regime≥3 + consec=2 + rpr<30 + rsiDiv<-5)
 *             ¿mejora el 59.7% validado en 48 símbolos?
 *   2. LONG: rsi_shape FAVORABLE (V_BOTTOM + W_BOTTOM) solo
 *            ¿da WR útil con N suficiente?
 *   3. LONG: rsi_shape + cualquier combinación adicional
 *            (consec=1 BULL, rsi_4h<45, ema_dist<-0.5)
 *
 * INTEGRIDAD: rsi_shape_1h es ctx1h.rsiShape — vela 1h cerrada antes de la señal ✓
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
  BarContext4h,
} from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcRpr1h }  from '../presets/s2/rpr-1h';
import { calcRsiDiv } from '../presets/s2/rsidiv-1h';

const SYMBOLS_48 = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'WLDUSDT','SEIUSDT','LDOUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','RENDERUSDT','STRKUSDT','XRPUSDT',
  'ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT',
  'BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT',
  'SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT','SUSHIUSDT',
  'EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// Formas favorables por dirección (de h169)
const SHORT_SHAPES = new Set(['M_TOP', 'ASCENDING_VALLEYS', 'FAILURE_SWING']);
const LONG_SHAPES  = new Set(['V_BOTTOM', 'W_BOTTOM']);

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(5)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  const freq = c.n / ((TO - OOS_FROM) / (1000 * 60 * 60 * 24 * 30.44));
  const d = ref && ref.n >= 5
    ? ` (${(w - ref.win / ref.n) * 100 >= 0 ? '+' : ''}${((w - ref.win / ref.n) * 100).toFixed(1)}pp)`
    : '';
  return `${(w * 100).toFixed(1).padStart(5)}%  N=${String(c.n).padStart(5)}  EV=${ev}  ${freq.toFixed(1)}/mes${d}`;
}

function regimeScore(ctx: BarContext4h): number {
  return [ctx.ema4hDistPct < 0, ctx.ema4hSlope < 0, ctx.macdHist < 0,
          ctx.macdHistSlope < 0, ctx.rsi > 35].filter(Boolean).length;
}

function calcConsec(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1; let count = 1;
  for (let b = 1; b <= 6; b++) {
    const p = map4h.get(ctx.ts - b * SLOT_4H);
    if (!p || p.s1 !== state) break;
    count++;
  }
  return count;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

// SHORT
const S_BASE     = nc(); // anchor SHORT puro
const S_SHAPE    = nc(); // solo rsi_shape favorable
const S_GATE     = nc(); // gate S2 solo (referencia)
const S_GATE_SHP = nc(); // gate S2 + shape
const S_SHP_SHQ  = nc(); // shape + last_peak_rsi_1h > 54

// LONG
const L_BASE     = nc(); // anchor LONG puro
const L_SHAPE    = nc(); // solo rsi_shape favorable (V_BOTTOM + W_BOTTOM)
const L_VBOT     = nc(); // solo V_BOTTOM
const L_WBOT     = nc(); // solo W_BOTTOM
const L_SHP_BULL = nc(); // shape + s1_4h = BULL
const L_SHP_CON1 = nc(); // shape + consec=1 BULL (primera barra alcista)
const L_SHP_RSI  = nc(); // shape + rsi_4h < 50
const L_SHP_RSI_CON = nc(); // shape + rsi_4h < 50 + consec = 1 BULL

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntilL = 0, busyUntilS = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;

    const busy = sig.dir === 'LONG' ? busyUntilL : busyUntilS;
    if (sig.ts < busy) continue;

    const ctx4 = sig.ctx4h;
    const ctx1 = sig.ctx1h;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    if (sig.dir === 'LONG')  busyUntilL = wf.exitTs ?? 0;
    else                     busyUntilS = wf.exitTs ?? 0;

    const o      = wf.outcome;
    const shape  = ctx1.rsiShape ?? '';
    const consec = calcConsec(map4h, ctx4);
    const score  = regimeScore(ctx4);

    if (sig.dir === 'SHORT') {
      hit(S_BASE, o);
      const shapeFav = SHORT_SHAPES.has(shape);
      if (shapeFav) hit(S_SHAPE, o);

      // Gate S2
      const rpr  = calcRpr1h(map1h, ctx1);
      const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
      const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
      const divV = div.valid ? div.div : null;
      const gateOk = score >= 3 && consec === 2 && rprV !== null && rprV < 30 && divV !== null && divV < -5;

      if (gateOk)             hit(S_GATE, o);
      if (gateOk && shapeFav) hit(S_GATE_SHP, o);

      // Shape + last peak RSI
      if (shapeFav && ctx1.lastPeakRsi1h > 54) hit(S_SHP_SHQ, o);

    } else {
      hit(L_BASE, o);
      const shapeFav = LONG_SHAPES.has(shape);
      const isVBot   = shape === 'V_BOTTOM';
      const isWBot   = shape === 'W_BOTTOM';

      if (shapeFav) hit(L_SHAPE, o);
      if (isVBot)   hit(L_VBOT, o);
      if (isWBot)   hit(L_WBOT, o);

      if (shapeFav && ctx4.s1 === 'BULL') hit(L_SHP_BULL, o);
      if (shapeFav && consec === 1 && ctx4.s1 === 'BULL') hit(L_SHP_CON1, o);
      if (shapeFav && ctx4.rsi < 50) hit(L_SHP_RSI, o);
      if (shapeFav && ctx4.rsi < 50 && consec === 1 && ctx4.s1 === 'BULL') hit(L_SHP_RSI_CON, o);
    }
  }
  console.log(`  ${symbol} completado`);
}

async function main(): Promise<void> {
  console.log('h170 — rsi_shape_1h como gate: SHORT y LONG');
  console.log(`  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0, 10)}`);
  console.log(`  Símbolos: ${SYMBOLS_48.length}\n`);

  for (const sym of SYMBOLS_48) {
    process.stdout.write(`  ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' SHORT — rsi_shape_1h gate');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Baseline anchor SHORT:              ${fmt(S_BASE)}`);
  console.log(`  Shape favorable solo:               ${fmt(S_SHAPE,    S_BASE)}`);
  console.log(`  Gate S2 (ref h161):                 ${fmt(S_GATE,     S_BASE)}`);
  console.log(`  Gate S2 + shape favorable:          ${fmt(S_GATE_SHP, S_GATE)}`);
  console.log(`  Shape + last_peak_rsi_1h > 54:      ${fmt(S_SHP_SHQ,  S_BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' LONG — rsi_shape_1h gate');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Baseline anchor LONG:               ${fmt(L_BASE)}`);
  console.log(`  Shape favorable (V+W_BOTTOM):       ${fmt(L_SHAPE,      L_BASE)}`);
  console.log(`  └─ V_BOTTOM solo:                   ${fmt(L_VBOT,       L_BASE)}`);
  console.log(`  └─ W_BOTTOM solo:                   ${fmt(L_WBOT,       L_BASE)}`);
  console.log(`  Shape + s1_4h BULL:                 ${fmt(L_SHP_BULL,   L_SHAPE)}`);
  console.log(`  Shape + consec=1 BULL:              ${fmt(L_SHP_CON1,   L_SHAPE)}`);
  console.log(`  Shape + rsi_4h < 50:                ${fmt(L_SHP_RSI,    L_SHAPE)}`);
  console.log(`  Shape + rsi_4h < 50 + consec=1 BULL:${fmt(L_SHP_RSI_CON, L_SHAPE)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' CONCLUSIÓN ESPERADA');
  console.log('══════════════════════════════════════════════════════════════');
  console.log('  SHORT: shape debería sumar ~2pp sobre gate S2 (→ ~62%)');
  console.log('  LONG:  V_BOTTOM ~57%, W_BOTTOM ~54% — primer gate LONG válido?');
  console.log('──────────────────────────────────────────────────────────────');
}

main().catch(console.error);
