/**
 * h103 — Sweep SL/TP completo con mecanismo LOCK
 *
 * LOCK: cuando el precio llega al 60% de la distancia al TP sin tocar SL →
 *       el SL se mueve a entry (breakeven). El trade puede terminar en:
 *         TP   → precio alcanza el target completo  → +RR unidades
 *         LOCK → precio vuelve a entry desde zona 60% → 0 unidades (breakeven)
 *         SL   → precio toca SL antes de llegar al 60% → -1 unidad
 *
 * EV con LOCK = WR_TP × RR + WR_LOCK × 0 + WR_SL × (-1)
 *             = WR_TP × RR - WR_SL
 *
 * Grid: 7 ATR_MULT × 6 RR = 42 combinaciones × 2 mecanismos (M1A / CIMA)
 *
 * Señales: mismas que h102 (M1A score≥4 + CIMA score≥3, c0Ok+fgOk)
 * Datos 1m: ya cacheados de h101/h102 — sin descarga nueva
 *
 * Output: tabla completa con TODAS las combinaciones (no solo las mejores)
 *         incluye IS/OOS gap como señal de overfitting
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h103-sltp-lock-sweep.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];

const FROM   = new Date('2024-06-01').getTime();
const IS_END = new Date('2025-06-01').getTime();
const TO     = new Date('2026-06-30').getTime();
const CTX    = 90 * 86_400_000;

const ATR_MULTS = [0.05, 0.10, 0.20, 0.30, 0.40, 0.60, 1.00];
const RR_RATIOS = [0.8, 1.0, 1.5, 2.0, 2.5, 3.0];
const LOCK_PCT  = 0.60;   // activar LOCK cuando precio llega al 60% de la distancia al TP
const MAX_1M    = 96 * 15;

const M1A_MIN_SCORE  = 4;
const CIMA_MIN_SCORE = 3;

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Outcome = 'TP' | 'LOCK' | 'SL' | 'OPEN';

interface SimResult {
  outcome:    Outcome;
  barsToExit: number;
}

interface Cell { tp: number; lock: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, lock: 0, sl: 0 });

// ─── Simulador 1m con LOCK ────────────────────────────────────────────────────

function simulate1mLock(
  sig:     RawSignal,
  b15m:    Candle[],
  b1m:     Candle[],
  atrMult: number,
  rr:      number,
): SimResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = b15m[entryIdx];
  if (!entryBar) return { outcome: 'OPEN', barsToExit: 0 };

  const entry     = entryBar.c;
  const peakBar   = b15m[m1Idx];
  const m1Ext     = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Ext - entry) + ctx4h.atr * atrMult;
  if (slDist <= 0 || entry <= 0) return { outcome: 'OPEN', barsToExit: 0 };

  const slPrice     = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice     = dir === 'SHORT' ? entry - slDist * rr : entry + slDist * rr;
  const tpDist      = Math.abs(tpPrice - entry);
  const lockTrigger = dir === 'SHORT' ? entry - tpDist * LOCK_PCT : entry + tpDist * LOCK_PCT;

  let locked = false;

  const start1m = b1m.findIndex(b => b.ts >= entryBar.ts);
  if (start1m < 0) return { outcome: 'OPEN', barsToExit: 0 };

  const limit = Math.min(start1m + MAX_1M, b1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = b1m[i];

    if (!locked) {
      // ¿Activar LOCK?
      const lockHit = dir === 'SHORT' ? b.l <= lockTrigger : b.h >= lockTrigger;
      if (lockHit) locked = true;
    }

    if (dir === 'SHORT') {
      if (b.l <= tpPrice)  return { outcome: 'TP',   barsToExit: i - start1m };
      if (locked) {
        if (b.h >= entry)  return { outcome: 'LOCK', barsToExit: i - start1m };
      } else {
        if (b.h >= slPrice) return { outcome: 'SL',  barsToExit: i - start1m };
      }
    } else {
      if (b.h >= tpPrice)  return { outcome: 'TP',   barsToExit: i - start1m };
      if (locked) {
        if (b.l <= entry)  return { outcome: 'LOCK', barsToExit: i - start1m };
      } else {
        if (b.l <= slPrice) return { outcome: 'SL',  barsToExit: i - start1m };
      }
    }
  }
  return { outcome: 'OPEN', barsToExit: MAX_1M };
}

// ─── EV con 3 outcomes ────────────────────────────────────────────────────────

function evLock(c: Cell, rr: number): number {
  const n = c.tp + c.lock + c.sl;
  if (!n) return NaN;
  // TP=+RR, LOCK=0, SL=-1
  return +(c.tp / n * rr - c.sl / n).toFixed(4);
}
function wrTp(c: Cell): number { const n = c.tp+c.lock+c.sl; return n ? c.tp/n*100 : NaN; }
function wrLock(c: Cell): number { const n = c.tp+c.lock+c.sl; return n ? c.lock/n*100 : NaN; }
function wrSl(c: Cell): number { const n = c.tp+c.lock+c.sl; return n ? c.sl/n*100 : NaN; }
const nn = (c: Cell) => c.tp + c.lock + c.sl;

// ─── Señales productivas (mismas que h102) ────────────────────────────────────

interface SigBundle {
  sig:   RawSignal;
  mech:  'M1A' | 'CIMA';
  period: 'is' | 'oos';
}

async function loadSignals(symbol: string): Promise<{ sigs: SigBundle[]; b15m: Candle[]; b1m: Candle[] }> {
  console.log(`  ⏳ ${symbol}...`);
  const [b4h, b1h, b15m, b1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const all   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40 });
  const prod  = all.filter(s => s.c0Ok && s.fgOk && (
    (s.mechanism === 'M1A'  && s.score >= M1A_MIN_SCORE) ||
    (s.mechanism === 'CIMA' && s.score >= CIMA_MIN_SCORE)
  ));
  const sigs: SigBundle[] = prod.map(s => ({
    sig:    s,
    mech:   s.mechanism as 'M1A' | 'CIMA',
    period: s.ts < IS_END ? 'is' : 'oos',
  }));
  console.log(`  ✓ ${sigs.length} señales productivas`);
  return { sigs, b15m, b1m };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(80));
  console.log(' H103 — Sweep SL/TP completo con LOCK al 60%');
  console.log(` ATR: [${ATR_MULTS.join(', ')}]  RR: [${RR_RATIOS.join(', ')}]`);
  console.log(' IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30');
  console.log('='.repeat(80));
  console.log(` EV = WR_TP×RR + WR_LOCK×0 - WR_SL  (LOCK = breakeven al 60% TP)\n`);

  // Cargar señales de todos los símbolos
  const allData: Array<{ sigs: SigBundle[]; b15m: Candle[]; b1m: Candle[] }> = [];
  for (const sym of SYMBOLS) {
    allData.push(await loadSignals(sym));
  }

  // Para cada mecanismo, construir tabla completa ATR × RR
  for (const mech of ['M1A', 'CIMA'] as const) {
    console.log('\n' + '='.repeat(80));
    console.log(` MECANISMO: ${mech} | Gate: score≥${mech === 'M1A' ? M1A_MIN_SCORE : CIMA_MIN_SCORE}`);
    console.log('='.repeat(80));

    // Header
    const H = (s: string, w: number) => s.padStart(w);
    console.log(
      'ATR'.padEnd(5) + 'RR'.padEnd(5) +
      H('N_IS', 7) + H('WR_TP_IS', 10) + H('WR_LK_IS', 10) + H('WR_SL_IS', 10) + H('EV_IS', 8) +
      ' │ ' +
      H('N_OOS', 7) + H('WR_TP', 8) + H('WR_LK', 8) + H('WR_SL', 8) + H('EV_OOS', 8) +
      H('IS↔OOS', 9),
    );
    console.log('─'.repeat(115));

    for (const atr of ATR_MULTS) {
      for (const rr of RR_RATIOS) {
        const cIs  = mkCell();
        const cOos = mkCell();

        for (const { sigs, b15m, b1m } of allData) {
          for (const { sig, mech: m, period } of sigs) {
            if (m !== mech) continue;
            const r = simulate1mLock(sig, b15m, b1m, atr, rr);
            if (r.outcome === 'OPEN') continue;
            const c = period === 'is' ? cIs : cOos;
            if (r.outcome === 'TP')   c.tp++;
            else if (r.outcome === 'LOCK') c.lock++;
            else c.sl++;
          }
        }

        const evIs  = evLock(cIs,  rr);
        const evOos = evLock(cOos, rr);
        const gap   = isNaN(evIs) || isNaN(evOos) ? NaN : evOos - evIs;

        const f = (v: number, d = 1) => isNaN(v) ? '   —' : v.toFixed(d);
        const fEv = (v: number) => isNaN(v) ? '     —' : (v >= 0 ? '+' : '') + v.toFixed(3);
        const fGap = (v: number) => isNaN(v) ? '      —' : (v >= 0 ? '+' : '') + v.toFixed(3);

        // Flag si EV_OOS positivo
        const flag = evOos > 0.1 ? ' ⭐' : evOos > 0 ? ' ✅' : '';

        console.log(
          atr.toFixed(2).padEnd(5) + rr.toFixed(1).padEnd(5) +
          H(nn(cIs).toString(),  7) +
          H(f(wrTp(cIs))  + '%', 10) +
          H(f(wrLock(cIs))+ '%', 10) +
          H(f(wrSl(cIs))  + '%', 10) +
          H(fEv(evIs),           8) +
          ' │ ' +
          H(nn(cOos).toString(), 7) +
          H(f(wrTp(cOos)) + '%', 8) +
          H(f(wrLock(cOos))+'%', 8) +
          H(f(wrSl(cOos)) + '%', 8) +
          H(fEv(evOos),          8) +
          H(fGap(gap),           9) +
          flag,
        );
      }
      console.log(''); // separador visual entre bloques ATR
    }

    // Resumen: top 5 por EV_OOS y top 5 por EV_IS (para detectar overfitting)
    console.log(`\n  TOP 5 EV_OOS — ${mech}:`);
    const topOos: Array<{ atr: number; rr: number; ev: number; n: number; gap: number }> = [];
    for (const atr of ATR_MULTS) {
      for (const rr of RR_RATIOS) {
        const cIs = mkCell(); const cOos = mkCell();
        for (const { sigs, b15m, b1m } of allData) {
          for (const { sig, mech: m, period } of sigs) {
            if (m !== mech) continue;
            const r = simulate1mLock(sig, b15m, b1m, atr, rr);
            if (r.outcome === 'OPEN') continue;
            const c = period === 'is' ? cIs : cOos;
            if (r.outcome === 'TP') c.tp++; else if (r.outcome === 'LOCK') c.lock++; else c.sl++;
          }
        }
        topOos.push({ atr, rr, ev: evLock(cOos, rr), n: nn(cOos), gap: evLock(cOos, rr) - evLock(cIs, rr) });
      }
    }
    topOos.sort((a, b) => b.ev - a.ev).slice(0, 5).forEach((t, i) => {
      const gapStr = isNaN(t.gap) ? '—' : (t.gap >= 0 ? '+' : '') + t.gap.toFixed(3);
      console.log(`  ${i + 1}. ATR=${t.atr.toFixed(2)} RR=${t.rr.toFixed(1)}  EV_OOS=${t.ev.toFixed(3)}  N=${t.n}  IS↔OOS gap=${gapStr}`);
    });
  }

  // ─── Tabla resumen cruzada — M1A vs CIMA, mejor EV_OOS por ATR ──────────────
  console.log('\n' + '='.repeat(80));
  console.log(' RESUMEN: MEJOR EV_OOS POR ATR_MULT (consolidado M1A y CIMA)');
  console.log('='.repeat(80));
  console.log('ATR'.padEnd(6) + 'M1A_best_RR'.padEnd(14) + 'M1A_EV'.padEnd(10) + 'CIMA_best_RR'.padEnd(14) + 'CIMA_EV');
  console.log('─'.repeat(55));

  for (const atr of ATR_MULTS) {
    let bestM1a = { rr: 0, ev: -Infinity };
    let bestCima = { rr: 0, ev: -Infinity };
    for (const rr of RR_RATIOS) {
      for (const mech of ['M1A', 'CIMA'] as const) {
        const cIs = mkCell(); const cOos = mkCell();
        for (const { sigs, b15m, b1m } of allData) {
          for (const { sig, mech: m, period } of sigs) {
            if (m !== mech) continue;
            const r = simulate1mLock(sig, b15m, b1m, atr, rr);
            if (r.outcome === 'OPEN') continue;
            const c = period === 'is' ? cIs : cOos;
            if (r.outcome === 'TP') c.tp++; else if (r.outcome === 'LOCK') c.lock++; else c.sl++;
          }
        }
        const ev = evLock(cOos, rr);
        if (mech === 'M1A'  && ev > bestM1a.ev)  bestM1a  = { rr, ev };
        if (mech === 'CIMA' && ev > bestCima.ev) bestCima = { rr, ev };
      }
    }
    const evM = isNaN(bestM1a.ev)  ? '—' : (bestM1a.ev  >= 0 ? '+' : '') + bestM1a.ev.toFixed(3);
    const evC = isNaN(bestCima.ev) ? '—' : (bestCima.ev >= 0 ? '+' : '') + bestCima.ev.toFixed(3);
    console.log(
      atr.toFixed(2).padEnd(6) +
      `RR=${bestM1a.rr.toFixed(1)}`.padEnd(14) + evM.padEnd(10) +
      `RR=${bestCima.rr.toFixed(1)}`.padEnd(14) + evC,
    );
  }

  console.log('\n  INTERPRETACIÓN:');
  console.log('  - EV > 0 = estrategia matemáticamente viable con ese par ATR/RR');
  console.log('  - IS↔OOS gap cercano a 0 = parámetro estable (sin overfitting)');
  console.log('  - WR_LOCK alto = el LOCK rescata muchas operaciones');
  console.log('  - WR_SL alto con ATR pequeño = SL muy ajustado, necesita más margen');
  console.log('');
}

main().catch(console.error);
