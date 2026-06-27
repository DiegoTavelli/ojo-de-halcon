/**
 * tests/mechanism-wr.ts
 *
 * ¿Es CIMA más débil que M1A?
 *
 * Hipótesis del trader: las 3 SLs entraron por CIMA (pico bajo RSI 48-62),
 * luego el precio siguió subiendo hasta el verdadero M1A y ESAS ganaron.
 * Tal vez el problema sea entrar en CIMA sin esperar el M1A.
 *
 * Responde con datos:
 *   - WR M1A vs CIMA (global y por SL_pct bracket)
 *   - Distribución de m1_rsi por resultado en cada mecanismo
 *   - ¿Cuántas CIMA tienen un M1A posterior en la misma ventana?
 *   - Lupa score breakdown por mecanismo
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

// ─── Config ──────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// Ventana máxima CIMA: 24 barras 15m = 6h
const CIMA_WINDOW_BARS = 24;

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr    = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const wrS   = (b: Bucket) => wr(b).toFixed(1);
const n     = (b: Bucket) => b.tp+b.sl+b.lock;

function meanArr(arr: number[]) { return arr.length ? arr.reduce((a,b)=>a+b,0)/arr.length : 0; }
function pctile(arr: number[], p: number) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a,b)=>a-b);
  return s[Math.floor(s.length * p / 100)];
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  // Por mecanismo
  const byMech: Record<'M1A' | 'CIMA', Bucket> = { M1A: empty(), CIMA: empty() };

  // Lupa score por mecanismo y resultado
  const lupaByMech: Record<'M1A'|'CIMA', { sl: number[]; win: number[] }> = {
    M1A:  { sl: [], win: [] },
    CIMA: { sl: [], win: [] },
  };

  // m1_rsi por mecanismo y resultado
  const rsiByMech: Record<'M1A'|'CIMA', { sl: number[]; win: number[] }> = {
    M1A:  { sl: [], win: [] },
    CIMA: { sl: [], win: [] },
  };

  // CIMA seguida de M1A en la misma ventana
  let cimaFollowedByM1a = 0;
  let cimaTotal = 0;

  // CIMA por bracket de lupa score
  const cimaByScore: Record<string, Bucket> = {
    '0-3': empty(), '4-5': empty(), '6-7': empty(), '8+': empty(),
  };

  // M1A por bracket de m1_rsi (peak height)
  const m1aByRsi: Record<string, Bucket> = {
    '60-65': empty(), '65-70': empty(), '70-75': empty(), '75-80': empty(), '>80': empty(),
  };

  // CIMA por bracket de m1_rsi
  const cimaByRsi: Record<string, Bucket> = {
    '48-52': empty(), '52-56': empty(), '56-60': empty(), '60+': empty(),
  };

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h);
    const closes15m = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes15m);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    // Indexar todos los M1A del símbolo por timestamp para buscar M1A posterior a CIMA
    const m1aSignals = signals.filter(s => s.c0Ok && s.mechanism === 'M1A');
    const m1aByDir   = new Map<string, number[]>();
    for (const s of m1aSignals) {
      const key = s.dir;
      if (!m1aByDir.has(key)) m1aByDir.set(key, []);
      m1aByDir.get(key)!.push(s.m1Idx); // índice en bars15m
    }

    let symCount = 0;
    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      // Gate Lupa
      let passes: boolean;
      let lupaScore = 0;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima && cima.fires);
        if (cima) lupaScore = cima.score;
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
        lupaScore = ft.lupaScoreV3;
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const result = sim.result as 'TP' | 'SL' | 'LOCK';
      const mech   = sig.mechanism as 'M1A' | 'CIMA';
      const isWin  = result !== 'SL';

      add(byMech[mech], result);
      lupaByMech[mech][isWin ? 'win' : 'sl'].push(lupaScore);
      rsiByMech[mech][isWin ? 'win' : 'sl'].push(sig.m1Rsi);

      // M1A brackets
      if (mech === 'M1A') {
        const r = sig.m1Rsi;
        const key = r < 65 ? '60-65' : r < 70 ? '65-70' : r < 75 ? '70-75' : r < 80 ? '75-80' : '>80';
        add(m1aByRsi[key], result);
      }

      // CIMA brackets
      if (mech === 'CIMA') {
        cimaTotal++;

        // Lupa score bracket
        const sk = lupaScore <= 3 ? '0-3' : lupaScore <= 5 ? '4-5' : lupaScore <= 7 ? '6-7' : '8+';
        add(cimaByScore[sk], result);

        // m1_rsi bracket
        const r = sig.m1Rsi;
        const rk = r < 52 ? '48-52' : r < 56 ? '52-56' : r < 60 ? '56-60' : '60+';
        add(cimaByRsi[rk], result);

        // ¿Hay un M1A posterior en los siguientes 24 barras (6h)?
        const m1aSameDir = m1aByDir.get(sig.dir) ?? [];
        const hasLaterM1a = m1aSameDir.some(idx =>
          idx > sig.m1Idx && idx <= sig.m1Idx + CIMA_WINDOW_BARS
        );
        if (hasLaterM1a) cimaFollowedByM1a++;
      }

      symCount++;
    }
    process.stdout.write(`${symCount} trades\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  COMPARATIVA M1A vs CIMA — ${n(byMech.M1A) + n(byMech.CIMA)} trades totales`);
  console.log(`${'═'.repeat(70)}\n`);

  console.log('  Mecanismo   Trades    WR%       TP      LOCK     SL     SL%');
  console.log('  ' + '─'.repeat(60));
  for (const mech of ['M1A', 'CIMA'] as const) {
    const b   = byMech[mech];
    const slP = n(b) ? (b.sl / n(b) * 100).toFixed(1) : '—';
    console.log(
      `  ${mech.padEnd(10)} ${String(n(b)).padStart(6)}    ${wrS(b).padStart(5)}%` +
      `   ${b.tp.toString().padStart(6)}   ${b.lock.toString().padStart(6)}  ${b.sl.toString().padStart(5)}   ${slP}%`
    );
  }

  // Lupa score stats
  console.log(`\n  ─── Lupa score: media y percentiles por mecanismo ───`);
  for (const mech of ['M1A', 'CIMA'] as const) {
    const d = lupaByMech[mech];
    console.log(
      `  ${mech}  WIN: media ${meanArr(d.win).toFixed(1)}  p10=${pctile(d.win,10).toFixed(0)}  p50=${pctile(d.win,50).toFixed(0)}  p90=${pctile(d.win,90).toFixed(0)}`
    );
    console.log(
      `       SL:  media ${meanArr(d.sl).toFixed(1)}  p10=${pctile(d.sl,10).toFixed(0)}  p50=${pctile(d.sl,50).toFixed(0)}  p90=${pctile(d.sl,90).toFixed(0)}`
    );
  }

  // m1_rsi stats
  console.log(`\n  ─── m1_rsi en el pico: media y percentiles ───`);
  for (const mech of ['M1A', 'CIMA'] as const) {
    const d = rsiByMech[mech];
    console.log(
      `  ${mech}  WIN: media ${meanArr(d.win).toFixed(1)}  p10=${pctile(d.win,10).toFixed(0)}  p50=${pctile(d.win,50).toFixed(0)}`
    );
    console.log(
      `       SL:  media ${meanArr(d.sl).toFixed(1)}  p10=${pctile(d.sl,10).toFixed(0)}  p50=${pctile(d.sl,50).toFixed(0)}`
    );
  }

  // CIMA por lupa score
  console.log(`\n  ─── CIMA: WR por bracket de Lupa score ───`);
  console.log('  Score     Trades   WR%     SL%');
  console.log('  ' + '─'.repeat(34));
  for (const [sk, b] of Object.entries(cimaByScore)) {
    if (!n(b)) continue;
    const slP = (b.sl / n(b) * 100).toFixed(1);
    console.log(`  ${sk.padEnd(8)} ${String(n(b)).padStart(6)}   ${wrS(b).padStart(5)}%   ${slP}%`);
  }

  // CIMA por m1_rsi bracket
  console.log(`\n  ─── CIMA: WR por altura del pico RSI ───`);
  console.log('  RSI range   Trades   WR%     SL%   Nota');
  console.log('  ' + '─'.repeat(50));
  const cimaRsiNotes: Record<string, string> = {
    '48-52': '← mínimo CIMA, pico muy bajo',
    '52-56': '← zona media CIMA',
    '56-60': '← CIMA alto, casi M1A',
    '60+':   '← overlap con M1A',
  };
  for (const [rk, b] of Object.entries(cimaByRsi)) {
    if (!n(b)) continue;
    const slP = (b.sl / n(b) * 100).toFixed(1);
    console.log(`  ${rk.padEnd(10)}  ${String(n(b)).padStart(6)}   ${wrS(b).padStart(5)}%   ${slP}%   ${cimaRsiNotes[rk]}`);
  }

  // M1A por m1_rsi bracket
  console.log(`\n  ─── M1A: WR por altura del pico RSI ───`);
  console.log('  RSI range   Trades   WR%     SL%');
  console.log('  ' + '─'.repeat(38));
  for (const [rk, b] of Object.entries(m1aByRsi)) {
    if (!n(b)) continue;
    const slP = (b.sl / n(b) * 100).toFixed(1);
    console.log(`  ${rk.padEnd(10)}  ${String(n(b)).padStart(6)}   ${wrS(b).padStart(5)}%   ${slP}%`);
  }

  // CIMA seguida de M1A
  console.log(`\n  ─── ¿CIMA precede a un M1A en los siguientes 6h? ───`);
  console.log(`  CIMA totales: ${cimaTotal}`);
  console.log(`  CIMA con M1A posterior (≤6h): ${cimaFollowedByM1a} (${(cimaFollowedByM1a/cimaTotal*100).toFixed(1)}%)`);
  console.log(`  CIMA sin M1A posterior:       ${cimaTotal - cimaFollowedByM1a} (${((cimaTotal-cimaFollowedByM1a)/cimaTotal*100).toFixed(1)}%)`);
  console.log(`\n  Interpretación: si X% de CIMAs tienen un M1A posterior y ese M1A`);
  console.log(`  gana más, la estrategia "esperar M1A" sería mejor que entrar en CIMA.`);

  console.log(`\n${'═'.repeat(70)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
