/**
 * h147 — Oracle: clasificación de vela 4h con instrumentos de precio
 *
 * ⚠️  EXPERIMENTO DE CALIBRACIÓN — MIRADA A FUTURO INTENCIONAL Y DECLARADA ⚠️
 *
 * Propósito:
 *   Medir la PRECISIÓN DE CLASIFICACIÓN de los tres presets de precio (MRM, PPP, CDF)
 *   vs la "verdad" de lo que hizo la vela 4h siguiente.
 *
 *   El modelo sesgado UI clasificaba cada vela 4h correctamente (porque miraba el futuro)
 *   y obtenía ~68% WR. Queremos saber: con instrumentos honestos de precio,
 *   ¿qué % de velas 4h clasificamos correctamente?
 *
 * Metodología:
 *   Para cada vela 4h en el período OOS:
 *     1. Calcular MRM + PPP + CDF desde barras CERRADAS anteriores (honesto)
 *     2. Determinar el "voto" combinado de los instrumentos (SHORT/LONG/NEUTRAL)
 *     3. Comparar con la dirección REAL de la PRÓXIMA vela (close > open = BULL)
 *        ← esta es la única mirada a futuro, explícitamente declarada
 *     4. Medir: accuracy de clasificación en % de velas correctamente predichas
 *
 * Output principal:
 *   T1: Accuracy del voto combinado vs dirección real de la vela siguiente
 *   T2: Accuracy por N de consenso MRM (0-4)
 *   T3: Accuracy PPP multi-escala
 *   T4: Accuracy CDF
 *   T5: Accuracy conjunción MRM≥3 + regime≥3 (conectar con h146)
 *   T6: Distribución de clasificaciones (% BULL / BEAR / NEUTRAL predichos)
 *       vs distribución real — para ver si el clasificador está sesgado
 *
 * NOTA METODOLÓGICA:
 *   Esta prueba NO es un test de WR de trades. Es un test de CLASIFICACIÓN.
 *   El resultado informa cuánto del gap (54.5% → 68%) podemos cerrar con
 *   instrumentos honestos. Si la accuracy de clasificación es 55-60%,
 *   la traducción estimada al WR es proporcional.
 *
 * Símbolos: SOL, ETH, BTC, ADA, XRP | Período: OOS 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { build4hContextMap, BarContext4h } from '../framework/data/context-builder';
import { calcMrm }             from '../presets/s1/price-momentum-multi-scale';
import { calcPpp, pppMultiVote } from '../presets/s1/price-percentile';
import { calcCdf, cdfVote }    from '../presets/s1/candle-direction-freq';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);   // historia para warm-up de indicadores
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── Acumuladores ──────────────────────────────────────────────────────────────

interface Acc { total: number; correct: number; }
const na = (): Acc => ({ total: 0, correct: 0 });
function hit(a: Acc, isCorrect: boolean) { a.total++; if (isCorrect) a.correct++; }
function pct(a: Acc): string {
  if (a.total < 10) return `  n<10  N=${String(a.total).padStart(4)}      `;
  return `${((a.correct / a.total * 100).toFixed(1) + '%').padStart(6)} N=${String(a.total).padStart(4)}`;
}

// ── Lógica de clasificación combinada ────────────────────────────────────────

/**
 * Voto combinado de los tres instrumentos de precio.
 * Cada instrumento contribuye con 0 o 1 voto para SHORT y 0 o 1 para LONG.
 *
 * SHORT: mrmVote≥3, pppVote CORTO favorable (perc20>60), cdfVote SHORT
 * LONG:  mrmVote≥3 LONG, pppVote LARGO favorable, cdfVote LONG
 *
 * Si SHORT votos > LONG votos → clasificar BEAR
 * Si LONG votos > SHORT votos → clasificar BULL
 * Si empate o ambos 0 → NEUTRAL
 */
type Prediction = 'BULL' | 'BEAR' | 'NEUTRAL';

function classify(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
): { pred: Prediction; shortVotes: number; longVotes: number; mrmS: number; mrmL: number; pppS: number; pppL: number; cdfS: number; cdfL: number } {
  const mrm = calcMrm(map4h, ctx, 'SHORT');
  const mrmL = calcMrm(map4h, ctx, 'LONG');
  const ppp = calcPpp(map4h, ctx);
  const cdf = calcCdf(map4h, ctx);

  // Votos SHORT
  const mrmS = mrm.valid ? mrm.vote : 0;       // 0-4
  const pppSvote = pppMultiVote(ppp, 'SHORT');  // 0-3
  const cdfSvote = (cdfVote(cdf, 'SHORT') === true) ? 1 : 0;

  // Votos LONG
  const mrmLv = mrmL.valid ? mrmL.vote : 0;
  const pppLvote = pppMultiVote(ppp, 'LONG');
  const cdfLvote = (cdfVote(cdf, 'LONG') === true) ? 1 : 0;

  // Normalizar a escala comparable: MRM max=4, PPP max=3, CDF max=1 → total max=8
  const shortScore = mrmS + pppSvote + cdfSvote;
  const longScore  = mrmLv + pppLvote + cdfLvote;

  let pred: Prediction;
  if (shortScore > longScore && shortScore >= 4) pred = 'BEAR';
  else if (longScore > shortScore && longScore >= 4) pred = 'BULL';
  else pred = 'NEUTRAL';

  return { pred, shortVotes: shortScore, longVotes: longScore,
           mrmS, mrmL: mrmLv, pppS: pppSvote, pppL: pppLvote, cdfS: cdfSvote, cdfL: cdfLvote };
}

// ── Acumuladores de resultados ────────────────────────────────────────────────

// T1: accuracy global por predicción
const t1 = { BULL: na(), BEAR: na(), NEUTRAL: na(), ALL: na() };

// T2: accuracy por mrmVote SHORT (0-4)
const t2mrmS: Acc[] = [0,1,2,3,4].map(() => na());

// T3: accuracy PPP short score (0-3)
const t3ppp: Acc[] = [0,1,2,3].map(() => na());

// T4: accuracy CDF short vote (0 o 1)
const t4cdf = { YES: na(), NO: na() };

// T5: conjunción fuerte (shortScore≥6 de 8)
const t5 = { STRONG_SHORT: na(), STRONG_LONG: na(), WEAK: na() };

// T6: distribución
let nBull = 0, nBear = 0, nNeutral = 0;
let nRealBull = 0, nRealBear = 0;

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const c4h = await fetchCandles(symbol, '4h', FROM, TO, true);
  if (!c4h.length) return;

  const map4h = build4hContextMap(c4h);

  // Iterar sobre velas 4h en el período OOS
  for (let i = 0; i < c4h.length - 1; i++) {
    const bar = c4h[i];
    if (bar.ts < OOS_FROM) continue;

    const ctx = map4h.get(bar.ts);
    if (!ctx) continue;

    // ← MIRADA A FUTURO DECLARADA: la barra SIGUIENTE (i+1) es la verdad
    const nextBar = c4h[i + 1];
    const realDir: 'BULL' | 'BEAR' = nextBar.c >= nextBar.o ? 'BULL' : 'BEAR';

    // Clasificar con instrumentos honestos (solo barras ≤ bar.ts)
    const { pred, shortVotes, longVotes, mrmS, mrmL, pppS, pppL, cdfS, cdfL } = classify(map4h, ctx);

    // Accuracy: ¿predicción coincide con dirección real?
    const correctBear = pred === 'BEAR' && realDir === 'BEAR';
    const correctBull = pred === 'BULL' && realDir === 'BULL';
    const isCorrect   = correctBear || correctBull;

    // T1
    hit(t1[pred], isCorrect || pred === 'NEUTRAL'); // NEUTRAL: no cuenta como correcto/incorrecto
    hit(t1.ALL, isCorrect);

    // Para NEUTRAL, accuracy tiene significado distinto — cuántas veces era razonable no clasificar
    // Se reporta por separado.

    // T2: MRM SHORT vote
    if (mrmS >= 0 && mrmS <= 4) hit(t2mrmS[mrmS], realDir === 'BEAR');

    // T3: PPP SHORT vote
    if (pppS >= 0 && pppS <= 3) hit(t3ppp[pppS], realDir === 'BEAR');

    // T4: CDF SHORT
    if (cdfS === 1) hit(t4cdf.YES, realDir === 'BEAR');
    else            hit(t4cdf.NO,  realDir === 'BEAR');

    // T5: conjunción fuerte
    if (shortVotes >= 6)      hit(t5.STRONG_SHORT, realDir === 'BEAR');
    else if (longVotes >= 6)  hit(t5.STRONG_LONG,  realDir === 'BULL');
    else                      hit(t5.WEAK, isCorrect);

    // T6: distribución
    if (pred === 'BULL')    nBull++;
    else if (pred === 'BEAR') nBear++;
    else                    nNeutral++;
    if (realDir === 'BULL') nRealBull++;
    else                    nRealBear++;
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const SEP = '═'.repeat(72);

async function main() {
  console.log('h147 — Oracle: clasificación de vela 4h con MRM + PPP + CDF');
  console.log('⚠️  CALIBRACIÓN — mirada a futuro intencional y declarada');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
    console.log('ok');
  }

  const totalBars = t1.ALL.total + t1.NEUTRAL.total;
  console.log(`\nTotal velas 4h OOS evaluadas: ${totalBars}`);

  // ── T1: accuracy global ───────────────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T1 — Accuracy de clasificación global');
  console.log(' (% de veces que la predicción coincide con la dirección real de la vela siguiente)');
  console.log(SEP);
  console.log(` Pred BEAR  correcta (pred=BEAR & real=BEAR): ${pct(t1.BEAR)}`);
  console.log(` Pred BULL  correcta (pred=BULL & real=BULL): ${pct(t1.BULL)}`);
  console.log(` Pred NEUTRAL (no clasifica):                  N=${t1.NEUTRAL.total} → ${((t1.NEUTRAL.total/totalBars)*100).toFixed(1)}% de las barras`);
  console.log(` Accuracy sobre clasificadas (BEAR+BULL):      ${pct(t1.ALL)}`);
  console.log(`\n Referencia: modelo sesgado clasificaba ~100% correctamente → WR 68%`);
  console.log(` Baseline honesto actual:  WR 54.5% (sin ningún clasificador)`);

  // ── T2: MRM vote como predictor de BEAR ──────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T2 — Accuracy MRM: cuánto predice BEAR la próxima vela (voto SHORT 0-4)');
  console.log(' (% de veces que la vela siguiente fue efectivamente bajista)');
  console.log(SEP);
  console.log(` MRM vote │ % vela siguiente fue BEAR`);
  console.log(` ─────────┼───────────────────────────`);
  for (let v = 0; v <= 4; v++) {
    console.log(`   ${v}/4     │ ${pct(t2mrmS[v])}`);
  }

  // ── T3: PPP vote ─────────────────────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T3 — Accuracy PPP: precio en zona alta del rango → ¿vela siguiente fue BEAR?');
  console.log(SEP);
  console.log(` PPP SHORT │ % vela siguiente fue BEAR`);
  console.log(` ──────────┼───────────────────────────`);
  for (let v = 0; v <= 3; v++) {
    console.log(`   ${v}/3     │ ${pct(t3ppp[v])}`);
  }

  // ── T4: CDF vote ─────────────────────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T4 — Accuracy CDF: mayoría de velas recientes bajistas → ¿vela siguiente fue BEAR?');
  console.log(SEP);
  console.log(` CDF SHORT │ % vela siguiente fue BEAR`);
  console.log(` ──────────┼───────────────────────────`);
  console.log(` SÍ (>60%b)│ ${pct(t4cdf.YES)}`);
  console.log(` NO (<60%b)│ ${pct(t4cdf.NO)}`);

  // ── T5: conjunción fuerte ─────────────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T5 — Conjunción fuerte (score ≥ 6/8 puntos en una dirección)');
  console.log(SEP);
  console.log(` Caso              │ Accuracy   │ Nota`);
  console.log(` ──────────────────┼────────────┼──────────────────────────────`);
  console.log(` STRONG SHORT (≥6) │ ${pct(t5.STRONG_SHORT)} │ % veces la vela siguiente fue BEAR`);
  console.log(` STRONG LONG  (≥6) │ ${pct(t5.STRONG_LONG)}  │ % veces la vela siguiente fue BULL`);
  console.log(` WEAK (<6)         │ ${pct(t5.WEAK)}          │ accuracy cuando no hay consenso`);

  // ── T6: distribución ─────────────────────────────────────────────────────
  console.log(`\n\n${SEP}`);
  console.log(' T6 — Distribución: ¿qué clasifica el modelo vs la realidad?');
  console.log(SEP);
  console.log(` PREDICHO:  BEAR=${nBear} (${(nBear/totalBars*100).toFixed(1)}%)  BULL=${nBull} (${(nBull/totalBars*100).toFixed(1)}%)  NEUTRAL=${nNeutral} (${(nNeutral/totalBars*100).toFixed(1)}%)`);
  console.log(` REAL:      BEAR=${nRealBear} (${(nRealBear/totalBars*100).toFixed(1)}%)  BULL=${nRealBull} (${(nRealBull/totalBars*100).toFixed(1)}%)`);
  console.log(` Ratio BEAR real: ${(nRealBear/(nRealBear+nRealBull)*100).toFixed(1)}% — si el clasificador es aleatorio debería dar ~50%`);

  console.log('\n\nFIN h147');
}

main().catch(console.error);
