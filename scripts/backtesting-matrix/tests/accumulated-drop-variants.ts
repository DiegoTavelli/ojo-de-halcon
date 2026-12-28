/**
 * tests/accumulated-drop-variants.ts
 *
 * Exploración de variantes del detector ACUMULADO — SOLUSDT OOS.
 *
 * Baseline:
 *   A) VELA_A_VELA  — producción actual (265 señales, WR 84.5%)
 *   B) ACUMULADO    — mejor peak en ventana PEAK_LOOKBACK (933 señales, WR 79.0%)
 *
 * Variantes a probar (mismos gates S1 4h + slope 1h + Lupa CIMA V2):
 *
 *   V1 — min_velas ≥ 2
 *        Solo señales donde el drop tomó ≥2 velas desde el peak.
 *        Hipótesis: elimina overlap con VAV, deja solo las caídas graduales genuinas.
 *
 *   V2 — min_velas ≥ 2 + entry_rsi ≤ 52
 *        Al momento de entrar, RSI ya salió de la zona CIMA.
 *        Hipótesis: confirma que el precio se fue de verdad, no es ruido dentro del rango.
 *
 *   V3 — min_velas ≥ 2 + drop monotónico (sin rebote > 2pp entre velas)
 *        Ninguna vela intermedia entre peak y entry sube más de 2pp.
 *        Hipótesis: caída sostenida sin correcciones = señal institucional más limpia.
 *
 *   V4 — M1 ANCHOR (idea: marcar M1 y medir desde ese punto fijo)
 *        En lugar de buscar el mejor peak en la ventana, ancla el PRIMER peak válido
 *        y espera que la caída acumulada desde ESE punto exacto llegue a ≥5pp.
 *        Si el precio rebota sobre el peak → reset del anchor.
 *        Más parecido a cómo funciona producción: el M1 se marca y se sigue el precio.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/accumulated-drop-variants.ts
 */

import { fetchCandles } from '../framework/data/fetcher';

// ─── Constantes ───────────────────────────────────────────────────────────────

const SYMBOL    = 'SOLUSDT';
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();

const MS_1H  = 60 * 60_000;
const MS_4H  = 4 * 60 * 60_000;

const DROP_THRESHOLD = 5;  // pp — mismo en todos
const CIMA_ZONE_MIN  = 48;
const CIMA_ZONE_MAX  = 62;
const PEAK_LOOKBACK  = 8;  // velas 15m = 2h

const SL_ATR_MULT  = 0.20;
const MAX_BARS_15M = 192;

// Parámetro Var 3: rebote máximo permitido entre velas del drop
const MAX_BOUNCE_PP = 2.0;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Kline { ts: number; o: number; h: number; l: number; c: number; v: number; }

interface Signal {
  barIdx:      number;
  ts:          number;
  peakRsi:     number;
  peakBarIdx:  number;
  currentRsi:  number;
  drop:        number;
  velasDesde:  number;
  capitalRatio: number;
  lupaScore:   number;
  entry:       number;
  sl:          number;
  tp:          number;
  outcome:     'TP' | 'SL' | 'UNRESOLVED';
  pnlPct:      number;
}

// ─── Indicadores (idénticos al test anterior) ─────────────────────────────────

function calcRsiArray(closes: number[], period = 14): number[] {
  const r = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return r;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1]; if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  r[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    r[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return r;
}

function ema(v: number[], p: number): number[] {
  const k = 2/(p+1), o = [...v];
  for (let i = 1; i < v.length; i++) o[i] = v[i]*k + o[i-1]*(1-k);
  return o;
}

function calcImpulse(closes: number[]): 'BULL'|'BEAR'|'NEUTRAL' {
  if (closes.length < 35) return 'NEUTRAL';
  const e13 = ema(closes,13);
  const ml  = ema(closes,12).map((v,i)=>v-ema(closes,26)[i]);
  const h   = ml.map((v,i)=>v-ema(ml,9)[i]);
  const n   = closes.length-1;
  if (e13[n]>e13[n-1] && h[n]>h[n-1]) return 'BULL';
  if (e13[n]<e13[n-1] && h[n]<h[n-1]) return 'BEAR';
  return 'NEUTRAL';
}

function calcAtr14(klines: Kline[]): number {
  if (klines.length < 15) return 0;
  const sl = klines.slice(-15);
  let atr = sl[0].h - sl[0].l;
  for (let i = 1; i < sl.length; i++) {
    const tr = Math.max(sl[i].h-sl[i].l, Math.abs(sl[i].h-sl[i-1].c), Math.abs(sl[i].l-sl[i-1].c));
    atr = (atr*13+tr)/14;
  }
  return atr;
}

function lupacimaV2(rsi1h: number, drop: number): { score: number; capitalRatio: number } {
  let s = 0;
  if (rsi1h <= 40) s += 3; else if (rsi1h <= 50) s += 2; else if (rsi1h <= 60) s += 1;
  if (drop >= 8) s += 1;
  return { score: s, capitalRatio: s >= 3 ? 1.0 : s === 2 ? 0.75 : 0.50 };
}

function simOutcome(bars15m: Kline[], idx: number, entry: number, sl: number, tp: number): { outcome: 'TP'|'SL'|'UNRESOLVED'; pnlPct: number } {
  for (let k = 1; k <= MAX_BARS_15M && idx+k < bars15m.length; k++) {
    const b = bars15m[idx+k];
    if (b.h >= sl) return { outcome: 'SL', pnlPct: -Math.abs((sl-entry)/entry*100) };
    if (b.l <= tp) return { outcome: 'TP', pnlPct:  Math.abs((entry-tp)/entry*100) };
  }
  return { outcome: 'UNRESOLVED', pnlPct: 0 };
}

function buildSlTp(bars15m: Kline[], peakBarIdx: number, entryBarIdx: number, atr4h: number): { entry: number; sl: number; tp: number } | null {
  const entry  = bars15m[entryBarIdx].c;
  const m1High = bars15m[peakBarIdx].h;
  const slDist = Math.abs(m1High - entry) + atr4h * SL_ATR_MULT;
  const sl = entry + slDist;
  const tp = entry - slDist;
  if (sl <= entry || tp >= entry) return null;
  return { entry, sl, tp };
}

// ─── Lookups ──────────────────────────────────────────────────────────────────

function buildLookups(bars4h: Kline[], bars1h: Kline[]) {
  const s4h  = [...bars4h].sort((a,b)=>a.ts-b.ts);
  const s1h  = [...bars1h].sort((a,b)=>a.ts-b.ts);
  const r1h  = calcRsiArray(s1h.map(b=>b.c), 14);

  const get4hImpulse = (ts: number) => {
    const slot = Math.floor(ts/MS_4H)*MS_4H;
    const sub  = s4h.filter(b=>b.ts<=slot).slice(-35);
    return sub.length>=35 ? calcImpulse(sub.map(b=>b.c)) : 'NEUTRAL' as const;
  };
  const get4hAtr = (ts: number) => {
    const slot = Math.floor(ts/MS_4H)*MS_4H;
    return calcAtr14(s4h.filter(b=>b.ts<=slot).slice(-15));
  };
  const get1hRsi = (ts: number): number => {
    const slot = Math.floor(ts/MS_1H)*MS_1H;
    let best = -1;
    for (let i = s1h.length-1; i >= 0; i--) { if (s1h[i].ts<=slot) { best=i; break; } }
    return best>=0 ? r1h[best] : 50;
  };
  const get1hSlope = (ts: number): number|undefined => {
    const slot = Math.floor(ts/MS_1H)*MS_1H;
    let best = -1;
    for (let i = s1h.length-1; i >= 0; i--) { if (s1h[i].ts<=slot) { best=i; break; } }
    return best>=4 ? r1h[best]-r1h[best-4] : undefined;
  };
  return { get4hImpulse, get4hAtr, get1hRsi, get1hSlope };
}

interface Lookups {
  get4hImpulse: (ts:number)=>'BULL'|'BEAR'|'NEUTRAL';
  get4hAtr:     (ts:number)=>number;
  get1hRsi:     (ts:number)=>number;
  get1hSlope:   (ts:number)=>number|undefined;
}

function gatesOk(ts: number, peakRsi: number, h4win: number, L: Lookups): { ok: boolean; rsi1h: number } {
  if (h4win >= 3) return { ok: false, rsi1h: 0 };
  const inZone = peakRsi >= CIMA_ZONE_MIN && peakRsi < CIMA_ZONE_MAX;
  if (!inZone) return { ok: false, rsi1h: 0 };
  const s1 = L.get4hImpulse(ts);
  if (s1 !== 'BEAR') return { ok: false, rsi1h: 0 };
  const slope = L.get1hSlope(ts);
  if (slope !== undefined && slope >= 0) return { ok: false, rsi1h: 0 };
  return { ok: true, rsi1h: L.get1hRsi(ts) };
}

// ─── Detector A: VELA_A_VELA (baseline productivo) ───────────────────────────

function detectVAV(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  const out: Signal[] = [];
  const used = new Set<number>();
  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts = bars15m[i].ts;
    if (ts < OOS_START || ts > OOS_END) continue;
    const rCur = rsi[i], rPrev = rsi[i-1], rPrev2 = rsi[i-2];
    if (!(rPrev > rPrev2 && rPrev > rCur)) continue;
    const drop = rPrev - rCur;
    if (drop < DROP_THRESHOLD) continue;
    const h4w = Math.floor((ts % MS_4H)/MS_1H);
    const { ok, rsi1h } = gatesOk(ts, rPrev, h4w, L);
    if (!ok) continue;
    const pkIdx = i-1;
    if (used.has(pkIdx)) continue;
    used.add(pkIdx);
    const atr = L.get4hAtr(ts);
    const p = buildSlTp(bars15m, pkIdx, i, atr);
    if (!p) continue;
    const lupa = lupacimaV2(rsi1h, drop);
    const { outcome, pnlPct } = simOutcome(bars15m, i, p.entry, p.sl, p.tp);
    out.push({ barIdx:i, ts, peakRsi:rPrev, peakBarIdx:pkIdx, currentRsi:rCur, drop, velasDesde:1, ...lupa, ...p, outcome, pnlPct });
  }
  return out;
}

// ─── Shared: buscar mejor peak en ventana ────────────────────────────────────

function bestPeakInWindow(rsi: number[], currentIdx: number): { peakRsi: number; peakBarIdx: number } {
  let best = -Infinity, bestIdx = -1;
  for (let j = Math.max(16, currentIdx - PEAK_LOOKBACK); j < currentIdx; j++) {
    const rj = rsi[j];
    if (rj < CIMA_ZONE_MIN || rj >= CIMA_ZONE_MAX) continue;
    if (rsi[j-1]===undefined) continue;
    // Pico local: mayor o igual a vecinos
    const isPeak = rj >= rsi[j-1] && (j+1>=currentIdx || rj >= rsi[j+1]);
    if (!isPeak) continue;
    if (rj > best) { best = rj; bestIdx = j; }
  }
  return { peakRsi: best, peakBarIdx: bestIdx };
}

// ─── Detector B: ACUMULADO base (referencia del test anterior) ───────────────

function detectAcum(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  const out: Signal[] = [];
  const used = new Set<number>();
  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts = bars15m[i].ts;
    if (ts < OOS_START || ts > OOS_END) continue;
    if (rsi[i] >= rsi[i-1]) continue; // debe estar bajando
    const { peakRsi, peakBarIdx } = bestPeakInWindow(rsi, i);
    if (peakBarIdx === -1) continue;
    const drop = peakRsi - rsi[i];
    if (drop < DROP_THRESHOLD) continue;
    const h4w = Math.floor((ts % MS_4H)/MS_1H);
    const { ok, rsi1h } = gatesOk(ts, peakRsi, h4w, L);
    if (!ok || used.has(peakBarIdx)) continue;
    used.add(peakBarIdx);
    const atr = L.get4hAtr(ts);
    const p = buildSlTp(bars15m, peakBarIdx, i, atr);
    if (!p) continue;
    const lupa = lupacimaV2(rsi1h, drop);
    const { outcome, pnlPct } = simOutcome(bars15m, i, p.entry, p.sl, p.tp);
    out.push({ barIdx:i, ts, peakRsi, peakBarIdx, currentRsi:rsi[i], drop, velasDesde:i-peakBarIdx, ...lupa, ...p, outcome, pnlPct });
  }
  return out;
}

// ─── V1: min_velas ≥ 2 ───────────────────────────────────────────────────────

function detectV1(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  return detectAcum(bars15m, rsi, L).filter(s => s.velasDesde >= 2);
}

// ─── V2: min_velas ≥ 2 + entry_rsi ≤ 52 ─────────────────────────────────────

function detectV2(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  return detectAcum(bars15m, rsi, L).filter(s => s.velasDesde >= 2 && s.currentRsi <= 52);
}

// ─── V3: min_velas ≥ 2 + drop monotónico (rebote ≤ MAX_BOUNCE_PP) ────────────

function isMonotonic(rsi: number[], peakBarIdx: number, entryBarIdx: number): boolean {
  for (let j = peakBarIdx + 1; j < entryBarIdx; j++) {
    // Si una vela sube más de MAX_BOUNCE_PP respecto a la anterior → no monotónico
    if (rsi[j] - rsi[j-1] > MAX_BOUNCE_PP) return false;
  }
  return true;
}

function detectV3(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  return detectAcum(bars15m, rsi, L).filter(s =>
    s.velasDesde >= 2 &&
    isMonotonic(rsi, s.peakBarIdx, s.barIdx)
  );
}

// ─── V4: M1 ANCHOR — primer peak válido, seguimiento fijo ────────────────────
//
// Lógica:
//   - En cada tick, si no hay anchor activo, buscar pico local en zona CIMA
//   - Si se encuentra → anclar (guardar peakRsi, peakBarIdx, ts del anchor)
//   - Siguiente tick: si RSI sube por encima del anchor → reset
//   - Si drop acumulado desde anchor ≥ 5pp → señal
//
// Diferencia clave vs ACUMULADO: el anchor es el PRIMERO detectado, no el mejor.
// Esto modela el comportamiento productivo: M1 se marca una vez y se sigue desde ahí.

function detectV4(bars15m: Kline[], rsi: number[], L: Lookups): Signal[] {
  const out: Signal[] = [];

  // Estado del anchor (simula m1RsiExtreme en producción pero fijo al primer peak)
  let anchorRsi    = 0;
  let anchorBarIdx = -1;
  let anchorUsed   = false; // anchor ya disparó señal → esperar reset

  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts   = bars15m[i].ts;
    const rCur = rsi[i];
    const rPrev = rsi[i-1];

    // Si RSI subió sobre el anchor → reset (igual que M1_INVALIDATED en producción)
    if (anchorBarIdx !== -1 && rCur > anchorRsi) {
      anchorRsi = 0; anchorBarIdx = -1; anchorUsed = false;
    }

    // Si no hay anchor, buscar pico local en zona CIMA
    if (anchorBarIdx === -1) {
      const rPrev2 = rsi[i-2];
      const isPeak = rPrev > rPrev2 && rPrev > rCur;
      const inZone = rPrev >= CIMA_ZONE_MIN && rPrev < CIMA_ZONE_MAX;
      if (isPeak && inZone) {
        anchorRsi    = rPrev;
        anchorBarIdx = i - 1;
        anchorUsed   = false;
      }
    }

    if (anchorBarIdx === -1 || anchorUsed) continue;
    if (ts < OOS_START || ts > OOS_END) continue;

    const drop       = anchorRsi - rCur;
    const velasDesde = i - anchorBarIdx;

    // Requiere al menos 1 vela desde el anchor (no disparar en la misma vela del peak)
    if (velasDesde < 1) continue;
    if (drop < DROP_THRESHOLD) continue;
    if (rCur >= rPrev) continue; // debe estar bajando en este tick

    const h4w = Math.floor((ts % MS_4H)/MS_1H);
    const { ok, rsi1h } = gatesOk(ts, anchorRsi, h4w, L);
    if (!ok) continue;

    const atr = L.get4hAtr(ts);
    const p = buildSlTp(bars15m, anchorBarIdx, i, atr);
    if (!p) continue;

    const lupa = lupacimaV2(rsi1h, drop);
    const { outcome, pnlPct } = simOutcome(bars15m, i, p.entry, p.sl, p.tp);

    out.push({
      barIdx: i, ts, peakRsi: anchorRsi, peakBarIdx: anchorBarIdx,
      currentRsi: rCur, drop, velasDesde, ...lupa, ...p, outcome, pnlPct,
    });

    anchorUsed = true; // una señal por anchor
  }
  return out;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function stats(sigs: Signal[]) {
  const res  = sigs.filter(s => s.outcome !== 'UNRESOLVED');
  const tp   = res.filter(s => s.outcome === 'TP').length;
  const wr   = res.length ? (tp/res.length*100).toFixed(1) : '—';
  const avgD = sigs.length ? (sigs.reduce((a,s)=>a+s.drop,0)/sigs.length).toFixed(1) : '—';
  const avgV = sigs.length ? (sigs.reduce((a,s)=>a+s.velasDesde,0)/sigs.length).toFixed(1) : '—';

  const byR = (r: number) => {
    const g = res.filter(s=>s.capitalRatio===r);
    const t = g.filter(s=>s.outcome==='TP').length;
    return g.length ? `${(t/g.length*100).toFixed(0)}% n=${g.length}` : '—';
  };

  return { n: sigs.length, res: res.length, wr, tp, sl: res.length-tp, avgD, avgV,
    r100: byR(1.0), r075: byR(0.75), r050: byR(0.50) };
}

function printRow(label: string, s: ReturnType<typeof stats>) {
  console.log(`\n${label}`);
  console.log(`  n=${s.n}  resueltas=${s.res}  WR=${s.wr}%  (TP=${s.tp} SL=${s.sl})`);
  console.log(`  drop_avg=${s.avgD}pp  velas_avg=${s.avgV}`);
  console.log(`  Lupa: ratio=1.00 → ${s.r100}  |  ratio=0.75 → ${s.r075}  |  ratio=0.50 → ${s.r050}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nDescargando ${SYMBOL} OOS...`);
  const [bars15m, bars4h, bars1h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', OOS_START, OOS_END),
    fetchCandles(SYMBOL, '4h',  OOS_START - MS_4H*40, OOS_END),
    fetchCandles(SYMBOL, '1h',  OOS_START - MS_1H*100, OOS_END),
  ]);
  console.log(`  15m: ${bars15m.length} | 4h: ${bars4h.length} | 1h: ${bars1h.length}`);

  const L    = buildLookups(bars4h, bars1h);
  const rsi  = calcRsiArray(bars15m.map(b=>b.c), 14);

  console.log('\nEjecutando variantes...');
  const vav  = detectVAV(bars15m, rsi, L);
  const base = detectAcum(bars15m, rsi, L);
  const v1   = detectV1(bars15m, rsi, L);
  const v2   = detectV2(bars15m, rsi, L);
  const v3   = detectV3(bars15m, rsi, L);
  const v4   = detectV4(bars15m, rsi, L);

  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' VARIANTES ACCUMULATED DROP — SOLUSDT OOS 2024-06 → HOY');
  console.log('══════════════════════════════════════════════════════════════════');

  printRow('[A] VELA_A_VELA — baseline producción',                              stats(vav));
  printRow('[B] ACUMULADO base — mejor peak en ventana 8v (referencia)',         stats(base));
  printRow('[V1] ACUMULADO + min_velas ≥ 2',                                    stats(v1));
  printRow('[V2] ACUMULADO + min_velas ≥ 2 + entry_rsi ≤ 52',                  stats(v2));
  printRow('[V3] ACUMULADO + min_velas ≥ 2 + drop monotónico (rebote ≤ 2pp)',   stats(v3));
  printRow('[V4] M1 ANCHOR — primer peak, seguimiento fijo',                     stats(v4));

  // Señales exclusivas V4 (nueva mecánica)
  const v4Only = v4.filter(s => !vav.some(v => Math.abs(v.barIdx - s.barIdx) <= 2));
  const v4Exc  = stats(v4Only);
  console.log(`\n[V4 exclusivas — no en VAV] n=${v4Exc.n}  WR=${v4Exc.wr}%  drop_avg=${v4Exc.avgD}pp  velas_avg=${v4Exc.avgV}`);

  console.log('\n══════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
