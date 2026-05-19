/**
 * pressure-backtest.ts — Pobla archivos JSONL de presión 1m desde trades exportados
 *
 * Replica exactamente la lógica de PressureMonitorService pero sobre datos históricos:
 *   1. Lee trades aprobados de colibri-smcbb-{SYMBOL}-trades.json
 *   2. Por cada trade fetchea klines 1m reales de Binance (baseline + duración)
 *   3. Computa netPressure, vsBase, exitScore vela por vela
 *   4. Escribe JSONL idéntico al que genera el motor en producción
 *
 * Output: pressure-data/{SYMBOL}/{date}-{direction}-{entry}.jsonl
 *   → NO toca carpetas productivas (live-operations/)
 *
 * Uso:
 *   npx tsx pressure-backtest.ts --symbol=NEARUSDT
 *   npx tsx pressure-backtest.ts --symbol=SOLUSDT --only-approved
 *   npx tsx pressure-backtest.ts --symbol=NEARUSDT --limit=50
 */

import * as fs   from 'fs';
import * as https from 'https';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── CLI ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);

const SYMBOL        = args.symbol || 'NEARUSDT';
const ONLY_APPROVED = 'only-approved' in args;
const LIMIT         = args.limit ? parseInt(args.limit) : Infinity;
const DELAY_MS      = parseInt(args.delay || '300'); // pausa entre llamadas Binance
const BASE_FAPI     = 'https://fapi.binance.com';

const TRADES_FILE = path.resolve(
  __dirname,
  '../../../../../binance-front/public/pilar2',
  `colibri-smcbb-${SYMBOL}-trades.json`,
);

const OUTPUT_DIR = path.resolve(__dirname, 'pressure-data', SYMBOL);

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface BacktestTrade {
  id: number;
  direction: 'LONG' | 'SHORT';
  entryTime: number;  // segundos Unix
  exitTime: number;   // segundos Unix
  entryPrice: number;
  exitPrice: number;
  result: string;     // SL | TP | TRAILING_STOP | MAX_TIME
  claudeDecision: string;
  claudeConviction: string;
  claudeScore: number;
  volRatio: number;
  mechaPct: number;
  rsi15m: number;
  pnl: number;
  win: boolean;
}

interface Kline1m {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVol: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fetchKlines(symbol: string, startTime: number, endTime: number): Promise<Kline1m[]> {
  return new Promise((resolve, reject) => {
    const qs = `symbol=${symbol}&interval=1m&startTime=${startTime}&endTime=${endTime}&limit=1500`;
    https.get(`${BASE_FAPI}/fapi/v1/klines?${qs}`, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const raw: (string | number)[][] = JSON.parse(data);
          if (!Array.isArray(raw)) { reject(new Error(`Binance error: ${data.slice(0, 100)}`)); return; }
          resolve(raw.map(k => ({
            openTime:    k[0] as number,
            open:        parseFloat(k[1] as string),
            high:        parseFloat(k[2] as string),
            low:         parseFloat(k[3] as string),
            close:       parseFloat(k[4] as string),
            volume:      parseFloat(k[5] as string),
            takerBuyVol: parseFloat(k[9] as string),
          })));
        } catch { reject(new Error(`parse error: ${data.slice(0, 100)}`)); }
      });
    }).on('error', reject);
  });
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

function mapOutcome(result: string): string {
  if (result === 'TP')              return 'TP_HIT';
  if (result === 'SL')              return 'SL_HIT';
  if (result === 'TRAILING_STOP')   return 'TS_HIT';
  if (result === 'MAX_TIME')        return 'TIMEOUT';
  return result;
}

function appendLine(filePath: string, data: object): void {
  fs.appendFileSync(filePath, JSON.stringify(data) + '\n', 'utf8');
}

// ─── Métricas (misma lógica que PressureMonitorService) ───────────────────────

interface PressureCandle {
  t: number;
  dir: 'bull' | 'bear' | 'doji';
  net: number;
  vol: number;
  vsBase: number;
  body: number;
  price: number;
  exitScore: number;
  wouldExit: boolean;
}

const EXIT_SCORE_THRESHOLD = 999; // igual que producción — modo LOG

function buildCandle(
  raw: Kline1m,
  minutesSinceEntry: number,
  baseline: number,
  direction: 'LONG' | 'SHORT',
  window: PressureCandle[],
): PressureCandle {
  const sellVol  = raw.volume - raw.takerBuyVol;
  const net      = raw.volume > 0
    ? parseFloat(((raw.takerBuyVol - sellVol) / raw.volume).toFixed(3))
    : 0;

  const range   = raw.high - raw.low;
  const body    = range > 0
    ? parseFloat((Math.abs(raw.close - raw.open) / range).toFixed(3))
    : 0;

  const dir: 'bull' | 'bear' | 'doji' =
    raw.close > raw.open ? 'bull' : raw.close < raw.open ? 'bear' : 'doji';

  const vsBase = baseline > 0
    ? parseFloat((raw.volume / baseline).toFixed(2))
    : 0;

  // Presión acumulada contra posición (últimas 2 velas de ventana + actual)
  const recent = [...window.slice(-2), { net, vsBase, dir }];
  const against = direction === 'SHORT'
    ? recent.filter(c => c.dir === 'bull' || c.net > 0.1)
    : recent.filter(c => c.dir === 'bear' || c.net < -0.1);

  const exitScore = parseFloat(
    against.reduce((s, c) => s + Math.abs(c.net) * c.vsBase, 0).toFixed(2),
  );

  return {
    t: minutesSinceEntry,
    dir, net,
    vol: Math.round(raw.volume),
    vsBase, body,
    price: raw.close,
    exitScore,
    wouldExit: exitScore >= EXIT_SCORE_THRESHOLD,
  };
}

// ─── Procesar un trade ────────────────────────────────────────────────────────

async function processTrade(trade: BacktestTrade): Promise<{ candles: number; maxExitScore: number }> {
  const entryMs = trade.entryTime * 1000;
  const exitMs  = trade.exitTime  * 1000;

  // Fetch: 9 minutos antes de la entrada (baseline) + duración del trade + 1m extra
  const fetchStart = entryMs - 9 * 60 * 1000;
  const fetchEnd   = exitMs  + 60 * 1000;

  const klines = await fetchKlines(SYMBOL, fetchStart, fetchEnd);
  if (klines.length < 2) return { candles: 0, maxExitScore: 0 };

  // Separar candles de baseline (antes de entry) vs trade
  const baselineCandles = klines.filter(k => k.openTime < entryMs).slice(-8);
  const tradeCandles    = klines.filter(k => k.openTime >= entryMs && k.openTime < exitMs);

  if (baselineCandles.length === 0 || tradeCandles.length === 0) return { candles: 0, maxExitScore: 0 };

  const baseline = baselineCandles.reduce((s, c) => s + c.volume, 0) / baselineCandles.length;

  // Nombre de archivo
  const date     = new Date(entryMs).toISOString().slice(0, 10);
  const fileName = `${date}-${trade.direction}-${trade.entryPrice}-id${trade.id}.jsonl`;
  const filePath = path.join(OUTPUT_DIR, fileName);

  // Cabecera
  appendLine(filePath, {
    type: 'OPEN',
    symbol: SYMBOL,
    direction: trade.direction,
    entryPrice: trade.entryPrice,
    baseline: parseFloat(baseline.toFixed(0)),
    mode: 'BACKTEST',
    claudeDecision: trade.claudeDecision,
    claudeScore: trade.claudeScore,
    volRatio: trade.volRatio,
    mechaPct: trade.mechaPct,
    rsi15m: trade.rsi15m,
  });

  // Procesar velas del trade
  const window: PressureCandle[] = [];
  let maxExitScore = 0;

  for (const raw of tradeCandles) {
    const minutesSinceEntry = Math.round((raw.openTime - entryMs) / 60_000);
    const candle = buildCandle(raw, minutesSinceEntry, baseline, trade.direction, window);
    window.push(candle);
    if (window.length > 5) window.shift();
    appendLine(filePath, candle);
    if (candle.exitScore > maxExitScore) maxExitScore = candle.exitScore;
  }

  // Cierre
  appendLine(filePath, {
    type: 'CLOSE',
    outcome: mapOutcome(trade.result),
    pnl: trade.pnl,
    win: trade.win,
    candles: tradeCandles.length,
    durationMin: Math.round((exitMs - entryMs) / 60_000),
    maxExitScore: parseFloat(maxExitScore.toFixed(2)),
  });

  return { candles: tradeCandles.length, maxExitScore };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (!fs.existsSync(TRADES_FILE)) {
    console.error(`❌ No se encontró: ${TRADES_FILE}`);
    console.error(`   Exportá primero con: node colibri-smcbb-backtest.cjs --symbol=${SYMBOL} --export`);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(TRADES_FILE, 'utf8'));
  const allTrades: BacktestTrade[] = Array.isArray(raw) ? raw : (raw.trades ?? []);
  const trades = (ONLY_APPROVED
    ? allTrades.filter(t => t.claudeDecision === 'ENTRAR')
    : allTrades
  ).slice(0, LIMIT);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  console.log(`\n${'═'.repeat(60)}`);
  console.log(` Pressure Backtest — ${SYMBOL}`);
  console.log(`${'═'.repeat(60)}`);
  console.log(` Trades a procesar: ${trades.length}${ONLY_APPROVED ? ' (solo aprobados)' : ' (mecánicos)'}`);
  console.log(` Output: pressure-data/${SYMBOL}/`);
  console.log(` Delay entre llamadas: ${DELAY_MS}ms`);
  console.log(`${'─'.repeat(60)}\n`);

  let ok = 0, skipped = 0;
  const byOutcome: Record<string, { count: number; maxScores: number[]; wins: number }> = {};

  for (let i = 0; i < trades.length; i++) {
    const trade = trades[i];
    const outcome = mapOutcome(trade.result);
    process.stdout.write(`[${i + 1}/${trades.length}] ${trade.direction} entry=${trade.entryPrice} → ${outcome} ... `);

    try {
      const { candles, maxExitScore } = await processTrade(trade);
      if (candles === 0) {
        console.log('skip (sin klines)');
        skipped++;
      } else {
        console.log(`${candles}v maxScore=${maxExitScore.toFixed(1)}`);
        ok++;
        if (!byOutcome[outcome]) byOutcome[outcome] = { count: 0, maxScores: [], wins: 0 };
        byOutcome[outcome].count++;
        byOutcome[outcome].maxScores.push(maxExitScore);
        if (trade.win) byOutcome[outcome].wins++;
      }
    } catch (e) {
      console.log(`ERROR: ${(e as Error).message}`);
      skipped++;
    }

    if (i < trades.length - 1) await sleep(DELAY_MS);
  }

  // Resumen por outcome
  console.log(`\n${'═'.repeat(60)}`);
  console.log(` Resumen — exitScore máximo por outcome`);
  console.log(`${'─'.repeat(60)}`);
  for (const [outcome, data] of Object.entries(byOutcome)) {
    const avg = data.maxScores.reduce((s, v) => s + v, 0) / data.maxScores.length;
    const max = Math.max(...data.maxScores);
    const wr  = ((data.wins / data.count) * 100).toFixed(0);
    console.log(` ${outcome.padEnd(12)} N=${String(data.count).padStart(3)}  WR=${wr}%  avgMaxScore=${avg.toFixed(1)}  maxMaxScore=${max.toFixed(1)}`);
  }
  console.log(`${'─'.repeat(60)}`);
  console.log(` Procesados: ${ok} | Skipped: ${skipped}`);
  console.log(` Archivos en: ${OUTPUT_DIR}`);
  console.log(`${'═'.repeat(60)}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
