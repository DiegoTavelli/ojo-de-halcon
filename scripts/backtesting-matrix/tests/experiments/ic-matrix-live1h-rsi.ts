/**
 * tests/ic-matrix-live1h-rsi.ts
 *
 * Hipótesis: Computar RSI y S1 de 1h usando velas 15m (actualizadas cada 15m)
 * en lugar de esperar el cierre de la vela 1h permite:
 *   a) Filtrar mejor los trades actuales (WR más alto cuando live 1h está alineado)
 *   b) Detectar el setup hasta 45 min antes del cierre 1h formal
 *
 * Equivalencia matemática exacta (sin lookahead):
 *   RSI-14 en 1h   = RSI-56  en 15m
 *   EMA-13 en 1h   = EMA-52  en 15m
 *   MACD(12,26,9) en 1h = MACD(48,104,36) en 15m
 *   S1_1h_live = EMA-52 subiendo/bajando + MACD-hist subiendo/bajando
 *
 * Grupos de análisis:
 *   A — 1h cerrada alineada (ctx1h confirma BEAR/BULL)
 *   B — live 1h alineada PERO 1h cerrada no confirmó aún  ← anticipación real
 *   C — ninguna alineada
 *   D — live 1h alineada (A ∪ B) — para medir WR del nuevo filtro completo
 *
 * Para cada grupo: N, WR, PnL@5x — SHORT y LONG separados.
 * También: minutos de anticipación promedio para grupo B.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { ema } from '../framework/indicators/index';

// ─── Universo y período ───────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','INJUSDT','LINKUSDT','ATOMUSDT','NEARUSDT',
  'AVAXUSDT','DOTUSDT','ARBUSDT','ENAUSDT','XRPUSDT',
  'ADAUSDT','BNBUSDT','APTUSDT','LDOUSDT','OPUSDT',
].join(',').split(',');

const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// ─── Indicadores equivalentes 1h → 15m ───────────────────────────────────────

/**
 * RSI Wilder con período configurable.
 * RSI-56 en 15m ≡ RSI-14 en 1h (4 velas 15m por cada 1h).
 */
function calcRsi(closes: number[], period: number): number[] {
  const n   = closes.length;
  const out = new Array<number>(n).fill(NaN);
  if (n <= period) return out;

  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);

  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

/**
 * S1 equivalente 1h computado en 15m.
 * EMA-52 (≡ EMA-13 en 1h) + MACD-hist(48,104,36) (≡ MACD(12,26,9) en 1h).
 * BEAR si ambos bajando, BULL si ambos subiendo, NEUTRAL resto.
 */
function calcS1Live1h(closes: number[]): ('BULL' | 'BEAR' | 'NEUTRAL')[] {
  const n      = closes.length;
  const result = new Array<'BULL' | 'BEAR' | 'NEUTRAL'>(n).fill('NEUTRAL');
  if (n < 110) return result;  // necesitamos al menos ~104 velas para MACD

  const e52   = ema(closes, 52);
  const ml48  = ema(closes, 48);
  const ml104 = ema(closes, 104);
  const line  = ml48.map((v, i) => v - ml104[i]);
  const sig   = ema(line, 36);
  const hist  = line.map((v, i) => v - sig[i]);

  for (let i = 1; i < n; i++) {
    const bullE = e52[i]   > e52[i - 1];
    const bullH = hist[i]  > hist[i - 1];
    if (!bullE && !bullH) result[i] = 'BEAR';
    else if (bullE && bullH) result[i] = 'BULL';
    else result[i] = 'NEUTRAL';
  }
  return result;
}

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface Bucket { n: number; wins: number; anticipMinutes: number[] }
interface DirBuckets { short: Bucket; long: Bucket }

function mkBuckets(): DirBuckets {
  return {
    short: { n: 0, wins: 0, anticipMinutes: [] },
    long:  { n: 0, wins: 0, anticipMinutes: [] },
  };
}

function add(b: DirBuckets, dir: 'SHORT' | 'LONG', result: 'TP' | 'SL', minutes?: number): void {
  const side = dir === 'SHORT' ? b.short : b.long;
  side.n++;
  if (result === 'TP') side.wins++;
  if (minutes !== undefined) side.anticipMinutes.push(minutes);
}

function fmtB(b: Bucket): string {
  if (b.n === 0) return '    0      —         —      —';
  const wr  = (b.wins / b.n * 100).toFixed(1) + '%';
  const ci  = (1.96 * Math.sqrt((b.wins/b.n)*(1-b.wins/b.n)/b.n)*100).toFixed(1);
  const pnl = ((b.wins * 1.5 - (b.n - b.wins)) * 5).toFixed(0);
  const ant = b.anticipMinutes.length > 0
    ? (b.anticipMinutes.reduce((a, v) => a + v, 0) / b.anticipMinutes.length).toFixed(0) + 'm'
    : ' —';
  return `${String(b.n).padStart(5)}  ${wr.padStart(5)} ±${ci.padStart(4)}%  ${(Number(pnl)>=0?'+':'')+(pnl).padStart(6)}  anticip≈${ant}`;
}

// ─── Helpers de alineación ────────────────────────────────────────────────────

/**
 * Calcula cuántas velas 15m (× 15 min) han pasado desde que RSI-56 superó el umbral
 * por última vez antes del índice dado. Devuelve minutos. Sirve para medir anticipación.
 */
function minutesSinceRsi56Cross(
  rsi56: number[], idx: number, threshold: number, dir: 'SHORT' | 'LONG',
): number {
  const crossed = (r: number) => dir === 'SHORT' ? r >= threshold : r <= threshold;
  for (let j = idx - 1; j >= Math.max(0, idx - 20); j--) {
    if (!crossed(rsi56[j])) return (idx - j) * 15;
  }
  return 0;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Grupo A: 1h cerrada alineada (comportamiento actual con map1h)
  const grpA = mkBuckets();
  // Grupo B: live 1h alineada PERO 1h cerrada no confirmó aún (anticipación pura)
  const grpB = mkBuckets();
  // Grupo C: ninguna alineada
  const grpC = mkBuckets();
  // Grupo D: live 1h alineada (A ∪ B) — para ver WR del nuevo filtro completo
  const grpD = mkBuckets();

  console.log('\n  Cargando datos...\n');

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  ${symbol.padEnd(12)}`);

    const bars4h  = await fetchCandles(symbol, '4h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h',  FROM_OOS - CTX_EXTRA,    TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);
    const map4h   = build4hContextMap(bars4h);
    const map1h   = build1hContextMap(bars1h);

    // Indicadores live 1h desde 15m
    const closes15m = bars15m.map(b => b.c);
    const rsi56     = calcRsi(closes15m, 56);     // RSI-14 en 1h equivalente
    const s1Live1h  = calcS1Live1h(closes15m);    // S1 1h equivalente

    // Señales baseline — mismos filtros producción
    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM_OOS, to: TO_OOS,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nSig = 0;

    for (const sig of signals) {
      if (!sig.c0Ok)    continue;
      if (!sig.h3Ok)    continue;
      if (!sig.fgOk)    continue;
      if (sig.score < 4) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const i   = sig.m1Idx;
      const dir = sig.dir;
      const res = sim.result as 'TP' | 'SL';

      // Estado de la 1h CERRADA en el momento del M1
      // En Triple Screen, para SHORT: la 1h está en PULLBACK (wave BULL con RSI elevado)
      // No buscamos 1h BEAR — buscamos 1h RSI alto que indica el pullback llegó a zona
      const ctx1h      = sig.ctx1h;
      const RSI1H_ZONE = 55; // umbral: RSI 1h en zona de pullback SHORT / ≤45 para LONG
      const closed1hOk = dir === 'SHORT'
        ? ctx1h.rsi >= RSI1H_ZONE
        : ctx1h.rsi <= (100 - RSI1H_ZONE);

      // Estado live 1h en el momento del M1 (RSI-56 desde 15m cerradas)
      const rsiLive  = rsi56[i];
      const live1hOk = dir === 'SHORT'
        ? rsiLive >= RSI1H_ZONE
        : rsiLive <= (100 - RSI1H_ZONE);

      // Clasificar en grupos
      if (closed1hOk) {
        add(grpA, dir, res);
        add(grpD, dir, res);
      } else if (live1hOk) {
        // Anticipación: cuántos minutos antes cruzó RSI-56 el umbral vs cuándo cerraría la 1h
        const msIntoCurrentHour = (sig.ts * 1000) % 3_600_000;
        const msToHourClose     = 3_600_000 - msIntoCurrentHour;
        const minutesAnticip    = Math.round(msToHourClose / 60_000);
        add(grpB, dir, res, minutesAnticip);
        add(grpD, dir, res);
      } else {
        add(grpC, dir, res);
      }

      nSig++;
    }

    console.log(`${String(nSig).padStart(4)} señales`);
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────────

  console.log('\n');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  LIVE 1H RSI — RSI-56 desde 15m vs RSI-14 desde 1h cerrada');
  console.log('  OOS 2024-06-01 → hoy | Filtros: c0+h3+fg+score≥4');
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════');
  console.log('  Grupo  Descripción                Dir      N       WR ±CI95      PnL@5x   Anticipación');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────');
  console.log(`  A      1h cerrada alineada         SHORT  ${fmtB(grpA.short)}`);
  console.log(`         (comportamiento actual)      LONG   ${fmtB(grpA.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────');
  console.log(`  B      live 1h OK, 1h cerrada NO   SHORT  ${fmtB(grpB.short)}`);
  console.log(`         (anticipación pura)          LONG   ${fmtB(grpB.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────');
  console.log(`  C      ninguna alineada             SHORT  ${fmtB(grpC.short)}`);
  console.log(`                                      LONG   ${fmtB(grpC.long)}`);
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────');
  console.log(`  D      live 1h alineada (A∪B)       SHORT  ${fmtB(grpD.short)}`);
  console.log(`         (nuevo filtro completo)       LONG   ${fmtB(grpD.long)}`);
  console.log('  ══════════════════════════════════════════════════════════════════════════════════════════');

  // Consolidado
  const tots = [
    { name: 'A (1h cerrada)', b: grpA },
    { name: 'B (anticip.)  ', b: grpB },
    { name: 'C (sin alin.) ', b: grpC },
    { name: 'D (live, A∪B) ', b: grpD },
  ];

  console.log('\n  CONSOLIDADO (SHORT + LONG):');
  console.log('  ──────────────────────────────────────────────────────────────────────────────────────────');
  for (const { name, b } of tots) {
    const n = b.short.n + b.long.n;
    const w = b.short.wins + b.long.wins;
    if (n === 0) continue;
    const wr  = (w / n * 100).toFixed(1);
    const ci  = (1.96 * Math.sqrt((w/n)*(1-w/n)/n)*100).toFixed(1);
    const pnl = ((w*1.5-(n-w))*5).toFixed(0);
    const allMins = [...b.short.anticipMinutes, ...b.long.anticipMinutes];
    const ant = allMins.length > 0
      ? `anticip≈${(allMins.reduce((a,v)=>a+v,0)/allMins.length).toFixed(0)}m`
      : '';
    console.log(`  ${name}  N=${String(n).padStart(5)}  WR=${wr}% ±${ci}%  PnL=${pnl}  ${ant}`);
  }

  console.log('\n  LECTURA ESPERADA:');
  console.log('  • WR(A) > WR(C): la alineación 1h cerrada filtra bien — lógica ya conocida');
  console.log('  • WR(B) ≈ WR(A): el live 1h captura señales de calidad similar antes del cierre 1h');
  console.log('  • WR(D) > WR(total sin filtro): el nuevo filtro live 1h agrega valor');
  console.log('  • Anticipación grupo B: cuántos minutos antes llega la señal con live 1h');
  console.log('  • Si WR(B) << WR(A): el cierre formal de la 1h es necesario — no anticipar');
}

main().catch(e => { console.error(e.message); process.exit(1); });
