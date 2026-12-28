/**
 * tests/vav-vs-anchor/vav-anchor-breakdown.ts
 *
 * VAV vs ANCHOR — breakdown completo de operaciones M1A.
 *
 * Objetivo: entender cuántas operaciones genera cada camino (VAV/ANCHOR),
 * cuál es el WR por dirección (SHORT/LONG), y cómo se distribuyen los tiers
 * de RSI 1h dentro del ANCHOR.
 *
 * Definiciones:
 *   VAV   (Value At Velocity) — señal donde el drop de 5pp ocurrió en la
 *         misma vela del pico M1. anchorFired = false.
 *   ANCHOR — señal donde el drop se acumuló en 2+ velas. anchorFired = true.
 *            El sistema productivo entra solo en ANCHOR (+ VAV rescue rsi1h≤40).
 *
 * Gate aplicado: evaluateM1A(sig).gate de framework/engine/gates.ts
 *   — espejo exacto del gate productivo validado (WR baseline 69.7%)
 *
 * Universo: 49 símbolos productivos | OOS 2024-06-01 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/vav-vs-anchor/vav-anchor-breakdown.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A, M1A_CAPITAL_RATIO }       from '../../framework/engine/gates';
import type { M1ATier }                         from '../../framework/engine/gates';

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

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; short: Acc2; long: Acc2 }
interface Acc2 { tp: number; sl: number; open: number }
const mk2  = (): Acc2 => ({ tp: 0, sl: 0, open: 0 });
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0, short: mk2(), long: mk2() });

function addR(a: Acc, result: string, dir: string) {
  const sub = dir === 'SHORT' ? a.short : a.long;
  if (result === 'TP')       { a.tp++;   sub.tp++;   }
  else if (result === 'SL')  { a.sl++;   sub.sl++;   }
  else                       { a.open++; sub.open++; }
}

const n2  = (a: Acc2) => a.tp + a.sl + a.open;
const wr2 = (a: Acc2) => n2(a) ? (a.tp / n2(a) * 100) : NaN;
const n   = (a: Acc)  => a.tp + a.sl + a.open;
const wr  = (a: Acc)  => n(a)  ? (a.tp / n(a)  * 100) : NaN;

function fmt2(a: Acc2, minN = 10) {
  if (n2(a) < minN) return `─ (n=${n2(a)})`;
  return `n=${String(n2(a)).padStart(6)}  WR ${wr2(a).toFixed(1)}%`;
}
function fmt(a: Acc, minN = 10) {
  if (n(a) < minN) return `─ (n=${n(a)})`;
  return `n=${String(n(a)).padStart(6)}  WR ${wr(a).toFixed(1)}%`;
}

// Grupos principales
const sinGate  = mkAcc();   // todas las señales M1A sin filtro
const vavTotal = mkAcc();   // VAV (anchorFired=false) — todas
const vavDisc  = mkAcc();   // VAV descartadas (rsi1hNorm > 40)
const vavResc  = mkAcc();   // VAV rescue (rsi1hNorm ≤ 40)
const anchor   = mkAcc();   // ANCHOR (anchorFired=true) — todas

// Anchor por tier
const tiers: Record<M1ATier, Acc> = {
  1:          mkAcc(),
  2:          mkAcc(),
  3:          mkAcc(),
  4:          mkAcc(),
  VAV_RESCUE: mkAcc(),
  DISCARD:    mkAcc(),
};

// Anchor + VAV rescue combinado (lo que opera producción)
const operados = mkAcc();

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nVAV vs ANCHOR — 49 símbolos — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} ...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);
    const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, anchorCap: 2 });

    let cnt = 0;
    for (const sig of sigs) {
      if (sig.mechanism !== 'M1A') continue;

      const { result } = simulateTrade(sig, b15m);
      const dir = sig.dir as string;
      const ev  = evaluateM1A(sig);

      addR(sinGate, result, dir);

      if (sig.anchorFired) {
        addR(anchor, result, dir);
        addR(tiers[ev.tier], result, dir);
        addR(operados, result, dir);
      } else {
        addR(vavTotal, result, dir);
        if (ev.gate) {
          addR(vavResc, result, dir);
          addR(tiers['VAV_RESCUE'], result, dir);
          addR(operados, result, dir);
        } else {
          addR(vavDisc, result, dir);
        }
      }

      cnt++;
    }
    console.log(`${cnt} señales M1A`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const bar = '═'.repeat(72);

  console.log(`\n${bar}`);
  console.log(` VAV vs ANCHOR — M1A | 49 símbolos | OOS 2024-06-01 → hoy`);
  console.log(bar);

  console.log(`\n── VISIÓN GENERAL ──────────────────────────────────────────────────────`);
  console.log(`  Sin gate (todas M1A)    : ${fmt(sinGate)}`);
  console.log(`    SHORT                 : ${fmt2(sinGate.short)}`);
  console.log(`    LONG                  : ${fmt2(sinGate.long)}`);

  console.log(`\n── VAV (anchorFired=false) ─────────────────────────────────────────────`);
  console.log(`  VAV total               : ${fmt(vavTotal)}`);
  console.log(`    SHORT                 : ${fmt2(vavTotal.short)}`);
  console.log(`    LONG                  : ${fmt2(vavTotal.long)}`);
  console.log(`  VAV descartado (gate)   : ${fmt(vavDisc)}`);
  console.log(`  VAV rescue (rsi1h≤40)   : ${fmt(vavResc)}`);
  console.log(`    SHORT                 : ${fmt2(vavResc.short)}`);
  console.log(`    LONG                  : ${fmt2(vavResc.long)}`);

  console.log(`\n── ANCHOR (anchorFired=true) ───────────────────────────────────────────`);
  console.log(`  ANCHOR total            : ${fmt(anchor)}`);
  console.log(`    SHORT                 : ${fmt2(anchor.short)}`);
  console.log(`    LONG                  : ${fmt2(anchor.long)}`);

  console.log(`\n  Por tier rsi1hNorm (capitalRatio productivo):`);
  const tierDefs: { key: M1ATier; label: string; rsi: string }[] = [
    { key: 1, label: 'Tier 1  (rsi1h≤45)', rsi: 'capitalRatio 1.00' },
    { key: 2, label: 'Tier 2  (45-50)',     rsi: 'capitalRatio 0.85' },
    { key: 3, label: 'Tier 3  (50-55)',     rsi: 'capitalRatio 0.70' },
    { key: 4, label: 'Tier 4  (>55)',       rsi: 'capitalRatio 0.55' },
  ];
  for (const { key, label, rsi } of tierDefs) {
    const t = tiers[key];
    console.log(`  ${label.padEnd(22)}: ${fmt(t)}  [${rsi}]`);
    console.log(`    SHORT               : ${fmt2(t.short)}`);
    console.log(`    LONG                : ${fmt2(t.long)}`);
  }

  console.log(`\n── LO QUE OPERA PRODUCCIÓN (ANCHOR + VAV rescue) ───────────────────────`);
  console.log(`  Operados total          : ${fmt(operados)}`);
  console.log(`    SHORT                 : ${fmt2(operados.short)}`);
  console.log(`    LONG                  : ${fmt2(operados.long)}`);

  // Porcentajes
  const total = n(sinGate);
  const pAnc  = total ? (n(anchor)  / total * 100).toFixed(1) : '─';
  const pVav  = total ? (n(vavTotal)/ total * 100).toFixed(1) : '─';
  const pOp   = total ? (n(operados)/ total * 100).toFixed(1) : '─';

  console.log(`\n── DISTRIBUCIÓN ────────────────────────────────────────────────────────`);
  console.log(`  ANCHOR             : ${pAnc}% de las señales M1A totales`);
  console.log(`  VAV total          : ${pVav}%`);
  console.log(`  Operados (A+Vresc) : ${pOp}%`);

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
