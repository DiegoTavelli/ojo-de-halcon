/**
 * ic-matrix-user-logger.ts
 *
 * Logger centralizado orientado al usuario para el IC Matrix.
 * Cada función imprime una caja visual con contexto + línea raw al final.
 *
 * Convención de colores:
 *   🟢 Verde   — entrada ejecutada / señal fuerte
 *   🟡 Amarillo — esperando / análisis en curso
 *   🔵 Azul    — veto / bloqueo (no es error, es filtro correcto)
 *   🔴 Rojo    — error crítico / loss exit
 *   ⚪ Gris    — información de contexto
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
const MAGENTA = '\x1b[35m';
const WHITE = '\x1b[37m';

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
  process.stdout.write(
    `${color}${B}┌${border}┐${R}\n` +
      `${color}${B}│${R}${B}${header.padEnd(width + 1)}${R}${color}${B}│${R}\n` +
      `${color}${B}├${border}┤${R}\n`,
  );
  for (const line of lines) {
    const padded = ` ${line}`.padEnd(width + 1);
    process.stdout.write(`${color}${B}│${R}${padded}${color}${B}│${R}\n`);
  }
  process.stdout.write(`${color}${B}└${border}┘${R}\n`);
  // Línea raw — útil para grep/análisis posterior
  const rawLine = Object.entries(rawData)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ');
  process.stdout.write(`${DIM}  ↳ raw: ${rawLine}${R}\n`);
}

// ─── 1. Señal detectada (Capa 0 → Capa 1) ────────────────────────────────────

export function logSignalDetected(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  key: string;
  ic4h: number;
  icir: number;
  s1: string;
  s1Btc: string;
  s2: string;
  rsi1h: number;
  price: number;
}): void {
  const { symbol, direction, key, ic4h, icir, s1, s1Btc, s2, rsi1h, price } =
    params;
  const dirColor = direction === 'SHORT' ? RED : GREEN;
  const arrow = direction === 'SHORT' ? '▼' : '▲';
  box(
    CYAN,
    '📡',
    `SEÑAL IC — ${symbol} ${dirColor}${B}${arrow} ${direction}${R}`,
    [
      `Régimen  : ${key}`,
      `IC 4h    : ${ic4h.toFixed(3)}  ICIR: ${icir.toFixed(2)}`,
      `Contexto : S1=${s1}  S1_BTC=${s1Btc}  S2=${s2}`,
      `RSI 1h   : ${rsi1h.toFixed(1)}   Precio: $${price}`,
      `¿Por qué entra? IC 4h < -0.3 + contexto validado en tabla IC`,
    ],
    { symbol, direction, key, ic4h, icir, s1, s1Btc, s2, rsi1h, price },
  );
}

// ─── 2. Fresh Gate — veto por transición 1h ──────────────────────────────────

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
    `FRESH GATE — ${symbol} bloqueado`,
    [
      `Dirección   : ${direction}`,
      `S1_1h últimas: ${s1Prev} → ${s1Last}  (2 velas consecutivas opuestas)`,
      `¿Por qué veta? 2+ velas 1h en contra = transición estructural,`,
      `              no pullback. Protege contra reversión 4h en curso.`,
      `              +3.5pp WR global en backtest (24 símbolos).`,
    ],
    { symbol, direction, s1Last, s1Prev },
  );
}

// ─── 3. H3 — veto por hora tardía en ventana 4h ──────────────────────────────

export function logH3Vetoed(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  hInWindow: number;
}): void {
  const { symbol, direction, hInWindow } = params;
  box(
    BLUE,
    '⏰',
    `H3 VETO — ${symbol} hora ${hInWindow}/3`,
    [
      `Dirección : ${direction}`,
      `Hora 4h   : ${hInWindow} de 3 (0=inicio, 3=última hora)`,
      `¿Por qué veta? Señales en H3 (última hora ventana 4h) tienen`,
      `              WR -6.8pp SHORT / -9.6pp LONG vs base.`,
      `              La señal llega tarde — el precio ya recorrió parte`,
      `              del movimiento y el SL tiene más ruido relativo.`,
    ],
    { symbol, direction, hInWindow },
  );
}

// ─── 4. M1 detectado — evaluación Lupa ───────────────────────────────────────

export function logM1Detected(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  rsiPeak: number;
  peakCount: number;
  hInWindow: number;
  score: number;
  capitalRatio: number;
  conviction: string;
  enterOnM1: boolean;
  maxCapital: number;
  capitalUsd: number;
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
    maxCapital,
    capitalUsd,
  } = params;
  const color =
    conviction === 'HIGH' ? GREEN : conviction === 'MEDIUM' ? YELLOW : WHITE;
  const path = enterOnM1
    ? `→ ENTRADA M1 directa (score≥4)`
    : `→ Esperando M2 (score<4)`;
  box(
    color,
    '🔍',
    `LUPA M1 — ${symbol} ${direction}`,
    [
      `RSI pico  : ${rsiPeak.toFixed(1)}   Picos prev: ${peakCount}   H en 4h: ${hInWindow}`,
      `Score     : ${score}/8  Convicción: ${conviction}`,
      `Capital   : ${capitalRatio * 100}% de $${maxCapital} = $${capitalUsd.toFixed(0)}`,
      `Decisión  : ${path}`,
      `¿Por qué? RSI alto en downtrend = agotamiento (Cardwell 1994).`,
      `          Score alto → R:R positivo estadísticamente validado.`,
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
      capitalUsd,
    },
  );
}

// ─── 5. Failure swing M2 confirmado ──────────────────────────────────────────

export function logM2Confirmed(params: {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  m1Rsi: number;
  m2Rsi: number;
  pullbackPrice: number;
  entryPrice: number;
}): void {
  const { symbol, direction, m1Rsi, m2Rsi, pullbackPrice, entryPrice } = params;
  box(
    GREEN,
    '⚡',
    `FAILURE SWING M2 — ${symbol} ${direction}`,
    [
      `M1 RSI   : ${m1Rsi.toFixed(1)}  →  M2 RSI: ${m2Rsi.toFixed(1)}  (M2 < M1 ✓)`,
      `Pullback : $${pullbackPrice}   Break entry: $${entryPrice}`,
      `¿Por qué entra? Wilder failure swing completo: pico RSI → pullback`,
      `               → segundo pico menor → precio rompe bajo pullback.`,
      `               Confirmación más conservadora que M1 (score<4).`,
    ],
    { symbol, direction, m1Rsi, m2Rsi, pullbackPrice, entryPrice },
  );
}

// ─── 6. Entrada ejecutada ─────────────────────────────────────────────────────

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
      `Mecanismo : ${mechanism}   Lupa score: ${lupaScore}/8`,
      `R:R       : 1:1 simétrico ATR-dinámico`,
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

// ─── 7. Veto por concurrencia / params ───────────────────────────────────────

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

// ─── 8. Invalidación de ventana ───────────────────────────────────────────────

export function logWindowInvalidated(params: {
  symbol: string;
  reason: string;
  s1Before: string;
  s1Now: string;
}): void {
  const { symbol, reason, s1Before, s1Now } = params;
  box(
    YELLOW,
    '🔄',
    `VENTANA INVALIDADA — ${symbol}`,
    [
      `Razón  : ${reason}`,
      `S1     : ${s1Before} → ${s1Now}`,
      `¿Por qué? El contexto 4h cambió — la tesis ya no es válida.`,
      `         Seguir esperando entrada sería operar en contexto adverso.`,
    ],
    { symbol, reason, s1Before, s1Now },
  );
}

// ─── 9. Scan Capa 0 sin señal ────────────────────────────────────────────────

export function logCapa0NoSignal(params: {
  symbol: string;
  s1: string;
  s2: string | null;
  rsi1h: number;
  freshGateOk: boolean;
  h3Vetoed: boolean;
}): void {
  const { symbol, s1, s2, rsi1h, freshGateOk, h3Vetoed } = params;
  const reason = h3Vetoed
    ? 'H3 vetado'
    : !freshGateOk
      ? 'Fresh Gate bloqueado'
      : s2 === null
        ? 'Régimen ambiguo (CI/ADX)'
        : 'Sin match en tabla IC';
  process.stdout.write(
    `${DIM}  [IC] ${symbol} — sin señal: ${reason} | S1=${s1} S2=${s2 ?? '?'} RSI1h=${rsi1h.toFixed(1)}${R}\n`,
  );
}

// ─── 10. Error crítico de ejecución ──────────────────────────────────────────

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
