/**
 * h144 — Matriz exploratoria S1 (4h) × S2 (1h) — sin umbrales predefinidos
 *
 * MESA-CIENTIFICA-S1S2.md — Experimento 1
 *
 * Pregunta: ¿qué variables de S1 y S2 discriminan el WR real de señales FS?
 *
 * Filtro único: anchorFired === true
 * Sin gates de valor — observar la distribución completa
 *
 * Variables capturadas:
 *   sig.anchorFired      — gate base FS (única condición de entrada)
 *   sig.mechanism        — M1A / CIMA
 *   sig.hInWindow        — hora en ventana 4h (0-3)
 *   sig.peakCount        — picos RSI antes de la señal
 *   sig.ctx4h (cerrada)  → s1Score [-4,+4], ctx4h.s1 (BULL/NEUTRAL/BEAR)
 *   sig.ctx1h (cerrada)  → ctx1h.s1 (BULL/NEUTRAL/BEAR)
 *
 * Output:
 *   T1: WR por s1Score bucket
 *   T2: WR por ctx4h.s1 (impulso 4h puro)
 *   T3: WR por ctx1h.s1 (impulso 1h)
 *   T4: cruce ctx4h.s1 × ctx1h.s1 (3×3) — el patrón Elder
 *   T5: WR por hInWindow (0-3)
 *   T6: WR por peakCount
 *
 * Símbolos: SOL, ETH, BTC, ADA, XRP | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { s1Score, ctx4hValid } from '../presets/s1/macd-ema-4h';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

// ── Acumulador ────────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell): string {
  if (c.n < 10) return `  n<10  N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev}`;
}

type ImpulseKey = 'BULL' | 'NEUTRAL' | 'BEAR';
const IMPULSE_KEYS: ImpulseKey[] = ['BULL', 'NEUTRAL', 'BEAR'];
const SCORE_RANGE = [-4, -3, -2, -1, 0, 1, 2, 3, 4];

// Acumuladores globales por dirección
function makeDirStore() {
  return {
    byScore:   Object.fromEntries(SCORE_RANGE.map(s => [s, nc()])) as Record<number, Cell>,
    by4h:      { BULL: nc(), NEUTRAL: nc(), BEAR: nc() } as Record<ImpulseKey, Cell>,
    by1h:      { BULL: nc(), NEUTRAL: nc(), BEAR: nc() } as Record<ImpulseKey, Cell>,
    cross:     Object.fromEntries(IMPULSE_KEYS.map(k4 =>
                 [k4, { BULL: nc(), NEUTRAL: nc(), BEAR: nc() }]
               )) as Record<ImpulseKey, Record<ImpulseKey, Cell>>,
    byHour:    { 0: nc(), 1: nc(), 2: nc(), 3: nc() } as Record<number, Cell>,
    byPeaks:   { 1: nc(), 2: nc(), '3+': nc() } as Record<string, Cell>,
    total:     nc(),
  };
}

const SHORT = makeDirStore();
const LONG  = makeDirStore();

function store(dir: 'SHORT' | 'LONG') { return dir === 'SHORT' ? SHORT : LONG; }

function record(dir: 'SHORT'|'LONG', outcome: string,
                score: number, imp4h: ImpulseKey, imp1h: ImpulseKey,
                hour: number, peaks: number) {
  const s = store(dir);
  hit(s.total, outcome);
  const sk = Math.max(-4, Math.min(4, score));
  hit(s.byScore[sk],    outcome);
  hit(s.by4h[imp4h],    outcome);
  hit(s.by1h[imp1h],    outcome);
  hit(s.cross[imp4h][imp1h], outcome);
  hit(s.byHour[hour as 0|1|2|3], outcome);
  const pk = peaks >= 3 ? '3+' : peaks >= 2 ? '2' : '1';
  hit(s.byPeaks[pk],    outcome);
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

let nTotalOos = 0, nAnchor = 0, nSimulated = 0;

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntil = 0;
  let symOos = 0, symAnchor = 0, symSim = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    symOos++; nTotalOos++;

    if (!sig.anchorFired) continue;
    symAnchor++; nAnchor++;

    if (sig.ts < busyUntil) continue;

    const ctx4h = (sig as any).ctx4h;
    const ctx1h = (sig as any).ctx1h;

    // Necesitamos ambos contextos para la matriz
    if (!ctx4hValid(ctx4h)) continue;
    const imp4h = (ctx4h?.s1 ?? 'NEUTRAL') as ImpulseKey;
    const imp1h = (ctx1h?.s1 ?? 'NEUTRAL') as ImpulseKey;

    const score = s1Score(ctx4h, sig.dir);
    const hour  = (sig as any).hInWindow ?? 0;
    const peaks = (sig as any).peakCount ?? 1;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;
    symSim++; nSimulated++;

    record(sig.dir, wf.outcome, score, imp4h, imp1h, hour, peaks);
  }

  console.log(`  ${symbol}: OOS=${symOos} → anchor=${symAnchor} → sim=${symSim}`);
}

// ── Print helpers ─────────────────────────────────────────────────────────────

const sep  = '═'.repeat(68);
const sep2 = '─'.repeat(68);

function printTable1(label: string, s: ReturnType<typeof makeDirStore>) {
  console.log(`\n ${label}`);
  console.log(` s1Score │ ${label.includes('SHORT') ? 'SHORT' : 'LONG'}`);
  console.log(` ────────┼────────────────────────────`);
  for (const sk of SCORE_RANGE) {
    console.log(`   ${String(sk).padStart(3)}   │  ${fmt(s.byScore[sk])}`);
  }
}

function printImpulse(label: string, map: Record<ImpulseKey, Cell>) {
  console.log(` ${label.padEnd(10)}│ ${fmt(map['BULL'])}`);
  console.log(` ${''.padEnd(10)}│ ${fmt(map['NEUTRAL'])} (NEUTRAL)`);
  console.log(` ${''.padEnd(10)}│ ${fmt(map['BEAR'])}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h144 — Matriz exploratoria S1×S2 libre (anchorFired, sin umbrales)');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  console.log(`\n\n${sep}`);
  console.log(' EMBUDO');
  console.log(sep);
  console.log(` OOS total:     ${nTotalOos}`);
  console.log(` anchorFired:   ${nAnchor}  (${(nAnchor/nTotalOos*100).toFixed(1)}%)`);
  console.log(` Simuladas:     ${nSimulated}  (${(nSimulated/nTotalOos*100).toFixed(1)}%)`);

  // ── T1: s1Score buckets ───────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T1 — WR por s1Score [-4 .. +4]');
  console.log(sep);
  console.log(` Score │  SHORT                       │  LONG`);
  console.log(` ──────┼──────────────────────────────┼──────────────────────────────`);
  for (const sk of SCORE_RANGE) {
    const label = `  ${String(sk).padStart(3)}  `;
    console.log(` ${label}│  ${fmt(SHORT.byScore[sk])}  │  ${fmt(LONG.byScore[sk])}`);
  }

  // ── T2: ctx4h.s1 ─────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T2 — WR por impulso 4h (ctx4h.s1)');
  console.log(sep);
  console.log(` Estado 4h  │  SHORT                       │  LONG`);
  console.log(` ───────────┼──────────────────────────────┼──────────────────────────────`);
  for (const k of IMPULSE_KEYS) {
    console.log(` ${k.padEnd(10)} │  ${fmt(SHORT.by4h[k])}  │  ${fmt(LONG.by4h[k])}`);
  }

  // ── T3: ctx1h.s1 ─────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T3 — WR por impulso 1h (ctx1h.s1)');
  console.log(sep);
  console.log(` Estado 1h  │  SHORT                       │  LONG`);
  console.log(` ───────────┼──────────────────────────────┼──────────────────────────────`);
  for (const k of IMPULSE_KEYS) {
    console.log(` ${k.padEnd(10)} │  ${fmt(SHORT.by1h[k])}  │  ${fmt(LONG.by1h[k])}`);
  }

  // ── T4: cruce 4h × 1h ────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T4 — Cruce ctx4h.s1 × ctx1h.s1 — SHORT');
  console.log(sep);
  console.log(` 4h \\ 1h    │ BULL                     │ NEUTRAL                  │ BEAR`);
  console.log(` ───────────┼────��─────────────────────┼──────────────────────────┼──────────────────────────`);
  for (const k4 of IMPULSE_KEYS) {
    const row = IMPULSE_KEYS.map(k1 => fmt(SHORT.cross[k4][k1])).join('  │  ');
    console.log(` ${k4.padEnd(10)} │  ${row}`);
  }

  console.log(`\n${sep2}`);
  console.log(' T4 — Cruce ctx4h.s1 × ctx1h.s1 — LONG');
  console.log(sep2);
  console.log(` 4h \\ 1h    │ BULL                     │ NEUTRAL                  │ BEAR`);
  console.log(` ───────────┼──────────────────────────┼──────────────────────────┼──────────────────────────`);
  for (const k4 of IMPULSE_KEYS) {
    const row = IMPULSE_KEYS.map(k1 => fmt(LONG.cross[k4][k1])).join('  │  ');
    console.log(` ${k4.padEnd(10)} │  ${row}`);
  }

  // ── T5: hora en ventana 4h ────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T5 — WR por hora en ventana 4h (hInWindow)');
  console.log(sep);
  console.log(` Hora │  SHORT                       │  LONG`);
  console.log(` ─────┼──────────────────────────────┼──────────────────────────────`);
  for (const h of [0, 1, 2, 3]) {
    console.log(`  H${h}   │  ${fmt(SHORT.byHour[h])}  │  ${fmt(LONG.byHour[h])}`);
  }

  // ── T6: peakCount ────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' T6 — WR por peakCount');
  console.log(sep);
  console.log(` Picos │  SHORT                       │  LONG`);
  console.log(` ──────┼──────────────────────────────┼──────────────────────────────`);
  for (const pk of ['1', '2', '3+']) {
    console.log(`   ${pk}   │  ${fmt(SHORT.byPeaks[pk])}  │  ${fmt(LONG.byPeaks[pk])}`);
  }

  // ── TOTAL ─────────────────────────────────────────────────────────────────
  console.log(`\n\n${sep}`);
  console.log(' TOTAL');
  console.log(sep);
  console.log(` Dirección │  WR      N      EV`);
  console.log(` ──────────┼─────────────────────────`);
  console.log(` SHORT     │  ${fmt(SHORT.total)}`);
  console.log(` LONG      │  ${fmt(LONG.total)}`);
  const all = nc();
  all.n = SHORT.total.n + LONG.total.n;
  all.win = SHORT.total.win + LONG.total.win;
  console.log(` TOTAL     │  ${fmt(all)}`);

  console.log('\nFIN h144');
}

main().catch(console.error);
