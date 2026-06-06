/**
 * ic-matrix.logger.ts
 *
 * Funciones de display para el IC Matrix.
 * Mismo estilo visual que Colibrí — recuadros con colores ANSI, barras de progreso.
 *
 * Puntos de log:
 *   1. Señal detectada (scanner 1h)
 *   2. Ventana abierta + mecanismo activado
 *   3. Tick del mecanismo (cada 60s mientras busca entrada)
 *   4. Entrada encontrada → ejecución
 *   5. Invalidación de ventana
 */

import type {
  IcContext,
  IcSignal,
  EntryReadySignal,
  InvalidationReason,
} from './ic-matrix.types';

// ─── Colores ANSI ─────────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const BLUE = '\x1b[34m';
const MAG = '\x1b[35m';

const W = 62;
const SEP = '─'.repeat(W);

// ─── Barras visuales ─────────────────────────────────────────────────────────

/** Barra IC: 0..1 → 8 bloques */
function icBar(ic: number): string {
  const abs = Math.abs(ic);
  const filled = Math.min(Math.round(abs * 8), 8);
  const empty = 8 - filled;
  const color = abs >= 0.4 ? GREEN : abs >= 0.25 ? YELLOW : RED;
  return `${color}[${'█'.repeat(filled)}${'░'.repeat(empty)}]${R}`;
}

/** Barra ICIR: 0..5 → 8 bloques */
function icirBar(icir: number): string {
  const filled = Math.min(Math.round((icir / 5) * 8), 8);
  const empty = 8 - filled;
  const color = icir >= 2.0 ? GREEN : icir >= 0.5 ? YELLOW : RED;
  return `${color}[${'█'.repeat(filled)}${'░'.repeat(empty)}]${R}`;
}

/** Ícono de dirección */
function dirIcon(direction: 'SHORT' | 'LONG'): string {
  return direction === 'LONG' ? `${GREEN}▲ LONG${R}` : `${RED}▼ SHORT${R}`;
}

/** Ícono de mecanismo */
function mechIcon(mech: 'LPSY' | 'FAILURE_SWING'): string {
  return mech === 'LPSY'
    ? `${YELLOW}〜LPSY${R} ${DIM}(rebote fallido VSA)${R}`
    : `${MAG}⚡ FAILURE_SWING${R} ${DIM}(agotamiento RSI M1→M2)${R}`;
}

// ─── Contexto en línea ───────────────────────────────────────────────────────

function ctxLine(ctx: IcContext): string {
  const s1Color = ctx.s1 === 'BULL' ? GREEN : ctx.s1 === 'BEAR' ? RED : YELLOW;
  const s2Color =
    ctx.s2 === 'LATERAL' ? MAG : ctx.s2 === 'GRIS_CLEAN' ? CYAN : DIM;
  return (
    `S1: ${s1Color}${B}${ctx.s1}${R}  ` +
    `S2: ${s2Color}${ctx.s2}${R}  ` +
    `RSI: ${B}${ctx.rsi1h.toFixed(1)}${R} ${DIM}(${ctx.rsiZone})${R}  ` +
    `CI: ${DIM}${ctx.ci14.toFixed(0)}${R}  ADX: ${DIM}${ctx.adx14.toFixed(0)}${R}`
  );
}

// ─── 1. SEÑAL DETECTADA (scanner 1h) ─────────────────────────────────────────

export function logSignalDetected(signal: IcSignal): void {
  const {
    symbol,
    direction,
    lookup: e,
    context: ctx,
    resolvedCapital,
  } = signal;
  const lines: string[] = [];

  lines.push(`${CYAN}┌─ 🧬 IC MATRIX — SEÑAL ${'─'.repeat(W - 20)}┐${R}`);
  lines.push(
    `${CYAN}|${R}  ${B}${symbol}${R}  ${dirIcon(direction)}  ${DIM}${e.key}${R}`,
  );
  lines.push(`${CYAN}|${R}  ${ctxLine(ctx)}`);
  lines.push(`${CYAN}|${R}  ${SEP}`);
  lines.push(
    `${CYAN}|${R}  IC(4h) ${icBar(e.ic4h)} ${B}${(e.ic4h * 100).toFixed(0)}%${R}` +
      `  ${DIM}(correlación señal→precio)${R}`,
  );
  lines.push(
    `${CYAN}|${R}  ICIR   ${icirBar(e.icir)} ${B}${e.icir.toFixed(2)}${R}` +
      `  ${DIM}(estabilidad histórica, >2=confiable)${R}`,
  );
  lines.push(
    `${CYAN}|${R}  N: ${B}${e.n}${R} obs  ` +
      `Kelly: ${B}${(e.kelly_fraction * 100).toFixed(0)}%${R}  ` +
      `${DIM}(leverage y sizing se fijan al ejecutar)${R}`,
  );
  lines.push(`${CYAN}|${R}  Mecanismo: ${mechIcon(e.entryMechanism)}`);
  lines.push(`${CYAN}└${'─'.repeat(W + 2)}┘${R}`);

  process.stdout.write(lines.join('\n') + '\n');
  process.stdout.write(
    `ALERT:IC_MATRIX:SIGNAL sym=${symbol} dir=${direction} key=${e.key} ic=${e.ic4h} icir=${e.icir} capital=$${resolvedCapital}\n`,
  );
}

// ─── 2. VENTANA ABIERTA ───────────────────────────────────────────────────────

export function logWindowOpen(signal: IcSignal): void {
  const { symbol, direction, lookup: e } = signal;
  const expiresIn = Math.round((signal.expiresAt - Date.now()) / 60000);

  process.stdout.write(
    `${CYAN}┌─ ⏳ IC MATRIX — VENTANA ABIERTA ${'─'.repeat(W - 28)}┐${R}\n` +
      `${CYAN}|${R}  ${B}${symbol}${R}  ${dirIcon(direction)}  ${mechIcon(e.entryMechanism)}\n` +
      `${CYAN}|${R}  Buscando entrada durante los próximos ${B}${expiresIn}min${R} ${DIM}(hasta cierre 4h)${R}\n` +
      `${CYAN}└${'─'.repeat(W + 2)}┘${R}\n`,
  );
}

// ─── 3. TICK DEL MECANISMO (cada 60s) ────────────────────────────────────────

export function logMechanismTick(
  symbol: string,
  mechanism: 'LPSY' | 'FAILURE_SWING' | 'TRIGGER_1M',
  status: string,
  detail?: string,
): void {
  const icon =
    mechanism === 'LPSY' ? '〜' : mechanism === 'TRIGGER_1M' ? '🎯' : '⚡';
  const color =
    mechanism === 'LPSY' ? YELLOW : mechanism === 'TRIGGER_1M' ? CYAN : MAG;
  process.stdout.write(
    `${color}┌─ ${icon} ${mechanism} [${symbol}] ${'─'.repeat(Math.max(0, W - symbol.length - mechanism.length - 8))}┐${R}\n` +
      `${color}|${R}  ${status}\n` +
      (detail ? `${color}|${R}  ${DIM}${detail}${R}\n` : '') +
      `${color}└${'─'.repeat(W + 2)}┘${R}\n`,
  );
}

// ─── 4. ENTRADA ENCONTRADA ────────────────────────────────────────────────────

export function logEntryFound(entry: EntryReadySignal): void {
  const lines: string[] = [];

  lines.push(`${GREEN}┌─ ✅ IC MATRIX — ENTRADA ${'─'.repeat(W - 20)}┐${R}`);
  lines.push(
    `${GREEN}|${R}  ${B}${entry.symbol}${R}  ${dirIcon(entry.direction)}  ` +
      `@ ${B}$${entry.entryPrice}${R}  ${DIM}via ${entry.mechanism}${R}`,
  );
  lines.push(`${GREEN}|${R}  ${SEP}`);
  lines.push(
    `${GREEN}|${R}  SL: ${RED}${entry.sl_pct.toFixed(2)}%${R}   ` +
      `TP: ${GREEN}${entry.tp_pct.toFixed(2)}%${R}   ` +
      `Capital ratio: ${B}${(entry.capitalRatio * 100).toFixed(0)}%${R}`,
  );
  lines.push(
    `${GREEN}|${R}  Lupa score: ${B}${entry.lupaScore}/8${R}   ` +
      `IC: ${B}${(entry.ic4h * 100).toFixed(0)}%${R}   ICIR: ${B}${entry.icir.toFixed(2)}${R}  ` +
      `${DIM}(N=${entry.n})${R}`,
  );
  lines.push(
    `${GREEN}|${R}  Contexto: ${DIM}S1=${entry.icContext.s1}  S2=${entry.icContext.s2}  ` +
      `RSI=${entry.icContext.rsi1h.toFixed(1)}(${entry.icContext.rsiZone})${R}`,
  );
  lines.push(`${GREEN}└${'─'.repeat(W + 2)}┘${R}`);

  process.stdout.write(lines.join('\n') + '\n');
  process.stdout.write(
    `ALERT:IC_MATRIX:ENTRY sym=${entry.symbol} dir=${entry.direction} price=${entry.entryPrice} ` +
      `sl=${entry.sl_pct.toFixed(2)}% tp=${entry.tp_pct.toFixed(2)}% ratio=${entry.capitalRatio} score=${entry.lupaScore} mechanism=${entry.mechanism}\n`,
  );
}

// ─── 5. VENTANA INVALIDADA ────────────────────────────────────────────────────

export function logWindowInvalidated(
  symbol: string,
  reason: InvalidationReason,
): void {
  const reasonLabels: Record<InvalidationReason, string> = {
    S1_FLIP: `S1 cambió de estado (macro giró)`,
    RSI_ZONE_EXIT: `RSI salió de zona extrema`,
    OPPOSITE_SIGNAL: `llegó señal en dirección contraria`,
    EXTENDED: `ventana extendida (S1 sin cambio al cierre 4h)`,
    TIMEOUT: `sin entrada en todos los cierres 4h`,
    H3_EXPIRED: `vela 4h en H3 — ventana consumida, próxima apertura en H0`,
  };

  const color = reason === 'EXTENDED' ? BLUE : YELLOW;
  const icon = reason === 'EXTENDED' ? '↻' : '✗';

  process.stdout.write(
    `${color}┌─ ${icon} IC MATRIX — VENTANA ${reason} ${'─'.repeat(Math.max(0, W - reason.length - 20))}┐${R}\n` +
      `${color}|${R}  ${B}${symbol}${R}  ${DIM}${reasonLabels[reason]}${R}\n` +
      `${color}└${'─'.repeat(W + 2)}┘${R}\n`,
  );
}

// ─── 6. POSICIÓN CONFIRMADA POST-EJECUCIÓN ───────────────────────────────────

export function logPositionConfirmed(
  symbol: string,
  direction: 'SHORT' | 'LONG',
  entry: number,
  sl: number,
  tp: number,
  tradeId: string,
): void {
  const slPct =
    direction === 'SHORT'
      ? (((sl - entry) / entry) * 100).toFixed(2)
      : (((entry - sl) / entry) * 100).toFixed(2);
  const tpPct =
    direction === 'SHORT'
      ? (((entry - tp) / entry) * 100).toFixed(2)
      : (((tp - entry) / entry) * 100).toFixed(2);

  process.stdout.write(
    `${GREEN}╔═ ✅ POSICIÓN ABIERTA ${'═'.repeat(W - 17)}╗${R}\n` +
      `${GREEN}║${R}  ${B}${symbol}${R}  ${dirIcon(direction)}   entry: ${B}$${entry}${R}\n` +
      `${GREEN}║${R}  SL: ${RED}$${sl}${R} ${DIM}(${slPct}% adverso)${R}   TP: ${GREEN}$${tp}${R} ${DIM}(${tpPct}% favorable)${R}\n` +
      `${GREEN}║${R}  ${DIM}trade_id: ${tradeId}${R}\n` +
      `${GREEN}╚${'═'.repeat(W + 2)}╝${R}\n`,
  );
}
