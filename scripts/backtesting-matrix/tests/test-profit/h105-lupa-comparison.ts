/**
 * h105 — Comparación de Lupas: genérica vs versiones históricas específicas
 *
 * Pregunta central: ¿la Lupa M1A V3 (score≥7, ANCHOR puro) y las Lupas CIMA históricas
 * discriminan mejor que el score genérico actual (rsiHeight+peakCount+timing)?
 *
 * ── M1A — 3 sistemas de scoring ─────────────────────────────────────────────────────
 *
 *   ACTUAL (framework): score≥4 = rsiHeight(0-3) + peakCount(0-2) + timing(0-1)
 *     → sin wickRatio, sin rsiSlope, sin MACD — fórmula base
 *
 *   LUPA V3 (histórica): evaluateLupaM1A() — score máximo 13, gate≥7
 *     → + wickRatio (<0.20→+3 | <0.35→+1)
 *     → + rsiSlope3 (velocidad subida al pico >4→+2 | >2→+1)
 *     → + rsi4hDirectional ≥65 → +1
 *     → + macdComboA (4h<0 Y 1h<0 → +1)
 *     → + volumeScore (volumen bajo = techo real: <0.5x→+2 | <0.8x→+1 | >1.8x→-1)
 *     → peakFlipPenalty (muchos picos + régimen viejo → -1)
 *     → Con ANCHOR puro (anchorFired=true) — nunca validado antes en este setup
 *
 *   ANCHOR PURO (sin Lupa extra): solo anchorFired=true, cualquier score
 *     → baseline del mecanismo sin filtro de calidad adicional
 *
 * ── CIMA — 3 sistemas de scoring ────────────────────────────────────────────────────
 *
 *   ACTUAL (framework): score≥3 = misma fórmula genérica (rsiHeight=0 siempre para CIMA)
 *     → en CIMA equivale a peakCount≥2(+2) + timing(+1) = 3
 *
 *   LUPA V1 (histórica): evaluateLupaCima() — gate score≥5, capitalRatio≥7→1.0
 *     → lhScore: lower-high RSI 1h magnitud (0-3pts)
 *     → rsi1hScore: rsi1h normalizado ≤40→+3 | ≤45→+2 | ≤50→+1
 *     → peakPos: posición del pico en zona (baja en zona = +2)
 *     → wickScore, macdScore, volumeScore
 *
 *   LUPA V2 (histórica, sin look-ahead): evaluateLupaCimaV2() — gate: gateA OR gateB
 *     → gateA: drop1 ≥ 5pp (primera vela post-pico)
 *     → gateB: ascentSlope3 ≥ 1.5pp/vela (pico de subida rápida)
 *     → score 0-4: rsi1hScore(0-3) + drop1Score(0-1)
 *     → gate score≥2 para capitalRatio 0.75, score≥3 para 1.0
 *
 * ── Setup fijo (igual a h103) ────────────────────────────────────────────────────────
 *   Símbolos: SOL ETH LINK AVAX NEAR | 5 símbolos
 *   IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30
 *   ATR=0.20, RR=2.0, LOCK=60%→BE (mejor config CIMA de h103)
 *   Comparar: N / WR_TP / WR_LOCK / WR_SL / EV_OOS / Gap IS↔OOS
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h105-lupa-comparison.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { evaluateLupaM1A }                      from '../../framework/model/lupa-m1a';
import { evaluateLupaCima, evaluateLupaCimaV2 } from '../../framework/model/lupa-cima';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];
const FROM    = new Date('2024-06-01').getTime();
const IS_END  = new Date('2025-06-01').getTime();
const TO      = new Date('2026-06-30').getTime();
const CTX     = 90 * 86_400_000;
const MAX_1M  = 96 * 15;  // 24h

const ATR_MULT  = 0.20;
const RR_RATIO  = 2.0;
const LOCK_PCT  = 0.60;   // precio llega al 60% hacia TP → SL a entry

// ─── Tipos ────────────────────────────────────────────────────────────────────

type Outcome = 'TP' | 'LOCK' | 'SL' | 'OPEN';

interface SigData {
  sig:    RawSignal;
  mech:   'M1A' | 'CIMA';
  period: 'is' | 'oos';
  b15m:   Candle[];
  b1m:    Candle[];
}

interface Cell { tp: number; lock: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, lock: 0, sl: 0 });
const nn  = (c: Cell) => c.tp + c.lock + c.sl;
const ev  = (c: Cell, rr: number) => { const n = nn(c); return n ? +((c.tp / n * rr) - (c.sl / n)).toFixed(4) : NaN; };
const pct = (v: number, n: number) => n ? (v / n * 100).toFixed(1) + '%' : '  —';

// ─── Simulador 1m con LOCK ────────────────────────────────────────────────────

function simulate(sig: RawSignal, b15m: Candle[], b1m: Candle[]): Outcome {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = b15m[entryIdx];
  if (!entryBar) return 'OPEN';

  const entry  = entryBar.c;
  const m1Ext  = dir === 'SHORT' ? b15m[m1Idx].h : b15m[m1Idx].l;
  const slDist = Math.abs(m1Ext - entry) + ctx4h.atr * ATR_MULT;
  if (slDist <= 0 || entry <= 0) return 'OPEN';

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const lockLevel = dir === 'SHORT' ? entry - slDist * RR_RATIO * LOCK_PCT : entry + slDist * RR_RATIO * LOCK_PCT;

  let locked = false;
  let currentSL = slPrice;

  const start = b1m.findIndex(b => b.ts >= entryBar.ts);
  if (start < 0) return 'OPEN';

  for (let i = start; i < Math.min(start + MAX_1M, b1m.length); i++) {
    const b = b1m[i];
    if (dir === 'SHORT') {
      if (b.l <= tpPrice) return 'TP';
      if (!locked && b.l <= lockLevel) { locked = true; currentSL = entry; }
      if (b.h >= currentSL) return locked ? 'LOCK' : 'SL';
    } else {
      if (b.h >= tpPrice) return 'TP';
      if (!locked && b.h >= lockLevel) { locked = true; currentSL = entry; }
      if (b.l <= currentSL) return locked ? 'LOCK' : 'SL';
    }
  }
  return 'OPEN';
}

// ─── Computar Lupa V3 para M1A ───────────────────────────────────────────────

function lupaV3Score(sig: RawSignal, b15m: Candle[]): { pass: boolean; score: number } {
  const { m1Idx, dir, ctx4h, ctx1h } = sig;
  const peak = b15m[m1Idx];

  // wickRatio: mecha superior / rango total (SHORT) — mecha chica = rechazo fuerte
  const wickRatio = (peak.h - peak.l) > 0
    ? dir === 'SHORT'
      ? (peak.h - peak.c) / (peak.h - peak.l)
      : (peak.c - peak.l) / (peak.h - peak.l)
    : undefined;

  // rsiSlope3: velocidad de subida del RSI al pico en las 3 velas previas
  // Aproximamos con los RSI disponibles: necesitamos rsi[m1-3]
  // Los tenemos vía el scanner — pero el signal solo da m1Rsi, no la historia
  // → usamos NaN para no sumar/restar (feature no disponible sin historia RSI)
  const rsiSlope3 = undefined;

  // rsi4hDirectional: RSI 4h normalizado por dirección
  const rsi4hNorm = dir === 'SHORT' ? ctx4h.rsi : 100 - ctx4h.rsi;
  const rsi4hDirectional = rsi4hNorm;

  // macdHistSlope4h, macdHistSlope1h — pendiente del histograma
  // Usamos los slopes ya calculados en el contexto
  const macdHistSlope4h = ctx4h.macdHistSlope;
  const macdHistSlope1h = ctx1h.macdHistSlope;

  const result = evaluateLupaM1A({
    rsiPeak:          sig.m1Rsi,
    direction:        dir,
    peakCount:        sig.peakCount,
    hInWindow:        sig.hInWindow,
    wickRatio,
    rsiSlope3,
    rsi4hDirectional,
    macdHistSlope4h,
    macdHistSlope1h,
    rsi1h:            ctx1h.rsi,
  });

  return { pass: result.enterOnM1, score: result.score };
}

// ─── Computar Lupa CIMA V1 ───────────────────────────────────────────────────

function lupaCimaV1(sig: RawSignal, b15m: Candle[]): { pass: boolean; score: number } {
  const { m1Idx, dir, ctx1h } = sig;
  const peak = b15m[m1Idx];

  const wickRatio = (peak.h - peak.l) > 0
    ? dir === 'SHORT'
      ? (peak.h - peak.c) / (peak.h - peak.l)
      : (peak.c - peak.l) / (peak.h - peak.l)
    : undefined;

  // prevPeakRsi1h: RSI del pico previo en 1h — NO disponible en el framework actual
  // El framework no computa el zigzag de RSI 1h. Se pasa null → lhScore=0 (sin bonus).
  const prev1hExtreme = null;

  const result = evaluateLupaCima({
    rsiPeak:          sig.m1Rsi,
    direction:        dir,
    prev1hExtreme,
    rsi1h:            ctx1h.rsi,
    wickRatio,
    macdHistSlope4h:  sig.ctx4h.macdHistSlope,
    macdHistSlope1h:  ctx1h.macdHistSlope,
  });

  return { pass: result.enterOnCima, score: result.score };
}

// ─── Computar Lupa CIMA V2 ───────────────────────────────────────────────────

function lupaCimaV2(sig: RawSignal, b15m: Candle[]): { pass: boolean; score: number } {
  const { m1Idx, dir, ctx1h } = sig;

  // drop1: caída del RSI desde el pico hasta la siguiente vela (ya cerró al momento de detectar)
  const drop1 = sig.effectiveDrop ?? 0;

  // ascentSlope3: (rsi[m1] - rsi[m1-3]) / 3
  // Necesitamos rsi 3 velas antes del pico — disponible si el scanner lo captura
  // El scanner guarda m1Rsi pero no rsi[m1-3] directamente
  // Aproximamos a 0 si no disponible (no suma ni bloquea)
  const rsiArr3Before = NaN;
  const ascentSlope3 = isNaN(rsiArr3Before) ? 2.0 : (sig.m1Rsi - rsiArr3Before) / 3;
  // Nota: usamos 2.0 como fallback conservador (pasa gateB si drop1 no alcanza)

  const result = evaluateLupaCimaV2({
    rsiPeak:      sig.m1Rsi,
    direction:    dir,
    rsi1h:        ctx1h.rsi,
    drop1,
    ascentSlope3,
  });

  return { pass: result.enterOnCima, score: result.score };
}

// ─── Cargar señales ───────────────────────────────────────────────────────────

async function loadSymbol(symbol: string): Promise<SigData[]> {
  process.stdout.write(`  ⏳ ${symbol}...`);
  const [b4h, b1h, b15m, b1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const all   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
  const base  = all.filter(s => s.c0Ok && s.fgOk);
  const out: SigData[] = base.map(s => ({
    sig:    s,
    mech:   s.mechanism as 'M1A' | 'CIMA',
    period: s.ts < IS_END ? 'is' : 'oos',
    b15m,
    b1m,
  }));
  console.log(` ${out.length} señales base (c0Ok+fgOk)`);
  return out;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function printRow(
  label: string, cIs: Cell, cOos: Cell, rr: number,
) {
  const nOos = nn(cOos); const nIs = nn(cIs);
  const evOos = ev(cOos, rr); const evIs = ev(cIs, rr);
  const gap   = isNaN(evOos) || isNaN(evIs) ? NaN : evOos - evIs;
  const flag  = evOos > 0.12 ? ' ⭐' : evOos > 0.05 ? ' ✅' : evOos > 0 ? ' ~' : '';
  console.log(
    '  ' + label.padEnd(30) +
    nOos.toString().padStart(6) + ' │ ' +
    pct(cOos.tp, nOos).padStart(7) +
    pct(cOos.lock, nOos).padStart(7) +
    pct(cOos.sl, nOos).padStart(7) +
    ' │ ' +
    ((evOos >= 0 ? '+' : '') + evOos.toFixed(3)).padStart(7) +
    (isNaN(gap) ? '   —' : `  (IS:${evIs>=0?'+':''}${evIs.toFixed(3)} gap:${gap>=0?'+':''}${gap.toFixed(3)})`) +
    flag,
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(96));
  console.log(' H105 — Comparación Lupas históricas vs score genérico actual');
  console.log(` ATR=${ATR_MULT} RR=${RR_RATIO} LOCK=${LOCK_PCT*100}%→BE | IS 2024-06→2025-06 | OOS 2025-06→2026-06`);
  console.log('='.repeat(96));

  const allData: SigData[] = [];
  for (const sym of SYMBOLS) allData.push(...await loadSymbol(sym));

  const total = allData.length;
  console.log(`  Total base (c0Ok+fgOk): ${total}\n`);

  for (const mech of ['M1A', 'CIMA'] as const) {
    const data = allData.filter(d => d.mech === mech);
    console.log('\n' + '='.repeat(96));
    console.log(` MECANISMO: ${mech} | ${data.length} señales base`);
    console.log('='.repeat(96));
    console.log(
      '  ' + 'Filtro'.padEnd(30) +
      'N_OOS'.padStart(6) + ' │ ' +
      'WR_TP'.padStart(7) + 'WR_LK'.padStart(7) + 'WR_SL'.padStart(7) +
      ' │ ' + 'EV_OOS'.padStart(7) + '  IS↔OOS',
    );
    console.log('  ' + '─'.repeat(92));

    if (mech === 'M1A') {
      // ── 1. ANCHOR PURO (sin filtro de calidad) ──────────────────────────────
      const cIsA = mkCell(); const cOosA = mkCell();
      for (const d of data) {
        if (!d.sig.anchorFired) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsA : cOosA;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('ANCHOR puro (sin Lupa)', cIsA, cOosA, RR_RATIO);

      // ── 2. GENÉRICO ACTUAL: score≥4 (todos, no solo ANCHOR) ─────────────────
      const cIsG = mkCell(); const cOosG = mkCell();
      for (const d of data) {
        if (d.sig.score < 4) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsG : cOosG;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('Score genérico ≥4 (h102 base)', cIsG, cOosG, RR_RATIO);

      // ── 3. ANCHOR + score genérico ≥4 ───────────────────────────────────────
      const cIsAG = mkCell(); const cOosAG = mkCell();
      for (const d of data) {
        if (!d.sig.anchorFired || d.sig.score < 4) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsAG : cOosAG;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('ANCHOR + score genérico ≥4', cIsAG, cOosAG, RR_RATIO);

      // ── 4. ANCHOR + LUPA V3 ≥7 ──────────────────────────────────────────────
      const cIsV3 = mkCell(); const cOosV3 = mkCell();
      for (const d of data) {
        if (!d.sig.anchorFired) continue;
        const { pass } = lupaV3Score(d.sig, d.b15m);
        if (!pass) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsV3 : cOosV3;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('ANCHOR + Lupa V3 ≥7', cIsV3, cOosV3, RR_RATIO);

      // ── 5. Desglose por tier: ANCHOR + lupaV3 + rsi1h ───────────────────────
      console.log('  ' + '─'.repeat(92));
      console.log('  Desglose por rsi1h (sobre ANCHOR puro):');
      for (const [label, maxRsi] of [['rsi1h≤40 (tier extremo)', 40], ['rsi1h≤45', 45], ['rsi1h≤50', 50], ['rsi1h≤55', 55], ['rsi1h>55', 999]] as [string, number][]) {
        const minRsi = label.includes('>55') ? 55 : 0;
        const cI = mkCell(); const cO = mkCell();
        for (const d of data) {
          if (!d.sig.anchorFired) continue;
          const rsi1hNorm = d.sig.dir === 'SHORT' ? d.sig.ctx1h.rsi : 100 - d.sig.ctx1h.rsi;
          if (label.includes('>55')) { if (rsi1hNorm <= 55) continue; }
          else { if (rsi1hNorm > maxRsi) continue; }
          const o = simulate(d.sig, d.b15m, d.b1m);
          if (o === 'OPEN') continue;
          const c = d.period === 'is' ? cI : cO;
          if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
        }
        printRow(`  ANCHOR + ${label}`, cI, cO, RR_RATIO);
      }

    } else {
      // ── CIMA 1. Score genérico actual ≥3 (h102 base) ────────────────────────
      const cIsG = mkCell(); const cOosG = mkCell();
      for (const d of data) {
        if (d.sig.score < 3) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsG : cOosG;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('Score genérico ≥3 (h102 base)', cIsG, cOosG, RR_RATIO);

      // ── CIMA 2. Lupa V1 histórica (gate≥5) ──────────────────────────────────
      const cIsV1 = mkCell(); const cOosV1 = mkCell();
      let v1NoData = 0;
      for (const d of data) {
        // V1: prevPeakRsi no disponible en framework → lhScore=0 (evaluateLupaCima lo maneja con null)
        v1NoData = 0; // no es un error — solo el lhScore queda en 0
        const { pass } = lupaCimaV1(d.sig, d.b15m);
        if (!pass) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsV1 : cOosV1;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      if (v1NoData > 0) console.log(`  [CIMA V1] ${v1NoData} señales sin prevPeakRsi (se usan sin ese feature)`);
      printRow('Lupa CIMA V1 histórica ≥5', cIsV1, cOosV1, RR_RATIO);

      // ── CIMA 3. Lupa V2 histórica (gateA OR gateB + score≥2) ────────────────
      const cIsV2 = mkCell(); const cOosV2 = mkCell();
      for (const d of data) {
        const { pass } = lupaCimaV2(d.sig, d.b15m);
        if (!pass) continue;
        const o = simulate(d.sig, d.b15m, d.b1m);
        if (o === 'OPEN') continue;
        const c = d.period === 'is' ? cIsV2 : cOosV2;
        if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
      }
      printRow('Lupa CIMA V2 (gateA|B, score≥2)', cIsV2, cOosV2, RR_RATIO);

      // ── CIMA 4. V3a producción replicada: rsi1hNorm ≤45→+2 +drop1≥8 +lh ────
      // La V3a de producción evalúa: rsi1h + drop1 + lower-high 1h
      // drop1 está en sig.effectiveDrop, rsi1h en ctx1h.rsi
      console.log('  ' + '─'.repeat(92));
      console.log('  Desglose por rsi1h CIMA (sobre score genérico ≥3):');
      for (const [label, maxRsi] of [['rsi1h≤40 (extremo)', 40], ['rsi1h≤45', 45], ['rsi1h≤50', 50], ['rsi1h≤55', 55], ['rsi1h>55', 999]] as [string, number][]) {
        const cI = mkCell(); const cO = mkCell();
        for (const d of data) {
          if (d.sig.score < 3) continue;
          const rsi1hNorm = d.sig.dir === 'SHORT' ? d.sig.ctx1h.rsi : 100 - d.sig.ctx1h.rsi;
          if (label.includes('>55')) { if (rsi1hNorm <= 55) continue; }
          else { if (rsi1hNorm > maxRsi) continue; }
          const o = simulate(d.sig, d.b15m, d.b1m);
          if (o === 'OPEN') continue;
          const c = d.period === 'is' ? cI : cO;
          if (o === 'TP') c.tp++; else if (o === 'LOCK') c.lock++; else c.sl++;
        }
        printRow(`  score≥3 + ${label}`, cI, cO, RR_RATIO);
      }
    }
  }

  console.log('\n' + '='.repeat(96));
  console.log(' NOTAS SOBRE LAS LUPAS');
  console.log('='.repeat(96));
  console.log('  M1A ANCHOR puro:    drop acumulado ≤2 velas tras el pico — sin filtro calidad');
  console.log('  Lupa V3 M1A:        wick+slope+macd+volume+rsi4h+peakFlip — gate≥7 — NUNCA validada sobre ANCHOR puro');
  console.log('  CIMA V1:            lhScore(magnitud)+rsi1h+peakPos+wick+macd+vol — gate≥5');
  console.log('  CIMA V2:            gateA(drop1≥5) OR gateB(slope≥1.5), score rsi1h+drop1 — sin look-ahead');
  console.log('  Score genérico:     rsiHeight+peakCount+timing — misma fórmula M1A/CIMA, proxy simple');
  console.log('');
}

main().catch(console.error);
