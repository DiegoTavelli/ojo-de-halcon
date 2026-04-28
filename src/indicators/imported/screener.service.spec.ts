import { Test, TestingModule } from '@nestjs/testing';
import { ScreenerService } from './screener.service';
import { IndicatorsService } from './indicators.service';
import { DivergenceService } from './divergence.service';
import { TrendFilterService } from './trend-filter.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

describe('ScreenerService', () => {
  let service: ScreenerService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ScreenerService,
        IndicatorsService,
        DivergenceService,
        TrendFilterService,
        EventEmitter2,
      ],
    }).compile();

    service = module.get<ScreenerService>(ScreenerService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
