/**
 * tests/test-profit/h19-campaign-rearm.ts
 *
 * Validación de campaña completa: M1-A/B (Trade 1) + re-arme + siguiente oportunidad.
 *
 * Pregunta central:
 *   Si después de una entrada M1-A/B dejamos el sistema escuchando (cooldown corto),
 *   ¿qué detecta en las siguientes 8h y cuál es el WR de esa segunda entrada?
 *   ¿Vale la pena el re-arme? ¿La segunda entrada es independiente de la primera?
 *
 * Diseño de campaña:
 *   Trade 1: entrada M1c del Peak1 (score ≥7, igual que producción)
 *   Re-arme: skip 30min (2 velas 15m) — cooldown mínimo anti-colisión
 *   Guard: lastEvaluatedPeakRsi = peak1Rsi (no re-entra el mismo pico)
 *
 *   Forward scan 8h buscando Trade 2 via cualquiera de estos paths:
 *     Path A — nuevo M1-A: RSI ≥60, nuevo pico más bajo que peak1,
 *               cae ≥5pp, rsi1h <55 (mismo gate 1h que producción)
 *     Path C — Mec C: RSI bajó ≤48 post-peak1, luego peak2 en [52,60) < peak1
 *
 *   Métricas:
 *     1. Frecuencia: ¿cuántos Trade 1 generan Trade 2? ¿Por qué path?
 *     2. WR Trade 1 vs WR Trade 2 (independiente por path)
 *     3. Correlación: cuando T1 gana, ¿T2 gana más? ¿Son independientes?
 *     4. Recuperación: cuando T1 pierde (SL), ¿T2 recupera?
 *     5. EV de campaña (T1 + T2 si aparece)
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h19-campaign-rearm.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { calcWilderRsi } from '../../framework/indicators/index';
import type { BarContext4h, BarContext1h } from '../../framework/data/context-builder';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT  = 0.20;
const SL_FLOOR      = 0.5;

const REARM_BARS    = 2;    // 2 × 15m = 30min cooldown mínimo anti-colisión
const MAX_FWD_BARS  = 32;   // 8h máximo de escucha post-entrada
const DROP_THRESHOLD = 48;  // RSI debe bajar a ≤48 para validar drop en Mec C
const RSI1H_GATE    = 55;   // rsi1h < 55 para trades en zona de calidad

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number): boolean {
  return score >= (rsi1h < 55 ? 5 : 7);
}

interface Bucket { n: number; wins: number; sumSl: number; }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

// ─── Tipos ────────────────────────────────────────────────────────────────────

type T2Path = 'NEW_M1A' | 'MEC_C';

interface CampaignRecord {
  // Trade 1
  t1Win:   boolean;
  t1Sl:    number;
  t1Score: number;
  ts:      number;
  isOos:   boolean;
  peak1Rsi: number;

  // Trade 2 (si existe)
  t2Found: boolean;
  t2Path?: T2Path;
  t2Win?:  boolean;
  t2Sl?:   number;
  t2HoursAfter?: number;
  t2Rsi1h?: number;
}

// ─── Detección forward de Trade 2 ────────────────────────────────────────────

/**
 * Después del Peak1 (m1Idx), escanea forward buscando la siguiente oportunidad.
 * Respeta lastEvaluatedPeakRsi: no puede re-entrar el mismo pico o uno más fuerte.
 *
 * Returns el índice y path del Trade 2 si se encuentra.
 */
function findTrade2(
  m1Idx:     number,
  peak1Rsi:  number,
  rsi15m:    number[],
  bars15m:   { ts: number; h: number; l: number; c: number; o: number }[],
  map1h:     Map<number, BarContext1h>,
): { idx: number; path: T2Path; rsi1h: number } | null {

  const startIdx  = m1Idx + REARM_BARS + 1; // skip 30min cooldown
  const limit     = Math.min(m1Idx + MAX_FWD_BARS, rsi15m.length - 2);
  let dropValidated = false;

  for (let i = startIdx; i <= limit; i++) {
    const r    = rsi15m[i];
    const prev = rsi15m[i - 1];
    const next = rsi15m[i + 1];
    if (isNaN(r) || isNaN(prev) || isNaN(next)) continue;

    // Validar drop ≤48 post-Peak1 (necesario para Mec C)
    if (!dropValidated && r <= DROP_THRESHOLD) dropValidated = true;

    const isLocalPeak = r > prev && r > next;
    if (!isLocalPeak) continue;

    // rsi1h en este momento
    const bar = bars15m[i];
    const ctx1h = getRsi1h(bar?.ts ?? 0, map1h);
    const rsi1h = ctx1h ?? 50;

    // ── Path A: nuevo M1-A ────────────────────────────────────────────────
    // Pico ≥60, más bajo que peak1 (lastEvaluatedPeakRsi guard),
    // cae ≥5pp en la vela siguiente, rsi1h < RSI1H_GATE
    const isNewM1A =
      r >= 60 &&
      r < peak1Rsi &&            // más bajo que Peak1 — guard aplicado
      prev - r >= 5 ||           // ya declinó ≥5pp al momento de detección
      (r >= 60 && r < peak1Rsi && rsi15m[i + 1] !== undefined && r - rsi15m[i + 1] >= 5);

    // Corrección: revisar correctamente el patrón (prevPrev, prev=pico, current=confirma)
    const prevPrev = rsi15m[i - 2] ?? 0;
    const isM1APattern =
      r >= 60 &&
      r < peak1Rsi &&            // guard: no re-entra pico igual o más fuerte
      r > prevPrev &&            // era creciente antes del pico
      next < r &&                // confirmación de decline
      r - next >= 5 &&           // drop ≥5pp
      rsi1h < RSI1H_GATE;        // contexto 1h favorable

    if (isM1APattern) {
      return { idx: i, path: 'NEW_M1A', rsi1h };
    }

    // ── Path C: Mec C (Cardwell NR) ───────────────────────────────────────
    // Drop validado ≤48, Peak2 en [52,60) más bajo que Peak1
    if (dropValidated && r >= 52 && r < 60 && r < peak1Rsi) {
      return { idx: i, path: 'MEC_C', rsi1h };
    }
  }

  return null;
}

function getRsi1h(barTs: number, map1h: Map<number, BarContext1h>): number | null {
  if (!barTs) return null;
  // Buscar el contexto 1h más reciente ≤ barTs
  let best: number | null = null;
  let bestTs = -Infinity;
  for (const [ts, ctx] of map1h) {
    if (ts <= barTs && ts > bestTs) {
      bestTs = ts;
      best = ctx.rsi;
    }
  }
  return best;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H19 — Campaña completa: M1-A/B + re-arme 30min + Trade 2');
  console.log(' ¿Qué detecta el sistema después de la primera entrada?');
  console.log(' Paths: nuevo M1-A (≥60) y Mec C ([52,60) post-drop)');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  const campaigns: CampaignRecord[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter(s => {
      if (s.m1Rsi < 55 || s.m1Rsi >= 60) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let nT1 = 0, nT2 = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi)) continue;

        // ── Trade 1 ────────────────────────────────────────────────────────
        const sim1 = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (sim1.result === 'OPEN') continue;

        const t1Win = sim1.result === 'TP';
        const t1Sl  = Math.max(sim1.slDistPct, SL_FLOOR);
        const isOos = sig.ts >= FROM_OOS;
        nT1++;

        // ── Buscar Trade 2 (re-arme 30min + scan 8h) ─────────────────────
        const t2 = findTrade2(sig.m1Idx, sig.m1Rsi, rsi15m, bars15m, map1h);

        if (!t2) {
          campaigns.push({
            t1Win, t1Sl, t1Score: ft.lupaScoreV3,
            ts: sig.ts, isOos, peak1Rsi: sig.m1Rsi,
            t2Found: false,
          });
          continue;
        }

        nT2++;
        const hoursAfter = (t2.idx - sig.m1Idx) * 0.25;

        // Simular Trade 2 desde el Peak2 detectado
        const sim2 = simulateTrade(
          { ...sig, m1Idx: t2.idx, ts: bars15m[t2.idx]?.ts * 1000 ?? sig.ts },
          bars15m,
          { atrMult: SIM_ATR_MULT },
        );

        if (sim2.result === 'OPEN') {
          campaigns.push({
            t1Win, t1Sl, t1Score: ft.lupaScoreV3,
            ts: sig.ts, isOos, peak1Rsi: sig.m1Rsi,
            t2Found: false, // no cerró en ventana
          });
          continue;
        }

        campaigns.push({
          t1Win, t1Sl, t1Score: ft.lupaScoreV3,
          ts: sig.ts, isOos, peak1Rsi: sig.m1Rsi,
          t2Found: true,
          t2Path: t2.path,
          t2Win: sim2.result === 'TP',
          t2Sl: Math.max(sim2.slDistPct, SL_FLOOR),
          t2HoursAfter: hoursAfter,
          t2Rsi1h: t2.rsi1h,
        });
      }
    }

    const pct = nT1 > 0 ? ((nT2 / nT1) * 100).toFixed(0) : '0';
    console.log(`T1=${nT1}  T2=${nT2} (${pct}%)`);
  }

  const withT2 = campaigns.filter(c => c.t2Found);
  const noT2   = campaigns.filter(c => !c.t2Found);

  // ─── 1. Frecuencia y distribución de paths ────────────────────────────────

  const t2M1A = withT2.filter(c => c.t2Path === 'NEW_M1A');
  const t2MecC = withT2.filter(c => c.t2Path === 'MEC_C');

  console.log('\n' + '─'.repeat(72));
  console.log('\n── 1. FRECUENCIA Y PATHS\n');
  console.log(`  Trade 1 analizados:          ${campaigns.length}`);
  console.log(`  Con Trade 2 en 8h:           ${withT2.length} (${(withT2.length/campaigns.length*100).toFixed(1)}%)`);
  console.log(`    → Path nuevo M1-A (≥60):   ${t2M1A.length} (${(t2M1A.length/campaigns.length*100).toFixed(1)}% del total)`);
  console.log(`    → Path Mec C ([52,60)):     ${t2MecC.length} (${(t2MecC.length/campaigns.length*100).toFixed(1)}% del total)`);
  console.log(`  Sin Trade 2:                 ${noT2.length} (${(noT2.length/campaigns.length*100).toFixed(1)}%)`);

  // ─── 2. WR independiente por path ─────────────────────────────────────────

  console.log('\n── 2. WR INDEPENDIENTE POR PATH\n');
  console.log('  Path          N      WR      EV          IS      OOS     IS-OOS');
  console.log('  ' + '─'.repeat(68));

  function wrByPath(records: CampaignRecord[], useT2: boolean) {
    const bAll = mk(), bIS = mk(), bOOS = mk();
    for (const r of records) {
      const win = useT2 ? r.t2Win! : r.t1Win;
      const sl  = useT2 ? r.t2Sl!  : r.t1Sl;
      add(bAll, sl, win);
      r.isOos ? add(bOOS, sl, win) : add(bIS, sl, win);
    }
    const diff = wrN(bIS) - wrN(bOOS);
    const stab = Math.abs(diff) < 5 ? '✓' : Math.abs(diff) < 10 ? '~' : '✗';
    return { bAll, bIS, bOOS, diff, stab };
  }

  const t1Stats   = wrByPath(campaigns, false);
  const t2AllSt   = wrByPath(withT2, true);
  const t2M1ASt   = wrByPath(t2M1A, true);
  const t2MecCSt  = wrByPath(t2MecC, true);

  const fmt = (b: Bucket, bIS: Bucket, bOOS: Bucket, diff: number, stab: string) =>
    `${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ${wr(bIS).padStart(6)}  ${wr(bOOS).padStart(6)}  ${stab} ${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp`;

  console.log(`  Trade 1 (base)   ${fmt(t1Stats.bAll, t1Stats.bIS, t1Stats.bOOS, t1Stats.diff, t1Stats.stab)}`);
  console.log(`  Trade 2 (todos)  ${fmt(t2AllSt.bAll, t2AllSt.bIS, t2AllSt.bOOS, t2AllSt.diff, t2AllSt.stab)}`);
  console.log(`  T2 nuevo M1-A    ${fmt(t2M1ASt.bAll, t2M1ASt.bIS, t2M1ASt.bOOS, t2M1ASt.diff, t2M1ASt.stab)}`);
  console.log(`  T2 Mec C         ${fmt(t2MecCSt.bAll, t2MecCSt.bIS, t2MecCSt.bOOS, t2MecCSt.diff, t2MecCSt.stab)}`);

  // ─── 3. Correlación T1 vs T2 — ¿son independientes? ─────────────────────

  console.log('\n── 3. CORRELACIÓN T1 vs T2 (independencia estadística)\n');
  console.log('  T1 resultado   N      WR del T2');
  console.log('  ' + '─'.repeat(40));

  const t1WinT2   = withT2.filter(c => c.t1Win);
  const t1LoseT2  = withT2.filter(c => !c.t1Win);
  const bT2givenT1Win  = mk(); t1WinT2.forEach(c => add(bT2givenT1Win, c.t2Sl!, c.t2Win!));
  const bT2givenT1Lose = mk(); t1LoseT2.forEach(c => add(bT2givenT1Lose, c.t2Sl!, c.t2Win!));

  console.log(`  T1 ganó         ${String(bT2givenT1Win.n).padStart(5)}  WR T2=${wr(bT2givenT1Win)}`);
  console.log(`  T1 perdió       ${String(bT2givenT1Lose.n).padStart(5)}  WR T2=${wr(bT2givenT1Lose)}`);

  const corrDiff = wrN(bT2givenT1Win) - wrN(bT2givenT1Lose);
  const indep = Math.abs(corrDiff) < 5
    ? '✓ Independientes (delta <5pp)'
    : Math.abs(corrDiff) < 10
      ? '~ Débil correlación'
      : `✗ Correlacionados (+${corrDiff.toFixed(1)}pp)`;
  console.log(`\n  Diagnóstico: ${indep}`);

  // ─── 4. Recuperación: T1 SL → T2 recupera? ───────────────────────────────

  console.log('\n── 4. RECUPERACIÓN: cuando T1 pierde, ¿T2 compensa?\n');

  const t1LoseWithT2 = withT2.filter(c => !c.t1Win);
  let campaignBreakEven = 0, campaignWin = 0, campaignLoss = 0;
  for (const c of t1LoseWithT2) {
    const netEv = (c.t2Win ? c.t2Sl! : -c.t2Sl!) - c.t1Sl;
    if (netEv > 0) campaignWin++;
    else if (Math.abs(netEv) < 0.1) campaignBreakEven++;
    else campaignLoss++;
  }
  console.log(`  T1 perdió con T2 disponible: ${t1LoseWithT2.length}`);
  console.log(`    T2 recupera (campaña neta +): ${campaignWin} (${t1LoseWithT2.length > 0 ? (campaignWin/t1LoseWithT2.length*100).toFixed(0) : 0}%)`);
  console.log(`    Campaña break-even:           ${campaignBreakEven}`);
  console.log(`    Doble pérdida:                ${campaignLoss} (${t1LoseWithT2.length > 0 ? (campaignLoss/t1LoseWithT2.length*100).toFixed(0) : 0}%)`);

  // ─── 5. WR T2 por timing ──────────────────────────────────────────────────

  console.log('\n── 5. WR T2 POR TIMING (horas después del T1)\n');
  console.log('  Horas      N      WR      EV       Path M1A  Path MecC');
  console.log('  ' + '─'.repeat(60));

  const timings = [
    { label: '0.5-2h', min: 0.4, max: 2 },
    { label: '2-4h',   min: 2,   max: 4 },
    { label: '4-6h',   min: 4,   max: 6 },
    { label: '6-8h',   min: 6,   max: 8 },
  ];
  for (const t of timings) {
    const recs = withT2.filter(c => c.t2HoursAfter! >= t.min && c.t2HoursAfter! < t.max);
    const b = mk(); recs.forEach(c => add(b, c.t2Sl!, c.t2Win!));
    const nM1A  = recs.filter(r => r.t2Path === 'NEW_M1A').length;
    const nMecC = recs.filter(r => r.t2Path === 'MEC_C').length;
    console.log(`  ${t.label.padEnd(10)} ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}   M1A=${nM1A}  MecC=${nMecC}`);
  }

  // ─── 6. EV de campaña ─────────────────────────────────────────────────────

  console.log('\n── 6. EV DE CAMPAÑA (T1 + T2 cuando existe)\n');

  let sumEvCampaign = 0, nCamp = 0;
  for (const c of campaigns) {
    const ev1 = (c.t1Win ? c.t1Sl : -c.t1Sl);
    const ev2 = c.t2Found ? (c.t2Win ? c.t2Sl! : -c.t2Sl!) : 0;
    sumEvCampaign += ev1 + ev2;
    nCamp++;
  }
  const avgEvCampaign = nCamp > 0 ? sumEvCampaign / nCamp : 0;

  let sumEvT1Only = 0;
  for (const c of campaigns) sumEvT1Only += (c.t1Win ? c.t1Sl : -c.t1Sl);
  const avgEvT1 = campaigns.length > 0 ? sumEvT1Only / campaigns.length : 0;

  console.log(`  EV promedio solo T1:          ${avgEvT1 >= 0 ? '+' : ''}${avgEvT1.toFixed(4)}%`);
  console.log(`  EV promedio campaña (T1+T2):  ${avgEvCampaign >= 0 ? '+' : ''}${avgEvCampaign.toFixed(4)}%`);
  console.log(`  Mejora por re-arme:           ${(avgEvCampaign - avgEvT1) >= 0 ? '+' : ''}${(avgEvCampaign - avgEvT1).toFixed(4)}%`);

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESUMEN EJECUTIVO\n');

  const freqT2 = (withT2.length / campaigns.length * 100).toFixed(1);
  const wrT1   = wrN(t1Stats.bAll);
  const wrT2   = wrN(t2AllSt.bAll);
  const isIndep = Math.abs(corrDiff) < 5;

  console.log(`  Trade 1 WR:             ${wrT1.toFixed(1)}%`);
  console.log(`  Trade 2 frecuencia:     ${freqT2}% de los T1 generan T2`);
  console.log(`  Trade 2 WR (global):    ${wrT2.toFixed(1)}%`);
  console.log(`  Trade 2 WR M1-A path:   ${wrN(t2M1ASt.bAll).toFixed(1)}%`);
  console.log(`  Trade 2 WR Mec C path:  ${wrN(t2MecCSt.bAll).toFixed(1)}%`);
  console.log(`  Independencia T1-T2:    ${isIndep ? '✓' : '✗'} (delta ${corrDiff.toFixed(1)}pp)`);
  console.log(`  EV mejora con re-arme:  ${(avgEvCampaign - avgEvT1) >= 0 ? '+' : ''}${(avgEvCampaign - avgEvT1).toFixed(4)}%`);

  const decision =
    wrT2 >= 65 && isIndep && parseFloat(freqT2) >= 20
      ? '✅ RE-ARME JUSTIFICADO — implementar cooldown 30min + re-arme automático'
      : wrT2 >= 60 && parseFloat(freqT2) >= 15
        ? '⚠️  RE-ARME MARGINAL — considerar filtro rsi1h<55 adicional en T2'
        : '❌ RE-ARME NO JUSTIFICADO — mantener arquitectura actual';

  console.log(`\n  ${decision}`);
  console.log('\n' + '═'.repeat(72) + '\n');
}

run().catch(console.error);
