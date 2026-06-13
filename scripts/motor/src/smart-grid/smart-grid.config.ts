/**
 * smart-grid.config.ts
 *
 * Universo validado en sg-19 (backtesting 2020-2026, 170 símbolos USDT-M).
 * Solo TIER 1: lifetime ≥$1500 AND OOS ≥$600 (OOS = 2024-01 → hoy).
 *
 * Parámetros productivos:
 *   spacingPct: 0.020  (2.0%) — validado sg-08
 *   atrMult:    5      — validado sg-09
 *   wel:        0.80   — validado sg-16
 *   leverage:   5x     — validado sg-11
 *   capital:    $50/símbolo — pool $1000, concurrencia ~15 activos simultáneos
 *
 * Orden: ranking por PnL lifetime NEUTRAL (mayor a menor).
 * Specs de precisión: obtenidos de /fapi/v1/exchangeInfo el 2026-06-13.
 */

import type { SgSymbolParams } from './smart-grid.types';

// ─── Parámetros base ──────────────────────────────────────────────────────────

export const SG_DEFAULTS: Omit<SgSymbolParams, 'enabled' | 'capitalUSD'> = {
  leverage: 5,
  spacingPct: 0.02,
  atrMult: 5,
  wel: 0.8,
  minAtrPct: 0.015,
};

// ─── Tier 1 — 100 símbolos (LT≥$1500 AND OOS≥$600) ──────────────────────────

export const SG_SYMBOL_PARAMS: Record<string, SgSymbolParams> = {
  // Rank  1 — LT $3100 | OOS $1174
  SNXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  2 — LT $2984 | OOS $994
  KAVAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  3 — LT $2947 | OOS $1261
  STORJUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  4 — LT $2800 | OOS $1077
  BANDUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  5 — LT $2798 | OOS $748
  ZECUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  6 — LT $2756 | OOS $1318
  COTIUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  7 — LT $2728 | OOS $1033
  RLCUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  8 — LT $2711 | OOS $1262
  ALICEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank  9 — LT $2711 | OOS $1338
  FILUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 10 — LT $2648 | OOS $1078
  XTZUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 11 — LT $2606 | OOS $1259
  RSRUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 12 — LT $2597 | OOS $1009
  ICXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 13 — LT $2596 | OOS $1083
  CHRUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 14 — LT $2594 | OOS $1059
  CRVUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 15 — LT $2575 | OOS $1122
  NEOUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 16 — LT $2571 | OOS $986
  IOSTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 17 — LT $2521 | OOS $1214
  AVAXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 18 — LT $2514 | OOS $1117
  RUNEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 19 — LT $2510 | OOS $1011
  ONTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 20 — LT $2497 | OOS $815
  QTUMUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 21 — LT $2486 | OOS $949
  BATUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 22 — LT $2465 | OOS $1110
  AAVEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 23 — LT $2456 | OOS $1278
  OGNUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 24 — LT $2445 | OOS $1220
  C98USDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 25 — LT $2435 | OOS $1350
  CELRUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 26 — LT $2434 | OOS $1141
  '1INCHUSDT': { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 27 — LT $2416 | OOS $1092
  SKLUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 28 — LT $2403 | OOS $1084
  ZILUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 29 — LT $2394 | OOS $1049
  ZENUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 30 — LT $2375 | OOS $1156
  GRTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 31 — LT $2372 | OOS $939
  VETUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 32 — LT $2362 | OOS $1230
  BELUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 33 — LT $2353 | OOS $944
  UNIUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 34 — LT $2335 | OOS $1174
  COMPUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 35 — LT $2313 | OOS $951
  RVNUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 36 — LT $2304 | OOS $889
  ETCUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 37 — LT $2261 | OOS $1057
  ONEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 38 — LT $2251 | OOS $841
  XMRUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 39 — LT $2242 | OOS $992
  XRPUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 40 — LT $2240 | OOS $996
  ANKRUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 41 — LT $2209 | OOS $980
  SANDUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 42 — LT $2199 | OOS $903
  BCHUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 43 — LT $2190 | OOS $992
  LINKUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 44 — LT $2165 | OOS $1361
  IOTAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 45 — LT $2165 | OOS $829
  YFIUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 46 — LT $2157 | OOS $1033
  AXSUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 47 — LT $2147 | OOS $781
  KSMUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 48 — LT $2145 | OOS $1025
  ALGOUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 49 — LT $2142 | OOS $1101
  DUSKUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 50 — LT $2142 | OOS $939
  DASHUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 51 — LT $2128 | OOS $980
  CTSIUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 52 — LT $2122 | OOS $819
  GTCUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 53 — LT $2113 | OOS $933
  TRBUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 54 — LT $2112 | OOS $983
  ADAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 55 — LT $2110 | OOS $909
  KNCUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 56 — LT $2065 | OOS $930
  SUSHIUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 57 — LT $2050 | OOS $1146
  HOTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 58 — LT $2042 | OOS $955
  EGLDUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 59 — LT $2041 | OOS $983
  '1000SHIBUSDT': { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 60 — LT $2037 | OOS $802
  ZRXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 61 — LT $2034 | OOS $1020
  DYDXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 62 — LT $2021 | OOS $708
  ATOMUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 63 — LT $2020 | OOS $773
  LTCUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 64 — LT $2010 | OOS $1100
  MTLUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 65 — LT $1990 | OOS $979
  THETAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 66 — LT $1987 | OOS $1173
  API3USDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 67 — LT $1969 | OOS $867
  DOGEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 68 — LT $1948 | OOS $969
  SFPUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 69 — LT $1943 | OOS $906
  ENJUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 70 — LT $1916 | OOS $997
  ARPAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 71 — LT $1913 | OOS $943
  DOTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 72 — LT $1902 | OOS $985
  IOTXUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 73 — LT $1880 | OOS $807
  ETHUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 74 — LT $1863 | OOS $982
  CELOUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 75 — LT $1859 | OOS $939
  LPTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 76 — LT $1852 | OOS $972
  APEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 77 — LT $1849 | OOS $911
  ARUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 78 — LT $1847 | OOS $867
  HBARUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 79 — LT $1802 | OOS $910
  ENSUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 80 — LT $1780 | OOS $817
  CHZUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 81 — LT $1769 | OOS $1181
  SPELLUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 82 — LT $1769 | OOS $991
  PEOPLEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 83 — LT $1766 | OOS $732
  MANAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 84 — LT $1764 | OOS $950
  GMTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 85 — LT $1755 | OOS $920
  SOLUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 86 — LT $1753 | OOS $1309
  INJUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 87 — LT $1740 | OOS $727
  MASKUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 88 — LT $1677 | OOS $1388
  TLMUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 89 — LT $1666 | OOS $1249
  MAGICUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 90 — LT $1661 | OOS $1112
  WOOUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 91 — LT $1636 | OOS $874
  ROSEUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 92 — LT $1635 | OOS $1105
  HFTUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 93 — LT $1632 | OOS $950
  JASMYUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 94 — LT $1628 | OOS $858
  NEARUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 95 — LT $1614 | OOS $1427
  LDOUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 96 — LT $1570 | OOS $1081
  GALAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 97 — LT $1564 | OOS $1261
  UMAUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 98 — LT $1526 | OOS $1420
  '1000PEPEUSDT': { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 99 — LT $1518 | OOS $1518
  '1000RATSUSDT': { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
  // Rank 100 — LT $1515 | OOS $1105
  CKBUSDT: { enabled: true, capitalUSD: 50, ...SG_DEFAULTS },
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
};

// ─── Pool ─────────────────────────────────────────────────────────────────────

export const SG_POOL_CONFIG = {
  totalUSD: 1000,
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
