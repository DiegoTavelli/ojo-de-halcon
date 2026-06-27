/**
 * tests/cima-to-m1a.ts
 *
 * Pregunta: cuando vetamos CIMA (m1Rsi < 56, BTC RSI > 70),
 * ¿viene un M1A posterior para el mismo símbolo/dirección?
 * ¿Y qué WR tiene ese M1A?
 *
 * También prueba variantes de threshold para validar los niveles:
 *   - cima_rsi_max: 54, 56, 58
 *   - btc_rsi_min:  68, 70, 72
 *
 * Responde:
 *   1. % de CIMAs vetadas que tienen M1A posterior (dentro de 6h)
 *   2. WR del M1A posterior vs WR de la CIMA original (sin veto)
 *   3. Cuántas CIMAs vetadas son SL que el M1A hubiera evitado
 *   4. Cuántas CIMAs vetadas son TP que el M1A también hubiera ganado
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { RawSignal }                        from '../framework/engine/signal-scanner';
import type { Candle }                           from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM          = new Date('2024-06-01T00:00:00Z').getTime();
const TO            = Date.now();
const CTX           = 60 * 86_400_000;
const M1A_WINDOW    = 24;   // barras 15m = 6h para buscar M1A posterior

// Variantes de threshold a comparar
const VARIANTS = [
  { cima_max: 54, btc_min: 68, label: 'CIMA<54 + BTC>68' },
  { cima_max: 56, btc_min: 68, label: 'CIMA<56 + BTC>68' },
  { cima_max: 56, btc_min: 70, label: 'CIMA<56 + BTC>70' },
  { cima_max: 56, btc_min: 72, label: 'CIMA<56 + BTC>72' },
  { cima_max: 58, btc_min: 70, label: 'CIMA<58 + BTC>70' },
  { cima_max: 58, btc_min: 72, label: 'CIMA<58 + BTC>72' },
];

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wr    = (b: Bucket) => { const n = b.tp+b.sl+b.lock; return n ? ((b.tp+b.lock)/n*100) : 0; };
const wrS   = (b: Bucket) => wr(b).toFixed(1);
const n     = (b: Bucket) => b.tp+b.sl+b.lock;

// ─── BTC RSI map ─────────────────────────────────────────────────────────────

function buildBtcRsiMap(bars: Candle[]): Map<number, number> {
  const rsi = calcWilderRsi(bars.map(b => b.c));
  const map = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) if (rsi[i] != null) map.set(bars[i].ts, rsi[i]);
  return map;
}

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars   = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcRsiMap = buildBtcRsiMap(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // Acumular por variante
  interface VarStats {
    cima_vetadas:   Bucket;   // resultado original de CIMAs que se vetarían
    m1a_posterior:  Bucket;   // resultado de M1A que vino después (si hubo)
    cima_no_veto:   Bucket;   // CIMA que NO se veta (referencia)
    m1a_all:        Bucket;   // todos los M1A (referencia)
    n_vetadas:      number;
    n_con_m1a:      number;
    n_sin_m1a:      number;
    // conversión: CIMA_resultado → M1A_resultado (solo cuando hay M1A)
    sl_then_tp:     number;
    sl_then_sl:     number;
    tp_then_tp:     number;
    tp_then_sl:     number;
  }

  const stats: Record<string, VarStats> = {};
  for (const v of VARIANTS) {
    stats[v.label] = {
      cima_vetadas: empty(), m1a_posterior: empty(),
      cima_no_veto: empty(), m1a_all: empty(),
      n_vetadas: 0, n_con_m1a: 0, n_sin_m1a: 0,
      sl_then_tp: 0, sl_then_sl: 0, tp_then_tp: 0, tp_then_sl: 0,
    };
  }

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    // Separar señales por mecanismo y construir índice M1A por dirección
    interface PassedSig { sig: RawSignal; result: 'TP'|'SL'|'LOCK'; btcRsiDir: number }
    const cimaPass: PassedSig[] = [];
    const m1aPass:  PassedSig[] = [];

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      let passes = false;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima && cima.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const btcRsiRaw = btcRsiMap.get(sig.ts) ?? 50;
      const btcRsiDir = sig.dir === 'SHORT' ? btcRsiRaw : (100 - btcRsiRaw);

      const entry: PassedSig = {
        sig,
        result: sim.result as 'TP'|'SL'|'LOCK',
        btcRsiDir,
      };

      if (sig.mechanism === 'CIMA') cimaPass.push(entry);
      else                           m1aPass.push(entry);
    }

    // Para cada variante, analizar
    for (const v of VARIANTS) {
      const st = stats[v.label];

      // Todos los M1A del símbolo (para referencia)
      for (const m of m1aPass) add(st.m1a_all, m.result);

      for (const cima of cimaPass) {
        const isVetada = cima.sig.m1Rsi < v.cima_max && cima.btcRsiDir > v.btc_min;

        if (!isVetada) {
          add(st.cima_no_veto, cima.result);
          continue;
        }

        // CIMA vetada
        st.n_vetadas++;
        add(st.cima_vetadas, cima.result);

        // Buscar M1A posterior en la misma dirección dentro de 6h
        const cimaIdx = cima.sig.m1Idx;
        const dir     = cima.sig.dir;

        // Buscar en m1aPass el primer M1A con m1Idx > cimaIdx y ≤ cimaIdx + M1A_WINDOW y misma dirección
        const posterior = m1aPass.find(m =>
          m.sig.dir === dir &&
          m.sig.m1Idx > cimaIdx &&
          m.sig.m1Idx <= cimaIdx + M1A_WINDOW
        );

        if (posterior) {
          st.n_con_m1a++;
          add(st.m1a_posterior, posterior.result);

          // Conversión
          if (cima.result === 'SL') {
            if (posterior.result === 'TP' || posterior.result === 'LOCK') st.sl_then_tp++;
            else st.sl_then_sl++;
          } else if (cima.result === 'TP' || cima.result === 'LOCK') {
            if (posterior.result === 'TP' || posterior.result === 'LOCK') st.tp_then_tp++;
            else st.tp_then_sl++;
          }
        } else {
          st.n_sin_m1a++;
        }
      }
    }

    process.stdout.write(`cima=${cimaPass.length} m1a=${m1aPass.length}\n`);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(80)}`);
  console.log(`  CIMA vetada → ¿viene M1A posterior? — comparativa de thresholds`);
  console.log(`${'═'.repeat(80)}\n`);

  for (const v of VARIANTS) {
    const st = stats[v.label];
    const pctConM1a = st.n_vetadas ? (st.n_con_m1a / st.n_vetadas * 100).toFixed(0) : '—';
    const pctSinM1a = st.n_vetadas ? (st.n_sin_m1a / st.n_vetadas * 100).toFixed(0) : '—';

    console.log(`  ──── ${v.label} ────`);
    console.log(`  CIMAs vetadas: ${st.n_vetadas}  |  WR original: ${wrS(st.cima_vetadas)}%  (SL: ${st.cima_vetadas.sl})`);
    console.log(`  CIMA no veto:  n=${n(st.cima_no_veto)}  WR: ${wrS(st.cima_no_veto)}%`);
    console.log(`  M1A todos:     n=${n(st.m1a_all)}  WR: ${wrS(st.m1a_all)}%`);
    console.log(`  `);
    console.log(`  Con M1A posterior (≤6h): ${st.n_con_m1a} (${pctConM1a}%) → WR M1A: ${wrS(st.m1a_posterior)}%`);
    console.log(`  Sin M1A posterior:       ${st.n_sin_m1a} (${pctSinM1a}%) → trade skipeado`);
    console.log(`  `);
    console.log(`  Conversiones (CIMA→M1A, solo cuando hay M1A):`);
    console.log(`    CIMA SL → M1A TP/LOCK: ${st.sl_then_tp}  ← SLs rescatados`);
    console.log(`    CIMA SL → M1A SL:      ${st.sl_then_sl}  ← daño inevitable`);
    console.log(`    CIMA TP → M1A TP/LOCK: ${st.tp_then_tp}  ← se mantienen`);
    console.log(`    CIMA TP → M1A SL:      ${st.tp_then_sl}  ← daño colateral`);
    console.log(``);
  }

  // Tabla resumen
  console.log(`${'─'.repeat(80)}`);
  console.log(`  RESUMEN COMPARATIVO`);
  console.log(`  ${'Variante'.padEnd(24)} ${'N_veto'.padEnd(8)} ${'%M1A'.padEnd(7)} ${'WR_CIMA'.padEnd(10)} ${'WR_M1A'.padEnd(10)} ${'SL→TP'.padEnd(7)} ${'TP→SL'}`);
  console.log(`  ${'─'.repeat(75)}`);
  for (const v of VARIANTS) {
    const st = stats[v.label];
    const pct = st.n_vetadas ? (st.n_con_m1a / st.n_vetadas * 100).toFixed(0)+'%' : '—';
    console.log(
      `  ${v.label.padEnd(24)} ${String(st.n_vetadas).padEnd(8)} ${pct.padEnd(7)}` +
      ` ${(wrS(st.cima_vetadas)+'%').padEnd(10)} ${(wrS(st.m1a_posterior)+'%').padEnd(10)}` +
      ` ${String(st.sl_then_tp).padEnd(7)} ${st.tp_then_sl}`
    );
  }
  console.log(`${'═'.repeat(80)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
