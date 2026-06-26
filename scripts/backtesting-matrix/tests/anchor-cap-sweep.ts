/**
 * tests/anchor-cap-sweep.ts
 *
 * ¿Cuántas velas extra de anchor (cap) conviene esperar para el drop de 5pp?
 *
 * Producción hoy: cap=2 (30 min máximo desde el peak).
 * Pregunta: ¿cap=3/4/5/6 mejora o empeora el WR?
 *
 * Metodología:
 *   - Para cada cap: scan completo con todos los gates de producción
 *   - Separamos señales directas (VAV, no usan anchor) de anchoradas
 *   - Separamos por mecanismo (M1A / CIMA) y por dirección
 *   - Lupa gate: scoreMin ≥5 si rsi1h<55, ≥7 si rsi1h≥55 (igual a producción)
 *   - Cada cap es independiente: incluye TODAS las señales que dispararían con ese cap
 *     (superconjunto del cap anterior — más cap = más señales nuevas pero posiblemente peores)
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/anchor-cap-sweep.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const CAPS = [2, 3, 4, 5, 6] as const;

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number }
const empty = (): B => ({ tp: 0, sl: 0, open: 0 });
const add = (b: B, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; };
const n   = (b: B) => b.tp + b.sl + b.open;
const wr  = (b: B) => n(b) ? (b.tp / n(b) * 100) : NaN;
const slr = (b: B) => n(b) ? (b.sl / n(b) * 100) : NaN;
const fmt = (b: B, minN = 10) => n(b) >= minN
  ? `WR ${wr(b).toFixed(1)}%  SL ${slr(b).toFixed(1)}%  n=${n(b)}`
  : `─ (n=${n(b)} insuf)`;

function isLow(rsi: number, dir: string) { return dir === 'SHORT' ? rsi < 55 : rsi > 45; }
function lupaOk(score: number, rsi1h: number, dir: string): boolean {
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── Estructura por cap ───────────────────────────────────────────────────────

interface CapResult {
  direct: B;          // VAV directo (cap no aplica)
  anchorM1A: B;
  anchorCima: B;
}

const results: Record<number, CapResult> = {};
for (const cap of CAPS) {
  results[cap] = { direct: empty(), anchorM1A: empty(), anchorCima: empty() };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);

    const [bars15m, bars1h, bars4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);

    if (bars15m.length < 200) { console.log(' skip'); continue; }

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h, map4h);

    for (const cap of CAPS) {
      const signals = scanSignals(bars15m, map4h, map1h, {
        from: FROM, to: TO,
        anchorCap: cap,
      });

      for (const sig of signals) {
        const rsi1h = sig.ctx1h?.rsi1h ?? 50;
        if (!lupaOk(sig.score, rsi1h, sig.dir)) continue;

        const sim = simulateTrade(sig, bars15m);
        const r   = results[cap];

        if (!sig.anchorFired) {
          add(r.direct, sim.result);
        } else if (sig.mechanism === 'M1A') {
          add(r.anchorM1A, sim.result);
        } else {
          add(r.anchorCima, sim.result);
        }
      }
    }

    console.log(' ok');
  }

  // ─── Reporte ───────────────────────────────────────────────────────────────
  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(' ANCHOR CAP SWEEP — velas de espera 2 → 6 (cada 15m = 15min)');
  console.log('════════════════════════════════════════════════════════════════');
  console.log(` Símbolos: ${SYMBOLS.length} | OOS: 2024-06-01 → hoy | Lupa gate activo`);
  console.log('────────────────────────────────────────────────────────────────');

  // Directas son iguales para todos los caps — imprimir una vez
  const baseDirect = results[2].direct;
  console.log(`\n DIRECTAS (VAV — cap no aplica): ${fmt(baseDirect)}`);
  console.log('');

  for (const cap of CAPS) {
    const r = results[cap];
    const anchor = { tp: r.anchorM1A.tp + r.anchorCima.tp,
                     sl: r.anchorM1A.sl + r.anchorCima.sl,
                     open: r.anchorM1A.open + r.anchorCima.open };
    const total  = { tp: anchor.tp + baseDirect.tp,
                     sl: anchor.sl + baseDirect.sl,
                     open: anchor.open + baseDirect.open };

    const tag = cap === 2 ? ' ← PRODUCCIÓN' : '';
    console.log(` CAP=${cap} (≤${cap * 15}min desde el peak)${tag}`);
    console.log(`   Anchor M1A : ${fmt(r.anchorM1A)}`);
    console.log(`   Anchor CIMA: ${fmt(r.anchorCima)}`);
    console.log(`   Anchor TOT : ${fmt(anchor)}`);
    console.log(`   ► TOTAL    : ${fmt(total)}`);
    console.log('');
  }

  // Delta señales nuevas por cap
  console.log('────────────────────────────────────────────────────────────────');
  console.log(' Δ señales NUEVAS vs cap=2 (superconjunto):');
  const base2 = results[2];
  const baseAnchorN = n(base2.anchorM1A) + n(base2.anchorCima);
  for (const cap of CAPS.filter(c => c > 2)) {
    const r = results[cap];
    const newN = (n(r.anchorM1A) + n(r.anchorCima)) - baseAnchorN;
    const newM1A  = n(r.anchorM1A)  - n(base2.anchorM1A);
    const newCima = n(r.anchorCima) - n(base2.anchorCima);
    console.log(`   cap=${cap}: +${newN} señales (M1A +${newM1A} / CIMA +${newCima})`);
  }
  console.log('════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
