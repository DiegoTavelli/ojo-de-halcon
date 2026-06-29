/**
 * tests/trigger-1m-proxy.ts
 *
 * Análisis proxy del Trigger 1m usando velas 15m post-señal.
 *
 * CONTEXTO:
 * El trigger 1m no puede simularse directamente en el framework de backtesting
 * (no tenemos velas 1m). Sin embargo, las velas 15m que siguen a la señal
 * representan la VENTANA MÁXIMA de oportunidad que tiene el trigger para disparar.
 *
 * Si la primera vela 15m post-señal va en contra → el trigger 1m encontró un
 * mercado adverso y probablemente entró tarde o no entró bien.
 * Si las primeras 2-3 velas 15m van a favor → el trigger tuvo espacio limpio.
 *
 * VARIABLES PROXY por señal:
 *   c1_dir          : primera vela 15m post-señal a favor (1) o en contra (-1) del trade
 *   c1_range_pct    : rango high-low de c1 / precio — tight (<1%) = más opciones 1m
 *   c1_rsi_delta    : RSI change en c1 (SHORT: negativo = continúa caída = bueno)
 *   first_fav_candle: en qué vela (1/2/3/nunca) aparece primer cierre favorable
 *   rsi_cont_bars   : velas consecutivas con RSI continuando en dirección post-señal
 *   candles_to_end  : velas 15m hasta que el trade llega a TP/SL (proxy velocidad)
 *   c1_body_pct     : tamaño del body c1 / total range (body grande = dirección clara)
 *
 * Separado por mecanismo (M1A vs CIMA) porque el comportamiento post-señal difiere:
 *   M1A : pico RSI extremo, caída brusca → c1 probablemente grande
 *   CIMA: pico RSI moderado, caída gradual → c1 probablemente más controlada
 *
 * Matrices producidas:
 *   1. Distribución c1_dir × resultado (TP/SL) — por mecanismo
 *   2. WR por c1_range_pct (tight range = trigger 1m más opciones)
 *   3. WR por rsi_cont_bars (momentum post-señal)
 *   4. WR por first_fav_candle (latencia del primer cierre favorable)
 *   5. Matriz cruzada c1_dir × rsi_cont_bars → WR
 *   6. WR por candles_to_end (velocidad de resolución del trade)
 *   7. Gate hipotético: si c1 va en contra → ¿saltamos la entrada?
 *   8. Diferencias M1A vs CIMA en cada variable
 *   9. SHORT vs LONG breakdown de calidad de c1
 *  10. Resumen: mejoras candidatas para el trigger 1m real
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
const WINDOW = 5; // velas 15m a analizar post-señal

// ─── Score helpers ────────────────────────────────────────────────────────────

function rsi1hScore(v: number): number { return v<=40?3:v<=45?2:v<=50?1:0; }
function shapeScore(s: ShapeType): number {
  return (s==='W_BOTTOM'||s==='FAILURE_SWING')?1
    :(s==='ASCENDING_VALLEYS'||s==='V_BOTTOM'||s==='DESCENDING_PEAKS')?-1:0;
}
function capRatio(mech: string, score: number): number {
  if (mech === 'M1A') {
    // Producción actual: T1=1.0 T2=0.85 T3=0.80 T4=0.75
    return score >= 4 ? 1.0 : score >= 3 ? 0.80 : score >= 2 ? 0.75 : 0.70;
  }
  return score >= 4 ? 1.0 : score >= 3 ? 0.70 : 0;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp:number; sl:number; open:number; pnl:number; }
const mk  = (): Acc => ({tp:0,sl:0,open:0,pnl:0});
const n   = (a:Acc) => a.tp+a.sl+a.open;
const wr  = (a:Acc) => n(a)?(a.tp/n(a)*100):NaN;
const fwr = (a:Acc) => isNaN(wr(a))?'   n/a':wr(a).toFixed(1).padStart(5)+'%';
const fpnl= (v:number) => (v>=0?'+$':'-$')+Math.abs(v).toFixed(0);
function add(a:Acc, result:string, margin:number, atr:number) {
  const g=margin*LEVERAGE*atr*0.20;
  if(result==='TP'){a.tp++;a.pnl+=g;}
  else if(result==='SL'){a.sl++;a.pnl-=g;}
  else a.open++;
}

// ─── Estructura cacheada ──────────────────────────────────────────────────────

interface SigData {
  mech:            'M1A'|'CIMA';
  dir:             'SHORT'|'LONG';
  score:           number;
  c1Dir:           1|-1|0;     // primera vela: 1=favorable, -1=adversa, 0=doji
  c1RangePct:      number;     // range c1 / precio (%)
  c1RsiDelta:      number;     // RSI change en c1 (negativo SHORT=bueno, positivo LONG=bueno)
  c1RsiContinues:  boolean;    // ¿RSI c1 va en dirección esperada?
  c1BodyPct:       number;     // |open-close| / (high-low) de c1
  firstFavCandle:  number;     // 1,2,3... o 99 si no hay en 5 velas
  rsiContBars:     number;     // barras consecutivas RSI en dirección desde señal
  candlesToEnd:    number;     // velas hasta TP/SL (99 si open)
  result:          string;
  atr:             number;
}

const cache: SigData[] = [];

// ─── Recolección ──────────────────────────────────────────────────────────────

async function collect() {
  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    let b15m: Candle[], b1h: Candle[], b4h: Candle[];
    try {
      [b15m,b1h,b4h] = await Promise.all([
        fetchCandles(sym,'15m',FROM-CTX,TO),
        fetchCandles(sym,'1h', FROM-CTX,TO),
        fetchCandles(sym,'4h', FROM-CTX,TO),
      ]);
    } catch { process.stdout.write('SKIP\n'); continue; }

    const map4h    = build4hContextMap(b4h);
    const map1h    = build1hContextMap(b1h);
    const atrArr   = calcAtrRatio(b4h.map(c=>c.c));
    const rsi15m   = calcWilderRsi(b15m.map(c=>c.c));
    const rsi1hArr = calcWilderRsi(b1h.map(c=>c.c));

    const ts1hToIdx  = new Map<number,number>();
    for(let i=0;i<b1h.length;i++) ts1hToIdx.set(b1h[i].ts,i);
    const ts15mToIdx = new Map<number,number>();
    for(let i=0;i<b15m.length;i++) ts15mToIdx.set(b15m[i].ts,i);

    const sigs = scanSignals(b15m,map4h,map1h,{from:FROM,to:TO})
      .filter(s => s.mechanism==='M1A' || s.mechanism==='CIMA');

    let cnt = 0;
    for (const sig of sigs) {
      const mech = sig.mechanism as 'M1A'|'CIMA';
      const rsi1h  = sig.ctx1h.rsi;
      const rsi1hN = sig.dir==='SHORT' ? rsi1h : 100-rsi1h;

      // Score (simplified por mecanismo)
      let score = 0;
      if (mech === 'CIMA') {
        const slotTs = Math.floor(sig.ts/MS_1H)*MS_1H;
        const idx1h  = ts1hToIdx.get(slotTs)??-1;
        const shape: ShapeType = idx1h>=20
          ? computeShape1h(rsi1hArr.slice(Math.max(0,idx1h-60),idx1h+1))
          : 'UNDEFINED';
        score = rsi1hScore(rsi1hN) + shapeScore(shape);
        if (score < 3) continue; // descartada por score CIMA
      } else {
        // M1A: usar tier como proxy score (T1=4, T2=3, T3=2, T4=1)
        score = rsi1hN<=45?4:rsi1hN<=50?3:rsi1hN<=55?2:1;
        if (!sig.anchorFired && rsi1hN>40) continue; // VAV_DISCARD
      }

      const peakIdx = ts15mToIdx.get(sig.ts);
      if (peakIdx===undefined || peakIdx+WINDOW>=b15m.length) continue;

      // ── Variables proxy post-señal ─────────────────────────────────────
      const c1 = b15m[peakIdx+1];
      if (!c1) continue;

      // c1_dir: cierre favorable?
      const c1Favorable = sig.dir==='SHORT' ? c1.c < c1.o : c1.c > c1.o;
      const c1Doji      = Math.abs(c1.c-c1.o) < (c1.h-c1.l)*0.1;
      const c1Dir: 1|-1|0 = c1Doji ? 0 : c1Favorable ? 1 : -1;

      // c1_range_pct
      const c1RangePct = c1.h>c1.l ? (c1.h-c1.l)/c1.o*100 : 0;

      // c1_rsi_delta: RSI change en c1
      const rsiPeak = rsi15m[peakIdx];
      const rsiC1   = rsi15m[peakIdx+1];
      const c1RsiDelta = isNaN(rsiPeak)||isNaN(rsiC1) ? 0
        : sig.dir==='SHORT' ? rsiPeak-rsiC1 : rsiC1-rsiPeak; // positivo = a favor

      // c1_rsi_continues: ¿RSI sigue en dirección?
      const c1RsiContinues = c1RsiDelta > 0;

      // c1_body_pct
      const c1Body = Math.abs(c1.c-c1.o);
      const c1Range = c1.h-c1.l;
      const c1BodyPct = c1Range>0 ? c1Body/c1Range : 0;

      // first_fav_candle: primera vela con cierre favorable
      let firstFavCandle = 99;
      for(let k=1;k<=WINDOW;k++){
        const ck = b15m[peakIdx+k];
        if(!ck) break;
        const fav = sig.dir==='SHORT' ? ck.c < ck.o : ck.c > ck.o;
        if(fav){ firstFavCandle=k; break; }
      }

      // rsi_cont_bars: barras consecutivas RSI en dirección desde c1
      let rsiContBars = 0;
      for(let k=1;k<=WINDOW;k++){
        const rsiPrev = rsi15m[peakIdx+k-1];
        const rsiCurr = rsi15m[peakIdx+k];
        if(isNaN(rsiPrev)||isNaN(rsiCurr)) break;
        const cont = sig.dir==='SHORT' ? rsiCurr<rsiPrev : rsiCurr>rsiPrev;
        if(cont) rsiContBars++;
        else break;
      }

      // Simular trade
      const { result } = simulateTrade(sig, b15m);

      // candles_to_end: buscar cuántas velas 15m tarda el trade en llegar a TP o SL
      // Proxy: encontrar primera vela que "tocaría" TP o SL según ATR
      const ts4h = Math.floor(sig.ts/(4*3_600_000));
      const atr  = ts4h<atrArr.length?(atrArr[ts4h]??0.020):0.020;
      const entryPrice = b15m[peakIdx+1]?.o ?? b15m[peakIdx].c;
      const slDist  = entryPrice * atr * 0.20;
      const tpPrice = sig.dir==='SHORT' ? entryPrice-slDist : entryPrice+slDist;
      const slPrice = sig.dir==='SHORT' ? entryPrice+slDist : entryPrice-slDist;
      let candlesToEnd = 99;
      for(let k=2;k<=60;k++){
        const ck=b15m[peakIdx+k];
        if(!ck) break;
        const hitTp = sig.dir==='SHORT' ? ck.l<=tpPrice : ck.h>=tpPrice;
        const hitSl = sig.dir==='SHORT' ? ck.h>=slPrice : ck.l<=slPrice;
        if(hitTp||hitSl){ candlesToEnd=k; break; }
      }

      cache.push({
        mech, dir:sig.dir as 'SHORT'|'LONG', score,
        c1Dir, c1RangePct, c1RsiDelta, c1RsiContinues, c1BodyPct,
        firstFavCandle, rsiContBars, candlesToEnd,
        result, atr,
      });
      cnt++;
    }
    done++;
    process.stdout.write(`M1A+CIMA=${cnt}\n`);
  }
  return done;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function sub(t:string){console.log(`\n── ${t} ${'─'.repeat(Math.max(0,96-t.length))}`);}
function hdr(t:string){console.log(`\n${'═'.repeat(100)}\n ${t}\n${'═'.repeat(100)}`);}

function byMech(fn:(sigs:SigData[])=>void){
  for(const mech of ['M1A','CIMA','AMBOS'] as const){
    const sigs = mech==='AMBOS' ? cache : cache.filter(s=>s.mech===mech);
    const n_  = sigs.length;
    console.log(`\n  [${ mech.padEnd(5)}] n=${n_.toLocaleString()}`);
    fn(sigs);
  }
}

function report(done:number){
  const m1a  = cache.filter(s=>s.mech==='M1A');
  const cima = cache.filter(s=>s.mech==='CIMA');
  const CAP  = (s:SigData)=>capRatio(s.mech,s.score)*MAX_CAPITAL;

  hdr(`TRIGGER 1M PROXY — ${done}/49 sym | M1A=${m1a.length.toLocaleString()} CIMA=${cima.length.toLocaleString()} | 2024-06-01 → hoy`);
  console.log(` Variables medidas en velas 15m post-señal como proxy del espacio del trigger 1m.`);
  console.log(` c1=primera vela 15m post-señal. "Favorable" = cierre en dirección del trade.`);

  // ── 1. c1_dir × resultado ─────────────────────────────────────────────────
  sub('1. DIRECCIÓN c1 × RESULTADO — ¿la primera vela predice el resultado?');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    for(const [dirLabel,dirVal] of [['c1 FAVORABLE (+1)',1],['c1 ADVERSA   (-1)',-1],['c1 DOJI     (0)',0]] as const){
      const sub_ = sigs.filter(s=>s.c1Dir===dirVal);
      const acc  = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
      const pct  = sigs.length?(sub_.length/sigs.length*100).toFixed(1):'0';
      const flag = wr(acc)>=70?'  ★':wr(acc)<60?'  ✗':'';
      console.log(`    ${dirLabel.padEnd(20)} n=${n(acc).toLocaleString().padStart(7)} (${pct.padStart(4)}%)  WR=${fwr(acc)}  PnL=${fpnl(acc.pnl).padStart(12)}${flag}`);
    }
  }

  // ── 2. c1_range_pct: tight vs wide ──────────────────────────────────────
  sub('2. RANGO c1 (%) — tight range = más opciones para el trigger 1m');
  const rangeBuckets = [
    {l:'<0.5%  (muy tight)',lo:0,   hi:0.5 },
    {l:'0.5-1% (tight)',    lo:0.5, hi:1.0 },
    {l:'1-2%   (normal)',   lo:1.0, hi:2.0 },
    {l:'2-3%   (wide)',     lo:2.0, hi:3.0 },
    {l:'≥3%    (muy wide)', lo:3.0, hi:999 },
  ];
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    console.log(`    ${'Range c1'.padEnd(18)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'c1_dir fav%'.padStart(12)} ${'PnL'.padStart(12)}`);
    console.log(`    ${'-'.repeat(64)}`);
    for(const b of rangeBuckets){
      const sub_ = sigs.filter(s=>s.c1RangePct>=b.lo&&s.c1RangePct<b.hi);
      const acc  = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
      const favPct = sub_.length?((sub_.filter(s=>s.c1Dir===1).length/sub_.length)*100).toFixed(0):'0';
      const flag = wr(acc)>=70?'  ★':wr(acc)<60?'  ✗':'';
      console.log(`    ${b.l.padEnd(18)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/sigs.length*100).toFixed(1).padStart(5)}% ${fwr(acc).padStart(8)} ${(favPct+'%').padStart(12)} ${fpnl(acc.pnl).padStart(12)}${flag}`);
    }
  }

  // ── 3. rsi_cont_bars: momentum post-señal ───────────────────────────────
  sub('3. RSI MOMENTUM POST-SEÑAL (barras consecutivas RSI en dirección)');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    console.log(`    ${'RSI cont bars'.padEnd(16)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)}`);
    console.log(`    ${'-'.repeat(52)}`);
    for(const bars of [0,1,2,3,4,5]){
      const sub_ = sigs.filter(s=>s.rsiContBars===bars);
      const acc  = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
      if(!n(acc)) continue;
      const flag = wr(acc)>=70?'  ★':wr(acc)<60?'  ✗':'';
      console.log(`    ${'='+bars+' barras'.padEnd(16)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/sigs.length*100).toFixed(1).padStart(5)}% ${fwr(acc).padStart(8)} ${fpnl(acc.pnl).padStart(12)}${flag}`);
    }
  }

  // ── 4. first_fav_candle: latencia del primer cierre favorable ────────────
  sub('4. PRIMERA VELA FAVORABLE — latencia hasta primer cierre en dirección');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    console.log(`    ${'Primera fav'.padEnd(16)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)}`);
    console.log(`    ${'-'.repeat(52)}`);
    for(const k of [1,2,3,4,5,99]){
      const sub_ = sigs.filter(s=>s.firstFavCandle===k);
      const acc  = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
      if(!n(acc)) continue;
      const label = k===99?'nunca (5 velas)':('vela '+k);
      const flag = wr(acc)>=70?'  ★':wr(acc)<60?'  ✗':'';
      console.log(`    ${label.padEnd(16)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/sigs.length*100).toFixed(1).padStart(5)}% ${fwr(acc).padStart(8)} ${fpnl(acc.pnl).padStart(12)}${flag}`);
    }
  }

  // ── 5. Matriz c1_dir × rsi_cont_bars ────────────────────────────────────
  sub('5. MATRIZ c1_dir × rsi_cont_bars → WR (M1A y CIMA separados)');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    console.log(`    ${'c1 \\ rsi_cont'.padEnd(14)} ${'0 bars'.padStart(16)} ${'1 bar'.padStart(16)} ${'2+ bars'.padStart(16)}`);
    console.log(`    ${'-'.repeat(64)}`);
    for(const [dirLabel,dirVal] of [['c1 favorable',1],['c1 adversa',-1]] as const){
      const row = [0,1,2].map(bars=>{
        const sub_= sigs.filter(s=>s.c1Dir===dirVal&&(bars<2?s.rsiContBars===bars:s.rsiContBars>=2));
        const acc = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
        return n(acc)?`${fwr(acc)} n=${n(acc).toLocaleString().padStart(5)}`:'        —       ';
      });
      console.log(`    ${dirLabel.padEnd(14)} ${row.map(r=>r.padStart(16)).join(' ')}`);
    }
  }

  // ── 6. candles_to_end: velocidad de resolución ──────────────────────────
  sub('6. VELOCIDAD DE RESOLUCIÓN (velas 15m hasta TP/SL) — proxy calidad de entrada');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    console.log(`\n  [${mech}]`);
    const bands = [
      {l:'1-2 velas  (muy rápido)', lo:1, hi:3  },
      {l:'3-5 velas  (rápido)',     lo:3, hi:6  },
      {l:'6-10 velas (normal)',     lo:6, hi:11 },
      {l:'11-20 velas',             lo:11,hi:21 },
      {l:'21-40 velas',             lo:21,hi:41 },
      {l:'>40 velas  (lento/open)', lo:41,hi:999},
    ];
    console.log(`    ${'Resolución'.padEnd(22)} ${'n'.padStart(7)} ${'%'.padStart(6)} ${'WR'.padStart(8)} ${'%TP'.padStart(6)} ${'%SL'.padStart(6)} ${'PnL'.padStart(12)}`);
    console.log(`    ${'-'.repeat(70)}`);
    for(const b of bands){
      const sub_ = sigs.filter(s=>s.candlesToEnd>=b.lo&&s.candlesToEnd<b.hi);
      const acc  = mk(); for(const s of sub_) add(acc,s.result,CAP(s),s.atr);
      if(!n(acc)) continue;
      const tpPct = n(acc)?(acc.tp/n(acc)*100).toFixed(0):'0';
      const slPct = n(acc)?(acc.sl/n(acc)*100).toFixed(0):'0';
      const flag  = wr(acc)>=70?'  ★':wr(acc)<60?'  ✗':'';
      console.log(`    ${b.l.padEnd(22)} ${n(acc).toLocaleString().padStart(7)} ${(n(acc)/sigs.length*100).toFixed(1).padStart(5)}% ${fwr(acc).padStart(8)} ${(tpPct+'%').padStart(6)} ${(slPct+'%').padStart(6)} ${fpnl(acc.pnl).padStart(12)}${flag}`);
    }
  }

  // ── 7. Gate hipotético: ¿saltar entrada si c1 adversa? ───────────────────
  sub('7. GATE HIPOTÉTICO — ¿no entrar si c1 adversa? vs entrar siempre');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    const accAll  = mk(); for(const s of sigs) add(accAll,s.result,CAP(s),s.atr);
    const accFav  = mk(); for(const s of sigs.filter(s=>s.c1Dir!== -1)) add(accFav,s.result,CAP(s),s.atr);
    const accStrict=mk(); for(const s of sigs.filter(s=>s.c1Dir===1))   add(accStrict,s.result,CAP(s),s.atr);
    console.log(`\n  [${mech}]`);
    console.log(`    Sin gate (todas):        n=${n(accAll).toLocaleString().padStart(7)}  WR=${fwr(accAll)}  PnL=${fpnl(accAll.pnl).padStart(12)}`);
    console.log(`    c1 ≠ adversa (fav+doji): n=${n(accFav).toLocaleString().padStart(7)}  WR=${fwr(accFav)}  PnL=${fpnl(accFav.pnl).padStart(12)}  delta=${fpnl(accFav.pnl-accAll.pnl)}`);
    console.log(`    Solo c1 favorable:       n=${n(accStrict).toLocaleString().padStart(7)}  WR=${fwr(accStrict)}  PnL=${fpnl(accStrict.pnl).padStart(12)}  delta=${fpnl(accStrict.pnl-accAll.pnl)}`);
  }

  // ── 8. SHORT vs LONG breakdown de c1_dir ────────────────────────────────
  sub('8. SHORT vs LONG — ¿c1 predice distinto para cada dirección?');
  for(const mech of ['M1A','CIMA'] as const){
    console.log(`\n  [${mech}]`);
    for(const dir of ['SHORT','LONG'] as const){
      const sigs = cache.filter(s=>s.mech===mech&&s.dir===dir);
      const fav  = sigs.filter(s=>s.c1Dir===1);
      const adv  = sigs.filter(s=>s.c1Dir===-1);
      const accA = mk(); for(const s of sigs) add(accA,s.result,CAP(s),s.atr);
      const accF = mk(); for(const s of fav)  add(accF,s.result,CAP(s),s.atr);
      const accV = mk(); for(const s of adv)  add(accV,s.result,CAP(s),s.atr);
      console.log(`    ${dir.padEnd(6)} total: n=${n(accA).toLocaleString().padStart(6)}  WR=${fwr(accA)}  | c1_fav: WR=${fwr(accF)} (${(fav.length/sigs.length*100).toFixed(0)}%)  c1_adv: WR=${fwr(accV)} (${(adv.length/sigs.length*100).toFixed(0)}%)`);
    }
  }

  // ── 9. c1_rsi_delta: ¿el RSI continuando predice mejor? ──────────────────
  sub('9. RSI DELTA c1 — ¿RSI continúa cayendo en la primera vela post-señal?');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    const cont  = sigs.filter(s=>s.c1RsiContinues);
    const rev   = sigs.filter(s=>!s.c1RsiContinues);
    const accC  = mk(); for(const s of cont) add(accC,s.result,CAP(s),s.atr);
    const accR  = mk(); for(const s of rev)  add(accR,s.result,CAP(s),s.atr);
    const avgDeltaCont = cont.length?cont.reduce((s,x)=>s+x.c1RsiDelta,0)/cont.length:0;
    const avgDeltaRev  = rev.length ?rev.reduce((s,x) =>s+x.c1RsiDelta,0)/rev.length :0;
    console.log(`\n  [${mech}]`);
    console.log(`    RSI continúa (${cont.length.toLocaleString().padStart(6)}): WR=${fwr(accC)}  PnL=${fpnl(accC.pnl).padStart(12)}  rsi_delta_avg=+${avgDeltaCont.toFixed(2)}pp`);
    console.log(`    RSI rebota   (${rev.length.toLocaleString().padStart(6)}):  WR=${fwr(accR)}  PnL=${fpnl(accR.pnl).padStart(12)}  rsi_delta_avg=${avgDeltaRev.toFixed(2)}pp`);
    console.log(`    Gap WR: ${(wr(accC)-wr(accR)).toFixed(1)}pp`);
  }

  // ── 10. Resumen candidatos de mejora ─────────────────────────────────────
  hdr('RESUMEN — CANDIDATOS DE MEJORA PARA TRIGGER 1M');
  for(const mech of ['M1A','CIMA'] as const){
    const sigs = cache.filter(s=>s.mech===mech);
    const accAll = mk(); for(const s of sigs) add(accAll,s.result,CAP(s),s.atr);

    // Mejor combo: c1 favorable + RSI continúa
    const bestCombo = sigs.filter(s=>s.c1Dir===1&&s.c1RsiContinues);
    const accBest   = mk(); for(const s of bestCombo) add(accBest,s.result,CAP(s),s.atr);

    // Peor combo: c1 adversa + RSI rebota
    const worstCombo = sigs.filter(s=>s.c1Dir===-1&&!s.c1RsiContinues);
    const accWorst   = mk(); for(const s of worstCombo) add(accWorst,s.result,CAP(s),s.atr);

    console.log(`\n  [${mech}] BASE: WR=${fwr(accAll).trim()}  n=${n(accAll).toLocaleString()}`);
    console.log(`    MEJOR  (c1 fav + RSI cont): WR=${fwr(accBest).trim()}  n=${n(accBest).toLocaleString()}  (${(n(accBest)/n(accAll)*100).toFixed(1)}%)  +${(wr(accBest)-wr(accAll)).toFixed(1)}pp`);
    console.log(`    PEOR   (c1 adv + RSI rev):  WR=${fwr(accWorst).trim()}  n=${n(accWorst).toLocaleString()}  (${(n(accWorst)/n(accAll)*100).toFixed(1)}%)  ${(wr(accWorst)-wr(accAll)).toFixed(1)}pp`);
    console.log(`    Gap mejor-peor: ${(wr(accBest)-wr(accWorst)).toFixed(1)}pp`);
    console.log(`    Candidatos para trigger 1m:`);
    // rsi_cont impacto
    const rsiContGap = wr(sigs.filter(s=>s.c1RsiContinues).reduce((a,s)=>{add(a,s.result,1,1);return a;},mk() as Acc))
      - wr(sigs.filter(s=>!s.c1RsiContinues).reduce((a,s)=>{add(a,s.result,1,1);return a;},mk() as Acc));
    console.log(`      → RSI momentum c1: gap ${rsiContGap.toFixed(1)}pp (usar como condición de entry)`);
    const c1DirGap = wr(sigs.filter(s=>s.c1Dir===1).reduce((a,s)=>{add(a,s.result,1,1);return a;},mk() as Acc))
      - wr(sigs.filter(s=>s.c1Dir===-1).reduce((a,s)=>{add(a,s.result,1,1);return a;},mk() as Acc));
    console.log(`      → c1 dirección: gap ${c1DirGap.toFixed(1)}pp (primer 15m confirma)`);
    const speedSigs = sigs.filter(s=>s.candlesToEnd<=5);
    const slowSigs  = sigs.filter(s=>s.candlesToEnd>5);
    const accFast = mk(); for(const s of speedSigs) add(accFast,s.result,CAP(s),s.atr);
    const accSlow = mk(); for(const s of slowSigs)  add(accSlow,s.result,CAP(s),s.atr);
    console.log(`      → Trades rápidos (≤5 velas): WR=${fwr(accFast).trim()} vs lentos WR=${fwr(accSlow).trim()}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Cargando M1A + CIMA para análisis proxy trigger 1m...\n');
  const done = await collect();
  report(done);
}

main().catch(console.error);
