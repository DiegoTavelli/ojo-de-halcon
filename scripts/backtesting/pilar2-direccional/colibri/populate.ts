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
 * Para agregar un símbolo nuevo: solo crear filters/xxx.filter.ts y registrarlo
 * en colibri.config.ts — este script lo detecta automáticamente.
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { COLIBRI_SYMBOLS } from '../../../motor/src/colibri/colibri.config';
import type { ColibriSignal, FilterResult } from '../../../motor/src/colibri/colibri.config';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── Args ─────────────────────────────────────────────────────────────────────

const args     = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; }));
const SYMBOL   = (args.symbol || 'SOLUSDT').toUpperCase();
const SIMULATE = 'simulate' in args;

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

const results: TradeResult[] = trades.map(t => {
  const filter: FilterResult = cfg.filter(toSignal(t));
  return {
    ...t,
    claudeDecision:   filter.decision,
    claudeConviction: filter.conviction ?? null,
    claudeScore:      filter.score ?? null,
    claudeResponse:   filter.reason,
  } as TradeResult;
});

// ─── Estadísticas ─────────────────────────────────────────────────────────────

const approved = results.filter(t => t.claudeDecision === 'ENTRAR');
const skipped  = results.filter(t => t.claudeDecision !== 'ENTRAR');
const alta     = approved.filter(t => t.claudeConviction === 'ALTA');
const media    = approved.filter(t => t.claudeConviction === 'MEDIA');

function wr(group: TradeResult[]): string {
  if (!group.length) return '0';
  return (group.filter(t => t.pnl > 0).length / group.length * 100).toFixed(1);
}
function pnlStr(group: TradeResult[]): string {
  const total = group.reduce((a, t) => a + t.pnl, 0);
  return `${total >= 0 ? '+' : ''}$${total.toFixed(2)}`;
}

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
  const m = t.claudeResponse?.match?.(/🚫 SKIP — ([^\n|]+)/);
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

const skippedWins = skipped.filter(t => t.pnl > 0).length;
const skippedWinPnl = skipped.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0);
console.log(`\n ⚠️  Ganadores salteados: ${skippedWins} / ${skipped.length} (${skipped.length ? (skippedWins / skipped.length * 100).toFixed(1) : 0}%)`);
console.log(`   PnL perdido por saltear ganadores: $${skippedWinPnl.toFixed(2)}`);
console.log(`   SLs evitados: ${skipped.filter(t => t.pnl <= 0).length}`);
console.log(`${'═'.repeat(60)}\n`);

if (SIMULATE) {
  console.log('(modo --simulate: archivo no modificado)\n');
  process.exit(0);
}

// ─── Escribir resultado ───────────────────────────────────────────────────────

const output = Array.isArray(raw) ? results : { ...raw, trades: results };
fs.writeFileSync(tradesPath, JSON.stringify(output, null, 2));

// Exportar candles CSV si existe (copia desde experiments si está ahí)
const csvSrc  = path.resolve(__dirname, '../experiments', `colibri-smcbb-${SYMBOL}-15m-candles.csv`);
const csvDest = path.resolve(__dirname, '../../../../../../binance bot/binance-front/public/pilar2', `colibri-smcbb-${SYMBOL}-15m-candles.csv`);
if (fs.existsSync(csvSrc) && csvSrc !== csvDest) {
  fs.copyFileSync(csvSrc, csvDest);
  console.log(`✅ Candles CSV copiado → ${csvDest}`);
}

console.log(`✅ Escrito: ${tradesPath}\n`);
