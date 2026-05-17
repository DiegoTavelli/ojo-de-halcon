/**
 * populate.ts — Aplica filtros de producción de Halcón a trades del backtest.
 *
 * Lee smcbb-SOLUSDT-trades.json (backtest validado), parsea el detectorSnapshot,
 * aplica directamente filterSOLHalcon del motor (cero duplicación),
 * y recalcula PnL con el leverage configurado.
 *
 * Uso:
 *   npx tsx populate.ts --symbol=SOLUSDT [--leverage=12] [--simulate]
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { HALCON_SYMBOLS } from '../../../motor/src/halcon/halcon.config';
import type { HalconSignal, HalconFilterResult } from '../../../motor/src/halcon/halcon.types';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── Args ─────────────────────────────────────────────────────────────────────

const args     = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; }));
const SYMBOL   = (args.symbol   || 'SOLUSDT').toUpperCase();
const LEVERAGE = parseFloat(args.leverage || '12');
const SIMULATE = 'simulate' in args;

// ─── Validar símbolo ──────────────────────────────────────────────────────────

const cfg = HALCON_SYMBOLS[SYMBOL];
if (!cfg) {
  console.error(`\n❌ Símbolo no registrado: ${SYMBOL}`);
  process.exit(1);
}

// ─── Leer JSON base validado ──────────────────────────────────────────────────

const publicDir = path.resolve(__dirname, '../../../../../../binance bot/binance-front/public/pilar2');
const srcPath   = path.join(publicDir, `smcbb-${SYMBOL}-trades.json`);
const outPath   = path.join(publicDir, `halcon-smcbb-${SYMBOL}-trades.json`);

if (!fs.existsSync(srcPath)) {
  console.error(`\n❌ Archivo base no encontrado: ${srcPath}`);
  process.exit(1);
}

const raw    = JSON.parse(fs.readFileSync(srcPath, 'utf-8'));
const srcTrades = (raw.trades ?? raw) as Record<string, unknown>[];
const srcParams = raw.params ?? { tp: 4, sl: 2, leverage: 7, capital: 100 };
const CAPITAL = srcParams.capital as number;

// ─── Parser del detectorSnapshot ─────────────────────────────────────────────

function get(snap: string, key: string): string | null {
  const m = snap.match(new RegExp(key + '=([^\\s%x]+)'));
  return m ? m[1] : null;
}

function parseSnap(snap: string): Partial<HalconSignal> | null {
  if (!snap) return null;

  const direction = snap.includes('ALERT:SHORT') ? 'SHORT'
                  : snap.includes('ALERT:LONG')  ? 'LONG' : null;
  if (!direction) return null;

  const tsMatch = snap.match(/ts=\d{4}-\d{2}-\d{2} (\d{2}):/);
  const hourUTC = tsMatch ? parseInt(tsMatch[1]) : 0;

  const rsi15m   = parseFloat(get(snap, 'rsi15m')  ?? '50');
  const pump24h  = parseFloat(get(snap, 'pump24h') ?? '0');
  const volRatio = parseFloat(get(snap, 'vol')      ?? '1');
  const mechaPct = parseFloat(get(snap, 'mecha')    ?? '0');

  const smcBias1h = (get(snap, 'sym_bias') ?? 'NEUTRAL') as 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  const btcRaw    = get(snap, 'btc_4h') ?? 'NEUTRAL';
  const btcBias   = btcRaw as 'BULLISH' | 'BEARISH' | 'NEUTRAL';

  // CHoCH: alineado con la dirección — SHORT necesita choch=BEARISH, LONG necesita choch=BULLISH
  const chochAligned = direction === 'SHORT'
    ? snap.includes('choch=BEARISH')
    : snap.includes('choch=BULLISH');

  // OB: no disponible en el snapshot — se marca como ausente
  const obPresent = false;

  return {
    symbol: SYMBOL,
    direction: direction as 'SHORT' | 'LONG',
    price: 0, // no usado por el filtro
    rsi15m,
    pump24h,
    volRatio,
    mechaPct,
    btcBias,
    smcBias1h,
    funding: 0,
    obPresent,
    obHigh: null,
    obLow: null,
    choch: chochAligned ? 1 : null,
    hourUTC,
  };
}

// ─── Recalcular PnL con leverage nuevo ───────────────────────────────────────

function recalcPnl(direction: string, entryPrice: number, exitPrice: number): number {
  const priceDelta = direction === 'SHORT'
    ? (entryPrice - exitPrice) / entryPrice * 100
    : (exitPrice - entryPrice) / entryPrice * 100;
  return parseFloat(((priceDelta / 100) * CAPITAL * LEVERAGE).toFixed(2));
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

const results: TradeResult[] = srcTrades.map(t => {
  const snap = (t.detectorSnapshot as string) ?? '';
  const sig  = parseSnap(snap);

  // PnL recalculado con nuevo leverage
  const entry  = (t.entryPrice as number) ?? 0;
  const exit   = (t.exitPrice  as number) ?? 0;
  const dir    = (t.direction  as string) ?? '';
  const pnl    = recalcPnl(dir, entry, exit);

  if (!sig) {
    return { ...t, pnl, claudeDecision: 'SKIP', claudeConviction: null, claudeScore: null, claudeResponse: '— snapshot inválido —' } as TradeResult;
  }

  const filter: HalconFilterResult = cfg.filter(sig as HalconSignal);
  return {
    ...t,
    pnl,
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
console.log(` Halcón — Filtro Producción | ${SYMBOL} | ${LEVERAGE}x`);
console.log(`${'═'.repeat(60)}`);

console.log(`\n MECÁNICO (sin filtro, ${LEVERAGE}x):`);
console.log(`   ${results.length} trades | WR ${wr(results)}% | PnL ${pnlStr(results)}`);

console.log(`\n FILTRO HALCÓN (aprobados):`);
console.log(`   ${approved.length} aprobados | WR ${wr(approved)}% | PnL ${pnlStr(approved)}`);
console.log(`   ${approved.filter(t => t.pnl > 0).length}W / ${approved.filter(t => t.pnl <= 0).length}L | 🚫 ${skipped.length} skip`);

if (alta.length)  console.log(`   Convicción ALTA:  ${alta.length} trades | WR ${wr(alta)}% | PnL ${pnlStr(alta)}`);
if (media.length) console.log(`   Convicción MEDIA: ${media.length} trades | WR ${wr(media)}% | PnL ${pnlStr(media)}`);

const approvedShorts = approved.filter(t => t.direction === 'SHORT');
const approvedLongs  = approved.filter(t => t.direction === 'LONG');
if (approvedShorts.length) console.log(`   SHORTS: ${approvedShorts.length} | WR ${wr(approvedShorts)}% | PnL ${pnlStr(approvedShorts)}`);
if (approvedLongs.length)  console.log(`   LONGS:  ${approvedLongs.length} | WR ${wr(approvedLongs)}% | PnL ${pnlStr(approvedLongs)}`);

const vetosByReason: Record<string, TradeResult[]> = {};
skipped.forEach(t => {
  const m = (t.claudeResponse as string)?.match?.(/🚫 SKIP — ([^\n|]+)/);
  let key = m ? m[1].split('(')[0].trim() : 'score bajo';
  // Agrupar TRAMPA ALCISTA independientemente del % exacto de mecha
  if (key.startsWith('TRAMPA ALCISTA')) key = 'TRAMPA ALCISTA — mecha top en LONG';
  // Agrupar horas malas
  const horaMatch = key.match(/^Hora \d+h UTC/);
  if (horaMatch) key = horaMatch[0] + ' — WR<25%';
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

const skippedWins   = skipped.filter(t => t.pnl > 0).length;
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

const output = { ...raw, params: { ...srcParams, leverage: LEVERAGE }, trades: results };
fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
console.log(`✅ Escrito: ${outPath}\n`);
