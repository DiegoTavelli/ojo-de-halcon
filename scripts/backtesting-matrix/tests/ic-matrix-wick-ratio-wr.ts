/**
 * tests/ic-matrix-wick-ratio-wr.ts
 *
 * ¿El wickRatio (mecha superior / rango) se comporta distinto en SHORT vs LONG?
 *
 * Hipótesis:
 *   - SHORT: mecha GRANDE arriba = rechazo fuerte desde arriba → mejor señal
 *   - LONG:  mecha GRANDE abajo = rechazo fuerte desde abajo → mejor señal
 *             pero wickRatio mide mecha SUPERIOR, no inferior
 *             → para LONG debería ser IRRELEVANTE o inversamente correlacionado
 *
 * El scoring actual: <0.20→+3, <0.35→+1, else 0
 * Premia wick PEQUEÑO. ¿Está invertido para SHORT?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, LAYERS_ALL } from '../framework/template/backtest-runner';

const SYMBOLS   = 'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'.split(',');
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

type Side = 'SHORT' | 'LONG';

// Buckets de wick ratio: <0.20, 0.20-0.35, 0.35-0.50, 0.50-0.70, >0.70
const BUCKETS = ['<0.20', '0.20-0.35', '0.35-0.50', '0.50-0.70', '>0.70'] as const;
type Bucket = typeof BUCKETS[number];

interface Cell { wins: number; losses: number; }
function cell(): Cell { return { wins: 0, losses: 0 }; }

function bucket(wr: number): Bucket {
  if (wr < 0.20) return '<0.20';
  if (wr < 0.35) return '0.20-0.35';
  if (wr < 0.50) return '0.35-0.50';
  if (wr < 0.70) return '0.50-0.70';
  return '>0.70';
}

// Scoring actual del motor (para referencia)
function currentScore(wr: number): number {
  if (wr < 0.20) return 3;
  if (wr < 0.35) return 1;
  return 0;
}

async function main() {
  const sep = (n = 76) => '═'.repeat(n);
  console.log(`\n${sep()}`);
  console.log(' IC Matrix — Wick Ratio WR por bucket: ¿simétrico SHORT vs LONG?');
  console.log(' wickRatio = mecha superior / rango total de la vela de señal (M1 peak)');
  console.log(` OOS: 2024-06-01 → hoy  |  score≥4  |  captureFeatures=true`);
  console.log(sep());

  const grid: Record<Side, Record<Bucket, Cell>> = {
    SHORT: { '<0.20': cell(), '0.20-0.35': cell(), '0.35-0.50': cell(), '0.50-0.70': cell(), '>0.70': cell() },
    LONG:  { '<0.20': cell(), '0.20-0.35': cell(), '0.35-0.50': cell(), '0.50-0.70': cell(), '>0.70': cell() },
  };

  let total = 0, noFeatures = 0;

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol}... `);
    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);
    const result  = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, {
      ...LAYERS_ALL, scoreMin: 4, captureFeatures: true,
    });

    let cnt = 0;
    for (const t of result.resolved) {
      if (!t.features) { noFeatures++; continue; }
      const wr = t.features.wickRatio ?? 0;
      const b  = bucket(wr);
      const side = t.dir as Side;
      if (t.result === 'TP') grid[side][b].wins++;
      else                    grid[side][b].losses++;
      cnt++; total++;
    }
    console.log(`${cnt} trades`);
  }

  console.log(`\n  Total: ${total}  |  Sin features: ${noFeatures}`);

  // ── Tabla por lado ─────────────────────────────────────────────────────────

  for (const side of ['SHORT', 'LONG'] as Side[]) {
    const totSide = BUCKETS.reduce((s, b) => s + grid[side][b].wins + grid[side][b].losses, 0);
    console.log(`\n${sep()}`);
    console.log(` ${side} — ${totSide} operaciones`);
    console.log(` Nota: wickRatio = mecha SUPERIOR / rango total`);
    if (side === 'SHORT') {
      console.log(` → Para SHORT: wick alto = vela subió pero cerró abajo = RECHAZO BAJISTA = señal fuerte`);
    } else {
      console.log(` → Para LONG: wick alto = vela subió y cerró arriba = MOMENTUM ALCISTA (no rechazo)`);
      console.log(`              wick bajo = vela no subió mucho = puede significar baja volatilidad`);
    }
    console.log(sep());
    console.log(` ${'Bucket'.padEnd(12)} ${'N'.padStart(6)} ${'Wins'.padStart(6)} ${'Losses'.padStart(7)} ${'WR%'.padStart(7)} ${'Score actual'.padStart(14)}  tendencia`);
    console.log(` ${'─'.repeat(70)}`);

    let prevWr: number | null = null;
    for (const b of BUCKETS) {
      const c = grid[side][b];
      const n = c.wins + c.losses;
      if (n === 0) {
        console.log(` ${b.padEnd(12)} ${'0'.padStart(6)}  — sin datos`);
        continue;
      }
      const wrPct = (c.wins / n * 100);
      const wrStr = wrPct.toFixed(1) + '%';

      // Valor central del bucket para scoring actual
      const midWr = b === '<0.20' ? 0.10 : b === '0.20-0.35' ? 0.275 : b === '0.35-0.50' ? 0.425 : b === '0.50-0.70' ? 0.60 : 0.80;
      const scoreLabel = currentScore(midWr) > 0 ? `+${currentScore(midWr)} pts` : '0 pts';

      const trend = prevWr === null ? '' : wrPct > prevWr + 2 ? '↑ sube' : wrPct < prevWr - 2 ? '↓ baja' : '≈ plano';
      prevWr = wrPct;

      console.log(` ${b.padEnd(12)} ${String(n).padStart(6)} ${String(c.wins).padStart(6)} ${String(c.losses).padStart(7)} ${wrStr.padStart(7)} ${scoreLabel.padStart(14)}  ${trend}`);
    }
  }

  // ── Diagnóstico ──────────────────────────────────────────────────────────

  console.log(`\n${sep()}`);
  console.log(' DIAGNÓSTICO');
  console.log(sep());
  console.log(` Scoring actual premia wick PEQUEÑO (<0.20 → +3pts, <0.35 → +1pt)`);
  console.log(``);

  for (const side of ['SHORT', 'LONG'] as Side[]) {
    const low = grid[side]['<0.20'];
    const mid = grid[side]['0.20-0.35'];
    const hi  = grid[side]['>0.70'];
    const nLow = low.wins + low.losses;
    const nHi  = hi.wins  + hi.losses;
    const wrLow = nLow ? (low.wins / nLow * 100).toFixed(1) + '%' : '—';
    const wrHi  = nHi  ? (hi.wins  / nHi  * 100).toFixed(1) + '%' : '—';
    console.log(` ${side}:`);
    console.log(`   Wick chico (<0.20, recibe +3pts): WR=${wrLow} N=${nLow}`);
    console.log(`   Wick grande (>0.70, recibe  0pts): WR=${wrHi}  N=${nHi}`);
    if (nLow > 10 && nHi > 10) {
      const wLow = parseFloat(wrLow);
      const wHi  = parseFloat(wrHi);
      if (side === 'SHORT' && wHi > wLow + 3) {
        console.log(`   → SCORING INVERTIDO: wick grande gana más en SHORT → +3pts debería ir al >0.70`);
      } else if (side === 'SHORT' && wLow > wHi + 3) {
        console.log(`   → Scoring actual CORRECTO para SHORT (wick chico = mejor)`);
      } else {
        console.log(`   → Diferencia pequeña — scoring tiene impacto marginal para ${side}`);
      }
    }
  }

  console.log(`\n${sep()}`);
  console.log(' CÓMO LEER:');
  console.log('  - Si SHORT con wick alto (>0.70) tiene WR > SHORT con wick bajo (<0.20):');
  console.log('    → scoring actual ESTÁ INVERTIDO → cambiar a: >0.50→+3, >0.35→+1');
  console.log('  - Si SHORT con wick bajo (<0.20) tiene WR > SHORT con wick alto:');
  console.log('    → scoring actual CORRECTO → mecha chica = cierre en el extremo = mejor señal');
  console.log('  - Para LONG: columna wickRatio mide mecha SUPERIOR → esperamos relación inversa o neutra');
  console.log(sep());
}

main().catch(e => { console.error(e.message); process.exit(1); });
