/**
 * ic-matrix-user-logger.ts
 *
 * Logger visual orientado al usuario — IC Matrix.
 * Cada función corresponde a un evento real del flujo y se llama desde el servicio correcto.
 *
 * Flujo de eventos conectados:
 *   1. Fresh Gate bloqueado     → ic-matrix.service.ts (dentro del loop de entries)
 *   2. H3 veto                  → ic-matrix.service.ts (antes del loop, sin direction disponible)
 *   3. M1 detectado + Lupa      → failure-swing-entry.service.ts
 *   4. Failure Swing M2         → failure-swing-entry.service.ts
 *   5. Entrada ejecutada        → ic-matrix-executor.service.ts
 *   6. Veto por params/concurr. → ic-matrix-executor.service.ts
 *   7. Error de ejecución       → ic-matrix-executor.service.ts
 *
 * Convención de colores:
 *   🟢 Verde   — entrada ejecutada / M1 con convicción alta
 *   🟡 Amarillo — M1 con convicción media
 *   🔵 Azul    — veto / filtro correcto (no es error)
 *   🔴 Rojo    — error crítico / entrada SHORT ejecutada
 *   ⚪ Gris    — M1 con convicción baja
 */

// ─── ANSI helpers ─────────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const RED = '\x1b[31m';
const MAGENTA = '\x1b[35m';
const WHITE = '\x1b[37m';

function artNow(): string {
  return new Date(Date.now() - 3 * 3600000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19) + ' ART';
}

function box(
  color: string,
  icon: string,
  title: string,
  lines: string[],
  rawData: Record<string, string | number>,
): void {
  const width = 56;
  const border = '─'.repeat(width);
  const header = ` ${icon} ${title}`;
  const ts = `${DIM} ${artNow()}${R}`;
  process.stdout.write(
    `${ts}\n` +
      `${color}${B}┌${border}┐${R}\n` +
      `${color}${B}│${R}${B}${header.padEnd(width + 1)}${R}${color}${B}│${R}\n` +
      `${color}${B}├${border}┤${R}\n`,
  );
  for (const line of lines) {
    const padded = ` ${line}`.padEnd(width + 1);
    process.stdout.write(`${color}${B}│${R}${padded}${color}${B}│${R}\n`);
  }
  process.stdout.write(`${color}${B}└${border}┘${R}\n`);
  const rawLine = Object.entries(rawData)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ');
  process.stdout.write(`${DIM}  ↳ raw: ${rawLine}${R}\n`);
}

// ─── 1. Fresh Gate — veto por transición 1h ──────────────────────────────────
// Llamado desde: ic-matrix.service.ts → scanSymbol() → dentro del for(keyCandidates)

export function logFreshGateBlocked(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  s1Last: string;
  s1Prev: string;
}): void {
  const { symbol, direction, s1Last, s1Prev } = params;
  box(
    BLUE,
    '🚪',
    `FRESH GATE — ${symbol} ${direction} bloqueado`,
    [
      `S1_1h: ${s1Prev} → ${s1Last}  (2 velas consecutivas opuestas)`,
      `¿Por qué? 2+ velas 1h en contra = transición estructural, no pullback.`,
      `         +3.5pp WR global en backtest (24 símbolos).`,
    ],
    { symbol, direction, s1Last, s1Prev },
  );
}

// ─── 2. H3 — veto por hora tardía en ventana 4h ──────────────────────────────
// Llamado desde: ic-matrix.service.ts → scanSymbol() → antes del loop (direction desconocida)

export function logH3Vetoed(params: {
  symbol: string;
  hInWindow: number;
}): void {
  const { symbol, hInWindow } = params;
  box(
    BLUE,
    '⏰',
    `H3 VETO — ${symbol} hora ${hInWindow}/3`,
    [
      `Hora en ventana 4h: ${hInWindow} (0=inicio … 3=última hora → vetada)`,
      `¿Por qué? WR -6.8pp SHORT / -9.6pp LONG en H3 vs base.`,
      `         La señal llega tarde — precio ya recorrió parte del movimiento.`,
    ],
    { symbol, hInWindow },
  );
}

// ─── 3. M1 detectado — evaluación Lupa ───────────────────────────────────────
// Llamado desde: failure-swing-entry.service.ts → checkSwing() → fase WAITING_M1

export function logM1Detected(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  rsiPeak: number;
  peakCount: number;
  hInWindow: number;
  score: number;
  capitalRatio: number;
  conviction: 'LOW' | 'MEDIUM' | 'HIGH';
  enterOnM1: boolean;
}): void {
  const {
    symbol,
    direction,
    rsiPeak,
    peakCount,
    hInWindow,
    score,
    capitalRatio,
    conviction,
    enterOnM1,
  } = params;
  const color =
    conviction === 'HIGH' ? GREEN : conviction === 'MEDIUM' ? YELLOW : WHITE;
  const ruta = enterOnM1
    ? `→ TRIGGER 1m activado (score≥4, entrada agresiva)`
    : `→ Esperando M2 (score<4, confirmación conservadora)`;
  box(
    color,
    '🔍',
    `LUPA M1 — ${symbol} ${direction}`,
    [
      `RSI pico  : ${rsiPeak.toFixed(1)}   Picos previos: ${peakCount}   H en 4h: ${hInWindow}`,
      `Score     : ${score}/8   Convicción: ${conviction}   Capital: ${(capitalRatio * 100).toFixed(0)}% del pool`,
      `Decisión  : ${ruta}`,
      `¿Por qué? RSI en zona extrema + downtrend = agotamiento (Cardwell 1994).`,
    ],
    {
      symbol,
      direction,
      rsiPeak,
      peakCount,
      hInWindow,
      score,
      capitalRatio,
      conviction,
      enterOnM1: enterOnM1 ? 1 : 0,
    },
  );
}

// ─── 4. Failure Swing M2 confirmado → esperando break ────────────────────────
// Llamado desde: failure-swing-entry.service.ts → checkSwing() → fase WAITING_M2

export function logM2Confirmed(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  m1Rsi: number;
  m2Rsi: number;
  pullbackPrice: number;
}): void {
  const { symbol, direction, m1Rsi, m2Rsi, pullbackPrice } = params;
  const breakLabel = direction === 'SHORT' ? 'bajo' : 'sobre';
  box(
    MAGENTA,
    '⚡',
    `FAILURE SWING M2 — ${symbol} ${direction}`,
    [
      `M1 RSI: ${m1Rsi.toFixed(1)}  →  M2 RSI: ${m2Rsi.toFixed(1)}  (M2 < M1 ✓ patrón Wilder)`,
      `Esperando break de precio ${breakLabel} $${pullbackPrice}`,
      `¿Por qué? Agotamiento confirmado: precio no recuperó el extremo anterior.`,
      `         La entrada se activa cuando el precio rompe el nivel del pullback.`,
    ],
    { symbol, direction, m1Rsi, m2Rsi, pullbackPrice },
  );
}

// ─── 5. Entrada ejecutada ─────────────────────────────────────────────────────
// Llamado desde: ic-matrix-executor.service.ts → execute()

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
  box(
    color,
    '✅',
    `ENTRADA — ${symbol} ${arrow} ${direction}`,
    [
      `Precio    : $${entryPrice}   Margen: $${capitalUsd.toFixed(0)} × ${leverage}x = $${notional.toFixed(0)} notional`,
      `SL        : $${slPrice}  (${slPct.toFixed(2)}%)  algoId=${slAlgoId}`,
      `TP        : $${tpPrice}  (${tpPct.toFixed(2)}%)  algoId=${tpAlgoId}`,
      `Mecanismo : ${mechanism}   Lupa score: ${lupaScore}/8   R:R 1:1 ATR-dinámico`,
    ],
    {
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
    },
  );
}

// ─── 6. Veto por concurrencia / params ───────────────────────────────────────
// Llamado desde: ic-matrix-executor.service.ts → execute()

export function logEntryVetoed(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  reason: string;
  detail: string;
}): void {
  const { symbol, direction, reason, detail } = params;
  box(
    BLUE,
    '🚫',
    `VETO — ${symbol} ${direction}`,
    [`Razón  : ${reason}`, `Detalle: ${detail}`],
    { symbol, direction, reason, detail },
  );
}

// ─── 7. Error crítico de ejecución ───────────────────────────────────────────
// Llamado desde: ic-matrix-executor.service.ts → execute()

export function logExecutionError(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  step: string;
  error: string;
}): void {
  const { symbol, direction, step, error } = params;
  box(
    RED,
    '🔴',
    `ERROR EJECUCIÓN — ${symbol} ${direction}`,
    [
      `Paso  : ${step}`,
      `Error : ${error}`,
      `Acción: posición NO abierta — verificar manualmente.`,
    ],
    { symbol, direction, step, error },
  );
}
