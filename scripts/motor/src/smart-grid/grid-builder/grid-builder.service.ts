/**
 * grid-builder.service.ts
 *
 * Construye la configuración de un grid (niveles, límites, capital por nivel)
 * a partir del régimen detectado y los parámetros del símbolo.
 *
 * Las reglas de sizing vienen del backtest sg-20 (K=0.35, validado 2020-2026):
 *   rango total = ATR(14,1D) × atrMult × 0.80
 *   spacing     = clamp(atrPct × ATR_SPACING_K, 1.5%, 6.0%)  ← proporcional al ATR
 *   niveles     = floor(rango/2 / spacing) por lado
 *   qtyPerLevel = (capital × leverage × wel) / levels
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  SG_SYMBOL_PARAMS,
  SG_DEFAULTS,
  ATR_SPACING_K,
  ATR_SPACING_MIN,
  ATR_SPACING_MAX,
} from '../smart-grid.config';
import type {
  SgGridConfig,
  SgOrderLevel,
  SgRegimeSnapshot,
  SgGridType,
} from '../smart-grid.types';

export interface BuildGridResult {
  config: SgGridConfig;
  levels: SgOrderLevel[];
}

@Injectable()
export class GridBuilderService {
  private readonly logger = new Logger(GridBuilderService.name);

  buildNeutral(
    snapshot: SgRegimeSnapshot,
    atr: number,
  ): BuildGridResult | null {
    const params = SG_SYMBOL_PARAMS[snapshot.symbol] ?? {
      ...SG_DEFAULTS,
      enabled: false,
      capitalUSD: 150,
    };
    const { atrMult, capitalUSD, leverage, wel } = params;

    const halfRange = (atr * atrMult * 0.8) / 2;
    const center = snapshot.price;
    const upperLimit = center + halfRange;
    const lowerLimit = center - halfRange;

    // Spacing proporcional al ATR (sg-20, K=0.35): símbolo ATR 8% → spacing ~2.8%
    const atrPct = atr / center;
    const spacingPct = Math.min(
      ATR_SPACING_MAX,
      Math.max(ATR_SPACING_MIN, atrPct * ATR_SPACING_K),
    );

    const numLevels = Math.max(2, Math.floor(halfRange / center / spacingPct));

    const config: SgGridConfig = {
      type: 'NEUTRAL',
      symbol: snapshot.symbol,
      centerPrice: center,
      upperLimit,
      lowerLimit,
      spacingPct,
      levels: numLevels,
      capitalUSD,
      leverage,
      wel,
    };

    const levels = this.buildNeutralLevels(
      center,
      spacingPct,
      numLevels,
      capitalUSD,
      leverage,
      wel,
    );

    this.logger.log(
      `${snapshot.symbol} NEUTRAL grid: centro $${center.toFixed(4)}, ±${((halfRange / center) * 100).toFixed(1)}%, ${numLevels} niveles`,
    );
    return { config, levels };
  }

  buildTrending(
    snapshot: SgRegimeSnapshot,
    atr: number,
  ): BuildGridResult | null {
    if (!snapshot.trendDir) return null;
    const params = SG_SYMBOL_PARAMS[snapshot.symbol] ?? {
      ...SG_DEFAULTS,
      enabled: false,
      capitalUSD: 150,
    };
    const { spacingPct, atrMult, capitalUSD, leverage, wel } = params;

    const halfRange = (atr * atrMult * 0.8) / 2;
    const center = snapshot.price;
    const type: SgGridType = snapshot.trendDir === 'LONG' ? 'LONG' : 'SHORT';

    // LONG: buy levels below center, grid rides up
    // SHORT: sell levels above center, grid rides down
    const upperLimit = center + halfRange;
    const lowerLimit = center - halfRange;
    const numLevels = Math.max(2, Math.floor(halfRange / center / spacingPct));

    const config: SgGridConfig = {
      type,
      symbol: snapshot.symbol,
      centerPrice: center,
      upperLimit,
      lowerLimit,
      spacingPct,
      levels: numLevels,
      capitalUSD,
      leverage,
      wel,
    };

    const levels = this.buildTrendingLevels(
      type,
      center,
      spacingPct,
      numLevels,
      capitalUSD,
      leverage,
      wel,
    );

    this.logger.log(
      `${snapshot.symbol} ${type} grid: centro $${center.toFixed(4)}, ${numLevels} niveles`,
    );
    return { config, levels };
  }

  // ─── Construcción de niveles ─────────────────────────────────────────────────

  private buildNeutralLevels(
    center: number,
    spacingPct: number,
    numLevels: number,
    capitalUSD: number,
    leverage: number,
    wel: number,
  ): SgOrderLevel[] {
    const notionalPerLevel = (capitalUSD * leverage * wel) / numLevels;
    const levels: SgOrderLevel[] = [];

    for (let i = 1; i <= numLevels; i++) {
      const buyPrice = center * (1 - spacingPct * i);
      const qty = notionalPerLevel / buyPrice;
      levels.push({
        price: buyPrice,
        side: 'BUY',
        orderId: null,
        filled: false,
        filledAt: null,
        qty,
      });
    }

    for (let i = 1; i <= numLevels; i++) {
      const sellPrice = center * (1 + spacingPct * i);
      const qty = notionalPerLevel / sellPrice;
      levels.push({
        price: sellPrice,
        side: 'SELL',
        orderId: null,
        filled: false,
        filledAt: null,
        qty,
      });
    }

    return levels;
  }

  private buildTrendingLevels(
    type: SgGridType,
    center: number,
    spacingPct: number,
    numLevels: number,
    capitalUSD: number,
    leverage: number,
    wel: number,
  ): SgOrderLevel[] {
    const notionalPerLevel = (capitalUSD * leverage * wel) / numLevels;
    const levels: SgOrderLevel[] = [];
    const side = type === 'LONG' ? 'BUY' : 'SELL';

    for (let i = 1; i <= numLevels; i++) {
      const price =
        type === 'LONG'
          ? center * (1 - spacingPct * i) // BUY debajo del centro
          : center * (1 + spacingPct * i); // SELL arriba del centro
      const qty = notionalPerLevel / price;
      levels.push({
        price,
        side,
        orderId: null,
        filled: false,
        filledAt: null,
        qty,
      });
    }

    return levels;
  }
}
