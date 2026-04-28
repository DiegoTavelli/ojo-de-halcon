import { Test, TestingModule } from '@nestjs/testing';
import { DivergenceService } from './divergence.service';
import { IndicatorsService } from './indicators.service';

describe('DivergenceService', () => {
  let service: DivergenceService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [DivergenceService, IndicatorsService],
    }).compile();

    service = module.get<DivergenceService>(DivergenceService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
