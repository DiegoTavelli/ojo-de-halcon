/**
 * tests/trigger-buffer.ts
 *
 * TEST DEL TRIGGER SIMPLIFICADO CON BUFFER DE ENTRADA
 *
 * LÓGICA NUEVA:
 *   En vez de score acumulado, el trigger usa una ventana de observación
 *   de N minutos para validar que el 1m está "cediendo" antes de entrar.
 *
 * REGLAS:
 *   1. Al abrir c1, NO entrar inmediatamente — iniciar buffer de BUFFER_MIN.
 *   2. Durante el buffer: trackear RSI 1m (7 periodos).
 *      - Si el RSI 1m subió > RSI_DELTA_THRESHOLD en esos minutos (SHORT)
 *        o bajó > threshold (LONG) → MOMENTUM VETO: no entrar en esta cadena.
 *      - Si el RSI 1m se mantuvo estable o cedió → ENTRAR al final del buffer.
 *   3. RSI 15m fresco: si el RSI 15m (último candle cerrado) sigue cediendo
 *      respecto a m1Rsi → bonus de confianza (registrado pero no bloquea).
 *   4. PRICE_BREACH: si durante el buffer el precio supera m1High → no entrar.
 *   5. TIMEOUT_CONTINUE (bidireccional): si no entra en c1, evalúa c2/c3
 *      con las mismas reglas (si el 1m ya cedió, puede entrar en c2).
 *   6. INVALIDACIÓN: si RSI 15m cierra > m1Rsi+1 (SHORT) → señal anulada.
 *
 * VARIANTES:
 *   - Buffer: [1, 2, 3, 5] minutos
 *   - RSI 1m delta threshold: [2, 3, 5, 8] puntos de movimiento adverso
 *   - RSI 15m fresco como bonus: sí/no
 *
 * MÉTRICA PRINCIPAL:
 *   Para cada combinación → n_entradas, WR, n_sin_entrar (y su WR proxy),
 *   tiempo promedio de entrada (minuto dentro de c1/c2/c3).
 *
 * 16 SÍMBOLOS — 2024-08-01 → 2024-10-01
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
  'SOLUSDT','NEARUSDT','INJUSDT','LINKUSDT','AVAXUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'XRPUSDT','ETHUSDT','ADAUSDT','BNBUSDT',
  'DOTUSDT','ATOMUSDT','LDOUSDT',
];

const FROM      = new Date('2024-08-01T00:00:00Z').getTime();
const TO        = new Date('2024-10-01T00:00:00Z').getTime();
const CTX       = 60 * 86_400_000;
const MS_15M    = 15 * 60_000;
const MS_1M     = 60_000;
const MS_1H     = 3_600_000;
const MAX_CHAINS = 3;

// Variantes a testear
const BUFFER_MINS    = [1, 2, 3, 5] as const;
const DELTA_THRESHOLDS = [2, 3, 5, 8] as const;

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

// ─── Tipo de resultado por señal ─────────────────────────────────────────────

// Para cada combinación (bufMin, delta) guardamos si entró y en qué chain/minuto
type Key = string;  // `${bufMin}_${delta}`

interface EntryRecord {
  chain: number;     // 0=c1, 1=c2, 2=c3
  minute: number;    // minuto global desde sigTs+MS_15M
  rsiDelta: number;  // RSI 1m cambio durante el buffer (negativo = cedió = bueno para SHORT)
  r15mFresco: boolean; // RSI 15m sigue cediendo respecto a m1Rsi
}

interface SigResult {
  proxyWin:      boolean;
  priceBreached: boolean;   // breach en c1
  entries:       Map<Key, EntryRecord | null>;  // null = no entró
  // RSI 1m al final de c1 para análisis
  rsi1mEndC1:    number;
  rsi15mAtC1:    number;    // RSI 15m del pico (=m1Rsi)
  rsi15mAtC2:    number;    // RSI 15m de c1 cerrado
}

// ─── Simulación buffer ────────────────────────────────────────────────────────

function runBuffer(
  dir: 'SHORT'|'LONG', m1Rsi: number, m1High: number, m1Price: number,
  slDistAbs: number, sigTs: number, peakIdx: number,
  b1m: Candle[], ts1mToIdx: Map<number,number>,
  b15m: Candle[], rsi15mArr: number[],
): Omit<SigResult,'proxyWin'> {

  // Inicializar entries: null para todas las combinaciones
  const entries = new Map<Key,EntryRecord|null>();
  for (const bm of BUFFER_MINS)
    for (const dt of DELTA_THRESHOLDS)
      entries.set(`${bm}_${dt}`, null);

  let priceBreachedC1 = false;
  let rsi1mEndC1      = 50;
  const rsi15mAtC1    = rsi15mArr[peakIdx] ?? m1Rsi;
  const rsi15mAtC2    = rsi15mArr[peakIdx+1] ?? m1Rsi;

  let globalMinute = 0;

  for (let chain = 0; chain < MAX_CHAINS; chain++) {
    // TIMEOUT_CONTINUE check para c2+
    if (chain > 0) {
      const prevIdx  = peakIdx + chain;
      if (prevIdx >= rsi15mArr.length) break;
      const rsiPrev  = rsi15mArr[prevIdx];
      const intact   = dir==='SHORT' ? rsiPrev<=m1Rsi : rsiPrev>=m1Rsi;
      const prevC    = b15m[prevIdx]?.c ?? m1Price;
      const pastTp   = dir==='SHORT' ? prevC < m1Price-slDistAbs : prevC > m1Price+slDistAbs;
      if (!intact || pastTp) break;
    }

    const chainOpen  = sigTs + (chain+1) * MS_15M;
    const chainClose = chainOpen + MS_15M;

    // Colectar RSI 1m tick por tick en esta chain
    const tickRsi: number[] = [];
    let chainBreached = false;

    for (let t = chainOpen; t < chainClose; t += MS_1M) {
      const idx1m = ts1mToIdx.get(t);
      if (idx1m === undefined || idx1m < 17) {
        tickRsi.push(tickRsi.length ? tickRsi[tickRsi.length-1] : 50);
        globalMinute++;
        continue;
      }
      const closes1m = b1m.slice(Math.max(0, idx1m-25), idx1m).map(c => c.c);
      tickRsi.push(rsi7(closes1m));

      // Price breach check
      const last = b1m[idx1m-1];
      if (last && !chainBreached && chain===0) {
        const br = dir==='SHORT' ? last.h >= m1High : last.l <= m1High;
        if (br) { chainBreached = true; priceBreachedC1 = true; }
      }
      globalMinute++;
    }

    if (chain === 0 && tickRsi.length) rsi1mEndC1 = tickRsi[tickRsi.length-1];

    // RSI 15m fresco: último cerrado ANTES de esta chain
    const lcd15     = peakIdx + chain;
    const rsi15mNow = lcd15 < rsi15mArr.length ? rsi15mArr[lcd15] : m1Rsi;
    const r15Fresco = dir==='SHORT' ? rsi15mNow < m1Rsi : rsi15mNow > m1Rsi;

    // INVALIDACIÓN 15m: si RSI 15m de la cadena anterior ya invalidó
    if (chain > 0) {
      const rsi15mPrev = rsi15mArr[peakIdx + chain] ?? m1Rsi;
      const invalidated = dir==='SHORT' ? rsi15mPrev > m1Rsi+1 : rsi15mPrev < m1Rsi-1;
      if (invalidated) break;
    }

    // Evaluar cada combinación de buffer+delta
    for (const bm of BUFFER_MINS) {
      for (const dt of DELTA_THRESHOLDS) {
        const key = `${bm}_${dt}`;
        if (entries.get(key) !== null) continue;  // ya entró en cadena anterior

        // RSI 1m al inicio y fin del buffer
        const rsiStart = tickRsi.length > 0 ? tickRsi[0] : 50;
        const rsiEnd   = tickRsi.length >= bm ? tickRsi[bm-1] : tickRsi[tickRsi.length-1] ?? 50;

        // Delta adverso: para SHORT, delta adverso = RSI subió (rsiEnd > rsiStart)
        // Para LONG, delta adverso = RSI bajó (rsiEnd < rsiStart)
        const deltaAdverse = dir==='SHORT'
          ? rsiEnd - rsiStart          // positivo = subió = adverso
          : rsiStart - rsiEnd;         // positivo = bajó = adverso

        // Si el precio hizo breach durante el buffer (c1 solo) y chain=0 → no entrar
        if (chain === 0 && chainBreached) continue;

        // Decisión de entrada
        if (deltaAdverse < dt) {
          // Calmo o cediendo → ENTRAR
          entries.set(key, {
            chain,
            minute: globalMinute - (15 - bm) - 1,  // aproximado: minuto del buffer
            rsiDelta: rsiEnd - rsiStart,
            r15mFresco: r15Fresco,
          });
        }
        // Si deltaAdverse >= dt → momentum adverso → no entrar en esta chain, puede intentar en c2/c3
      }
    }
  }

  return { priceBreached: priceBreachedC1, entries, rsi1mEndC1, rsi15mAtC1, rsi15mAtC2 };
}

// ─── Helpers reporte ─────────────────────────────────────────────────────────

const pct = (n:number,d:number) => d ? (n/d*100).toFixed(1)+'%' : '  n/a';
const wr  = (tp:number,tot:number) => tot ? (tp/tot*100).toFixed(1)+'%' : '  n/a';
function hdr(t:string){console.log(`\n${'═'.repeat(112)}\n ${t}\n${'═'.repeat(112)}`);}

function printSection(
  label: string, recs: SigResult[], baseWr: number
) {
  hdr(`${label} — n=${recs.length}  baseline_WR=${baseWr.toFixed(1)}%`);

  console.log(`\n  buffer  delta  │  Entra      %  │  WR entra  │  WR no-entra  │  Gap  │  c1%  c2%  c3%  │  Fresco%`);
  console.log(`  ${'─'.repeat(108)}`);

  for (const bm of BUFFER_MINS) {
    for (const dt of DELTA_THRESHOLDS) {
      const key = `${bm}_${dt}`;
      const entered   = recs.filter(r => r.entries.get(key) !== null);
      const notEntered= recs.filter(r => r.entries.get(key) === null);

      if (!entered.length) {
        console.log(`  ${bm}min    Δ${dt.toString().padEnd(3)}   │  ${'0'.padStart(6)} ${pct(0,recs.length).padStart(6)}  │  ${'n/a'.padStart(8)}  │  ${wr(notEntered.filter(r=>r.proxyWin).length,notEntered.length).padStart(11)}  │  n/a  │    `);
        continue;
      }

      const eWr  = entered.filter(r=>r.proxyWin).length / entered.length * 100;
      const nWr  = notEntered.length ? notEntered.filter(r=>r.proxyWin).length / notEntered.length * 100 : NaN;
      const gap  = eWr - baseWr;

      const c1n  = entered.filter(r=>r.entries.get(key)!.chain===0).length;
      const c2n  = entered.filter(r=>r.entries.get(key)!.chain===1).length;
      const c3n  = entered.filter(r=>r.entries.get(key)!.chain===2).length;
      const frescN = entered.filter(r=>r.entries.get(key)!.r15mFresco).length;

      const gapStr = (gap>=0?'+':'')+gap.toFixed(1)+'pp';

      console.log(
        `  ${bm}min    Δ${dt.toString().padEnd(3)}   │  ${entered.length.toString().padStart(6)} ${pct(entered.length,recs.length).padStart(6)}  │  `+
        `${eWr.toFixed(1)+'%'.padStart(7)}  │  `+
        `${(isNaN(nWr)?'    n/a':nWr.toFixed(1)+'%').padStart(11)}  │  `+
        `${gapStr.padStart(5)}  │  `+
        `${pct(c1n,entered.length).padStart(5)} ${pct(c2n,entered.length).padStart(5)} ${pct(c3n,entered.length).padStart(5)}  │  `+
        `${pct(frescN,entered.length).padStart(7)}`
      );
    }
    console.log(`  ${'─'.repeat(108)}`);
  }

  // Análisis: entradas en c1 con RSI 15m fresco vs no fresco
  console.log(`\n  ANÁLISIS: RSI 15m FRESCO como filtro adicional (mejores combinaciones):`);
  console.log(`  ${'Config'.padEnd(14)} │ ${'c1+fresco'.padStart(11)} WR │ ${'c1 sin fresco'.padStart(14)} WR │ ${'c2+c3'.padStart(8)} WR`);
  for (const bm of [2, 3] as const) {
    for (const dt of [3, 5] as const) {
      const key = `${bm}_${dt}`;
      const ent = recs.filter(r => r.entries.get(key) !== null);
      if (!ent.length) continue;

      const c1f  = ent.filter(r => r.entries.get(key)!.chain===0 && r.entries.get(key)!.r15mFresco);
      const c1nf = ent.filter(r => r.entries.get(key)!.chain===0 && !r.entries.get(key)!.r15mFresco);
      const c23  = ent.filter(r => r.entries.get(key)!.chain > 0);

      const w1f  = c1f.length  ? c1f.filter(r=>r.proxyWin).length/c1f.length*100  : NaN;
      const w1nf = c1nf.length ? c1nf.filter(r=>r.proxyWin).length/c1nf.length*100 : NaN;
      const w23  = c23.length  ? c23.filter(r=>r.proxyWin).length/c23.length*100  : NaN;

      console.log(
        `  ${(bm+'min+Δ'+dt).padEnd(14)} │ `+
        `n=${c1f.length.toString().padStart(5)}  ${(isNaN(w1f)?'  n/a':w1f.toFixed(1)+'%').padStart(7)} │ `+
        `n=${c1nf.length.toString().padStart(5)}  ${(isNaN(w1nf)?'  n/a':w1nf.toFixed(1)+'%').padStart(10)} │ `+
        `n=${c23.length.toString().padStart(5)}  ${(isNaN(w23)?'  n/a':w23.toFixed(1)+'%').padStart(7)}`
      );
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nTrigger BUFFER Test — ${SYMBOLS.length} símbolos — 2024-08-01 → 2024-10-01\n`);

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
    const atrArr     = calcAtrRatio(b4h.map(c=>c.c));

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
      const m1Price= peakC.c;

      const ts4hMs   = Math.floor(sig.ts/(4*3_600_000))*(4*3_600_000);
      const atr4hIdx = b4h.findIndex(c=>c.ts>=ts4hMs);
      const atr      = atr4hIdx>=0?(atrArr[atr4hIdx]??0.020):0.020;
      const entryP   = b15m[peakIdx+1]?.o ?? m1Price;
      const slDist   = entryP * atr * 0.20;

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
      const sim = runBuffer(
        dir, m1Rsi, m1High, m1Price, slDist,
        sig.ts, peakIdx, b1m, ts1mToIdx, b15m, rsi15mArr,
      );

      const rec: SigResult = { proxyWin: result==='TP', ...sim };
      (mech==='M1A' ? m1aResults : cimaResults).push(rec);
      cnt++;
    }
    console.log(`${cnt} señales`);
  }

  console.log(`\nTotal: M1A=${m1aResults.length} CIMA=${cimaResults.length}\n`);

  const m1aBase = m1aResults.filter(r=>r.proxyWin).length / m1aResults.length * 100;
  const cimaBase= cimaResults.filter(r=>r.proxyWin).length / cimaResults.length * 100;

  printSection('M1A — BUFFER TRIGGER', m1aResults, m1aBase);
  printSection('CIMA — BUFFER TRIGGER', cimaResults, cimaBase);

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────
  hdr('RESUMEN EJECUTIVO — MEJOR CONFIGURACIÓN POR MECANISMO');

  for (const [label, recs, base] of [
    ['M1A', m1aResults, m1aBase],
    ['CIMA', cimaResults, cimaBase],
  ] as const) {
    let best = { key:'', wr:0, n:0, gap:0 };
    for (const bm of BUFFER_MINS) {
      for (const dt of DELTA_THRESHOLDS) {
        const key = `${bm}_${dt}`;
        const ent = (recs as SigResult[]).filter(r => r.entries.get(key) !== null);
        if (ent.length < (recs as SigResult[]).length * 0.15) continue;
        const w = ent.filter(r=>r.proxyWin).length / ent.length * 100;
        if (w > best.wr) best = { key, wr:w, n:ent.length, gap:w-(base as number) };
      }
    }
    const [bm, dt] = best.key.split('_');
    const pctStr = pct(best.n, (recs as SigResult[]).length);
    console.log(`\n[${label}] baseline WR=${(base as number).toFixed(1)}%`);
    console.log(`  Mejor: buffer=${bm}min + delta_adverso<${dt}pts`);
    console.log(`  → n=${best.n} (${pctStr})  WR=${best.wr.toFixed(1)}%  Gap=${best.gap>=0?'+':''}${best.gap.toFixed(1)}pp`);
  }
}

main().catch(console.error);
