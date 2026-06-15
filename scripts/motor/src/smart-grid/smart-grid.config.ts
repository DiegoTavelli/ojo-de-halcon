/**
 * smart-grid.config.ts
 *
 * Universo validado en sg-20 (backtesting 2020-2026, K=0.35 ATR spacing).
 * TIER 1+2+3: todos positivos en NEUTRAL (OOS = 2024-01 → hoy).
 * Solo modo NEUTRAL activo. TRENDING deshabilitado (ver smart-grid.service.ts).
 *
 * Parámetros productivos:
 *   spacing:    ATR_SPACING_K=0.35, clamp [1.5%, 6.0%] — validado sg-20
 *   atrMult:    5      — validado sg-09
 *   wel:        0.80   — validado sg-16
 *   leverage:   5x     — validado sg-11
 *   capital:    $65/símbolo
 *
 * Orden: ranking por PnL lifetime NEUTRAL (mayor a menor).
 * Specs de precisión: obtenidos de /fapi/v1/exchangeInfo el 2026-06-13.
 */

import type { SgSymbolParams } from './smart-grid.types';

// ─── ATR spacing (sg-20) ──────────────────────────────────────────────────────

export const ATR_SPACING_K = 0.35; // multiplicador ATR → spacing
export const ATR_SPACING_MIN = 0.015; // mínimo 1.5% (cubre fees)
export const ATR_SPACING_MAX = 0.06; // máximo 6%

// ─── Parámetros base ──────────────────────────────────────────────────────────

export const SG_DEFAULTS: Omit<SgSymbolParams, 'enabled' | 'capitalUSD'> = {
  leverage: 7,
  spacingPct: 0.02, // referencia; en producción se calcula dinámicamente en grid-builder
  atrMult: 5,
  wel: 0.8,
  minAtrPct: 0.015,
};

// ─── Universo sg-20: T1(6) + T2(30) + T3(42) = 78 símbolos ─────────────────
// Solo NEUTRAL. Tier basado en backtesting 2020-2026 con K=0.35 ATR spacing.
// T1: LT≥$1500 AND OOS≥$600 | T2: LT≥$700 AND OOS≥$300 | T3: LT≥$200 AND OOS≥$100

export const SG_SYMBOL_PARAMS: Record<string, SgSymbolParams> = {
  // ── TIER 1 (6) ───────────────────────────────────────────────────────────────
  COTIUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $2192 | OOS $627
  STEEMUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1996 | OOS $1930
  C98USDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1850 | OOS $630
  XTZUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1635 | OOS $751
  ICXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1576 | OOS $808
  '1INCHUSDT': { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1552 | OOS $967

  // ── TIER 2 (30) ──────────────────────────────────────────────────────────────
  HBARUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1660 | OOS $479
  ARUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1573 | OOS $485
  KSMUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1534 | OOS $532
  CHRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1448 | OOS $697
  SNXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1377 | OOS $622
  TLMUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1356 | OOS $1263
  SANDUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1344 | OOS $495
  ENJUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1333 | OOS $1006
  ACEUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1325 | OOS $1325
  GASUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1255 | OOS $1213
  TIAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1222 | OOS $1222
  NFPUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1217 | OOS $1217
  LDOUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1150 | OOS $1385
  GRTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1101 | OOS $439
  ONEUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1079 | OOS $721
  ANKRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1048 | OOS $1081
  ILVUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1029 | OOS $980
  ZRXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $931  | OOS $1048
  POWRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $915  | OOS $1041
  YFIUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $890  | OOS $483
  QNTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $866  | OOS $763
  AUCTIONUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $865  | OOS $865
  CELRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $855  | OOS $1027
  WAXPUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $838  | OOS $752
  EDUUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $830  | OOS $825
  MTLUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $827  | OOS $1129
  ARKUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $776  | OOS $712
  API3USDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $770  | OOS $529
  GMXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $711  | OOS $817
  ZILUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $708  | OOS $876

  // ── TIER 3 (42) ──────────────────────────────────────────────────────────────
  GALAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $1149
  '1000XECUSDT': { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $962
  SPELLUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $806
  DODOXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $688
  UNIUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $677
  HFTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $673
  ACHUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $678
  MAVUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $671
  CELOUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $681
  DOTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $640
  APTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $645
  ALGOUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $609
  ZENUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $613
  BEAMXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $611
  KAVAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $569
  VETUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $566
  THETAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $531
  IOSTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $532
  '1000SATSUSDT': { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $522
  BATUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $584
  MINAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $501
  IOTAUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $499
  ORDIUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $440
  '1000PEPEUSDT': { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $547 (OOS mostly)
  ONGUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $471
  BSVUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $471
  BNTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $371
  RSRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $459
  ASTRUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $460
  BLURUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $462
  MAGICUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $468
  CFXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $412
  TWTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $352
  XLMUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $352
  HOTUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $324
  FILUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $328
  IDUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $242
  AXSUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $297
  AVAXUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $268
  WOOUSDT: { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $204
  '1000RATSUSDT': { enabled: true, capitalUSD: 65, ...SG_DEFAULTS }, // LT $650 (OOS-heavy)
};

// ─── Lista activa ─────────────────────────────────────────────────────────────

export const SG_ACTIVE_SYMBOLS: string[] = Object.entries(SG_SYMBOL_PARAMS)
  .filter(([, p]) => p.enabled)
  .map(([sym]) => sym);

// ─── Precisiones USDT-M — /fapi/v1/exchangeInfo 2026-06-13 ───────────────────

export const SG_SYMBOL_SPECS: Record<
  string,
  { quantityPrecision: number; tickSize: number }
> = {
  '1000PEPEUSDT': { quantityPrecision: 0, tickSize: 0.0000001 },
  '1000RATSUSDT': { quantityPrecision: 0, tickSize: 0.00001 },
  '1000SHIBUSDT': { quantityPrecision: 0, tickSize: 0.000001 },
  '1INCHUSDT': { quantityPrecision: 0, tickSize: 0.0001 },
  AAVEUSDT: { quantityPrecision: 1, tickSize: 0.01 },
  ADAUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  ALGOUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ALICEUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ANKRUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  APEUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  API3USDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ARPAUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ARUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ATOMUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  AVAXUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  AXSUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  BANDUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  BATUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  BCHUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  BELUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  C98USDT: { quantityPrecision: 0, tickSize: 0.00001 },
  CELOUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  CELRUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  CHRUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  CHZUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  CKBUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  COMPUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  COTIUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  CRVUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  CTSIUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  DASHUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  DOGEUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  DOTUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  DUSKUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  DYDXUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  EGLDUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ENJUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ENSUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ETCUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  ETHUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  FILUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  GALAUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  GMTUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  GRTUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  GTCUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  HBARUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  HFTUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  HOTUSDT: { quantityPrecision: 0, tickSize: 0.0000001 },
  ICXUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  INJUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  IOTAUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  IOSTUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  IOTXUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  JASMYUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  KAVAUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  KNCUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  KSMUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  LDOUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  LINKUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  LPTUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  LTCUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  MAGICUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  MANAUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  MASKUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  MTLUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  NEARUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  NEOUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  OGNUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ONEUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  ONTUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  QTUMUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  RLCUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ROSEUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  RSRUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  RUNEUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  RVNUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  SANDUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  SFPUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  SKLUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  SNXUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  SOLUSDT: { quantityPrecision: 2, tickSize: 0.01 },
  SPELLUSDT: { quantityPrecision: 0, tickSize: 0.0000001 },
  STORJUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  SUSHIUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  THETAUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  TLMUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  TRBUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  UMAUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  UNIUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  VETUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  WOOUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  XMRUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  XRPUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  XTZUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  YFIUSDT: { quantityPrecision: 3, tickSize: 1 },
  ZENUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ZILUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  ZRXUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ZECUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  PEOPLEUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  // Agregados sg-20 (2026-06-15)
  STEEMUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ACEUSDT: { quantityPrecision: 2, tickSize: 0.00001 },
  GASUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  TIAUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  NFPUSDT: { quantityPrecision: 1, tickSize: 0.000001 },
  ILVUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  POWRUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  QNTUSDT: { quantityPrecision: 1, tickSize: 0.01 },
  AUCTIONUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  WAXPUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  EDUUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ARKUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  GMXUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  '1000XECUSDT': { quantityPrecision: 0, tickSize: 0.000001 },
  DODOXUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  ACHUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  MAVUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  BEAMXUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
  BNTUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  BSVUSDT: { quantityPrecision: 1, tickSize: 0.01 },
  ORDIUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ONGUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  BLURUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  CFXUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  XLMUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  IDUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  APTUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  MINAUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  TWTUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  '1000SATSUSDT': { quantityPrecision: 0, tickSize: 0.00000001 },
  ASTRUSDT: { quantityPrecision: 0, tickSize: 0.000001 },
};

// ─── Pool ─────────────────────────────────────────────────────────────────────

export const SG_POOL_CONFIG = {
  totalUSD: 1500,
  minReserveUSD: 20,
  maxDeployedPct: 0.97,
} as const;

// ─── Stop dinámico — validado sg-15 ──────────────────────────────────────────

export const SG_STOP_CONFIG = {
  buffer: 1.1,
  mmr: 0.004,
  onlyMoveUp: true,
} as const;

// ─── Motor ────────────────────────────────────────────────────────────────────

export const SG_ENGINE_CONFIG = {
  minCandlesRequired: 60,
  atrPeriod: 14,
  adxPeriod: 14,
  smaPeriod: 50,
  ciPeriod: 14,
  floorConfirmBars: 2,
  floorMaxWaitDays: 5,
} as const;
