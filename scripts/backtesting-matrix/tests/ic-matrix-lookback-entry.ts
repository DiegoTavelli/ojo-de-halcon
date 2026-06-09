/**
 * tests/ic-matrix-lookback-entry.ts
 *
 * Hipótesis: cuando el 1h IC_SIGNAL abre DESPUÉS del pico M1 ya ocurrido,
 * el sistema puede hacer lookback y entrar en el bar actual (i+N bars tarde).
 *
 * Pregunta central: si llegamos N velas 15m tarde al pico, ¿sigue siendo rentable?
 *
 * Metodología:
 *   - Encontrar todos los picos M1 válidos (c0+fg+score≥7)
 *   - Simular la MISMA señal entrando en bar i, i+1, i+2, i+4, i+8
 *   - SL siempre desde el extremo del pico original (m1High) — el stop no cambia
 *   - Entry price cambia (precio N velas después del pico)
 *   - Medir WR y slDistPct para cada nivel de delay
 *
 * Resultado esperado:
 *   - Delay 0 (normal): baseline WR
 *   - Delay 1-2 (15-30 min): similar — poco movimiento
 *   - Delay 4 (60 min = 1h): degradación notable?
 *   - Delay 8 (120 min = 2h): entrada inviable?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState, Candle } from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
  'BTCUSDT','ETHUSDT','MATICUSDT','LTCUSDT','FILUSDT',
  'AAVEUSDT','UNIUSDT','SEIUSDT','TIAUSDT','JUPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

const ATR_MULT = 0.20;
const RR_RATIO = 1.0;
const MAX_BARS = 192;

// Delays a testear (en velas 15m)
const DELAYS = [0, 1, 2, 4, 6, 8];

interface Bkt { n: number; wins: number; slDistSum: number; }
const mk = (): Bkt => ({ n: 0, wins: 0, slDistSum: 0 });

function add(b: Bkt, win: boolean, slDist: number) {
  b.n++;
  if (win) b.wins++;
  b.slDistSum += slDist;
}

function fmtBkt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '       0       —      —        —';
  const p   = b.wins / b.n;
  const ci  = (1.96 * Math.sqrt(p * (1-p) / b.n) * 100).toFixed(1);
  const wr  = (p * 100).toFixed(1);
  const avg = (b.slDistSum / b.n).toFixed(2);
  const pnl = ((b.wins * 1.5 - (b.n - b.wins)) * 5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ=' + ((p - ref.wins / ref.n) * 100 >= 0 ? '+' : '') +
      ((p - ref.wins / ref.n) * 100).toFixed(1) + 'pp'
    : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr.padStart(5)}% ±${ci}%  SL=${avg}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}`;
}

/**
 * Simula una entrada en bar entryIdx usando el SL del pico original (m1Idx).
 * Devuelve { win, slDistPct } o null si el bar de entrada ya tocó SL.
 */
function simulateLateEntry(
  bars15m: Candle[],
  m1Idx: number,
  entryIdx: number,
  dir: 'SHORT' | 'LONG',
  atr4h: number,
): { win: boolean; slDistPct: number } | null {
  if (entryIdx >= bars15m.length - MAX_BARS - 1) return null;

  const peakBar   = bars15m[m1Idx];
  const entryBar  = bars15m[entryIdx];
  const entry     = entryBar.c;
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;

  // SL siempre desde el extremo del pico original + ATR offset
  const rawDist = Math.abs(m1Extreme - entry);
  const slDist  = rawDist + atr4h * ATR_MULT;

  if (slDist <= 0) return null;

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const slDistPct = (slDist / entry) * 100;

  // Si el SL ya está tocado por el movimiento de los últimos N bars (desde pico hasta ahora)
  // lo descartamos — la entrada es físicamente imposible
  if (dir === 'SHORT' && entry >= slPrice) return null;
  if (dir === 'LONG'  && entry <= slPrice) return null;

  for (let k = 1; k <= MAX_BARS && entryIdx + k < bars15m.length; k++) {
    const b = bars15m[entryIdx + k];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { win: false, slDistPct };
      if (b.l <= tpPrice) return { win: true,  slDistPct };
    } else {
      if (b.l <= slPrice) return { win: false, slDistPct };
      if (b.h >= tpPrice) return { win: true,  slDistPct };
    }
  }
  return null; // OPEN
}

const isLow = (rsi1h: number, dir: 'SHORT' | 'LONG') =>
  dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;

async function main(): Promise<void> {
  // Una bucket por delay
  const buckets: Bkt[] = DELAYS.map(() => mk());
  // Cuántas señales base (delay=0) tiene cada símbolo
  const skipped: number[] = DELAYS.map(() => 0); // entradas imposibles (precio ya cruzó SL)

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,  TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nSig = 0;
    for (const sig of signals) {
      if (!sig.c0Ok || !sig.fgOk) continue;

      const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!features) continue;

      const v3  = features.lupaScoreV3;
      const low = isLow(sig.ctx1h.rsi, sig.dir);
      const threshold = low ? 5 : 7;
      if (v3 < threshold) continue;

      const atr4h = sig.ctx4h.atr;
      nSig++;

      // Simular para cada nivel de delay
      for (let d = 0; d < DELAYS.length; d++) {
        const delay    = DELAYS[d];
        const entryIdx = sig.m1Idx + delay; // delay=0 → entrada normal en vela del pico
        const res = simulateLateEntry(bars15m, sig.m1Idx, entryIdx, sig.dir, atr4h);
        if (!res) { skipped[d]++; continue; }
        add(buckets[d], res.win, res.slDistPct);
      }
    }

    console.log(`  señales base=${nSig}`);
  }

  const div = '  ' + '═'.repeat(100);
  const sep = '  ' + '─'.repeat(100);

  console.log('\n\n' + div);
  console.log('  LOOKBACK ENTRY — impacto de llegar tarde al pico M1');
  console.log('  25 símbolos | OOS 2024-06-01→hoy | filtros: c0+fg+score≥7');
  console.log(div);

  console.log('\n  Delay    Descripción               Resultado');
  console.log(sep);

  const baseline = buckets[0];
  for (let d = 0; d < DELAYS.length; d++) {
    const delay = DELAYS[d];
    const desc  = delay === 0 ? 'Normal (entrada en pico)  '
                : delay === 1 ? '+15m (siguiente vela)     '
                : delay === 2 ? '+30m                      '
                : delay === 4 ? '+60m (1 vela 1h)          '
                : delay === 6 ? '+90m                      '
                :               '+120m (2 velas 1h)        ';

    const ref = d === 0 ? undefined : baseline;
    console.log(`  +${String(delay*15).padStart(3)}m   ${desc}  ${fmtBkt(buckets[d], ref)}  (imposibles=${skipped[d]})`);
  }

  console.log('\n  INTERPRETACIÓN');
  console.log(sep);
  if (baseline.n > 0) {
    const wrBase = (baseline.wins / baseline.n * 100).toFixed(1);
    console.log(`  Baseline (delay=0): WR ${wrBase}% — referencia`);
    // Buscar hasta qué delay el WR cae menos de 3pp
    for (let d = 1; d < DELAYS.length; d++) {
      const b = buckets[d];
      if (!b.n) continue;
      const delta = (b.wins/b.n - baseline.wins/baseline.n) * 100;
      if (delta < -3) {
        console.log(`  → Umbral de degradación: +${DELAYS[d]*15}m (caída de ${delta.toFixed(1)}pp)`);
        console.log(`    Lookback máximo recomendado: ${(DELAYS[d]-1)*15}m (${DELAYS[d-1]} velas 15m)`);
        break;
      }
      if (d === DELAYS.length - 1) {
        console.log(`  → Sin degradación significativa en ningún delay — lookback hasta +${DELAYS[d]*15}m es viable`);
      }
    }
  }

  console.log('\n' + div + '\n');
}

main().catch(console.error);
