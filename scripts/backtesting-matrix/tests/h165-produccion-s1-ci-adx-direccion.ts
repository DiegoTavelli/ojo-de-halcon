/**
 * h165 — Modelo producción: S1 Elder Impulse + CI/ADX como filtro de dirección
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * CONTEXTO
 * ─────────────────────────────────────────────────────────────────────────────
 * El motor productivo actual detecta la tendencia así:
 *
 *   S1 (4h) — Elder Impulse System (Wilder):
 *     EMA13 subiendo Y MACD hist subiendo → BULL
 *     EMA13 bajando Y MACD hist bajando   → BEAR
 *     cualquier combinación mixta          → NEUTRAL
 *
 *   S2 (1h) — Régimen CI + ADX:
 *     CI > 62 AND ADX < 25  → LATERAL     (rango puro)
 *     CI 50-62 AND ADX < 20 → GRIS_CLEAN  (transición tranquila)
 *     CI 50-62 AND ADX ≥ 20 → GRIS_NOISY  (transición con fuerza)
 *     CI < 50               → TRENDING    (tendencia activa)
 *     fuera de rangos        → null        (zona ambigua — no operar)
 *
 * MODELO TESTEADO AQUÍ:
 *   Filtro de dirección basado en producción, sin ninguna capa extra:
 *
 *     S1=BULL  → acepta solo LONG  (la marea sube)
 *     S1=BEAR  → acepta solo SHORT (la marea baja)
 *     S1=NEUTRAL + régimen LATERAL|GRIS_CLEAN|GRIS_NOISY → acepta ambos
 *     S1=NEUTRAL + TRENDING → skip (hay fuerza pero sin dirección clara en 4h)
 *     régimen null → skip (zona ambigua)
 *
 *   Único gate de entrada: anchorFired=true (FS 15m confirmado por acumulación)
 *
 * DIFERENCIA CON EL TRABAJO ANTERIOR (h144-h164):
 *   El trabajo anterior construyó un clasificador propio con regime_score (5 condiciones)
 *   + consecImpulse=2 + gate S2 (rpr/rsiDiv). Es más restrictivo y está pendiente
 *   de validación completa.
 *   Este test usa la lógica que YA CORRE en producción, sin modificaciones.
 *   Los dos modelos son independientes — no se contaminan.
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   ctx4h.s1 → vela 4h cerrada ✓ (build4hContextMap usa slice(0,-1))
 *   CI/ADX 1h → calculados sobre array 1h hasta idx-1 (cerrada) ✓
 *   anchorFired → vela 15m cerrada ✓
 *   sim-1m → post-fill ✓
 *
 * PREGUNTA:
 *   ¿La lógica de dirección de producción (Elder Impulse + CI/ADX) tiene
 *   poder discriminatorio real sobre el baseline anchor puro?
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
} from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT',
  'PENDLEUSDT', 'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'SEIUSDT', 'LDOUSDT',
  'RUNEUSDT', 'TIAUSDT', 'ENAUSDT', 'JUPUSDT', 'WIFUSDT',
  'BNBUSDT', 'RENDERUSDT', 'STRKUSDT', 'XRPUSDT', 'ETHUSDT',
  'FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'ADAUSDT', 'DOGEUSDT',
  'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT', 'VETUSDT',
  'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT',
  'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT',
  'ZECUSDT', 'KSMUSDT', 'FILUSDT',
];

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

// ─── Régimen CI + ADX ─────────────────────────────────────────────────────────
// CI y ADX ya están pre-calculados en BarContext1h (sig.ctx1h.ci / sig.ctx1h.adx)
// Mismas thresholds que producción (getCiRegime en ic-matrix.service.ts)

type Regime = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING' | null;

function getRegime(ci: number, adx: number): Regime {
  if (ci > 62 && adx < 25)           return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20)  return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50)                        return 'TRENDING';
  return null;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o==='TP'||o==='LOCK') c.win++; }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(5)}`;
  const w = c.win/c.n;
  const ev = (w*1.2-(1-w)).toFixed(3);
  const d = ref&&ref.n>=5 ? ` (${((w-ref.win/ref.n)*100>=0?'+':'')}${((w-ref.win/ref.n)*100).toFixed(1)}pp)` : '';
  return `${((w*100).toFixed(1)+'%').padStart(6)}  N=${String(c.n).padStart(5)}  EV=${ev.padStart(7)}${d}`;
}

// Globales
const ANCHOR_ONLY   = nc();  // baseline: anchor sin ningún filtro de dirección
const BULL_LONG     = nc();  // S1=BULL → solo LONG
const BEAR_SHORT    = nc();  // S1=BEAR → solo SHORT
const NEUTRAL_BOTH  = nc();  // S1=NEUTRAL + LATERAL|GRIS → ambas dirs
const NEUTRAL_L     = nc();  // S1=NEUTRAL + LATERAL|GRIS → solo LONG
const NEUTRAL_S     = nc();  // S1=NEUTRAL + LATERAL|GRIS → solo SHORT
const PROD_MODEL    = nc();  // unión: BULL_LONG + BEAR_SHORT + NEUTRAL_BOTH

// Por régimen S2 dentro del modelo
const byRegime: Record<string, Cell> = {
  LATERAL: nc(), GRIS_CLEAN: nc(), GRIS_NOISY: nc(), TRENDING: nc(),
};

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // busyUntil separado por dirección — igual que h164
  let busyUntilL = 0;
  let busyUntilS = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM)  continue;
    if (!sig.anchorFired)   continue;

    const busy = sig.dir === 'LONG' ? busyUntilL : busyUntilS;
    if (sig.ts < busy)      continue;

    // S1 = Elder Impulse del símbolo (4h cerrada) — idéntico a producción
    // ctx4h está en RawSignal directamente (BarContext4h)
    const s1 = sig.ctx4h.s1; // 'BULL' | 'BEAR' | 'NEUTRAL'

    // CI/ADX 1h cerrada — ya calculados en BarContext1h (build1hContextMap)
    const ci    = sig.ctx1h.ci;
    const adx   = sig.ctx1h.adx;
    const regime = getRegime(ci, adx);

    // Simulación
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    if (sig.dir === 'LONG')  busyUntilL = wf.exitTs ?? 0;
    else                     busyUntilS = wf.exitTs ?? 0;

    const o = wf.outcome;

    // Baseline: anchor solo, sin filtro de dirección
    hit(ANCHOR_ONLY, o);

    // Modelo producción — aplicar lógica de dirección
    if (s1 === 'BULL' && sig.dir === 'LONG') {
      hit(BULL_LONG, o);
      hit(PROD_MODEL, o);
    } else if (s1 === 'BEAR' && sig.dir === 'SHORT') {
      hit(BEAR_SHORT, o);
      hit(PROD_MODEL, o);
    } else if (s1 === 'NEUTRAL' && regime && regime !== 'TRENDING') {
      hit(NEUTRAL_BOTH, o);
      hit(PROD_MODEL, o);
      if (sig.dir === 'LONG')  hit(NEUTRAL_L, o);
      if (sig.dir === 'SHORT') hit(NEUTRAL_S, o);
    }
    // NEUTRAL+TRENDING y regime=null → no cuentan en el modelo

    // Por régimen (dentro del modelo productivo)
    if (regime && ((s1 === 'BULL' && sig.dir === 'LONG') ||
                   (s1 === 'BEAR' && sig.dir === 'SHORT') ||
                   (s1 === 'NEUTRAL' && regime !== 'TRENDING'))) {
      hit(byRegime[regime], o);
    }
  }

  console.log(`  ${symbol} completado`);
}

async function main() {
  console.log('h165 — Modelo producción: Elder Impulse S1 + CI/ADX régimen');
  console.log('  Lógica idéntica a ic-matrix.service.ts (calcImpulse + getCiRegime)');
  console.log(`  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0,10)}  |  Símbolos: ${SYMBOLS.length}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  const oosMonths = (TO - OOS_FROM) / (1000*60*60*24*30.44);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' BASELINE — anchor puro (sin filtro de dirección)');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  ${fmt(ANCHOR_ONLY)}`);
  console.log(`  Frecuencia: ${(ANCHOR_ONLY.n/oosMonths).toFixed(1)} señales/mes`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' MODELO PRODUCCIÓN — S1 + CI/ADX como filtro de dirección');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Total modelo:         ${fmt(PROD_MODEL, ANCHOR_ONLY)}`);
  console.log(`  Frecuencia: ${(PROD_MODEL.n/oosMonths).toFixed(1)} señales/mes`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' POR ESTADO S1');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  S1=BULL  → LONG  solo:    ${fmt(BULL_LONG,  ANCHOR_ONLY)}`);
  console.log(`  S1=BEAR  → SHORT solo:    ${fmt(BEAR_SHORT, ANCHOR_ONLY)}`);
  console.log(`  S1=NEUTRAL + LATERAL|GRIS ${fmt(NEUTRAL_BOTH, ANCHOR_ONLY)}`);
  console.log(`    └─ LONG  en NEUTRAL:    ${fmt(NEUTRAL_L)}`);
  console.log(`    └─ SHORT en NEUTRAL:    ${fmt(NEUTRAL_S)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' POR RÉGIMEN CI/ADX (dentro del modelo)');
  console.log('══════════════════════════════════════════════════════════════');
  for (const [reg, cell] of Object.entries(byRegime)) {
    const pct = PROD_MODEL.n>0 ? ((cell.n/PROD_MODEL.n)*100).toFixed(1)+'%' : '--';
    console.log(`  ${reg.padEnd(12)} ${fmt(cell, ANCHOR_ONLY)}  (${pct} del modelo)`);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' COBERTURA — qué porcentaje del anchor cubre el modelo');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  ${((PROD_MODEL.n/ANCHOR_ONLY.n)*100).toFixed(1)}% de señales anchor entran al modelo`);
  console.log(`  ${(100-PROD_MODEL.n/ANCHOR_ONLY.n*100).toFixed(1)}% filtradas (dirección incorrecta o zona ambigua)`);

  console.log('\n──────────────────────────────────────────────────────────────');
  console.log(' NOTA DE DISEÑO');
  console.log('  Este modelo NO usa regime_score ni consecImpulse (h144-h164).');
  console.log('  Es la lógica que YA corre en producción, validada aquí en OOS.');
  console.log('  Si el modelo productivo discrimina, la comparación con el');
  console.log('  clasificador nuevo (h161: 59.7% N=812) tiene sentido.');
  console.log('──────────────────────────────────────────────────────────────');
}

main().catch(console.error);
