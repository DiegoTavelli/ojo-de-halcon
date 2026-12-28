/**
 * ic-matrix.logger.ts
 *
 * Logs técnicos del IC Matrix — señal, ventana, tick de mecanismo, entrada, invalidación.
 * Mismo sistema de cajas dinámicas que ic-matrix-user-logger.ts (ancho auto, timestamp ART).
 */

import type {
  IcContext,
  IcSignal,
  EntryReadySignal,
  InvalidationReason,
} from './ic-matrix.types';

// ─── ANSI ─────────────────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const BLUE = '\x1b[34m';
const MAG = '\x1b[35m';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Caracteres que ocupan 2 columnas en terminal */
const WIDE = new Set(['🧬', '⏳', '✅', '〜', '⚡', '🎯']);

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** Longitud visible real: sin ANSI codes, wide chars cuentan 2 */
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

/** Escribe UNA línea con prefijo [MTX] para filtrado */
function writeLine(s: string): void {
  process.stdout.write(`[MTX] ${s}\n`);
}

/** Caja con ancho dinámico y timestamp ART */
function box(color: string, header: string, lines: string[]): void {
  const MIN_W = 54;
  const allW = [header, ...lines].map((s) => vis(` ${s} `));
  const W = Math.max(MIN_W, ...allW) + 2;
  const pad = (s: string) => s + ' '.repeat(Math.max(0, W - vis(s)));

  writeLine(`${DIM} ${artNow()}${R}`);
  writeLine(`${color}${B}┌${'─'.repeat(W)}┐${R}`);
  writeLine(`${color}${B}│${R}${B}${pad(` ${header}`)}${R}${color}${B}│${R}`);
  writeLine(`${color}${B}├${'─'.repeat(W)}┤${R}`);
  for (const line of lines) {
    if (/^─+$/.test(line)) {
      writeLine(`${color}${B}├${'─'.repeat(W)}┤${R}`);
    } else {
      writeLine(`${color}${B}│${R}${pad(` ${line}`)}${color}${B}│${R}`);
    }
  }
  writeLine(`${color}${B}└${'─'.repeat(W)}┘${R}`);
}

// ─── Barras IC / ICIR ────────────────────────────────────────────────────────

function icBar(ic: number): string {
  const abs = Math.abs(ic);
  const filled = Math.min(Math.round(abs * 8), 8);
  const color = abs >= 0.4 ? GREEN : abs >= 0.25 ? YELLOW : RED;
  return `${color}[${'█'.repeat(filled)}${'░'.repeat(8 - filled)}]${R}`;
}

function icirBar(icir: number): string {
  const filled = Math.min(Math.round((icir / 5) * 8), 8);
  const color = icir >= 2.0 ? GREEN : icir >= 0.5 ? YELLOW : RED;
  return `${color}[${'█'.repeat(filled)}${'░'.repeat(8 - filled)}]${R}`;
}

function dirIcon(direction: 'SHORT' | 'LONG'): string {
  return direction === 'LONG' ? `${GREEN}▲ LONG${R}` : `${RED}▼ SHORT${R}`;
}

function mechIcon(mech: 'LPSY' | 'FAILURE_SWING'): string {
  return mech === 'LPSY'
    ? `${YELLOW}〜LPSY${R} ${DIM}(rebote fallido VSA)${R}`
    : `${MAG}⚡ FAILURE_SWING${R} ${DIM}(agotamiento RSI M1→M2)${R}`;
}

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
  box(CYAN, `🧬 IC MATRIX — SEÑAL`, [
    `${B}${symbol}${R}  ${dirIcon(direction)}  ${DIM}${e.key}${R}`,
    ctxLine(ctx),
    `${'─'.repeat(50)}`,
    `IC(4h) ${icBar(e.ic4h)} ${B}${(e.ic4h * 100).toFixed(0)}%${R}  ${DIM}(correlación señal→precio)${R}`,
    `ICIR   ${icirBar(e.icir)} ${B}${e.icir.toFixed(2)}${R}  ${DIM}(estabilidad histórica, >2=confiable)${R}`,
    `N: ${B}${e.n}${R} obs  Kelly: ${B}${(e.kelly_fraction * 100).toFixed(0)}%${R}  ${DIM}(leverage y sizing se fijan al ejecutar)${R}`,
    `Mecanismo: ${mechIcon(e.entryMechanism)}`,
  ]);
  process.stdout.write(
    `[MTX] ALERT:IC_MATRIX:SIGNAL sym=${symbol} dir=${direction} key=${e.key} ic=${e.ic4h} icir=${e.icir} capital=$${resolvedCapital}\n`,
  );
}

// ─── 2. VENTANA ABIERTA ───────────────────────────────────────────────────────

export function logWindowOpen(signal: IcSignal): void {
  const { symbol, direction, lookup: e } = signal;
  const expiresIn = Math.round((signal.expiresAt - Date.now()) / 60000);
  box(CYAN, `⏳ IC MATRIX — VENTANA ABIERTA`, [
    `${B}${symbol}${R}  ${dirIcon(direction)}  ${mechIcon(e.entryMechanism)}`,
    `Buscando entrada durante los próximos ${B}${expiresIn}min${R} ${DIM}(hasta cierre 4h)${R}`,
  ]);
}

// ─── 3. TICK DEL MECANISMO (periódico) ───────────────────────────────────────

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
  const lines = [status];
  if (detail) lines.push(`${DIM}${detail}${R}`);
  box(color, `${icon} ${mechanism} [${symbol}]`, lines);
}

// ─── 4. ENTRADA ENCONTRADA ────────────────────────────────────────────────────

export function logEntryFound(entry: EntryReadySignal): void {
  box(GREEN, `✅ IC MATRIX — ENTRADA`, [
    `${B}${entry.symbol}${R}  ${dirIcon(entry.direction)}  @ ${B}$${entry.entryPrice}${R}  ${DIM}via ${entry.mechanism}${R}`,
    `${'─'.repeat(50)}`,
    `SL: ${RED}${entry.sl_pct.toFixed(2)}%${R}   TP: ${GREEN}${entry.tp_pct.toFixed(2)}%${R}   Capital ratio: ${B}${(entry.capitalRatio * 100).toFixed(0)}%${R}`,
    `Lupa score: ${B}${entry.lupaScore}/13${R}   IC: ${B}${(entry.ic4h * 100).toFixed(0)}%${R}   ICIR: ${B}${entry.icir.toFixed(2)}${R}  ${DIM}(N=${entry.n})${R}`,
    `Contexto: ${DIM}S1=${entry.icContext.s1}  S2=${entry.icContext.s2}  RSI=${entry.icContext.rsi1h.toFixed(1)}(${entry.icContext.rsiZone})${R}`,
  ]);
  process.stdout.write(
    `[MTX] ALERT:IC_MATRIX:ENTRY sym=${entry.symbol} dir=${entry.direction} price=${entry.entryPrice} ` +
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
    RSI_ZONE_EXIT: `RSI salió de zona extrema sin M1`,
    OPPOSITE_SIGNAL: `llegó señal en dirección contraria`,
    EXTENDED: `ventana extendida (S1 sin cambio al cierre 4h)`,
    TIMEOUT: `sin entrada en todos los cierres 4h`,
    H3_EXPIRED: `vela 4h en H3 — ventana consumida`,
    FRESH_GATE: `2+ velas 1h opuestas — transición estructural post-apertura`,
  };
  const color = reason === 'EXTENDED' ? BLUE : YELLOW;
  const icon = reason === 'EXTENDED' ? '↻' : '✗';
  box(color, `${icon} IC MATRIX — VENTANA ${reason}`, [
    `${B}${symbol}${R}  ${DIM}${reasonLabels[reason]}${R}`,
  ]);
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
  box(GREEN, `✅ POSICIÓN ABIERTA`, [
    `${B}${symbol}${R}  ${dirIcon(direction)}   entry: ${B}$${entry}${R}`,
    `SL: ${RED}$${sl}${R} ${DIM}(${slPct}% adverso)${R}   TP: ${GREEN}$${tp}${R} ${DIM}(${tpPct}% favorable)${R}`,
    `${DIM}trade_id: ${tradeId}${R}`,
  ]);
}
