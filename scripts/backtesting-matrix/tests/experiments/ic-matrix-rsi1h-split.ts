/**
 * tests/ic-matrix-rsi1h-split.ts
 *
 * Disección precisa del RSI 1h en el momento del M1.
 * Objetivo: entender la relación entre RSI 1h y WR con resolución de 5pp.
 *
 * Hallazgo previo (anatomy): cuanto más alto el RSI 1h, menor el WR.
 *   rsi1h 40-49 → WR=78.4%, rsi1h 60-69 → WR=68.4%
 * Hipótesis: hay un punto de inflexión — ¿dónde exactamente?
 *
 * Dimensiones:
 *   1. WR por bucket 5pp (0-4, 5-9, ..., 95-99) — curva completa
 *   2. WR acumulado por umbral (≤X vs >X para X en 5pp) — para encontrar el corte óptimo
 *   3. SHORT y LONG por separado + consolidado
 *   4. SHORT/LONG split por zona (baja/media/alta) × score≥5 vs score=4
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// 20 buckets de 5pp: índice = floor(rsi/5)
const N_BUCKETS = 20;

interface Cell { n: number; wins: number }
function mkCell(): Cell { return { n: 0, wins: 0 } }

// Por bucket 5pp × score (4 vs ≥5) × dir
// Indexado [bucketIdx][scoreGroup 0=score4, 1=score≥5]
type BucketGrid = Cell[][];
function mkGrid(): BucketGrid {
  return Array.from({ length: N_BUCKETS }, () => [mkCell(), mkCell()]);
}

async function main(): Promise<void> {
  const gridS = mkGrid();  // SHORT
  const gridL = mkGrid();  // LONG

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', FROM_OOS - CTX_EXTRA, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8*3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nSig = 0;
    for (const sig of signals) {
      if (!sig.c0Ok) continue;
      if (!sig.h3Ok) continue;
      if (!sig.fgOk) continue;
      if (sig.score < 4) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const win      = sim.result === 'TP';
      const rsi1h    = sig.ctx1h.rsi;
      const bktIdx   = Math.min(Math.floor(rsi1h / 5), N_BUCKETS - 1);
      const scoreGrp = sig.score >= 5 ? 1 : 0;
      const grid     = sig.dir === 'SHORT' ? gridS : gridL;

      grid[bktIdx][scoreGrp].n++;
      if (win) grid[bktIdx][scoreGrp].wins++;
      nSig++;
    }

    console.log(`${String(nSig).padStart(4)} señales`);
  }

  // ─── Helpers de impresión ─────────────────────────────────────────────────

  function wr(c: Cell): string {
    if (c.n === 0) return '    —  ';
    return (c.wins / c.n * 100).toFixed(1) + '%';
  }
  function ci(c: Cell): string {
    if (c.n === 0) return '  —  ';
    return '±' + (1.96 * Math.sqrt((c.wins/c.n)*(1-c.wins/c.n)/c.n)*100).toFixed(1) + '%';
  }
  function combined(bktIdx: number): Cell {
    const s4 = gridS[bktIdx][0]; const s5 = gridS[bktIdx][1];
    const l4 = gridL[bktIdx][0]; const l5 = gridL[bktIdx][1];
    return {
      n: s4.n + s5.n + l4.n + l5.n,
      wins: s4.wins + s5.wins + l4.wins + l5.wins,
    };
  }
  function combinedScore(bktIdx: number, sg: 0|1): Cell {
    return {
      n: gridS[bktIdx][sg].n + gridL[bktIdx][sg].n,
      wins: gridS[bktIdx][sg].wins + gridL[bktIdx][sg].wins,
    };
  }

  // ─── Tabla principal: WR por bucket 5pp ──────────────────────────────────

  console.log('\n');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  RSI 1h en M1 — WR por bucket 5pp | OOS 2024-06-01→hoy | 15 símbolos | c0+h3+fg+score≥4');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  rsi1h       SHORT (s4)     SHORT (s5+)    LONG (s4)      LONG (s5+)    TOTAL          N total');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────────────────────');

  for (let i = 0; i < N_BUCKETS; i++) {
    const lo = i * 5;
    const hi = lo + 4;
    const tot = combined(i);
    if (tot.n === 0) continue;

    const s4 = gridS[i][0]; const s5 = gridS[i][1];
    const l4 = gridL[i][0]; const l5 = gridL[i][1];

    const rng = `${String(lo).padStart(2)}-${String(hi).padStart(2)}`;

    // Marcador visual de zona
    const zone = lo < 45 ? ' ◀LOW ' : lo < 60 ? ' ◀MID ' : ' ◀HIGH';

    console.log(
      `  ${rng}${zone}` +
      `  ${wr(s4).padStart(6)} N=${String(s4.n).padStart(4)}` +
      `  ${wr(s5).padStart(6)} N=${String(s5.n).padStart(4)}` +
      `  ${wr(l4).padStart(6)} N=${String(l4.n).padStart(4)}` +
      `  ${wr(l5).padStart(6)} N=${String(l5.n).padStart(4)}` +
      `  ${wr(tot).padStart(6)} ${ci(tot).padStart(8)}` +
      `  ${String(tot.n).padStart(5)}`
    );
  }

  // ─── Tabla acumulada: ≤X vs >X (para encontrar el corte) ─────────────────

  console.log('\n');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  SPLIT ACUMULADO: "≤umbral" vs ">umbral" — SHORT+LONG consolidado');
  console.log('  Buscar el umbral donde WR(≤) > WR(>) con N suficiente en ambos lados');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  Umbral   N(≤)   WR(≤) ±CI95    N(>)   WR(>) ±CI95    delta WR');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────────────────────');

  // Para SHORT: rsi1h de la señal es el rsi1h directo (pullback alcista en 1h)
  // Para LONG:  usamos (100 - rsi1h) como "distancia al extremo alcista" para normalizar
  // Pero en esta tabla usamos el rsi1h crudo tal cual está en ctx1h para cada dirección por separado
  // SHORT: ≤umbral = más bajo (zona de inicio pullback) | >umbral = más alto (pullback maduro)
  // LONG:  la lógica es inversa: ≤umbral = pullback maduro (rsi bajo = pullback bajista avanzado)

  // Construimos acumulados para SHORT (rsi1h raw)
  // y para LONG usamos (100-rsi1h) como proxy normalizado — lo llamamos "rsi1h_norm"
  // Así ambos apuntan en la misma dirección: ≤umbral = más cerca del extremo opuesto

  // Acumulado SHORT crudo
  for (let thresh = 40; thresh <= 85; thresh += 5) {
    const loIdx = 0;
    const hiIdx = Math.floor(thresh / 5);

    let nLo = 0, wLo = 0, nHi = 0, wHi = 0;
    for (let i = 0; i < N_BUCKETS; i++) {
      const tot = combined(i);  // SHORT+LONG combinado por ahora
      // SHORT: usar rsi1h directo
      const midS = i * 5 + 2;
      const cS = { n: gridS[i][0].n + gridS[i][1].n, wins: gridS[i][0].wins + gridS[i][1].wins };
      if (midS <= thresh) { nLo += cS.n; wLo += cS.wins; }
      else                { nHi += cS.n; wHi += cS.wins; }
      // LONG: usar 100-rsi1h, midL = 100 - (i*5+2)
      const midL = 100 - (i * 5 + 2);
      const cL = { n: gridL[i][0].n + gridL[i][1].n, wins: gridL[i][0].wins + gridL[i][1].wins };
      if (midL <= thresh) { nLo += cL.n; wLo += cL.wins; }
      else                { nHi += cL.n; wHi += cL.wins; }
    }

    if (nLo === 0 || nHi === 0) continue;
    const wrLo = wLo / nLo * 100;
    const wrHi = wHi / nHi * 100;
    const ciLo = 1.96 * Math.sqrt((wLo/nLo)*(1-wLo/nLo)/nLo) * 100;
    const ciHi = 1.96 * Math.sqrt((wHi/nHi)*(1-wHi/nHi)/nHi) * 100;
    const delta = wrLo - wrHi;
    const marker = delta > 3 ? ' ◀◀◀' : delta > 1.5 ? ' ◀◀' : delta > 0 ? ' ◀' : '';

    console.log(
      `  ≤${String(thresh).padStart(2)}     ` +
      `N=${String(nLo).padStart(5)}  ${wrLo.toFixed(1)}% ±${ciLo.toFixed(1)}%   ` +
      `N=${String(nHi).padStart(5)}  ${wrHi.toFixed(1)}% ±${ciHi.toFixed(1)}%   ` +
      `Δ=${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp${marker}`
    );
  }

  // ─── Zonas propuestas para implementación ────────────────────────────────

  console.log('\n');
  console.log('  ══ ZONAS PROPUESTAS (SHORT+LONG consolidado) ══════════════════════════════════════════════════════════');

  // Definimos 3 zonas candidatas basadas en hallazgo de anatomy
  const zones = [
    { name: 'BAJA  rsi1h <45  (SHORT) / >55 (LONG)', loB: 0,  hiB: 8,  dirAdj: false },
    { name: 'MEDIA rsi1h 45-59',                      loB: 9,  hiB: 11, dirAdj: false },
    { name: 'ALTA  rsi1h ≥60  (SHORT) / ≤40 (LONG)', loB: 12, hiB: 19, dirAdj: false },
  ] as const;

  // Para SHORT: zona BAJA = buckets 0..8 (rsi 0-44), MEDIA = 9-11 (45-59), ALTA = 12+ (60+)
  // Para LONG:  zona BAJA = buckets donde 100-rsi < 45 → rsi > 55 → buckets 11+ (rsi 55-99)
  //             MEDIA = rsi 45-54 → buckets 9-10
  //             ALTA  = rsi < 45 → buckets 0-8

  function zoneWR(dir: 'SHORT' | 'LONG', loRsi: number, hiRsi: number): Cell {
    const c: Cell = { n: 0, wins: 0 };
    const grid = dir === 'SHORT' ? gridS : gridL;
    for (let i = 0; i < N_BUCKETS; i++) {
      const midRsi = i * 5 + 2;
      if (midRsi < loRsi || midRsi > hiRsi) continue;
      c.n    += grid[i][0].n    + grid[i][1].n;
      c.wins += grid[i][0].wins + grid[i][1].wins;
    }
    return c;
  }

  const zoneDefs = [
    { label: 'BAJA  rsi1h  0-44  (SHORT) /  56-99 (LONG)',  s: [0,44],   l: [56,99]  },
    { label: 'MEDIA rsi1h 45-59  (SHORT) /  41-55 (LONG)',  s: [45,59],  l: [41,55]  },
    { label: 'ALTA  rsi1h 60-99  (SHORT) /   0-40 (LONG)',  s: [60,99],  l: [0,40]   },
  ];

  console.log('  Zona                                                SHORT               LONG               TOTAL');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────────────────────');

  for (const z of zoneDefs) {
    const cS = zoneWR('SHORT', z.s[0], z.s[1]);
    const cL = zoneWR('LONG',  z.l[0], z.l[1]);
    const tot: Cell = { n: cS.n + cL.n, wins: cS.wins + cL.wins };
    const wrS  = cS.n  > 0 ? (cS.wins/cS.n*100).toFixed(1)+'%'  : '—';
    const wrL  = cL.n  > 0 ? (cL.wins/cL.n*100).toFixed(1)+'%'  : '—';
    const wrT  = tot.n > 0 ? (tot.wins/tot.n*100).toFixed(1)+'%' : '—';
    const ciT  = tot.n > 0 ? '±'+(1.96*Math.sqrt((tot.wins/tot.n)*(1-tot.wins/tot.n)/tot.n)*100).toFixed(1)+'%' : '';
    console.log(`  ${z.label.padEnd(52)} ${wrS.padStart(6)} N=${String(cS.n).padStart(4)}   ${wrL.padStart(6)} N=${String(cL.n).padStart(4)}   ${wrT.padStart(6)} ${ciT}  N=${String(tot.n).padStart(5)}`);
  }

  // Score breakdown por zona
  console.log('\n  — Score breakdown por zona (SHORT+LONG) —');
  console.log('  Zona          score=4                score≥5');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────────────────────');
  for (const z of zoneDefs) {
    // score=4 (sg=0), score≥5 (sg=1)
    function zoneScore(sg: 0|1): Cell {
      const c: Cell = { n:0, wins:0 };
      for (let i = 0; i < N_BUCKETS; i++) {
        const midRsi = i*5+2;
        const inS = midRsi >= z.s[0] && midRsi <= z.s[1];
        const inL = midRsi >= z.l[0] && midRsi <= z.l[1];
        if (inS) { c.n += gridS[i][sg].n; c.wins += gridS[i][sg].wins; }
        if (inL) { c.n += gridL[i][sg].n; c.wins += gridL[i][sg].wins; }
      }
      return c;
    }
    const c4 = zoneScore(0); const c5 = zoneScore(1);
    const wr4 = c4.n>0 ? (c4.wins/c4.n*100).toFixed(1)+'%' : '—';
    const wr5 = c5.n>0 ? (c5.wins/c5.n*100).toFixed(1)+'%' : '—';
    const ci4 = c4.n>0 ? '±'+(1.96*Math.sqrt((c4.wins/c4.n)*(1-c4.wins/c4.n)/c4.n)*100).toFixed(1)+'%' : '';
    const ci5 = c5.n>0 ? '±'+(1.96*Math.sqrt((c5.wins/c5.n)*(1-c5.wins/c5.n)/c5.n)*100).toFixed(1)+'%' : '';
    const shortLabel = z.label.split(' ')[0]+' '+z.label.split(' ')[1];
    console.log(`  ${shortLabel.padEnd(14)}  ${wr4.padStart(6)} ${ci4.padEnd(9)} N=${String(c4.n).padStart(5)}   ${wr5.padStart(6)} ${ci5.padEnd(9)} N=${String(c5.n).padStart(5)}`);
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
