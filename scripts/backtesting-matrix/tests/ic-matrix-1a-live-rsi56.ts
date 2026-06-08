/**
 * tests/ic-matrix-1a-live-rsi56.ts
 *
 * Paso 3: reemplazar ctx1h.rsi (última vela 1h cerrada) por RSI-56 live
 * calculado desde velas 15m — equivalente matemático exacto de RSI-14 en 1h,
 * pero actualizado cada 15m en lugar de cada 60m.
 *
 * Baseline = Ajuste 1A validado:
 *   score≥4 siempre, O score=3 si ctx1h.rsi < 55 (SHORT) / > 45 (LONG)
 *
 * Variante live = mismo criterio pero con RSI-56 en lugar de ctx1h.rsi:
 *   score≥4 siempre, O score=3 si rsi56[m1Idx] < 55 (SHORT) / > 45 (LONG)
 *
 * Grupos de análisis (para score=3 únicamente — los score≥4 son idénticos):
 *   AMBOS   — ctx1h bajo AND rsi56 bajo  (los dos coinciden)
 *   SOLO_C  — ctx1h bajo BUT rsi56 alto  (closed lo aprueba, live lo rechazaría)
 *   SOLO_L  — rsi56 bajo BUT ctx1h alto  (live lo aprueba, closed lo rechazaría ← nuevos)
 *   NINGUNO — ninguno bajo               (control negativo)
 *
 * Preguntas:
 *   1. ¿SOLO_L tiene buen WR? → live agrega señales válidas no capturadas por 1A
 *   2. ¿SOLO_C tiene peor WR? → live mejora la precisión rechazando señales que closed aprueba
 *   3. ¿Cuántos minutos de anticipación promedio tiene SOLO_L vs AMBOS?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { ema } from '../framework/indicators/index';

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
const THRESHOLD = 55;  // mismo umbral que 1A

// RSI Wilder período configurable (RSI-56 ≡ RSI-14 en 1h)
function calcRsi56(closes: number[]): number[] {
  const period = 56;
  const n = closes.length;
  const out = new Array<number>(n).fill(NaN);
  if (n <= period) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  out[period] = al === 0 ? 100 : 100 - 100/(1 + ag/al);
  for (let i = period+1; i < n; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag*(period-1) + Math.max(d,0)) / period;
    al = (al*(period-1) + Math.max(-d,0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100/(1 + ag/al);
  }
  return out;
}

interface Bkt { n: number; wins: number; anticipMin: number[] }
const mk = (): Bkt => ({ n:0, wins:0, anticipMin:[] });
function add(b: Bkt, win: boolean, antMin?: number) {
  b.n++; if (win) b.wins++;
  if (antMin !== undefined) b.anticipMin.push(antMin);
}

function fmt(b: Bkt, ref?: Bkt): string {
  if (!b.n) return '     0      —         —';
  const p = b.wins/b.n;
  const wr = (p*100).toFixed(1)+'%';
  const ci = (1.96*Math.sqrt(p*(1-p)/b.n)*100).toFixed(1);
  const pnl = ((b.wins*1.5-(b.n-b.wins))*5).toFixed(0);
  const dwr = ref && ref.n
    ? '  Δ='+((p-ref.wins/ref.n)*100>=0?'+':'')+((p-ref.wins/ref.n)*100).toFixed(1)+'pp'
    : '';
  const ant = b.anticipMin.length
    ? '  anticip≈'+(b.anticipMin.reduce((a,v)=>a+v,0)/b.anticipMin.length).toFixed(0)+'m'
    : '';
  return `N=${String(b.n).padStart(5)}  WR=${wr} ±${ci}%  PnL=${(Number(pnl)>=0?'+':'')+pnl}${dwr}${ant}`;
}

async function main(): Promise<void> {
  // score≥4: idéntico en 1A y live (no depende de rsi1h)
  const base4  = { s: mk(), l: mk() };

  // score=3 grupos según acuerdo closed vs live
  const ambos  = { s: mk(), l: mk() };  // ambos aprueban
  const soloC  = { s: mk(), l: mk() };  // solo closed aprueba
  const soloL  = { s: mk(), l: mk() };  // solo live aprueba ← nuevas señales
  const ninguno= { s: mk(), l: mk() };  // ninguno (control)

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000,   TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const closes15m = bars15m.map(b => b.c);
    const rsi56     = calcRsi56(closes15m);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let n4 = 0, n3 = 0;

    for (const sig of signals) {
      if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win   = sim.result === 'TP';
      const score = sig.score;
      const dir   = sig.dir;
      const bS    = dir === 'SHORT';
      const i     = sig.m1Idx;

      // ctx1h.rsi = RSI de la última vela 1h cerrada
      const closedRsi = sig.ctx1h.rsi;
      // rsi56 = RSI 1h equivalente calculado live desde 15m
      const liveRsi   = rsi56[i];

      const closedLow = bS ? closedRsi < THRESHOLD : closedRsi > (100 - THRESHOLD);
      const liveLow   = bS ? liveRsi   < THRESHOLD : liveRsi   > (100 - THRESHOLD);

      if (score >= 4) {
        add(bS ? base4.s : base4.l, win);
        n4++;
        continue;
      }

      if (score !== 3) continue;

      // Anticipación para SOLO_L: minutos hasta cierre de la vela 1h actual
      const msIntoHour   = sig.ts % 3_600_000;
      const msToHourClose = 3_600_000 - msIntoHour;
      const anticip = Math.round(msToHourClose / 60_000);

      if (closedLow && liveLow) {
        add(bS ? ambos.s  : ambos.l,  win);
        n3++;
      } else if (closedLow && !liveLow) {
        add(bS ? soloC.s  : soloC.l,  win);
        n3++;
      } else if (!closedLow && liveLow) {
        add(bS ? soloL.s  : soloL.l,  win, anticip);
        n3++;
      } else {
        add(bS ? ninguno.s : ninguno.l, win);
      }
    }

    console.log(`  score≥4: ${String(n4).padStart(4)} | score=3: ${String(n3).padStart(4)}`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────

  const div = '  ' + '═'.repeat(90);
  const sep = '  ' + '─'.repeat(90);

  // Construir totales 1A (baseline): score≥4 + AMBOS + SOLOCC
  const base4All  = { n: base4.s.n+base4.l.n,   wins: base4.s.wins+base4.l.wins,   anticipMin:[] as number[] };
  const ambosAll  = { n: ambos.s.n+ambos.l.n,   wins: ambos.s.wins+ambos.l.wins,   anticipMin:[...ambos.s.anticipMin,...ambos.l.anticipMin] };
  const soloCAll  = { n: soloC.s.n+soloC.l.n,   wins: soloC.s.wins+soloC.l.wins,   anticipMin:[] as number[] };
  const soloLAll  = { n: soloL.s.n+soloL.l.n,   wins: soloL.s.wins+soloL.l.wins,   anticipMin:[...soloL.s.anticipMin,...soloL.l.anticipMin] };
  const ninAll    = { n: ninguno.s.n+ninguno.l.n,wins: ninguno.s.wins+ninguno.l.wins,anticipMin:[] as number[] };

  // 1A original = score≥4 + score=3 con ctx1h bajo (AMBOS + SOLO_C)
  const adj1aAll: Bkt = {
    n: base4All.n + ambosAll.n + soloCAll.n,
    wins: base4All.wins + ambosAll.wins + soloCAll.wins,
    anticipMin: [],
  };
  // 1A-live = score≥4 + score=3 con rsi56 bajo (AMBOS + SOLO_L)
  const adj1aLiveAll: Bkt = {
    n: base4All.n + ambosAll.n + soloLAll.n,
    wins: base4All.wins + ambosAll.wins + soloLAll.wins,
    anticipMin: [],
  };

  console.log('\n\n' + div);
  console.log('  AJUSTE 1A vs 1A-LIVE (RSI-56) — 25 símbolos | OOS 2024-06-01→hoy');
  console.log(div);

  console.log('\n  RESUMEN EJECUTIVO (SHORT + LONG)');
  console.log(sep);
  console.log(`  1A baseline   (ctx1h.rsi):  ${fmt(adj1aAll)}`);
  console.log(`  1A-live       (rsi56 15m):  ${fmt(adj1aLiveAll, adj1aAll)}`);
  console.log(sep);
  console.log(`  Score ≥4 (idéntico en ambos): ${fmt(base4All)}`);

  console.log('\n  DESGLOSE score=3 — DÓNDE DIFIEREN closed vs live');
  console.log(sep);
  console.log(`  AMBOS bajos   (coinciden):   ${fmt(ambosAll)}  ← en ambas versiones`);
  console.log(`  SOLO_C bajos  (1A incluye,   SHORT: ${fmt(soloC.s)}`);
  console.log(`                 live excluye)  LONG:  ${fmt(soloC.l)}`);
  console.log(`                               TOTAL:  ${fmt(soloCAll)}`);
  console.log(`  SOLO_L bajos  (live incluye, SHORT: ${fmt(soloL.s)}`);
  console.log(`                 1A excluye)    LONG:  ${fmt(soloL.l)}`);
  console.log(`                               TOTAL:  ${fmt(soloLAll)}`);
  console.log(`  NINGUNO bajo  (control):     TOTAL:  ${fmt(ninAll)}`);

  console.log('\n  PREGUNTAS CLAVE');
  console.log(sep);
  const soloL_wr = soloLAll.n ? (soloLAll.wins/soloLAll.n*100).toFixed(1) : '—';
  const soloC_wr = soloCAll.n ? (soloCAll.wins/soloCAll.n*100).toFixed(1) : '—';
  const ambos_wr = ambosAll.n ? (ambosAll.wins/ambosAll.n*100).toFixed(1) : '—';
  const ant_avg  = soloLAll.anticipMin.length
    ? (soloLAll.anticipMin.reduce((a,v)=>a+v,0)/soloLAll.anticipMin.length).toFixed(0)+'m'
    : '—';
  console.log(`  ¿SOLO_L (nuevas señales live) tienen buen WR?   ${soloL_wr}%  (vs 1A baseline ${ambos_wr}% AMBOS)`);
  console.log(`  ¿SOLO_C (closed sí, live no) tienen peor WR?   ${soloC_wr}%  (si sí → live mejora precisión)`);
  console.log(`  Anticipación promedio SOLO_L:                   ${ant_avg}  (minutos antes del cierre 1h)`);
  console.log('');

  const q1 = soloLAll.n > 0 && soloLAll.wins/soloLAll.n >= adj1aAll.wins/adj1aAll.n - 0.02;
  const q2 = soloCAll.n > 0 && soloCAll.wins/soloCAll.n < ambosAll.wins/ambosAll.n;
  const q3 = soloLAll.n >= 200;

  console.log(`  [${q1?'✓':'✗'}] SOLO_L WR ≥ 1A−2%  → live agrega valor`);
  console.log(`  [${q2?'✓':'✗'}] SOLO_C WR < AMBOS  → live mejora precisión`);
  console.log(`  [${q3?'✓':'✗'}] N(SOLO_L) ≥ 200    → suficiente para decidir`);
  console.log('');

  const verdict = q1 && q3
    ? '✅  1A-LIVE AGREGA VALOR — usar RSI-56 como fuente del rsi1h'
    : q3
    ? '⚠️   RSI-56 no mejora 1A — mantener ctx1h.rsi'
    : '⚠️   N insuficiente en SOLO_L — ampliar universo o ajustar umbral';
  console.log(`  VEREDICTO: ${verdict}`);
  console.log(div);
}

main().catch(e => { console.error(e.message); process.exit(1); });
