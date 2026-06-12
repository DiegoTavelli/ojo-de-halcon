/**
 * test-profit/h4-session-analysis.ts
 *
 * H4 — Análisis de WR, N y EV por sesión horaria UTC
 *
 * Hipótesis (evidencia empírica crypto 2024-2026):
 *   Crypto tiene patrones de sesión INVERTIDOS vs equities.
 *   Europa (06-13 UTC) muestra mayor volatilidad y momentum.
 *   Si WR varía significativamente por sesión → es edge directo:
 *     - Filtrar señales en sesiones con WR baja
 *     - Aumentar capital en sesiones con WR alta
 *
 * Sesiones (UTC):
 *   Asia   : 00:00 – 07:59 UTC  (ART: 21:00 – 04:59)
 *   Europa : 08:00 – 15:59 UTC  (ART: 05:00 – 12:59)
 *   EEUU   : 16:00 – 23:59 UTC  (ART: 13:00 – 20:59)
 *
 * Reporta por sesión:
 *   N | WR | EV | avgSL | ΔWR_vs_global | significancia estadística
 *
 * También: breakdown por sesión × dirección (SHORT / LONG)
 *          breakdown por sesión × mecanismo (A / B)
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h4-session-analysis.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SIM_ATR_MULT = 0.20;
const SL_FLOOR    = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Sesiones UTC ────────────────────────────────────────────────────────────
type Session = 'ASIA' | 'EUROPA' | 'EEUU';

function getSession(ts: number): Session {
  const hour = new Date(ts).getUTCHours();
  if (hour < 8)  return 'ASIA';
  if (hour < 16) return 'EUROPA';
  return 'EEUU';
}

// ─── Tipos ───────────────────────────────────────────────────────────────────
interface TradeSample {
  session:   Session;
  dir:       'SHORT' | 'LONG';
  mec:       'A' | 'B';
  slDistPct: number;
  result:    'TP' | 'SL';
  symIdx:    number;  // índice del símbolo para análisis cross-symbol
  hourUTC:   number;
}

interface Bucket {
  n:    number;
  wins: number;
  sumSl: number;
}
const mk = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const addSample = (b: Bucket, sl: number, win: boolean) => {
  b.n++; b.sumSl += sl; if (win) b.wins++;
};
const wr  = (b: Bucket) => b.n > 0 ? (b.wins / b.n * 100) : 0;
const ev  = (b: Bucket) => b.n > 0 ? (wr(b) / 100 * 2 - 1) * (b.sumSl / b.n) : 0;
const fmt = (b: Bucket, globalWr: number) => {
  if (b.n === 0) return '   -';
  const w     = wr(b);
  const delta = w - globalWr;
  const sign  = delta >= 0 ? '+' : '';
  return `N=${String(b.n).padStart(5)}  WR=${w.toFixed(1)}%  (${sign}${delta.toFixed(1)}pp)  EV=${ev(b) >= 0 ? '+' : ''}${ev(b).toFixed(4)}%`;
};

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Intervalo de confianza binomial (Wilson) ─────────────────────────────────
function wilsonCI(wins: number, n: number, z = 1.96): { lo: number; hi: number } {
  if (n === 0) return { lo: 0, hi: 0 };
  const p    = wins / n;
  const denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const margin = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / denom;
  return { lo: (center - margin) * 100, hi: (center + margin) * 100 };
}

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════════');
  console.log(' H4 — Análisis de WR por sesión UTC');
  console.log(' Asia 00-08h | Europa 08-16h | EEUU 16-24h');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  const all: TradeSample[] = [];
  const symNames: string[] = [];

  for (let si = 0; si < PRODUCTION_SYMBOLS.length; si++) {
    const sym = PRODUCTION_SYMBOLS[si];
    symNames.push(sym);
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter((s: RawSignal) => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    // Acumular por sesión para este símbolo
    const symSess: Record<Session, Bucket> = { ASIA: mk(), EUROPA: mk(), EEUU: mk() };
    let symN = 0;

    const tagged: Array<{ sig: RawSignal; mec: 'A' | 'B' }> = [
      ...sigA.map(s => ({ sig: s, mec: 'A' as const })),
      ...sigB.map(s => ({ sig: s, mec: 'B' as const })),
    ];

    for (const { sig, mec } of tagged) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const slPct = Math.max(probe.slDistPct, SL_FLOOR);
      const rr    = slPct / probe.slDistPct;
      const sim   = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rr });
      if (sim.result === 'OPEN') continue;

      const session = getSession(sig.ts);
      const win     = sim.result === 'TP';
      const hourUTC = new Date(sig.ts).getUTCHours();

      addSample(symSess[session], slPct, win);
      all.push({ session, dir: sig.dir, mec, slDistPct: slPct, result: sim.result, symIdx: si, hourUTC });
      symN++;
    }

    const a = symSess['ASIA'];
    const e = symSess['EUROPA'];
    const u = symSess['EEUU'];
    const total = a.n + e.n + u.n;
    const gWr   = total > 0 ? (a.wins + e.wins + u.wins) / total * 100 : 0;
    console.log(
      `N=${String(total).padStart(4)}` +
      `  Asia=${a.n > 0 ? wr(a).toFixed(1) + '%' : ' - '}` +
      `  EU=${e.n > 0 ? wr(e).toFixed(1) + '%' : ' - '}` +
      `  US=${u.n > 0 ? wr(u).toFixed(1) + '%' : ' - '}` +
      `  global=${gWr.toFixed(1)}%`
    );
  }

  // ─── Totales globales ────────────────────────────────────────────────────
  const sessions: Session[] = ['ASIA', 'EUROPA', 'EEUU'];
  const globalBkt = mk();
  const sessBkt: Record<Session, Bucket> = { ASIA: mk(), EUROPA: mk(), EEUU: mk() };

  for (const t of all) {
    addSample(globalBkt, t.slDistPct, t.result === 'TP');
    addSample(sessBkt[t.session], t.slDistPct, t.result === 'TP');
  }

  const gWr = wr(globalBkt);

  console.log('\n' + '═'.repeat(75));
  console.log(`GLOBAL  N=${globalBkt.n}  WR=${gWr.toFixed(1)}%  EV=${ev(globalBkt) >= 0 ? '+' : ''}${ev(globalBkt).toFixed(4)}%`);
  console.log('═'.repeat(75));

  console.log('\n─── SESIÓN ─────────────────────────────────────────────────────────────');
  for (const s of sessions) {
    const b  = sessBkt[s];
    const ci = wilsonCI(b.wins, b.n);
    const label = s === 'ASIA' ? 'ASIA    (00-08h UTC / 21-04h ART)' :
                  s === 'EUROPA' ? 'EUROPA  (08-16h UTC / 05-12h ART)' :
                                   'EEUU    (16-24h UTC / 13-20h ART)';
    console.log(`  ${label}`);
    console.log(`    ${fmt(b, gWr)}  CI_95=[${ci.lo.toFixed(1)}%, ${ci.hi.toFixed(1)}%]`);
  }

  // ─── Por sesión × dirección ──────────────────────────────────────────────
  console.log('\n─── SESIÓN × DIRECCIÓN ─────────────────────────────────────────────────');
  console.log('  Sesión    SHORT                                  LONG');
  console.log('  ' + '─'.repeat(73));
  for (const s of sessions) {
    const short = mk(), lng = mk();
    for (const t of all.filter(x => x.session === s)) {
      if (t.dir === 'SHORT') addSample(short, t.slDistPct, t.result === 'TP');
      else                   addSample(lng,   t.slDistPct, t.result === 'TP');
    }
    const sLabel = s.padEnd(8);
    const shStr  = short.n > 0 ? `N=${String(short.n).padStart(4)}  WR=${wr(short).toFixed(1)}%` : '   -';
    const lgStr  = lng.n   > 0 ? `N=${String(lng.n).padStart(4)}  WR=${wr(lng).toFixed(1)}%`   : '   -';
    console.log(`  ${sLabel}  ${shStr.padEnd(24)}  ${lgStr}`);
  }

  // ─── Por sesión × mecanismo A/B ──────────────────────────────────────────
  console.log('\n─── SESIÓN × MECANISMO ─────────────────────────────────────────────────');
  console.log('  Sesión    Mec A                                  Mec B');
  console.log('  ' + '─'.repeat(73));
  for (const s of sessions) {
    const mA = mk(), mB = mk();
    for (const t of all.filter(x => x.session === s)) {
      if (t.mec === 'A') addSample(mA, t.slDistPct, t.result === 'TP');
      else               addSample(mB, t.slDistPct, t.result === 'TP');
    }
    const sLabel = s.padEnd(8);
    const aStr   = mA.n > 0 ? `N=${String(mA.n).padStart(4)}  WR=${wr(mA).toFixed(1)}%` : '   -';
    const bStr   = mB.n > 0 ? `N=${String(mB.n).padStart(4)}  WR=${wr(mB).toFixed(1)}%` : '   -';
    console.log(`  ${sLabel}  ${aStr.padEnd(24)}  ${bStr}`);
  }

  // ─── Distribución por hora UTC (granular) ────────────────────────────────
  console.log('\n─── WR POR HORA UTC (granular) ─────────────────────────────────────────');
  console.log('  Hora UTC   Sesión    N      WR      EV         ΔWR');
  console.log('  ' + '─'.repeat(55));
  for (let h = 0; h < 24; h++) {
    const hourSamples = all.filter(t => t.hourUTC === h);
    if (hourSamples.length < 20) continue;  // skip horas con poca data
    const b = mk();
    for (const t of hourSamples) addSample(b, t.slDistPct, t.result === 'TP');
    const sess = h < 8 ? 'ASIA  ' : h < 16 ? 'EUROPA' : 'EEUU  ';
    const delta = wr(b) - gWr;
    const sign  = delta >= 0 ? '+' : '';
    const bar   = Math.round(wr(b) / 5);
    const barStr = '█'.repeat(Math.max(0, bar));
    console.log(
      `  ${String(h).padStart(2)}:00h    ${sess}  ${String(b.n).padStart(5)}  ` +
      `${wr(b).toFixed(1)}%  ${ev(b) >= 0 ? '+' : ''}${ev(b).toFixed(4)}%  ` +
      `${sign}${delta.toFixed(1)}pp  ${barStr}`
    );
  }

  // ─── Síntesis y recomendación ─────────────────────────────────────────────
  console.log('\n' + '═'.repeat(75));
  console.log('SÍNTESIS\n');

  // Encontrar sesión con mayor y menor WR
  const sessRanked = sessions
    .map(s => ({ s, b: sessBkt[s] }))
    .filter(x => x.b.n >= 100)
    .sort((a, b) => wr(b.b) - wr(a.b));

  if (sessRanked.length >= 2) {
    const best  = sessRanked[0];
    const worst = sessRanked[sessRanked.length - 1];
    const diffPp = wr(best.b) - wr(worst.b);
    const ci_best  = wilsonCI(best.b.wins,  best.b.n);
    const ci_worst = wilsonCI(worst.b.wins, worst.b.n);
    const overlapping = ci_best.lo < ci_worst.hi;

    console.log(`  Mejor sesión:  ${best.s.padEnd(6)}  WR=${wr(best.b).toFixed(1)}%  CI=[${ci_best.lo.toFixed(1)}, ${ci_best.hi.toFixed(1)}]`);
    console.log(`  Peor sesión:   ${worst.s.padEnd(6)}  WR=${wr(worst.b).toFixed(1)}%  CI=[${ci_worst.lo.toFixed(1)}, ${ci_worst.hi.toFixed(1)}]`);
    console.log(`  Diferencia: ${diffPp.toFixed(1)}pp`);
    console.log(`  CIs se superponen: ${overlapping ? 'SÍ → diferencia NO estadísticamente significativa' : 'NO → diferencia SIGNIFICATIVA al 95%'}`);

    if (!overlapping && diffPp >= 3) {
      console.log(`\n  → EDGE REAL: filtrar sesión ${worst.s} reduciría WR baja sin perder el grueso del volumen`);
      console.log(`    EV adicional estimado si se filtra ${worst.s}: +${(ev(best.b) - ev(worst.b)).toFixed(4)}%/trade`);
    } else {
      console.log(`\n  → Las sesiones no muestran diferencia estadística suficiente para filtrar`);
      console.log(`    sessionUTC no es edge directo de filtro, pero puede ser feature de scoring`);
    }
  }

  // Horas outlier
  const hourBkts: Array<{ h: number; b: Bucket }> = [];
  for (let h = 0; h < 24; h++) {
    const b = mk();
    for (const t of all.filter(x => x.hourUTC === h)) addSample(b, t.slDistPct, t.result === 'TP');
    if (b.n >= 50) hourBkts.push({ h, b });
  }
  hourBkts.sort((a, b) => wr(b.b) - wr(a.b));
  if (hourBkts.length > 0) {
    console.log('\n  Top 3 horas UTC por WR:');
    for (const { h, b } of hourBkts.slice(0, 3)) {
      const sess = h < 8 ? 'ASIA' : h < 16 ? 'EUROPA' : 'EEUU';
      console.log(`    ${String(h).padStart(2)}:00h (${sess})  N=${b.n}  WR=${wr(b).toFixed(1)}%  EV=${ev(b) >= 0 ? '+' : ''}${ev(b).toFixed(4)}%`);
    }
    console.log('\n  Bottom 3 horas UTC por WR:');
    for (const { h, b } of hourBkts.slice(-3).reverse()) {
      const sess = h < 8 ? 'ASIA' : h < 16 ? 'EUROPA' : 'EEUU';
      console.log(`    ${String(h).padStart(2)}:00h (${sess})  N=${b.n}  WR=${wr(b).toFixed(1)}%  EV=${ev(b) >= 0 ? '+' : ''}${ev(b).toFixed(4)}%`);
    }
  }

  console.log('\n' + '═'.repeat(75));
}

run().catch(console.error);
