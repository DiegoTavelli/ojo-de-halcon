/**
 * smart-grid-user-logger.ts
 *
 * Logger visual orientado al usuario — Smart Grid.
 * Cajas ANSI con el mismo estilo que ic-matrix-user-logger.ts.
 *
 * Eventos:
 *   1. Scan diario completado      → logDailyScan
 *   2. Grid abierto                → logGridOpened
 *   3. Grid cerrado / re-anchor    → logGridClosed
 *   4. Round-trip completado       → logRoundTrip
 *   5. Cambio de régimen           → logRegimeChange
 *   6. Esperando floor             → logWaitingFloor
 *   7. Floor detectado, reabriendo → logFloorDetected
 *   8. Pool actualizado            → logPoolStatus
 */

// ─── ANSI helpers ─────────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const WHITE = '\x1b[37m';
const MAGENTA = '\x1b[35m';

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;
const WIDE = new Set([
  '🔲',
  '📐',
  '🔁',
  '⚓',
  '⏳',
  '✅',
  '🟢',
  '🔴',
  '🟡',
  '⚡',
  '🎯',
]);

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

function box(lines: string[], color = WHITE): void {
  const MIN_W = 52;
  const width = Math.max(MIN_W, ...lines.map((l) => vis(l))) + 4;
  const hr = '─'.repeat(width);
  console.log(`${color}${B}┌${hr}┐${R}`);
  for (const line of lines) {
    const pad = width - vis(line) - 2;
    console.log(
      `${color}${B}│${R} ${line}${' '.repeat(Math.max(0, pad))} ${color}${B}│${R}`,
    );
  }
  console.log(`${color}${B}└${hr}┘${R}`);
}

// ─── Eventos ──────────────────────────────────────────────────────────────────

export function logGridOpened(p: {
  symbol: string;
  type: string;
  center: number;
  upper: number;
  lower: number;
  spacing: number;
  levels: number;
  capital: number;
  leverage: number;
  regime: string;
}): void {
  const rangeUp = (((p.upper - p.center) / p.center) * 100).toFixed(1);
  const rangeDown = (((p.center - p.lower) / p.center) * 100).toFixed(1);
  box(
    [
      `${GREEN}${B}⚡ SMART GRID ABIERTO${R}  ${DIM}${artNow()}${R}`,
      `${B}${p.symbol}${R}  ${CYAN}${p.type}${R}  régimen ${YELLOW}${p.regime}${R}`,
      `Centro ${B}$${p.center.toFixed(4)}${R}  spacing ${B}${(p.spacing * 100).toFixed(1)}%${R}  ${p.levels} niveles`,
      `Rango  ↑+${rangeUp}% (${p.upper.toFixed(4)})  ↓-${rangeDown}% (${p.lower.toFixed(4)})`,
      `Capital ${B}$${p.capital}${R} × ${p.leverage}x = $${(p.capital * p.leverage).toFixed(0)} pos`,
    ],
    GREEN,
  );
}

export function logGridClosed(p: {
  symbol: string;
  reason: string;
  pnl: number;
  rts: number;
  days: number;
}): void {
  const pnlColor = p.pnl >= 0 ? GREEN : RED;
  const pnlStr = `${p.pnl >= 0 ? '+' : ''}$${p.pnl.toFixed(2)}`;
  box(
    [
      `${YELLOW}${B}🔲 GRID CERRADO${R}  ${DIM}${artNow()}${R}`,
      `${B}${p.symbol}${R}  razón: ${YELLOW}${p.reason}${R}  ${p.days}d activo`,
      `PnL ${pnlColor}${B}${pnlStr}${R}  round-trips: ${B}${p.rts}${R}`,
    ],
    YELLOW,
  );
}

export function logReanchor(p: {
  symbol: string;
  dir: 'UP' | 'DOWN';
  oldCenter: number;
  newCenter: number;
  waitBars: number;
}): void {
  const arrow = p.dir === 'UP' ? '↑' : '↓';
  const diff = (((p.newCenter - p.oldCenter) / p.oldCenter) * 100).toFixed(1);
  box(
    [
      `${CYAN}${B}⚓ RE-ANCHOR ${arrow}${R}  ${DIM}${artNow()}${R}`,
      `${B}${p.symbol}${R}  ${p.oldCenter.toFixed(4)} → ${B}${p.newCenter.toFixed(4)}${R}  (${diff}%)`,
      `Esperando ${B}${p.waitBars}${R} velas de estabilidad antes de reabrir`,
    ],
    CYAN,
  );
}

export function logFloorDetected(p: {
  symbol: string;
  waitDays: number;
  newCenter: number;
}): void {
  box(
    [
      `${GREEN}${B}🎯 FLOOR DETECTADO — reabriendo grid${R}  ${DIM}${artNow()}${R}`,
      `${B}${p.symbol}${R}  esperó ${B}${p.waitDays}d${R}  nuevo centro ${B}$${p.newCenter.toFixed(4)}${R}`,
    ],
    GREEN,
  );
}

export function logRoundTrip(p: {
  symbol: string;
  buyPrice: number;
  sellPrice: number;
  profit: number;
  totalRTs: number;
  accumPnl: number;
}): void {
  box(
    [
      `${GREEN}${B}🔁 ROUND-TRIP #${p.totalRTs}${R}  ${DIM}${artNow()}${R}`,
      `${B}${p.symbol}${R}  buy $${p.buyPrice.toFixed(4)} → sell $${p.sellPrice.toFixed(4)}`,
      `Profit ${GREEN}${B}+$${p.profit.toFixed(2)}${R}  acumulado: ${GREEN}+$${p.accumPnl.toFixed(2)}${R}`,
    ],
    GREEN,
  );
}

export function logRegimeChange(p: {
  symbol: string;
  from: string;
  to: string;
}): void {
  console.log(
    `${DIM}[SG]${R} ${B}${p.symbol}${R} régimen: ${YELLOW}${p.from}${R} → ${CYAN}${B}${p.to}${R}  ${DIM}${artNow()}${R}`,
  );
}

export function logWaitingFloor(p: {
  symbol: string;
  dir: 'UP' | 'DOWN';
  since: number;
  currentPx: number;
}): void {
  const waitH = Math.round((Date.now() - p.since) / 3600000);
  console.log(
    `${DIM}[SG]${R} ${B}${p.symbol}${R} ⏳ esperando ${p.dir === 'DOWN' ? 'piso' : 'techo'} — ${waitH}h — precio ${p.currentPx.toFixed(4)}`,
  );
}

export function logDailyScan(
  results: {
    symbol: string;
    regime: string;
    state: string;
    action: string;
  }[],
): void {
  const lines = [
    `${BLUE}${B}📐 SMART GRID — scan diario${R}  ${DIM}${artNow()}${R}`,
    ...results.map((r) => {
      const stateColor = r.state.includes('ACTIVE')
        ? GREEN
        : r.state === 'PAUSED'
          ? RED
          : DIM;
      return `${B}${r.symbol.padEnd(12)}${R} ${stateColor}${r.state.padEnd(16)}${R} ${YELLOW}${r.regime.padEnd(12)}${R} ${r.action}`;
    }),
  ];
  box(lines, BLUE);
}

export function logPoolStatus(p: {
  total: number;
  available: number;
  allocated: Record<string, number>;
}): void {
  const usedPct = (((p.total - p.available) / p.total) * 100).toFixed(0);
  const lines = [
    `${MAGENTA}${B}Pool USDT: $${p.total}${R}  disponible ${B}$${p.available.toFixed(0)}${R}  (${usedPct}% desplegado)`,
    ...Object.entries(p.allocated).map(
      ([sym, cap]) => `  ${sym.padEnd(12)} $${cap}`,
    ),
  ];
  box(lines, MAGENTA);
}
