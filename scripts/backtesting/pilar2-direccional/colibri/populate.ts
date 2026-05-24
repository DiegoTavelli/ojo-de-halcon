/**
 * populate.ts — Aplica filtros de producción a trades exportados por el backtest.
 *
 * Usa directamente los filtros de `scripts/motor/src/colibri/filters/` —
 * misma lógica en backtest y producción, sin duplicación.
 *
 * Uso:
 *   npx tsx populate.ts --symbol=SOLUSDT [--simulate]
 *   npx tsx populate.ts --symbol=DOTUSDT --simulate
 *
 * Filtros activos (comentar/descomentar para activar/desactivar):
 *   ✅ Per-símbolo filter  — sol.filter.ts, avax.filter.ts, etc.
 *   ✅ MicroMomentum 1m    — simula las 3 reglas sobre velas 1m históricas
 *   🔲 PendingQueue        — pendiente de implementar en backtest
 *
 * Para agregar un símbolo nuevo: solo crear filters/xxx.filter.ts y registrarlo
 * en colibri.config.ts — este script lo detecta automáticamente.
 */

import * as fs      from 'fs';
import * as https   from 'https';
import * as path    from 'path';
import { fileURLToPath } from 'url';
import { COLIBRI_SYMBOLS } from '../../../motor/src/colibri/colibri.config';
import type { ColibriSignal, FilterResult } from '../../../motor/src/colibri/colibri.config';
import { loadParams, applyParamsFilter } from './filter-ab-test/params-filter';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── MicroMomentum 1m — módulo de simulación ──────────────────────────────────
// Replica exactamente las 3 reglas de micro-momentum.filter.ts sobre datos históricos.
// Para desactivar: comentar la llamada a applyMicroMomentum() en el pipeline de resultados.

const BASE_FAPI = 'https://fapi.binance.com';

interface Candle1m { open: number; high: number; low: number; close: number; volume: number; }

function microMomentumRules(candles: Candle1m[], direction: 'SHORT' | 'LONG'): { pass: boolean; reason: string } {
  if (candles.length < 3) return { pass: true, reason: 'buffer_insuficiente' };

  const last3 = candles.slice(-3);
  const last8 = candles.slice(-8);
  const last2 = candles.slice(-2);

  // Regla 1: ≥2 de las últimas 3 velas en dirección correcta
  const correct = last3.filter(c => direction === 'SHORT' ? c.close < c.open : c.close > c.open).length;
  if (correct < 2) return { pass: false, reason: `regla1: ${correct}/3 velas en dirección` };

  // Regla 2: sin vela explosiva en contra en las últimas 2
  const avgBody = last8.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / last8.length;
  for (const c of last2) {
    const body = Math.abs(c.close - c.open);
    const against = direction === 'SHORT' ? c.close > c.open : c.close < c.open;
    if (against && body > 2 * avgBody) return { pass: false, reason: `regla2: vela explosiva en contra` };
  }

  // Regla 3: 2 velas contrarias consecutivas con volumen creciente
  const [prev, last] = last2;
  const lastAgainst = direction === 'SHORT' ? last.close > last.open : last.close < last.open;
  const prevAgainst = direction === 'SHORT' ? prev.close > prev.open : prev.close < prev.open;
  if (lastAgainst && prevAgainst && last.volume > prev.volume)
    return { pass: false, reason: `regla3: vol creciente en velas contrarias` };

  return { pass: true, reason: 'OK' };
}

function fetchKlines1m(symbol: string, endTime: number): Promise<Candle1m[]> {
  return new Promise((resolve, reject) => {
    const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=8&endTime=${endTime}`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    https.get(url, (res: any) => {
      let raw = '';
      res.on('data', (d: unknown) => (raw += String(d)));
      res.on('end', () => {
        try {
          const rows = JSON.parse(raw) as [number, string, string, string, string, string, ...unknown[]][];
          resolve(rows.map(r => ({ open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] })));
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// Pending queue: si MicroMomentum falla, busca en los próximos 5 minutos (5 ventanas de 1m)
async function applyMicroMomentum(
  trade: Record<string, unknown>,
  direction: 'SHORT' | 'LONG',
): Promise<{ pass: boolean; reason: string; pendingResolved: boolean }> {
  const openTs = trade.openTs as string | undefined;
  if (!openTs) return { pass: true, reason: 'sin_timestamp', pendingResolved: false };

  const entryTime = new Date(openTs).getTime();

  // Intento 0: momento exacto de la señal
  try {
    const candles = await fetchKlines1m(SYMBOL, entryTime);
    const result = microMomentumRules(candles, direction);
    if (result.pass) return { pass: true, reason: result.reason, pendingResolved: false };

    // Pending queue: intentos 1-5 (minutos siguientes)
    for (let i = 1; i <= 5; i++) {
      await new Promise(r => setTimeout(r, 200)); // rate-limit suave
      const retryCandles = await fetchKlines1m(SYMBOL, entryTime + i * 60_000);
      const retry = microMomentumRules(retryCandles, direction);
      if (retry.pass) return { pass: true, reason: `pending+${i}min: ${retry.reason}`, pendingResolved: true };
    }

    return { pass: false, reason: result.reason, pendingResolved: false };
  } catch {
    return { pass: true, reason: 'error_api_pass', pendingResolved: false };
  }
}

// ─── Args ─────────────────────────────────────────────────────────────────────

const args     = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; }));
const SYMBOL      = (args.symbol || 'SOLUSDT').toUpperCase();
const SIMULATE    = 'simulate' in args;
const USE_PARAMS  = 'params' in args; // --params → usa filter-ab-test/SYMBOL-params.json en vez del filter de prod

// ─── Validar símbolo ──────────────────────────────────────────────────────────

const cfg = COLIBRI_SYMBOLS[SYMBOL];
if (!cfg) {
  const available = Object.keys(COLIBRI_SYMBOLS).join(', ');
  console.error(`\n❌ Símbolo no registrado: ${SYMBOL}`);
  console.error(`   Disponibles: ${available}`);
  console.error(`   Para agregar: crear filters/xxx.filter.ts y registrar en colibri.config.ts\n`);
  process.exit(1);
}

// ─── Cargar trades exportados por el backtest ─────────────────────────────────

const tradesPath = path.resolve(
  __dirname,
  '../../../../../../binance bot/binance-front/public/pilar2',
  `colibri-smcbb-${SYMBOL}-trades.json`,
);

if (!fs.existsSync(tradesPath)) {
  console.error(`\n❌ Archivo de trades no encontrado: ${tradesPath}`);
  console.error(`   Correr primero: node experiments/colibri-smcbb-backtest.cjs --symbol=${SYMBOL} --export\n`);
  process.exit(1);
}

const raw    = JSON.parse(fs.readFileSync(tradesPath, 'utf-8'));
const trades = (Array.isArray(raw) ? raw : raw.trades) as Record<string, unknown>[];

// ─── Adaptar trade del backtest al tipo ColibriSignal ─────────────────────────

function toSignal(t: Record<string, unknown>): ColibriSignal {
  return {
    symbol:    SYMBOL,
    direction: t.direction as 'SHORT' | 'LONG',
    score:     (t.score as number) ?? 0,
    entry:     (t.entry as number) ?? 0,
    tp:        (t.tp as number) ?? 0,
    sl:        (t.sl as number) ?? 0,
    volRatio:  t.volRatio as number,
    mechaPct:  t.mechaPct as number,
    btcBias:   (t.btcBias as 'BULLISH' | 'BEARISH' | 'NEUTRAL') ?? 'NEUTRAL',
    rsi15m:    t.rsi15m as number,
    rsi1h:     (t.rsi1h as number) ?? 50,
    hourUTC:   t.hourUTC as number,
    monthUTC:  t.monthUTC as number,
  };
}

// ─── Aplicar filtro de producción ─────────────────────────────────────────────

interface TradeResult extends Record<string, unknown> {
  pnl: number;
  direction: string;
  claudeDecision: string;
  claudeConviction: string | null;
  claudeScore: number | null;
  claudeResponse: string;
}

const paramsFilter = USE_PARAMS ? loadParams(SYMBOL) : null;
if (USE_PARAMS) console.log(`\n🧪 Modo params: usando filter-ab-test/${SYMBOL.toLowerCase().replace('usdt', '')}-params.json\n`);

const results: TradeResult[] = trades.map(t => {
  const signal = toSignal(t);
  const filter: FilterResult = paramsFilter
    ? applyParamsFilter(signal, paramsFilter)
    : cfg.filter(signal);
  return {
    ...t,
    claudeDecision:   filter.decision,
    claudeConviction: filter.conviction ?? null,
    claudeScore:      filter.score ?? null,
    claudeResponse:   filter.reason,
  } as TradeResult;
});

// ─── MicroMomentum — segundo paso (async, comentar bloque para desactivar) ─────

interface TradeResultWithMicro extends TradeResult {
  microPass?: boolean;
  microReason?: string;
  microPending?: boolean; // true = entró por pending queue (no en el minuto exacto)
}

const MICRO_ENABLED = true; // ← false para desactivar sin comentar nada más

async function applyMicroMomentumPass(approvedTrades: TradeResult[]): Promise<TradeResultWithMicro[]> {
  if (!MICRO_ENABLED) return approvedTrades.map(t => ({ ...t, microPass: true }));

  console.log(`\n ⏳ Simulando MicroMomentum 1m (${approvedTrades.length} trades)...`);
  const out: TradeResultWithMicro[] = [];
  for (const trade of approvedTrades) {
    const r = await applyMicroMomentum(trade, trade.direction as 'SHORT' | 'LONG');
    out.push({ ...trade, microPass: r.pass, microReason: r.reason, microPending: r.pendingResolved });
  }
  return out;
}

// ─── Estadísticas y pipeline principal ───────────────────────────────────────

function wr(group: TradeResult[]): string {
  if (!group.length) return '0';
  return (group.filter(t => t.pnl > 0).length / group.length * 100).toFixed(1);
}
function pnlStr(group: TradeResult[]): string {
  const total = group.reduce((a, t) => a + t.pnl, 0);
  return `${total >= 0 ? '+' : ''}$${total.toFixed(2)}`;
}

(async () => {
  const approved = results.filter(t => t.claudeDecision === 'ENTRAR');
  const skipped  = results.filter(t => t.claudeDecision !== 'ENTRAR');
  const alta     = approved.filter(t => t.claudeConviction === 'ALTA');
  const media    = approved.filter(t => t.claudeConviction === 'MEDIA');

  console.log(`\n${'═'.repeat(60)}`);
  console.log(` Colibrí — Filtro Producción | ${SYMBOL}`);
  console.log(`${'═'.repeat(60)}`);

  console.log(`\n MECÁNICO (sin filtro):`);
  console.log(`   ${trades.length} trades | WR ${wr(results)}% | PnL ${pnlStr(results)}`);

  console.log(`\n CLAUDE (aprobados):`);
  console.log(`   ${approved.length} aprobados | WR ${wr(approved)}% | PnL ${pnlStr(approved)}`);
  console.log(`   ${approved.filter(t => t.pnl > 0).length}W / ${approved.filter(t => t.pnl <= 0).length}L | 🚫 ${skipped.length} skip`);

  if (alta.length)  console.log(`   Convicción ALTA:  ${alta.length} trades | WR ${wr(alta)}% | PnL ${pnlStr(alta)}`);
  if (media.length) console.log(`   Convicción MEDIA: ${media.length} trades | WR ${wr(media)}% | PnL ${pnlStr(media)}`);

  const approvedShorts = approved.filter(t => t.direction === 'SHORT');
  const approvedLongs  = approved.filter(t => t.direction === 'LONG');
  if (approvedShorts.length) console.log(`   SHORTS: ${approvedShorts.length} | WR ${wr(approvedShorts)}% | PnL ${pnlStr(approvedShorts)}`);
  if (approvedLongs.length)  console.log(`   LONGS:  ${approvedLongs.length} | WR ${wr(approvedLongs)}% | PnL ${pnlStr(approvedLongs)}`);

  // Desglose de vetos
  const vetosByReason: Record<string, TradeResult[]> = {};
  skipped.forEach(t => {
    const m = t.claudeResponse?.match?.(/VETO — ([^\n|]+)/);
    const key = m ? m[1].split('(')[0].trim() : 'score bajo';
    vetosByReason[key] = vetosByReason[key] ?? [];
    vetosByReason[key].push(t);
  });

  console.log(`\n VETOS por tipo:`);
  Object.entries(vetosByReason)
    .sort((a, b) => b[1].length - a[1].length)
    .forEach(([k, g]) => {
      const total = g.reduce((a, t) => a + t.pnl, 0);
      console.log(`   ${k.padEnd(50)} N=${String(g.length).padEnd(4)} PnL evitado: ${total >= 0 ? '+' : ''}$${total.toFixed(2)}`);
    });

  const skippedWins    = skipped.filter(t => t.pnl > 0).length;
  const skippedWinPnl  = skipped.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0);
  console.log(`\n ⚠️  Ganadores salteados: ${skippedWins} / ${skipped.length} (${skipped.length ? (skippedWins / skipped.length * 100).toFixed(1) : 0}%)`);
  console.log(`   PnL perdido por saltear ganadores: $${skippedWinPnl.toFixed(2)}`);
  console.log(`   SLs evitados: ${skipped.filter(t => t.pnl <= 0).length}`);

  // ── MicroMomentum — paso 2 (comentar applyMicroMomentumPass para desactivar) ──
  const microResults = await applyMicroMomentumPass(approved);
  const microApproved = microResults.filter(t => t.microPass);
  const microRejected = microResults.filter(t => !t.microPass);
  const microPending  = microResults.filter(t => t.microPending);

  console.log(`\n MICRO-MOMENTUM 1m:`);
  console.log(`   ${microApproved.length} pasan | ${microRejected.length} rechazados | ${microPending.length} por pending queue`);
  console.log(`   WR: ${wr(microApproved)}% | PnL: ${pnlStr(microApproved)}`);

  const microShorts = microApproved.filter(t => t.direction === 'SHORT');
  const microLongs  = microApproved.filter(t => t.direction === 'LONG');
  if (microShorts.length) console.log(`   SHORTS: ${microShorts.length} | WR ${wr(microShorts)}% | PnL ${pnlStr(microShorts)}`);
  if (microLongs.length)  console.log(`   LONGS:  ${microLongs.length} | WR ${wr(microLongs)}% | PnL ${pnlStr(microLongs)}`);

  if (microRejected.length) {
    const rejWins = microRejected.filter(t => t.pnl > 0).length;
    console.log(`   Rechazados — ganadores salteados: ${rejWins}/${microRejected.length} | PnL evitado/perdido: ${pnlStr(microRejected)}`);
  }
  // ── Fin MicroMomentum ──────────────────────────────────────────────────────

  console.log(`${'═'.repeat(60)}\n`);

  if (SIMULATE) {
    console.log('(modo --simulate: archivo no modificado)\n');
    process.exit(0);
  }

  // ─── Escribir resultado ─────────────────────────────────────────────────────
  // El JSON final refleja el estado post per-símbolo filter.
  // microPass se incluye como campo para visualización en UI si se desea.
  const finalResults = results.map(r => {
    const micro = microResults.find(m => m.openTs === r.openTs && m.direction === r.direction);
    return micro ? { ...r, microPass: micro.microPass, microPending: micro.microPending } : r;
  });

  // ─── Inyectar params productivos desde colibri-params.json ────────────────
  const colibriParamsPath = path.resolve(__dirname, '../../../motor/data/colibri-params.json');
  const colibriParamsFile = fs.existsSync(colibriParamsPath)
    ? JSON.parse(fs.readFileSync(colibriParamsPath, 'utf-8'))
    : { symbols: {} };
  const symProd = colibriParamsFile.symbols?.[SYMBOL] ?? {};

  const prodParams = {
    ...(raw as any)?.params,
    tp:       symProd.tp_pct  ?? (raw as any)?.params?.tp,
    sl:       symProd.sl_pct  ?? (raw as any)?.params?.sl,
    leverage: symProd.leverage ?? (raw as any)?.params?.leverage,
    capital:  symProd.capital  ?? (raw as any)?.params?.capital,
  };

  const output = Array.isArray(raw) ? finalResults : { ...raw, params: prodParams, trades: finalResults };
  // --params → escribe en trades-sim.json para no pisar el baseline de producción
  const outPath = USE_PARAMS
    ? tradesPath.replace('.json', '-sim.json')
    : tradesPath;
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));

  const csvSrc  = path.resolve(__dirname, '../experiments', `colibri-smcbb-${SYMBOL}-15m-candles.csv`);
  const csvDest = path.resolve(__dirname, '../../../../../../binance bot/binance-front/public/pilar2', `colibri-smcbb-${SYMBOL}-15m-candles.csv`);
  if (fs.existsSync(csvSrc) && csvSrc !== csvDest) {
    fs.copyFileSync(csvSrc, csvDest);
    console.log(`✅ Candles CSV copiado → ${csvDest}`);
  }

  console.log(`✅ Escrito: ${outPath}${USE_PARAMS ? '  (modo params — baseline intacto)' : ''}\n`);
})();
