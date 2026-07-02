/**
 * h108 — Gates de producción + combos S1+S2 — símbolo único
 *
 * DIFERENCIA CLAVE vs h106/h107:
 *   h106/h107 usaban sig.score >= N (Lupa genérica 0-6).
 *   h108 usa los gates de producción REALES de engine/gates.ts:
 *     M1A:  evaluateM1A(sig) — anchorFired + OB gate + rsi1h tiers
 *     CIMA: evaluateCIMA(sig, prevPeakRsi1h) — ANCHOR + slope + V3a score≥3
 *   Estos son los gates que generan WR ~74% en h70 (49 símbolos).
 *
 * VARIANTE SIN VETO ANCHOR (nueva — motivación):
 *   En producción se descartó VAV CIMA porque daba 53% WR vs ANCHOR ~74%.
 *   Pero ese 74% tenía look-forward bias: la entrada se registraba al precio
 *   del PICO M1 (sig.m1Bar), mientras el ANCHOR acumulaba caída en velas
 *   siguientes. El precio de entrada era irrealmente favorable.
 *   Al corregir: usamos sig.entryIdx (vela real de confirmación) para ambos.
 *   Con entrada causal correcta, VAV puede ser tan válido como ANCHOR.
 *   Este test compara los dos regímenes con el mismo simulador causal.
 *
 * PREGUNTA CENTRAL:
 *   Sobre la base de producción real, los combos S1+S2 de h107 (C4 CIMA / M3 M1A)
 *   ¿siguen siendo aditivos? ¿Y con VAV habilitado?
 *
 * SÍMBOLO: APTUSDT — mayor N en h106 (CIMA-OOS=152, M1A-OOS=128)
 *
 * COMBOS (mejores de h107):
 *   CIMA C4: s1_1h=BEAR + ema4hSlope=baja  (ΔEV +0.093 en h107)
 *   M1A  M3: tsiAbove=false + s1_1h=BEAR   (ΔEV +0.080 en h107)
 *
 * PARÁMETROS: ATR=0.30, LOCK=60%→BE, RR=1.5 CIMA / RR=1.0 M1A
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h108-gates-produccion-vs-combos.ts
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import type { Candle as Candle1m }              from '../../framework/indicators/index';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA }            from '../../framework/engine/gates';
import { computeCimaLupa }                      from '../../framework/engine/cima-lupa';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Configuración ────────────────────────────────────────────────────────────

const SYMBOL      = 'APTUSDT';
const FROM        = new Date('2024-06-01').getTime();
const IS_END      = new Date('2025-06-01').getTime();
const TO          = new Date('2026-06-30').getTime();
const CTX         = 90 * 86_400_000;

const ATR_MULT    = 0.30;
const RR_CIMA     = 1.5;
const RR_M1A      = 1.0;
const LOCK_PCT    = 0.60;   // 60% del TP → mover SL a BE
const MAX_BARS_1M = 96 * 15;

// ─── Helper: pico previo RSI 1h para gate CIMA ───────────────────────────────

function findPrevPeakRsi1h(
  b1h:    { ts: number }[],
  rsi1h:  number[],
  sigTs:  number,
  dir:    'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= sigTs) idx = i;
    else break;
  }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

// ─── Gate CIMA sin veto anchor ────────────────────────────────────────────────
//
// MOTIVACIÓN: el veto anchorFired === false fue validado con un bias de look-forward.
// La entrada en producción ocurría al precio del PICO M1 (sig.m1Bar), no al cierre
// de la vela confirmatoria (sig.entryIdx). Esto favorecía artificialmente al ANCHOR
// (entraba más tarde = precio ya más bajo para SHORT = SL más lejano = TP más fácil).
//
// En este test ambos modos (VAV y ANCHOR) usan sig.entryIdx para la entrada — causal.
// Sin ese bias el VAV puede ser igualmente válido. Esta función evalúa CIMA
// sin el filtro anchorFired, manteniendo todos los demás gates (slope + score V3a).

function evaluateCIMA_noAnchorVeto(
  sig:            RawSignal,
  prevPeakRsi1h?: number | null,
): { gate: boolean; score: number; tier: string } {
  // Gate slope RSI 1h — igual a producción (h39: +7-11pp OOS)
  if (sig.cimaSlopeOk === false) {
    return { gate: false, score: 0, tier: 'SLOPE_REJECTED' };
  }

  const rsi1h         = (sig.ctx1h as any)?.rsi ?? 50;
  const effectiveDrop = sig.effectiveDrop ?? 0;

  const lupa = computeCimaLupa(rsi1h, effectiveDrop, sig.dir, prevPeakRsi1h);

  // Mismo threshold que evaluateCIMA de producción: score >= 3 (no lupa.gate que usa 4)
  if (lupa.score < 3) {
    return { gate: false, score: lupa.score, tier: 'SCORE_BELOW_3' };
  }

  const tier = lupa.score >= 4 ? 'PREMIUM' : 'BASE';
  return { gate: true, score: lupa.score, tier };
}

// ─── Gate M1A sin veto VAV ────────────────────────────────────────────────────
//
// MOTIVACIÓN: igual que CIMA. evaluateM1A() actualmente permite VAV solo si
// rsi1hNorm <= 40 (VAV_RESCUE). Con entrada causal correcta (entryIdx), el resto
// de los VAV también merece evaluación. Mantenemos OB gate y rsi1h tiers.

function evaluateM1A_noAnchorVeto(sig: RawSignal): { gate: boolean; tier: string; rsi1hNorm: number } {
  const rsi1h  = (sig.ctx1h as any)?.rsi ?? 50;
  const rsi1hN = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;

  // Gate OB <0.5% — igual a producción
  if (sig.obDistPct !== undefined && sig.obDistPct < 0.5) {
    return { gate: false, tier: 'OB_REJECTED', rsi1hNorm: rsi1hN };
  }

  // Todos los rsi1h niveles ganan — sin veto anchor, sin veto VAV
  const tier =
    rsi1hN <= 45 ? 'T1'
    : rsi1hN <= 50 ? 'T2'
    : rsi1hN <= 55 ? 'T3'
    : 'T4';

  return { gate: true, tier, rsi1hNorm: rsi1hN };
}

// ─── Combos S1+S2 a evaluar ───────────────────────────────────────────────────

interface ComboSpec {
  id:    string;
  mech:  'CIMA' | 'M1A';
  label: string;
  test:  (sig: RawSignal) => boolean;
}

const COMBOS: ComboSpec[] = [
  {
    id:    'C4',
    mech:  'CIMA',
    label: 's1_1h=BEAR+ema4hSlope=baja',
    test:  (s) => (s.ctx1h as any).s1 === 'BEAR' && (s.ctx4h as any).ema4hSlope < 0,
  },
  {
    id:    'M3',
    mech:  'M1A',
    label: 'tsiAbove=false+s1_1h=BEAR',
    // tsiAboveSignal = true cuando TSI > tsiSignal (momentum positivo)
    // Queremos tsiAboveSignal === false: momentum negativo confirmado
    test:  (s) => (s.ctx1h as any).tsiAboveSignal === false && (s.ctx1h as any).s1 === 'BEAR',
  },
];

// ─── Simulador 1m con LOCK (usa array precargado) ────────────────────────────
//
// INVARIANTE DE CAUSALIDAD: para cada señal solo se ven barras 1m con
// ts >= entryTs. Esto es exactamente lo que haría fetch1mWindow por señal.
// El array precargado contiene todo el período — el slice por timestamp
// no cambia qué datos son visibles, solo cómo se accede a ellos.

function simulate1mFromCache(
  all1m:      Candle1m[],
  entryTs:    number,
  entryPrice: number,
  dir:        'SHORT' | 'LONG',
  slPct:      number,
  tpPct:      number,
): 'TP' | 'SL' | 'BE' | 'OPEN' {
  const toTs    = entryTs + MAX_BARS_1M * 60_000;  // ventana = MAX_BARS_1M minutos
  const slAbs   = entryPrice * slPct / 100;
  const tpAbs   = entryPrice * tpPct / 100;
  const slPrice = dir === 'SHORT' ? entryPrice + slAbs : entryPrice - slAbs;
  const tpPrice = dir === 'SHORT' ? entryPrice - tpAbs : entryPrice + tpAbs;
  const lockPrice = dir === 'SHORT'
    ? entryPrice - tpAbs * LOCK_PCT
    : entryPrice + tpAbs * LOCK_PCT;

  // Slice causal: solo barras dentro de la ventana de este trade
  const bars = all1m.filter(b => b.ts >= entryTs && b.ts <= toTs);
  if (!bars.length) return 'OPEN';

  let beActive = false;
  for (const bar of bars) {
    if (!beActive) {
      const lockHit = dir === 'SHORT' ? bar.l <= lockPrice : bar.h >= lockPrice;
      if (lockHit) beActive = true;
    }
    const slNow = beActive ? entryPrice : slPrice;
    const slHit = dir === 'SHORT' ? bar.h >= slNow  : bar.l <= slNow;
    const tpHit = dir === 'SHORT' ? bar.l <= tpPrice : bar.h >= tpPrice;
    if (tpHit) return 'TP';
    if (slHit) return beActive ? 'BE' : 'SL';
  }
  return 'OPEN';
}

// ─── Acumulador ───────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; be: number; }
const newB = (): Bucket => ({ tp: 0, sl: 0, be: 0 });
const n    = (b: Bucket) => b.tp + b.sl + b.be;
const wr   = (b: Bucket) => n(b) ? ((b.tp / n(b)) * 100).toFixed(1) + '%' : '-';
const ev   = (b: Bucket, rr: number) => {
  if (!n(b)) return '-';
  return (b.tp / n(b) * rr - b.sl / n(b)).toFixed(3);
};

function add(b: Bucket, r: 'TP' | 'SL' | 'BE' | 'OPEN') {
  if (r === 'TP') b.tp++;
  else if (r === 'SL') b.sl++;
  else if (r === 'BE') b.be++;
}

// ─── Estructura de resultados ─────────────────────────────────────────────────

interface VariantBuckets {
  IS:  Bucket;
  OOS: Bucket;
}

interface MechResults {
  prod:         VariantBuckets;   // gate producción (ANCHOR-only CIMA, VAV_RESCUE M1A)
  noAnchorVeto: VariantBuckets;   // gate sin veto anchor — entrada causal igual para todos
  comboOnProd:         Record<string, VariantBuckets>;
  comboOnNoAnchor:     Record<string, VariantBuckets>;
}

function newVariant(): VariantBuckets { return { IS: newB(), OOS: newB() }; }
function newMech(cids: string[]): MechResults {
  return {
    prod:             newVariant(),
    noAnchorVeto:     newVariant(),
    comboOnProd:      Object.fromEntries(cids.map(id => [id, newVariant()])),
    comboOnNoAnchor:  Object.fromEntries(cids.map(id => [id, newVariant()])),
  };
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log('═'.repeat(80));
  console.log(` h108 — Gates producción + sin-anchor-veto + combos S1+S2 — ${SYMBOL}`);
  console.log('═'.repeat(80));
  console.log(` IS: 2024-06→2025-06 | OOS: 2025-06→2026-06`);
  console.log(` ATR=${ATR_MULT} | LOCK=60%→BE | RR CIMA=${RR_CIMA} / M1A=${RR_M1A}`);
  console.log(` PROD:          CIMA=ANCHOR+slope+V3a≥3 | M1A=ANCHOR+OB+rsi1h (VAV_RESCUE si rsi1hN≤40)`);
  console.log(` NO_ANCHOR_VETO: CIMA=slope+V3a≥3 (VAV+ANCHOR) | M1A=OB+rsi1h (todos los VAV)`);
  console.log('');

  process.stdout.write(`  [${SYMBOL}] cargando datos 15m/4h/1h...`);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - CTX, TO);
  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO);
  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);
  const rsi1hArr = calcWilderRsi(bars1h.map((b: Candle) => b.c));
  process.stdout.write(' ✓\n');

  // Precarga 1m — todos los meses del período de simulación (2024-06 → 2026-06 + ventana máxima)
  // Equivalente exacto a llamar fetch1mWindow por señal: mismos archivos de caché,
  // misma lógica de filtrado. El slice por [entryTs, entryTs+ventana] garantiza causalidad.
  process.stdout.write(`  [${SYMBOL}] precargando datos 1m (${Math.round((TO - FROM) / 86_400_000)}d)...`);
  const toWith1mWindow = TO + MAX_BARS_1M * 60_000;
  const all1m = await fetch1mWindow(SYMBOL, FROM, toWith1mWindow);
  all1m.sort((a, b) => a.ts - b.ts);
  process.stdout.write(` ✓ (${all1m.length.toLocaleString()} barras 1m)\n`);

  const allSigs = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
  console.log(`  Señales escaneadas: ${allSigs.length}\n`);

  const results: Record<'CIMA' | 'M1A', MechResults> = {
    CIMA: newMech(['C4']),
    M1A:  newMech(['M3']),
  };

  let nOpen = 0;

  for (const sig of allSigs) {
    const mech   = sig.mechanism;
    const period = sig.ts < IS_END ? 'IS' : 'OOS';

    // Evaluamos los dos regímenes de gate
    let gateProd   = false;
    let gateNoAnch = false;
    const prevPeak = mech === 'CIMA'
      ? findPrevPeakRsi1h(bars1h, rsi1hArr, sig.ts, sig.dir)
      : null;

    if (mech === 'CIMA') {
      gateProd   = evaluateCIMA(sig, prevPeak).gate;
      gateNoAnch = evaluateCIMA_noAnchorVeto(sig, prevPeak).gate;
    } else {
      gateProd   = evaluateM1A(sig).gate;
      gateNoAnch = evaluateM1A_noAnchorVeto(sig).gate;
    }

    // Si ninguno aprueba, saltar
    if (!gateProd && !gateNoAnch) continue;

    // ATR / SL / TP — entrada causal: cierre de entryIdx (igual para ambos regímenes)
    const entryBar = bars15m[sig.entryIdx];
    if (!entryBar) { nOpen++; continue; }
    const entryPrice = entryBar.c;

    const prevSlice = bars15m.slice(Math.max(0, sig.entryIdx - 15), sig.entryIdx);
    const trs = prevSlice.map((b, i) => {
      const prev = prevSlice[i - 1];
      return prev
        ? Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c))
        : b.h - b.l;
    });
    const atr = trs.reduce((s, v) => s + v, 0) / (trs.length || 1);

    // SL desde pico estructural m1Bar (SHORT: encima del high del pico)
    const m1Price   = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const slDistAbs = Math.abs(m1Price - entryPrice) + atr * ATR_MULT;
    const slPct     = Math.max((slDistAbs / entryPrice) * 100, 0.3);
    const rr        = mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const tpPct     = slPct * rr;

    const simResult = simulate1mFromCache(all1m, entryBar.ts, entryPrice, sig.dir, slPct, tpPct);
    if (simResult === 'OPEN') { nOpen++; continue; }

    const r   = results[mech];
    const cid = mech === 'CIMA' ? 'C4' : 'M3';

    if (gateProd) {
      add(r.prod[period], simResult);
      if (COMBOS.find(c => c.id === cid)!.test(sig)) {
        add(r.comboOnProd[cid][period], simResult);
      }
    }

    if (gateNoAnch) {
      add(r.noAnchorVeto[period], simResult);
      if (COMBOS.find(c => c.id === cid)!.test(sig)) {
        add(r.comboOnNoAnchor[cid][period], simResult);
      }
    }
  }

  console.log(`  nOpen (sin datos 1m): ${nOpen}\n`);

  // ── Output ─────────────────────────────────────────────────────────────────
  for (const mech of ['CIMA', 'M1A'] as const) {
    const rr   = mech === 'CIMA' ? RR_CIMA : RR_M1A;
    const r    = results[mech];
    const cid  = mech === 'CIMA' ? 'C4' : 'M3';
    const combo = COMBOS.find(c => c.id === cid)!;

    const row = (label: string, v: VariantBuckets) => {
      const isN = n(v.IS); const ooN = n(v.OOS);
      console.log(
        ` ${label.padEnd(34)}` +
        ` IS  n=${String(isN).padStart(3)} WR=${wr(v.IS).padStart(5)} EV=${ev(v.IS, rr).padStart(6)}` +
        `   OOS n=${String(ooN).padStart(3)} WR=${wr(v.OOS).padStart(5)} EV=${ev(v.OOS, rr).padStart(6)}`
      );
    };

    console.log(`══ ${mech} ${'═'.repeat(73)}`);
    row('PROD (anchor-only)',          r.prod);
    row(`+${cid} sobre PROD`,          r.comboOnProd[cid]);
    console.log(` ${'·'.repeat(78)}`);
    row('NO_ANCHOR_VETO (VAV+ANCHOR)', r.noAnchorVeto);
    row(`+${cid} sobre NO_ANCHOR`,     r.comboOnNoAnchor[cid]);
    console.log('');
  }

  console.log('─── Guía de lectura ─────────────────────────────────────────────────────────');
  console.log(' PROD:          replicación exacta de producción actual (engine/gates.ts)');
  console.log(' NO_ANCHOR_VETO: mismo score/slope gate, pero VAV no vetado — entrada causal');
  console.log(' Si WR(NO_ANCHOR_VETO) ≈ WR(PROD) → el veto anchor era bias, no edge real');
  console.log(' Si WR(NO_ANCHOR_VETO) < WR(PROD)  → el anchor sí discrimina señales de calidad');
  console.log(` EV CIMA RR=${RR_CIMA}: break-even WR ≈ 40% | EV M1A RR=${RR_M1A}: break-even ≈ 50%`);
})();
