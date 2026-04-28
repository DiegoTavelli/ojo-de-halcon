import { Test, TestingModule } from '@nestjs/testing';
import { TrendFilterService } from './trend-filter.service';
import { IndicatorsService } from './indicators.service';

describe('TrendFilterService', () => {
  let service: TrendFilterService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TrendFilterService, IndicatorsService],
    }).compile();

    service = module.get<TrendFilterService>(TrendFilterService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
