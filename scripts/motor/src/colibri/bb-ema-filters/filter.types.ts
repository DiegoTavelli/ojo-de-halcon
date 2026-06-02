// ─── BB-EMA Filter System — T1 + ET model ────────────────────────────────────
//
// Estado por símbolo:
//   ✅ CALIBRADO  — reglas validadas con backtest 13 meses
//   🔬 PENDIENTE  — sin análisis aún (PASS provisional)
//
// Para calibrar: node analyze-symbol-filters.cjs <SYMBOL>

export type FilterDirection = 'LONG' | 'SHORT';

export interface FilterInput {
  symbol: string;
  direction: FilterDirection;
  hourUTC: number;
  /** Wick as % of candle range. SHORT → top wick. LONG → bottom wick. */
  mechaPct: number;
  volRatio: number;
}

export interface FilterResult {
  passed: boolean;
  reason?: string;
}

const PASS: FilterResult = { passed: true };

function veto(reason: string): FilterResult {
  return { passed: false, reason };
}

// ── ✅ APT ────────────────────────────────────────────────────────────────────
// h9/h17 SHORT: 0% WR | mecha>=50% SHORT: bajo WR
// h23 eliminado — 100% WR con nuevo modelo (MACD 1h filtra)
function filterAPT({
  direction,
  hourUTC,
  mechaPct,
}: FilterInput): FilterResult {
  if (direction === 'SHORT' && [9, 17].includes(hourUTC))
    return veto(`APT SHORT h${hourUTC} — 0% WR`);
  if (direction === 'SHORT' && mechaPct >= 50)
    return veto(`APT SHORT mecha ${mechaPct.toFixed(0)}% >= 50%`);
  return PASS;
}

// ── ✅ SUI ────────────────────────────────────────────────────────────────────
// h4/h17/h19/h22 SHORT: 0% WR | mecha>=50% SHORT: 0% WR
function filterSUI({
  direction,
  hourUTC,
  mechaPct,
}: FilterInput): FilterResult {
  if (direction === 'SHORT' && [4, 17, 19, 22].includes(hourUTC))
    return veto(`SUI SHORT h${hourUTC} — 0% WR`);
  if (direction === 'SHORT' && mechaPct >= 50)
    return veto(`SUI SHORT mecha ${mechaPct.toFixed(0)}% >= 50%`);
  return PASS;
}

// ── ✅ NEAR ───────────────────────────────────────────────────────────────────
// h>=21 ambas dirs: 33% WR | mecha>=60%: bajo WR
function filterNEAR({ hourUTC, mechaPct }: FilterInput): FilterResult {
  if (hourUTC >= 21) return veto(`NEAR h${hourUTC} >= 21 — veto ambas dirs`);
  if (mechaPct >= 60) return veto(`NEAR mecha ${mechaPct.toFixed(0)}% >= 60%`);
  return PASS;
}

// ── ✅ SOL ────────────────────────────────────────────────────────────────────
// SHORT h>=21: 0% WR
function filterSOL({ direction, hourUTC }: FilterInput): FilterResult {
  if (direction === 'SHORT' && hourUTC >= 21)
    return veto(`SOL SHORT h${hourUTC} >= 21`);
  return PASS;
}

// ── ✅ DOT ────────────────────────────────────────────────────────────────────
// SHORT h18/h19: 0% WR | mecha>=60% SHORT: bajo WR
// vol<0.5x eliminado — 100% WR con nuevo modelo
function filterDOT({
  direction,
  hourUTC,
  mechaPct,
}: FilterInput): FilterResult {
  if (direction === 'SHORT' && [18, 19].includes(hourUTC))
    return veto(`DOT SHORT h${hourUTC} — 0% WR`);
  if (direction === 'SHORT' && mechaPct >= 60)
    return veto(`DOT SHORT mecha ${mechaPct.toFixed(0)}% >= 60%`);
  return PASS;
}

// ── ✅ AVAX ───────────────────────────────────────────────────────────────────
// mecha>=60% SHORT: bajo WR
function filterAVAX({ direction, mechaPct }: FilterInput): FilterResult {
  if (direction === 'SHORT' && mechaPct >= 60)
    return veto(`AVAX SHORT mecha ${mechaPct.toFixed(0)}% >= 60%`);
  return PASS;
}

// ── ✅ OP — calibrado ─────────────────────────────────────────────────────────
// LONG h12: WR 20% (N=5, -$90) — hora americana temprana, LONGs mal
// SHORT h14: WR 0% (N=4 — borderline, monitorear con más datos)
function filterOP({ direction, hourUTC }: FilterInput): FilterResult {
  if (direction === 'LONG' && hourUTC === 12)
    return veto(`OP LONG h12 — 20% WR (N=5)`);
  return PASS;
}

// ── ✅ ATOM — calibrado ───────────────────────────────────────────────────────
// Sin buckets con N>=5 y WR<45%. WR 64.7% sólido en ambas dirs. → PASS.
function filterATOM(): FilterResult {
  return PASS;
}

// ── ✅ INJ — calibrado ────────────────────────────────────────────────────────
// Sin vetos claros. WR 65.1% uniforme. Vol >=3x: WR 89%/82% — no filtrar.
function filterINJ(): FilterResult {
  return PASS;
}

// ── ✅ WLD — calibrado ────────────────────────────────────────────────────────
// LONG vol 2-3x: WR 38% (N=8, -$60) — único bucket problemático con N>=5
function filterWLD({ direction, volRatio }: FilterInput): FilterResult {
  if (direction === 'LONG' && volRatio >= 2.0 && volRatio < 3.0)
    return veto(`WLD LONG vol ${volRatio.toFixed(1)}x (2-3x) — 38% WR (N=8)`);
  return PASS;
}

// ── ✅ RUNE — calibrado ───────────────────────────────────────────────────────
// N=19 total, ningún bucket con N>=5 problemático. WR 73.7%. → PASS.
function filterRUNE(): FilterResult {
  return PASS;
}

// ── ✅ LINK — calibrado ───────────────────────────────────────────────────────
// SHORT total: WR 36% (-$210) — LONG-only confirmado.
// LONG: WR 69% (+$450) — no necesita filtros adicionales.
function filterLINK({ direction }: FilterInput): FilterResult {
  if (direction === 'SHORT')
    return veto(`LINK SHORT — 36% WR global, -$210/13m. LONG-only.`);
  return PASS;
}

// ── ✅ ARB — calibrado ────────────────────────────────────────────────────────
// SHORT mecha 10-20%: WR 25% (N=8, -$120) — señal débil sin rechazo real
// LONG h13: WR 33% (N=6, -$60)
function filterARB({
  direction,
  hourUTC,
  mechaPct,
}: FilterInput): FilterResult {
  if (direction === 'SHORT' && mechaPct >= 10 && mechaPct < 20)
    return veto(`ARB SHORT mecha ${mechaPct.toFixed(0)}% (10-20%) — 25% WR`);
  if (direction === 'LONG' && hourUTC === 13)
    return veto(`ARB LONG h13 — 33% WR (N=6)`);
  return PASS;
}

// ── ✅ LDO — calibrado ────────────────────────────────────────────────────────
// h16 ambas dirs: LONG 20% WR (N=5) | SHORT 0% WR (N=2, esperar más datos pero veta por hora)
// h22 LONG: 20% WR (N=5)
function filterLDO({ direction, hourUTC }: FilterInput): FilterResult {
  if (hourUTC === 16) return veto(`LDO h16 — 20%/0% WR ambas dirs`);
  if (direction === 'LONG' && hourUTC === 22)
    return veto(`LDO LONG h22 — 20% WR (N=5)`);
  return PASS;
}

// ── ✅ PENDLE — calibrado ─────────────────────────────────────────────────────
// SHORT total WR 41% (-$90) — señal débil pero no veto duro (N=17, distinto a LINK)
// SHORT vol 2-3x: WR 20% (N=5, -$90) → veto
// LONG h14: WR 33% (N=6, -$60) → veto
function filterPENDLE({
  direction,
  hourUTC,
  volRatio,
}: FilterInput): FilterResult {
  if (direction === 'SHORT' && volRatio >= 2.0 && volRatio < 3.0)
    return veto(
      `PENDLE SHORT vol ${volRatio.toFixed(1)}x (2-3x) — 20% WR (N=5)`,
    );
  if (direction === 'LONG' && hourUTC === 14)
    return veto(`PENDLE LONG h14 — 33% WR (N=6)`);
  return PASS;
}

// ── ✅ SEI — calibrado ────────────────────────────────────────────────────────
// LONG total: WR 37% (-$150) — SEI LONG no tiene edge. SHORT-only.
// SHORT: WR 74% (+$330) — sólido, sin filtros adicionales necesarios.
function filterSEI({ direction }: FilterInput): FilterResult {
  if (direction === 'LONG')
    return veto(`SEI LONG — 37% WR global, -$150/13m. SHORT-only.`);
  return PASS;
}

// ─── Router ──────────────────────────────────────────────────────────────────

const FILTER_MAP: Record<string, (input: FilterInput) => FilterResult> = {
  // ✅ Calibrados
  APTUSDT: filterAPT,
  SUIUSDT: filterSUI,
  NEARUSDT: filterNEAR,
  SOLUSDT: filterSOL,
  DOTUSDT: filterDOT,
  AVAXUSDT: filterAVAX,
  // 🔬 Pendientes
  OPUSDT: filterOP,
  ATOMUSDT: filterATOM,
  INJUSDT: filterINJ,
  WLDUSDT: filterWLD,
  RUNEUSDT: filterRUNE,
  LINKUSDT: filterLINK,
  ARBUSDT: filterARB,
  LDOUSDT: filterLDO,
  PENDLEUSDT: filterPENDLE,
  SEIUSDT: filterSEI,
};

/**
 * Applies per-symbol BB-EMA filter for the T1+ET model.
 * Returns PASS for symbols not in FILTER_MAP.
 */
export function applyBbEmaFilter(input: FilterInput): FilterResult {
  const fn = FILTER_MAP[input.symbol];
  return fn ? fn(input) : PASS;
}
