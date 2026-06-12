/**
 * smart-grid.logger.ts
 *
 * Logs visuales del Smart Grid — apertura, fills, round-trips, stop, cierre.
 * Mismo sistema de cajas dinámicas que ic-matrix.logger.ts.
 *
 * Cada línea impresa lleva el prefijo [SG] para filtrado en tiempo real:
 *   .\watch-grids.ps1  →  pm2 logs motor --raw --lines 0 | findstr /C:"[SG]"
 */

import type {
  SgSymbolState,
  SgRegimeSnapshot,
  SgEpisodeRecord,
  SgCloseReason,
  SgGridType,
  SgTrendDir,
  SgRegime,
  SgPoolState,
} from './smart-grid.types';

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

const WIDE = new Set(['✅', '⚠️', '📊', '🔴', '🟢', '🟡', '⬡']);
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;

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

/** Escribe UNA línea con prefijo [SG] para filtrado */
function writeLine(s: string): void {
  process.stdout.write(`[SG] ${s}\n`);
}

/** Caja visual con ancho dinámico — cada línea lleva [SG] */
function box(color: string, header: string, lines: string[]): void {
  const MIN_W = 54;
  const allW = [header, ...lines.filter((l) => !/^─+$/.test(l))].map((s) =>
    vis(` ${s} `),
  );
  const W = Math.max(MIN_W, ...allW) + 2;
  const pad = (s: string) => s + ' '.repeat(Math.max(0, W - vis(s)));

  writeLine(`${DIM}${artNow()}${R}`);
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

// ─── Iconos de estado ────────────────────────────────────────────────────────

function typeIcon(type: SgGridType, dir?: SgTrendDir | null): string {
  if (type === 'NEUTRAL') return `${BLUE}⬡ NEUTRAL${R}`;
  if (type === 'LONG') return `${GREEN}▲ TRENDING LONG${R}`;
  return `${RED}▼ TRENDING SHORT${R}`;
}

function regimeColor(regime: SgRegime): string {
  if (regime === 'LATERAL') return BLUE;
  if (regime === 'GRIS_CLEAN') return CYAN;
  if (regime === 'TRENDING') return YELLOW;
  return DIM;
}

function closeReasonLabel(reason: SgCloseReason): string {
  const map: Record<SgCloseReason, string> = {
    REGIME_CHANGED: 'cambio de régimen',
    REANCHOR_DOWN: 'precio tocó límite inferior → re-anchor',
    REANCHOR_UP: 'precio tocó límite superior → re-anchor',
    NO_GRID_PAUSE: 'NO_GRID detectado — capital pausado',
    STOP_LOSS: 'stop dinámico activado (liqPrice × 1.10)',
    MANUAL: 'cierre manual',
  };
  return map[reason] ?? reason;
}

function pnlColor(pnl: number): string {
  return pnl > 0 ? GREEN : pnl < 0 ? RED : DIM;
}

// ─── 1. ESTADO INICIAL — resumen al arrancar ─────────────────────────────────

export function logStartupSummary(states: SgSymbolState[]): void {
  const active = states.filter(
    (s) => s.state !== 'IDLE' && s.state !== 'PAUSED',
  );
  const idle = states.filter((s) => s.state === 'IDLE');

  const lines: string[] = [];

  if (active.length === 0) {
    lines.push(`${DIM}Sin grids activos — todos en IDLE${R}`);
  } else {
    for (const s of active) {
      const type = s.config ? typeIcon(s.config.type, null) : DIM + s.state + R;
      const pnl = s.pnlAccumUSD;
      const c = pnlColor(pnl);
      const since = s.openedAt
        ? `${Math.round((Date.now() - s.openedAt) / 86400000)}d`
        : '?d';
      lines.push(
        `${B}${s.symbol.padEnd(14)}${R}${type.padEnd(30)}  ` +
          `PnL: ${c}${B}${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}${R}  ` +
          `RTs: ${DIM}${s.roundTrips}${R}  ${DIM}(${since})${R}`,
      );
    }
  }

  lines.push('─'.repeat(50));
  lines.push(`${DIM}IDLE: ${idle.length} símbolo(s) esperando condiciones${R}`);

  box(CYAN, `⬡ SMART GRID — ESTADO INICIAL`, lines);
}

// ─── 2. GRID ABIERTO ──────────────────────────────────────────────────────────

export function logGridOpened(
  symbol: string,
  type: SgGridType,
  center: number,
  upper: number,
  lower: number,
  capitalUSD: number,
  regime: SgRegimeSnapshot,
): void {
  const adxLabel =
    regime.adx >= 25
      ? `${YELLOW}${regime.adx.toFixed(0)}${R}`
      : `${DIM}${regime.adx.toFixed(0)}${R}`;
  const color = type === 'NEUTRAL' ? BLUE : type === 'LONG' ? GREEN : RED;

  box(color, `⬡ GRID ABIERTO — ${symbol}`, [
    `${typeIcon(type)}   capital: ${B}$${capitalUSD}${R}`,
    `centro: ${B}$${center.toFixed(4)}${R}   rango: ${DIM}$${lower.toFixed(3)} — $${upper.toFixed(3)}${R}`,
    '─'.repeat(50),
    `ADX: ${adxLabel}  DI+: ${DIM}${regime.diP.toFixed(1)}${R}  DI-: ${DIM}${regime.diN.toFixed(1)}${R}  CI: ${DIM}${regime.ci.toFixed(0)}${R}`,
    `S1: ${regimeColor(regime.regime)}${B}${regime.regime}${R}  impulso: ${DIM}${regime.s1}${R}`,
  ]);
}

// ─── 3. ROUND TRIP COMPLETADO ────────────────────────────────────────────────

export function logRoundTrip(
  symbol: string,
  buyPrice: number,
  sellPrice: number,
  profitUSD: number,
  totalRts: number,
  totalPnl: number,
): void {
  const color = profitUSD >= 0 ? GREEN : RED;
  const spread = (((sellPrice - buyPrice) / buyPrice) * 100).toFixed(2);

  box(color, `⬡ ROUND TRIP — ${symbol}`, [
    `BUY: ${DIM}$${buyPrice.toFixed(4)}${R}  →  SELL: ${DIM}$${sellPrice.toFixed(4)}${R}  ${DIM}(spread ${spread}%)${R}`,
    `Ganancia: ${color}${B}+$${profitUSD.toFixed(3)}${R}   Total RTs: ${DIM}${totalRts}${R}   PnL acum: ${B}$${totalPnl.toFixed(2)}${R}`,
  ]);
}

// ─── 4. STOP DINÁMICO ACTUALIZADO ────────────────────────────────────────────

export function logStopUpdated(
  symbol: string,
  liqPrice: number,
  stopPrice: number,
  prevStop: number | null,
): void {
  const moved =
    prevStop != null ? `  ${DIM}(anterior $${prevStop.toFixed(4)})${R}` : '';
  box(YELLOW, `⚠️  STOP ACTUALIZADO — ${symbol}`, [
    `liqPrice: ${RED}$${liqPrice.toFixed(4)}${R}   stop: ${YELLOW}${B}$${stopPrice.toFixed(4)}${R}${moved}`,
  ]);
}

// ─── 5. RE-ANCHOR ─────────────────────────────────────────────────────────────

export function logReanchor(
  symbol: string,
  dir: 'UP' | 'DOWN',
  oldCenter: number,
  newCenter: number,
): void {
  const arrow = dir === 'UP' ? `${GREEN}↑ arriba${R}` : `${RED}↓ abajo${R}`;
  box(YELLOW, `⬡ RE-ANCHOR — ${symbol}`, [
    `dirección: ${arrow}`,
    `centro anterior: ${DIM}$${oldCenter.toFixed(4)}${R}   nuevo centro: ${B}$${newCenter.toFixed(4)}${R}`,
  ]);
}

// ─── 6. GRID CERRADO ──────────────────────────────────────────────────────────

export function logGridClosed(ep: SgEpisodeRecord): void {
  const c = pnlColor(ep.pnlUSD);
  const color = ep.pnlUSD >= 0 ? GREEN : RED;
  const roiPct =
    ep.capitalUSD > 0 ? ((ep.pnlUSD / ep.capitalUSD) * 100).toFixed(2) : '0.00';

  box(color, `⬡ GRID CERRADO — ${ep.symbol}`, [
    `${typeIcon(ep.type)}   razón: ${DIM}${closeReasonLabel(ep.closeReason)}${R}`,
    '─'.repeat(50),
    `PnL: ${c}${B}${ep.pnlUSD >= 0 ? '+' : ''}$${ep.pnlUSD.toFixed(2)}${R}  ${DIM}(${roiPct}% sobre $${ep.capitalUSD})${R}`,
    `Días activo: ${DIM}${ep.daysActive}d${R}   Round-trips: ${DIM}${ep.roundTrips}${R}   Re-anchors: ${DIM}${ep.reanchors}${R}`,
    `${DIM}trade_id: ${ep.tradeId}${R}`,
  ]);
  process.stdout.write(
    `[SG] ALERT:SG:CLOSED sym=${ep.symbol} type=${ep.type} pnl=${ep.pnlUSD.toFixed(2)} rts=${ep.roundTrips} days=${ep.daysActive} reason=${ep.closeReason}\n`,
  );
}

// ─── 7. POOL UPDATE (solo cuando cambia significativamente) ──────────────────

export function logPoolUpdate(pool: SgPoolState): void {
  const deployed = pool.totalUSD - pool.availableUSD;
  const deployedPct = pool.totalUSD > 0 ? (deployed / pool.totalUSD) * 100 : 0;
  const barFill = Math.round((deployedPct / 100) * 10);
  const bar = `${'█'.repeat(barFill)}${'░'.repeat(10 - barFill)}`;
  const barColor = deployedPct > 85 ? RED : deployedPct > 65 ? YELLOW : GREEN;

  const active = Object.entries(pool.allocated)
    .map(([sym, amt]) => `${sym.replace('USDT', '')}:$${amt}`)
    .join('  ');

  box(DIM, `⬡ POOL — estado`, [
    `[${barColor}${bar}${R}] ${B}${deployedPct.toFixed(0)}%${R} desplegado   disponible: ${GREEN}${B}$${pool.availableUSD.toFixed(0)}${R} / $${pool.totalUSD}`,
    active ? `${DIM}activos: ${active}${R}` : `${DIM}sin grids activos${R}`,
  ]);
}
