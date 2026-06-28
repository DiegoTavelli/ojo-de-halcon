/**
 * tests/cima-entry-quality.ts
 *
 * Análisis de calidad de entrada CIMA — ¿llegamos tarde por precio y/o RSI?
 *
 * Problema: cuando CIMA dispara, el precio y el RSI ya se movieron desde el pico.
 * La pregunta es: ¿a partir de cuánto movimiento la entrada es "tarde" y el WR cae?
 *
 * Variables medidas por señal:
 *   rsi_drop_total: RSI caído desde pico hasta vela de detección (≥5pp siempre)
 *   price_move_pct: precio movido desde pico hasta vela de detección
 *     SHORT: precio bajó X% (positivo = malo, ya cayó)
 *     LONG:  precio subió X% (positivo = malo, ya subió)
 *   candles_to_detect: cuántas velas 15m tardó en caer ≥5pp RSI
 *
 * Matrices producidas:
 *   1. Distribución de rsi_drop_total en buckets con WR
 *   2. Distribución de price_move_pct en buckets con WR
 *   3. Distribución de candles_to_detect con WR (velocidad de señal)
 *   4. Matriz cruzada RSI_drop × price_move → WR (el corazón del análisis)
 *   5. Sweep de threshold: descartar si price_move > X% — impacto en WR y n
 *   6. Sweep de threshold: descartar si rsi_drop > Xpp — impacto en WR y n
 *   7. Mejor gate combinado precio+RSI
 *   8. SHORT vs LONG breakdown de calidad de entrada
 *   9. WR por velocidad (candles_to_detect) — señal lenta vs rápida
 *
 * shape1h: computeShape1h() — función pura del motor
 * Cobertura: scripts/motor/tests/unit/rsi-shape-classifier.test.ts (76 tests)
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';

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
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const MS_1H  = 60 * 60 * 1000;
const CIMA_RSI_DROP_TRIGGER = 5; // pp mínimos para disparar señal CIMA

// ─── Helpers score ────────────────────────────────────────────────────────────

function rsi1hScore(v: number): number { return v<=40?3:v<=45?2:v<=50?1:0; }
function shapeScore(s: ShapeType): number {
  return (s==='W_BOTTOM'||s==='FAILURE_SWING')?1
    :(s==='ASCENDING_VALLEYS'||s==='V_BOTTOM'||s==='DESCENDING_PEAKS')?-1:0;
}
function capRatio(score: number): number { return score>=4?1.0:score>=3?0.70:0; }

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; pnl: number; }
const mk = (): Acc => ({ tp:0, sl:0, open:0, pnl:0 });
const n  = (a: Acc) => a.tp+a.sl+a.open;
const wr = (a: Acc) => n(a)?(a.tp/n(a)*100):NaN;
function add(a: Acc, result: string, margin: number, atr: number) {
  const g = margin*LEVERAGE*atr*0.20;
  if (result==='TP'){a.tp++;a.pnl+=g;}
  else if(result==='SL'){a.sl++;a.pnl-=g;}
  else a.open++;
}

// ─── Estructura de señal cacheada ─────────────────────────────────────────────

interface SigData {
  dir:             'SHORT'|'LONG';
  rsi1hNorm:       number;
  score:           number;
  rsiDropTotal:    number;   // RSI caído desde pico hasta vela de detección (pp)
  priceMoveAbs:    number;   // % precio movido desde pico (siempre ≥0)
  priceMoveSigned: number;   // + = movimiento adverso (SHORT:bajó, LONG:subió)
  candlesToDetect: number;   // velas 15m desde pico hasta disparo
  result:          string;
  atr:             number;
}

const cache: SigData[] = [];

// ─── Recolección con cómputo de calidad de entrada ───────────────────────────

async function collect() {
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
    } catch { process.stdout.write('SKIP\n'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const atrArr = calcAtrRatio(b4h.map(c=>c.c));
    const rsi1hArr = calcWilderRsi(b1h.map(c=>c.c));

    // RSI 15m para detectar exactamente cuándo cae ≥5pp
    const rsi15mArr = calcWilderRsi(b15m.map(c=>c.c));

    const ts1hToIdx  = new Map<number,number>();
    for(let i=0;i<b1h.length;i++) ts1hToIdx.set(b1h[i].ts,i);
    const ts15mToIdx = new Map<number,number>();
    for(let i=0;i<b15m.length;i++) ts15mToIdx.set(b15m[i].ts,i);

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'CIMA');

    let cnt = 0;
    for (const sig of sigs) {
      const rsi1h   = sig.ctx1h.rsi;
      const rsi1hN  = sig.dir==='SHORT' ? rsi1h : 100-rsi1h;

      // shape1h — función pura del motor
      const slotTs = Math.floor(sig.ts/MS_1H)*MS_1H;
      const idx1h  = ts1hToIdx.get(slotTs) ?? -1;
      const shape: ShapeType = idx1h>=20
        ? computeShape1h(rsi1hArr.slice(Math.max(0,idx1h-60),idx1h+1))
        : 'UNDEFINED';

      const sc = rsi1hScore(rsi1hN) + shapeScore(shape);
      if (capRatio(sc) === 0) continue; // descartada por score (sin drop1 en esta versión)

      // Pico: índice en b15m
      const peakIdx = ts15mToIdx.get(sig.ts);
      if (peakIdx === undefined) continue;

      const peakRsi15m   = rsi15mArr[peakIdx];
      const peakPrice    = b15m[peakIdx].c; // precio de cierre del pico

      if (isNaN(peakRsi15m) || !peakPrice) continue;

      // Buscar la vela donde el RSI ya cayó ≥5pp desde el pico
      // (replica la detección real de CIMA en producción)
      let detectIdx      = -1;
      let rsiDropTotal   = 0;
      let candlesToDetect = 0;

      for (let k = peakIdx+1; k < Math.min(peakIdx+50, b15m.length); k++) {
        const rsiNow = rsi15mArr[k];
        if (isNaN(rsiNow)) continue;
        const drop = sig.dir==='SHORT' ? peakRsi15m-rsiNow : rsiNow-peakRsi15m;
        if (drop >= CIMA_RSI_DROP_TRIGGER) {
          detectIdx      = k;
          rsiDropTotal   = drop;
          candlesToDetect = k - peakIdx;
          break;
        }
      }

      if (detectIdx === -1) continue; // señal que no se disparó en 50 velas = skip

      const detectPrice  = b15m[detectIdx].c;
      if (!detectPrice) continue;

      // price_move: qué tanto se movió el precio desde el pico hasta la detección
      // Para SHORT: bajó X% (movimiento adverso — ya cayó antes de entrar)
      // Para LONG:  subió X% (movimiento adverso — ya subió antes de entrar)
      const priceMoveRaw = (detectPrice - peakPrice) / peakPrice * 100;
      // priceMoveSigned: positivo = adverso para la dirección
      const priceMoveSigned = sig.dir==='SHORT' ? -priceMoveRaw : priceMoveRaw;
      const priceMoveAbs    = Math.abs(priceMoveRaw);

      const { result } = simulateTrade(sig, b15m);
      const ts4h = Math.floor(sig.ts/(4*3_600_000));
      const atr  = ts4h<atrArr.length?(atrArr[ts4h]??0.020):0.020;

      cache.push({
        dir: sig.dir as 'SHORT'|'LONG',
        rsi1hNorm: rsi1hN,
        score: sc,
        rsiDropTotal,
        priceMoveAbs,
        priceMoveSigned,
        candlesToDetect,
        result,
        atr,
      });
      cnt++;
    }
    done++;
    process.stdout.write(`${cnt}\n`);
  }
  return done;
}

// ─── Formatters ───────────────────────────────────────────────────────────────

const fmtWr  = (a: Acc) => isNaN(wr(a))?'   n/a':wr(a).toFixed(1).padStart(5)+'%';
const fmtPnl = (v: number) => (v>=0?'+$':'-$')+Math.abs(v).toFixed(0);
function sub(t: string) { console.log(`\n── ${t} ${'─'.repeat(Math.max(0,96-t.length))}`); }
function hdr(t: string) { console.log(`\n${'═'.repeat(100)}\n ${t}\n${'═'.repeat(100)}`); }

function bucket<T extends {result:string;atr:number}>(
  sigs: T[], getMargin: (s:T)=>number
): Acc {
  const a = mk();
  for(const s of sigs) add(a, s.result, getMargin(s), s.atr);
  return a;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function report(done: number) {
  const total = cache.length;
  const CAP   = (s: SigData) => capRatio(s.score)*MAX_CAPITAL;

  hdr(`CIMA ENTRY QUALITY — ${done}/49 sym | ${total.toLocaleString()} señales activas | 2024-06-01 → hoy`);
  console.log(` Variables: rsi_drop_total (pp caída RSI pico→detección) | price_move_pct (% precio)`);
  console.log(` Para SHORT: price_move positivo = precio ya bajó (adverso). Para LONG: al revés.`);

  // ── 1. Distribución RSI drop total ───────────────────────────────────────
  sub('1. RSI DROP TOTAL (pp caídos desde pico hasta detección — siempre ≥5pp)');
  const rsiDrop_buckets = [
    {label:'5-6pp   (mínimo)',    lo:5,  hi:6  },
    {label:'6-7pp',               lo:6,  hi:7  },
    {label:'7-8pp',               lo:7,  hi:8  },
    {label:'8-10pp  (moderado)',  lo:8,  hi:10 },
    {label:'10-13pp (alto)',      lo:10, hi:13 },
    {label:'13-18pp (muy alto)',  lo:13, hi:18 },
    {label:'≥18pp   (extremo)',   lo:18, hi:999},
  ];
  console.log(`  ${'RSI drop'.padEnd(22)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)}`);
  console.log(`  ${'-'.repeat(60)}`);
  for(const b of rsiDrop_buckets){
    const sigs = cache.filter(s=>s.rsiDropTotal>=b.lo&&s.rsiDropTotal<b.hi);
    const acc  = bucket(sigs, CAP);
    const flag = wr(acc)<62?'  ✗ TARDE':wr(acc)>=67?'  ★ FRESCO':'';
    console.log(`  ${b.label.padEnd(22)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/total*100).toFixed(1).padStart(5)}% ${fmtWr(acc).padStart(8)} ${fmtPnl(acc.pnl).padStart(12)}${flag}`);
  }
  const avgRsiDrop = cache.reduce((s,x)=>s+x.rsiDropTotal,0)/total;
  console.log(`  RSI drop promedio: ${avgRsiDrop.toFixed(2)}pp`);

  // ── 2. Distribución price_move ────────────────────────────────────────────
  sub('2. PRECIO MOVIDO (% desde pico hasta detección — adverso para la dirección)');
  const price_buckets = [
    {label:'0.00-0.20%  (mínimo)',  lo:0,    hi:0.20},
    {label:'0.20-0.50%',            lo:0.20, hi:0.50},
    {label:'0.50-1.00%  (normal)',  lo:0.50, hi:1.00},
    {label:'1.00-1.50%',            lo:1.00, hi:1.50},
    {label:'1.50-2.00%  (alto)',    lo:1.50, hi:2.00},
    {label:'2.00-3.00%',            lo:2.00, hi:3.00},
    {label:'≥3.00%      (extremo)', lo:3.00, hi:999 },
  ];
  console.log(`  ${'Price move'.padEnd(24)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'WR SHORT'.padStart(10)} ${'WR LONG'.padStart(9)} ${'PnL'.padStart(12)}`);
  console.log(`  ${'-'.repeat(76)}`);
  for(const b of price_buckets){
    const sigs  = cache.filter(s=>s.priceMoveSigned>=b.lo&&s.priceMoveSigned<b.hi);
    const short = sigs.filter(s=>s.dir==='SHORT');
    const long  = sigs.filter(s=>s.dir==='LONG');
    const acc   = bucket(sigs,  CAP);
    const accS  = bucket(short, CAP);
    const accL  = bucket(long,  CAP);
    const flag  = wr(acc)<62?'  ✗':wr(acc)>=67?'  ★':'';
    console.log(`  ${b.label.padEnd(24)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/total*100).toFixed(1).padStart(5)}% ${fmtWr(acc).padStart(8)} ${fmtWr(accS).padStart(10)} ${fmtWr(accL).padStart(9)} ${fmtPnl(acc.pnl).padStart(12)}${flag}`);
  }
  const avgPrice = cache.reduce((s,x)=>s+x.priceMoveSigned,0)/total;
  console.log(`  Price move adverso promedio: ${avgPrice.toFixed(3)}%`);

  // ── 3. Velocidad: candles_to_detect ──────────────────────────────────────
  sub('3. VELOCIDAD DE SEÑAL (velas 15m desde pico hasta detección)');
  console.log(`  ${'Velas hasta detec'.padEnd(20)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'rsi_drop avg'.padStart(13)} ${'price_move avg'.padStart(15)} ${'PnL'.padStart(12)}`);
  console.log(`  ${'-'.repeat(82)}`);
  for(const cv of [1,2,3,4,5,6,7,8,10,15,20,30]){
    const lo = cv===1?1:cv===2?2:cv===3?3:cv===4?4:cv===5?5:cv===6?6:cv===7?7:cv===8?8:cv===10?9:cv===15?11:cv===20?16:21;
    const hi = cv===1?2:cv===2?3:cv===3?4:cv===4?5:cv===5?6:cv===6?7:cv===7?8:cv===8?10:cv===10?11:cv===15?16:cv===20?21:999;
    const label = lo===hi-1?`${lo} vela${lo>1?'s':''}  `:`${lo}-${hi===999?'∞':hi-1} velas`;
    const sigs = cache.filter(s=>s.candlesToDetect>=lo&&s.candlesToDetect<hi);
    if(!sigs.length) continue;
    const acc     = bucket(sigs, CAP);
    const avgRsi  = sigs.reduce((s,x)=>s+x.rsiDropTotal,0)/sigs.length;
    const avgPrc  = sigs.reduce((s,x)=>s+x.priceMoveSigned,0)/sigs.length;
    const flag    = wr(acc)>=67?'  ★':wr(acc)<62?'  ✗':'';
    console.log(`  ${label.padEnd(20)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/total*100).toFixed(1).padStart(5)}% ${fmtWr(acc).padStart(8)} ${avgRsi.toFixed(1).padStart(13)}pp ${(avgPrc.toFixed(2)+'%').padStart(14)} ${fmtPnl(acc.pnl).padStart(12)}${flag}`);
  }

  // ── 4. Matriz cruzada RSI_drop × price_move ───────────────────────────────
  sub('4. MATRIZ CRUZADA RSI_drop × price_move → WR (el core del análisis)');
  const rBands  = [{lo:5,hi:7,l:'5-7pp'},{lo:7,hi:10,l:'7-10pp'},{lo:10,hi:999,l:'≥10pp'}];
  const pBands  = [{lo:-999,hi:0.3,l:'<0.3%'},{lo:0.3,hi:0.8,l:'0.3-0.8%'},{lo:0.8,hi:1.5,l:'0.8-1.5%'},{lo:1.5,hi:999,l:'≥1.5%'}];
  console.log(`  ${'RSI drop ↓ / Price →'.padEnd(14)} ${pBands.map(p=>p.l.padStart(14)).join(' ')}`);
  console.log(`  ${'-'.repeat(72)}`);
  for(const rb of rBands){
    const row = pBands.map(pb => {
      const sigs = cache.filter(s=>s.rsiDropTotal>=rb.lo&&s.rsiDropTotal<rb.hi&&s.priceMoveSigned>=pb.lo&&s.priceMoveSigned<pb.hi);
      const acc  = bucket(sigs, CAP);
      if(!n(acc)) return '      —/—     ';
      return `${fmtWr(acc)} n=${n(acc).toLocaleString().padStart(5)}`;
    });
    console.log(`  ${rb.l.padEnd(14)} ${row.map(r=>r.padStart(14)).join(' ')}`);
  }
  console.log(`  ★ mejor zona: RSI 5-7pp + price <0.3%`);

  // ── 5. Sweep threshold price_move ────────────────────────────────────────
  sub('5. SWEEP THRESHOLD PRICE_MOVE — descartar si precio movió > X% (adverso)');
  console.log(`  Fijo: sin gate RSI | Varía: máximo price_move aceptado`);
  console.log(`  ${'gate price≤'.padEnd(14)} ${'n entra'.padStart(9)} ${'n descarta'.padStart(11)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)} ${'vs sin gate'.padStart(12)}`);
  console.log(`  ${'-'.repeat(70)}`);
  const baseAcc = bucket(cache, CAP);
  for(const thr of [0.20,0.30,0.50,0.75,1.00,1.50,2.00,3.00,999]){
    const sigs = cache.filter(s=>s.priceMoveSigned<=thr);
    const disc = total - sigs.length;
    const acc  = bucket(sigs, CAP);
    const delta = acc.pnl - baseAcc.pnl;
    const isCur = thr===999;
    const label = isCur?'sin gate':thr+'%';
    console.log(`  ${label.padEnd(14)} ${n(acc).toLocaleString().padStart(9)} ${disc.toLocaleString().padStart(11)} ${fmtWr(acc).padStart(8)} ${fmtPnl(acc.pnl).padStart(12)} ${isCur?'   base  ':fmtPnl(delta).padStart(12)}`);
  }

  // ── 6. Sweep threshold RSI_drop ──────────────────────────────────────────
  sub('6. SWEEP THRESHOLD RSI_DROP — descartar si RSI ya cayó > Xpp al detectar');
  console.log(`  Fijo: sin gate precio | Varía: máximo RSI drop aceptado`);
  console.log(`  ${'gate rsi≤'.padEnd(14)} ${'n entra'.padStart(9)} ${'n descarta'.padStart(11)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)} ${'vs sin gate'.padStart(12)}`);
  console.log(`  ${'-'.repeat(70)}`);
  for(const thr of [5.5,6,7,8,9,10,12,15,999]){
    const sigs = cache.filter(s=>s.rsiDropTotal<=thr);
    const disc = total-sigs.length;
    const acc  = bucket(sigs, CAP);
    const delta = acc.pnl-baseAcc.pnl;
    const isCur = thr===999;
    const label = isCur?'sin gate':thr+'pp';
    console.log(`  ${label.padEnd(14)} ${n(acc).toLocaleString().padStart(9)} ${disc.toLocaleString().padStart(11)} ${fmtWr(acc).padStart(8)} ${fmtPnl(acc.pnl).padStart(12)} ${isCur?'   base  ':fmtPnl(delta).padStart(12)}`);
  }

  // ── 7. Gate combinado precio + RSI ───────────────────────────────────────
  sub('7. GATE COMBINADO price_move + rsi_drop — matriz de impacto');
  const pThrs = [0.5, 0.75, 1.0, 1.5, 999];
  const rThrs = [7, 8, 10, 999];
  console.log(`  ${'RSI gate ↓ / Price →'.padEnd(14)} ${pThrs.map(p=>(p===999?'sin gate':('≤'+p+'%')).padStart(16)).join(' ')}`);
  console.log(`  ${'-'.repeat(90)}`);
  for(const rt of rThrs){
    const row = pThrs.map(pt => {
      const sigs = cache.filter(s=>s.rsiDropTotal<=rt&&s.priceMoveSigned<=pt);
      const acc  = bucket(sigs, CAP);
      if(!n(acc)) return '        —        ';
      const delta = acc.pnl - baseAcc.pnl;
      return `${fmtWr(acc)} ${fmtPnl(delta).padStart(8)}`;
    });
    const rLabel = rt===999?'sin gate RSI':('RSI≤'+rt+'pp');
    console.log(`  ${rLabel.padEnd(14)} ${row.map(r=>r.padStart(16)).join(' ')}`);
  }

  // ── 8. SHORT vs LONG breakdown ────────────────────────────────────────────
  sub('8. SHORT vs LONG — distribución de calidad de entrada');
  for(const dir of ['SHORT','LONG'] as const){
    const sigs = cache.filter(s=>s.dir===dir);
    const acc  = bucket(sigs, CAP);
    const avgRsi = sigs.reduce((s,x)=>s+x.rsiDropTotal,0)/sigs.length;
    const avgPrc = sigs.reduce((s,x)=>s+x.priceMoveSigned,0)/sigs.length;
    const avgCtd = sigs.reduce((s,x)=>s+x.candlesToDetect,0)/sigs.length;
    console.log(`  ${dir.padEnd(6)} n=${n(acc).toLocaleString().padStart(6)}  WR=${fmtWr(acc)}  PnL=${fmtPnl(acc.pnl).padStart(12)}  rsi_drop_avg=${avgRsi.toFixed(2)}pp  price_move_avg=${avgPrc.toFixed(3)}%  velas_avg=${avgCtd.toFixed(1)}`);
    // Sub-buckets por price_move
    for(const pb of [{lo:-999,hi:0.5,l:'price<0.5%'},{lo:0.5,hi:1.5,l:'0.5-1.5%'},{lo:1.5,hi:999,l:'≥1.5%'}]){
      const sub2 = sigs.filter(s=>s.priceMoveSigned>=pb.lo&&s.priceMoveSigned<pb.hi);
      const a2   = bucket(sub2, CAP);
      console.log(`    ${pb.l.padEnd(14)} n=${n(a2).toLocaleString().padStart(6)}  WR=${fmtWr(a2)}  PnL=${fmtPnl(a2.pnl).padStart(12)}`);
    }
  }

  // ── 9. Best zone: señales en zona óptima ─────────────────────────────────
  sub('9. ZONA ÓPTIMA — señales con entrada fresca (rsi_drop≤7pp + price≤0.5%)');
  const optimal  = cache.filter(s=>s.rsiDropTotal<=7&&s.priceMoveSigned<=0.5);
  const late     = cache.filter(s=>s.rsiDropTotal>7||s.priceMoveSigned>0.5);
  const accOpt   = bucket(optimal, CAP);
  const accLate  = bucket(late,    CAP);
  const accAll   = bucket(cache,   CAP);
  console.log(`  ZONA ÓPTIMA  (rsi≤7pp + price≤0.5%): n=${n(accOpt).toLocaleString().padStart(7)}  WR=${fmtWr(accOpt)}  PnL=${fmtPnl(accOpt.pnl).padStart(12)}  (${(n(accOpt)/total*100).toFixed(1)}% del total)`);
  console.log(`  LLEGAMOS TARDE (fuera de zona):        n=${n(accLate).toLocaleString().padStart(7)}  WR=${fmtWr(accLate)}  PnL=${fmtPnl(accLate.pnl).padStart(12)}  (${(n(accLate)/total*100).toFixed(1)}% del total)`);
  console.log(`  SIN FILTRO (todo):                     n=${n(accAll).toLocaleString().padStart(7)}  WR=${fmtWr(accAll)}  PnL=${fmtPnl(accAll.pnl).padStart(12)}`);

  // ── Conclusión ────────────────────────────────────────────────────────────
  hdr('CONCLUSIÓN');
  const pSweepBest = [0.20,0.30,0.50,0.75,1.00,1.50,2.00].map(thr=>{
    const sigs = cache.filter(s=>s.priceMoveSigned<=thr);
    return { thr, pnl: bucket(sigs,CAP).pnl, wr: wr(bucket(sigs,CAP)), n: sigs.length };
  });
  const bestP = pSweepBest.reduce((a,b)=>b.pnl>a.pnl?b:a);
  console.log(` Mejor gate precio solo: ≤${bestP.thr}% → WR=${bestP.wr.toFixed(1)}%  n=${bestP.n.toLocaleString()}  PnL=${fmtPnl(bestP.pnl)}`);
  console.log(` Sin ningún gate:        WR=${fmtWr(accAll).trim()}  n=${n(accAll).toLocaleString()}  PnL=${fmtPnl(accAll.pnl)}`);
  console.log(` Delta WR mejor gate vs sin gate: ${(bestP.wr-wr(accAll)).toFixed(1)}pp`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Cargando señales CIMA con análisis de calidad de entrada (precio + RSI)...\n');
  const done = await collect();
  report(done);
}

main().catch(console.error);
