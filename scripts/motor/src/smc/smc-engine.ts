/**
 * SMC Engine — Smart Money Concepts calculator
 *
 * Replicates LuxAlgo "Smart Money Concepts" PineScript indicator.
 * Pure TypeScript, no framework dependencies — takes OHLCV array and
 * returns a structured SmcResult. Designed to be called from SmcService
 * or any test harness.
 *
 * Two structural layers (mirrors LuxAlgo defaults):
 *   Swing    — size=50 bars  → macro BOS/CHoCH, Strong/Weak High/Low
 *   Internal — size=5  bars  → micro BOS/CHoCH, intrabar Order Blocks
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Candle {
  time: number; // unix ms
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SmcOrderBlock {
  high: number;
  low: number;
  time: number;
  bias: 'BULLISH' | 'BEARISH';
  /**
   * % distance from currentPrice to OB midpoint.
   * Positive = OB is below current price (support zone).
   * Negative = OB is above current price (resistance zone).
   */
  distPct: number;
}

export interface SmcStructureEvent {
  type: 'BOS' | 'CHoCH';
  bias: 'BULLISH' | 'BEARISH';
  price: number;
  time: number;
  internal: boolean;
}

export interface SmcLevel {
  price: number;
  time: number;
  /** LuxAlgo label: 'Strong High' | 'Weak High' | 'Strong Low' | 'Weak Low' */
  label: string;
}

export interface SmcPivot {
  price: number;
  time: number;
  /** true = already broken by price (BOS/CHoCH fired) */
  crossed: boolean;
}

export interface SmcResult {
  /** Macro trend bias from swing-size pivots */
  swingBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  /** Micro trend bias from internal-size pivots */
  internalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';

  /**
   * Trailing High (running max since last swing reset).
   * Label = 'Strong High' when swingBias==BEARISH, 'Weak High' when BULLISH.
   */
  trailingHigh: SmcLevel;
  /**
   * Trailing Low (running min since last swing reset).
   * Label = 'Strong Low' when swingBias==BULLISH, 'Weak Low' when BEARISH.
   */
  trailingLow: SmcLevel;

  /** Last confirmed swing pivot HIGH (macro) */
  swingHigh: SmcPivot | null;
  /** Last confirmed swing pivot LOW (macro) */
  swingLow: SmcPivot | null;
  /** Last confirmed internal pivot HIGH (micro) */
  internalHigh: SmcPivot | null;
  /** Last confirmed internal pivot LOW (micro) */
  internalLow: SmcPivot | null;

  /** Active internal Order Blocks (not yet mitigated), newest first */
  internalOrderBlocks: SmcOrderBlock[];
  /** Active swing Order Blocks (not yet mitigated), newest first */
  swingOrderBlocks: SmcOrderBlock[];

  /** Last 10 structure events (BOS/CHoCH), chronological */
  recentStructure: SmcStructureEvent[];

  currentPrice: number;
  /** % distance from currentPrice to trailingHigh (positive = above) */
  distToTrailingHighPct: number;
  /** % distance from currentPrice to trailingLow (positive = below) */
  distToTrailingLowPct: number;

  /**
   * Most recent CHoCH in recentStructure, null if none.
   * Use bias + time to determine if the last structural break confirms the trade direction.
   */
  lastChoch: SmcStructureEvent | null;
  /**
   * Nearest active BULLISH OB to currentPrice (support zone, distPct > 0 = below price).
   * Null if no bullish OBs active.
   */
  nearestBullishOB: SmcOrderBlock | null;
  /**
   * Nearest active BEARISH OB to currentPrice (resistance zone, distPct < 0 = above price).
   * Null if no bearish OBs active.
   */
  nearestBearishOB: SmcOrderBlock | null;
}

// ─── Internal state types ─────────────────────────────────────────────────────

interface PivotState {
  currentLevel: number;
  lastLevel: number;
  crossed: boolean;
  barTime: number;
  barIndex: number;
}

interface OBInternal {
  high: number;
  low: number;
  time: number;
  barIndex: number;
  bias: 1 | -1; // 1=BULLISH, -1=BEARISH
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makePivot(): PivotState {
  return {
    currentLevel: NaN,
    lastLevel: NaN,
    crossed: false,
    barTime: 0,
    barIndex: 0,
  };
}

/**
 * Wilder's ATR(period). Returns array aligned with candles (NaN until warm).
 */
function calcATR(candles: Candle[], period: number): number[] {
  const n = candles.length;
  const atr = new Array<number>(n).fill(NaN);
  if (n < period + 1) return atr;

  // Seed with SMA of first `period` TRs
  let seed = 0;
  for (let i = 1; i <= period; i++) {
    seed += Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
  }
  let prev = seed / period;
  atr[period] = prev;

  for (let i = period + 1; i < n; i++) {
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
    prev = (prev * (period - 1) + tr) / period;
    atr[i] = prev;
  }
  return atr;
}

/**
 * Get the current leg value at position i with the given pivot size.
 * Returns currentLeg unchanged if no new extremum is found.
 *
 * Mirrors LuxAlgo leg(size):
 *   newLegHigh = high[size] > ta.highest(size)   → BEARISH_LEG (0)
 *   newLegLow  = low[size]  < ta.lowest(size)    → BULLISH_LEG (1)
 */
function updateLeg(
  candles: Candle[],
  i: number,
  size: number,
  currentLeg: number,
): number {
  if (i < size) return currentLeg;
  const target = candles[i - size];

  let highestSince = -Infinity;
  let lowestSince = Infinity;
  for (let j = i - size + 1; j <= i; j++) {
    if (candles[j].high > highestSince) highestSince = candles[j].high;
    if (candles[j].low < lowestSince) lowestSince = candles[j].low;
  }

  if (target.high > highestSince) return 0; // BEARISH_LEG
  if (target.low < lowestSince) return 1; // BULLISH_LEG
  return currentLeg;
}

/**
 * When a BOS/CHoCH fires, store the Order Block:
 *   BEARISH OB → candle with max parsedHigh between [pivot.barIndex, currentI)
 *   BULLISH OB → candle with min parsedLow  between [pivot.barIndex, currentI)
 */
function storeOrderBlock(
  pivot: PivotState,
  currentI: number,
  parsedHighs: number[],
  parsedLows: number[],
  candles: Candle[],
  obs: OBInternal[],
  bias: 1 | -1,
): void {
  const from = pivot.barIndex;
  const to = currentI; // exclusive
  if (to <= from) return;

  let idx = from;
  if (bias === -1) {
    let maxVal = -Infinity;
    for (let j = from; j < to; j++) {
      if (parsedHighs[j] > maxVal) {
        maxVal = parsedHighs[j];
        idx = j;
      }
    }
  } else {
    let minVal = Infinity;
    for (let j = from; j < to; j++) {
      if (parsedLows[j] < minVal) {
        minVal = parsedLows[j];
        idx = j;
      }
    }
  }

  obs.unshift({
    high: parsedHighs[idx],
    low: parsedLows[idx],
    time: candles[idx].time,
    barIndex: idx,
    bias,
  });

  if (obs.length > 100) obs.pop();
}

/**
 * Remove Order Blocks that have been mitigated (price traded through them).
 * LuxAlgo default mitigation = High/Low (not Close).
 */
function mitigateOrderBlocks(c: Candle, obs: OBInternal[]): void {
  for (let i = obs.length - 1; i >= 0; i--) {
    const ob = obs[i];
    const hit = ob.bias === -1 ? c.high > ob.high : c.low < ob.low;
    if (hit) obs.splice(i, 1);
  }
}

// ─── Main calculation ─────────────────────────────────────────────────────────

/**
 * Calculate SMC structure from a chronological OHLCV array.
 *
 * @param candles     Chronological candles (oldest first)
 * @param swingSize   Bars for macro pivot detection (default 50, LuxAlgo default)
 * @param internalSize Bars for micro pivot detection (default 5, LuxAlgo default)
 */
export function calcSmc(
  candles: Candle[],
  swingSize = 50,
  internalSize = 5,
): SmcResult {
  const n = candles.length;
  if (n === 0) throw new Error('calcSmc: empty candles array');

  // ATR(200) for high-volatility bar detection (OB filter)
  const atr200 = calcATR(candles, 200);

  // parsedHigh/parsedLow: on high-vol bars, flip high↔low to reduce OB noise
  const parsedHighs = new Array<number>(n);
  const parsedLows = new Array<number>(n);
  let lastAtr = 0;
  for (let i = 0; i < n; i++) {
    if (!isNaN(atr200[i])) lastAtr = atr200[i];
    const highVol =
      lastAtr > 0 && candles[i].high - candles[i].low >= 2 * lastAtr;
    parsedHighs[i] = highVol ? candles[i].low : candles[i].high;
    parsedLows[i] = highVol ? candles[i].high : candles[i].low;
  }

  // ── Swing state ────────────────────────────────────────────────────────────
  let swingLeg = 0;
  let prevSwingLeg = 0;
  const sHigh = makePivot();
  const sLow = makePivot();
  let swingBias = 0; // 1=BULLISH, -1=BEARISH, 0=NEUTRAL

  // ── Internal state ─────────────────────────────────────────────────────────
  let intLeg = 0;
  let prevIntLeg = 0;
  const iHigh = makePivot();
  const iLow = makePivot();
  let internalBias = 0;

  // ── Trailing extremes (Strong/Weak High/Low) ───────────────────────────────
  let trailingTop = candles[0].high;
  let trailingTopTime = candles[0].time;
  let trailingBottom = candles[0].low;
  let trailingBottomTime = candles[0].time;

  // ── Order blocks ───────────────────────────────────────────────────────────
  const swingOBs: OBInternal[] = [];
  const intOBs: OBInternal[] = [];

  // ── Structure events ───────────────────────────────────────────────────────
  const structureEvents: SmcStructureEvent[] = [];

  // ── Main loop ──────────────────────────────────────────────────────────────
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : NaN;

    // Update trailing extremes every bar (LuxAlgo: updateTrailingExtremes)
    if (c.high > trailingTop) {
      trailingTop = c.high;
      trailingTopTime = c.time;
    }
    if (c.low < trailingBottom) {
      trailingBottom = c.low;
      trailingBottomTime = c.time;
    }

    // ── Swing pivots ───────────────────────────────────────────────────────
    swingLeg = updateLeg(candles, i, swingSize, swingLeg);
    if (swingLeg !== prevSwingLeg) {
      const pI = i - swingSize;
      if (pI >= 0) {
        if (swingLeg === 1) {
          // BULLISH_LEG: pivot LOW confirmed at pI
          sLow.lastLevel = sLow.currentLevel;
          sLow.currentLevel = candles[pI].low;
          sLow.crossed = false;
          sLow.barTime = candles[pI].time;
          sLow.barIndex = pI;
          // Reset trailing bottom to this pivot
          trailingBottom = candles[pI].low;
          trailingBottomTime = candles[pI].time;
        } else {
          // BEARISH_LEG: pivot HIGH confirmed at pI
          sHigh.lastLevel = sHigh.currentLevel;
          sHigh.currentLevel = candles[pI].high;
          sHigh.crossed = false;
          sHigh.barTime = candles[pI].time;
          sHigh.barIndex = pI;
          // Reset trailing top to this pivot
          trailingTop = candles[pI].high;
          trailingTopTime = candles[pI].time;
        }
      }
    }
    prevSwingLeg = swingLeg;

    // Swing structure: bullish crossover → BOS or CHoCH
    if (!isNaN(sHigh.currentLevel) && !sHigh.crossed && !isNaN(prevClose)) {
      if (prevClose <= sHigh.currentLevel && c.close > sHigh.currentLevel) {
        const tag: 'BOS' | 'CHoCH' = swingBias === -1 ? 'CHoCH' : 'BOS';
        sHigh.crossed = true;
        swingBias = 1;
        structureEvents.push({
          type: tag,
          bias: 'BULLISH',
          price: sHigh.currentLevel,
          time: c.time,
          internal: false,
        });
        storeOrderBlock(
          sHigh,
          i,
          parsedHighs,
          parsedLows,
          candles,
          swingOBs,
          1,
        );
      }
    }
    // Swing structure: bearish crossunder → BOS or CHoCH
    if (!isNaN(sLow.currentLevel) && !sLow.crossed && !isNaN(prevClose)) {
      if (prevClose >= sLow.currentLevel && c.close < sLow.currentLevel) {
        const tag: 'BOS' | 'CHoCH' = swingBias === 1 ? 'CHoCH' : 'BOS';
        sLow.crossed = true;
        swingBias = -1;
        structureEvents.push({
          type: tag,
          bias: 'BEARISH',
          price: sLow.currentLevel,
          time: c.time,
          internal: false,
        });
        storeOrderBlock(
          sLow,
          i,
          parsedHighs,
          parsedLows,
          candles,
          swingOBs,
          -1,
        );
      }
    }

    // ── Internal pivots ────────────────────────────────────────────────────
    intLeg = updateLeg(candles, i, internalSize, intLeg);
    if (intLeg !== prevIntLeg) {
      const pI = i - internalSize;
      if (pI >= 0) {
        if (intLeg === 1) {
          iLow.lastLevel = iLow.currentLevel;
          iLow.currentLevel = candles[pI].low;
          iLow.crossed = false;
          iLow.barTime = candles[pI].time;
          iLow.barIndex = pI;
        } else {
          iHigh.lastLevel = iHigh.currentLevel;
          iHigh.currentLevel = candles[pI].high;
          iHigh.crossed = false;
          iHigh.barTime = candles[pI].time;
          iHigh.barIndex = pI;
        }
      }
    }
    prevIntLeg = intLeg;

    // Internal structure: bullish (extra condition: internal != swing level)
    if (!isNaN(iHigh.currentLevel) && !iHigh.crossed && !isNaN(prevClose)) {
      const extra = iHigh.currentLevel !== sHigh.currentLevel;
      if (
        extra &&
        prevClose <= iHigh.currentLevel &&
        c.close > iHigh.currentLevel
      ) {
        const tag: 'BOS' | 'CHoCH' = internalBias === -1 ? 'CHoCH' : 'BOS';
        iHigh.crossed = true;
        internalBias = 1;
        structureEvents.push({
          type: tag,
          bias: 'BULLISH',
          price: iHigh.currentLevel,
          time: c.time,
          internal: true,
        });
        storeOrderBlock(iHigh, i, parsedHighs, parsedLows, candles, intOBs, 1);
      }
    }
    // Internal structure: bearish
    if (!isNaN(iLow.currentLevel) && !iLow.crossed && !isNaN(prevClose)) {
      const extra = iLow.currentLevel !== sLow.currentLevel;
      if (
        extra &&
        prevClose >= iLow.currentLevel &&
        c.close < iLow.currentLevel
      ) {
        const tag: 'BOS' | 'CHoCH' = internalBias === 1 ? 'CHoCH' : 'BOS';
        iLow.crossed = true;
        internalBias = -1;
        structureEvents.push({
          type: tag,
          bias: 'BEARISH',
          price: iLow.currentLevel,
          time: c.time,
          internal: true,
        });
        storeOrderBlock(iLow, i, parsedHighs, parsedLows, candles, intOBs, -1);
      }
    }

    // Mitigate expired OBs (High/Low mode — LuxAlgo default)
    mitigateOrderBlocks(c, swingOBs);
    mitigateOrderBlocks(c, intOBs);
  }

  // ── Build result ───────────────────────────────────────────────────────────
  const currentPrice = candles[n - 1].close;
  const biasTxt = (b: number): 'BULLISH' | 'BEARISH' | 'NEUTRAL' =>
    b === 1 ? 'BULLISH' : b === -1 ? 'BEARISH' : 'NEUTRAL';

  const toSmcPivot = (p: PivotState): SmcPivot | null =>
    isNaN(p.currentLevel)
      ? null
      : { price: p.currentLevel, time: p.barTime, crossed: p.crossed };

  const toOBList = (obs: OBInternal[], limit = 5): SmcOrderBlock[] =>
    obs.slice(0, limit).map((ob) => {
      const mid = (ob.high + ob.low) / 2;
      return {
        high: ob.high,
        low: ob.low,
        time: ob.time,
        bias: ob.bias === 1 ? 'BULLISH' : 'BEARISH',
        distPct: parseFloat(
          (((currentPrice - mid) / currentPrice) * 100).toFixed(3),
        ),
      };
    });

  return {
    swingBias: biasTxt(swingBias),
    internalBias: biasTxt(internalBias),

    trailingHigh: {
      price: trailingTop,
      time: trailingTopTime,
      label: swingBias === -1 ? 'Strong High' : 'Weak High',
    },
    trailingLow: {
      price: trailingBottom,
      time: trailingBottomTime,
      label: swingBias === 1 ? 'Strong Low' : 'Weak Low',
    },

    swingHigh: toSmcPivot(sHigh),
    swingLow: toSmcPivot(sLow),
    internalHigh: toSmcPivot(iHigh),
    internalLow: toSmcPivot(iLow),

    internalOrderBlocks: toOBList(intOBs),
    swingOrderBlocks: toOBList(swingOBs),

    recentStructure: structureEvents.slice(-10),

    currentPrice,
    distToTrailingHighPct:
      trailingTop > 0
        ? parseFloat(
            (((trailingTop - currentPrice) / currentPrice) * 100).toFixed(3),
          )
        : NaN,
    distToTrailingLowPct:
      trailingBottom > 0
        ? parseFloat(
            (((currentPrice - trailingBottom) / currentPrice) * 100).toFixed(3),
          )
        : NaN,

    lastChoch: (() => {
      for (let i = structureEvents.length - 1; i >= 0; i--) {
        if (structureEvents[i].type === 'CHoCH') return structureEvents[i];
      }
      return null;
    })(),

    nearestBullishOB: (() => {
      const allBull = toOBList(
        [...swingOBs, ...intOBs].filter((o) => o.bias === 1),
      );
      if (!allBull.length) return null;
      return allBull.reduce((a, b) =>
        Math.abs(a.distPct) < Math.abs(b.distPct) ? a : b,
      );
    })(),

    nearestBearishOB: (() => {
      const allBear = toOBList(
        [...swingOBs, ...intOBs].filter((o) => o.bias === -1),
      );
      if (!allBear.length) return null;
      return allBear.reduce((a, b) =>
        Math.abs(a.distPct) < Math.abs(b.distPct) ? a : b,
      );
    })(),
  };
}
