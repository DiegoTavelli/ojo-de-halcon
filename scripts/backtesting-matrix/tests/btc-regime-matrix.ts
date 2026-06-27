/**
 * tests/btc-regime-matrix.ts
 *
 * Matriz completa: BTC RSI regime × Alt mechanism × Alt RSI peak → WR
 *
 * Hipótesis central: el RSI 15m de BTC actúa como "régimen macro".
 * Los alts que forman peaks mientras BTC está en distintos regímenes
 * tienen calidades de señal radicalmente distintas.
 *
 * Regímenes BTC (RSI 15m dir-adjusted):
 *   BEAR_OB   > 70   BTC genuinamente sobrecomprado (M1A territory)
 *   ELEVATED  60-70  BTC elevado (alta zona CIMA)
 *   NEUTRAL   45-60  BTC en zona neutral
 *   OVERSOLD  < 45   BTC oversold / cayendo
 *
 * Variables analizadas:
 *   1. Alt mechanism (CIMA / M1A) × BTC regime → WR
 *   2. Alt RSI peak zone × BTC regime → WR
 *   3. Concurrencia: cuántos alts tienen señal activa al mismo tiempo → WR
 *   4. ¿BTC mismo haría señal? (BTC RSI en zona CIMA/M1A)
 *   5. Combinación ganadora vs perdedora más extrema
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Regímenes BTC ───────────────────────────────────────────────────────────

type BtcRegime = 'BEAR_OB' | 'ELEVATED' | 'NEUTRAL' | 'OVERSOLD';

function btcRegime(rsiDir: number): BtcRegime {
  if (rsiDir > 70)  return 'BEAR_OB';
  if (rsiDir > 60)  return 'ELEVATED';
  if (rsiDir > 45)  return 'NEUTRAL';
  return 'OVERSOLD';
}

// Zone del peak del alt (RSI en la vela M1)
type AltPeakZone = '<52' | '52-60' | '60-70' | '70-80' | '>80';
function altPeakZone(rsi: number): AltPeakZone {
  if (rsi < 52) return '<52';
  if (rsi < 60) return '52-60';
  if (rsi < 70) return '60-70';
  if (rsi < 80) return '70-80';
  return '>80';
}

// ─── Stats ───────────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; lock: number }
const empty  = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add    = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const wins   = (b: Bucket) => b.tp + b.lock;
const total  = (b: Bucket) => b.tp + b.sl + b.lock;
const wr     = (b: Bucket) => total(b) ? (wins(b) / total(b) * 100) : 0;
const wrFmt  = (b: Bucket) => total(b) ? `${wr(b).toFixed(1)}%  n=${total(b)}  sl=${b.sl}` : '—';

// ─── BTC RSI map ─────────────────────────────────────────────────────────────

function buildBtcRsiMap(bars: { ts: number; c: number }[]): Map<number, number> {
  const rsi = calcWilderRsi(bars.map(b => b.c));
  const map = new Map<number, number>();
  for (let i = 0; i < bars.length; i++) if (rsi[i] != null) map.set(bars[i].ts, rsi[i]);
  return map;
}

// ─── Lupa gate ───────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n  Descargando BTC 15m...');
  const btcBars   = await fetchCandles('BTCUSDT', '15m', FROM - CTX, TO, false);
  const btcRsiMap = buildBtcRsiMap(btcBars);
  console.log(`  BTC 15m: ${btcBars.length} velas\n`);

  // ── Matrices principales ──────────────────────────────────────────────────

  // 1) Mecanismo × Régimen BTC
  const mechXRegime: Record<'CIMA'|'M1A', Record<BtcRegime, Bucket>> = {
    CIMA: { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
    M1A:  { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
  };

  // 2) AltPeakZone × Régimen BTC
  const PEAK_ZONES: AltPeakZone[] = ['<52','52-60','60-70','70-80','>80'];
  const REGIMES: BtcRegime[] = ['OVERSOLD','NEUTRAL','ELEVATED','BEAR_OB'];
  const peakXRegime: Record<AltPeakZone, Record<BtcRegime, Bucket>> = {} as any;
  for (const pz of PEAK_ZONES) {
    peakXRegime[pz] = { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() };
  }

  // 3) Concurrencia × Régimen BTC — construiremos después
  // Primero recolectamos TODOS los trades con su timestamp
  interface TradeRec {
    ts:        number;
    dir:       string;
    regime:    BtcRegime;
    mechanism: 'CIMA'|'M1A';
    peakZone:  AltPeakZone;
    result:    'TP'|'SL'|'LOCK';
    m1Rsi:     number;
    btcRsiDir: number;
    sym:       string;
  }
  const allTrades: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h   = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h   = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m  = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h      = build4hContextMap(bars4h);
    const map1h      = build1hContextMap(bars1h);
    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let cnt = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      let passes = false;
      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima && cima.fires);
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      const btcRsiRaw = btcRsiMap.get(sig.ts) ?? 50;
      const btcRsiDir = sig.dir === 'SHORT' ? btcRsiRaw : (100 - btcRsiRaw);
      const regime    = btcRegime(btcRsiDir);
      const mech      = sig.mechanism as 'CIMA'|'M1A';
      const pz        = altPeakZone(sig.m1Rsi);
      const result    = sim.result as 'TP'|'SL'|'LOCK';

      add(mechXRegime[mech][regime], result);
      add(peakXRegime[pz][regime], result);

      allTrades.push({
        ts: sig.ts, dir: sig.dir, regime, mechanism: mech,
        peakZone: pz, result, m1Rsi: sig.m1Rsi,
        btcRsiDir, sym,
      });
      cnt++;
    }
    process.stdout.write(`${cnt}\n`);
  }

  // 3) Concurrencia: para cada trade, contar cuántos otros trades
  //    tienen el mismo timestamp (±2 barras = 30min) y misma dirección
  const CONCUR_WINDOW = 2 * 15 * 60 * 1000; // 30min en ms
  const concurXRegime: Record<string, Record<BtcRegime, Bucket>> = {
    '1':   { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
    '2-3': { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
    '4-5': { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
    '6+':  { BEAR_OB: empty(), ELEVATED: empty(), NEUTRAL: empty(), OVERSOLD: empty() },
  };

  for (const t of allTrades) {
    const concurrent = allTrades.filter(
      o => o !== t &&
           o.dir === t.dir &&
           Math.abs(o.ts - t.ts) <= CONCUR_WINDOW
    ).length + 1; // +1 = incluye el propio

    const ck = concurrent === 1 ? '1' : concurrent <= 3 ? '2-3' : concurrent <= 5 ? '4-5' : '6+';
    add(concurXRegime[ck][t.regime], t.result);
  }

  // ─── REPORTE ──────────────────────────────────────────────────────────────

  const LINE = '═'.repeat(88);
  const line = '─'.repeat(88);

  console.log(`\n${LINE}`);
  console.log(`  MATRIZ: BTC RSI REGIME × MECANISMO ALT × WR`);
  console.log(`  ${allTrades.length} trades totales | 16 símbolos | Jun 2024 → hoy`);
  console.log(`${LINE}\n`);

  // 1. Mecanismo × Régimen
  console.log(`  ── 1. MECANISMO ALT × RÉGIMEN BTC 15m ──\n`);
  const col = 26;
  console.log('  ' + 'Mecanismo'.padEnd(10) +
    REGIMES.map(r => r.padEnd(col)).join(''));
  console.log('  ' + line.slice(0, 10 + REGIMES.length * col));

  for (const mech of ['CIMA','M1A'] as const) {
    const row = '  ' + mech.padEnd(10) +
      REGIMES.map(r => {
        const b = mechXRegime[mech][r];
        if (!total(b)) return '—'.padEnd(col);
        const flag = wr(b) < 93 ? ' ◄◄' : wr(b) < 95 ? ' ◄' : '';
        return `${wr(b).toFixed(1)}% n=${total(b)} sl=${b.sl}${flag}`.padEnd(col);
      }).join('');
    console.log(row);
  }

  // 2. AltPeakZone × Régimen
  console.log(`\n  ── 2. ZONA RSI DEL PEAK ALT × RÉGIMEN BTC 15m ──\n`);
  console.log('  ' + 'Peak RSI'.padEnd(10) +
    REGIMES.map(r => r.padEnd(col)).join(''));
  console.log('  ' + line.slice(0, 10 + REGIMES.length * col));

  for (const pz of PEAK_ZONES) {
    const row = '  ' + pz.padEnd(10) +
      REGIMES.map(r => {
        const b = peakXRegime[pz][r];
        if (!total(b)) return '—'.padEnd(col);
        const flag = wr(b) < 93 ? ' ◄◄' : wr(b) < 95 ? ' ◄' : '';
        return `${wr(b).toFixed(1)}% n=${total(b)} sl=${b.sl}${flag}`.padEnd(col);
      }).join('');
    console.log(row);
  }

  // 3. Concurrencia × Régimen
  console.log(`\n  ── 3. CONCURRENCIA SIMULTÁNEA × RÉGIMEN BTC 15m ──`);
  console.log(`  (# de alts con señal activa en misma dirección en ±30min)\n`);
  console.log('  ' + 'Concurr.'.padEnd(10) +
    REGIMES.map(r => r.padEnd(col)).join(''));
  console.log('  ' + line.slice(0, 10 + REGIMES.length * col));

  for (const ck of ['1','2-3','4-5','6+']) {
    const row = '  ' + ck.padEnd(10) +
      REGIMES.map(r => {
        const b = concurXRegime[ck][r];
        if (!total(b)) return '—'.padEnd(col);
        const flag = wr(b) < 93 ? ' ◄◄' : wr(b) < 95 ? ' ◄' : '';
        return `${wr(b).toFixed(1)}% n=${total(b)} sl=${b.sl}${flag}`.padEnd(col);
      }).join('');
    console.log(row);
  }

  // 4. Top combinaciones más extremas
  console.log(`\n  ── 4. COMBINACIONES MÁS EXTREMAS ──\n`);

  // Crear todas las celdas mechanism × peakZone × regime
  interface Cell {
    mech: string; pz: AltPeakZone; regime: BtcRegime;
    b: Bucket;
  }
  const cells: Cell[] = [];
  for (const mech of ['CIMA','M1A'] as const) {
    for (const pz of PEAK_ZONES) {
      for (const regime of REGIMES) {
        // Filtrar allTrades
        const subset = allTrades.filter(
          t => t.mechanism === mech && t.peakZone === pz && t.regime === regime
        );
        if (subset.length < 20) continue; // mínimo muestra
        const b = empty();
        for (const t of subset) add(b, t.result);
        cells.push({ mech, pz, regime, b });
      }
    }
  }

  cells.sort((a, b) => wr(a.b) - wr(b.b));

  console.log('  PEORES 8 combinaciones:');
  console.log('  ' + 'Mech'.padEnd(6) + 'Peak'.padEnd(8) + 'BTC regime'.padEnd(12) +
    'WR%'.padEnd(8) + 'n'.padEnd(6) + 'SL');
  console.log('  ' + '─'.repeat(48));
  for (const c of cells.slice(0, 8)) {
    console.log(`  ${c.mech.padEnd(6)}${c.pz.padEnd(8)}${c.regime.padEnd(12)}` +
      `${wr(c.b).toFixed(1).padEnd(8)}${total(c.b).toString().padEnd(6)}${c.b.sl}`);
  }

  console.log('\n  MEJORES 8 combinaciones:');
  console.log('  ' + 'Mech'.padEnd(6) + 'Peak'.padEnd(8) + 'BTC regime'.padEnd(12) +
    'WR%'.padEnd(8) + 'n'.padEnd(6) + 'SL');
  console.log('  ' + '─'.repeat(48));
  for (const c of cells.slice(-8).reverse()) {
    console.log(`  ${c.mech.padEnd(6)}${c.pz.padEnd(8)}${c.regime.padEnd(12)}` +
      `${wr(c.b).toFixed(1).padEnd(8)}${total(c.b).toString().padEnd(6)}${c.b.sl}`);
  }

  // 5. Resumen ejecutivo: los números que importan
  console.log(`\n${LINE}`);
  console.log(`  RESUMEN EJECUTIVO`);
  console.log(`${LINE}`);

  const cimaTotal = allTrades.filter(t => t.mechanism === 'CIMA');
  const m1aTotal  = allTrades.filter(t => t.mechanism === 'M1A');
  const critCase  = allTrades.filter(
    t => t.mechanism === 'CIMA' && t.m1Rsi < 56 && t.regime === 'BEAR_OB'
  );
  const bestCase  = allTrades.filter(
    t => t.mechanism === 'M1A' && t.m1Rsi >= 60 && t.regime === 'NEUTRAL'
  );

  const bCima = empty(); cimaTotal.forEach(t => add(bCima, t.result));
  const bM1a  = empty(); m1aTotal.forEach(t => add(bM1a, t.result));
  const bCrit = empty(); critCase.forEach(t => add(bCrit, t.result));
  const bBest = empty(); bestCase.forEach(t => add(bBest, t.result));

  const bCimaOB  = empty();
  allTrades.filter(t => t.mechanism === 'CIMA' && t.regime === 'BEAR_OB').forEach(t => add(bCimaOB, t.result));
  const bCimaN   = empty();
  allTrades.filter(t => t.mechanism === 'CIMA' && t.regime === 'NEUTRAL').forEach(t => add(bCimaN, t.result));
  const bM1aOB   = empty();
  allTrades.filter(t => t.mechanism === 'M1A' && t.regime === 'BEAR_OB').forEach(t => add(bM1aOB, t.result));
  const bConcHigh = empty();
  allTrades.filter(t => {
    const concurrent = allTrades.filter(
      o => o !== t && o.dir === t.dir && Math.abs(o.ts - t.ts) <= CONCUR_WINDOW
    ).length + 1;
    return concurrent >= 4;
  }).forEach(t => add(bConcHigh, t.result));

  console.log(`\n  CIMA total:              ${wrFmt(bCima)}`);
  console.log(`  CIMA + BTC NEUTRAL:      ${wrFmt(bCimaN)}`);
  console.log(`  CIMA + BTC BEAR_OB:      ${wrFmt(bCimaOB)}`);
  console.log(`  CIMA <56 + BTC BEAR_OB:  ${wrFmt(bCrit)}  ← CASO CRÍTICO`);
  console.log(`  M1A total:               ${wrFmt(bM1a)}`);
  console.log(`  M1A + BTC BEAR_OB:       ${wrFmt(bM1aOB)}`);
  console.log(`  M1A ≥60 + BTC NEUTRAL:   ${wrFmt(bBest)}  ← CASO ÓPTIMO`);
  console.log(`  Concurrencia ≥4 alts:    ${wrFmt(bConcHigh)}  ← RIESGO CORRELACIONADO`);

  console.log(`\n${LINE}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
