/**
 * h143 — Baseline honesto: bare FS + S1 score≥2 + sin S2
 *
 * Replica exactamente el baseline documentado en sección 69 (h124):
 *   "bare FS + S1 ya da 65-68% OOS"
 *
 * Filtros aplicados:
 *   1. anchorFired === true  → bare FS (patrón 15m puro, sin vetos externos)
 *   2. S1 score ≥ 2          → gate direccional 4h (MACD + EMA, con sig.ctx4h correcto)
 *   Sin S2 — ningún filtro 1h adicional
 *
 * Propósito: confirmar que el baseline honesto es ~65-68% antes de continuar
 * explorando S2. h139-h142 no aplicaban el filtro anchorFired y por eso
 * mostraban ~54% — mezclaban señales de distinta calidad sin el gate bare FS.
 *
 * Output:
 *   - WR/EV global (SHORT / LONG / total)
 *   - Breakdown por mecanismo (M1A / CIMA)
 *   - Breakdown por símbolo
 *   - N señales descartadas por S1 < 2 (para referencia)
 *
 * 5 símbolos, OOS 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const H4 = 14_400_000;

// ── S1 score (sig.ctx4h — vela 4h cerrada, sin sesgo) ────────────────────────

function calcS1Score(ctx4h: any, dir: 'SHORT'|'LONG'): number {
  const histDown  = ctx4h.macdHistSlope < 0;
  const emaDown   = ctx4h.ema4hSlope    < 0;
  let mv: number;
  if (dir === 'SHORT') {
    if (histDown && emaDown)        mv = +2;
    else if (histDown)              mv = +1;
    else if (!histDown && !emaDown) mv = -2;
    else mv = -1;
  } else {
    if (!histDown && !emaDown)      mv = +2;
    else if (!histDown)             mv = +1;
    else if (histDown && emaDown)   mv = -2;
    else mv = -1;
  }
  const distPct   = ctx4h.ema4hDistPct;
  const slopeDown = ctx4h.ema4hSlope < 0;
  const ev = dir === 'SHORT'
    ? (distPct < 0 ? 1 : -1) + (slopeDown ? 1 : -1)
    : (distPct > 0 ? 1 : -1) + (!slopeDown ? 1 : -1);
  return mv + ev;
}

// ── Acumulador ────────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n:0, win:0 });
function hit(c: Cell, o: string) { c.n++; if (o==='TP'||o==='LOCK') c.win++; }
function fmt(c: Cell): string {
  if (c.n < 5) return '   n<5   ';
  const w = c.win/c.n;
  const ev = (w*1.2 - (1-w)).toFixed(3);
  return `${((w*100).toFixed(1)+'%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev}`;
}

// Globales
const gS: Cell = nc(); const gL: Cell = nc(); const gAll: Cell = nc();
const gM1aS: Cell = nc(); const gM1aL: Cell = nc();
const gCimaS: Cell = nc(); const gCimaL: Cell = nc();
const gBySymS: Record<string,Cell> = {};
const gBySymL: Record<string,Cell> = {};

// Contadores informativos
let nTotalOos = 0;
let nAnchorPass = 0;
let nS1Pass = 0;
let nSimulated = 0;
let nDiscardedNoS1 = 0;

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  gBySymS[symbol] = nc(); gBySymL[symbol] = nc();

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntil = 0;
  let symOos = 0, symAnchor = 0, symS1 = 0, symSim = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    symOos++;
    nTotalOos++;

    // Gate 1: bare FS — anchorFired
    if (!sig.anchorFired) continue;
    symAnchor++;
    nAnchorPass++;

    // Gate 2: S1 score ≥ 2 (usando sig.ctx4h — vela 4h cerrada, sin sesgo)
    const ctx4h = (sig as any).ctx4h;
    if (!ctx4h || isNaN(ctx4h.macdHist)) { nDiscardedNoS1++; continue; }
    const s1 = calcS1Score(ctx4h, sig.dir);
    if (s1 < 2) { nDiscardedNoS1++; continue; }
    symS1++;
    nS1Pass++;

    // Exclusividad por símbolo
    if (sig.ts < busyUntil) continue;

    // Simular
    const trigRes = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!trigRes || trigRes.result !== 'ENTERED') continue;
    const simRes  = walkForward1m(sig.dir, trigRes.fillPrice, trigRes.fillTs, trigRes.slPrice, trigRes.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!simRes || simRes.outcome === 'OPEN') continue;

    const o = simRes.outcome;
    busyUntil = simRes.exitTs ?? 0;
    symSim++;
    nSimulated++;

    const isShort = sig.dir === 'SHORT';
    hit(isShort ? gS : gL, o);
    hit(gAll, o);
    hit(isShort ? gBySymS[symbol] : gBySymL[symbol], o);
    if (sig.mechanism === 'M1A') hit(isShort ? gM1aS : gM1aL, o);
    else                         hit(isShort ? gCimaS : gCimaL, o);
  }

  console.log(`  ${symbol}: OOS=${symOos} → anchor=${symAnchor} → S1≥2=${symS1} → simuladas=${symSim}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h143 — Baseline honesto: bare FS + S1 score≥2 + sin S2');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  const sep = '═'.repeat(60);

  console.log(`\n\n${sep}`);
  console.log(' RESULTADO GLOBAL — bare FS + S1≥2 + sin S2');
  console.log(sep);
  console.log(` Dirección │  WR      N      EV`);
  console.log(` ──────────┼─────────────────────────`);
  console.log(` SHORT     │  ${fmt(gS)}`);
  console.log(` LONG      │  ${fmt(gL)}`);
  console.log(` TOTAL     │  ${fmt(gAll)}`);

  console.log(`\n\n${sep}`);
  console.log(' POR MECANISMO');
  console.log(sep);
  console.log(` Mec / Dir │  WR      N      EV`);
  console.log(` ──────────┼─────────────────────────`);
  console.log(` M1A SHORT │  ${fmt(gM1aS)}`);
  console.log(` M1A LONG  │  ${fmt(gM1aL)}`);
  console.log(` CIMA SHORT│  ${fmt(gCimaS)}`);
  console.log(` CIMA LONG │  ${fmt(gCimaL)}`);

  console.log(`\n\n${sep}`);
  console.log(' POR SÍMBOLO');
  console.log(sep);
  console.log(` Símbolo   │  SHORT                   │  LONG`);
  console.log(` ──────────┼──────────────────────────┼──────────────────────────`);
  for (const sym of SYMBOLS) {
    console.log(` ${sym.padEnd(9)} │  ${fmt(gBySymS[sym])}  │  ${fmt(gBySymL[sym])}`);
  }

  console.log(`\n\n${sep}`);
  console.log(' EMBUDO DE FILTROS');
  console.log(sep);
  console.log(` Total señales OOS escaneadas:  ${nTotalOos}`);
  console.log(` Pasan anchorFired:             ${nAnchorPass}  (${(nAnchorPass/nTotalOos*100).toFixed(1)}%)`);
  console.log(` Pasan S1 score ≥ 2:            ${nS1Pass}  (${(nS1Pass/nTotalOos*100).toFixed(1)}% del total)`);
  console.log(` Descartadas por S1 < 2:        ${nDiscardedNoS1}`);
  console.log(` Simuladas (no busy):           ${nSimulated}`);

  console.log('\nFIN h143');
}

main().catch(console.error);
