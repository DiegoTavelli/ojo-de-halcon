/**
 * ic-matrix-user-logger.ts
 *
 * Logger visual orientado al usuario — IC Matrix.
 * Cajas ANSI con ancho dinámico (sin ANSI codes al medir).
 *
 * Flujo de eventos:
 *   1. Fresh Gate bloqueado     → ic-matrix.service.ts
 *   2. M1 detectado + Lupa v3  → failure-swing-entry.service.ts
 *   3. Lupa BELOW_THRESHOLD    → failure-swing-entry.service.ts
 *   4. Trigger scoring          → ic-matrix-trigger.service.ts
 *   5. Trigger return           → ic-matrix-trigger.service.ts
 *   6. Entrada ejecutada        → ic-matrix-executor.service.ts
 *   7. Veto por params/concurr. → ic-matrix-executor.service.ts
 *   8. Error de ejecución       → ic-matrix-executor.service.ts
 */

// ─── ANSI helpers ─────────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const RED = '\x1b[31m';
// const MAGENTA = '\x1b[35m'; // reservado
const CYAN = '\x1b[36m';
const WHITE = '\x1b[37m';

/** Caracteres que ocupan 2 columnas en terminal (emoji y símbolos fullwidth) */
const WIDE = new Set(['🧬', '⏳', '✅', '〜', '⚡', '🎯', '🚫']);

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** Longitud visible real: sin ANSI codes, contando wide chars como 2 */
function vis(s: string): number {
  const stripped = s.replace(ANSI_RE, '');
  let w = 0;
  for (const ch of stripped) {
    w += WIDE.has(ch) || ch.codePointAt(0)! >= 0x1f000 ? 2 : 1;
  }
  return w;
}

function artNow(): string {
  return (
    new Date(Date.now() - 3 * 3600000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19) + ' ART'
  );
}

/**
 * Caja dinámica: mide el contenido real (sin ANSI) y ajusta el ancho.
 * MIN_W garantiza que headers cortos no queden apretados.
 */
function box(
  color: string,
  icon: string,
  title: string,
  lines: string[],
  footer?: string,
): void {
  const MIN_W = 54;
  const header = ` ${icon} ${title} `;
  const allTexts = [header, ...lines, footer ?? ''].map(vis);
  const W = Math.max(MIN_W, ...allTexts) + 2;

  const pad = (s: string) => s + ' '.repeat(Math.max(0, W - vis(s)));

  const ts = `${DIM} ${artNow()}${R}`;
  process.stdout.write(`${ts}\n`);
  process.stdout.write(`${color}${B}┌${'─'.repeat(W)}┐${R}\n`);
  process.stdout.write(
    `${color}${B}│${R}${B}${pad(header)}${R}${color}${B}│${R}\n`,
  );
  process.stdout.write(`${color}${B}├${'─'.repeat(W)}┤${R}\n`);
  for (const line of lines) {
    if (/^─+$/.test(line)) {
      process.stdout.write(`${color}${B}├${'─'.repeat(W)}┤${R}\n`);
    } else {
      const content = ` ${line}`;
      process.stdout.write(
        `${color}${B}│${R}${pad(content)}${color}${B}│${R}\n`,
      );
    }
  }
  if (footer !== undefined) {
    process.stdout.write(`${color}${B}├${'─'.repeat(W)}┤${R}\n`);
    process.stdout.write(
      `${color}${B}│${R}${DIM}${pad(' ' + footer)}${R}${color}${B}│${R}\n`,
    );
  }
  process.stdout.write(`${color}${B}└${'─'.repeat(W)}┘${R}\n`);
}

/** Formatea un eje de scoring: valor crudo + comparativa + puntos */
function scoreLine(
  label: string,
  raw: string,
  rule: string,
  pts: number,
  maxPts: number,
): string {
  const ptsStr = pts > 0 ? `${GREEN}+${pts}${R}` : `${DIM}+0${R}`;
  const cap = `/${maxPts}`;
  return `${B}${label.padEnd(12)}${R} ${raw.padEnd(10)} ${DIM}${rule}${R}  ${ptsStr}${DIM}${cap}${R}`;
}

// ─── 1. Fresh Gate — veto ────────────────────────────────────────────────────

export function logFreshGateBlocked(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  s1Last: string;
  s1Prev: string;
}): void {
  const { symbol, direction, s1Last, s1Prev } = params;
  box(BLUE, '🚪', `FRESH GATE — ${symbol} ${direction} bloqueado`, [
    `S1_1h: ${s1Prev} → ${s1Last}  (2 velas 1h consecutivas opuestas)`,
    `No es pullback — es transición estructural. +3.5pp WR en backtest.`,
  ]);
}

// ─── 2. M1 detectado — evaluación Lupa v3 completa ──────────────────────────

export interface LupaBreakdown {
  rsiScore: number;
  peakScore: number;
  timingScore: number;
  slopeScore: number;
  wickScore: number;
  rsi4hScore: number;
  macdComboA: number;
  peakFlipPenalty: number;
}

export function logLupaEvaluation(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  // inputs crudos
  rsiPeak: number;
  peakCount: number;
  hInWindow: number;
  rsiSlope3?: number;
  wickRatio?: number;
  rsi4hDirectional?: number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
  barsSinceFlip4h?: number;
  // resultado
  breakdown: LupaBreakdown;
  score: number;
  capitalRatio: number;
  conviction: 'LOW' | 'MEDIUM' | 'HIGH';
  enterOnM1: boolean;
  mechanism?: 'A' | 'CIMA';
}): void {
  const {
    symbol,
    direction,
    rsiPeak,
    peakCount,
    hInWindow,
    rsiSlope3,
    wickRatio,
    rsi4hDirectional,
    macdHistSlope4h,
    macdHistSlope1h,
    barsSinceFlip4h,
    breakdown: bd,
    score,
    capitalRatio,
    conviction,
    enterOnM1,
  } = params;

  const color =
    conviction === 'HIGH' ? GREEN : conviction === 'MEDIUM' ? YELLOW : WHITE;

  // Eje 1 — RSI height
  const rsiRule =
    direction === 'SHORT'
      ? rsiPeak >= 75
        ? '≥75→+3'
        : rsiPeak >= 70
          ? '≥70→+2'
          : '≥65→+1'
      : rsiPeak <= 25
        ? '≤25→+3'
        : rsiPeak <= 30
          ? '≤30→+2'
          : '≤35→+1';

  // Eje wickRatio
  const wickStr = wickRatio != null ? wickRatio.toFixed(3) : 'n/a';
  const wickRule =
    wickRatio != null
      ? wickRatio < 0.2
        ? '<0.20→+3'
        : wickRatio < 0.35
          ? '<0.35→+1'
          : '≥0.35→+0'
      : 'sin dato→+0';

  // Eje slope
  const slopeStr = rsiSlope3 != null ? rsiSlope3.toFixed(2) + 'pp/v' : 'n/a';
  const slopeRule =
    rsiSlope3 != null
      ? rsiSlope3 > 4
        ? '>4→+2'
        : rsiSlope3 > 2
          ? '>2→+1'
          : '≤2→+0'
      : 'sin dato→+0';

  // Eje RSI 4h
  const rsi4hStr =
    rsi4hDirectional != null ? rsi4hDirectional.toFixed(1) : 'n/a';
  const rsi4hRule =
    rsi4hDirectional != null
      ? rsi4hDirectional >= 65
        ? '≥65→+1'
        : '<65→+0'
      : 'sin dato→+0';

  // Eje MACD combo
  const macdStr =
    macdHistSlope4h != null && macdHistSlope1h != null
      ? `4h=${macdHistSlope4h >= 0 ? '+' : ''}${macdHistSlope4h.toFixed(3)} 1h=${macdHistSlope1h >= 0 ? '+' : ''}${macdHistSlope1h.toFixed(3)}`
      : 'n/a';
  const macdRule =
    macdHistSlope4h != null && macdHistSlope1h != null
      ? macdHistSlope4h < 0 && macdHistSlope1h < 0
        ? 'ambos<0→+1'
        : 'no ambos→+0'
      : 'sin dato→+0';

  // Penalización flip
  const flipStr =
    barsSinceFlip4h != null
      ? `barras=${barsSinceFlip4h} peaks=${peakCount}`
      : 'n/a';
  const flipRule =
    barsSinceFlip4h != null
      ? bd.peakFlipPenalty < 0
        ? `peaks≥4 AND barras>8→−1`
        : 'sin penalidad→0'
      : 'sin dato→0';

  // Timing
  const timingRule =
    hInWindow <= 1 ? `H=${hInWindow} ≤1→+1` : `H=${hInWindow} >1→+0`;

  // Decisión
  const mechLabel = params.mechanism === 'CIMA' ? ' [CIMA Cardwell]' : '';
  const decisionColor = enterOnM1 ? GREEN : YELLOW;
  const decisionText = enterOnM1
    ? `→ WAITING_M1_CONFIRMATION  (score aprobado, Trigger 1m listo)`
    : `→ BELOW_THRESHOLD  (score insuficiente, esperando pico más fuerte)`;

  box(color, '🔍', `LUPA v3 — ${symbol} ${direction}${mechLabel}`, [
    scoreLine('RSI peak', rsiPeak.toFixed(1), rsiRule, bd.rsiScore, 3),
    scoreLine('Picos prev', String(peakCount), `≥1→+1 ≥2→+2`, bd.peakScore, 2),
    scoreLine('Timing H', `H${hInWindow}`, timingRule, bd.timingScore, 1),
    scoreLine('Slope RSI', slopeStr, slopeRule, bd.slopeScore, 2),
    scoreLine('Wick ratio', wickStr, wickRule, bd.wickScore, 3),
    scoreLine('RSI 4h dir', rsi4hStr, rsi4hRule, bd.rsi4hScore, 1),
    scoreLine('MACD combo', macdStr, macdRule, bd.macdComboA, 1),
    scoreLine('Flip pena', flipStr, flipRule, bd.peakFlipPenalty, 0),
    `${'─'.repeat(50)}`,
    `${B}SCORE v3 : ${score}/13${R}   Convicción: ${B}${conviction}${R}   Capital: ${B}${(capitalRatio * 100).toFixed(0)}%${R}`,
    `${decisionColor}${B}${decisionText}${R}`,
  ]);
}

// ─── 3. Trigger 1m — scoring por tick significativo ─────────────────────────

export function logTriggerScoring(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  // Block A
  lupaScore: number;
  scoreA: number;
  // Block B axes (valores crudos)
  obAvg: number;
  obThreshold: number;
  obPts: number;
  vol1m: number;
  vol1mAvg: number;
  volPts: number;
  clv: number;
  clvPts: number;
  rsi1m: number;
  prevRsi1m: number;
  rsiPts: number;
  // Totales
  scoreB: number;
  total: number;
  ttlLeft: number;
  verdict: 'ENTER_FULL' | 'ENTER_REDUCED' | 'WAIT' | 'DISCARD';
}): void {
  const {
    symbol,
    direction,
    lupaScore,
    scoreA,
    obAvg,
    obThreshold,
    obPts,
    vol1m,
    vol1mAvg,
    volPts,
    clv,
    clvPts,
    rsi1m,
    prevRsi1m,
    rsiPts,
    scoreB,
    total,
    ttlLeft,
    verdict,
  } = params;

  const verdictColor =
    verdict === 'ENTER_FULL'
      ? GREEN
      : verdict === 'ENTER_REDUCED'
        ? YELLOW
        : verdict === 'WAIT'
          ? CYAN
          : DIM;

  const verdictText =
    verdict === 'ENTER_FULL'
      ? `✅ ENTRADA COMPLETA (total≥7)`
      : verdict === 'ENTER_REDUCED'
        ? `⚡ ENTRADA REDUCIDA ×0.75 (total≥5)`
        : verdict === 'WAIT'
          ? `⏳ ESPERAR (score 3-4, buscando mejor momento)`
          : `⬇  DESCARTAR (score <3, dejar expirar TTL)`;

  const obStr = obAvg > 0 ? obAvg.toFixed(2) : 'acumulando…';
  const obRule = `avg OB ${obStr} vs thresh ${obThreshold}`;
  const volRatio = vol1mAvg > 0 ? (vol1m / vol1mAvg).toFixed(2) : '?';
  const rsiDir = rsi1m > prevRsi1m ? `▲ sube` : `▼ baja`;

  box(
    verdictColor,
    '🎯',
    `TRIGGER 1m — ${symbol} ${direction}  TTL=${ttlLeft}s`,
    [
      `${DIM}── Bloque A (herencia Lupa) ──────────────────────${R}`,
      scoreLine(
        'Lupa score',
        `${lupaScore}/13`,
        `≥12→4 ≥10→3 7-9→2 +bonus`,
        scoreA,
        5,
      ),
      `${DIM}── Bloque B (microestructura 1m) ─────────────────${R}`,
      scoreLine('OB sostenido', obStr, obRule, obPts, 1),
      scoreLine('Volumen', `${volRatio}×`, `≥1.2×avg→+1`, volPts, 1),
      scoreLine(
        'CLV vela',
        clv.toFixed(2),
        direction === 'SHORT' ? '<-0.3→+1' : '>+0.3→+1',
        clvPts,
        1,
      ),
      scoreLine(
        'RSI 1m',
        `${rsi1m.toFixed(1)} ${rsiDir}`,
        direction === 'SHORT' ? '55-75 bajando→+1' : '25-45 subiendo→+1',
        rsiPts,
        1,
      ),
      `${'─'.repeat(50)}`,
      `${B}A=${scoreA}  B=${scoreB}  TOTAL=${total}/9${R}`,
      `${verdictColor}${B}${verdictText}${R}`,
    ],
  );
}

// ─── 4. Trigger 1m — return al padre ────────────────────────────────────────

export function logTriggerReturn(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  reason:
    | 'TIMEOUT'
    | 'TIMEOUT_CONTINUE'       // M1A: M1 intacto → WATCHING_FRESH_DROP
    | 'CIMA_TIMEOUT_CONTINUE'  // CIMA: M1 intacto + precio vigente → WAITING_M1_CONFIRMATION
    | 'M1_INVALIDATED'
    | 'FRESH_RECOVERED'
    | 'PRICE_BREACH_M1H'
    | 'CHOCH_INVALIDATION'
    | 'CIMA_RSI_RECOVERED';
  rsi15m?: number;
  m1Rsi?: number;
  ttlLeft?: number;
  chochDetail?: string;
}): void {
  const { symbol, direction, reason, rsi15m, m1Rsi, ttlLeft, chochDetail } =
    params;

  const detail =
    reason === 'TIMEOUT'
      ? `Vela 15m cerró (TTL=${ttlLeft ?? 0}s). Sin setup de calidad — devolviendo control.`
      : reason === 'TIMEOUT_CONTINUE'
        ? `[M1A] Vela 15m cerró pero M1 intacto (RSI=${rsi15m?.toFixed(1)} ≤ m1Rsi=${m1Rsi?.toFixed(1)}) → nueva vela, re-monitoreo en WATCHING_FRESH_DROP.`
        : reason === 'CIMA_TIMEOUT_CONTINUE'
          ? `[CIMA] Vela 15m cerró pero M1 intacto y precio vigente (RSI=${rsi15m?.toFixed(1)} ≤ m1Rsi=${m1Rsi?.toFixed(1)}) → nueva vela, re-confirmación en WAITING_M1_CONFIRMATION.`
          : reason === 'FRESH_RECOVERED'
            ? `RSI fresco=${rsi15m?.toFixed(1)} recuperó sobre nivel=${m1Rsi?.toFixed(1)} → volviendo a WATCHING_FRESH_DROP.`
            : reason === 'PRICE_BREACH_M1H'
              ? `Precio tocó m1High estructural — tesis del ${direction} rota antes de entrar.`
              : reason === 'CHOCH_INVALIDATION'
                ? (chochDetail ?? `CHoCH estructural detectado — estructura giró contra el ${direction}.`)
                : `RSI 15m=${rsi15m?.toFixed(1)} superó M1=${m1Rsi?.toFixed(1)}+2pts → pico invalidado.`;

  const reasonLabel =
    reason === 'TIMEOUT'
      ? 'Timeout 15m — sin entrada'
      : reason === 'TIMEOUT_CONTINUE'
        ? 'Timeout 15m — M1A intacto, nueva vela (WATCHING_FRESH_DROP)'
        : reason === 'CIMA_TIMEOUT_CONTINUE'
          ? 'Timeout 15m — CIMA intacto, nueva vela (WAITING_M1_CONFIRMATION)'
          : reason === 'FRESH_RECOVERED'
            ? 'RSI fresco recuperó (WATCHING_FRESH_DROP)'
            : reason === 'PRICE_BREACH_M1H'
              ? 'Precio tocó m1High — invalidación estructural'
              : reason === 'CHOCH_INVALIDATION'
                ? 'CHoCH estructural — estructura giró (Option B)'
                : 'M1 invalidado (RSI 15m volvió)';

  const nextPhase =
    reason === 'FRESH_RECOVERED' || reason === 'TIMEOUT_CONTINUE'
      ? 'WATCHING_FRESH_DROP'
      : reason === 'CIMA_TIMEOUT_CONTINUE'
        ? 'WAITING_M1_CONFIRMATION'
        : 'WAITING_M1';

  box(YELLOW, '↩', `TRIGGER 1m → FailureSwing — ${symbol} ${direction}`, [
    `Razón   : ${reasonLabel}`,
    detail,
    `→ FailureSwing vuelve a ${nextPhase}`,
  ]);
}

// ─── 5. Entrada ejecutada ────────────────────────────────────────────────────

export function logEntryExecuted(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  capitalUsd: number;
  leverage: number;
  slPrice: number;
  tpPrice: number;
  slPct: number;
  tpPct: number;
  lupaScore: number;
  mechanism: string;
  slAlgoId: number;
  tpAlgoId: number;
}): void {
  const {
    symbol,
    direction,
    entryPrice,
    capitalUsd,
    leverage,
    slPrice,
    tpPrice,
    slPct,
    tpPct,
    lupaScore,
    mechanism,
    slAlgoId,
    tpAlgoId,
  } = params;
  const notional = capitalUsd * leverage;
  const color = direction === 'SHORT' ? RED : GREEN;
  const arrow = direction === 'SHORT' ? '▼' : '▲';
  box(color, '✅', `ENTRADA — ${symbol} ${arrow} ${direction}`, [
    `Precio    : $${entryPrice}   Margen: $${capitalUsd.toFixed(0)} × ${leverage}x = $${notional.toFixed(0)} notional`,
    `SL        : $${slPrice}  (${slPct.toFixed(2)}%)  algoId=${slAlgoId}`,
    `TP        : $${tpPrice}  (${tpPct.toFixed(2)}%)  algoId=${tpAlgoId}`,
    `Mecanismo : ${mechanism}   Lupa score: ${lupaScore}/13   R:R 1:1 ATR-dinámico`,
  ]);
}

// ─── 6. Veto por concurrencia / params ──────────────────────────────────────

export function logEntryVetoed(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  reason: string;
  detail: string;
}): void {
  const { symbol, direction, reason, detail } = params;
  box(BLUE, '🚫', `VETO — ${symbol} ${direction}`, [
    `Razón  : ${reason}`,
    `Detalle: ${detail}`,
  ]);
}

// ─── 7. Error crítico de ejecución ──────────────────────────────────────────

export function logExecutionError(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  step: string;
  error: string;
}): void {
  const { symbol, direction, step, error } = params;
  box(RED, '🔴', `ERROR EJECUCIÓN — ${symbol} ${direction}`, [
    `Paso  : ${step}`,
    `Error : ${error}`,
    `Acción: posición NO abierta — verificar manualmente.`,
  ]);
}

// ─── 8. Scan matrix — resumen horario agrupado S1 × S2 ─────────────────────

export interface ScanSymbolResult {
  symbol: string;
  s1: string;
  s2: string | null;
  signalEmitted: boolean;
  direction?: 'SHORT' | 'LONG';
}

export function logScanMatrix(
  results: ScanSymbolResult[],
  scanHour: string,
): void {
  const S1_ROWS = ['BULL', 'BEAR', 'NEUTRAL'] as const;
  const S2_COLS = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY', 'TRENDING'] as const;

  // Agrupar símbolos por celda S1×S2
  const cells: Record<string, string[]> = {};
  for (const r of S1_ROWS) {
    for (const c of S2_COLS) {
      cells[`${r}:${c}`] = [];
    }
  }

  const signals: string[] = [];
  const sinCategoria: string[] = [];
  for (const r of results) {
    if (!r.s2) {
      sinCategoria.push(r.symbol.replace('USDT', ''));
      continue;
    }
    const key = `${r.s1}:${r.s2}`;
    if (key in cells) {
      const name = r.symbol.replace('USDT', '');
      cells[key].push(name);
    }
    if (r.signalEmitted && r.direction) {
      signals.push(`${r.symbol} ${r.direction}`);
    }
  }

  // Calcular ancho de cada columna S2 (máximo entre header y contenido)
  const colWidths = S2_COLS.map((col) => {
    const maxContent = Math.max(
      ...S1_ROWS.map((row) => cells[`${row}:${col}`].join(' ').length),
    );
    return Math.max(col.length, maxContent, 4);
  });

  const rowLabelW = 8; // 'NEUTRAL ' = 7 + 1 padding

  const totalW = rowLabelW + 1 + colWidths.reduce((s, w) => s + w + 3, 0); // separadores

  // Helpers de tabla
  const hLine = (
    left: string,
    mid: string,
    right: string,
    fill = '─',
  ): string => {
    const segments = [fill.repeat(rowLabelW + 1)];
    for (const w of colWidths) segments.push(fill.repeat(w + 2));
    return left + segments.join(mid) + right;
  };

  const cell = (content: string, width: number): string =>
    ` ${content.padEnd(width)} `;

  const ts = `${DIM} ${artNow()}${R}`;
  const title = ` 🌐 SCAN ${scanHour} — ${results.length} símbolos`;
  const titlePadded = title + ' '.repeat(Math.max(0, totalW - vis(title)));

  process.stdout.write(`${ts}\n`);
  process.stdout.write(`${CYAN}${B}┌${'─'.repeat(totalW)}┐${R}\n`);
  process.stdout.write(
    `${CYAN}${B}│${R}${B}${titlePadded}${R}${CYAN}${B}│${R}\n`,
  );
  process.stdout.write(`${CYAN}${B}${hLine('├', '┬', '┤')}${R}\n`);

  // Header row
  let headerRow = `${CYAN}${B}│${R}${' '.repeat(rowLabelW + 1)}`;
  for (let i = 0; i < S2_COLS.length; i++) {
    headerRow += `${CYAN}${B}│${R}${DIM}${cell(S2_COLS[i], colWidths[i])}${R}`;
  }
  headerRow += `${CYAN}${B}│${R}\n`;
  process.stdout.write(headerRow);
  process.stdout.write(`${CYAN}${B}${hLine('├', '┼', '┤')}${R}\n`);

  // Data rows
  for (const row of S1_ROWS) {
    const rowColor = row === 'BULL' ? GREEN : row === 'BEAR' ? RED : DIM;
    let line = `${CYAN}${B}│${R}${rowColor}${B}${row.padEnd(rowLabelW)} ${R}`;
    for (let i = 0; i < S2_COLS.length; i++) {
      const content = cells[`${row}:${S2_COLS[i]}`].join(' ');
      line += `${CYAN}${B}│${R}${cell(content, colWidths[i])}`;
    }
    line += `${CYAN}${B}│${R}\n`;
    process.stdout.write(line);
  }

  process.stdout.write(`${CYAN}${B}${hLine('└', '┴', '┘')}${R}\n`);

  // Señales emitidas
  if (signals.length > 0) {
    const sigLine = `  Señales: ${signals.map((s) => `${GREEN}${B}${s} ✓${R}`).join('  ')}`;
    process.stdout.write(`${sigLine}\n`);
  } else {
    process.stdout.write(`${DIM}  Sin señales emitidas en este scan${R}\n`);
  }
  // Símbolos sin régimen S2 definido
  if (sinCategoria.length > 0) {
    process.stdout.write(
      `${DIM}  Sin categoría S2: ${sinCategoria.join(', ')}${R}\n`,
    );
  }
}

// ─── Compat — H3 removido pero export vacío por si hay imports residuales ───

/** @deprecated H3 veto removido — backtest 2024-06→2026-06 validó eliminación */
export function logH3Vetoed(_params: {
  symbol: string;
  hInWindow: number;
}): void {}

/** @deprecated M2 deshabilitado — path inalcanzable en producción */
export function logM2Confirmed(
  _symbol: string,
  _direction?: string,
  _m1Rsi?: number,
  _m2Rsi?: number,
  _pullbackPrice?: number,
): void;
export function logM2Confirmed(_params?: Record<string, unknown>): void;
export function logM2Confirmed(): void {}
