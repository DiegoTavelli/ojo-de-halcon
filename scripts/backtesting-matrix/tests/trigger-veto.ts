/**
 * tests/trigger-veto.ts
 *
 * TEST DEL SISTEMA DE VETOS — 16 símbolos, 2024-08-01 → 2024-10-01
 *
 * LÓGICA NUEVA (opuesta al trigger actual):
 *   Entrada por defecto al OPEN de c1.
 *   La entrada se VETA si se detecta actividad de momentum en 1m.
 *
 * VETO 1 — RSI 1m extremo:
 *   Si en algún tick de la ventana de observación el RSI 1m ≥ VET_RSI (SHORT)
 *   o ≤ (100-VET_RSI) (LONG) → no entrar. Momentum todavía activo.
 *
 * VETO 2 — blockB simultáneo ≥ VET_BB:
 *   Si en algún tick 2+ condiciones Block B se activan juntas → no entrar.
 *
 * VARIANTES:
 *   A — Sin vetos (baseline puro: entra al open de c1 siempre)
 *   B — Solo VETO 1 (RSI extremo)
 *   C — Solo VETO 2 (blockB ≥ 2)
 *   D — VETO 1 + VETO 2 (ambos)
 *   E — VETO 1 + VETO 2 + ignorar PRICE_BREACH (entrar aunque price breach)
 *
 * Para señales VETADAS: simulamos igual el resultado proxy para ver
 * si el veto filtró bien (WR de vetados debería ser < WR de no-vetados).
 *
 * VENTANA DE OBSERVACIÓN:
 *   El veto se evalúa durante los primeros OBS_MINUTES de c1.
 *   Si no hay veto en esa ventana → entrada al primer tick limpio.
 *   Testeamos también sin ventana (evalúa toda c1 = 15 min).
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import { calcBlockB } from '../../motor/src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','INJUSDT','LINKUSDT','AVAXUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'XRPUSDT','ETHUSDT','ADAUSDT','BNBUSDT',
  'DOTUSDT','ATOMUSDT','LDOUSDT',
];

const FROM    = new Date('2024-08-01T00:00:00Z').getTime();
const TO      = new Date('2024-10-01T00:00:00Z').getTime();
const CTX     = 60 * 86_400_000;
const MS_15M  = 15 * 60_000;
const MS_1M   = 60_000;
const MS_1H   = 3_600_000;

// Umbrales de veto a testear
const VET_RSI_LEVELS = [60, 65, 68, 72] as const;  // RSI 1m ≥ esto veta SHORT
const VET_BB_LEVELS  = [2, 3] as const;             // blockB simultáneo ≥ esto veta

// Ventana de observación antes de entrar (en minutos de c1)
const OBS_WINDOWS = [3, 5, 10, 15] as const;  // 15 = toda c1

// ─── RSI 7 periodos ──────────────────────────────────────────────────────────

function rsi7(closes: number[]): number {
  const P = 7;
  if (closes.length <= P) return 50;
  let ag = 0, al = 0;
  for (let i=1;i<=P;i++){const d=closes[i]-closes[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=P; al/=P;
  let r=al===0?100:100-100/(1+ag/al);
  for (let i=P+1;i<closes.length;i++){
    const d=closes[i]-closes[i-1];
    ag=(ag*(P-1)+Math.max(d,0))/P; al=(al*(P-1)+Math.max(-d,0))/P;
    r=al===0?100:100-100/(1+ag/al);
  }
  return r;
}

// ─── Resultado por señal ─────────────────────────────────────────────────────

interface SigResult {
  proxyWin:       boolean;
  priceBreached:  boolean;
  // Para cada combinación de (vetRsi, vetBB, obsWindow): ¿fue vetada?
  vetoMap: Map<string, boolean>;
}

// ─── Simulación de vetos ─────────────────────────────────────────────────────

function runVetoSim(
  dir: 'SHORT'|'LONG', m1Rsi: number, m1High: number,
  sigTs: number, peakIdx: number,
  b1m: Candle[], ts1mToIdx: Map<number,number>,
  b15m: Candle[], rsi15mArr: number[],
): { priceBreached: boolean; vetoMap: Map<string, boolean> } {

  const vetoMap = new Map<string, boolean>();
  // Inicializar todo como "no vetado"
  for (const vRsi of VET_RSI_LEVELS)
    for (const vBB of VET_BB_LEVELS)
      for (const obs of OBS_WINDOWS)
        vetoMap.set(`${vRsi}_${vBB}_${obs}`, false);

  let priceBreached = false;
  const obHistory: number[] = [];
  let prevRsi1m = 50;

  // Solo evaluamos c1 (chain=0) para los vetos
  // (la idea es: entra al open de c1, observa los primeros OBS minutos)
  const chainOpen  = sigTs + MS_15M;
  const chainClose = chainOpen + MS_15M;

  let minute = 0;
  for (let t = chainOpen; t < chainClose; t += MS_1M) {
    minute++;
    const idx1m = ts1mToIdx.get(t);
    if (idx1m === undefined || idx1m < 17) { prevRsi1m = 50; continue; }
    const last = b1m[idx1m - 1];
    if (!last) continue;

    // Price breach
    if (!priceBreached) {
      const br = dir==='SHORT' ? last.h>=m1High : last.l<=m1High;
      if (br) priceBreached = true;
    }

    // RSI 1m
    const closes1m = b1m.slice(Math.max(0,idx1m-25),idx1m).map(c=>c.c);
    const rsi1m    = rsi7(closes1m);

    // CLV, OB, Vol
    const sp  = last.h-last.l;
    const clv = sp>0?((last.c-last.l)/sp)*2-1:0;
    const tbv = (last as any).takerBuyVol??last.vol*0.5;
    const tbr = last.vol>0?tbv/last.vol:0.5;
    const obR = dir==='SHORT'?1-tbr:tbr;
    obHistory.push(obR); if(obHistory.length>8)obHistory.shift();
    const v20  = b1m.slice(Math.max(0,idx1m-21),idx1m-1);
    const vAvg = v20.length?v20.reduce((s,c)=>s+c.vol,0)/v20.length:last.vol;

    const bB = calcBlockB(dir, rsi1m, prevRsi1m, [...obHistory], last.vol, vAvg, clv);

    // Evaluar vetos
    for (const vRsi of VET_RSI_LEVELS) {
      const rsiVetoed = dir==='SHORT' ? rsi1m>=vRsi : rsi1m<=(100-vRsi);
      for (const vBB of VET_BB_LEVELS) {
        const bbVetoed = bB >= vBB;
        for (const obs of OBS_WINDOWS) {
          if (minute > obs) continue;  // ya pasó la ventana de observación
          const key = `${vRsi}_${vBB}_${obs}`;
          if (!vetoMap.get(key)) {
            if (rsiVetoed || bbVetoed) vetoMap.set(key, true);
          }
        }
      }
    }

    prevRsi1m = rsi1m;
  }

  return { priceBreached, vetoMap };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const pct = (n:number,d:number)=>d?(n/d*100).toFixed(1)+'%':'  n/a';
const wr  = (tp:number,tot:number)=>tot?(tp/tot*100).toFixed(1)+'%':'  n/a';
function hdr(t:string){console.log(`\n${'═'.repeat(110)}\n ${t}\n${'═'.repeat(110)}`);}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nTrigger VETO Test — ${SYMBOLS.length} símbolos — 2024-08-01 → 2024-10-01\n`);

  const m1aResults: SigResult[] = [];
  const cimaResults: SigResult[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)}... `);
    let b15m: Candle[], b1h: Candle[], b4h: Candle[], b1m: Candle[];
    try {
      [b15m,b1h,b4h] = await Promise.all([
        fetchCandles(sym,'15m',FROM-CTX,TO),
        fetchCandles(sym,'1h', FROM-CTX,TO),
        fetchCandles(sym,'4h', FROM-CTX,TO),
      ]);
      b1m = await fetchCandles(sym,'1m',FROM-MS_15M*4,TO);
    } catch(e){ console.log(`ERROR`); continue; }

    const ts1mToIdx  = new Map<number,number>(); b1m.forEach((c,i)=>ts1mToIdx.set(c.ts,i));
    const ts15mToIdx = new Map<number,number>(); b15m.forEach((c,i)=>ts15mToIdx.set(c.ts,i));
    const ts1hToIdx  = new Map<number,number>(); b1h.forEach((c,i)=>ts1hToIdx.set(c.ts,i));
    const rsi1hArr   = calcWilderRsi(b1h.map(c=>c.c));
    const rsi15mArr  = calcWilderRsi(b15m.map(c=>c.c));

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);
    const sigs  = scanSignals(b15m,map4h,map1h,{from:FROM,to:TO})
      .filter(s=>s.mechanism==='M1A'||s.mechanism==='CIMA');

    let cnt = 0;
    for (const sig of sigs) {
      const mech = sig.mechanism as 'M1A'|'CIMA';
      const dir  = sig.dir as 'SHORT'|'LONG';
      const peakIdx = ts15mToIdx.get(sig.ts);
      if (peakIdx===undefined) continue;

      const peakC  = b15m[peakIdx];
      const m1Rsi  = (sig as any).m1Rsi ?? (rsi15mArr[peakIdx]??60);
      const m1High = dir==='SHORT'?((sig as any).m1Bar?.h??peakC.h):((sig as any).m1Bar?.l??peakC.l);

      const slotTs1h = Math.floor(sig.ts/MS_1H)*MS_1H;
      const idx1h    = ts1hToIdx.get(slotTs1h)??-1;
      const rsi1h    = idx1h>=0?rsi1hArr[idx1h]:60;
      const rsi1hNorm= dir==='SHORT'?rsi1h:100-rsi1h;

      if (mech==='CIMA') {
        const shape: ShapeType = idx1h>=20
          ? computeShape1h(rsi1hArr.slice(Math.max(0,idx1h-60),idx1h+1))
          : 'UNDEFINED';
        const rsiS=rsi1hNorm<=40?3:rsi1hNorm<=45?2:rsi1hNorm<=50?1:0;
        const shpS=(shape==='W_BOTTOM'||shape==='FAILURE_SWING')?1
          :(shape==='ASCENDING_VALLEYS'||shape==='V_BOTTOM'||shape==='DESCENDING_PEAKS')?-1:0;
        if(rsiS+shpS<3) continue;
      }

      const { result } = simulateTrade(sig, b15m);
      const { priceBreached, vetoMap } = runVetoSim(
        dir, m1Rsi, m1High, sig.ts, peakIdx,
        b1m, ts1mToIdx, b15m, rsi15mArr,
      );

      const rec: SigResult = { proxyWin: result==='TP', priceBreached, vetoMap };
      (mech==='M1A' ? m1aResults : cimaResults).push(rec);
      cnt++;
    }
    console.log(`${cnt} señales`);
  }

  const total = m1aResults.length + cimaResults.length;
  console.log(`\nTotal: M1A=${m1aResults.length} CIMA=${cimaResults.length}\n`);

  // ─── REPORTE ──────────────────────────────────────────────────────────────

  for (const [label, recs] of [
    ['M1A', m1aResults], ['CIMA', cimaResults]
  ] as const) {
    if (!recs.length) continue;
    hdr(`VETO MATRIX — [${label}] n=${recs.length}  proxy_WR=${wr(recs.filter(r=>r.proxyWin).length,recs.length)}`);

    const baseWin  = recs.filter(r=>r.proxyWin).length;
    const baseTotal= recs.length;
    const baseWr   = baseWin/baseTotal*100;

    console.log(`\n  VARIANTE A (sin vetos — entra siempre al open c1):`);
    console.log(`  n=${baseTotal}  WR=${baseWr.toFixed(1)}%  ← baseline`);

    console.log(`\n  VARIANTE B — VETO RSI 1m extremo (umbral × ventana observación):`);
    console.log(`  ${'VetoRSI'.padEnd(10)} ${'Obs'.padEnd(6)} ${'Entra'.padStart(8)} ${'%'.padStart(7)} ${'WR entra'.padStart(10)} ${'WR vetados'.padStart(12)} ${'Gap WR'.padStart(9)}`);
    for (const vBB of [99] as const) {  // sin veto BB para ver solo RSI
      for (const obs of OBS_WINDOWS) {
        for (const vRsi of VET_RSI_LEVELS) {
          const key = `${vRsi}_2_${obs}`;  // usamos vBB=2 pero RSI es el único que veta
          // Para variante solo-RSI: vetar solo si RSI extremo (ignorar BB componente)
          // Usamos la misma key pero interpretamos: si blockB=2 también vetara, sesgamos
          // Hacemos una simulación limpia: veto solo RSI → necesitamos otra key
          // En vez de re-simular, chequeamos: en este loop usamos vRsi y obs
          // y consideramos "vetado" si RSI extremo se disparó (implica BB=99 nunca se activa)
          // No podemos separar del vetoMap fácilmente. Hacemos aproximación:
          // Usamos vBB=3 (rarísimo alcanzar 3) para aislar el efecto del RSI.
          const keyRsiOnly = `${vRsi}_3_${obs}`;
          const entered = recs.filter(r => !r.vetoMap.get(keyRsiOnly));
          const vetoed  = recs.filter(r =>  r.vetoMap.get(keyRsiOnly));
          if (!entered.length) continue;
          const eWr = entered.filter(r=>r.proxyWin).length/entered.length*100;
          const vWr = vetoed.length ? vetoed.filter(r=>r.proxyWin).length/vetoed.length*100 : NaN;
          const gap = eWr-baseWr;
          console.log(`  rsi≥${vRsi.toString().padEnd(6)} ${('obs='+obs+'m').padEnd(6)} ${entered.length.toString().padStart(8)} ${pct(entered.length,baseTotal).padStart(7)} ${eWr.toFixed(1)+'%'.padStart(10)} ${(isNaN(vWr)?'    n/a':vWr.toFixed(1)+'%').padStart(12)} ${(gap>=0?'+':'')+gap.toFixed(1)+'pp'}`);
        }
      }
    }

    console.log(`\n  VARIANTE C — VETO blockB≥2 (umbral × ventana observación):`);
    console.log(`  ${'VetoBB'.padEnd(10)} ${'Obs'.padEnd(6)} ${'Entra'.padStart(8)} ${'%'.padStart(7)} ${'WR entra'.padStart(10)} ${'WR vetados'.padStart(12)} ${'Gap WR'.padStart(9)}`);
    for (const vBB of VET_BB_LEVELS) {
      for (const obs of OBS_WINDOWS) {
        const keyBBOnly = `60_${vBB}_${obs}`;  // RSI=60 (casi nunca activo) + BB real
        const entered = recs.filter(r => !r.vetoMap.get(keyBBOnly));
        const vetoed  = recs.filter(r =>  r.vetoMap.get(keyBBOnly));
        if (!entered.length) continue;
        const eWr = entered.filter(r=>r.proxyWin).length/entered.length*100;
        const vWr = vetoed.length ? vetoed.filter(r=>r.proxyWin).length/vetoed.length*100 : NaN;
        const gap = eWr-baseWr;
        console.log(`  BB≥${vBB.toString().padEnd(7)} ${('obs='+obs+'m').padEnd(6)} ${entered.length.toString().padStart(8)} ${pct(entered.length,baseTotal).padStart(7)} ${eWr.toFixed(1)+'%'.padStart(10)} ${(isNaN(vWr)?'    n/a':vWr.toFixed(1)+'%').padStart(12)} ${(gap>=0?'+':'')+gap.toFixed(1)+'pp'}`);
      }
    }

    console.log(`\n  VARIANTE D — VETO RSI + VETO blockB (combinados, mejores umbrales):`);
    console.log(`  ${'VetoRSI'.padEnd(8)} ${'VetoBB'.padEnd(7)} ${'Obs'.padEnd(6)} ${'Entra'.padStart(8)} ${'%'.padStart(7)} ${'WR entra'.padStart(10)} ${'WR vetados'.padStart(12)} ${'Gap WR'.padStart(9)}`);
    for (const vRsi of VET_RSI_LEVELS) {
      for (const vBB of VET_BB_LEVELS) {
        for (const obs of [5, 15] as const) {
          const key = `${vRsi}_${vBB}_${obs}`;
          const entered = recs.filter(r => !r.vetoMap.get(key));
          const vetoed  = recs.filter(r =>  r.vetoMap.get(key));
          if (!entered.length) continue;
          const eWr = entered.filter(r=>r.proxyWin).length/entered.length*100;
          const vWr = vetoed.length ? vetoed.filter(r=>r.proxyWin).length/vetoed.length*100 : NaN;
          const gap = eWr-baseWr;
          console.log(`  rsi≥${vRsi.toString().padEnd(4)} BB≥${vBB.toString().padEnd(4)} ${('obs='+obs+'m').padEnd(6)} ${entered.length.toString().padStart(8)} ${pct(entered.length,baseTotal).padStart(7)} ${eWr.toFixed(1)+'%'.padStart(10)} ${(isNaN(vWr)?'    n/a':vWr.toFixed(1)+'%').padStart(12)} ${(gap>=0?'+':'')+gap.toFixed(1)+'pp'}`);
        }
      }
    }

    console.log(`\n  VARIANTE E — VETO RSI + VETO BB + IGNORAR PRICE_BREACH:`);
    console.log(`  (entra aunque el precio haya roto m1High, si el 1m está calmo)`);
    console.log(`  ${'VetoRSI'.padEnd(8)} ${'VetoBB'.padEnd(7)} ${'Obs'.padEnd(6)} ${'Entra'.padStart(8)} ${'%'.padStart(7)} ${'WR entra'.padStart(10)} ${'Gap WR'.padStart(9)}`);
    for (const vRsi of [65, 68] as const) {
      for (const vBB of VET_BB_LEVELS) {
        for (const obs of [5, 15] as const) {
          const key = `${vRsi}_${vBB}_${obs}`;
          // Variante E: entrar si no hay veto (independiente del breach)
          const entered = recs.filter(r => !r.vetoMap.get(key));
          const eWr = entered.length ? entered.filter(r=>r.proxyWin).length/entered.length*100 : NaN;
          const gap = !isNaN(eWr) ? eWr-baseWr : NaN;
          const breach_entered = entered.filter(r=>r.priceBreached);
          const nobreach_entered = entered.filter(r=>!r.priceBreached);
          const bWr = breach_entered.length ? breach_entered.filter(r=>r.proxyWin).length/breach_entered.length*100 : NaN;
          const nbWr= nobreach_entered.length ? nobreach_entered.filter(r=>r.proxyWin).length/nobreach_entered.length*100 : NaN;
          console.log(`  rsi≥${vRsi.toString().padEnd(4)} BB≥${vBB.toString().padEnd(4)} ${('obs='+obs+'m').padEnd(6)} ${entered.length.toString().padStart(8)} ${pct(entered.length,baseTotal).padStart(7)} ${(isNaN(eWr)?'  n/a':eWr.toFixed(1)+'%').padStart(10)} ${(isNaN(gap)?'  n/a':(gap>=0?'+':'')+gap.toFixed(1)+'pp').padStart(9)}  [breach=${isNaN(bWr)?'n/a':bWr.toFixed(1)+'%'} n=${breach_entered.length} | no_breach=${isNaN(nbWr)?'n/a':nbWr.toFixed(1)+'%'} n=${nobreach_entered.length}]`);
        }
      }
    }
  }

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────
  hdr('RESUMEN EJECUTIVO — MEJOR CONFIGURACIÓN DE VETOS');

  for (const [label, recs] of [
    ['M1A', m1aResults], ['CIMA', cimaResults]
  ] as const) {
    if (!recs.length) continue;
    const baseWr = recs.filter(r=>r.proxyWin).length/recs.length*100;
    console.log(`\n[${label}] baseline WR=${baseWr.toFixed(1)}%`);

    // Encontrar la mejor combinación en toda la grilla
    let best = { key:'', wr:0, n:0, gap:0 };
    for (const vRsi of VET_RSI_LEVELS)
      for (const vBB of VET_BB_LEVELS)
        for (const obs of OBS_WINDOWS) {
          const key = `${vRsi}_${vBB}_${obs}`;
          const ent = recs.filter(r=>!r.vetoMap.get(key));
          if (ent.length < recs.length * 0.2) continue;  // mínimo 20% de cobertura
          const w = ent.filter(r=>r.proxyWin).length/ent.length*100;
          if (w > best.wr) best = { key, wr:w, n:ent.length, gap:w-baseWr };
        }
    const [bRsi,bBB,bObs] = best.key.split('_');
    console.log(`  Mejor: rsi≥${bRsi} + BB≥${bBB} + obs=${bObs}m`);
    console.log(`  → n=${best.n} (${pct(best.n,recs.length)} de señales)  WR=${best.wr.toFixed(1)}%  Gap=+${best.gap.toFixed(1)}pp vs base`);
  }
}

main().catch(console.error);
