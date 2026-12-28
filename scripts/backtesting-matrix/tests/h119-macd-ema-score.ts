/**
 * tests/h119-macd-ema-score.ts
 *
 * Score compositivo: voto MACD4h + voto EMA4h.
 * Objetivo: entender cómo se comportan JUNTOS antes de agregar más indicadores.
 *
 * Voto MACD (derivado h117):
 *   SHORT: BELOW0_DOWN=+2, ABOVE0_DOWN=+1, ABOVE0_UP=0, BELOW0_UP=-2
 *   LONG:  ABOVE0_UP=+2, BELOW0_UP=+2, ABOVE0_DOWN=-1, BELOW0_DOWN=-2
 *
 * Voto EMA dist (derivado h118a):
 *   SHORT: <-3%=+2, -3% a -1%=+1, -1% a 0%=0, 0% a +3%=-1, >+3%=-1
 *   LONG:  >+3%=+2, +1% a +3%=+1, -1% a +1%=0, -3% a -1%=-1, <-3%=-2
 *
 * Score total = macdVote + emaVote → rango -4 a +4
 *
 * Reportes:
 *   A) Matriz completa MACD estado × EMA bucket (TODAS las celdas con N)
 *   B) Agrupado por score compuesto (-4 a +4) — ¿es monótono el WR?
 *   C) Threshold analysis: score≥0, ≥1, ≥2, ≥3 — N retenido y WR
 *   D) Comparativa: solo MACD≥1 vs solo EMA estructura vs MACD+EMA score≥2
 *
 * Baseline h117: SHORT voto≥1 WR=65.0% OOS=66.2% N=474 (36%)
 *               LONG  voto≥1 WR=66.3% OOS=67.7% N=406 (31%)
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL   = 'ETHUSDT';
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── Votos ─────────────────────────────────────────────────────────────────────

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2;
    if (distPct < -1) return +1;
    if (distPct <  0) return  0;
    return -1;  // 0% a +inf — precio sobre EMA, estructura alcista
  } else {
    if (distPct >  3) return +2;
    if (distPct >  1) return +1;
    if (distPct > -1) return  0;
    if (distPct > -3) return -1;
    return -2;  // < -3% — precio muy bajo EMA, estructura bajista
  }
}

function macdLabel(hist: number, slope: number): string {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return 'ABOVE0_UP';
  if ( above && !up) return 'ABOVE0_DOWN';
  if (!above &&  up) return 'BELOW0_UP';
  return 'BELOW0_DOWN';
}

function emaLabel(distPct: number): string {
  if (distPct < -3)  return 'MUY_EXT_ABAJO (<-3%)';
  if (distPct < -1)  return 'EXT_ABAJO (-3/-1%)';
  if (distPct <  0)  return 'CERCA_ABAJO (-1/0%)';
  if (distPct <  1)  return 'CERCA_ARRIBA (0/+1%)';
  if (distPct <  3)  return 'EXT_ARRIBA (+1/+3%)';
  return                    'MUY_EXT_ARRIBA (>+3%)';
}

// ── Bucket helpers ────────────────────────────────────────────────────────────

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  sumPct: number; oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0}; }
function get(m: Record<string,Bucket>, k: string): Bucket { if(!m[k])m[k]=nb(); return m[k]; }

function add(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if (isOos) b.oosN++;
  if (outcome==='TP')   { b.tp++;   if(isOos) b.oosTP++; }
  if (outcome==='SL')   { b.sl++;   if(isOos) b.oosSL++; }
  if (outcome==='LOCK') { b.lock++; if(isOos) b.oosLOCK++; }
  b.sumPct += pnl;
}

function wr(b: Bucket): string {
  const c = b.tp+b.sl+b.lock;
  return c>0 ? ((b.tp+b.lock)/c*100).toFixed(1) : 'N/A';
}
function oosWr(b: Bucket): string {
  const c = b.oosTP+b.oosSL+b.oosLOCK;
  return c>0 ? ((b.oosTP+b.oosLOCK)/c*100).toFixed(1) : 'N/A';
}
function ev(b: Bucket): string {
  const c = b.tp+b.sl+b.lock;
  return c>0 ? (b.sumPct/c).toFixed(3) : 'N/A';
}

function row(label: string, b: Bucket, baseline: Bucket): string {
  const wrVal = parseFloat(wr(b));
  const baseWr = (baseline.tp+baseline.lock)/(baseline.tp+baseline.sl+baseline.lock)*100;
  const delta = isNaN(wrVal) ? '  N/A' : `${wrVal-baseWr>=0?'+':''}${(wrVal-baseWr).toFixed(1)}pp`;
  const pctTotal = `${(b.n/baseline.n*100).toFixed(0)}%`;
  return `  ${label.padEnd(38)} N=${String(b.n).padEnd(5)} (${pctTotal.padStart(3)})  WR=${wr(b).padStart(5)}%  OOS=${oosWr(b).padStart(5)}%  Δ=${delta.padStart(7)}  EV=${ev(b).padStart(7)}%`;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n[h119] Score MACD4h + EMA4h compositivo — ${SYMBOL}\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const dirs = ['SHORT','LONG'] as const;

  // Estructuras de datos
  const baseline:   Record<string, Bucket> = { SHORT: nb(), LONG: nb() };
  const byMatrix:   Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };  // macdLabel × emaLabel
  const byScore:    Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };  // score -4..+4
  const byThresh:   Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };  // score≥0,1,2,3
  const byMacdOnly: Record<string, Bucket> = { SHORT: nb(), LONG: nb() };  // solo MACD voto≥1
  const byEmaOnly:  Record<string, Bucket> = { SHORT: nb(), LONG: nb() };  // solo EMA voto≥1
  const byBoth:     Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };  // score≥X (ambos)

  // Inicializar scores
  for (const d of dirs) {
    for (let s = -4; s <= 4; s++) {
      byScore[d][`${s >= 0 ? '+' : ''}${s}`] = nb();
    }
    for (const t of ['≥-1','≥0','≥1','≥2','≥3','<0','<1']) {
      byThresh[d][t] = nb();
    }
  }

  let busyUntil = 0;
  let processed = 0;

  for (const sig of signals) {
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const isOos  = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct  = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct  = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl    = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    const dir = sig.dir as 'SHORT'|'LONG';
    const ctx4h = map4h.get(alignTo4h(sig.ts));

    add(baseline[dir], outcome, pnl, isOos);

    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) {
      processed++;
      continue;
    }

    const mv   = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir);
    const ev_  = emaVote(ctx4h.ema4hDistPct, dir);
    const score = mv + ev_;
    const ml   = macdLabel(ctx4h.macdHist, ctx4h.macdHistSlope);
    const el   = emaLabel(ctx4h.ema4hDistPct);

    // Matriz cruzada MACD × EMA
    add(get(byMatrix[dir], `${ml} | ${el}`), outcome, pnl, isOos);

    // Por score
    const sKey = `${score >= 0 ? '+' : ''}${score}`;
    add(get(byScore[dir], sKey), outcome, pnl, isOos);

    // Thresholds
    for (const [tKey, cond] of [
      ['≥-1', score >= -1], ['≥0', score >= 0], ['≥1', score >= 1],
      ['≥2', score >= 2], ['≥3', score >= 3], ['<0', score < 0], ['<1', score < 1]
    ] as [string, boolean][]) {
      if (cond) add(byThresh[dir][tKey], outcome, pnl, isOos);
    }

    // Solo MACD≥1
    if (mv >= 1) add(byMacdOnly[dir], outcome, pnl, isOos);

    // Solo EMA≥1
    if (ev_ >= 1) add(byEmaOnly[dir], outcome, pnl, isOos);

    // Ambos con score≥2, ≥3 (para comparativa)
    if (score >= 2) add(get(byBoth[dir], '≥2'), outcome, pnl, isOos);
    if (score >= 3) add(get(byBoth[dir], '≥3'), outcome, pnl, isOos);
    if (score >= 4) add(get(byBoth[dir], '≥4'), outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  const SEP  = '═'.repeat(82);
  const SEP2 = '─'.repeat(82);

  for (const dir of dirs) {
    const base = baseline[dir];
    console.log(`\n${SEP}`);
    console.log(` ${dir}  — baseline N=${base.n}  WR=${wr(base)}%  OOS=${oosWr(base)}%  EV=${ev(base)}%`);
    console.log(SEP);

    // ── A: Matriz MACD × EMA ─────────────────────────────────────────────────
    console.log('\n  ┌─ A) MATRIZ COMPLETA: MACD estado × EMA bucket');
    console.log('  │  (todas las celdas, N sin filtro mínimo — para ver distribución)');
    console.log('  │  Δ vs baseline | EV = PnL%/trade promedio');
    console.log(SEP2);

    // Ordenar por score implícito (macd desc, ema desc)
    const macdOrder = ['BELOW0_DOWN','ABOVE0_DOWN','ABOVE0_UP','BELOW0_UP'];
    const emaOrder  = dir === 'SHORT'
      ? ['MUY_EXT_ABAJO (<-3%)','EXT_ABAJO (-3/-1%)','CERCA_ABAJO (-1/0%)','CERCA_ARRIBA (0/+1%)','EXT_ARRIBA (+1/+3%)','MUY_EXT_ARRIBA (>+3%)']
      : ['MUY_EXT_ARRIBA (>+3%)','EXT_ARRIBA (+1/+3%)','CERCA_ARRIBA (0/+1%)','CERCA_ABAJO (-1/0%)','EXT_ABAJO (-3/-1%)','MUY_EXT_ABAJO (<-3%)'];

    for (const ml of macdOrder) {
      const mv_ = ml === 'BELOW0_DOWN' ? (dir==='SHORT'?'+2':'-2') :
                  ml === 'ABOVE0_DOWN' ? (dir==='SHORT'?'+1':'-1') :
                  ml === 'ABOVE0_UP'   ? (dir==='SHORT'?'0':'+2') : (dir==='SHORT'?'-2':'+2');
      console.log(`\n  MACD: ${ml} (voto ${mv_})`);
      let rowTotal = nb();
      for (const el of emaOrder) {
        const k = `${ml} | ${el}`;
        const b = byMatrix[dir][k] ?? nb();
        const ev__ = emaVote(
          el.startsWith('MUY_EXT_ABAJO') ? -4 :
          el.startsWith('EXT_ABAJO') ? -2 :
          el.startsWith('CERCA_ABAJO') ? -0.5 :
          el.startsWith('CERCA_ARRIBA') ? 0.5 :
          el.startsWith('EXT_ARRIBA') ? 2 : 4, dir);
        add(rowTotal, 'SKIP', 0, false);  // just for counting
        // recalc rowTotal properly
        rowTotal.n += b.n;
        rowTotal.tp += b.tp; rowTotal.sl += b.sl; rowTotal.lock += b.lock;
        rowTotal.sumPct += b.sumPct;
        rowTotal.oosTP += b.oosTP; rowTotal.oosSL += b.oosSL; rowTotal.oosLOCK += b.oosLOCK;
        console.log(`    EMA: ${el} (voto ${ev__>=0?'+':''}${ev__}) → ${row('', b, base).trim()}`);
      }
    }

    // ── B: Por score compuesto ────────────────────────────────────────────────
    console.log(`\n${SEP2}`);
    console.log('  ┌─ B) SCORE COMPUESTO (macdVoto + emaVoto) — ¿WR monótono?');
    console.log('  │  Score +4 = máximo alineamiento | -4 = máximo contrario');
    console.log(SEP2);
    let cumN = 0;
    for (const sKey of ['+4','+3','+2','+1','+0','-1','-2','-3','-4']) {
      const b = byScore[dir][sKey] ?? nb();
      if (b.n > 0) {
        cumN += b.n;
        const cumPct = `cum:${(cumN/base.n*100).toFixed(0)}%`;
        console.log(`  score ${sKey}  ${row('', b, base).trim()}  [${cumPct}]`);
      }
    }

    // ── C: Thresholds ─────────────────────────────────────────────────────────
    console.log(`\n${SEP2}`);
    console.log('  ┌─ C) THRESHOLD ANALYSIS — cuánto N queda y qué WR');
    console.log(SEP2);
    for (const tKey of ['≥3','≥2','≥1','≥0','<1','<0']) {
      const b = byThresh[dir][tKey];
      if (b.n > 0) console.log(row(`  score ${tKey}`, b, base));
    }

    // ── D: Comparativa ────────────────────────────────────────────────────────
    console.log(`\n${SEP2}`);
    console.log('  ┌─ D) COMPARATIVA — solo MACD vs solo EMA vs score compuesto');
    console.log(SEP2);
    console.log(row('  BASELINE (sin filtro)', base, base));
    console.log(row('  solo MACD voto≥1 (h117)', byMacdOnly[dir], base));
    console.log(row('  solo EMA voto≥1 (h118a)', byEmaOnly[dir], base));
    console.log(row('  MACD+EMA score≥2', byBoth[dir]['≥2'] ?? nb(), base));
    console.log(row('  MACD+EMA score≥3', byBoth[dir]['≥3'] ?? nb(), base));
    console.log(row('  MACD+EMA score≥4', byBoth[dir]['≥4'] ?? nb(), base));
  }

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
