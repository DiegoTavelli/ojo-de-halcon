/**
 * tests/m1a-tier-distribution.ts
 *
 * Distribución de n por tier M1A ANCHOR con sizing productivo.
 *
 * Preguntas:
 *   1. ¿Cuánto del n cae en T1/T2 vs T3/T4?
 *   2. WR real por tier
 *   3. PnL simulado: margin = MAX_CAPITAL × capitalRatio, ATR SL/TP ×0.20
 *   4. Comparación ANCHOR vs VAV_RESCUE
 *
 * Símbolos: 49 del matrix-params.json (producción)
 * Período: OOS 2024-06-01 → hoy | max_capital=$350 | leverage=10x
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio }                         from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

// ─── Config producción ────────────────────────────────────────────────────────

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

// ─── Helpers tier/capital ─────────────────────────────────────────────────────

function getTier(rsi1hNorm: number): 1|2|3|4 {
  return rsi1hNorm <= 45 ? 1 : rsi1hNorm <= 50 ? 2 : rsi1hNorm <= 55 ? 3 : 4;
}
function getCapRatio(anchorFired: boolean, rsi1hNorm: number): number {
  if (!anchorFired) return rsi1hNorm <= 40 ? 0.5 : 0;
  return rsi1hNorm <= 45 ? 1.0 : rsi1hNorm <= 50 ? 0.85 : rsi1hNorm <= 55 ? 0.70 : 0.55;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; pnl: number; margin: number; }
const mk  = (): Acc => ({ tp: 0, sl: 0, open: 0, pnl: 0, margin: 0 });
const n   = (a: Acc) => a.tp + a.sl + a.open;
const wr  = (a: Acc) => n(a) ? (a.tp / n(a) * 100) : NaN;
const avg = (a: Acc) => n(a) ? a.margin / n(a) : 0;

function add(a: Acc, result: string, margin: number, atr: number) {
  const dist = atr * 0.20; // SL/TP distance as fraction of price
  if (result === 'TP')      { a.tp++; a.pnl += margin * LEVERAGE * dist; }
  else if (result === 'SL') { a.sl++; a.pnl -= margin * LEVERAGE * dist; }
  else                      { a.open++; }
  a.margin += margin;
}

const T: Record<1|2|3|4, Acc> = { 1: mk(), 2: mk(), 3: mk(), 4: mk() };
const anchorAll  = mk();
const vavRescue  = mk();
let   vavDiscard = 0;
const bySym: Record<string, Acc> = {};

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    bySym[sym] = mk();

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

    // ATR array 4h para PnL
    const closes4h = b4h.map(c => c.c);
    const atrArr   = calcAtrRatio(closes4h);

    for (const sig of sigs) {
      const rsi1h     = (sig.ctx1h as any)?.rsi ?? 50;
      const rsi1hNorm = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
      const isAnc     = sig.anchorFired;
      const capRatio  = getCapRatio(isAnc, rsi1hNorm);

      if (capRatio === 0) { vavDiscard++; continue; }

      const { result } = simulateTrade(sig, b15m);

      // ATR en el momento de la señal
      const ts4h  = Math.floor(sig.ts / (4 * 3_600_000));
      const atr   = ts4h >= 0 && ts4h < atrArr.length ? (atrArr[ts4h] ?? 0.020) : 0.020;
      const margin = MAX_CAPITAL * capRatio;

      add(bySym[sym], result, margin, atr);

      if (isAnc) {
        const t = getTier(rsi1hNorm);
        add(T[t], result, margin, atr);
        add(anchorAll, result, margin, atr);
      } else {
        add(vavRescue, result, margin, atr);
      }
    }

    done++;
    process.stdout.write(`${n(bySym[sym])} señales\n`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  const SEP = '═'.repeat(82);
  const sep = '─'.repeat(82);
  console.log(`\n${SEP}`);
  console.log(` DISTRIBUCIÓN TIERS M1A ANCHOR — ${done}/${SYMBOLS.length} símbolos | 2024-06-01 → hoy`);
  console.log(` max_capital=$${MAX_CAPITAL} × capRatio × leverage=${LEVERAGE}x | SL/TP = ATR×0.20`);
  console.log(SEP);

  const ancN = n(anchorAll);

  console.log(`\n TIERS ANCHOR\n ${sep}`);
  const hdr = ` ${'Tier'.padEnd(18)} ${'n'.padStart(6)} ${'%n'.padStart(6)} ${'WR%'.padStart(7)} ${'margin avg'.padStart(11)} ${'PnL $'.padStart(10)}`;
  console.log(hdr);
  console.log(` ${sep}`);

  const tierLabels: Record<number,string> = {
    1: 'T1  rsi1hNorm≤45', 2: 'T2  rsi1hNorm≤50',
    3: 'T3  rsi1hNorm≤55', 4: 'T4  rsi1hNorm>55',
  };
  const capLabels: Record<number,string> = { 1:'100%', 2:'85%', 3:'70%', 4:'55%' };

  for (const t of [1,2,3,4] as const) {
    const a = T[t];
    const pct = ancN ? (n(a) / ancN * 100) : 0;
    console.log(
      ` ${(tierLabels[t]+' cap='+capLabels[t]).padEnd(18)} ` +
      `${n(a).toString().padStart(6)} ` +
      `${pct.toFixed(1).padStart(5)}% ` +
      `${isNaN(wr(a)) ? '   n/a' : wr(a).toFixed(1).padStart(6)+'%'} ` +
      `$${avg(a).toFixed(0).padStart(9)} ` +
      `$${a.pnl.toFixed(0).padStart(9)}`
    );
  }
  console.log(` ${sep}`);
  console.log(
    ` ${'ANCHOR TOTAL'.padEnd(18)} ` +
    `${ancN.toString().padStart(6)} ${'100%'.padStart(6)} ` +
    `${isNaN(wr(anchorAll)) ? '   n/a' : wr(anchorAll).toFixed(1).padStart(6)+'%'} ` +
    `$${avg(anchorAll).toFixed(0).padStart(9)} ` +
    `$${anchorAll.pnl.toFixed(0).padStart(9)}`
  );

  const nT12 = n(T[1]) + n(T[2]);
  const nT34 = n(T[3]) + n(T[4]);
  const wrT12 = nT12 ? (T[1].tp + T[2].tp) / nT12 * 100 : NaN;
  const wrT34 = nT34 ? (T[3].tp + T[4].tp) / nT34 * 100 : NaN;
  console.log(`\n T1+T2 (rsi1hNorm≤50): n=${nT12}  WR=${wrT12.toFixed(1)}%  ${ancN?(nT12/ancN*100).toFixed(1):'?'}% del anchor  PnL=$${(T[1].pnl+T[2].pnl).toFixed(0)}`);
  console.log(` T3+T4 (rsi1hNorm>50): n=${nT34}  WR=${wrT34.toFixed(1)}%  ${ancN?(nT34/ancN*100).toFixed(1):'?'}% del anchor  PnL=$${(T[3].pnl+T[4].pnl).toFixed(0)}`);

  console.log(`\n VAV\n ${sep}`);
  console.log(
    ` ${'VAV_RESCUE cap=50%'.padEnd(18)} ` +
    `${n(vavRescue).toString().padStart(6)} ` +
    `${'  —  '.padStart(6)} ` +
    `${isNaN(wr(vavRescue)) ? '   n/a' : wr(vavRescue).toFixed(1).padStart(6)+'%'} ` +
    `$${avg(vavRescue).toFixed(0).padStart(9)} ` +
    `$${vavRescue.pnl.toFixed(0).padStart(9)}`
  );
  console.log(` ${'VAV_DISCARD'.padEnd(18)} ${vavDiscard.toString().padStart(6)}   (excluidos — WR esperado ~48%)`);

  console.log(`\n TOTAL M1A ACTIVO (ANCHOR + VAV_RESCUE)\n ${sep}`);
  const totN   = ancN + n(vavRescue);
  const totPnl = anchorAll.pnl + vavRescue.pnl;
  const totTp  = anchorAll.tp + vavRescue.tp;
  const totWr  = totN ? totTp / totN * 100 : NaN;
  console.log(` n=${totN}  WR=${totWr.toFixed(1)}%  TP=${totTp} SL=${anchorAll.sl+vavRescue.sl} open=${anchorAll.open+vavRescue.open}  PnL estimado=$${totPnl.toFixed(0)}`);
  console.log(` Frecuencia media: ${(totN / done / ((TO-FROM)/86400000/30)).toFixed(1)} trades/mes/símbolo`);

  console.log(`\n TOP 10 SÍMBOLOS POR VOLUMEN\n ${sep}`);
  const top = Object.entries(bySym)
    .sort((a, b) => n(b[1]) - n(a[1]))
    .slice(0, 10);
  for (const [s, a] of top) {
    console.log(`  ${s.padEnd(15)} n=${n(a).toString().padStart(4)}  WR=${isNaN(wr(a))?'n/a':wr(a).toFixed(1)+'%'}  PnL=$${a.pnl.toFixed(0)}`);
  }
}

main().catch(console.error);
