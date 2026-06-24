/**
 * tests/accumulated-drop-cap.ts
 *
 * Accumulated drop con cap corto (2, 3, 4 velas) — M1A + CIMA — SOLUSDT OOS.
 *
 * Concepto: igual que producción hoy, solo que en vez de exigir el drop de 5pp
 * en UNA vela, permitimos que ese drop se acumule en hasta CAP velas desde el peak.
 *
 * Mismos gates exactos de producción:
 *   M1A  → peak ≥60, S1 4h ≠ BULL, slope 1h < 0 SHORT → WATCHING_FRESH_DROP
 *   CIMA → peak [48,62), S1 4h BEAR, slope 1h < 0 SHORT → WAITING_M1_CONFIRMATION
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/accumulated-drop-cap.ts
 */

import { fetchCandles } from '../framework/data/fetcher';

const SYMBOL    = 'SOLUSDT';
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();
const MS_1H = 60 * 60_000;
const MS_4H = 4 * 60 * 60_000;

const DROP_THRESHOLD = 5;
const SL_ATR_MULT   = 0.20;
const MAX_BARS_15M  = 192;

interface Kline { ts: number; o: number; h: number; l: number; c: number; v: number; }

// ─── Indicadores ─────────────────────────────────────────────────────────────

function calcRsiArray(closes: number[], period = 14): number[] {
  const r = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return r;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i]-closes[i-1]; if (d>0) ag+=d; else al-=d; }
  ag /= period; al /= period;
  r[period] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i]-closes[i-1];
    ag = (ag*13+Math.max(d,0))/period;
    al = (al*13+Math.max(-d,0))/period;
    r[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return r;
}

function ema(v: number[], p: number): number[] {
  const k=2/(p+1), o=[...v];
  for (let i=1; i<v.length; i++) o[i]=v[i]*k+o[i-1]*(1-k);
  return o;
}

function calcImpulse(closes: number[]): 'BULL'|'BEAR'|'NEUTRAL' {
  if (closes.length < 35) return 'NEUTRAL';
  const e13=ema(closes,13), ml=ema(closes,12).map((v,i)=>v-ema(closes,26)[i]);
  const h=ml.map((v,i)=>v-ema(ml,9)[i]), n=closes.length-1;
  if (e13[n]>e13[n-1] && h[n]>h[n-1]) return 'BULL';
  if (e13[n]<e13[n-1] && h[n]<h[n-1]) return 'BEAR';
  return 'NEUTRAL';
}

function calcAtr14(klines: Kline[]): number {
  if (klines.length < 15) return 0;
  const sl=klines.slice(-15); let atr=sl[0].h-sl[0].l;
  for (let i=1; i<sl.length; i++) {
    const tr=Math.max(sl[i].h-sl[i].l, Math.abs(sl[i].h-sl[i-1].c), Math.abs(sl[i].l-sl[i-1].c));
    atr=(atr*13+tr)/14;
  }
  return atr;
}

function lupaV2(rsi1h: number, drop: number, zone: 'M1A'|'CIMA'): { score: number; ratio: number } {
  let s = 0;
  if (rsi1h <= 40) s += 3; else if (rsi1h <= 50) s += 2; else if (rsi1h <= 60) s += 1;
  if (drop >= 8) s += 1;
  return { score: s, ratio: s>=3 ? 1.0 : s===2 ? 0.75 : 0.50 };
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

function buildLookups(bars4h: Kline[], bars1h: Kline[]) {
  const s4h=[...bars4h].sort((a,b)=>a.ts-b.ts);
  const s1h=[...bars1h].sort((a,b)=>a.ts-b.ts);
  const r1h=calcRsiArray(s1h.map(b=>b.c),14);

  const get4hImpulse = (ts: number): 'BULL'|'BEAR'|'NEUTRAL' => {
    const slot=Math.floor(ts/MS_4H)*MS_4H;
    const sub=s4h.filter(b=>b.ts<=slot).slice(-35);
    return sub.length>=35 ? calcImpulse(sub.map(b=>b.c)) : 'NEUTRAL';
  };
  const get4hAtr = (ts: number) => calcAtr14(s4h.filter(b=>b.ts<=Math.floor(ts/MS_4H)*MS_4H).slice(-15));
  const get1hRsi = (ts: number): number => {
    const slot=Math.floor(ts/MS_1H)*MS_1H;
    let best=-1;
    for (let i=s1h.length-1;i>=0;i--) { if (s1h[i].ts<=slot){best=i;break;} }
    return best>=0 ? r1h[best] : 50;
  };
  const get1hSlope = (ts: number): number|undefined => {
    const slot=Math.floor(ts/MS_1H)*MS_1H;
    let best=-1;
    for (let i=s1h.length-1;i>=0;i--) { if (s1h[i].ts<=slot){best=i;break;} }
    return best>=4 ? r1h[best]-r1h[best-4] : undefined;
  };
  return { get4hImpulse, get4hAtr, get1hRsi, get1hSlope };
}

type Lookups = ReturnType<typeof buildLookups>;

function simOutcome(bars: Kline[], idx: number, entry: number, sl: number, tp: number) {
  for (let k=1; k<=MAX_BARS_15M && idx+k<bars.length; k++) {
    const b=bars[idx+k];
    if (b.h>=sl) return { outcome:'SL' as const, pnlPct:-Math.abs((sl-entry)/entry*100) };
    if (b.l<=tp) return { outcome:'TP' as const, pnlPct: Math.abs((entry-tp)/entry*100) };
  }
  return { outcome:'UNRESOLVED' as const, pnlPct:0 };
}

// ─── Detector core ────────────────────────────────────────────────────────────
//
// Simula el anchor en WAITING_M1:
//   - Detecta primer peak válido en la zona (M1A o CIMA)
//   - Espera hasta CAP velas para que el drop acumulado llegue a 5pp
//   - Si RSI sube sobre el peak → reset anchor
//   - Una señal por anchor
//   - Gates: S1 4h + slope 1h (evaluados al momento de la señal, igual que producción)

interface Signal {
  ts: number; barIdx: number; zone: 'M1A'|'CIMA';
  peakRsi: number; peakBarIdx: number; velasDesde: number;
  currentRsi: number; drop: number;
  ratio: number; score: number;
  entry: number; sl: number; tp: number;
  outcome: 'TP'|'SL'|'UNRESOLVED'; pnlPct: number;
}

function detect(
  bars15m: Kline[], rsi: number[], L: Lookups,
  cap: number,
  mode: 'VAV' | 'ACUM',  // VAV = producción actual, ACUM = accumulated con cap
): Signal[] {
  const out: Signal[] = [];

  // Anchor state (ACUM only)
  let anchorRsi    = 0;
  let anchorBarIdx = -1;
  let anchorZone: 'M1A'|'CIMA'|null = null;
  let anchorUsed   = false;

  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts   = bars15m[i].ts;
    const rCur = rsi[i];
    const rPrev = rsi[i-1];
    const rPrev2 = rsi[i-2];

    if (ts < OOS_START || ts > OOS_END) continue;

    const h4w = Math.floor((ts % MS_4H) / MS_1H);
    if (h4w >= 3) { // noH3 gate
      if (mode === 'ACUM' && anchorBarIdx !== -1) {
        anchorRsi=0; anchorBarIdx=-1; anchorZone=null; anchorUsed=false;
      }
      continue;
    }

    // ── VAV: detección vela-a-vela (producción actual) ──
    if (mode === 'VAV') {
      const isLocalPeak = rPrev > rPrev2 && rPrev > rCur;
      if (!isLocalPeak) continue;

      const drop = rPrev - rCur;
      if (drop < DROP_THRESHOLD) continue;

      // Determinar zona
      let zone: 'M1A'|'CIMA'|null = null;
      const s1 = L.get4hImpulse(ts);
      if (rPrev >= 60 && s1 !== 'BULL') zone = 'M1A';
      else if (rPrev >= 48 && rPrev < 62 && s1 === 'BEAR') zone = 'CIMA';
      if (!zone) continue;

      const slope = L.get1hSlope(ts);
      if (slope !== undefined && slope >= 0) continue;

      const atr   = L.get4hAtr(ts);
      const entry = bars15m[i].c;
      const m1H   = bars15m[i-1].h;
      const slD   = Math.abs(m1H - entry) + atr * SL_ATR_MULT;
      const sl = entry + slD, tp = entry - slD;
      if (sl <= entry || tp >= entry) continue;

      const rsi1h = L.get1hRsi(ts);
      const lupa  = lupaV2(rsi1h, drop, zone);
      const { outcome, pnlPct } = simOutcome(bars15m, i, entry, sl, tp);

      out.push({ ts, barIdx:i, zone, peakRsi:rPrev, peakBarIdx:i-1,
        velasDesde:1, currentRsi:rCur, drop, ...lupa, entry, sl, tp, outcome, pnlPct });
      continue;
    }

    // ── ACUM: anchor con cap ──

    // Reset si RSI subió sobre el anchor
    if (anchorBarIdx !== -1 && rCur > anchorRsi) {
      anchorRsi=0; anchorBarIdx=-1; anchorZone=null; anchorUsed=false;
    }

    // Si no hay anchor, buscar peak válido
    if (anchorBarIdx === -1) {
      const isPeak = rPrev > rPrev2 && rPrev > rCur;
      if (!isPeak) continue;

      let zone: 'M1A'|'CIMA'|null = null;
      const s1 = L.get4hImpulse(ts);
      if (rPrev >= 60 && s1 !== 'BULL') zone = 'M1A';
      else if (rPrev >= 48 && rPrev < 62 && s1 === 'BEAR') zone = 'CIMA';
      if (!zone) continue;

      // Anclar (no requiere drop>=5 todavía — eso lo medimos en los ticks siguientes)
      anchorRsi    = rPrev;
      anchorBarIdx = i - 1;
      anchorZone   = zone;
      anchorUsed   = false;

      // Chequear si la PRIMERA vela ya cumple 5pp (cap=1 = equivalente VAV)
    }

    if (!anchorZone || anchorUsed) continue;

    // Cap: si pasaron más de CAP velas desde el anchor → reset
    const velasDesde = i - anchorBarIdx;
    if (velasDesde > cap) {
      anchorRsi=0; anchorBarIdx=-1; anchorZone=null; anchorUsed=false;
      continue;
    }

    const drop = anchorRsi - rCur;
    if (drop < DROP_THRESHOLD) continue;
    if (rCur >= rPrev) continue; // RSI debe estar bajando en este tick

    // Gates (evaluados al momento de la señal, igual que producción)
    const s1 = L.get4hImpulse(ts);
    const gateS1 = anchorZone === 'M1A' ? s1 !== 'BULL' : s1 === 'BEAR';
    if (!gateS1) { anchorUsed=true; continue; }

    const slope = L.get1hSlope(ts);
    if (slope !== undefined && slope >= 0) { anchorUsed=true; continue; }

    const atr   = L.get4hAtr(ts);
    const entry = bars15m[i].c;
    const m1H   = bars15m[anchorBarIdx].h; // peak bar high — igual que producción
    const slD   = Math.abs(m1H - entry) + atr * SL_ATR_MULT;
    const sl = entry + slD, tp = entry - slD;
    if (sl <= entry || tp >= entry) { anchorUsed=true; continue; }

    const rsi1h = L.get1hRsi(ts);
    const lupa  = lupaV2(rsi1h, drop, anchorZone);
    const { outcome, pnlPct } = simOutcome(bars15m, i, entry, sl, tp);

    out.push({ ts, barIdx:i, zone:anchorZone, peakRsi:anchorRsi, peakBarIdx:anchorBarIdx,
      velasDesde, currentRsi:rCur, drop, ...lupa, entry, sl, tp, outcome, pnlPct });

    anchorUsed = true;
  }

  return out;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function row(label: string, sigs: Signal[], zone?: 'M1A'|'CIMA') {
  const s = zone ? sigs.filter(x=>x.zone===zone) : sigs;
  const res = s.filter(x=>x.outcome!=='UNRESOLVED');
  const tp  = res.filter(x=>x.outcome==='TP').length;
  const wr  = res.length ? (tp/res.length*100).toFixed(1) : '—';
  const avgD = s.length ? (s.reduce((a,x)=>a+x.drop,0)/s.length).toFixed(1) : '—';
  const avgV = s.length ? (s.reduce((a,x)=>a+x.velasDesde,0)/s.length).toFixed(1) : '—';
  const zLabel = zone ? ` [${zone}]` : '';
  const r100 = () => { const g=res.filter(x=>x.ratio===1.0); return g.length ? `${(g.filter(x=>x.outcome==='TP').length/g.length*100).toFixed(0)}% n=${g.length}` : '—'; };
  const r075 = () => { const g=res.filter(x=>x.ratio===0.75); return g.length ? `${(g.filter(x=>x.outcome==='TP').length/g.length*100).toFixed(0)}% n=${g.length}` : '—'; };
  const r050 = () => { const g=res.filter(x=>x.ratio===0.50); return g.length ? `${(g.filter(x=>x.outcome==='TP').length/g.length*100).toFixed(0)}% n=${g.length}` : '—'; };
  console.log(`${label}${zLabel}  n=${s.length} res=${res.length} WR=${wr}% drop=${avgD}pp velas=${avgV}  lupa[1.0]=${r100()} [0.75]=${r075()} [0.5]=${r050()}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nDescargando ${SYMBOL}...`);
  const [bars15m, bars4h, bars1h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', OOS_START, OOS_END),
    fetchCandles(SYMBOL, '4h',  OOS_START - MS_4H*40, OOS_END),
    fetchCandles(SYMBOL, '1h',  OOS_START - MS_1H*100, OOS_END),
  ]);
  console.log(`  15m:${bars15m.length} 4h:${bars4h.length} 1h:${bars1h.length}\n`);

  const L   = buildLookups(bars4h, bars1h);
  const rsi = calcRsiArray(bars15m.map(b=>b.c), 14);

  const vav   = detect(bars15m, rsi, L, 1,  'VAV');
  const ac2   = detect(bars15m, rsi, L, 2,  'ACUM');
  const ac3   = detect(bars15m, rsi, L, 3,  'ACUM');
  const ac4   = detect(bars15m, rsi, L, 4,  'ACUM');

  // Señales nuevas por cap (no están en VAV)
  const newIn = (acum: Signal[]) =>
    acum.filter(s => !vav.some(v => Math.abs(v.barIdx - s.barIdx) <= 1));

  const n2 = newIn(ac2), n3 = newIn(ac3), n4 = newIn(ac4);

  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' ACCUMULATED DROP CAP CORTO — M1A + CIMA — SOLUSDT OOS 2024-06→HOY');
  console.log('══════════════════════════════════════════════════════════════════════\n');

  console.log('── BASELINE producción (VAV) ──');
  row('VAV total', vav);
  row('VAV', vav, 'M1A');
  row('VAV', vav, 'CIMA');

  console.log('\n── ACUMULADO cap=2 (hasta 30min desde el peak) ──');
  row('AC2 total', ac2);
  row('AC2', ac2, 'M1A');
  row('AC2', ac2, 'CIMA');
  console.log('  → Nuevas vs VAV:');
  row('  NEW2', n2);
  row('  NEW2', n2, 'M1A');
  row('  NEW2', n2, 'CIMA');

  console.log('\n── ACUMULADO cap=3 (hasta 45min desde el peak) ──');
  row('AC3 total', ac3);
  row('AC3', ac3, 'M1A');
  row('AC3', ac3, 'CIMA');
  console.log('  → Nuevas vs VAV:');
  row('  NEW3', n3);
  row('  NEW3', n3, 'M1A');
  row('  NEW3', n3, 'CIMA');

  console.log('\n── ACUMULADO cap=4 (hasta 1h desde el peak) ──');
  row('AC4 total', ac4);
  row('AC4', ac4, 'M1A');
  row('AC4', ac4, 'CIMA');
  console.log('  → Nuevas vs VAV:');
  row('  NEW4', n4);
  row('  NEW4', n4, 'M1A');
  row('  NEW4', n4, 'CIMA');

  console.log('\n══════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
