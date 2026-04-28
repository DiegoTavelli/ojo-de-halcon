import { Test, TestingModule } from '@nestjs/testing';
import { IndicatorsService } from './indicators.service';
import { KLine } from '../interfaces';

describe('IndicatorsService', () => {
  let service: IndicatorsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [IndicatorsService],
    }).compile();

    service = module.get<IndicatorsService>(IndicatorsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // Dummy data for testing
  const sampleKLines: KLine[] = Array.from({ length: 25 }, (_, i) => ({
    openTime: 1672531200000 + i * 60000,
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 102 + i,
    volume: 1000 + i * 10,
    closeTime: 1672531259999 + i * 60000,
    quoteAssetVolume: 102000 + i * 1000,
    trades: 100 + i,
    takerBaseAssetVolume: 500 + i * 5,
    takerQuoteAssetVolume: 51000 + i * 500,
    ignore: '0',
  }));

  const closePrices: number[] = sampleKLines.map((k: KLine): number => k.close);

  it('should calculate RSI correctly', () => {
    const rsi = service.calculateRSI(closePrices);
    expect(rsi).toBeInstanceOf(Array);
    expect(rsi.length).toBe(closePrices.length - 14);
  });

  it('should calculate Bollinger Bands correctly', () => {
    const bb = service.calculateBollingerBands(closePrices);
    expect(bb).toBeInstanceOf(Array);
    expect(bb.length).toBe(closePrices.length - 19);
  });

  it('should calculate EMA correctly', () => {
    const ema = service.calculateEMA(closePrices, 10);
    expect(ema).toBeInstanceOf(Array);
    expect(ema.length).toBe(closePrices.length - 9);
  });

  it('should calculate OBV correctly', () => {
    const obvData = sampleKLines.map((k) => ({
      close: k.close,
      volume: k.volume,
    }));
    const obv = service.calculateOBV(obvData);
    expect(obv).toBeInstanceOf(Array);
    expect(obv.length).toBe(sampleKLines.length - 1);
  });

  it('should calculate ATR correctly', () => {
    const atr = service.calculateATR(sampleKLines);
    expect(atr).toBeInstanceOf(Array);
    expect(atr.length).toBe(sampleKLines.length - 14);
  });
});
