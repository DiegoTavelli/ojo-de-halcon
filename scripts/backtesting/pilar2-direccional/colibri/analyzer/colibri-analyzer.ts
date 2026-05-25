/**
 * colibri-analyzer.ts — Análisis sistemático de features para calibrar filtros Colibrí.
 *
 * Uso:
 *   npx tsx analyzer/colibri-analyzer.ts --symbol=DOTUSDT [--split=75] [--dir=SHORT|LONG]
 *
 * Output:
 *   A) Feature matrix 1D por dirección (btcBias, hora, volRatio, mechaPct, rsi15m)
 *   B) Interaction matrices 2D (btcBias × session, btcBias × volRatio)
 *   C) Filter audit — malos aprobados y buenos bloqueados
 *   D) Walk-forward: train vs test para detectar overfitting
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  }),
);
const SYMBOL     = (args['symbol'] ?? 'DOTUSDT').toUpperCase();
const SPLIT_PCT  = parseInt(args['split'] ?? '75', 10) / 100;
const DIR_FILTER = args['dir']?.toUpperCase() as 'SHORT' | 'LONG' | undefined;

// ─── Types ────────────────────────────────────────────────────────────────────

type Direction  = 'SHORT' | 'LONG';
type BtcBias    = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
type Conviction = 'ALTA' | 'MEDIA' | 'BAJA';
type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';
type Suggestion = 'VETO' | 'BONUS' | 'PENALIZE' | 'RELAX_VETO' | null;

interface TradeRecord {
  direction:         Direction;
  pnl:               number;
  win:               boolean;
  hourUTC:           number;
  monthUTC:          number;
  volRatio:          number;
  mechaPct:          number;
  btcBias:           BtcBias;
  smc4hBias:         BtcBias;
  rsi15m:            number;
  rsi1h:             number;
  er4h:              number;
  erDir4h:           string;
  entryTime:         number | string;
  claudeDecision:    'ENTRAR' | 'ESPERAR';
  claudeConviction:  Conviction | null;
  claudeScore:       number | null;
}

interface Bucket {
  label:       string;
  n:           number;
  wins:        number;
  pnl:         number;
  wr:          number;
  approvedN:   number;
  confidence:  Confidence;
  suggestion:  Suggestion;
}

interface FeatureMatrix {
  feature:   string;
  direction: Direction;
  buckets:   Bucket[];
}

interface InteractionCell {
  n:          number;
  wr:         number;
  pnl:        number;
  confidence: Confidence;
}

interface InteractionMatrix {
  title:    string;
  labelsA:  string[];
  labelsB:  string[];
  cells:    InteractionCell[][];  // cells[rowA][colB]
}

// ─── Load ─────────────────────────────────────────────────────────────────────

const tradesPath = path.resolve(
  __dirname,
  '../../../../../../../binance bot/binance-front/public/pilar2',
  `colibri-smcbb-${SYMBOL}-trades.json`,
);

if (!fs.existsSync(tradesPath)) {
  console.error(`\n❌ No encontrado: ${tradesPath}`);
  console.error(`   Correr primero: node experiments/colibri-smcbb-backtest.cjs --symbol=${SYMBOL} --export\n`);
  process.exit(1);
}

const raw    = JSON.parse(fs.readFileSync(tradesPath, 'utf-8'));
const all    = (Array.isArray(raw) ? raw : raw.trades) as TradeRecord[];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toTimestamp(t: TradeRecord): number {
  if (typeof t.entryTime === 'number') return t.entryTime;
  return Math.floor(new Date(t.entryTime as string).getTime() / 1000);
}

function wr(trades: TradeRecord[]): number {
  if (!trades.length) return 0;
  return trades.filter(t => t.win).length / trades.length * 100;
}

function totalPnl(trades: TradeRecord[]): number {
  return trades.reduce((s, t) => s + t.pnl, 0);
}

function confidence(n: number): Confidence {
  if (n >= 40) return 'HIGH';
  if (n >= 20) return 'MEDIUM';
  return 'LOW';
}

function suggestion(winRate: number, n: number, currentFilter?: { approvedN: number }): Suggestion {
  if (n < 20) return null;
  if (winRate < 42 && n >= 25) return 'VETO';
  if (winRate < 50 && n >= 30) return 'PENALIZE';
  if (winRate > 65 && n >= 20) {
    // Si el filtro actual bloquea muchos de estos trades → RELAX_VETO
    if (currentFilter && currentFilter.approvedN / n < 0.4) return 'RELAX_VETO';
    return 'BONUS';
  }
  return null;
}

function confIcon(c: Confidence): string {
  return c === 'HIGH' ? '✅' : c === 'MEDIUM' ? '⚠️ ' : '❌';
}

function suggIcon(s: Suggestion): string {
  if (!s) return '';
  return { VETO: '🚫 VETO', PENALIZE: '📉 PENALIZAR', BONUS: '⭐ BONUS', RELAX_VETO: '🔓 RELAJAR' }[s];
}

function fmt(n: number): string { return `${n >= 0 ? '+' : ''}$${n.toFixed(2)}`; }
function pct(n: number): string { return `${n.toFixed(1)}%`; }

const SEP  = '═'.repeat(66);
const SEP2 = '─'.repeat(66);

// ─── Feature bucketing ────────────────────────────────────────────────────────

interface BucketDef<T> {
  label: string;
  match: (v: T) => boolean;
}

function buildBuckets<T>(
  trades:  TradeRecord[],
  getter:  (t: TradeRecord) => T,
  defs:    BucketDef<T>[],
): Bucket[] {
  return defs.map(def => {
    const group    = trades.filter(t => def.match(getter(t)));
    const approved = group.filter(t => t.claudeDecision === 'ENTRAR');
    const winRate  = wr(group);
    const n        = group.length;
    return {
      label:      def.label,
      n,
      wins:       group.filter(t => t.win).length,
      pnl:        totalPnl(group),
      wr:         winRate,
      approvedN:  approved.length,
      confidence: confidence(n),
      suggestion: suggestion(winRate, n, { approvedN: approved.length }),
    };
  });
}

function volRatioBuckets(trades: TradeRecord[]): Bucket[] {
  return buildBuckets(trades, t => t.volRatio, [
    { label: '<0.5',    match: v => v < 0.5 },
    { label: '0.5-1.0', match: v => v >= 0.5 && v < 1.0 },
    { label: '1.0-1.5', match: v => v >= 1.0 && v < 1.5 },
    { label: '1.5-2.5', match: v => v >= 1.5 && v < 2.5 },
    { label: '>2.5',    match: v => v >= 2.5 },
  ]);
}

function mechaBuckets(trades: TradeRecord[]): Bucket[] {
  return buildBuckets(trades, t => t.mechaPct, [
    { label: '<15%',    match: v => v < 15 },
    { label: '15-30%',  match: v => v >= 15 && v < 30 },
    { label: '30-45%',  match: v => v >= 30 && v < 45 },
    { label: '45-60%',  match: v => v >= 45 && v < 60 },
    { label: '>60%',    match: v => v >= 60 },
  ]);
}

function rsi15mBuckets(trades: TradeRecord[]): Bucket[] {
  return buildBuckets(trades, t => t.rsi15m, [
    { label: '<30',    match: v => v < 30 },
    { label: '30-45',  match: v => v >= 30 && v < 45 },
    { label: '45-55',  match: v => v >= 45 && v < 55 },
    { label: '55-70',  match: v => v >= 55 && v < 70 },
    { label: '>70',    match: v => v >= 70 },
  ]);
}

function btcBiasBuckets(trades: TradeRecord[]): Bucket[] {
  return buildBuckets(trades, t => t.btcBias, [
    { label: 'BULLISH', match: v => v === 'BULLISH' },
    { label: 'NEUTRAL', match: v => v === 'NEUTRAL' },
    { label: 'BEARISH', match: v => v === 'BEARISH' },
  ]);
}

function hourSessionBuckets(trades: TradeRecord[]): Bucket[] {
  return buildBuckets(trades, t => t.hourUTC, [
    { label: 'Asia  h0-7',  match: h => h >= 0  && h <= 7  },
    { label: 'Eur   h8-15', match: h => h >= 8  && h <= 15 },
    { label: 'US   h16-23', match: h => h >= 16 && h <= 23 },
  ]);
}

function hourIndividualBuckets(trades: TradeRecord[], minN = 10): Bucket[] {
  const all24 = buildBuckets(trades, t => t.hourUTC,
    Array.from({ length: 24 }, (_, i) => ({
      label: `h${String(i).padStart(2, '0')}`,
      match: (h: number) => h === i,
    })),
  );
  return all24.filter(b => b.n >= minN);
}

// ─── Print helpers ────────────────────────────────────────────────────────────

function printBuckets(buckets: Bucket[], title: string): void {
  console.log(`\n  ${title}`);
  for (const b of buckets) {
    if (!b.n) continue;
    const approvalPct = b.approvedN ? ` aprobados ${b.approvedN}/${b.n}` : '';
    const sugg        = b.suggestion ? `  ${suggIcon(b.suggestion)}` : '';
    console.log(
      `    ${b.label.padEnd(12)} N=${String(b.n).padEnd(4)} WR=${pct(b.wr).padEnd(7)} PnL=${fmt(b.pnl).padEnd(10)}` +
      `${confIcon(b.confidence)}${approvalPct}${sugg}`,
    );
  }
}

function printInteractionMatrix(mx: InteractionMatrix): void {
  console.log(`\n  ${mx.title}`);

  const colW = 16;
  const header = '              ' + mx.labelsB.map(l => l.substring(0, colW - 1).padEnd(colW)).join('');
  console.log(`  ${header}`);

  mx.labelsA.forEach((labelA, i) => {
    const row = mx.cells[i]
      .map((cell, _j) => {
        if (!cell.n) return '  —'.padEnd(colW);
        const icon = confIcon(cell.confidence);
        return `  ${pct(cell.wr)} (${cell.n})`.padEnd(colW - 2) + icon;
      })
      .join('');
    console.log(`  ${labelA.padEnd(14)}${row}`);
  });
}

function buildInteractionMatrix(
  trades:  TradeRecord[],
  title:   string,
  labelsA: string[],
  matchA:  ((t: TradeRecord) => boolean)[],
  labelsB: string[],
  matchB:  ((t: TradeRecord) => boolean)[],
): InteractionMatrix {
  const cells: InteractionCell[][] = matchA.map(mA =>
    matchB.map(mB => {
      const group = trades.filter(t => mA(t) && mB(t));
      return {
        n:          group.length,
        wr:         wr(group),
        pnl:        totalPnl(group),
        confidence: confidence(group.length),
      };
    }),
  );
  return { title, labelsA, labelsB, cells };
}

// ─── Section: feature analysis for one direction ──────────────────────────────

function analyzeDirection(trades: TradeRecord[], dir: Direction, label: string): void {
  const group = trades.filter(t => t.direction === dir);
  if (!group.length) return;

  const approved = group.filter(t => t.claudeDecision === 'ENTRAR');
  const skipped  = group.filter(t => t.claudeDecision === 'ESPERAR');

  console.log(`\n${SEP2}`);
  console.log(` ${label} ${dir}s — mecánico: ${group.length}t WR ${pct(wr(group))} PnL ${fmt(totalPnl(group))}`);
  console.log(` Filtro actual: ${approved.length} aprobados WR ${pct(wr(approved))} PnL ${fmt(totalPnl(approved))} | ${skipped.length} bloqueados`);
  console.log(SEP2);

  printBuckets(btcBiasBuckets(group),         'btcBias:');
  printBuckets(hourSessionBuckets(group),      'hourUTC (sesiones):');
  printBuckets(hourIndividualBuckets(group),   'hourUTC (individual, N≥10):');
  printBuckets(volRatioBuckets(group),         'volRatio:');
  printBuckets(mechaBuckets(group),            'mechaPct:');
  printBuckets(rsi15mBuckets(group),           'rsi15m:');

  // Interaction: btcBias × session
  const mxSession = buildInteractionMatrix(
    group,
    'btcBias × sesión horaria (WR%):',
    ['BULLISH', 'NEUTRAL', 'BEARISH'],
    [t => t.btcBias === 'BULLISH', t => t.btcBias === 'NEUTRAL', t => t.btcBias === 'BEARISH'],
    ['Asia h0-7', 'Eur h8-15', 'US h16-23'],
    [t => t.hourUTC <= 7, t => t.hourUTC >= 8 && t.hourUTC <= 15, t => t.hourUTC >= 16],
  );
  printInteractionMatrix(mxSession);

  // Interaction: btcBias × volRatio
  const mxVol = buildInteractionMatrix(
    group,
    'btcBias × volRatio (WR%):',
    ['BULLISH', 'NEUTRAL', 'BEARISH'],
    [t => t.btcBias === 'BULLISH', t => t.btcBias === 'NEUTRAL', t => t.btcBias === 'BEARISH'],
    ['<0.5', '0.5-1.0', '1.0-1.5', '>1.5'],
    [t => t.volRatio < 0.5, t => t.volRatio >= 0.5 && t.volRatio < 1.0, t => t.volRatio >= 1.0 && t.volRatio < 1.5, t => t.volRatio >= 1.5],
  );
  printInteractionMatrix(mxVol);
}

// ─── Filter audit ─────────────────────────────────────────────────────────────

function filterAudit(trades: TradeRecord[]): void {
  console.log(`\n${SEP}`);
  console.log(` FILTER AUDIT — qué está haciendo mal el filtro actual`);
  console.log(SEP);

  const minN = 8;

  // Malos aprobados: aprobados con WR < 48%
  const approvedTrades = trades.filter(t => t.claudeDecision === 'ENTRAR');
  const blocked        = trades.filter(t => t.claudeDecision === 'ESPERAR');

  // Group approved by btcBias + session
  const sessions: Array<{ label: string; match: (t: TradeRecord) => boolean }> = [
    { label: 'Asia h0-7',  match: t => t.hourUTC <= 7 },
    { label: 'Eur h8-15',  match: t => t.hourUTC >= 8 && t.hourUTC <= 15 },
    { label: 'US h16-23',  match: t => t.hourUTC >= 16 },
  ];
  const biases: Array<{ label: string; match: (t: TradeRecord) => boolean }> = [
    { label: 'BULLISH', match: t => t.btcBias === 'BULLISH' },
    { label: 'NEUTRAL', match: t => t.btcBias === 'NEUTRAL' },
    { label: 'BEARISH', match: t => t.btcBias === 'BEARISH' },
  ];
  const dirs: Array<{ label: string; match: (t: TradeRecord) => boolean }> = [
    { label: 'SHORT', match: t => t.direction === 'SHORT' },
    { label: 'LONG',  match: t => t.direction === 'LONG' },
  ];

  const badApproved: string[] = [];
  const goodBlocked: string[] = [];

  for (const d of dirs) {
    for (const b of biases) {
      for (const s of sessions) {
        const segAll      = trades.filter(t => d.match(t) && b.match(t) && s.match(t));
        const segApproved = approvedTrades.filter(t => d.match(t) && b.match(t) && s.match(t));
        const segBlocked  = blocked.filter(t => d.match(t) && b.match(t) && s.match(t));

        if (segApproved.length >= minN && wr(segApproved) < 48) {
          badApproved.push(
            `  ${d.label} + ${b.label} + ${s.label}: N=${segApproved.length} WR=${pct(wr(segApproved))} PnL=${fmt(totalPnl(segApproved))} — aprobando trades perdedores`,
          );
        }
        if (segBlocked.length >= minN && wr(segBlocked) > 62) {
          goodBlocked.push(
            `  ${d.label} + ${b.label} + ${s.label}: N=${segBlocked.length} WR=${pct(wr(segBlocked))} PnL=${fmt(totalPnl(segBlocked))} — bloqueando trades ganadores`,
          );
        }
        void segAll; // only used implicitly via segApproved/segBlocked
      }
    }
  }

  if (badApproved.length) {
    console.log('\n Malos aprobados (WR<48%, N≥8):');
    badApproved.forEach(l => console.log(l));
  } else {
    console.log('\n Malos aprobados: ninguno detectado ✅');
  }

  if (goodBlocked.length) {
    console.log('\n Buenos bloqueados (WR>62%, N≥8):');
    goodBlocked.forEach(l => console.log(l));
  } else {
    console.log('\n Buenos bloqueados: ninguno detectado ✅');
  }
}

// ─── Walk-forward ─────────────────────────────────────────────────────────────

function walkForward(all: TradeRecord[]): void {
  const sorted = [...all].sort((a, b) => toTimestamp(a) - toTimestamp(b));
  const cutoff = Math.floor(sorted.length * SPLIT_PCT);
  const train  = sorted.slice(0, cutoff);
  const test   = sorted.slice(cutoff);

  console.log(`\n${SEP}`);
  console.log(` WALK-FORWARD — train ${pct(SPLIT_PCT * 100)} | test ${pct((1 - SPLIT_PCT) * 100)}`);
  console.log(SEP);
  console.log(` Train: ${train.length}t | Test: ${test.length}t`);
  console.log();

  for (const dir of ['SHORT', 'LONG'] as Direction[]) {
    const trTrades  = train.filter(t => t.direction === dir);
    const tsTrades  = test.filter(t => t.direction === dir);
    const trApproved = trTrades.filter(t => t.claudeDecision === 'ENTRAR');
    const tsApproved = tsTrades.filter(t => t.claudeDecision === 'ENTRAR');

    const wrDrift = wr(tsApproved) - wr(trApproved);
    const driftIcon = Math.abs(wrDrift) <= 5
      ? '✅ estable'
      : wrDrift < -5
        ? '⚠️  baja en test — posible overfit'
        : '📈 mejora en test';

    console.log(` ${dir}s mecánico:`);
    console.log(`   Train  ${trTrades.length}t  WR ${pct(wr(trTrades))}  PnL ${fmt(totalPnl(trTrades))}`);
    console.log(`   Test   ${tsTrades.length}t  WR ${pct(wr(tsTrades))}  PnL ${fmt(totalPnl(tsTrades))}`);
    console.log(` ${dir}s filtrado (filtro actual aplicado a cada split):`);
    console.log(`   Train  ${trApproved.length}t  WR ${pct(wr(trApproved))}  PnL ${fmt(totalPnl(trApproved))}`);
    console.log(`   Test   ${tsApproved.length}t  WR ${pct(wr(tsApproved))}  PnL ${fmt(totalPnl(tsApproved))}  drift ${wrDrift >= 0 ? '+' : ''}${pct(wrDrift)}  ${driftIcon}`);
    console.log();
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

const dirs: Direction[] = DIR_FILTER ? [DIR_FILTER] : ['SHORT', 'LONG'];

console.log(`\n${SEP}`);
console.log(` Colibrí Analyzer | ${SYMBOL} | ${all.length} trades totales`);
console.log(`${SEP}`);

const sortedAll = [...all].sort((a, b) => toTimestamp(a) - toTimestamp(b));
const cutoff    = Math.floor(sortedAll.length * SPLIT_PCT);
const trainSet  = sortedAll.slice(0, cutoff);

console.log(` Analizando TRAIN set: ${trainSet.length} trades (${pct(SPLIT_PCT * 100)} más antiguos)`);
console.log(` (sugerencias derivadas solo del train — el test queda limpio para validación)\n`);

for (const dir of dirs) {
  analyzeDirection(trainSet, dir, 'TRAIN');
}

filterAudit(trainSet);
walkForward(all);

console.log(`\n${SEP}`);
console.log(' ✅ Análisis completo.');
console.log(` Próximo paso: ajustar ${SYMBOL.toLowerCase().replace('usdt', '')}.filter.ts`);
console.log(` con los vetos/bonus sugeridos y correr populate.ts para validar.\n`);
console.log(SEP);
