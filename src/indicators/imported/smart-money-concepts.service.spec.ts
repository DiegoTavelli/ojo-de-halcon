import { Test, TestingModule } from '@nestjs/testing';
import { SmartMoneyConceptsService, Bias } from './smart-money-concepts.service';
import { KLine } from '../interfaces';

describe('SmartMoneyConceptsService', () => {
  let service: SmartMoneyConceptsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SmartMoneyConceptsService],
    }).compile();
    service = module.get<SmartMoneyConceptsService>(SmartMoneyConceptsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return empty signals when SMC is disabled', () => {
    const klines = generateTrendingKLines(30, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: false, pivotSize: 5, filterSignals: true });
    expect(result.pivots).toHaveLength(0);
    expect(result.orderBlocks).toHaveLength(0);
    expect(result.currentBias).toBeNull();
    expect(result.strongSignal).toBe(false);
    expect(result.structureBreaks).toHaveLength(0);
  });

  it('should return empty signals with insufficient data', () => {
    const klines = generateTrendingKLines(5, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    expect(result.pivots).toHaveLength(0);
  });

  it('should detect BULLISH bias in an uptrend', () => {
    const klines = generateTrendingKLines(80, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    expect(result.currentBias).toBe(Bias.BULLISH);
  });

  it('should detect BEARISH bias in a downtrend', () => {
    const klines = generateTrendingKLines(80, 'down');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    expect(result.currentBias).toBe(Bias.BEARISH);
  });

  // ─── BOS vs CHoCH ──────────────────────────────────────────────────────────

  it('should classify continuation breaks as BOS', () => {
    const klines = generateTrendingKLines(80, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    const bosBreaks = result.structureBreaks.filter(sb => sb.type === 'BOS');
    expect(bosBreaks.length).toBeGreaterThan(0);
    bosBreaks.forEach(sb => expect(sb.direction).toBe(Bias.BULLISH));
  });

  it('should detect CHoCH when trend reverses from bearish to bullish', () => {
    // Down for 40 candles then reverse up for 40 candles
    const klines = [
      ...generateTrendingKLines(40, 'down'),
      ...generateTrendingKLines(40, 'up', 60), // start from a lower base
    ];
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    const chochBreaks = result.structureBreaks.filter(sb => sb.type === 'CHoCH');
    // At least one CHoCH should be detected at the reversal point
    expect(chochBreaks.length).toBeGreaterThan(0);
  });

  it('should never return undefined structureBreaks', () => {
    const klines = generateTrendingKLines(60, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    expect(Array.isArray(result.structureBreaks)).toBe(true);
  });

  it('lastStructureBreak should match last entry of structureBreaks', () => {
    const klines = generateTrendingKLines(80, 'up');
    const result = service.calculateSMCSignals(klines, { enabled: true, pivotSize: 5, filterSignals: true });
    if (result.structureBreaks.length > 0) {
      expect(result.lastStructureBreak).toEqual(result.structureBreaks.at(-1));
    } else {
      expect(result.lastStructureBreak).toBeUndefined();
    }
  });

  // ─── Order block proximity ─────────────────────────────────────────────────

  it('should detect price INSIDE order block zone', () => {
    const blocks = [
      { barHigh: 100, barLow: 95, barTime: Date.now(), bias: Bias.BULLISH },
    ];
    expect(service.isNearOrderBlock(97, blocks)).toBeTruthy();   // inside
    expect(service.isNearOrderBlock(94, blocks)).toBeNull();     // outside
  });

  it('should detect price near order block within default 1% tolerance', () => {
    const blocks = [
      { barHigh: 101, barLow: 99, barTime: Date.now(), bias: Bias.BULLISH }, // mid = 100
    ];
    expect(service.isNearOrderBlock(100.5, blocks)).toBeTruthy(); // 0.5% away
    expect(service.isNearOrderBlock(110,   blocks)).toBeNull();   // 10% away
  });

  it('should respect custom tolerance', () => {
    const blocks = [
      { barHigh: 101, barLow: 99, barTime: Date.now(), bias: Bias.BEARISH },
    ];
    expect(service.isNearOrderBlock(103, blocks, 0.03)).toBeTruthy(); // 3% tolerance
    expect(service.isNearOrderBlock(106, blocks, 0.03)).toBeNull();   // too far
  });

  // ─── shouldTakeSignal ──────────────────────────────────────────────────────

  it('should reject signal when bias not aligned', () => {
    const signals = buildSignals(Bias.BULLISH, true, []);
    expect(service.shouldTakeSignal(signals, 'SHORT', 100)).toBe(false);
  });

  it('should accept signal when bias aligned + near order block', () => {
    const ob = { barHigh: 101, barLow: 99, barTime: Date.now(), bias: Bias.BEARISH };
    const signals = buildSignals(Bias.BEARISH, true, [ob]);
    expect(service.shouldTakeSignal(signals, 'SHORT', 100)).toBe(true);
  });

  it('should accept signal with recent CHoCH even without nearby order block', () => {
    const choch = { type: 'CHoCH' as const, direction: Bias.BEARISH, price: 105, timestamp: Date.now() };
    const signals: ReturnType<typeof buildSignals> = {
      pivots: [], orderBlocks: [], currentBias: Bias.BEARISH,
      strongSignal: true, structureBreaks: [choch],
    };
    expect(service.shouldTakeSignal(signals, 'SHORT', 100)).toBe(true);
  });
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function generateTrendingKLines(count: number, direction: 'up' | 'down', startPrice = 100): KLine[] {
  const klines: KLine[] = [];
  let price = startPrice;
  const step = direction === 'up' ? 0.8 : -0.8;

  for (let i = 0; i < count; i++) {
    // Oscillate with a net trend to generate real swing highs/lows
    const oscillation = Math.sin(i * 0.7) * 2;
    const open  = price + oscillation;
    const close = open + step + (Math.random() * 0.4 - 0.2);
    const high  = Math.max(open, close) + Math.random() * 0.5;
    const low   = Math.min(open, close) - Math.random() * 0.5;

    klines.push({
      openTime: Date.now() + i * 60000,
      open, high, low, close,
      volume: 1000 + Math.random() * 500,
      closeTime: Date.now() + (i + 1) * 60000,
      quoteAssetVolume: 0, trades: 0,
      takerBaseAssetVolume: 0, takerQuoteAssetVolume: 0, ignore: '',
    });

    price = close;
  }
  return klines;
}

function buildSignals(bias: Bias, strong: boolean, orderBlocks: any[]) {
  return {
    pivots: [] as any[],
    orderBlocks,
    currentBias: bias,
    strongSignal: strong,
    structureBreaks: [] as any[],
  };
}
