/**
 * tests/m1a-capital-matrix.ts
 *
 * Matriz de esquemas de capital M1A ANCHOR — 49 símbolos producción.
 *
 * Objetivo: encontrar el esquema de asignación de capital que maximiza PnL
 * manteniendo WR estable (sin tocar gates, solo los ratios de sizing).
 *
 * Esquemas comparados:
 *   A: Producción actual      T1=1.00 T2=0.85 T3=0.70 T4=0.55
 *   B: Kelly proporcional     T1=1.00 T2=0.87 T3=0.83 T4=0.81
 *   C: Half-Kelly             T1=1.00 T2=0.87 T3=0.83 T4=0.81 (todo ×0.5 vs full, relativo a T1)
 *                             = T1=1.00 T2=0.87 T3=0.83 T4=0.81 ya es half-Kelly real
 *   D: Flat (benchmark)       T1=1.00 T2=1.00 T3=1.00 T4=1.00
 *   E: Conservador puro       T1=1.00 T2=0.75 T3=0.60 T4=0.45
 *   F: Subir T4               T1=1.00 T2=0.85 T3=0.70 T4=0.75
 *   G: Subir T3+T4            T1=1.00 T2=0.85 T3=0.80 T4=0.75
 *   H: Quarter-Kelly          T1=0.50 T2=0.44 T3=0.41 T4=0.40 (mínimo riesgo)
 *
 * max_capital=$350 base, leverage=10x, SL/TP=ATR×0.20, OOS 2024-06-01→hoy
 *
 * Anti-look-forward: ctx4h y ctx1h usan siempre la vela cerrada ANTERIOR
 * al timestamp del pico 15m (floor(ts/slot)*slot). simulateTrade nunca
 * accede a precios previos al trigger.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio }                         from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT',
  'FILUSDT',
];

const MAX_CAPITAL = 350;
const LEVERAGE    = 10;
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Esquemas de capital ──────────────────────────────────────────────────────

// capRatio[tier] para cada tier 1-4 de ANCHOR, más vavRescue
interface Scheme {
  name: string;
  desc: string;
  t1: number; t2: number; t3: number; t4: number;
  vav: number; // VAV_RESCUE ratio (fijo en todos los esquemas = 0.50)
}

const SCHEMES: Scheme[] = [
  { name: 'A-Producción',   desc: 'Actual productivo',           t1:1.00, t2:0.85, t3:0.70, t4:0.55, vav:0.50 },
  { name: 'B-Kelly',        desc: 'Kelly proporcional (WR-based)',t1:1.00, t2:0.87, t3:0.83, t4:0.81, vav:0.50 },
  { name: 'C-Half-Kelly',   desc: 'Half de Kelly ratio',         t1:1.00, t2:0.88, t3:0.84, t4:0.80, vav:0.40 },
  { name: 'D-Flat',         desc: 'Todos al máximo (benchmark)', t1:1.00, t2:1.00, t3:1.00, t4:1.00, vav:0.50 },
  { name: 'E-Conservador',  desc: 'Más conservador que actual',  t1:1.00, t2:0.75, t3:0.60, t4:0.45, vav:0.40 },
  { name: 'F-SubirT4',      desc: 'Solo sube T4 0.55→0.75',      t1:1.00, t2:0.85, t3:0.70, t4:0.75, vav:0.50 },
  { name: 'G-SubirT34',     desc: 'Sube T3 y T4',               t1:1.00, t2:0.85, t3:0.80, t4:0.75, vav:0.50 },
  { name: 'H-Quarter-Kelly',desc: 'Kelly × 0.25 (mínimo riesgo)',t1:0.50, t2:0.44, t3:0.42, t4:0.40, vav:0.25 },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getTier(rsi1hNorm: number): 1|2|3|4 {
  return rsi1hNorm <= 45 ? 1 : rsi1hNorm <= 50 ? 2 : rsi1hNorm <= 55 ? 3 : 4;
}

interface Acc { tp: number; sl: number; open: number; pnl: number; margin: number; }
const mk = (): Acc => ({ tp:0, sl:0, open:0, pnl:0, margin:0 });
const n  = (a: Acc) => a.tp + a.sl + a.open;
const wr = (a: Acc) => n(a) ? a.tp / n(a) * 100 : NaN;

function add(a: Acc, result: string, margin: number, atr: number) {
  const gain = margin * LEVERAGE * atr * 0.20;
  if (result === 'TP')      { a.tp++; a.pnl += gain; }
  else if (result === 'SL') { a.sl++; a.pnl -= gain; }
  else                      { a.open++; }
  a.margin += margin;
}

// Resultado pre-cacheado por señal (independiente del esquema)
interface SigData {
  tierNum: 1|2|3|4;
  isAnchor: boolean;
  rsi1hNorm: number;
  result: string;
  atr: number;
}

// ─── Pre-cache de señales (independiente de esquemas) ─────────────────────────

const cachedSigs: SigData[] = [];

async function collectSignals() {
  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    let b15m: Candle[], b1h: Candle[], b4h: Candle[];
    try {
      [b15m, b1h, b4h] = await Promise.all([
        fetchCandles(sym, '15m', FROM - CTX, TO),
        fetchCandles(sym, '1h',  FROM - CTX, TO),
        fetchCandles(sym, '4h',  FROM - CTX, TO),
      ]);
    } catch { process.stdout.write(`SKIP\n`); continue; }

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);
    const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
                    .filter(s => s.mechanism === 'M1A');

    const closes4h = b4h.map(c => c.c);
    const atrArr   = calcAtrRatio(closes4h);

    let cnt = 0;
    for (const sig of sigs) {
      const rsi1h     = (sig.ctx1h as any)?.rsi ?? 50;
      const rsi1hNorm = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
      const isAnchor  = sig.anchorFired;

      // VAV_DISCARD: no entra en ningún esquema (producción también lo descarta)
      if (!isAnchor && rsi1hNorm > 40) continue;

      const { result } = simulateTrade(sig, b15m);
      const ts4h  = Math.floor(sig.ts / (4 * 3_600_000));
      const atr   = ts4h < atrArr.length ? (atrArr[ts4h] ?? 0.020) : 0.020;
      const tier  = getTier(rsi1hNorm);

      cachedSigs.push({ tierNum: tier, isAnchor, rsi1hNorm, result, atr });
      cnt++;
    }

    done++;
    process.stdout.write(`${cnt} señales\n`);
  }
  return done;
}

// ─── Evaluar un esquema sobre las señales cacheadas ──────────────────────────

function evalScheme(sch: Scheme): { tiers: Record<1|2|3|4,Acc>; vav: Acc; total: Acc } {
  const tiers: Record<1|2|3|4,Acc> = { 1:mk(), 2:mk(), 3:mk(), 4:mk() };
  const vav   = mk();
  const total = mk();

  const ratios: Record<1|2|3|4,number> = {
    1: sch.t1, 2: sch.t2, 3: sch.t3, 4: sch.t4,
  };

  for (const s of cachedSigs) {
    if (s.isAnchor) {
      const cap = MAX_CAPITAL * ratios[s.tierNum];
      add(tiers[s.tierNum], s.result, cap, s.atr);
      add(total, s.result, cap, s.atr);
    } else {
      // VAV_RESCUE
      const cap = MAX_CAPITAL * sch.vav;
      add(vav, s.result, cap, s.atr);
      add(total, s.result, cap, s.atr);
    }
  }

  return { tiers, vav, total };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Cargando señales...\n');
  const done = await collectSignals();

  const totalSigs = cachedSigs.length;
  const anchorN = cachedSigs.filter(s => s.isAnchor).length;
  const vavN    = cachedSigs.filter(s => !s.isAnchor).length;

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` MATRIZ DE CAPITAL M1A — ${done}/49 sym | ${totalSigs.toLocaleString()} señales activas (${anchorN.toLocaleString()} ANCHOR + ${vavN.toLocaleString()} VAV_RESCUE)`);
  console.log(` max_capital=$${MAX_CAPITAL} | leverage=${LEVERAGE}x | OOS 2024-06-01 → hoy`);
  console.log(`${'═'.repeat(100)}`);

  // ── WR por tier (igual para todos los esquemas) ───────────────────────────
  console.log(`\n── WR REAL POR TIER (fijo, no cambia con el esquema) ─────────────────────────`);
  const tierWr: Record<1|2|3|4,{tp:number;sl:number;open:number}> = {
    1:{tp:0,sl:0,open:0}, 2:{tp:0,sl:0,open:0}, 3:{tp:0,sl:0,open:0}, 4:{tp:0,sl:0,open:0}
  };
  let vavTp = 0, vavSl = 0;
  for (const s of cachedSigs) {
    if (s.isAnchor) {
      const t = tierWr[s.tierNum];
      if (s.result==='TP') t.tp++; else if (s.result==='SL') t.sl++; else t.open++;
    } else {
      if (s.result==='TP') vavTp++; else if (s.result==='SL') vavSl++;
    }
  }
  for (const t of [1,2,3,4] as const) {
    const tw = tierWr[t];
    const nt = tw.tp + tw.sl + tw.open;
    const capLabel = t===1?'100%':t===2?'85%':t===3?'70%':'55%';
    const kelly = (t===1?0.494:t===2?0.430:t===3?0.408:0.398)*100;
    console.log(`  T${t} rsi1hNorm${t===1?'≤45':t===2?'≤50':t===3?'≤55':'>55'}: n=${nt.toLocaleString().padStart(7)}  WR=${nt?(tw.tp/nt*100).toFixed(1)+'%':'n/a'}  Kelly=${kelly.toFixed(1)}%  cap_actual=${capLabel}`);
  }
  const vavNt = vavTp + vavSl;
  console.log(`  VAV_RESCUE:             n=${vavN.toLocaleString().padStart(7)}  WR=${vavNt?(vavTp/vavNt*100).toFixed(1)+'%':'n/a'}  Kelly≈23.4%  cap_actual=50%`);

  // ── Tabla comparativa de esquemas ─────────────────────────────────────────
  console.log(`\n── COMPARATIVA DE ESQUEMAS (PnL en USD sobre período OOS) ───────────────────`);
  console.log(`\n  ${'Esquema'.padEnd(18)} ${'Descripción'.padEnd(34)} ${'PnL $'.padStart(10)} ${'vs A'.padStart(8)} ${'WR'.padStart(7)} ${'margin/trade'.padStart(13)}`);
  console.log(`  ${'-'.repeat(96)}`);

  let baselinePnl = 0;
  const results: Array<{ sch: Scheme; res: ReturnType<typeof evalScheme> }> = [];

  for (const sch of SCHEMES) {
    const res = evalScheme(sch);
    results.push({ sch, res });
    if (sch.name.startsWith('A')) baselinePnl = res.total.pnl;
  }

  for (const { sch, res } of results) {
    const tot = res.total;
    const delta = tot.pnl - baselinePnl;
    const deltaStr = delta >= 0 ? `+$${delta.toFixed(0)}` : `-$${Math.abs(delta).toFixed(0)}`;
    const isBase = sch.name.startsWith('A');
    console.log(
      `  ${sch.name.padEnd(18)} ${sch.desc.padEnd(34)} ` +
      `$${tot.pnl.toFixed(0).padStart(9)} ` +
      `${isBase ? '  base  ' : deltaStr.padStart(8)} ` +
      `${isNaN(wr(tot)) ? '   n/a' : wr(tot).toFixed(1).padStart(6)+'%'} ` +
      `$${(tot.margin/Math.max(n(tot),1)).toFixed(0).padStart(11)}`
    );
  }

  // ── Detalle por tier de cada esquema ─────────────────────────────────────
  console.log(`\n── DETALLE POR TIER: T ratios y PnL ─────────────────────────────────────────`);
  console.log(`\n  ${'Esquema'.padEnd(18)} ${'T1 (n=3231)'.padStart(12)} ${'T2 (n=8302)'.padStart(12)} ${'T3 (n=18126)'.padStart(13)} ${'T4 (n=81688)'.padStart(13)} ${'VAV'.padStart(9)}`);
  console.log(`  ${'-'.repeat(82)}`);

  for (const { sch, res } of results) {
    const fmt = (t: Acc) => `$${t.pnl.toFixed(0).padStart(8)}`;
    console.log(
      `  ${sch.name.padEnd(18)} ` +
      `${fmt(res.tiers[1]).padStart(12)} ` +
      `${fmt(res.tiers[2]).padStart(12)} ` +
      `${fmt(res.tiers[3]).padStart(13)} ` +
      `${fmt(res.tiers[4]).padStart(13)} ` +
      `${fmt(res.vav).padStart(9)}`
    );
  }

  // ── Capital ratio sweep fino sobre T4 ────────────────────────────────────
  console.log(`\n── SWEEP FINO T4 (manteniendo T1-T3 y VAV de producción) ────────────────────`);
  console.log(`  ratios T1=1.00 T2=0.85 T3=0.70 VAV=0.50 — varía solo T4`);
  console.log(`\n  ${'T4 ratio'.padStart(10)} ${'margin/trade'.padStart(13)} ${'PnL T4 $'.padStart(10)} ${'PnL total $'.padStart(12)} ${'vs A'.padStart(9)}`);
  console.log(`  ${'-'.repeat(60)}`);

  for (const r4 of [0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90, 1.00]) {
    const synth: Scheme = { name:'sweep', desc:'', t1:1.00, t2:0.85, t3:0.70, t4:r4, vav:0.50 };
    const res = evalScheme(synth);
    const delta = res.total.pnl - baselinePnl;
    const deltaStr = delta >= 0 ? `+$${delta.toFixed(0)}` : `-$${Math.abs(delta).toFixed(0)}`;
    const isCurrent = r4 === 0.55;
    console.log(
      `  ${(r4*100).toFixed(0).padStart(7)}%${isCurrent?' ← actual':'        '} ` +
      `$${(MAX_CAPITAL*r4).toFixed(0).padStart(11)} ` +
      `$${res.tiers[4].pnl.toFixed(0).padStart(9)} ` +
      `$${res.total.pnl.toFixed(0).padStart(11)} ` +
      `${deltaStr.padStart(9)}`
    );
  }

  // ── Recomendación basada en datos ─────────────────────────────────────────
  const best = results.reduce((a, b) => b.res.total.pnl > a.res.total.pnl ? b : a);
  const bestVsA = best.res.total.pnl - baselinePnl;
  console.log(`\n── CONCLUSIÓN ────────────────────────────────────────────────────────────────`);
  console.log(`  Mejor esquema: ${best.sch.name} (${best.sch.desc})`);
  console.log(`  PnL vs producción actual: +$${bestVsA.toFixed(0)} (+${(bestVsA/baselinePnl*100).toFixed(1)}%)`);
  console.log(`  WR del mejor: ${wr(best.res.total).toFixed(1)}% (vs ${wr(results[0].res.total).toFixed(1)}% producción)`);
  console.log(`  Gap WR T1→T4: ${(tierWr[1].tp/(tierWr[1].tp+tierWr[1].sl+tierWr[1].open)*100).toFixed(1)}% → ${(tierWr[4].tp/(tierWr[4].tp+tierWr[4].sl+tierWr[4].open)*100).toFixed(1)}% (${((tierWr[1].tp/(tierWr[1].tp+tierWr[1].sl+tierWr[1].open) - tierWr[4].tp/(tierWr[4].tp+tierWr[4].sl+tierWr[4].open))*100).toFixed(1)}pp)`);
}

main().catch(console.error);
