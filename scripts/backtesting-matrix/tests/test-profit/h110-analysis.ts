/**
 * h110-analysis — Análisis completo del CSV universo limpio
 *
 * Lee .cache/h110-universo-limpio-trades.csv (34k trades, 41 columnas)
 * y calcula WR/EV por buckets de variables para CIMA y M1A por separado.
 *
 * ESTRUCTURA:
 *   1. Marginales por variable (IS discovery → OOS validation)
 *   2. Top combinaciones 2-variable (N_OOS ≥ 20)
 *   3. Combinaciones con gates actuales (c0Ok, anchor, etc.) como filtros base
 *
 * RR=1.0 | break-even WR=50%
 * EV = WR × 1 - (1-WR) × 1 = 2×WR - 1
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h110-analysis.ts
 */

import * as fs   from 'fs';
import * as path from 'path';

const CSV_PATH = path.join(__dirname, '../../.cache/h110-universo-limpio-trades.csv');
const RR = 1.0;
const MIN_N_OOS = 20;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Trade {
  symbol: string;
  ts: number;
  dir: string;
  mechanism: string;
  period: 'IS' | 'OOS';
  outcome: string;
  // gates como variables
  c0Ok: number;
  anchorFired: number;
  cimaSlopeOk: number;
  obGateOk: number;
  fgOk: number;
  prodGateOk: number;
  score_generic: number;
  cimaScore_v3a: number;
  // S1
  s1_4h: string;
  ema4hSlope: number;
  macdHist4h: number;
  rsi4h: number;
  ema4hDistPct: number;
  // S2
  s1_1h: string;
  ciRegime: string;
  adx1h: number;
  rsi1h: number;
  rsi1hSlope: number;
  tsi1h: number;
  tsiSignal: number;
  tsiAboveSignal: number;
  tsiSlope: number;
  tsa1h: number;
  tsaSlope: number;
  ema1hSlope: number;
  ema1hDistPct: number;
  // S3
  score: number;
  peakCount: number;
  m1Rsi: number;
  effectiveDrop: number;
  obDistPct: number;
  hInWindow: number;
}

// ─── Parse CSV ────────────────────────────────────────────────────────────────

function parseCSV(): Trade[] {
  const raw = fs.readFileSync(CSV_PATH, 'utf8');
  const lines = raw.trim().split('\n');
  const headers = lines[0].split(',');

  return lines.slice(1).map(line => {
    const vals = line.split(',');
    const get  = (col: string) => vals[headers.indexOf(col)] ?? '';
    const num  = (col: string) => parseFloat(get(col)) || 0;
    const int  = (col: string) => parseInt(get(col)) || 0;
    return {
      symbol: get('symbol'),
      ts: num('ts'),
      dir: get('dir'),
      mechanism: get('mechanism'),
      period: get('period') as 'IS' | 'OOS',
      outcome: get('outcome'),
      c0Ok: int('c0Ok'),
      anchorFired: int('anchorFired'),
      cimaSlopeOk: int('cimaSlopeOk'),
      obGateOk: int('obGateOk'),
      fgOk: int('fgOk'),
      prodGateOk: int('prodGateOk'),
      score_generic: num('score_generic'),
      cimaScore_v3a: num('cimaScore_v3a'),
      s1_4h: get('s1_4h'),
      ema4hSlope: num('ema4hSlope'),
      macdHist4h: num('macdHist4h'),
      rsi4h: num('rsi4h'),
      ema4hDistPct: num('ema4hDistPct'),
      s1_1h: get('s1_1h'),
      ciRegime: get('ciRegime'),
      adx1h: num('adx1h'),
      rsi1h: num('rsi1h'),
      rsi1hSlope: num('rsi1hSlope'),
      tsi1h: num('tsi1h'),
      tsiSignal: num('tsiSignal'),
      tsiAboveSignal: int('tsiAboveSignal'),
      tsiSlope: num('tsiSlope'),
      tsa1h: num('tsa1h'),
      tsaSlope: num('tsaSlope'),
      ema1hSlope: num('ema1hSlope'),
      ema1hDistPct: num('ema1hDistPct'),
      score: num('score'),
      peakCount: num('peakCount'),
      m1Rsi: num('m1Rsi'),
      effectiveDrop: num('effectiveDrop'),
      obDistPct: num('obDistPct'),
      hInWindow: num('hInWindow'),
    } as Trade;
  });
}

// ─── Acumulador ───────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; be: number; }
const newB  = (): Bucket => ({ tp: 0, sl: 0, be: 0 });
const count = (b: Bucket) => b.tp + b.sl + b.be;
const wr    = (b: Bucket) => count(b) ? b.tp / count(b) : NaN;
const ev    = (b: Bucket) => count(b) ? b.tp / count(b) * RR - b.sl / count(b) : NaN;

function addTrade(b: Bucket, outcome: string) {
  if (outcome === 'TP') b.tp++;
  else if (outcome === 'SL') b.sl++;
  else if (outcome === 'BE') b.be++;
}

function fmtBucket(b: Bucket, base?: Bucket): string {
  if (!count(b)) return `n=   0  WR=    -  EV=     -`;
  const wrPct = (wr(b) * 100).toFixed(1);
  const evStr = ev(b).toFixed(3);
  const delta = base && count(base) ? ` Δ=${((wr(b) - wr(base)) * 100).toFixed(1)}pp` : '';
  return `n=${String(count(b)).padStart(5)}  WR=${wrPct.padStart(5)}%  EV=${evStr.padStart(6)}${delta}`;
}

// ─── Análisis marginal por variable ──────────────────────────────────────────

interface BucketDef {
  label: string;
  filter: (t: Trade) => boolean;
}

function analyzeMarginals(
  trades: Trade[],
  mech: string,
  varGroups: { name: string; buckets: BucketDef[] }[],
) {
  const mechTrades = trades.filter(t => t.mechanism === mech);
  const baseIS  = newB(); mechTrades.filter(t => t.period === 'IS').forEach(t => addTrade(baseIS, t.outcome));
  const baseOOS = newB(); mechTrades.filter(t => t.period === 'OOS').forEach(t => addTrade(baseOOS, t.outcome));

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` ${mech} — BASELINE: IS ${fmtBucket(baseIS)} | OOS ${fmtBucket(baseOOS)}`);
  console.log('═'.repeat(80));

  const results: { name: string; label: string; oosWr: number; oosN: number; isWr: number; isN: number; gap: number; ev: number }[] = [];

  for (const group of varGroups) {
    console.log(`\n── ${group.name}`);
    for (const bk of group.buckets) {
      const sub = mechTrades.filter(bk.filter);
      const bIS  = newB(); sub.filter(t => t.period === 'IS').forEach(t => addTrade(bIS, t.outcome));
      const bOOS = newB(); sub.filter(t => t.period === 'OOS').forEach(t => addTrade(bOOS, t.outcome));

      if (count(bOOS) < MIN_N_OOS) continue;

      const gap = !isNaN(wr(bIS)) && !isNaN(wr(bOOS)) ? wr(bOOS) - wr(bIS) : NaN;
      console.log(
        `   ${bk.label.padEnd(40)}` +
        ` IS: ${fmtBucket(bIS, baseIS).padEnd(40)}` +
        ` OOS: ${fmtBucket(bOOS, baseOOS)}`
      );
      if (count(bOOS) >= MIN_N_OOS) {
        results.push({
          name: group.name, label: bk.label,
          oosWr: wr(bOOS), oosN: count(bOOS),
          isWr: wr(bIS), isN: count(bIS),
          gap: isNaN(gap) ? 0 : gap,
          ev: ev(bOOS),
        });
      }
    }
  }

  // Top 15 por WR OOS
  const top = results.sort((a, b) => b.oosWr - a.oosWr).slice(0, 15);
  console.log(`\n── TOP 15 MEJORES WR OOS (N_OOS≥${MIN_N_OOS})`);
  for (const r of top) {
    const gapStr = isNaN(r.gap) ? '   -' : ((r.gap * 100).toFixed(1)).padStart(6);
    console.log(
      `   ${r.label.padEnd(42)}  OOS n=${String(r.oosN).padStart(5)} WR=${(r.oosWr*100).toFixed(1).padStart(5)}%  EV=${r.ev.toFixed(3).padStart(6)}  IS↔OOS gap=${gapStr}pp`
    );
  }

  return results;
}

// ─── Análisis combinaciones 2-variable ───────────────────────────────────────

function analyzeTopCombos(
  trades: Trade[],
  mech: string,
  topResults: { label: string; filter: (t: Trade) => boolean }[],
) {
  const mechTrades = trades.filter(t => t.mechanism === mech);
  const baseOOS = newB(); mechTrades.filter(t => t.period === 'OOS').forEach(t => addTrade(baseOOS, t.outcome));

  console.log(`\n── ${mech} — TOP COMBINACIONES 2-VARIABLE (N_OOS≥${MIN_N_OOS})`);

  const combos: { label: string; oosWr: number; oosN: number; isWr: number; ev: number; gap: number }[] = [];

  for (let i = 0; i < topResults.length; i++) {
    for (let j = i + 1; j < topResults.length; j++) {
      const a = topResults[i];
      const b = topResults[j];
      const sub = mechTrades.filter(t => a.filter(t) && b.filter(t));
      const bIS  = newB(); sub.filter(t => t.period === 'IS').forEach(t => addTrade(bIS, t.outcome));
      const bOOS = newB(); sub.filter(t => t.period === 'OOS').forEach(t => addTrade(bOOS, t.outcome));
      if (count(bOOS) < MIN_N_OOS) continue;
      const gap = !isNaN(wr(bIS)) && !isNaN(wr(bOOS)) ? wr(bOOS) - wr(bIS) : 0;
      combos.push({
        label: `${a.label} + ${b.label}`,
        oosWr: wr(bOOS), oosN: count(bOOS), isWr: wr(bIS), ev: ev(bOOS), gap,
      });
    }
  }

  const top = combos.sort((a, b) => b.oosWr - a.oosWr).slice(0, 20);
  for (const c of top) {
    console.log(
      `   ${c.label.padEnd(60)}  OOS n=${String(c.oosN).padStart(5)} WR=${(c.oosWr*100).toFixed(1).padStart(5)}%  EV=${c.ev.toFixed(3).padStart(6)}  gap=${((c.gap*100).toFixed(1)).padStart(6)}pp`
    );
  }
}

// ─── Definición de buckets ────────────────────────────────────────────────────

function buildVarGroups(mech: string): { name: string; buckets: BucketDef[] }[] {
  return [
    // Gates como variables
    {
      name: 'Gates (como variables, no como veto)',
      buckets: [
        { label: 'c0Ok=1 (S1 4h alineado)',        filter: t => t.c0Ok === 1 },
        { label: 'anchorFired=1',                   filter: t => t.anchorFired === 1 },
        { label: 'cimaSlopeOk=1',                   filter: t => t.cimaSlopeOk === 1 },
        { label: 'obGateOk=1 (OB dist>0.5%)',       filter: t => t.obGateOk === 1 },
        { label: 'fgOk=1 (FreshGate)',              filter: t => t.fgOk === 1 },
        { label: 'prodGateOk=1 (prod completo)',    filter: t => t.prodGateOk === 1 },
      ],
    },
    // S1 (4h)
    {
      name: 'S1 — 4h (macro dirección)',
      buckets: [
        { label: 's1_4h=BEAR',                      filter: t => t.s1_4h === 'BEAR' },
        { label: 's1_4h=BULL',                      filter: t => t.s1_4h === 'BULL' },
        { label: 'ema4hSlope<0 (EMA bajando)',       filter: t => t.ema4hSlope < 0 },
        { label: 'ema4hSlope>0 (EMA subiendo)',      filter: t => t.ema4hSlope > 0 },
        { label: 'ema4hDistPct≤1% (precio~EMA)',    filter: t => Math.abs(t.ema4hDistPct) <= 1 },
        { label: 'ema4hDistPct≤2%',                 filter: t => Math.abs(t.ema4hDistPct) <= 2 },
        { label: 'macdHist4h<0 (MACD bajista)',     filter: t => t.macdHist4h < 0 },
        { label: 'rsi4h<50',                        filter: t => t.rsi4h < 50 },
        { label: 'rsi4h<40',                        filter: t => t.rsi4h < 40 },
        { label: 'rsi4h 40-60',                     filter: t => t.rsi4h >= 40 && t.rsi4h < 60 },
        { label: 'rsi4h≥60',                        filter: t => t.rsi4h >= 60 },
      ],
    },
    // S2 (1h)
    {
      name: 'S2 — 1h (régimen/ola)',
      buckets: [
        { label: 's1_1h=BEAR',                      filter: t => t.s1_1h === 'BEAR' },
        { label: 's1_1h=BULL',                      filter: t => t.s1_1h === 'BULL' },
        { label: 'ciRegime=LATERAL',                filter: t => t.ciRegime === 'LATERAL' },
        { label: 'ciRegime=GRIS_CLEAN',             filter: t => t.ciRegime === 'GRIS_CLEAN' },
        { label: 'ciRegime=GRIS_NOISY',             filter: t => t.ciRegime === 'GRIS_NOISY' },
        { label: 'adx1h<20 (baja fuerza)',          filter: t => t.adx1h < 20 },
        { label: 'adx1h 20-30',                     filter: t => t.adx1h >= 20 && t.adx1h < 30 },
        { label: 'adx1h≥25',                        filter: t => t.adx1h >= 25 },
        { label: 'rsi1h<40',                        filter: t => t.rsi1h < 40 },
        { label: 'rsi1h<50',                        filter: t => t.rsi1h < 50 },
        { label: 'rsi1h 50-60',                     filter: t => t.rsi1h >= 50 && t.rsi1h < 60 },
        { label: 'rsi1h≥60',                        filter: t => t.rsi1h >= 60 },
        { label: 'rsi1hSlope<-5 (RSI 1h cayendo)', filter: t => t.rsi1hSlope < -5 },
        { label: 'rsi1hSlope -5a0',                filter: t => t.rsi1hSlope >= -5 && t.rsi1hSlope < 0 },
        { label: 'rsi1hSlope>0 (RSI 1h subiendo)', filter: t => t.rsi1hSlope > 0 },
        // TSI
        { label: 'tsiAboveSignal=0 (TSI bajista)', filter: t => t.tsiAboveSignal === 0 },
        { label: 'tsiAboveSignal=1 (TSI alcista)', filter: t => t.tsiAboveSignal === 1 },
        { label: 'tsi1h<-10',                       filter: t => t.tsi1h < -10 },
        { label: 'tsi1h -10a10',                    filter: t => t.tsi1h >= -10 && t.tsi1h < 10 },
        { label: 'tsi1h>10',                        filter: t => t.tsi1h >= 10 },
        { label: 'tsi1h>25',                        filter: t => t.tsi1h >= 25 },
        { label: 'tsiSlope<-1 (TSI cediendo)',      filter: t => t.tsiSlope < -1 },
        { label: 'tsiSlope>1 (TSI subiendo)',       filter: t => t.tsiSlope > 1 },
        // TSA
        { label: 'tsa1h>0.5 (tendencia fuerte)',   filter: t => t.tsa1h > 0.5 },
        { label: 'tsa1h<-0.5',                      filter: t => t.tsa1h < -0.5 },
        { label: 'tsa1h -0.3a0.3 (neutral)',        filter: t => Math.abs(t.tsa1h) < 0.3 },
        { label: 'tsaSlope<0 (tendencia cediendo)', filter: t => t.tsaSlope < 0 },
        { label: 'tsaSlope>0 (tendencia creciendo)',filter: t => t.tsaSlope > 0 },
        // EMA 1h
        { label: 'ema1hSlope<0 (EMA 1h bajando)',  filter: t => t.ema1hSlope < 0 },
        { label: 'ema1hDistPct≤1%',                filter: t => Math.abs(t.ema1hDistPct) <= 1 },
      ],
    },
    // S3 (15m)
    {
      name: 'S3 — 15m (señal Lupa)',
      buckets: [
        { label: 'score≥3',                         filter: t => t.score >= 3 },
        { label: 'score≥4',                         filter: t => t.score >= 4 },
        { label: 'score≥5',                         filter: t => t.score >= 5 },
        { label: 'peakCount≥2',                     filter: t => t.peakCount >= 2 },
        { label: 'peakCount≥3',                     filter: t => t.peakCount >= 3 },
        { label: 'peakCount≥4',                     filter: t => t.peakCount >= 4 },
        { label: 'm1Rsi≥65 (SHORT extreme)',         filter: t => t.dir === 'SHORT' && t.m1Rsi >= 65 },
        { label: 'm1Rsi≥70',                        filter: t => t.dir === 'SHORT' && t.m1Rsi >= 70 },
        { label: 'm1Rsi 60-65',                     filter: t => t.dir === 'SHORT' && t.m1Rsi >= 60 && t.m1Rsi < 65 },
        { label: 'effectiveDrop≥8 (CIMA strong)',   filter: t => t.effectiveDrop >= 8 },
        { label: 'obDistPct≥1%',                    filter: t => t.obDistPct >= 1 },
        { label: 'obDistPct≥2%',                    filter: t => t.obDistPct >= 2 },
        { label: 'hInWindow≥2',                     filter: t => t.hInWindow >= 2 },
      ],
    },
    // Combos S1+S2 conocidos de h107
    {
      name: 'Combos conocidos de h107 (referencia)',
      buckets: [
        { label: 'C4: s1_1h=BEAR + ema4hSlope<0',  filter: t => t.s1_1h === 'BEAR' && t.ema4hSlope < 0 },
        { label: 'M3: tsiAbove=0 + s1_1h=BEAR',    filter: t => t.tsiAboveSignal === 0 && t.s1_1h === 'BEAR' },
        { label: 'C1: ema4hSlope<0 + rsi1hSlope<-5', filter: t => t.ema4hSlope < 0 && t.rsi1hSlope < -5 },
      ],
    },
  ];
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('═'.repeat(80));
  console.log(' h110-analysis — Análisis marginal + combinaciones CSV universo limpio');
  console.log('═'.repeat(80));
  console.log(` CSV: ${CSV_PATH}`);

  const all = parseCSV();
  console.log(` Trades cargados: ${all.length.toLocaleString()}`);
  console.log(` CIMA: ${all.filter(t => t.mechanism === 'CIMA').length.toLocaleString()} | M1A: ${all.filter(t => t.mechanism === 'M1A').length.toLocaleString()}`);

  for (const mech of ['CIMA', 'M1A'] as const) {
    const varGroups = buildVarGroups(mech);
    const allResults = analyzeMarginals(all, mech, varGroups);

    // Para combinaciones: tomamos los mejores buckets OOS individuales
    const topFilters = varGroups.flatMap(g => g.buckets)
      .filter(bk => {
        const sub = all.filter(t => t.mechanism === mech && t.period === 'OOS' && bk.filter(t));
        return sub.length >= MIN_N_OOS;
      })
      .sort((a, b) => {
        const wrA = wr((() => { const b2 = newB(); all.filter(t => t.mechanism === mech && t.period === 'OOS' && a.filter(t)).forEach(t => addTrade(b2, t.outcome)); return b2; })());
        const wrB = wr((() => { const b2 = newB(); all.filter(t => t.mechanism === mech && t.period === 'OOS' && b.filter(t)).forEach(t => addTrade(b2, t.outcome)); return b2; })());
        return wrB - wrA;
      })
      .slice(0, 12);

    analyzeTopCombos(all, mech, topFilters);
  }

  console.log('\n' + '═'.repeat(80));
  console.log(' FIN DEL ANÁLISIS');
  console.log(' Interpretación: EV>0 con IS↔OOS gap<10pp = candidato robusto');
  console.log(' N_OOS<20 = ruido estadístico — ignorar');
  console.log('═'.repeat(80));
})();
